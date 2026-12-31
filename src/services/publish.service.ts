import { InlineKeyboard } from 'grammy';
import type { Bot } from 'grammy';
import { getEnv } from '../config/env.js';
import { getSettings } from '../db/settings.repo.js';
import { claimNextQueuedItem, claimQueueItemById, updateQueueItem } from '../db/queue.repo.js';
import { insertPostLog } from '../db/logs.repo.js';
import type { PublishResult, QueueItem } from '../types/index.js';
import type { SocialPublisher } from '../publishers/publisher.interface.js';
import { ThreadsPublisher } from '../publishers/threads.publisher.js';
import { XPublisher } from '../publishers/x.publisher.js';
import { escapeHtml } from '../telegram/formatters.js';
import { withTransientRetry } from '../utils/retry.js';

const publishers: SocialPublisher[] = [new ThreadsPublisher(), new XPublisher()];

export interface PublishExecutionSummary {
  item: QueueItem | null;
  results: PublishResult[];
  errors: Array<{ platform: string; message: string }>;
}

async function notifyAdmin(
  bot: Bot | null,
  htmlText: string,
  replyMarkup?: InlineKeyboard,
): Promise<void> {
  if (!bot) return;
  try {
    const env = getEnv();
    await bot.api.sendMessage(env.TELEGRAM_ADMIN_CHAT_ID, htmlText, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  } catch (err) {
    console.error('[notifyAdmin] Gagal mengirim pesan ke Telegram:', err);
  }
}

export async function publishItem(
  item: QueueItem,
  bot: Bot | null,
  triggerLabel: string,
): Promise<PublishExecutionSummary> {
  const settings = await getSettings();
  const activePublishers = publishers.filter((p) => p.isEnabled());

  if (activePublishers.length === 0) {
    const msg = 'Tidak ada publisher aktif (ENABLE_THREADS & ENABLE_X keduanya false).';
    await updateQueueItem(item.id, { status: 'failed', last_error: msg });
    await notifyAdmin(bot, `⚠️ <b>Gagal Post #${item.id}</b>\n${escapeHtml(msg)}`);
    return { item, results: [], errors: [{ platform: 'system', message: msg }] };
  }

  const results: PublishResult[] = [];
  const errors: Array<{ platform: string; message: string }> = [];
  const isScheduled = triggerLabel.toLowerCase().startsWith('jadwal');
  const retryDelayMs = isScheduled ? 45_000 : 12_000;

  for (const pub of activePublishers) {
    try {
      // Transient 5xx/timeout retry ONLY happens if the main post itself failed before publishing
      // (reply errors after main postId exist are caught inside publisher and returned as partialWarning)
      const res = await withTransientRetry(() => pub.publish(item, settings), {
        maxRetries: 1,
        baseDelayMs: retryDelayMs,
        onRetry: (err, attempt, delayMs) => {
          console.warn(
            `[publish:${pub.platform}] Error sementara pada #${item.id}, auto-retry ${attempt}/1 dalam ${Math.round(delayMs / 1000)}d: ${err instanceof Error ? err.message : String(err)}`,
          );
        },
      });
      results.push(res);

      await insertPostLog({
        queue_item_id: item.id,
        platform: pub.platform,
        post_type: item.post_type ?? 'product',
        status: 'success',
        post_id: res.postId,
        reply_id: res.replyId ?? null,
        post_url: res.postUrl ?? null,
        banner_style: item.banner_style,
        link_mode: item.link_mode,
        caption_style: item.caption_style,
        use_topic_tag: item.use_topic_tag,
        error_message: res.partialWarning ?? null,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      errors.push({ platform: pub.platform, message: errMsg });

      await insertPostLog({
        queue_item_id: item.id,
        platform: pub.platform,
        post_type: item.post_type ?? 'product',
        status: 'failed',
        banner_style: item.banner_style,
        link_mode: item.link_mode,
        caption_style: item.caption_style,
        use_topic_tag: item.use_topic_tag,
        error_message: errMsg,
      });
    }
  }

  const partialWarnings = results.filter((r) => Boolean(r.partialWarning));

  if (results.length > 0 && errors.length === 0 && partialWarnings.length === 0) {
    await updateQueueItem(item.id, {
      status: 'posted',
      posted_at: new Date().toISOString(),
      last_error: null,
    });

    const isDiscussion = item.post_type === 'discussion';
    const isTextOnlyProd =
      !isDiscussion && !item.banner_public_url?.trim() && !item.source_image_path?.trim();
    const replyPhotoCount = [item.banner_public_url, ...(item.extra_image_public_urls ?? [])].filter(
      (u) => Boolean(u && u.trim()),
    ).length;
    const isStoryMode = isDiscussion && item.caption_style === 'to_the_point';
    const hasLinkClosing =
      isDiscussion &&
      Boolean(item.shopee_url?.trim()) &&
      (item.thread_replies?.length ?? 0) > 0;
    const extraPhotoReplyStep = isDiscussion && replyPhotoCount > 0 && !hasLinkClosing ? 1 : 0;
    const discussionReplyCount = isDiscussion
      ? (item.thread_replies?.length ?? 0) + extraPhotoReplyStep
      : 0;
    const storyParts = 1 + discussionReplyCount;
    const slideCount = isTextOnlyProd ? 0 : replyPhotoCount;
    const mediaLabel = slideCount > 1 ? ` | 🖼 Carousel ${slideCount} foto` : '';
    const discExtraBits = [
      item.shopee_url ? '🔗 Link' : null,
      replyPhotoCount > 0 ? `🖼 ${replyPhotoCount} foto` : null,
    ].filter(Boolean);
    const discExtraSuffix = discExtraBits.length > 0 ? ` | ${discExtraBits.join(' + ')}` : '';
    const metaLine = isDiscussion
      ? isStoryMode
        ? `📖 <b>Utas Cerita (${storyParts} bagian)</b> | Tag: <b>${item.use_topic_tag ? 'ON' : 'OFF'}</b>${discExtraSuffix}`
        : item.caption_style === 'santai'
          ? `🎯 <b>Post Spill</b> | Tag: <b>${item.use_topic_tag ? 'ON' : 'OFF'}</b>${discExtraSuffix}`
          : `💬 <b>Post Diskusi</b> | Tag: <b>${item.use_topic_tag ? 'ON' : 'OFF'}</b>${discExtraSuffix}`
      : isTextOnlyProd
        ? `📝 <b>Produk Teks Only</b> | Link: <b>${item.link_mode}</b> | Caption: <b>${item.caption_style}</b> | Tag: <b>${item.use_topic_tag ? 'ON' : 'OFF'}</b>`
        : `🧪 Gaya <b>${item.banner_style}</b> | Link: <b>${item.link_mode}</b> | Caption: <b>${item.caption_style}</b> | Tag: <b>${item.use_topic_tag ? 'ON' : 'OFF'}</b>${mediaLabel}`;

    const lines = [
      `✅ <b>Berhasil Posting (${escapeHtml(triggerLabel)})</b>`,
      `📦 <b>#${item.id}</b> — ${escapeHtml(item.product_name)}`,
      metaLine,
      '',
      ...results.map((r) => {
        const label = r.platform === 'threads' ? 'Threads' : 'X';
        const linkPart = r.postUrl ? `<a href="${escapeHtml(r.postUrl)}">Lihat Post</a>` : `ID: <code>${escapeHtml(r.postId)}</code>`;
        const replyNote =
          isDiscussion && discussionReplyCount > 0
            ? ` (+ ${discussionReplyCount} Reply${discExtraBits.length > 0 ? `: ${discExtraBits.join(' & ')}` : ''})`
            : r.replyId
              ? item.link_mode === 'reply_media'
                ? slideCount > 1
                  ? ` (+ Reply Carousel ${slideCount} Foto & Link)`
                  : ' (+ Reply Foto & Link)'
                : ' (+ Reply Link)'
              : '';
        return `• <b>${label}:</b> ${linkPart}${replyNote}`;
      }),
    ];
    await notifyAdmin(bot, lines.join('\n'));
  } else if (results.length > 0) {
    const warnParts = [
      ...partialWarnings.map((r) => `${r.platform}: ${r.partialWarning}`),
      ...errors.map((e) => `${e.platform}: ${e.message}`),
    ];
    const errText = warnParts.join(' | ');

    // Always mark as 'posted' when main post already went live so Retry never creates duplicate posts
    await updateQueueItem(item.id, {
      status: 'posted',
      posted_at: new Date().toISOString(),
      last_error: errText,
    });

    const lines = [
      `⚠️ <b>Posting Terbit Sebagian (${escapeHtml(triggerLabel)})</b>`,
      `📦 <b>#${item.id}</b> — ${escapeHtml(item.product_name)}`,
      '<i>Post utama sudah terbit — status ditandai selesai agar tidak terjadi posting dobel.</i>',
      '',
      ...results.map((r) => {
        const label = r.platform === 'threads' ? 'Threads' : 'X';
        const linkPart = r.postUrl ? `<a href="${escapeHtml(r.postUrl)}">Lihat Post</a>` : `ID: <code>${escapeHtml(r.postId)}</code>`;
        return r.partialWarning
          ? `⚠️ <b>${label}:</b> ${linkPart}\n   <code>${escapeHtml(r.partialWarning.slice(0, 220))}</code>`
          : `✅ <b>${label}:</b> ${linkPart}`;
      }),
      ...errors.map((e) => `❌ <b>${e.platform}:</b> <code>${escapeHtml(e.message)}</code>`),
    ];

    const missingReplies = partialWarnings.flatMap((r) => r.remainingReplies ?? []);
    if (missingReplies.length > 0) {
      lines.push('', '<b>📋 Sisa Reply yang Belum Terkirim (bisa copy-paste manual):</b>');
      missingReplies.slice(0, 4).forEach((text, idx) => {
        lines.push(`${idx + 1}. <pre>${escapeHtml(text.slice(0, 495))}</pre>`);
      });
    }

    await notifyAdmin(bot, lines.join('\n'));
  } else {
    const errText = errors.map((e) => `${e.platform}: ${e.message}`).join(' | ');
    await updateQueueItem(item.id, {
      status: 'failed',
      last_error: errText,
    });

    const kb = new InlineKeyboard().text(`🔁 Retry Post #${item.id}`, `retry:${item.id}`);
    const lines = [
      `❌ <b>Gagal Posting (${escapeHtml(triggerLabel)})</b>`,
      `📦 <b>#${item.id}</b> — ${escapeHtml(item.product_name)}`,
      '',
      ...errors.map((e) => `• <b>${e.platform}:</b> <code>${escapeHtml(e.message)}</code>`),
    ];
    await notifyAdmin(bot, lines.join('\n'), kb);
  }

  return { item, results, errors };
}

export async function publishNextFromQueue(
  bot: Bot | null,
  triggerLabel: string,
): Promise<PublishExecutionSummary> {
  const settings = await getSettings();
  const claimed = await claimNextQueuedItem({ smartMix: settings.smart_queue_mixing !== false });
  if (!claimed) {
    await notifyAdmin(
      bot,
      `ℹ️ <b>Slot ${escapeHtml(triggerLabel)} dilewati</b>\nAntrean kosong. Kirim foto + link Shopee atau buat /diskusi untuk mengisi antrean.`,
    );
    return { item: null, results: [], errors: [] };
  }
  return publishItem(claimed, bot, triggerLabel);
}

export async function publishSpecificItem(
  id: number,
  bot: Bot | null,
  triggerLabel: string,
): Promise<PublishExecutionSummary> {
  const claimed = await claimQueueItemById(id);
  if (!claimed) {
    return {
      item: null,
      results: [],
      errors: [{ platform: 'system', message: `Item #${id} tidak ditemukan atau tidak dalam status queued/failed.` }],
    };
  }
  return publishItem(claimed, bot, triggerLabel);
}
