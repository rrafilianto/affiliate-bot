import type { Bot } from 'grammy';
import { getEnv } from '../config/env.js';
import { getSettings } from '../db/settings.repo.js';
import { getRecentThreadsLogs } from '../db/logs.repo.js';
import {
  countPendingUnnotifiedComments,
  insertNewIncomingComments,
  listCommentsByRootPostId,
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
  classifyIncomingComment,
  generateIncomingCommentReplyDraft,
  isTopLevelThreadsComment,
  resolveCommentPostKind,
  type CommentClassification,
  type CommentHistoryTurn,
} from './ai.service.js';
export { classifyIncomingComment, isTopLevelThreadsComment, type CommentClassification };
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

export interface BuiltConversationChain {
  history: CommentHistoryTurn[];
  missingParentDetected: boolean;
}

const MAX_CHAIN_DEPTH = 50;

/**
 * Reconstructs the full chronological reply chain leading up to `targetComment`
 * by walking `parent_comment_id` upward to the root post, combining saved Supabase comments/replies
 * and (when needed) live Threads conversation replies (e.g. manual replies posted from mobile app).
 */
export function buildCommentConversationChain(
  targetComment: Pick<IncomingComment, 'comment_id' | 'root_post_id' | 'parent_comment_id'>,
  dbSiblings: IncomingComment[],
  liveReplies?: ThreadsConversationReply[],
  ownerUsername?: string | null,
  storyPartTexts?: string[],
): BuiltConversationChain {
  if (!targetComment.parent_comment_id || targetComment.parent_comment_id === targetComment.root_post_id) {
    return { history: [], missingParentDetected: false };
  }

  const normalizedOwner = ownerUsername?.trim().toLowerCase() || '';
  const storyPartSet = new Set(
    (storyPartTexts ?? []).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean),
  );

  interface ChainNode {
    id: string;
    parentId: string | null;
    author: string;
    isOwner: boolean;
    text: string;
  }

  const nodeMap = new Map<string, ChainNode>();

  // 1. Seed from live Threads conversation replies if available (includes manual mobile replies)
  if (liveReplies) {
    for (const r of liveReplies) {
      const text = (r.text ?? '').trim();
      if (!r.id || !text) continue;
      const authorRaw = (r.username ?? '').trim();
      const isOwner = Boolean(normalizedOwner && authorRaw.toLowerCase() === normalizedOwner);
      nodeMap.set(r.id, {
        id: r.id,
        parentId: r.replied_to?.id ?? null,
        author: isOwner ? 'Kita (Chackout Hemat)' : `@${authorRaw || 'netizen'}`,
        isOwner,
        text,
      });
    }
  }

  // 2. Populate/overlay from saved Supabase incoming_comments + bot-sent owner replies
  for (const c of dbSiblings) {
    if (!nodeMap.has(c.comment_id)) {
      nodeMap.set(c.comment_id, {
        id: c.comment_id,
        parentId: c.parent_comment_id,
        author: `@${c.author_username || 'netizen'}`,
        isOwner: false,
        text: c.comment_text,
      });
    }
    if (c.reply_post_id && c.ai_draft_reply && !nodeMap.has(c.reply_post_id)) {
      nodeMap.set(c.reply_post_id, {
        id: c.reply_post_id,
        parentId: c.comment_id,
        author: 'Kita (Chackout Hemat)',
        isOwner: true,
        text: c.ai_draft_reply,
      });
    }
  }

  const reversed: CommentHistoryTurn[] = [];
  const visited = new Set<string>([targetComment.comment_id]);
  let cursor: string | null = targetComment.parent_comment_id;
  let missingParentDetected = false;

  for (let depth = 0; depth < MAX_CHAIN_DEPTH && cursor; depth++) {
    if (cursor === targetComment.root_post_id) break;
    if (visited.has(cursor)) break;
    visited.add(cursor);

    const node = nodeMap.get(cursor);
    if (!node) {
      missingParentDetected = true;
      break;
    }

    // Skip duplicating our own Utas Cerita Parts 2..N since those are already sent as full story text
    const normalizedNodeText = node.text.replace(/\s+/g, ' ').trim();
    const isDuplicateStoryPart = node.isOwner && storyPartSet.has(normalizedNodeText);
    if (!isDuplicateStoryPart) {
      reversed.push({
        author: node.author,
        isOwner: node.isOwner,
        text: node.text,
      });
    }

    cursor = node.parentId;
  }

  return {
    history: reversed.reverse(),
    missingParentDetected,
  };
}

/**
 * Resolves the full conversation chain before `comment`, falling back to a live Threads
 * `/conversation` call only if an intermediate parent (like a manual mobile reply) isn't in DB.
 */
