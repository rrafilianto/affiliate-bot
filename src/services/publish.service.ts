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

  for (const pub of activePublishers) {
    try {
      const res = await pub.publish(item, settings);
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

  if (results.length > 0 && errors.length === 0) {
    await updateQueueItem(item.id, {
      status: 'posted',
      posted_at: new Date().toISOString(),
      last_error: null,
    });

    const isDiscussion = item.post_type === 'discussion';
    const storyParts = 1 + (item.thread_replies?.length ?? 0);
    const slideCount = 1 + (item.extra_image_public_urls?.length ?? 0);
    const mediaLabel = slideCount > 1 ? ` | 🖼 Carousel ${slideCount} foto` : '';
    const metaLine = isDiscussion
      ? storyParts > 1
        ? `📖 <b>Utas Cerita (${storyParts} bagian)</b> | Tag: <b>${item.use_topic_tag ? 'ON' : 'OFF'}</b>`
        : `💬 <b>Post Diskusi (Teks)</b> | Tag: <b>${item.use_topic_tag ? 'ON' : 'OFF'}</b>`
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
          isDiscussion && storyParts > 1
            ? ` (+ ${storyParts - 1} Reply Utas)`
            : r.replyId
              ? ' (+ Reply Link)'
              : '';
        return `• <b>${label}:</b> ${linkPart}${replyNote}`;
      }),
    ];
    await notifyAdmin(bot, lines.join('\n'));
  } else if (results.length > 0 && errors.length > 0) {
    const errText = errors.map((e) => `${e.platform}: ${e.message}`).join(' | ');
    await updateQueueItem(item.id, {
      status: 'posted',
      posted_at: new Date().toISOString(),
      last_error: errText,
    });

    const lines = [
      `⚠️ <b>Posting Sebagian Berhasil (${escapeHtml(triggerLabel)})</b>`,
      `📦 <b>#${item.id}</b> — ${escapeHtml(item.product_name)}`,
      '',
      ...results.map((r) => `✅ <b>${r.platform}:</b> ${r.postUrl ? escapeHtml(r.postUrl) : r.postId}`),
      ...errors.map((e) => `❌ <b>${e.platform}:</b> <code>${escapeHtml(e.message)}</code>`),
    ];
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
  const claimed = await claimNextQueuedItem();
  if (!claimed) {
    await notifyAdmin(
      bot,
      `ℹ️ <b>Slot ${escapeHtml(triggerLabel)} dilewati</b>\nAntrean kosong. Kirim foto/screenshot + link Shopee untuk mengisi antrean.`,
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
