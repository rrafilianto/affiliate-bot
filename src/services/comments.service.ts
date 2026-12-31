import type { Bot } from 'grammy';
import { getEnv } from '../config/env.js';
import { getSettings } from '../db/settings.repo.js';
import { getRecentThreadsLogs } from '../db/logs.repo.js';
import {
  countPendingUnnotifiedComments,
  insertNewIncomingComments,
  listPendingComments,
  listPendingUnnotifiedComments,
  markCommentsRepliedExternally,
  updateIncomingComment,
  type UpsertIncomingCommentInput,
} from '../db/comments.repo.js';
import {
  fetchThreadsConversation,
  type ThreadsConversationReply,
} from '../publishers/threads.publisher.js';
import {
  generateIncomingCommentReplyDraft,
  resolveCommentPostKind,
} from './ai.service.js';
import {
  buildIncomingCommentKeyboard,
  buildMoreCommentsKeyboard,
  escapeHtml,
  formatIncomingCommentHtml,
} from '../telegram/formatters.js';
import type { BotSettings, IncomingComment, PostLog } from '../types/index.js';

export const DEFAULT_MAX_COMMENT_NOTIFS_PER_CYCLE = 10;

/**
 * Returns true if the local hour in `timezone` falls inside quiet hours
 * (default 23:00–06:59, i.e., active hours are 07:00–22:59).
 */
export function isWithinQuietHours(
  now: Date,
  timezone: string,
  quietStartHour = 23,
  quietEndHour = 7,
): boolean {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hour: 'numeric',
      hour12: false,
    }).formatToParts(now);
    const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '12';
    const hour = Number(hourStr) % 24;
    if (quietStartHour > quietEndHour) {
      return hour >= quietStartHour || hour < quietEndHour;
    }
    return hour >= quietStartHour && hour < quietEndHour;
  } catch {
    return false;
  }
}

export interface FilteredConversationResult {
  externalReplies: ThreadsConversationReply[];
  alreadyRepliedByOwnerIds: string[];
}

/**
 * Separates external user comments from our own replies (story thread Parts 2-4, affiliate link replies,
 * and manual replies we posted from the Threads app). Also identifies external comments that we already
 * replied to manually so we can auto-mark them as 'replied' without spamming Telegram.
 */
export function filterNewExternalReplies(
  conversationReplies: ThreadsConversationReply[],
  ownerUsername: string | null,
): FilteredConversationResult {
  const normalizedOwner = ownerUsername?.trim().toLowerCase() || '';

  // Any reply_to_id targeted by the owner means that target comment was already answered by the owner
  const ownerRepliedTargetIds = new Set<string>();
  if (normalizedOwner) {
    for (const r of conversationReplies) {
      const author = (r.username ?? '').trim().toLowerCase();
      if (author === normalizedOwner && r.replied_to?.id) {
        ownerRepliedTargetIds.add(r.replied_to.id);
      }
    }
  }

  const externalReplies: ThreadsConversationReply[] = [];
  const alreadyRepliedByOwnerIds: string[] = [];

  for (const r of conversationReplies) {
    const author = (r.username ?? '').trim().toLowerCase();
    const text = (r.text ?? '').trim();
    if (!r.id || !text) continue;
    if (r.hide_status === 'HIDDEN') continue;
    if (normalizedOwner && author === normalizedOwner) continue;

    if (ownerRepliedTargetIds.has(r.id)) {
      alreadyRepliedByOwnerIds.push(r.id);
      continue;
    }

    externalReplies.push(r);
  }

  return { externalReplies, alreadyRepliedByOwnerIds };
}

export interface SyncCommentsResult {
  scannedPosts: number;
  newCommentsInserted: number;
  markedManualReplied: number;
  lookbackDays: number;
  errors: string[];
}

export interface SyncCommentsDeps {
  getSettings: () => Promise<BotSettings>;
  getRecentThreadsLogs: (days: number) => Promise<PostLog[]>;
  fetchThreadsConversation: typeof fetchThreadsConversation;
  insertNewIncomingComments: typeof insertNewIncomingComments;
  markCommentsRepliedExternally: typeof markCommentsRepliedExternally;
  threadsEnabled: () => boolean;
}

const defaultSyncDeps: SyncCommentsDeps = {
  getSettings,
  getRecentThreadsLogs,
  fetchThreadsConversation,
  insertNewIncomingComments,
  markCommentsRepliedExternally,
  threadsEnabled: () => getEnv().ENABLE_THREADS,
};

/**
 * Scans Threads conversations across all posts published within `comment_lookback_days`
 * (default 7 days), stores newly discovered external comments in Supabase, and marks
 * comments already answered manually in the Threads app as 'replied'.
 */
