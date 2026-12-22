import { Bot, InputFile, type Context } from 'grammy';
import { getEnv } from '../config/env.js';
import { getSettings, updateSettings } from '../db/settings.repo.js';
import {
  countQueuedItems,
  createQueueDraft,
  deleteQueueItem,
  enqueueDraft,
  findDuplicateShopeeUrl,
  getQueueItemById,
  listQueuedItems,
  updateQueueItem,
} from '../db/queue.repo.js';
import {
  deleteStorageFiles,
  downloadImageFromStorage,
  uploadImageToStorage,
} from '../db/storage.repo.js';
import { extractProductFromImage, generateAffiliateCaptions } from '../services/ai.service.js';
import { prepareProductImage } from '../services/image.service.js';
import { renderBannerPng } from '../services/banner.service.js';
import { publishNextFromQueue, publishSpecificItem } from '../services/publish.service.js';
import { syncInsightsAndBuildReportHtml } from '../services/report.service.js';
import { formatCleanupSummaryHtml, runAutoCleanup } from '../services/cleanup.service.js';
import {
  formatDiagnosticsHtml,
  runDiagnostics,
  type DiagnosticScope,
} from '../services/diagnostics.service.js';
import type { BannerStyle, CaptionStyle, LinkMode, QueueItem } from '../types/index.js';
import {
  buildDraftKeyboard,
  buildDraftPreviewCaption,
  escapeHtml,
  formatHelpMessage,
  formatQueueListMessage,
  formatSettingsMessage,
} from './formatters.js';
import { calculateDiscountPercent, parseManualInput } from './parsers.js';

interface PendingLinkSession {
  shopeeUrl: string;
  rawText: string;
  expiresAt: number;
}

interface MediaGroupBuffer {
  chatId: number;
  userId: number;
  photos: Array<{ fileId: string; width: number; height: number }>;
  caption: string;
  timer: ReturnType<typeof setTimeout>;
}

const pendingLinks = new Map<number, PendingLinkSession>();
const mediaGroups = new Map<string, MediaGroupBuffer>();