export async function resolveCommentConversationHistory(
  comment: IncomingComment,
): Promise<CommentHistoryTurn[]> {
  if (!comment.parent_comment_id || comment.parent_comment_id === comment.root_post_id) {
    return [];
  }

  const storyParts = comment.queue_items?.thread_replies ?? [];
  const dbSiblings = await listCommentsByRootPostId(comment.root_post_id).catch(() => []);
  const firstPass = buildCommentConversationChain(
    comment,
    dbSiblings,
    undefined,
    null,
    storyParts,
  );

  if (!firstPass.missingParentDetected) {
    return firstPass.history;
  }

  // Fallback to live Threads conversation to capture manual mobile replies or earlier turns
  try {
    const conv = await fetchThreadsConversation(comment.root_post_id);
    const fullPass = buildCommentConversationChain(
      comment,
      dbSiblings,
      conv.replies,
      conv.ownerUsername,
      storyParts,
    );
    return fullPass.history;
  } catch (err) {
    console.warn(`[comments:history] Fallback live conversation gagal untuk #${comment.id}:`, err);
    return firstPass.history;
  }
}

/**
 * Prioritizes incoming comments so hot buyer inquiries (🔥 TANYA LINK/HARGA) appear first,
 * followed by normal conversations (💬 NGOBROL), and affiliate promo link droppers (🔗 NITIP LINK) last.
 */
export function sortIncomingCommentsByPriority(comments: IncomingComment[]): IncomingComment[] {
  return [...comments].sort((a, b) => {
    const pA = classifyIncomingComment(a.comment_text).priority;
    const pB = classifyIncomingComment(b.comment_text).priority;
    if (pA !== pB) return pA - pB;
    const tA = a.comment_timestamp ? new Date(a.comment_timestamp).getTime() : 0;
    const tB = b.comment_timestamp ? new Date(b.comment_timestamp).getTime() : 0;
    if (tA !== tB) return tA - tB;
    return a.id - b.id;
  });
}

export interface GenerateCommentDraftOptions {
  forceLinkUrl?: string | null;
  forceLinkHint?: string;
  forceNoLink?: boolean;
}

export async function generateAndSaveCommentDraft(
  comment: IncomingComment,
  avoidPrevious?: string[],
  preloadedHistory?: CommentHistoryTurn[],
  options?: GenerateCommentDraftOptions,
): Promise<IncomingComment> {
  const qi = comment.queue_items;
  const postTitle = qi?.product_name ?? `Post #${comment.queue_item_id ?? '-'}`;
  const postKind = resolveCommentPostKind(qi?.post_type, qi?.caption_style);
  const postCaption = qi?.caption_threads ?? '';
  const shopeeUrl = options?.forceNoLink
    ? null
    : (options?.forceLinkUrl?.trim() || qi?.shopee_url || null);
  const forceIncludeLink = Boolean(!options?.forceNoLink && options?.forceLinkUrl?.trim());
  const conversationHistory =
    preloadedHistory ?? (await resolveCommentConversationHistory(comment));

  const draftText = await generateIncomingCommentReplyDraft({
    postTitle,
    postKind,
    postCaption,
    threadReplies: qi?.thread_replies ?? [],
    originalPrice: qi?.original_price ?? null,
    promoPrice: qi?.promo_price ?? null,
    discountPercent: qi?.discount_percent ?? null,
    shopeeUrl,
    forceIncludeLink,
    forceLinkHint: options?.forceLinkHint,
    conversationHistory,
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
 * and action buttons. Prioritizes high-intent link/price inquiries first within each batch.
 */
export async function deliverPendingCommentsToTelegram(
  bot: Bot,
  chatId: number | string,
  options?: { maxBatch?: number; includeAlreadyNotified?: boolean },
): Promise<DeliverCommentsResult> {
  const maxBatch = Math.min(10, Math.max(1, options?.maxBatch ?? DEFAULT_MAX_COMMENT_NOTIFS_PER_CYCLE));
  const includeAlreadyNotified = options?.includeAlreadyNotified ?? false;
  const fetchLimit = Math.max(maxBatch, 40);

  let pool = await listPendingUnnotifiedComments(fetchLimit);
  if (includeAlreadyNotified && pool.length === 0) {
    pool = await listPendingComments(fetchLimit);
  }

  const batch = sortIncomingCommentsByPriority(pool).slice(0, maxBatch);

  if (batch.length === 0) {
    return { sentCount: 0, remainingUnnotified: 0 };
  }

  let sentCount = 0;
  for (const rawComment of batch) {
    try {
      const history = await resolveCommentConversationHistory(rawComment);
      const parentTurn = history.length > 0 ? history[history.length - 1] : null;
      const prepared = rawComment.ai_draft_reply
        ? rawComment
        : await generateAndSaveCommentDraft(rawComment, undefined, history);

      await bot.api.sendMessage(chatId, formatIncomingCommentHtml(prepared, parentTurn), {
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