export async function syncIncomingComments(
  overrides?: Partial<SyncCommentsDeps>,
): Promise<SyncCommentsResult> {
  const deps: SyncCommentsDeps = { ...defaultSyncDeps, ...overrides };
  const settings = await deps.getSettings();
  const lookbackDays = Math.min(30, Math.max(1, settings.comment_lookback_days || 7));

  if (!deps.threadsEnabled()) {
    return {
      scannedPosts: 0,
      newCommentsInserted: 0,
      markedManualReplied: 0,
      lookbackDays,
      errors: [],
    };
  }

  const recentLogs = await deps.getRecentThreadsLogs(lookbackDays);
  // Deduplicate by post_id (keep most recent log per root post, cap at 50 posts for safety)
  const uniquePosts = new Map<string, PostLog>();
  for (const log of recentLogs) {
    if (log.post_id && !uniquePosts.has(log.post_id)) {
      uniquePosts.set(log.post_id, log);
    }
    if (uniquePosts.size >= 50) break;
  }

  let newCommentsInserted = 0;
  let markedManualReplied = 0;
  const errors: string[] = [];

  for (const [postId, log] of uniquePosts.entries()) {
    try {
      const conv = await deps.fetchThreadsConversation(postId);
      const { externalReplies, alreadyRepliedByOwnerIds } = filterNewExternalReplies(
        conv.replies,
        conv.ownerUsername,
      );

      if (alreadyRepliedByOwnerIds.length > 0) {
        markedManualReplied += await deps.markCommentsRepliedExternally(alreadyRepliedByOwnerIds);
      }

      if (externalReplies.length > 0) {
        const rows: UpsertIncomingCommentInput[] = externalReplies.map((r) => ({
          comment_id: r.id,
          root_post_id: postId,
          queue_item_id: log.queue_item_id,
          parent_comment_id: r.replied_to?.id ?? null,
          author_username: (r.username ?? '').trim() || 'netizen',
          comment_text: (r.text ?? '').trim(),
          comment_permalink: r.permalink ?? null,
          comment_timestamp: r.timestamp ?? null,
        }));
        newCommentsInserted += await deps.insertNewIncomingComments(rows);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Post #${log.queue_item_id}: ${msg}`);
    }
  }

  return {
    scannedPosts: uniquePosts.size,
    newCommentsInserted,
    markedManualReplied,
    lookbackDays,
    errors: errors.slice(0, 5),
  };
}

export async function generateAndSaveCommentDraft(
  comment: IncomingComment,
  avoidPrevious?: string[],
): Promise<IncomingComment> {
  const qi = comment.queue_items;
  const postTitle = qi?.product_name ?? `Post #${comment.queue_item_id ?? '-'}`;
  const postKind = resolveCommentPostKind(qi?.post_type, qi?.caption_style, qi?.thread_replies);
  const postCaption = qi?.caption_threads ?? '';
  const shopeeUrl = qi?.shopee_url || null;

  const draftText = await generateIncomingCommentReplyDraft({
    postTitle,
    postKind,
    postCaption,
    threadReplies: qi?.thread_replies ?? [],
    originalPrice: qi?.original_price ?? null,
    promoPrice: qi?.promo_price ?? null,
    discountPercent: qi?.discount_percent ?? null,
    shopeeUrl,
    commenterUsername: comment.author_username,
    commentText: comment.comment_text,
    avoidPrevious,
  });

  return updateIncomingComment(comment.id, { ai_draft_reply: draftText });
}

export interface DeliverCommentsResult {
  sentCount: number;
  remainingUnnotified: number;
}

/**
 * Sends up to `maxBatch` (default 10) pending incoming comments to Telegram with AI reply drafts
 * and action buttons. Unnotified comments are always delivered first; remaining unnotified comments
 * stay queued in Supabase for the next scheduled cycle (or immediate loading via /komen / button).
 */
export async function deliverPendingCommentsToTelegram(
  bot: Bot,
  chatId: number | string,
  options?: { maxBatch?: number; includeAlreadyNotified?: boolean },
): Promise<DeliverCommentsResult> {
  const maxBatch = Math.min(10, Math.max(1, options?.maxBatch ?? DEFAULT_MAX_COMMENT_NOTIFS_PER_CYCLE));
  const includeAlreadyNotified = options?.includeAlreadyNotified ?? false;

  let batch = await listPendingUnnotifiedComments(maxBatch);
  if (includeAlreadyNotified && batch.length === 0) {
    batch = await listPendingComments(maxBatch);
  }

  if (batch.length === 0) {
    return { sentCount: 0, remainingUnnotified: 0 };
  }

  let sentCount = 0;
  for (const rawComment of batch) {
    try {
      const prepared = rawComment.ai_draft_reply
        ? rawComment
        : await generateAndSaveCommentDraft(rawComment);

      await bot.api.sendMessage(chatId, formatIncomingCommentHtml(prepared), {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: buildIncomingCommentKeyboard(prepared),
      });

      if (!prepared.notified_at) {
        await updateIncomingComment(prepared.id, { notified_at: new Date().toISOString() });
      }
      sentCount += 1;
    } catch (err) {
      console.error(`[comments] Gagal kirim notif komentar #${rawComment.id}:`, err);
    }
  }

  const remainingUnnotified = await countPendingUnnotifiedComments();
  if (remainingUnnotified > 0) {
    await bot.api
      .sendMessage(
        chatId,
        `ℹ️ Masih ada <b>${remainingUnnotified} komentar baru lainnya</b> yang menunggu.\nAkan dikirim otomatis di siklus berikutnya, atau tap tombol di bawah / ketik /komen untuk memproses <b>${Math.min(DEFAULT_MAX_COMMENT_NOTIFS_PER_CYCLE, remainingUnnotified)} berikutnya</b> sekarang.`,
        {
          parse_mode: 'HTML',
          reply_markup: buildMoreCommentsKeyboard(
            Math.min(DEFAULT_MAX_COMMENT_NOTIFS_PER_CYCLE, remainingUnnotified),
          ),
        },
      )
      .catch((err) => console.warn('[comments] Gagal kirim ringkasan sisa komentar:', err));
  }

  return { sentCount, remainingUnnotified };
}

export function formatCommentSyncErrorSummary(errors: string[]): string {
  if (errors.length === 0) return '';
  return `\n\n⚠️ <b>Catatan scan:</b>\n${errors
    .slice(0, 2)
    .map((e) => `• <code>${escapeHtml(e.slice(0, 140))}</code>`)
    .join('\n')}`;
}