async function downloadTelegramFile(bot: Bot, fileId: string): Promise<Buffer> {
  const env = getEnv();
  const file = await bot.api.getFile(fileId);
  if (!file.file_path) {
    throw new Error('Telegram tidak mengembalikan file_path gambar');
  }
  const url = `https://api.telegram.org/file/bot${env.TELEGRAM_BOT_TOKEN}/${file.file_path}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Gagal mengunduh gambar dari Telegram (HTTP ${res.status})`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function processProductSubmission(
  bot: Bot,
  chatId: number,
  userId: number,
  photos: Array<{ fileId: string; width: number; height: number }>,
  rawCaption: string,
): Promise<void> {
  const parsed = parseManualInput(rawCaption);
  const pending = pendingLinks.get(userId);
  let shopeeUrl = parsed.shopeeUrl;
  let combinedNotes = rawCaption;

  if (!shopeeUrl && pending && pending.expiresAt > Date.now()) {
    shopeeUrl = pending.shopeeUrl;
    combinedNotes = `${pending.rawText} ${rawCaption}`.trim();
    pendingLinks.delete(userId);
  }

  if (!shopeeUrl) {
    await bot.api.sendMessage(
      chatId,
      '⚠️ Link Shopee belum ditemukan.\nKirim ulang foto dengan caption berisi link Shopee, atau kirim link Shopee dulu lalu kirim fotonya.',
    );
    return;
  }

  const statusMsg = await bot.api.sendMessage(
    chatId,
    '⏳ Sedang membaca info produk (9Router Vision), membuat caption, dan merender banner…',
  );

  try {
    const settings = await getSettings();
    const manualParsed = parseManualInput(combinedNotes);

    // Download all attached photos (1 photo or 2-photo album)
    const downloaded = await Promise.all(
      photos.slice(0, 2).map(async (p) => ({
        ...p,
        buffer: await downloadTelegramFile(bot, p.fileId),
        aspectRatio: p.height / Math.max(p.width, 1),
      })),
    );

    // If 2-photo album: pick taller image (screenshot) for Vision price reading,
    // and squarer image (clean product photo) for banner visual!
    let visionPhoto = downloaded[0];
    let displayPhoto = downloaded[0];
    if (downloaded.length >= 2) {
      const sortedByTallness = [...downloaded].sort((a, b) => b.aspectRatio - a.aspectRatio);
      visionPhoto = sortedByTallness[0];
      displayPhoto = sortedByTallness[sortedByTallness.length - 1];
    }

    // 1. Extract product info via 9Router Vision (graceful fallback to manual hints if Vision fails)
    let extractedName = manualParsed.productNameHint ?? 'Produk Pilihan Shopee';
    let originalPrice = manualParsed.originalPrice;
    let promoPrice = manualParsed.promoPrice;
    let discountPercent = manualParsed.discountPercent;
    let category: string | null = null;
    let visionSaidScreenshot = false;

    try {
      const vision = await extractProductFromImage(
        visionPhoto.buffer,
        'image/jpeg',
        manualParsed.rawNotes,
      );
      visionSaidScreenshot = vision.isScreenshot;
      extractedName =
        manualParsed.productNameHint && manualParsed.productNameHint.length >= 12
          ? manualParsed.productNameHint
          : vision.productName;
      // Manual price input overrides Vision if user explicitly typed prices
      if (originalPrice === null && promoPrice === null) {
        originalPrice = vision.originalPrice;
        promoPrice = vision.promoPrice;
        discountPercent = vision.discountPercent;
      } else {
        discountPercent = calculateDiscountPercent(originalPrice, promoPrice);
      }
      category = vision.category;
    } catch (visionErr) {
      console.warn('[processProductSubmission] Vision extraction failed, fallback to manual:', visionErr);
    }

    // 2. Prepare clean product image (auto-crop if screenshot, keep clean if already product photo)
    const isAlbumWithSeparateCleanPhoto = downloaded.length >= 2 && displayPhoto !== visionPhoto;
    const preparedImg = await prepareProductImage(displayPhoto.buffer, {
      forceNoCrop: isAlbumWithSeparateCleanPhoto,
      forceScreenshotCrop: !isAlbumWithSeparateCleanPhoto && visionSaidScreenshot
        ? displayPhoto.aspectRatio >= 1.5
        : undefined,
    });

    // 3. Render banner using default style (Style B Minimalis by default)
    const bannerStyle = settings.default_banner_style;
    const linkMode = settings.default_link_mode;
    const captionStyle = settings.default_caption_style;
    const useTopicTag = settings.default_use_topic_tag;

    const bannerBuffer = await renderBannerPng({
      productImageBuffer: preparedImg.buffer,
      productName: extractedName,
      originalPrice,
      promoPrice,
      discountPercent,
      style: bannerStyle,
      linkMode,
      settings,
    });

    // 4. Generate captions via 9Router LLM
    const captions = await generateAffiliateCaptions({
      productName: extractedName,
      originalPrice,
      promoPrice,
      discountPercent,
      category,
      shopeeUrl,
      captionStyle,
      linkMode,
      useTopicTag,
      settings,
      extraHint: manualParsed.rawNotes,
    });

    // 5. Upload source image & rendered banner to Supabase Storage
    const ts = Date.now();
    const rand = Math.random().toString(36).slice(2, 7);
    const sourceUpload = await uploadImageToStorage(
      `sources/${ts}-${rand}.png`,
      preparedImg.buffer,
      'image/png',
    );
    const bannerUpload = await uploadImageToStorage(
      `rendered/${ts}-${rand}-${bannerStyle}.png`,
      bannerBuffer,
      'image/png',
    );

    // 6. Check duplicate URL warning (non-blocking)
    const duplicate = await findDuplicateShopeeUrl(shopeeUrl);
    const duplicateWarning = duplicate
      ? `Link ini mirip dengan #${duplicate.id} (status: ${duplicate.status}).`
      : null;

    // 7. Save draft to Supabase DB
    const draft = await createQueueDraft({
      telegram_user_id: userId,
      telegram_chat_id: chatId,
      shopee_url: shopeeUrl,
      product_name: extractedName,
      original_price: originalPrice,
      promo_price: promoPrice,
      discount_percent: discountPercent,
      category,
      topic_tag: captions.topicTag,
      source_image_path: sourceUpload.path,
      banner_image_path: bannerUpload.path,
      banner_public_url: bannerUpload.publicUrl,
      caption_threads: captions.threads,
      caption_x: captions.x,
      banner_style: bannerStyle,
      link_mode: linkMode,
      caption_style: captionStyle,
      use_topic_tag: useTopicTag,
    });

    // 8. Send preview photo + inline buttons
    await bot.api.sendPhoto(chatId, new InputFile(bannerBuffer, `banner-${draft.id}.png`), {
      caption: buildDraftPreviewCaption(draft, {
        duplicateWarning,
        croppedNotice: preparedImg.wasCroppedFromScreenshot,
      }),
      parse_mode: 'HTML',
      reply_markup: buildDraftKeyboard(draft),
    });

    await bot.api.deleteMessage(chatId, statusMsg.message_id).catch(() => {});
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await bot.api
      .editMessageText(
        chatId,
        statusMsg.message_id,
        `❌ Gagal memproses produk:\n<code>${escapeHtml(msg)}</code>`,
        { parse_mode: 'HTML' },
      )
      .catch(() => {});
  }
}

async function refreshPreviewMessage(ctx: Context, item: QueueItem, newBannerBuffer?: Buffer): Promise<void> {
  const caption = buildDraftPreviewCaption(item);
  const keyboard = buildDraftKeyboard(item);

  if (newBannerBuffer) {
    await ctx.editMessageMedia(
      {
        type: 'photo',
        media: new InputFile(newBannerBuffer, `banner-${item.id}-${item.banner_style}.png`),
        caption,
        parse_mode: 'HTML',
      },
      { reply_markup: keyboard },
    );
  } else {
    await ctx.editMessageCaption({
      caption,
      parse_mode: 'HTML',
      reply_markup: keyboard,
    });
  }
}

function nextCaptionStyle(current: CaptionStyle): CaptionStyle {
  const order: CaptionStyle[] = ['variatif', 'santai', 'to_the_point'];
  const idx = order.indexOf(current);
  return order[(idx + 1) % order.length];
}

export function createTelegramBot(onSettingsChanged: () => Promise<void>): Bot {
  const env = getEnv();
  const bot = new Bot(env.TELEGRAM_BOT_TOKEN);

  // Strict whitelist middleware
  bot.use(async (ctx, next) => {
    const userId = ctx.from?.id;
    if (!userId || !env.ALLOWED_TELEGRAM_USER_IDS.includes(userId)) {
      return;
    }
    await next();
  });

  // /start & /help
  bot.command(['start', 'help'], async (ctx) => {
    const settings = await getSettings();
    await ctx.reply(formatHelpMessage(settings), { parse_mode: 'HTML' });
  });

  // /antrean
  bot.command('antrean', async (ctx) => {
    const [settings, items, totalCount] = await Promise.all([
      getSettings(),
      listQueuedItems(20),
      countQueuedItems(),
    ]);
    await ctx.reply(formatQueueListMessage(items, settings, totalCount), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
  });

  // /hapus <id>
  bot.command('hapus', async (ctx) => {
    const rawId = ctx.match.trim();
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) {
      await ctx.reply('Format salah. Contoh: <code>/hapus 5</code>', { parse_mode: 'HTML' });
      return;
    }
    const deleted = await deleteQueueItem(id);
    if (!deleted) {
      await ctx.reply(`Item #${id} tidak ditemukan.`);
      return;
    }
    await deleteStorageFiles([deleted.source_image_path, deleted.banner_image_path]);
    await ctx.reply(`🗑 Item <b>#${id}</b> (${escapeHtml(deleted.product_name)}) berhasil dihapus.`, {
      parse_mode: 'HTML',
    });
  });

  // /postnow
  bot.command('postnow', async (ctx) => {
    await ctx.reply('🚀 Memproses posting 1 item teratas dari antrean…');
    await publishNextFromQueue(bot, 'Manual /postnow');
  });

  // /test [ai|threads]
  bot.command('test', async (ctx) => {
    const arg = ctx.match.trim().toLowerCase();
    let scope: DiagnosticScope = 'all';
    if (arg === 'ai' || arg === '9router') {
      scope = 'ai';
    } else if (arg === 'threads') {
      scope = 'threads';
    } else if (arg !== '') {
      await ctx.reply(
        'Format: <code>/test</code> (semua), <code>/test ai</code>, atau <code>/test threads</code>.',
        { parse_mode: 'HTML' },
      );
      return;
    }

    const wait = await ctx.reply(
      scope === 'ai'
        ? '🧠 Sedang mengetes AI 9Router (Caption & Vision)…'
        : scope === 'threads'
          ? '🧵 Sedang mengetes koneksi & izin Threads API…'
          : '🩺 Sedang mengetes Supabase, AI 9Router (Caption & Vision), dan Threads API…',
    );

    try {
      const result = await runDiagnostics(scope);
      await ctx.api.editMessageText(ctx.chat.id, wait.message_id, formatDiagnosticsHtml(result), {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.api.editMessageText(
        ctx.chat.id,
        wait.message_id,
        `❌ Gagal menjalankan test:\n<code>${escapeHtml(msg)}</code>`,
        { parse_mode: 'HTML' },
      );
    }
  });

  // /cleanup
  bot.command('cleanup', async (ctx) => {
    const wait = await ctx.reply('🧹 Membersihkan draft menggantung (>24 jam) & gambar post lama (>14 hari)…');
    try {
      const result = await runAutoCleanup();
      await ctx.api.editMessageText(
        ctx.chat.id,
        wait.message_id,
        formatCleanupSummaryHtml(result, 'Manual /cleanup'),
        { parse_mode: 'HTML' },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.api.editMessageText(
        ctx.chat.id,
        wait.message_id,
        `❌ Gagal menjalankan cleanup:\n<code>${escapeHtml(msg)}</code>`,
        { parse_mode: 'HTML' },
      );
    }
  });

  // /report
  bot.command('report', async (ctx) => {
    const wait = await ctx.reply('📊 Menarik metrik Threads Insights & menghitung perbandingan A/B…');
    try {
      const html = await syncInsightsAndBuildReportHtml(7);
      await ctx.api.editMessageText(ctx.chat.id, wait.message_id, html, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.api.editMessageText(
        ctx.chat.id,
        wait.message_id,
        `❌ Gagal membuat report:\n<code>${escapeHtml(msg)}</code>`,
        { parse_mode: 'HTML' },
      );
    }
  });

  // /setting
  bot.command('setting', async (ctx) => {
    const args = ctx.match.trim();
    const settings = await getSettings();

    if (!args) {
      await ctx.reply(formatSettingsMessage(settings), { parse_mode: 'HTML' });
      return;
    }

    const firstSpace = args.indexOf(' ');
    const key = (firstSpace === -1 ? args : args.slice(0, firstSpace)).toLowerCase();
    const value = firstSpace === -1 ? '' : args.slice(firstSpace + 1).trim();

    try {
      let scheduleChanged = false;

      if (key === 'list_prompt') {
        const lines = [
          '🧠 <b>Daftar Prompt Copywriting AI (Supabase)</b>',
          '',
          `• <b>santai:</b>\n<code>${escapeHtml(settings.caption_prompts.santai)}</code>`,
          '',
          `• <b>to_the_point:</b>\n<code>${escapeHtml(settings.caption_prompts.to_the_point)}</code>`,
          '',
          `• <b>variatif:</b>\n<code>${escapeHtml(settings.caption_prompts.variatif)}</code>`,
          '',
          'Ubah lewat chat: <code>/setting prompt santai Instruksi baru...</code>',
        ];
        await ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
        return;
      }

      if (key === 'list_reply') {
        const lines = [
          `💬 <b>Daftar Template Reply (${settings.reply_templates.length})</b>`,
          '',
          ...settings.reply_templates.map((t, i) => `${i + 1}. <code>${escapeHtml(t)}</code>`),
          '',
          'Tambah baru: <code>/setting add_reply Teks {link}</code>',
          'Hapus nomor: <code>/setting del_reply 3</code>',
        ];
        await ctx.reply(lines.join('\n'), { parse_mode: 'HTML' });
        return;
      }

      if (!value) {
        await ctx.reply('Nilai pengaturan tidak boleh kosong. Ketik /setting untuk melihat contoh format.');
        return;
      }

      switch (key) {
        case 'timezone':
          await updateSettings({ timezone: value });
          scheduleChanged = true;
          break;
        case 'digest_time':
          await updateSettings({ digest_time: value });
          scheduleChanged = true;
          break;
        case 'report_time':
          await updateSettings({ report_time: value });
          scheduleChanged = true;
          break;
        case 'post_times': {
          const times = value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          await updateSettings({ post_times: times });
          scheduleChanged = true;
          break;
        }
        case 'jitter':
          await updateSettings({ schedule_jitter_minutes: Number(value) });
          scheduleChanged = true;
          break;
        case 'banner': {
          const v = value.toUpperCase();
          if (v !== 'A' && v !== 'B') throw new Error('Nilai banner harus A atau B');
          await updateSettings({ default_banner_style: v as BannerStyle });
          break;
        }
        case 'link_mode': {
          const v = value.toLowerCase();
          if (v !== 'reply' && v !== 'caption') throw new Error('Nilai link_mode harus reply atau caption');
          await updateSettings({ default_link_mode: v as LinkMode });
          break;
        }
        case 'caption_style': {
          const v = value.toLowerCase();
          if (v !== 'santai' && v !== 'to_the_point' && v !== 'variatif') {
            throw new Error('Nilai caption_style harus santai, to_the_point, atau variatif');
          }
          await updateSettings({ default_caption_style: v as CaptionStyle });
          break;
        }
        case 'topic_tag': {
          const v = value.toLowerCase();
          if (!['on', 'off', 'true', 'false'].includes(v)) {
            throw new Error('Nilai topic_tag harus on atau off');
          }
          await updateSettings({ default_use_topic_tag: v === 'on' || v === 'true' });
          break;
        }
        case 'watermark':
          await updateSettings({ watermark_text: value });
          break;
        case 'accent_color':
          await updateSettings({ accent_color: value.toUpperCase() });
          break;
        case 'no_discount_badge':
          await updateSettings({ no_discount_badge: value.toUpperCase().slice(0, 24) });
          break;
        case 'prompt': {
          const sp = value.indexOf(' ');
          if (sp === -1) {
            throw new Error('Format: /setting prompt <santai|to_the_point|variatif> <teks instruksi>');
          }
          const styleKey = value.slice(0, sp).toLowerCase() as CaptionStyle;
          const promptText = value.slice(sp + 1).trim();
          if (!['santai', 'to_the_point', 'variatif'].includes(styleKey)) {
            throw new Error('Gaya prompt harus santai, to_the_point, atau variatif');
          }
          await updateSettings({
            caption_prompts: {
              ...settings.caption_prompts,
              [styleKey]: promptText,
            },
          });
          break;
        }
        case 'add_reply': {
          const next = [...settings.reply_templates, value];
          await updateSettings({ reply_templates: next });
          break;
        }
        case 'del_reply': {
          const idx = Number(value) - 1;
          if (!Number.isInteger(idx) || idx < 0 || idx >= settings.reply_templates.length) {
            throw new Error(`Nomor tidak valid (1-${settings.reply_templates.length})`);
          }
          if (settings.reply_templates.length <= 1) {
            throw new Error('Minimal harus tersisa 1 template reply');
          }
          const next = settings.reply_templates.filter((_, i) => i !== idx);
          await updateSettings({ reply_templates: next });
          break;
        }
        default:
          throw new Error(`Kunci pengaturan "${key}" tidak dikenal. Ketik /setting untuk daftar lengkap.`);
      }

      if (scheduleChanged) {
        await onSettingsChanged();
      }
      await ctx.reply(
        `✅ Pengaturan <code>${escapeHtml(key)}</code> berhasil diperbarui.${scheduleChanged ? '\n🔄 Jadwal cron otomatis di-reload.' : ''}`,
        { parse_mode: 'HTML' },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.reply(`❌ Gagal update setting:\n<code>${escapeHtml(msg)}</code>`, {
        parse_mode: 'HTML',
      });
    }
  });

  // Photo & Album (Media Group) handler
  bot.on('message:photo', async (ctx) => {
    const photos = ctx.message.photo;
    const largest = photos[photos.length - 1];
    const caption = ctx.message.caption ?? '';
    const mediaGroupId = ctx.message.media_group_id;
    const chatId = ctx.chat.id;
    const userId = ctx.from.id;

    if (mediaGroupId) {
      const existing = mediaGroups.get(mediaGroupId);
      if (existing) {
        clearTimeout(existing.timer);
        existing.photos.push({
          fileId: largest.file_id,
          width: largest.width,
          height: largest.height,
        });
        if (caption && !existing.caption) {
          existing.caption = caption;
        }
        existing.timer = setTimeout(() => {
          mediaGroups.delete(mediaGroupId);
          void processProductSubmission(
            bot,
            existing.chatId,
            existing.userId,
            existing.photos,
            existing.caption,
          );
        }, 1200);
        return;
      }

      const buffer: MediaGroupBuffer = {
        chatId,
        userId,
        photos: [
          {
            fileId: largest.file_id,
            width: largest.width,
            height: largest.height,
          },
        ],
        caption,
        timer: setTimeout(() => {
          mediaGroups.delete(mediaGroupId);
          void processProductSubmission(bot, chatId, userId, buffer.photos, buffer.caption);
        }, 1200),
      };
      mediaGroups.set(mediaGroupId, buffer);
      return;
    }

    await processProductSubmission(
      bot,
      chatId,
      userId,
      [{ fileId: largest.file_id, width: largest.width, height: largest.height }],
      caption,
    );
  });

  // Text handler: user sends Shopee link first, then sends photo next
  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (text.startsWith('/')) return;

    const parsed = parseManualInput(text);
    if (!parsed.shopeeUrl) {
      await ctx.reply(
        'Kirim foto/screenshot produk beserta link Shopee, atau ketik /help untuk melihat panduan.',
      );
      return;
    }

    pendingLinks.set(ctx.from.id, {
      shopeeUrl: parsed.shopeeUrl,
      rawText: text,
      expiresAt: Date.now() + 10 * 60 * 1000, // 10 minutes
    });

    await ctx.reply(
      '🔗 Link Shopee diterima! Sekarang kirim <b>foto produk</b> atau <b>screenshot halaman Shopee</b>-nya (berlaku 10 menit).',
      { parse_mode: 'HTML' },
    );
  });

  // Inline keyboard callback queries
  bot.on('callback_query:data', async (ctx) => {
    const data = ctx.callbackQuery.data;
    const [action, idStr] = data.split(':');
    const id = Number(idStr);

    if (!Number.isInteger(id) || id <= 0) {
      await ctx.answerCallbackQuery({ text: 'ID item tidak valid.' });
      return;
    }

    try {
      if (action === 'retry') {
        await ctx.answerCallbackQuery({ text: `Mencoba posting ulang #${id}…` });
        const res = await publishSpecificItem(id, bot, 'Retry Manual');
        if (!res.item && res.errors.length > 0) {
          await ctx.reply(`ℹ️ ${res.errors[0].message}`);
        }
        return;
      }

      const item = await getQueueItemById(id);
      if (!item) {
        await ctx.answerCallbackQuery({ text: 'Draft sudah tidak ditemukan.' });
        return;
      }

      if (item.status !== 'draft') {
        await ctx.answerCallbackQuery({
          text: `Item #${id} sudah berstatus "${item.status}" dan tidak bisa diubah lagi.`,
          show_alert: true,
        });
        return;
      }

      if (action === 'approve') {
        const updated = await enqueueDraft(id);
        if (!updated) {
          await ctx.answerCallbackQuery({ text: `Draft #${id} sudah diproses sebelumnya.` });
          return;
        }
        await ctx.answerCallbackQuery({ text: `✅ #${id} masuk antrean!` });
        await ctx.editMessageCaption({
          caption: `✅ <b>Masuk Antrean (#${updated.id})</b>\n📦 ${escapeHtml(updated.product_name)}\n🎨 Gaya ${updated.banner_style} | 🔗 Link: ${updated.link_mode} | ✍️ ${updated.caption_style} | 🏷️ Tag: ${updated.use_topic_tag ? 'ON' : 'OFF'}`,
          parse_mode: 'HTML',
        });
        return;
      }

      if (action === 'postdraft') {
        const queued = await enqueueDraft(id);
        if (!queued) {
          await ctx.answerCallbackQuery({ text: `Draft #${id} sudah diproses sebelumnya.` });
          return;
        }
        await ctx.answerCallbackQuery({ text: `🚀 Memposting #${id} sekarang…` });
        await ctx.editMessageCaption({
          caption: `🚀 <b>Sedang diposting sekarang (#${id})…</b>`,
          parse_mode: 'HTML',
        });
        await publishSpecificItem(id, bot, 'Instant Post');
        return;
      }

      if (action === 'cancel') {
        await deleteQueueItem(id);
        await deleteStorageFiles([item.source_image_path, item.banner_image_path]);
        await ctx.answerCallbackQuery({ text: `❌ Draft #${id} dibatalkan.` });
        await ctx.editMessageCaption({
          caption: `❌ <i>Draft #${id} dibatalkan & dihapus.</i>`,
          parse_mode: 'HTML',
        });
        return;
      }

      if (action === 'banner') {
        await ctx.answerCallbackQuery({ text: '🎨 Merender ulang banner…' });
        const settings = await getSettings();
        const nextStyle: BannerStyle = item.banner_style === 'B' ? 'A' : 'B';
        const srcBuffer = await downloadImageFromStorage(item.source_image_path);
        const newBanner = await renderBannerPng({
          productImageBuffer: srcBuffer,
          productName: item.product_name,
          originalPrice: item.original_price,
          promoPrice: item.promo_price,
          discountPercent: item.discount_percent,
          style: nextStyle,
          linkMode: item.link_mode,
          settings,
        });

        const newPath = `rendered/${Date.now()}-${item.id}-${nextStyle}.png`;
        const uploaded = await uploadImageToStorage(newPath, newBanner, 'image/png');
        const oldPath = item.banner_image_path;

        const updated = await updateQueueItem(id, {
          banner_style: nextStyle,
          banner_image_path: uploaded.path,
          banner_public_url: uploaded.publicUrl,
        });

        await deleteStorageFiles([oldPath]);
        await refreshPreviewMessage(ctx, updated, newBanner);
        return;
      }

      if (action === 'regen' || action === 'linkmode' || action === 'capstyle') {
        await ctx.answerCallbackQuery({ text: '🔄 Memperbarui caption via 9Router…' });
        const settings = await getSettings();
        const nextLinkMode: LinkMode =
          action === 'linkmode' ? (item.link_mode === 'reply' ? 'caption' : 'reply') : item.link_mode;
        const nextCapStyle: CaptionStyle =
          action === 'capstyle' ? nextCaptionStyle(item.caption_style) : item.caption_style;

        const captions = await generateAffiliateCaptions({
          productName: item.product_name,
          originalPrice: item.original_price,
          promoPrice: item.promo_price,
          discountPercent: item.discount_percent,
          category: item.category,
          shopeeUrl: item.shopee_url,
          captionStyle: nextCapStyle,
          linkMode: nextLinkMode,
          useTopicTag: item.use_topic_tag,
          settings,
        });

        // If Style A is active and link_mode changed, re-render banner so CTA text stays accurate
        let newBannerBuffer: Buffer | undefined;
        let bannerPatch: { banner_image_path?: string; banner_public_url?: string } = {};
        let oldBannerPath: string | null = null;

        if (action === 'linkmode' && item.banner_style === 'A') {
          const srcBuffer = await downloadImageFromStorage(item.source_image_path);
          newBannerBuffer = await renderBannerPng({
            productImageBuffer: srcBuffer,
            productName: item.product_name,
            originalPrice: item.original_price,
            promoPrice: item.promo_price,
            discountPercent: item.discount_percent,
            style: 'A',
            linkMode: nextLinkMode,
            settings,
          });
          const newPath = `rendered/${Date.now()}-${item.id}-A.png`;
          const uploaded = await uploadImageToStorage(newPath, newBannerBuffer, 'image/png');
          oldBannerPath = item.banner_image_path;
          bannerPatch = {
            banner_image_path: uploaded.path,
            banner_public_url: uploaded.publicUrl,
          };
        }

        const updated = await updateQueueItem(id, {
          link_mode: nextLinkMode,
          caption_style: nextCapStyle,
          caption_threads: captions.threads,
          caption_x: captions.x,
          topic_tag: captions.topicTag ?? item.topic_tag,
          ...bannerPatch,
        });

        if (oldBannerPath) {
          await deleteStorageFiles([oldBannerPath]);
        }
        await refreshPreviewMessage(ctx, updated, newBannerBuffer);
        return;
      }

      if (action === 'tag') {
        const updated = await updateQueueItem(id, {
          use_topic_tag: !item.use_topic_tag,
        });
        await ctx.answerCallbackQuery({
          text: `🏷️ Topic Tag: ${updated.use_topic_tag ? 'ON' : 'OFF'}`,
        });
        await refreshPreviewMessage(ctx, updated);
        return;
      }

      await ctx.answerCallbackQuery({ text: 'Aksi tidak dikenal.' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[callback:${data}] error:`, err);
      await ctx.answerCallbackQuery({ text: `Error: ${msg.slice(0, 180)}`, show_alert: true }).catch(() => {});
    }
  });

  bot.catch((err) => {
    console.error('[telegram-bot] Unhandled error:', err);
  });

  return bot;
}
