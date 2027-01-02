import { Bot, InputFile, type Context } from 'grammy';
import { getEnv } from '../config/env.js';
import { getSettings, updateSettings } from '../db/settings.repo.js';
import {
  bumpQueueItemPriority,
  countQueuedItems,
  createQueueDraft,
  deleteQueueItem,
  enqueueDraft,
  findDuplicateShopeeUrl,
  getQueueItemById,
  listFailedItems,
  listQueuedItems,
  reopenQueueItemAsDraft,
  updateQueueItem,
} from '../db/queue.repo.js';
import {
  getIncomingCommentById,
  updateIncomingComment,
} from '../db/comments.repo.js';
import { getThreadsSuccessLogByQueueItemId } from '../db/logs.repo.js';
import {
  manageThreadsReplyVisibility,
  replyToThreadsComment,
} from '../publishers/threads.publisher.js';
import {
  DEFAULT_MAX_COMMENT_NOTIFS_PER_CYCLE,
  deliverPendingCommentsToTelegram,
  formatCommentSyncErrorSummary,
  generateAndSaveCommentDraft,
  resolveCommentConversationHistory,
  syncIncomingComments,
} from '../services/comments.service.js';
import {
  deleteStorageFiles,
  downloadImageFromStorage,
  uploadImageToStorage,
} from '../db/storage.repo.js';
import {
  adaptCaptionForLinkMode,
  generateAffiliateCaptions,
  generateDiscussionPost,
  generateReplySuggestions,
  generateSoftSellReply,
} from '../services/ai.service.js';
import { prepareProductImage } from '../services/image.service.js';
import { renderBannerPng } from '../services/banner.service.js';
import { publishSpecificItem } from '../services/publish.service.js';
import { syncInsightsAndBuildReportHtml } from '../services/report.service.js';
import { formatCleanupSummaryHtml, runAutoCleanup } from '../services/cleanup.service.js';
import {
  formatDiagnosticsHtml,
  runDiagnostics,
  type DiagnosticScope,
} from '../services/diagnostics.service.js';
import {
  buildTrendingContextSnippet,
  buildTrendingKeyboard,
  fetchTrendingReport,
  formatTrendingHtml,
  pickTrendingFocus,
  TRENDING_NICHES,
} from '../services/trending.service.js';
import type {
  BannerStyle,
  CaptionStyle,
  DiscussionMode,
  LinkMode,
  QueueItem,
} from '../types/index.js';
import {
  buildBatchStockSummaryHtml,
  buildBatchStockSummaryKeyboard,
  buildDiscussionKeyboard,
  buildDiscussionPreviewHtml,
  buildDraftEditKeyboard,
  buildDraftKeyboard,
  buildDraftPreviewCaption,
  buildIncomingCommentKeyboard,
  buildPendingProductNoPhotoKeyboard,
  buildQueueKeyboard,
  buildReplyAssistKeyboard,
  buildReportKeyboard,
  buildUnhideCommentKeyboard,
  buildViralSoftSellPreviewKeyboard,
  discussionModeToCaptionStyle,
  escapeHtml,
  formatHelpMessage,
  formatIncomingCommentHtml,
  formatQueueListMessage,
  formatReplyAssistHtml,
  formatTemplateMessage,
  formatViralSoftSellPreviewHtml,
  getDiscussionModeFromItem,
  getReplyPhotoCount,
  isTextOnlyProduct,
  nextDiscussionMode,
} from './formatters.js';
import {
  bannerStyleName,
  buildCancelInputKeyboard,
  getSettingInputPrompt,
  linkModeFullLabel,
  linkModeShortLabel,
  nextBannerStyle,
  nextLinkMode,
  renderSettingsMenu,
  type SettingInputField,
  type SettingsView,
} from './settings.menu.js';
import {
  extractShopeeUrl,
  formatRupiah,
  parsePriceInputLine,
  parseProductSubmissionText,
  parseReportDaysArg,
  parseStockCommandArgs,
  type ParsedProductInput,
} from './parsers.js';

interface PendingSubmissionSession {
  parsed: ParsedProductInput;
  rawText: string;
  expiresAt: number;
}

type DraftEditField = 'name' | 'price' | 'caption' | 'softsell' | 'topic';

type PendingInputState =
  | {
      kind: 'setting';
      field: SettingInputField;
      returnView: SettingsView;
      menuChatId: number;
      menuMessageId: number;
      promptMessageId: number;
      expiresAt: number;
    }
  | {
      kind: 'draft_edit';
      draftId: number;
      field: DraftEditField;
      previewChatId: number;
      previewMessageId: number;
      promptMessageId: number;
      expiresAt: number;
    }
  | {
      kind: 'reply_assist';
      promptMessageId: number;
      expiresAt: number;
    }
  | {
      kind: 'comment_reply_edit';
      commentDbId: number;
      previewChatId: number;
      previewMessageId: number;
      promptMessageId: number;
      expiresAt: number;
    }
  | {
      kind: 'comment_add_link';
      commentDbId: number;
      previewChatId: number;
      previewMessageId: number;
      promptMessageId: number;
      expiresAt: number;
    }
  | {
      kind: 'viral_softsell_link';
      queueItemId: number;
      targetPostId: string;
      postTitle: string;
      postUrl: string | null;
      existingShopeeUrl: string | null;
      storyParts: string[];
      promptMessageId: number;
      expiresAt: number;
    }
  | {
      kind: 'viral_softsell_edit';
      sessionKey: string;
      previewChatId: number;
      previewMessageId: number;
      promptMessageId: number;
      expiresAt: number;
    }
  | {
      kind: 'discussion_reply_photo';
      draftId: number;
      previewChatId: number;
      previewMessageId: number;
      promptMessageId: number;
      expiresAt: number;
    };

type DiscussionReplyPhotoInput = Extract<PendingInputState, { kind: 'discussion_reply_photo' }>;

interface ReplyAssistSession {
  postText?: string;
  screenshotBuffer?: Buffer;
  extraHint?: string;
  shopeeUrl?: string | null;
  seenOptions: string[];
  expiresAt: number;
}

interface ViralSoftSellSession {
  queueItemId: number;
  targetPostId: string;
  postTitle: string;
  postUrl: string | null;
  storyParts: string[];
  productHint?: string;
  shopeeUrl: string;
  replyText: string;
  expiresAt: number;
}

interface MediaGroupBuffer {
  chatId: number;
  userId: number;
  photos: Array<{ messageId: number; fileId: string }>;
  caption: string;
  discussionPhotoInput?: DiscussionReplyPhotoInput;
  timer: ReturnType<typeof setTimeout>;
}

const pendingSubmissions = new Map<number, PendingSubmissionSession>();
const pendingInputs = new Map<number, PendingInputState>();
const mediaGroups = new Map<string, MediaGroupBuffer>();
// Tracks rotating trending-product cursor per (chatId:niche) and previously shown ideas per draftId
const discussionTrendCursors = new Map<string, number>();
const draftSeenIdeas = new Map<number, string[]>();
const replyAssistSessions = new Map<string, ReplyAssistSession>();
const viralSoftSellSessions = new Map<string, ViralSoftSellSession>();

function pruneViralSoftSellSessions(): void {
  const now = Date.now();
  for (const [key, sess] of viralSoftSellSessions.entries()) {
    if (sess.expiresAt <= now) {
      viralSoftSellSessions.delete(key);
    }
  }
  while (viralSoftSellSessions.size > 15) {
    const oldestKey = viralSoftSellSessions.keys().next().value;
    if (!oldestKey) break;
    viralSoftSellSessions.delete(oldestKey);
  }
}

function pruneReplyAssistSessions(): void {
  const now = Date.now();
  for (const [key, sess] of replyAssistSessions.entries()) {
    if (sess.expiresAt <= now) {
      replyAssistSessions.delete(key);
    }
  }
  while (replyAssistSessions.size > 15) {
    const oldestKey = replyAssistSessions.keys().next().value;
    if (!oldestKey) break;
    replyAssistSessions.delete(oldestKey);
  }
}

async function runReplyAssist(
  bot: Bot,
  chatId: number,
  params: { rawText?: string; screenshotBuffer?: Buffer },
): Promise<void> {
  const raw = params.rawText?.trim() ?? '';
  const shopeeUrl = raw ? extractShopeeUrl(raw) : null;
  const cleanedText = shopeeUrl ? raw.replaceAll(shopeeUrl, '').trim() : raw;
  const isImage = Boolean(params.screenshotBuffer);

  const wait = await bot.api.sendMessage(
    chatId,
    isImage
      ? '👁️ Sedang membaca screenshot post Threads &amp; merangkai 3 opsi balasan…'
      : '💬 Sedang merangkai 3 opsi balasan natural via AI…',
    { parse_mode: 'HTML' },
  );

  try {
    const result = await generateReplySuggestions({
      postText: isImage ? undefined : cleanedText,
      screenshotBuffer: params.screenshotBuffer,
      extraHint: isImage && cleanedText ? cleanedText : undefined,
      shopeeUrl,
    });

    pruneReplyAssistSessions();
    const sessionKey = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    replyAssistSessions.set(sessionKey, {
      postText: isImage ? undefined : cleanedText,
      screenshotBuffer: params.screenshotBuffer,
      extraHint: isImage && cleanedText ? cleanedText : undefined,
      shopeeUrl,
      seenOptions: result.options.map((o) => o.text),
      expiresAt: Date.now() + 30 * 60 * 1000,
    });

    await bot.api.editMessageText(chatId, wait.message_id, formatReplyAssistHtml(result), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: buildReplyAssistKeyboard(sessionKey),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await bot.api
      .editMessageText(
        chatId,
        wait.message_id,
        `❌ Gagal membuat opsi balasan:\n<code>${escapeHtml(msg)}</code>`,
        { parse_mode: 'HTML' },
      )
      .catch(() => {});
  }
}

function nextDiscussionCursor(chatId: number, nicheTopic: string): number {
  const key = `${chatId}:${nicheTopic.trim().toLowerCase() || 'umum'}`;
  const current = discussionTrendCursors.get(key) ?? -1;
  const next = current + 1;
  discussionTrendCursors.set(key, next);
  return next;
}

function recordDraftSeenIdea(draftId: number, summary: string): string[] {
  const clean = summary.replace(/\s+/g, ' ').trim();
  const prev = draftSeenIdeas.get(draftId) ?? [];
  const next = clean ? [...prev, clean].slice(-6) : prev;
  draftSeenIdeas.set(draftId, next);
  return next;
}

function formatDiscussionDraftTitle(
  mode: DiscussionMode,
  topic: string,
  focusName?: string | null,
  topicTag?: string | null,
): string {
  const prefix = mode === 'cerita' ? 'Cerita' : mode === 'spill' ? 'Spill' : 'Diskusi';
  const subject = focusName?.trim() || topic.trim() || topicTag?.trim() || 'Belanja Hemat';
  return `${prefix}: ${subject.slice(0, 60)}`;
}

async function runBatchStockGeneration(
  bot: Bot,
  chatId: number,
  userId: number,
  count: number,
  topic: string,
): Promise<void> {
  const modeCycle: DiscussionMode[] = ['obrolan', 'spill', 'cerita'];
  const statusMsg = await bot.api.sendMessage(
    chatId,
    topic
      ? `📦 Sedang menyiapkan <b>${count} draft</b> konten organik topik <b>${escapeHtml(topic)}</b> (Obrolan / Spill / Cerita)…`
      : `📦 Sedang mengambil tren &amp; menyiapkan <b>${count} draft</b> konten organik dari produk berbeda…`,
    { parse_mode: 'HTML' },
  );

  const settings = await getSettings();
  let trendReport = null;
  try {
    trendReport = await fetchTrendingReport(topic);
  } catch (err) {
    console.warn('[stok] Gagal ambil tren, lanjut tanpa konteks tren:', err);
  }

  const createdDrafts: QueueItem[] = [];
  const batchSeen: string[] = [];
  let failedCount = 0;

  for (let i = 0; i < count; i++) {
    const mode = modeCycle[i % modeCycle.length];
    try {
      let focusProductLine: string | undefined;
      let focusProductName: string | undefined;
      let trendingContext: string | undefined;

      if (trendReport) {
        const cursor = nextDiscussionCursor(chatId, topic);
        const focus = pickTrendingFocus(trendReport, cursor, {
          allowFallbackCategories: !topic,
        });
        if (focus) {
          focusProductLine = focus.promptLine;
          focusProductName = focus.name;
        } else {
          const snippet = buildTrendingContextSnippet(trendReport);
          if (snippet) trendingContext = snippet;
        }
      }

      const generated = await generateDiscussionPost({
        topic: topic || undefined,
        mode,
        trendingContext,
        focusProduct: focusProductLine,
        avoidPrevious: batchSeen.length > 0 ? batchSeen : undefined,
        settings,
      });

      const title = formatDiscussionDraftTitle(mode, topic, focusProductName, generated.topicTag);
      const draft = await createQueueDraft({
        telegram_user_id: userId,
        telegram_chat_id: chatId,
        post_type: 'discussion',
        shopee_url: '',
        product_name: title,
        original_price: null,
        promo_price: null,
        discount_percent: null,
        category: topic || null,
        topic_tag: generated.topicTag,
        source_image_path: '',
        banner_image_path: '',
        banner_public_url: '',
        extra_image_paths: [],
        extra_image_public_urls: [],
        caption_threads: generated.threads,
        caption_x: generated.x,
        thread_replies: generated.replies ?? [],
        banner_style: 'P',
        link_mode: 'caption',
        caption_style: discussionModeToCaptionStyle(mode),
        use_topic_tag: settings.default_use_topic_tag,
      });

      const seenLine = `${focusProductName ?? title} — ${draft.caption_threads}`;
      batchSeen.push(seenLine);
      recordDraftSeenIdea(draft.id, seenLine);
      createdDrafts.push(draft);

      await bot.api.sendMessage(chatId, buildDiscussionPreviewHtml(draft), {
        parse_mode: 'HTML',
        reply_markup: buildDiscussionKeyboard(draft),
      });
    } catch (err) {
      failedCount += 1;
      console.error(`[stok] Gagal generate draft #${i + 1}:`, err);
    }
  }

  await bot.api.deleteMessage(chatId, statusMsg.message_id).catch(() => {});

  if (createdDrafts.length === 0) {
    await bot.api.sendMessage(
      chatId,
      '❌ Gagal membuat batch stok konten. Cek koneksi AI dengan /test ai.',
    );
    return;
  }

  await bot.api.sendMessage(
    chatId,
    buildBatchStockSummaryHtml(createdDrafts, failedCount, topic),
    {
      parse_mode: 'HTML',
      reply_markup: buildBatchStockSummaryKeyboard(createdDrafts.map((d) => d.id)),
    },
  );
}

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

async function handleDiscussionReplyPhotos(
  bot: Bot,
  chatId: number,
  userId: number,
  photoFileIds: string[],
  input: DiscussionReplyPhotoInput,
): Promise<void> {
  pendingInputs.delete(userId);
  const cappedIds = photoFileIds.slice(0, 10);
  await bot.api
    .editMessageText(
      chatId,
      input.promptMessageId,
      `⏳ Mengunggah ${cappedIds.length} foto asli polos ke Reply penutup draft #${input.draftId}…`,
    )
    .catch(() => {});

  try {
    const item = await getQueueItemById(input.draftId);
    if (!item || item.status !== 'draft' || item.post_type !== 'discussion') {
      await bot.api.deleteMessage(chatId, input.promptMessageId).catch(() => {});
      await bot.api.sendMessage(chatId, '⚠️ Draft diskusi sudah tidak tersedia atau sudah diproses.');
      return;
    }

    const rawBuffers = await Promise.all(
      cappedIds.map((fileId) => downloadTelegramFile(bot, fileId)),
    );
    const ts = Date.now();
    const rand = Math.random().toString(36).slice(2, 7);

    const uploads = await Promise.all(
      rawBuffers.map(async (buf, idx) => {
        const prepared = await prepareProductImage(buf);
        const path =
          idx === 0
            ? `sources/${ts}-${rand}-disc-1.png`
            : `extras/${ts}-${rand}-disc-${idx + 1}.png`;
        return uploadImageToStorage(path, prepared.buffer, 'image/png');
      }),
    );

    const oldPaths = [item.banner_image_path, ...(item.extra_image_paths ?? [])].filter((p) =>
      Boolean(p && p.trim()),
    );

    const [firstUpload, ...restUploads] = uploads;
    const updated = await updateQueueItem(item.id, {
      banner_image_path: firstUpload.path,
      banner_public_url: firstUpload.publicUrl,
      extra_image_paths: restUploads.map((u) => u.path),
      extra_image_public_urls: restUploads.map((u) => u.publicUrl),
    });

    if (oldPaths.length > 0) {
      await deleteStorageFiles(oldPaths);
    }

    await bot.api.deleteMessage(chatId, input.promptMessageId).catch(() => {});
    await bot.api
      .editMessageText(
        input.previewChatId,
        input.previewMessageId,
        buildDiscussionPreviewHtml(updated),
        {
          parse_mode: 'HTML',
          reply_markup: buildDiscussionKeyboard(updated),
        },
      )
      .catch(() => {});

    await bot.api.sendMessage(
      chatId,
      `✅ <b>${uploads.length} foto asli polos</b> ditambahkan ke Reply penutup draft <b>#${updated.id}</b>!`,
      { parse_mode: 'HTML' },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await bot.api
      .editMessageText(
        chatId,
        input.promptMessageId,
        `❌ Gagal mengunggah foto reply:\n<code>${escapeHtml(msg)}</code>`,
        { parse_mode: 'HTML' },
      )
      .catch(() => {});
  }
}

async function processProductSubmission(
  bot: Bot,
  chatId: number,
  userId: number,
  photoFileIds: string[],
  rawCaption: string,
): Promise<void> {
  const pending = pendingSubmissions.get(userId);
  let combinedText = rawCaption.trim();

  if (pending && pending.expiresAt > Date.now()) {
    combinedText = combinedText ? `${pending.rawText}\n${combinedText}` : pending.rawText;
  }

  const parsed = parseProductSubmissionText(combinedText);
  const missingFields: string[] = [];
  if (!parsed.productName) missingFields.push('<b>Nama</b>');
  if (!parsed.shopeeUrl) missingFields.push('<b>Link</b>');

  if (missingFields.length > 0) {
    await bot.api.sendMessage(
      chatId,
      `⚠️ Format belum lengkap — bagian ${missingFields.join(' & ')} belum ditemukan.\n\n${formatTemplateMessage()}`,
      { parse_mode: 'HTML' },
    );
    return;
  }

  pendingSubmissions.delete(userId);
  const productName = parsed.productName!;
  const shopeeUrl = parsed.shopeeUrl!;
  const cappedFileIds = photoFileIds.slice(0, 10);
  const isCarousel = cappedFileIds.length >= 2;

  const statusMsg = await bot.api.sendMessage(
    chatId,
    isCarousel
      ? `⏳ Sedang memproses Carousel (${cappedFileIds.length} foto), membuat caption AI, & merender banner Slide 1…`
      : '⏳ Sedang membuat caption AI dan merender banner dari foto asli…',
  );

  try {
    const settings = await getSettings();
    const rawBuffers = await Promise.all(
      cappedFileIds.map((fileId) => downloadTelegramFile(bot, fileId)),
    );

    // 1. Prepare Slide 1 original photo cleanly (no screenshot cropping)
    const preparedSlide1 = await prepareProductImage(rawBuffers[0]);

    // 2. Render banner for Slide 1 using default style (Style B Minimalis by default)
    const bannerStyle = settings.default_banner_style;
    const linkMode = settings.default_link_mode;
    const captionStyle = settings.default_caption_style;
    const useTopicTag = settings.default_use_topic_tag;

    const bannerBuffer = await renderBannerPng({
      productImageBuffer: preparedSlide1.buffer,
      productName,
      originalPrice: parsed.originalPrice,
      promoPrice: parsed.promoPrice,
      discountPercent: parsed.discountPercent,
      style: bannerStyle,
      settings,
    });

    // 3. Generate captions via 9Router LLM
    const captions = await generateAffiliateCaptions({
      productName,
      originalPrice: parsed.originalPrice,
      promoPrice: parsed.promoPrice,
      discountPercent: parsed.discountPercent,
      category: parsed.category,
      shopeeUrl,
      captionStyle,
      linkMode,
      useTopicTag,
      settings,
      extraHint: parsed.notes ?? undefined,
    });

    // 4. Upload Slide 1 source + banner, plus Slides 2..N clean original photos to Supabase Storage
    const ts = Date.now();
    const rand = Math.random().toString(36).slice(2, 7);
    const [sourceUpload, bannerUpload] = await Promise.all([
      uploadImageToStorage(`sources/${ts}-${rand}.png`, preparedSlide1.buffer, 'image/png'),
      uploadImageToStorage(
        `rendered/${ts}-${rand}-${bannerStyle}.png`,
        bannerBuffer,
        'image/png',
      ),
    ]);

    const extraImagePaths: string[] = [];
    const extraImagePublicUrls: string[] = [];

    if (rawBuffers.length >= 2) {
      const extraUploads = await Promise.all(
        rawBuffers.slice(1).map(async (buf, idx) => {
          const preparedExtra = await prepareProductImage(buf);
          return uploadImageToStorage(
            `extras/${ts}-${rand}-${idx + 2}.png`,
            preparedExtra.buffer,
            'image/png',
          );
        }),
      );
      for (const up of extraUploads) {
        extraImagePaths.push(up.path);
        extraImagePublicUrls.push(up.publicUrl);
      }
    }

    // 5. Check duplicate URL warning (non-blocking)
    const duplicate = await findDuplicateShopeeUrl(shopeeUrl);
    const duplicateWarning = duplicate
      ? `Link ini mirip dengan #${duplicate.id} (status: ${duplicate.status}).`
      : null;

    // 6. Save draft to Supabase DB
    const draft = await createQueueDraft({
      telegram_user_id: userId,
      telegram_chat_id: chatId,
      post_type: 'product',
      shopee_url: shopeeUrl,
      product_name: productName,
      original_price: parsed.originalPrice,
      promo_price: parsed.promoPrice,
      discount_percent: parsed.discountPercent,
      category: parsed.category,
      topic_tag: captions.topicTag,
      source_image_path: sourceUpload.path,
      banner_image_path: bannerUpload.path,
      banner_public_url: bannerUpload.publicUrl,
      extra_image_paths: extraImagePaths,
      extra_image_public_urls: extraImagePublicUrls,
      caption_threads: captions.threads,
      caption_x: captions.x,
      thread_replies: [],
      banner_style: bannerStyle,
      link_mode: linkMode,
      caption_style: captionStyle,
      use_topic_tag: useTopicTag,
    });

    // 7. Send preview photo (Slide 1) + inline buttons
    await bot.api.sendPhoto(chatId, new InputFile(bannerBuffer, `banner-${draft.id}.png`), {
      caption: buildDraftPreviewCaption(draft, { duplicateWarning }),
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

  if (isTextOnlyProduct(item) && !newBannerBuffer) {
    await ctx.editMessageText(caption, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard,
    });
    return;
  }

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

async function sendEditableDraftCard(bot: Bot, chatId: number, item: QueueItem): Promise<void> {
  if (item.post_type === 'discussion') {
    await bot.api.sendMessage(chatId, buildDiscussionPreviewHtml(item), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: buildDiscussionKeyboard(item),
    });
    return;
  }

  const caption = buildDraftPreviewCaption(item);
  const keyboard = buildDraftKeyboard(item);

  if (isTextOnlyProduct(item)) {
    await bot.api.sendMessage(chatId, caption, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard,
    });
    return;
  }

  try {
    if (item.banner_image_path) {
      const bannerBuf = await downloadImageFromStorage(item.banner_image_path);
      await bot.api.sendPhoto(chatId, new InputFile(bannerBuf, `banner-${item.id}.png`), {
        caption,
        parse_mode: 'HTML',
        reply_markup: keyboard,
      });
      return;
    }
    if (item.banner_public_url) {
      await bot.api.sendPhoto(chatId, item.banner_public_url, {
        caption,
        parse_mode: 'HTML',
        reply_markup: keyboard,
      });
      return;
    }
  } catch (err) {
    console.warn(`[antrean:edit] Gagal kirim foto preview #${item.id}, fallback teks:`, err);
  }

  await bot.api.sendMessage(chatId, caption, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: keyboard,
  });
}

async function reopenAndSendDraftCard(
  bot: Bot,
  chatId: number,
  itemId: number,
): Promise<{ ok: boolean; reopened: boolean; message: string }> {
  const reopened = await reopenQueueItemAsDraft(itemId);
  if (reopened) {
    await sendEditableDraftCard(bot, chatId, reopened);
    return {
      ok: true,
      reopened: true,
      message: `✏️ #${itemId} dibuka ke mode edit. Selesai edit, tap ✅ Masuk Antrean lagi.`,
    };
  }

  const existing = await getQueueItemById(itemId);
  if (!existing) {
    return { ok: false, reopened: false, message: `Item #${itemId} tidak ditemukan.` };
  }
  if (existing.status === 'draft') {
    await sendEditableDraftCard(bot, chatId, existing);
    return {
      ok: true,
      reopened: false,
      message: `✏️ #${itemId} sudah dalam mode draft — preview dibuka kembali.`,
    };
  }
  if (existing.status === 'posting') {
    return {
      ok: false,
      reopened: false,
      message: `⏳ Item #${itemId} sedang diposting sekarang, tidak bisa diedit.`,
    };
  }
  if (existing.status === 'posted') {
    return {
      ok: false,
      reopened: false,
      message: `✅ Item #${itemId} sudah terposting di Threads.`,
    };
  }
  return {
    ok: false,
    reopened: false,
    message: `Item #${itemId} berstatus "${existing.status}" dan tidak bisa diedit.`,
  };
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

  // /format
  bot.command('format', async (ctx) => {
    await ctx.reply(formatTemplateMessage(), { parse_mode: 'HTML' });
  });

  // /trending [niche opsional] — free trending research via YouTube Data API v3 + Google Trends ID RSS
  bot.command('trending', async (ctx) => {
    const rawNiche = ctx.match.trim();
    const matchedPreset = TRENDING_NICHES.find(
      (n) => n.key === rawNiche.toLowerCase(),
    );
    const activeKey = rawNiche ? (matchedPreset?.key ?? rawNiche.toLowerCase()) : 'umum';

    const wait = await ctx.reply(
      rawNiche
        ? `🔥 Sedang meriset produk trending niche <b>${escapeHtml(rawNiche)}</b> (YouTube ID + Google Trends)…`
        : '🔥 Sedang meriset produk trending Indonesia 7 hari terakhir (YouTube ID + Google Trends)…',
      { parse_mode: 'HTML' },
    );

    try {
      const report = await fetchTrendingReport(rawNiche);
      await ctx.api.editMessageText(ctx.chat.id, wait.message_id, formatTrendingHtml(report), {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: buildTrendingKeyboard(activeKey),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.api.editMessageText(
        ctx.chat.id,
        wait.message_id,
        `❌ Gagal mengambil data trending:\n<code>${escapeHtml(msg)}</code>`,
        { parse_mode: 'HTML' },
      );
    }
  });

  // /diskusi [spill|cerita] [topik opsional] — organic discussion, recommendation-bait, or 4-part story thread
  bot.command('diskusi', async (ctx) => {
    const rawArg = ctx.match.trim();
    let mode: DiscussionMode = 'obrolan';
    let topic = rawArg;

    if (/^spill(?:\s|$)/i.test(rawArg)) {
      mode = 'spill';
      topic = rawArg.replace(/^spill\s*/i, '').trim();
    } else if (/^(?:cerita|utas|story)(?:\s|$)/i.test(rawArg)) {
      mode = 'cerita';
      topic = rawArg.replace(/^(?:cerita|utas|story)\s*/i, '').trim();
    }

    const waitText =
      mode === 'cerita'
        ? topic
          ? `📖 Sedang menyusun utas cerita bersambung 4 bagian tentang <b>${escapeHtml(topic)}</b>…`
          : '📖 Sedang membaca tren & menyusun utas cerita bersambung 4 bagian untuk Threads…'
        : mode === 'spill'
          ? topic
            ? `🎯 Sedang meriset tren & membuat post minta rekomendasi (spill) tentang <b>${escapeHtml(topic)}</b>…`
            : '🎯 Sedang membaca tren & membuat post minta rekomendasi (spill) untuk memancing komentar…'
          : topic
            ? `💬 Sedang meriset tren & membuat ide post diskusi tentang <b>${escapeHtml(topic)}</b>…`
            : '💬 Sedang membaca tren minggu ini & membuat ide post diskusi organik untuk Threads…';

    const wait = await ctx.reply(waitText, { parse_mode: 'HTML' });

    try {
      const settings = await getSettings();
      let trendingContext: string | undefined;
      let focusProductLine: string | undefined;
      let focusProductName: string | undefined;
      try {
        const trendReport = await fetchTrendingReport(topic);
        const cursor = nextDiscussionCursor(ctx.chat.id, topic);
        const focus = pickTrendingFocus(trendReport, cursor, {
          allowFallbackCategories: !topic,
        });
        if (focus) {
          focusProductLine = focus.promptLine;
          focusProductName = focus.name;
        } else {
          const snippet = buildTrendingContextSnippet(trendReport);
          if (snippet) trendingContext = snippet;
        }
      } catch (trendErr) {
        console.warn('[diskusi] Gagal ambil konteks tren, fallback ke mode umum:', trendErr);
      }

      const generated = await generateDiscussionPost({
        topic: topic || undefined,
        mode,
        trendingContext,
        focusProduct: focusProductLine,
        settings,
      });

      const draft = await createQueueDraft({
        telegram_user_id: ctx.from!.id,
        telegram_chat_id: ctx.chat.id,
        post_type: 'discussion',
        shopee_url: '',
        product_name: formatDiscussionDraftTitle(mode, topic, focusProductName, generated.topicTag),
        original_price: null,
        promo_price: null,
        discount_percent: null,
        category: topic || null,
        topic_tag: generated.topicTag,
        source_image_path: '',
        banner_image_path: '',
        banner_public_url: '',
        extra_image_paths: [],
        extra_image_public_urls: [],
        caption_threads: generated.threads,
        caption_x: generated.x,
        thread_replies: generated.replies ?? [],
        banner_style: 'P',
        link_mode: 'caption',
        caption_style: discussionModeToCaptionStyle(mode),
        use_topic_tag: settings.default_use_topic_tag,
      });
      recordDraftSeenIdea(draft.id, `${focusProductName ?? draft.product_name} — ${draft.caption_threads}`);

      await ctx.api.editMessageText(
        ctx.chat.id,
        wait.message_id,
        buildDiscussionPreviewHtml(draft),
        {
          parse_mode: 'HTML',
          reply_markup: buildDiscussionKeyboard(draft),
        },
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.api.editMessageText(
        ctx.chat.id,
        wait.message_id,
        `❌ Gagal membuat post diskusi:\n<code>${escapeHtml(msg)}</code>`,
        { parse_mode: 'HTML' },
      );
    }
  });

  // /stok [1-6] [topik opsional] — batch-generate multiple organic drafts across different trending products
  bot.command('stok', async (ctx) => {
    const parsed = parseStockCommandArgs(ctx.match);
    if (parsed.clamped) {
      await ctx.reply(`ℹ️ Jumlah batch disesuaikan menjadi <b>${parsed.count} draft</b> (maksimal 6 per perintah).`, {
        parse_mode: 'HTML',
      });
    }
    await runBatchStockGeneration(bot, ctx.chat.id, ctx.from!.id, parsed.count, parsed.topic);
  });

  // /balas [teks post orang] — fast AI reply assistant (supports text, screenshot, or interactive prompt)
  bot.command('balas', async (ctx) => {
    const rawText = ctx.match.trim();
    if (rawText) {
      await runReplyAssist(bot, ctx.chat.id, { rawText });
      return;
    }

    const userId = ctx.from!.id;
    const prev = pendingInputs.get(userId);
    if (prev) {
      await ctx.api.deleteMessage(ctx.chat.id, prev.promptMessageId).catch(() => {});
    }

    const sent = await ctx.reply(
      [
        '💬 <b>Asisten Balas Cepat Threads</b>',
        '',
        'Kirim <b>teks postingan orang</b> atau <b>screenshot post Threads</b> yang ingin dibalas di pesan berikutnya (berlaku 10 menit).',
        '',
        '<i>Tips:</i>',
        '• Bisa juga kirim langsung: <code>/balas teks post orang</code>',
        '• Atau kirim screenshot dengan caption <code>/balas</code>',
        '• Jika orangnya memang minta rekomendasi, kamu boleh ikut tempel link Shopee di baris bawah agar disisipkan halus di opsi ke-3.',
      ].join('\n'),
      {
        parse_mode: 'HTML',
        reply_markup: buildCancelInputKeyboard(),
      },
    );

    pendingInputs.set(userId, {
      kind: 'reply_assist',
      promptMessageId: sent.message_id,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
  });

  // /komen — scan recent Threads posts (default 7 days) & display up to 10 pending comments to reply
  bot.command('komen', async (ctx) => {
    const wait = await ctx.reply(
      '💬 Sedang memindai komentar baru di postingan Threads terakhirmu…',
    );
    try {
      const syncRes = await syncIncomingComments();
      const delivRes = await deliverPendingCommentsToTelegram(bot, ctx.chat.id, {
        maxBatch: DEFAULT_MAX_COMMENT_NOTIFS_PER_CYCLE,
        includeAlreadyNotified: true,
      });

      const errNote = formatCommentSyncErrorSummary(syncRes.errors);
      if (delivRes.sentCount === 0) {
        const manualNote =
          syncRes.markedManualReplied > 0
            ? `\n<i>(${syncRes.markedManualReplied} komentar terdeteksi sudah kamu balas langsung di aplikasi Threads.)</i>`
            : '';
        await ctx.api.editMessageText(
          ctx.chat.id,
          wait.message_id,
          `✅ Tidak ada komentar yang menunggu balasan (scan <b>${syncRes.scannedPosts} post</b> dalam ${syncRes.lookbackDays} hari terakhir).${manualNote}${errNote}`,
          { parse_mode: 'HTML' },
        );
      } else {
        await ctx.api
          .editMessageText(
            ctx.chat.id,
            wait.message_id,
            `💬 Scan selesai (<b>${syncRes.scannedPosts} post</b>, ${syncRes.lookbackDays} hari terakhir): menampilkan <b>${delivRes.sentCount} komentar</b>.${errNote}`,
            { parse_mode: 'HTML' },
          )
          .catch(() => {});
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await ctx.api
        .editMessageText(
          ctx.chat.id,
          wait.message_id,
          `❌ Gagal memindai komentar Threads:\n<code>${escapeHtml(msg)}</code>`,
          { parse_mode: 'HTML' },
        )
        .catch(() => {});
    }
  });

  // /batal — cancel any active conversational input
  bot.command('batal', async (ctx) => {
    const active = pendingInputs.get(ctx.from!.id);
    if (!active) {
      await ctx.reply('Tidak ada proses input yang sedang aktif.');
      return;
    }
    pendingInputs.delete(ctx.from!.id);
    await ctx.api.deleteMessage(ctx.chat.id, active.promptMessageId).catch(() => {});
    await ctx.reply('❌ Input dibatalkan.');
  });

  // /antrean [edit <id>]
  bot.command('antrean', async (ctx) => {
    const arg = ctx.match.trim();
    const editMatch = arg.match(/^edit\s+#?(\d+)$/i);
    if (editMatch) {
      const targetId = Number(editMatch[1]);
      const chatId = ctx.chat?.id;
      if (!chatId || !Number.isInteger(targetId) || targetId <= 0) {
        await ctx.reply('Format: <code>/antrean edit 12</code>', { parse_mode: 'HTML' });
        return;
      }
      const res = await reopenAndSendDraftCard(bot, chatId, targetId);
      if (!res.ok) {
        await ctx.reply(`ℹ️ ${escapeHtml(res.message)}`, { parse_mode: 'HTML' });
      }
      return;
    }

    if (arg && /^edit\b/i.test(arg)) {
      await ctx.reply(
        'Format edit antrean: <code>/antrean edit ID</code> (contoh: <code>/antrean edit 12</code>).',
        { parse_mode: 'HTML' },
      );
      return;
    }

    const [settings, items, totalCount, failedItems] = await Promise.all([
      getSettings(),
      listQueuedItems(20),
      countQueuedItems(),
      listFailedItems(10),
    ]);
    await ctx.reply(formatQueueListMessage(items, settings, totalCount, failedItems), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: buildQueueKeyboard(items, failedItems),
    });
  });

  // /test [ai|threads|trend]
  bot.command('test', async (ctx) => {
    const arg = ctx.match.trim().toLowerCase();
    let scope: DiagnosticScope = 'all';
    if (arg === 'ai' || arg === '9router') {
      scope = 'ai';
    } else if (arg === 'threads') {
      scope = 'threads';
    } else if (['trend', 'trends', 'trending', 'youtube', 'yt', 'google'].includes(arg)) {
      scope = 'trend';
    } else if (arg !== '') {
      await ctx.reply(
        'Format: <code>/test</code> (semua), <code>/test ai</code>, <code>/test threads</code>, atau <code>/test trend</code>.',
        { parse_mode: 'HTML' },
      );
      return;
    }

    const wait = await ctx.reply(
      scope === 'ai'
        ? '🧠 Sedang mengetes AI (Caption & Vision)…'
        : scope === 'threads'
          ? '🧵 Sedang mengetes koneksi & izin Threads API…'
          : scope === 'trend'
            ? '🔥 Sedang mengetes YouTube Data API v3 & Google Trends ID…'
            : '🩺 Sedang mengetes Supabase, AI, Threads API, YouTube & Google Trends…',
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

  // /report [1-90 hari]
  bot.command('report', async (ctx) => {
    const parsed = parseReportDaysArg(ctx.match);
    if (!parsed.ok) {
      await ctx.reply(`⚠️ ${parsed.error}`, { parse_mode: 'HTML' });
      return;
    }
    const { days } = parsed;
    const wait = await ctx.reply(
      `📊 Menarik metrik Threads Insights & menghitung perbandingan A/B (<b>${days} hari terakhir</b>)…`,
      { parse_mode: 'HTML' },
    );
    try {
      const html = await syncInsightsAndBuildReportHtml(days);
      await ctx.api.editMessageText(ctx.chat.id, wait.message_id, html, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: buildReportKeyboard(days),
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
      const menu = renderSettingsMenu(settings, 'main');
      await ctx.reply(menu.html, {
        parse_mode: 'HTML',
        reply_markup: menu.keyboard,
      });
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
          `• <b>diskusi:</b>\n<code>${escapeHtml(settings.caption_prompts.diskusi ?? '(default)')}</code>`,
          '',
          `• <b>diskusi_spill:</b>\n<code>${escapeHtml(settings.caption_prompts.diskusi_spill ?? '(default)')}</code>`,
          '',
          `• <b>diskusi_cerita:</b>\n<code>${escapeHtml(settings.caption_prompts.diskusi_cerita ?? '(default)')}</code>`,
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
        case 'comment_interval':
          await updateSettings({ comment_check_interval_hours: Number(value) });
          scheduleChanged = true;
          break;
        case 'comment_days':
          await updateSettings({ comment_lookback_days: Number(value) });
          scheduleChanged = true;
          break;
        case 'banner': {
          const v = value.toUpperCase();
          if (v !== 'A' && v !== 'B' && v !== 'P') {
            throw new Error('Nilai banner harus A, B, atau P (Polos)');
          }
          await updateSettings({ default_banner_style: v as BannerStyle });
          break;
        }
        case 'link_mode': {
          const v = value.toLowerCase();
          if (v !== 'reply' && v !== 'reply_media' && v !== 'caption') {
            throw new Error('Nilai link_mode harus reply, reply_media, atau caption');
          }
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
        case 'smart_mix': {
          const v = value.toLowerCase();
          if (!['on', 'off', 'true', 'false'].includes(v)) {
            throw new Error('Nilai smart_mix harus on atau off');
          }
          await updateSettings({ smart_queue_mixing: v === 'on' || v === 'true' });
          break;
        }
        case 'auto_fill': {
          const v = value.toLowerCase();
          if (!['on', 'off', 'true', 'false'].includes(v)) {
            throw new Error('Nilai auto_fill harus on atau off');
          }
          await updateSettings({ auto_fill_morning_slots: v === 'on' || v === 'true' });
          break;
        }
        case 'accent_color':
          await updateSettings({ accent_color: value.toUpperCase() });
          break;
        case 'no_discount_badge':
          await updateSettings({ no_discount_badge: value.toUpperCase().slice(0, 24) });
          break;
        case 'prompt': {
          const sp = value.indexOf(' ');
          if (sp === -1) {
            throw new Error(
              'Format: /setting prompt <santai|to_the_point|variatif|diskusi|diskusi_spill|diskusi_cerita> <teks instruksi>',
            );
          }
          const styleKey = value.slice(0, sp).toLowerCase() as keyof typeof settings.caption_prompts;
          const promptText = value.slice(sp + 1).trim();
          if (
            !['santai', 'to_the_point', 'variatif', 'diskusi', 'diskusi_spill', 'diskusi_cerita'].includes(
              styleKey,
            )
          ) {
            throw new Error(
              'Gaya prompt harus santai, to_the_point, variatif, diskusi, diskusi_spill, atau diskusi_cerita',
            );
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

  // Original product photo & album (carousel 2-10 photos) handler
  // Also intercepts single screenshot sent for /balas (either via /balas caption or active /balas prompt)
  bot.on('message:photo', async (ctx) => {
    const photos = ctx.message.photo;
    const largest = photos[photos.length - 1];
    const caption = ctx.message.caption ?? '';
    const mediaGroupId = ctx.message.media_group_id;
    const chatId = ctx.chat.id;
    const userId = ctx.from.id;
    const messageId = ctx.message.message_id;

    const activePhotoInput = pendingInputs.get(userId);
    const activeDiscPhotoInput =
      activePhotoInput &&
      activePhotoInput.kind === 'discussion_reply_photo' &&
      activePhotoInput.expiresAt > Date.now()
        ? activePhotoInput
        : undefined;

    if (!mediaGroupId) {
      if (activeDiscPhotoInput) {
        await handleDiscussionReplyPhotos(
          bot,
          chatId,
          userId,
          [largest.file_id],
          activeDiscPhotoInput,
        );
        return;
      }

      const trimmedCap = caption.trim();
      const isBalasCaption = /^\/balas(?:@\w+)?(?:\s|$)/i.test(trimmedCap);
      const isBalasSession = Boolean(
        activePhotoInput &&
          activePhotoInput.kind === 'reply_assist' &&
          activePhotoInput.expiresAt > Date.now(),
      );

      if (isBalasCaption || isBalasSession) {
        if (isBalasSession && activePhotoInput) {
          pendingInputs.delete(userId);
          await ctx.api.deleteMessage(chatId, activePhotoInput.promptMessageId).catch(() => {});
        }
        const extraCaption = isBalasCaption
          ? trimmedCap.replace(/^\/balas(?:@\w+)?\s*/i, '').trim()
          : trimmedCap;
        try {
          const screenshotBuffer = await downloadTelegramFile(bot, largest.file_id);
          await runReplyAssist(bot, chatId, {
            screenshotBuffer,
            rawText: extraCaption || undefined,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await ctx.reply(`❌ Gagal memproses screenshot /balas:\n<code>${escapeHtml(msg)}</code>`, {
            parse_mode: 'HTML',
          });
        }
        return;
      }
    }

    if (mediaGroupId) {
      const existing = mediaGroups.get(mediaGroupId);
      if (existing) {
        clearTimeout(existing.timer);
        existing.photos.push({ messageId, fileId: largest.file_id });
        if (caption && !existing.caption) {
          existing.caption = caption;
        }
        existing.timer = setTimeout(() => {
          mediaGroups.delete(mediaGroupId);
          const orderedIds = [...existing.photos]
            .sort((a, b) => a.messageId - b.messageId)
            .map((p) => p.fileId);
          if (existing.discussionPhotoInput) {
            void handleDiscussionReplyPhotos(
              bot,
              existing.chatId,
              existing.userId,
              orderedIds,
              existing.discussionPhotoInput,
            );
          } else {
            void processProductSubmission(
              bot,
              existing.chatId,
              existing.userId,
              orderedIds,
              existing.caption,
            );
          }
        }, 1200);
        return;
      }

      const buffer: MediaGroupBuffer = {
        chatId,
        userId,
        photos: [{ messageId, fileId: largest.file_id }],
        caption,
        discussionPhotoInput: activeDiscPhotoInput,
        timer: setTimeout(() => {
          mediaGroups.delete(mediaGroupId);
          const orderedIds = [...buffer.photos]
            .sort((a, b) => a.messageId - b.messageId)
            .map((p) => p.fileId);
          if (buffer.discussionPhotoInput) {
            void handleDiscussionReplyPhotos(
              bot,
              chatId,
              userId,
              orderedIds,
              buffer.discussionPhotoInput,
            );
          } else {
            void processProductSubmission(bot, chatId, userId, orderedIds, buffer.caption);
          }
        }, 1200),
      };
      mediaGroups.set(mediaGroupId, buffer);
      return;
    }

    await processProductSubmission(bot, chatId, userId, [largest.file_id], caption);
  });

  // Text handler:
  // 1) If user is in conversational edit mode (Settings or Draft Edit), apply the value directly
  // 2) Otherwise treat as formatted product details before sending original photo(s)
  bot.on('message:text', async (ctx) => {
    const text = ctx.message.text.trim();
    if (text.startsWith('/')) return;

    const userId = ctx.from.id;
    const activeInput = pendingInputs.get(userId);

    if (activeInput && activeInput.expiresAt > Date.now()) {
      if (activeInput.kind === 'discussion_reply_photo') {
        if (/^(?:hapus|delete|clear|off|none|-)$/i.test(text)) {
          try {
            const item = await getQueueItemById(activeInput.draftId);
            if (!item || item.status !== 'draft') {
              pendingInputs.delete(userId);
              await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});
              await ctx.reply('⚠️ Draft sudah tidak tersedia.');
              return;
            }
            const oldPaths = [item.banner_image_path, ...(item.extra_image_paths ?? [])].filter(
              (p) => Boolean(p && p.trim()),
            );
            const updated = await updateQueueItem(item.id, {
              banner_image_path: '',
              banner_public_url: '',
              extra_image_paths: [],
              extra_image_public_urls: [],
            });
            if (oldPaths.length > 0) {
              await deleteStorageFiles(oldPaths);
            }
            pendingInputs.delete(userId);
            await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});
            await ctx.api
              .editMessageText(
                activeInput.previewChatId,
                activeInput.previewMessageId,
                buildDiscussionPreviewHtml(updated),
                {
                  parse_mode: 'HTML',
                  reply_markup: buildDiscussionKeyboard(updated),
                },
              )
              .catch(() => {});
            await ctx.reply(`🗑 Foto Reply pada draft <b>#${updated.id}</b> dihapus.`, {
              parse_mode: 'HTML',
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await ctx.reply(`❌ Gagal menghapus foto reply:\n<code>${escapeHtml(msg)}</code>`, {
              parse_mode: 'HTML',
            });
          }
          return;
        }

        await ctx.reply(
          '🖼 Kirim <b>1 foto asli</b> atau <b>album 2–10 foto</b> untuk Reply penutup, ketik <code>hapus</code> untuk membuang foto, atau tekan Batal.',
          { parse_mode: 'HTML', reply_markup: buildCancelInputKeyboard() },
        );
        return;
      }

      if (activeInput.kind === 'reply_assist') {
        pendingInputs.delete(userId);
        await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});
        await runReplyAssist(bot, ctx.chat.id, { rawText: text });
        return;
      }

      if (activeInput.kind === 'comment_reply_edit') {
        try {
          const cleanReply = text.trim().slice(0, 495);
          if (!cleanReply) {
            await ctx.reply('⚠️ Teks balasan tidak boleh kosong. Ketik ulang atau tekan Batal.', {
              reply_markup: buildCancelInputKeyboard(),
            });
            return;
          }

          const comment = await getIncomingCommentById(activeInput.commentDbId);
          if (!comment || comment.status !== 'pending') {
            pendingInputs.delete(userId);
            await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});
            await ctx.reply('⚠️ Komentar sudah diproses atau tidak ditemukan.');
            return;
          }

          const updated = await updateIncomingComment(comment.id, { ai_draft_reply: cleanReply });
          const history = await resolveCommentConversationHistory(updated);
          const parentTurn = history.length > 0 ? history[history.length - 1] : null;
          pendingInputs.delete(userId);
          await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});

          await ctx.api
            .editMessageText(
              activeInput.previewChatId,
              activeInput.previewMessageId,
              formatIncomingCommentHtml(updated, parentTurn),
              {
                parse_mode: 'HTML',
                link_preview_options: { is_disabled: true },
                reply_markup: buildIncomingCommentKeyboard(updated),
              },
            )
            .catch(() => {});

          await ctx.reply(
            `✅ Draf balasan komentar <b>#${updated.id}</b> diperbarui! Klik <b>✅ Kirim Balasan</b> di atas jika sudah oke.`,
            { parse_mode: 'HTML' },
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await ctx.reply(`❌ Gagal update draf balasan:\n<code>${escapeHtml(msg)}</code>`, {
            parse_mode: 'HTML',
          });
        }
        return;
      }

      if (activeInput.kind === 'comment_add_link') {
        try {
          const shopeeUrl = extractShopeeUrl(text);
          if (!shopeeUrl) {
            await ctx.reply(
              '⚠️ Link Shopee belum terdeteksi. Kirim link Shopee (contoh: <code>https://s.shopee.co.id/xxxx</code>) atau tekan Batal.',
              { parse_mode: 'HTML', reply_markup: buildCancelInputKeyboard() },
            );
            return;
          }

          const comment = await getIncomingCommentById(activeInput.commentDbId);
          if (!comment || comment.status !== 'pending') {
            pendingInputs.delete(userId);
            await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});
            await ctx.reply('⚠️ Komentar sudah diproses atau tidak ditemukan.');
            return;
          }

          const hint = text.replaceAll(shopeeUrl, '').trim() || undefined;
          const history = await resolveCommentConversationHistory(comment);
          const parentTurn = history.length > 0 ? history[history.length - 1] : null;
          const updated = await generateAndSaveCommentDraft(
            comment,
            comment.ai_draft_reply ? [comment.ai_draft_reply] : undefined,
            history,
            { forceLinkUrl: shopeeUrl, forceLinkHint: hint },
          );

          pendingInputs.delete(userId);
          await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});

          await ctx.api
            .editMessageText(
              activeInput.previewChatId,
              activeInput.previewMessageId,
              formatIncomingCommentHtml(updated, parentTurn),
              {
                parse_mode: 'HTML',
                link_preview_options: { is_disabled: true },
                reply_markup: buildIncomingCommentKeyboard(updated),
              },
            )
            .catch(() => {});

          await ctx.reply(
            `🔗 Link produk berhasil diselipkan ke draf balasan <b>#${updated.id}</b>! Cek preview di atas lalu klik <b>✅ Kirim Balasan</b>.`,
            { parse_mode: 'HTML' },
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await ctx.reply(`❌ Gagal merangkai draf dengan link:\n<code>${escapeHtml(msg)}</code>`, {
            parse_mode: 'HTML',
          });
        }
        return;
      }

      if (activeInput.kind === 'viral_softsell_link') {
        try {
          const trimmed = text.trim();
          const useExisting =
            Boolean(activeInput.existingShopeeUrl) &&
            /^(?:pakai|pake|ya|lanjut)$/i.test(trimmed);
          const shopeeUrl = useExisting
            ? activeInput.existingShopeeUrl
            : extractShopeeUrl(trimmed);

          if (!shopeeUrl) {
            await ctx.reply(
              '⚠️ Link Shopee belum terdeteksi. Kirim link Shopee (contoh: <code>https://s.shopee.co.id/xxxx</code> + opsional nama produk) atau tekan Batal.',
              { parse_mode: 'HTML', reply_markup: buildCancelInputKeyboard() },
            );
            return;
          }

          const productHint = useExisting
            ? activeInput.postTitle
            : trimmed.replaceAll(shopeeUrl, '').trim() || activeInput.postTitle;

          pendingInputs.delete(userId);
          await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});

          const wait = await ctx.reply('✍️ Merangkai reply soft-sell yg natural via AI…');
          const replyText = await generateSoftSellReply({
            storyParts: activeInput.storyParts,
            productHint,
            shopeeUrl,
          });

          pruneViralSoftSellSessions();
          const sessionKey = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
          viralSoftSellSessions.set(sessionKey, {
            queueItemId: activeInput.queueItemId,
            targetPostId: activeInput.targetPostId,
            postTitle: activeInput.postTitle,
            postUrl: activeInput.postUrl,
            storyParts: activeInput.storyParts,
            productHint,
            shopeeUrl,
            replyText,
            expiresAt: Date.now() + 2 * 60 * 60 * 1000,
          });

          await ctx.api.editMessageText(
            ctx.chat.id,
            wait.message_id,
            formatViralSoftSellPreviewHtml(
              activeInput.queueItemId,
              activeInput.postTitle,
              replyText,
              activeInput.postUrl,
            ),
            {
              parse_mode: 'HTML',
              link_preview_options: { is_disabled: true },
              reply_markup: buildViralSoftSellPreviewKeyboard(sessionKey),
            },
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await ctx.reply(`❌ Gagal merangkai reply soft-sell:\n<code>${escapeHtml(msg)}</code>`, {
            parse_mode: 'HTML',
          });
        }
        return;
      }

      if (activeInput.kind === 'viral_softsell_edit') {
        const sess = viralSoftSellSessions.get(activeInput.sessionKey);
        if (!sess) {
          pendingInputs.delete(userId);
          await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});
          await ctx.reply('⚠️ Sesi preview reply sudah kedaluwarsa. Tap tombol di notif post ramai lagi.');
          return;
        }
        const nextText = text.trim().slice(0, 495);
        if (!nextText) {
          await ctx.reply('⚠️ Teks reply tidak boleh kosong. Ketik ulang atau tekan Batal.', {
            reply_markup: buildCancelInputKeyboard(),
          });
          return;
        }
        sess.replyText = nextText;
        pendingInputs.delete(userId);
        await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});
        await ctx.api
          .editMessageText(
            activeInput.previewChatId,
            activeInput.previewMessageId,
            formatViralSoftSellPreviewHtml(sess.queueItemId, sess.postTitle, sess.replyText, sess.postUrl),
            {
              parse_mode: 'HTML',
              link_preview_options: { is_disabled: true },
              reply_markup: buildViralSoftSellPreviewKeyboard(activeInput.sessionKey),
            },
          )
          .catch(() => {});
        await ctx.reply('✅ Teks reply soft-sell diperbarui! Klik <b>✅ Kirim Reply ke Threads</b> di atas jika sudah oke.', {
          parse_mode: 'HTML',
        });
        return;
      }

      if (activeInput.kind === 'setting') {
        try {
          const settings = await getSettings();
          let scheduleChanged = false;

          switch (activeInput.field) {
            case 'post_times': {
              const times = text
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean);
              await updateSettings({ post_times: times });
              scheduleChanged = true;
              break;
            }
            case 'digest_time':
              await updateSettings({ digest_time: text });
              scheduleChanged = true;
              break;
            case 'report_time':
              await updateSettings({ report_time: text });
              scheduleChanged = true;
              break;
            case 'timezone':
              await updateSettings({ timezone: text });
              scheduleChanged = true;
              break;
            case 'jitter':
              await updateSettings({ schedule_jitter_minutes: Number(text) });
              scheduleChanged = true;
              break;
            case 'comment_days':
              await updateSettings({ comment_lookback_days: Number(text) });
              scheduleChanged = true;
              break;
            case 'viral_thresholds': {
              const nums = text
                .split(/[\s,/]+/)
                .map((s) => Number(s.trim()))
                .filter((n) => Number.isFinite(n));
              if (nums.length !== 2 || !Number.isInteger(nums[0]) || !Number.isInteger(nums[1])) {
                throw new Error('Format harus 2 angka bulat: views, replies (contoh: 100, 5)');
              }
              await updateSettings({
                viral_views_threshold: nums[0],
                viral_replies_threshold: nums[1],
              });
              scheduleChanged = true;
              break;
            }
            case 'accent_color':
              await updateSettings({ accent_color: text.toUpperCase() });
              break;
            case 'no_discount_badge':
              await updateSettings({ no_discount_badge: text.toUpperCase().slice(0, 24) });
              break;
            case 'prompt_santai':
              await updateSettings({
                caption_prompts: { ...settings.caption_prompts, santai: text },
              });
              break;
            case 'prompt_to_the_point':
              await updateSettings({
                caption_prompts: { ...settings.caption_prompts, to_the_point: text },
              });
              break;
            case 'prompt_variatif':
              await updateSettings({
                caption_prompts: { ...settings.caption_prompts, variatif: text },
              });
              break;
            case 'prompt_diskusi':
              await updateSettings({
                caption_prompts: { ...settings.caption_prompts, diskusi: text },
              });
              break;
            case 'prompt_diskusi_spill':
              await updateSettings({
                caption_prompts: { ...settings.caption_prompts, diskusi_spill: text },
              });
              break;
            case 'prompt_diskusi_cerita':
              await updateSettings({
                caption_prompts: { ...settings.caption_prompts, diskusi_cerita: text },
              });
              break;
            case 'add_reply':
              await updateSettings({
                reply_templates: [...settings.reply_templates, text],
              });
              break;
          }

          if (scheduleChanged) {
            await onSettingsChanged();
          }

          pendingInputs.delete(userId);
          await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});

          const updatedSettings = await getSettings();
          const refreshed = renderSettingsMenu(updatedSettings, activeInput.returnView);
          await ctx.api
            .editMessageText(activeInput.menuChatId, activeInput.menuMessageId, refreshed.html, {
              parse_mode: 'HTML',
              reply_markup: refreshed.keyboard,
            })
            .catch(() => {});

          await ctx.reply(
            `✅ Pengaturan berhasil disimpan.${scheduleChanged ? ' 🔄 Jadwal cron di-reload.' : ''}`,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await ctx.reply(
            `❌ Input tidak valid:\n<code>${escapeHtml(msg)}</code>\n\nCoba ketik ulang atau tekan Batal.`,
            { parse_mode: 'HTML', reply_markup: buildCancelInputKeyboard() },
          );
        }
        return;
      }

      if (activeInput.kind === 'draft_edit') {
        try {
          const item = await getQueueItemById(activeInput.draftId);
          if (!item || item.status !== 'draft') {
            pendingInputs.delete(userId);
            await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});
            await ctx.reply('⚠️ Draft sudah tidak tersedia atau sudah diproses.');
            return;
          }

          let updated: QueueItem;
          let newBannerBuffer: Buffer | undefined;

          if (activeInput.field === 'name' || activeInput.field === 'price') {
            let nextName = item.product_name;
            let nextOriginal = item.original_price;
            let nextPromo = item.promo_price;
            let nextDiscount = item.discount_percent;

            if (activeInput.field === 'name') {
              if (text.length < 2) {
                await ctx.reply('⚠️ Nama produk terlalu pendek. Coba ketik ulang atau tekan Batal.', {
                  reply_markup: buildCancelInputKeyboard(),
                });
                return;
              }
              nextName = text.replace(/\s+/g, ' ').trim();
            } else {
              const priceRes = parsePriceInputLine(text);
              if (!priceRes.ok) {
                await ctx.reply(`⚠️ ${escapeHtml(priceRes.error)}`, {
                  parse_mode: 'HTML',
                  reply_markup: buildCancelInputKeyboard(),
                });
                return;
              }
              nextOriginal = priceRes.originalPrice;
              nextPromo = priceRes.promoPrice;
              nextDiscount = priceRes.discountPercent;
            }

            if (isTextOnlyProduct(item)) {
              updated = await updateQueueItem(item.id, {
                product_name: nextName,
                original_price: nextOriginal,
                promo_price: nextPromo,
                discount_percent: nextDiscount,
              });
            } else {
              const settings = await getSettings();
              const srcBuffer = await downloadImageFromStorage(item.source_image_path);
              newBannerBuffer = await renderBannerPng({
                productImageBuffer: srcBuffer,
                productName: nextName,
                originalPrice: nextOriginal,
                promoPrice: nextPromo,
                discountPercent: nextDiscount,
                style: item.banner_style,
                settings,
              });

              const newPath = `rendered/${Date.now()}-${item.id}-${item.banner_style}.png`;
              const uploaded = await uploadImageToStorage(newPath, newBannerBuffer, 'image/png');
              const oldPath = item.banner_image_path;

              updated = await updateQueueItem(item.id, {
                product_name: nextName,
                original_price: nextOriginal,
                promo_price: nextPromo,
                discount_percent: nextDiscount,
                banner_image_path: uploaded.path,
                banner_public_url: uploaded.publicUrl,
              });

              await deleteStorageFiles([oldPath]);
            }
          } else if (activeInput.field === 'softsell') {
            const existingReplies = (item.thread_replies ?? []).filter(
              (r) => !item.shopee_url || !r.includes(item.shopee_url),
            );

            if (/^(?:hapus|delete|clear|off|none|-)$/i.test(text)) {
              updated = await updateQueueItem(item.id, {
                shopee_url: '',
                thread_replies: existingReplies,
              });
            } else {
              const shopeeUrl = extractShopeeUrl(text);
              if (!shopeeUrl) {
                await ctx.reply(
                  '⚠️ Link Shopee belum terdeteksi. Kirim link Shopee (contoh <code>https://s.shopee.co.id/xxxx</code>) atau ketik <code>hapus</code>.',
                  { parse_mode: 'HTML', reply_markup: buildCancelInputKeyboard() },
                );
                return;
              }
              const productHint = text
                .replaceAll(shopeeUrl, '')
                .replace(/\s+/g, ' ')
                .trim();

              await ctx.api
                .editMessageText(
                  ctx.chat.id,
                  activeInput.promptMessageId,
                  '⏳ Sedang merangkai reply link halus via AI…',
                )
                .catch(() => {});

              const softSellText = await generateSoftSellReply({
                storyParts: [item.caption_threads, ...existingReplies],
                productHint: productHint || undefined,
                shopeeUrl,
              });

              updated = await updateQueueItem(item.id, {
                shopee_url: shopeeUrl,
                thread_replies: [...existingReplies, softSellText].slice(0, 6),
              });
            }
          } else if (activeInput.field === 'topic') {
            const newTopic = text.replace(/\s+/g, ' ').trim();
            if (newTopic.length < 2) {
              await ctx.reply('⚠️ Topik terlalu pendek. Ketik nama produk/topik baru atau tekan Batal.', {
                reply_markup: buildCancelInputKeyboard(),
              });
              return;
            }

            const settings = await getSettings();
            const currentMode = getDiscussionModeFromItem(item);
            const avoidPrevious = recordDraftSeenIdea(
              item.id,
              `${item.product_name} — ${item.caption_threads}`,
            );

            await ctx.api
              .editMessageText(
                ctx.chat.id,
                activeInput.promptMessageId,
                `⏳ Sedang menyusun ulang draft #${item.id} dengan topik <b>${escapeHtml(newTopic)}</b>…`,
                { parse_mode: 'HTML' },
              )
              .catch(() => {});

            const generated = await generateDiscussionPost({
              topic: newTopic,
              mode: currentMode,
              focusProduct: newTopic,
              avoidPrevious,
              settings,
            });

            const nextTitle = formatDiscussionDraftTitle(
              currentMode,
              newTopic,
              newTopic,
              generated.topicTag,
            );
            const oldReplyPhotos = [
              item.banner_image_path,
              ...(item.extra_image_paths ?? []),
            ].filter((p) => Boolean(p && p.trim()));

            updated = await updateQueueItem(item.id, {
              product_name: nextTitle,
              category: newTopic,
              caption_threads: generated.threads,
              caption_x: generated.x,
              thread_replies: generated.replies ?? [],
              shopee_url: '',
              banner_image_path: '',
              banner_public_url: '',
              extra_image_paths: [],
              extra_image_public_urls: [],
              topic_tag: generated.topicTag ?? item.topic_tag,
            });
            if (oldReplyPhotos.length > 0) {
              await deleteStorageFiles(oldReplyPhotos);
            }
            recordDraftSeenIdea(item.id, `${newTopic} — ${updated.caption_threads}`);
          } else {
            // field === 'caption' (works for both product caption & discussion text)
            if (item.post_type === 'discussion') {
              const splitParts = text
                .split(/\r?\n\s*---+\s*\r?\n/)
                .map((p) => p.trim())
                .filter((p) => p.length > 0);
              const mainPart = (splitParts[0] ?? text.trim()).slice(0, 495);
              const replyParts = splitParts.slice(1, 6).map((p) => p.slice(0, 495));
              const keptShopeeUrl =
                item.shopee_url && replyParts.some((p) => p.includes(item.shopee_url))
                  ? item.shopee_url
                  : '';

              updated = await updateQueueItem(item.id, {
                caption_threads: mainPart,
                caption_x: mainPart.slice(0, 275),
                thread_replies: replyParts,
                shopee_url: keptShopeeUrl,
              });
            } else {
              const nextThreads =
                item.link_mode === 'caption'
                  ? adaptCaptionForLinkMode(text, item.shopee_url, 'caption', 495)
                  : text.replaceAll(item.shopee_url, '').trim().slice(0, 495);
              const nextX =
                item.link_mode === 'caption'
                  ? adaptCaptionForLinkMode(text, item.shopee_url, 'caption', 275)
                  : text.replaceAll(item.shopee_url, '').trim().slice(0, 275);

              updated = await updateQueueItem(item.id, {
                caption_threads: nextThreads,
                caption_x: nextX,
              });
            }
          }

          pendingInputs.delete(userId);
          await ctx.api.deleteMessage(ctx.chat.id, activeInput.promptMessageId).catch(() => {});

          if (updated.post_type === 'discussion') {
            await ctx.api
              .editMessageText(
                activeInput.previewChatId,
                activeInput.previewMessageId,
                buildDiscussionPreviewHtml(updated),
                {
                  parse_mode: 'HTML',
                  reply_markup: buildDiscussionKeyboard(updated),
                },
              )
              .catch(() => {});
          } else if (isTextOnlyProduct(updated)) {
            await ctx.api
              .editMessageText(
                activeInput.previewChatId,
                activeInput.previewMessageId,
                buildDraftPreviewCaption(updated),
                {
                  parse_mode: 'HTML',
                  link_preview_options: { is_disabled: true },
                  reply_markup: buildDraftKeyboard(updated),
                },
              )
              .catch(() => {});
          } else {
            const previewCaption = buildDraftPreviewCaption(updated);
            const previewKb = buildDraftKeyboard(updated);

            if (newBannerBuffer) {
              await ctx.api
                .editMessageMedia(
                  activeInput.previewChatId,
                  activeInput.previewMessageId,
                  {
                    type: 'photo',
                    media: new InputFile(
                      newBannerBuffer,
                      `banner-${updated.id}-${updated.banner_style}.png`,
                    ),
                    caption: previewCaption,
                    parse_mode: 'HTML',
                  },
                  { reply_markup: previewKb },
                )
                .catch(() => {});
            } else {
              await ctx.api
                .editMessageCaption(activeInput.previewChatId, activeInput.previewMessageId, {
                  caption: previewCaption,
                  parse_mode: 'HTML',
                  reply_markup: previewKb,
                })
                .catch(() => {});
            }
          }

          await ctx.reply(`✅ Draft <b>#${updated.id}</b> berhasil diperbarui!`, {
            parse_mode: 'HTML',
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await ctx.reply(`❌ Gagal update draft:\n<code>${escapeHtml(msg)}</code>`, {
            parse_mode: 'HTML',
          });
        }
        return;
      }
    } else if (activeInput) {
      pendingInputs.delete(userId);
    }

    const parsed = parseProductSubmissionText(text);
    if (!parsed.shopeeUrl || !parsed.productName) {
      await ctx.reply(
        `⚠️ Format teks belum lengkap (pastikan ada <b>Nama</b> dan <b>Link</b> Shopee).\n\n${formatTemplateMessage()}`,
        { parse_mode: 'HTML' },
      );
      return;
    }

    pendingSubmissions.set(userId, {
      parsed,
      rawText: text,
      expiresAt: Date.now() + 10 * 60 * 1000, // 10 minutes
    });

    const priceSummary =
      parsed.promoPrice && parsed.originalPrice
        ? `<s>${formatRupiah(parsed.originalPrice)}</s> → <b>${formatRupiah(parsed.promoPrice)}</b> (-${parsed.discountPercent ?? 0}%)`
        : parsed.promoPrice
          ? `<b>${formatRupiah(parsed.promoPrice)}</b>`
          : '<i>Tanpa harga</i>';

    await ctx.reply(
      [
        '✅ <b>Data produk diterima!</b>',
        `📦 ${escapeHtml(parsed.productName)}`,
        `💰 ${priceSummary}`,
        '',
        'Kirim <b>1 foto produk asli</b> atau <b>album 2–10 foto</b> untuk Carousel (berlaku 10 menit), atau tap tombol di bawah jika ingin post <b>tanpa gambar (Teks Only)</b>:',
      ].join('\n'),
      {
        parse_mode: 'HTML',
        reply_markup: buildPendingProductNoPhotoKeyboard(),
      },
    );
  });

  // Inline keyboard callback queries
  bot.on('callback_query:data', async (ctx) => {
    const data = ctx.callbackQuery.data;
    const userId = ctx.from.id;
    const chatId = ctx.chat?.id;
    const messageId = ctx.callbackQuery.message?.message_id;

    try {
      // 1. Generic UI close & cancel input buttons
      if (data === 'ui:close') {
        await ctx.answerCallbackQuery();
        await ctx.deleteMessage().catch(() => {});
        return;
      }

      if (data === 'input:cancel') {
        pendingInputs.delete(userId);
        await ctx.answerCallbackQuery({ text: 'Input dibatalkan.' });
        await ctx.deleteMessage().catch(() => {});
        return;
      }

      // 1a-prod. Optional text-only product submission (without photo)
      if (data === 'prod:cancel') {
        pendingSubmissions.delete(userId);
        await ctx.answerCallbackQuery({ text: '❌ Pengiriman produk dibatalkan.' });
        await ctx.deleteMessage().catch(() => {});
        return;
      }

      if (data === 'prod:noimg' && chatId) {
        const pending = pendingSubmissions.get(userId);
        if (!pending || pending.expiresAt <= Date.now()) {
          pendingSubmissions.delete(userId);
          await ctx.answerCallbackQuery({
            text: 'Data produk sudah kedaluwarsa. Kirim ulang teks format produknya ya.',
            show_alert: true,
          });
          return;
        }
        const parsed = pending.parsed;
        if (!parsed.productName || !parsed.shopeeUrl) {
          pendingSubmissions.delete(userId);
          await ctx.answerCallbackQuery({ text: 'Data produk tidak lengkap.', show_alert: true });
          return;
        }

        pendingSubmissions.delete(userId);
        await ctx.answerCallbackQuery({ text: '📝 Membuat draft produk Teks Only…' });
        await ctx
          .editMessageText('⏳ Sedang membuat caption AI untuk produk tanpa gambar…')
          .catch(() => {});

        try {
          const settings = await getSettings();
          // Without an image, reply_media naturally falls back to reply (text main post + link in reply 1)
          const linkMode: LinkMode =
            settings.default_link_mode === 'caption' ? 'caption' : 'reply';
          const captionStyle = settings.default_caption_style;
          const useTopicTag = settings.default_use_topic_tag;

          const captions = await generateAffiliateCaptions({
            productName: parsed.productName,
            originalPrice: parsed.originalPrice,
            promoPrice: parsed.promoPrice,
            discountPercent: parsed.discountPercent,
            category: parsed.category,
            shopeeUrl: parsed.shopeeUrl,
            captionStyle,
            linkMode,
            useTopicTag,
            settings,
            extraHint: parsed.notes ?? undefined,
          });

          const duplicate = await findDuplicateShopeeUrl(parsed.shopeeUrl);
          const duplicateWarning = duplicate
            ? `Link ini mirip dengan #${duplicate.id} (status: ${duplicate.status}).`
            : null;

          const draft = await createQueueDraft({
            telegram_user_id: userId,
            telegram_chat_id: chatId,
            post_type: 'product',
            shopee_url: parsed.shopeeUrl,
            product_name: parsed.productName,
            original_price: parsed.originalPrice,
            promo_price: parsed.promoPrice,
            discount_percent: parsed.discountPercent,
            category: parsed.category,
            topic_tag: captions.topicTag,
            source_image_path: '',
            banner_image_path: '',
            banner_public_url: '',
            extra_image_paths: [],
            extra_image_public_urls: [],
            caption_threads: captions.threads,
            caption_x: captions.x,
            thread_replies: [],
            banner_style: 'P',
            link_mode: linkMode,
            caption_style: captionStyle,
            use_topic_tag: useTopicTag,
          });

          await ctx.editMessageText(buildDraftPreviewCaption(draft, { duplicateWarning }), {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: buildDraftKeyboard(draft),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await ctx
            .editMessageText(
              `❌ Gagal membuat draft produk teks:\n<code>${escapeHtml(msg)}</code>`,
              { parse_mode: 'HTML' },
            )
            .catch(() => {});
        }
        return;
      }

      // 1a0. Interactive /report period switcher (rep:<days>)
      if (data.startsWith('rep:')) {
        const days = Number(data.slice('rep:'.length));
        if (!Number.isInteger(days) || days < 1 || days > 90) {
          await ctx.answerCallbackQuery({ text: 'Rentang hari tidak valid.' });
          return;
        }
        await ctx.answerCallbackQuery({ text: `📊 Memuat laporan ${days} hari terakhir…` });
        const html = await syncInsightsAndBuildReportHtml(days);
        await ctx
          .editMessageText(html, {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: buildReportKeyboard(days),
          })
          .catch(() => {});
        return;
      }

      // 1a. Reply Assistant regenerate button (rassist:regen:<sessionKey>)
      if (data.startsWith('rassist:regen:')) {
        const sessionKey = data.slice('rassist:regen:'.length);
        const session = replyAssistSessions.get(sessionKey);
        if (!session || session.expiresAt <= Date.now()) {
          replyAssistSessions.delete(sessionKey);
          await ctx.answerCallbackQuery({
            text: 'Sesi /balas sudah kedaluwarsa. Kirim ulang /balas ya.',
            show_alert: true,
          });
          return;
        }

        await ctx.answerCallbackQuery({ text: '🔄 Merangkai 3 opsi balasan baru…' });
        const result = await generateReplySuggestions({
          postText: session.postText,
          screenshotBuffer: session.screenshotBuffer,
          extraHint: session.extraHint,
          shopeeUrl: session.shopeeUrl,
          avoidPrevious: session.seenOptions,
        });
        session.seenOptions = [...session.seenOptions, ...result.options.map((o) => o.text)].slice(-9);
        session.expiresAt = Date.now() + 30 * 60 * 1000;

        await ctx.editMessageText(formatReplyAssistHtml(result), {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          reply_markup: buildReplyAssistKeyboard(sessionKey),
        });
        return;
      }

      // 1a2. Incoming Threads comment actions (cmt:more, cmt:send, cmt:regen, cmt:edit, cmt:addlink, cmt:unlink, cmt:hide, cmt:unhide, cmt:ignore)
      if (data.startsWith('cmt:')) {
        const [, cmtAction, cmtIdStr] = data.split(':');

        if (cmtAction === 'more' && chatId) {
          await ctx.answerCallbackQuery({ text: '📥 Memuat komentar berikutnya…' });
          await ctx.deleteMessage().catch(() => {});
          const delivRes = await deliverPendingCommentsToTelegram(bot, chatId, {
            maxBatch: DEFAULT_MAX_COMMENT_NOTIFS_PER_CYCLE,
            includeAlreadyNotified: false,
          });
          if (delivRes.sentCount === 0) {
            await ctx.api.sendMessage(chatId, '✅ Semua komentar baru sudah ditampilkan.');
          }
          return;
        }

        const cmtId = Number(cmtIdStr);
        if (!Number.isInteger(cmtId) || cmtId <= 0) {
          await ctx.answerCallbackQuery({ text: 'ID komentar tidak valid.' });
          return;
        }

        const comment = await getIncomingCommentById(cmtId);
        if (!comment) {
          await ctx.answerCallbackQuery({ text: 'Komentar tidak ditemukan.' });
          return;
        }

        // Unhide operates on comments currently in 'hidden' status
        if (cmtAction === 'unhide') {
          if (comment.status !== 'hidden') {
            await ctx.answerCallbackQuery({
              text: `Komentar #${cmtId} tidak dalam status tersembunyi.`,
              show_alert: true,
            });
            return;
          }
          await ctx.answerCallbackQuery({ text: '👁 Menampilkan kembali komentar di Threads…' });
          try {
            await manageThreadsReplyVisibility(comment.comment_id, false);
            const restored = await updateIncomingComment(cmtId, { status: 'pending', last_error: null });
            const history = await resolveCommentConversationHistory(restored);
            const parentTurn = history.length > 0 ? history[history.length - 1] : null;
            await ctx.editMessageText(formatIncomingCommentHtml(restored, parentTurn), {
              parse_mode: 'HTML',
              link_preview_options: { is_disabled: true },
              reply_markup: buildIncomingCommentKeyboard(restored),
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await ctx.reply(
              `❌ Gagal menampilkan ulang komentar #${cmtId}:\n<code>${escapeHtml(msg)}</code>`,
              { parse_mode: 'HTML' },
            );
          }
          return;
        }

        if (comment.status !== 'pending') {
          await ctx.answerCallbackQuery({
            text: `Komentar #${cmtId} sudah berstatus "${comment.status}".`,
            show_alert: true,
          });
          return;
        }

        if (cmtAction === 'ignore') {
          await updateIncomingComment(cmtId, { status: 'ignored' });
          await ctx.answerCallbackQuery({ text: `❌ Komentar #${cmtId} diabaikan.` });
          await ctx.editMessageText(
            `❌ <i>Komentar #${cmtId} dari @${escapeHtml(comment.author_username || 'netizen')} diabaikan.</i>`,
            { parse_mode: 'HTML' },
          );
          return;
        }

        if (cmtAction === 'hide') {
          await ctx.answerCallbackQuery({ text: '🙈 Menyembunyikan komentar di Threads…' });
          try {
            await manageThreadsReplyVisibility(comment.comment_id, true);
            await updateIncomingComment(cmtId, { status: 'hidden', last_error: null });
            await ctx.editMessageText(
              `🙈 <b>Komentar #${cmtId}</b> dari <b>@${escapeHtml(comment.author_username || 'netizen')}</b> berhasil disembunyikan di Threads.`,
              {
                parse_mode: 'HTML',
                reply_markup: buildUnhideCommentKeyboard(cmtId),
              },
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await updateIncomingComment(cmtId, { last_error: msg }).catch(() => {});
            await ctx.reply(
              `❌ Gagal menyembunyikan komentar #${cmtId} di Threads:\n<code>${escapeHtml(msg)}</code>`,
              { parse_mode: 'HTML' },
            );
          }
          return;
        }

        if (cmtAction === 'addlink') {
          const postShopeeUrl = comment.queue_items?.shopee_url?.trim() || '';
          if (postShopeeUrl) {
            await ctx.answerCallbackQuery({ text: '🔗 Menyelipkan link produk ke draf balasan…' });
            const history = await resolveCommentConversationHistory(comment);
            const parentTurn = history.length > 0 ? history[history.length - 1] : null;
            const updated = await generateAndSaveCommentDraft(
              comment,
              comment.ai_draft_reply ? [comment.ai_draft_reply] : undefined,
              history,
              { forceLinkUrl: postShopeeUrl },
            );
            await ctx.editMessageText(formatIncomingCommentHtml(updated, parentTurn), {
              parse_mode: 'HTML',
              link_preview_options: { is_disabled: true },
              reply_markup: buildIncomingCommentKeyboard(updated),
            });
            return;
          }

          if (!chatId || !messageId) return;
          await ctx.answerCallbackQuery();
          const prev = pendingInputs.get(userId);
          if (prev) {
            await ctx.api.deleteMessage(chatId, prev.promptMessageId).catch(() => {});
          }
          const sent = await ctx.api.sendMessage(
            chatId,
            `🔗 <b>Selipkan Link Produk ke Balasan #${comment.id}</b>\nPost ini belum punya link Shopee. Kirim link Shopee (+ opsional nama/catatan produk singkat) yg mau diselipkan:\n\nContoh: <code>https://s.shopee.co.id/xxxx kipas mini awet</code>`,
            {
              parse_mode: 'HTML',
              reply_markup: buildCancelInputKeyboard(),
            },
          );
          pendingInputs.set(userId, {
            kind: 'comment_add_link',
            commentDbId: comment.id,
            previewChatId: chatId,
            previewMessageId: messageId,
            promptMessageId: sent.message_id,
            expiresAt: Date.now() + 10 * 60 * 1000,
          });
          return;
        }

        if (cmtAction === 'unlink') {
          await ctx.answerCallbackQuery({ text: '🔗 Melepas link dari draf balasan…' });
          const history = await resolveCommentConversationHistory(comment);
          const parentTurn = history.length > 0 ? history[history.length - 1] : null;
          const updated = await generateAndSaveCommentDraft(
            comment,
            comment.ai_draft_reply ? [comment.ai_draft_reply] : undefined,
            history,
            { forceNoLink: true },
          );
          await ctx.editMessageText(formatIncomingCommentHtml(updated, parentTurn), {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: buildIncomingCommentKeyboard(updated),
          });
          return;
        }

        if (cmtAction === 'regen') {
          await ctx.answerCallbackQuery({ text: '🔄 Merangkai draf balasan baru…' });
          const history = await resolveCommentConversationHistory(comment);
          const parentTurn = history.length > 0 ? history[history.length - 1] : null;
          const updated = await generateAndSaveCommentDraft(
            comment,
            comment.ai_draft_reply ? [comment.ai_draft_reply] : undefined,
            history,
          );
          await ctx.editMessageText(formatIncomingCommentHtml(updated, parentTurn), {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: buildIncomingCommentKeyboard(updated),
          });
          return;
        }

        if (cmtAction === 'edit' && chatId && messageId) {
          await ctx.answerCallbackQuery();
          const prev = pendingInputs.get(userId);
          if (prev) {
            await ctx.api.deleteMessage(chatId, prev.promptMessageId).catch(() => {});
          }
          const sent = await ctx.api.sendMessage(
            chatId,
            `✏️ <b>Edit Balasan untuk @${escapeHtml(comment.author_username || 'netizen')} (#${comment.id})</b>\nKetik teks balasan yang ingin kamu kirim (maks 495 karakter):`,
            {
              parse_mode: 'HTML',
              reply_markup: buildCancelInputKeyboard(),
            },
          );
          pendingInputs.set(userId, {
            kind: 'comment_reply_edit',
            commentDbId: comment.id,
            previewChatId: chatId,
            previewMessageId: messageId,
            promptMessageId: sent.message_id,
            expiresAt: Date.now() + 10 * 60 * 1000,
          });
          return;
        }

        if (cmtAction === 'send') {
          const replyText = (comment.ai_draft_reply ?? '').trim();
          if (!replyText) {
            await ctx.answerCallbackQuery({
              text: 'Draf balasan kosong. Tap Ganti Draf atau Edit dulu.',
              show_alert: true,
            });
            return;
          }
          await ctx.answerCallbackQuery({ text: '📤 Mengirim balasan ke Threads…' });
          try {
            const sent = await replyToThreadsComment(comment.comment_id, replyText);
            await updateIncomingComment(comment.id, {
              status: 'replied',
              replied_at: new Date().toISOString(),
              reply_post_id: sent.replyId,
              last_error: null,
            });
            const linkHtml = sent.permalink
              ? `\n🔗 <a href="${escapeHtml(sent.permalink)}">Lihat Balasan di Threads</a>`
              : '';
            await ctx.editMessageText(
              `✅ <b>Balasan Terkirim (#${comment.id})</b> ke <b>@${escapeHtml(comment.author_username || 'netizen')}</b>${linkHtml}\n\n<pre>${escapeHtml(replyText)}</pre>`,
              {
                parse_mode: 'HTML',
                link_preview_options: { is_disabled: true },
              },
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await updateIncomingComment(comment.id, { last_error: msg }).catch(() => {});
            await ctx.reply(
              `❌ Gagal kirim balasan komentar #${comment.id}:\n<code>${escapeHtml(msg)}</code>`,
              { parse_mode: 'HTML' },
            );
          }
          return;
        }
      }

      // 1a3. Viral Post Alert actions (viral:link:<queueItemId>, viral:part2:<queueItemId>)
      if (data.startsWith('viral:')) {
        const [, vAction, qIdStr] = data.split(':');
        const qId = Number(qIdStr);
        if (!chatId || !Number.isInteger(qId) || qId <= 0) {
          await ctx.answerCallbackQuery({ text: 'ID post tidak valid.' });
          return;
        }

        if (vAction === 'link') {
          const [log, qi] = await Promise.all([
            getThreadsSuccessLogByQueueItemId(qId),
            getQueueItemById(qId),
          ]);
          if (!log?.post_id) {
            await ctx.answerCallbackQuery({
              text: `Post Threads #${qId} tidak ditemukan di riwayat log.`,
              show_alert: true,
            });
            return;
          }
          await ctx.answerCallbackQuery();
          const prev = pendingInputs.get(userId);
          if (prev) {
            await ctx.api.deleteMessage(chatId, prev.promptMessageId).catch(() => {});
          }
          const postTitle = qi?.product_name || log.queue_items?.product_name || `Post #${qId}`;
          const caption = qi?.caption_threads || log.queue_items?.caption_threads || postTitle;
          const extraReplies = qi?.thread_replies ?? log.queue_items?.thread_replies ?? [];
          const storyParts = [caption, ...extraReplies].filter((s) => Boolean(s && s.trim()));
          const existingShopeeUrl = qi?.shopee_url?.trim() || log.queue_items?.shopee_url?.trim() || null;

          const existingHint = existingShopeeUrl
            ? `\n\n<i>Post ini sudah punya link tersimpan — ketik <code>pakai</code> untuk pakai link yg ada, atau kirim link Shopee baru.</i>`
            : '';

          const sent = await ctx.api.sendMessage(
            chatId,
            `🔗 <b>Tambah Reply Soft-Sell di Post Ramai #${qId}</b>\n📌 ${escapeHtml(postTitle.slice(0, 65))}\n\nKirim link Shopee (+ opsional nama/catatan produk) untuk dibuatkan reply soft-sell yg natural:\nContoh: <code>https://s.shopee.co.id/xxxx rak dapur minimalis</code>${existingHint}`,
            {
              parse_mode: 'HTML',
              reply_markup: buildCancelInputKeyboard(),
            },
          );
          pendingInputs.set(userId, {
            kind: 'viral_softsell_link',
            queueItemId: qId,
            targetPostId: log.post_id,
            postTitle,
            postUrl: log.post_url ?? null,
            existingShopeeUrl,
            storyParts: storyParts.length > 0 ? storyParts : [postTitle],
            promptMessageId: sent.message_id,
            expiresAt: Date.now() + 10 * 60 * 1000,
          });
          return;
        }

        if (vAction === 'part2') {
          const original = await getQueueItemById(qId);
          if (!original) {
            await ctx.answerCallbackQuery({ text: `Data post #${qId} tidak ditemukan.`, show_alert: true });
            return;
          }
          await ctx.answerCallbackQuery({ text: '✨ Merangkai draft Part 2 dari topik ramai…' });
          const wait = await ctx.api.sendMessage(
            chatId,
            `✨ Sedang membuat draft lanjutan (Part 2) dari topik ramai <b>#${qId}</b>…`,
            { parse_mode: 'HTML' },
          );
          try {
            const settings = await getSettings();
            const mode: DiscussionMode =
              original.post_type === 'discussion' ? getDiscussionModeFromItem(original) : 'obrolan';
            const cleanTopic = original.product_name
              .replace(/^(?:Diskusi|Spill|Cerita):\s*/i, '')
              .trim();
            const part2Topic = `Part 2 / lanjutan dari topik yg lagi ramai: ${cleanTopic}`;
            const captions = await generateDiscussionPost({
              topic: part2Topic,
              mode,
              avoidPrevious: [original.caption_threads],
              settings,
            });

            const prefix = mode === 'cerita' ? 'Cerita' : mode === 'spill' ? 'Spill' : 'Diskusi';
            const draft = await createQueueDraft({
              telegram_user_id: userId,
              telegram_chat_id: chatId,
              post_type: 'discussion',
              shopee_url: '',
              product_name: `${prefix}: ${cleanTopic.slice(0, 48)} (Part 2)`,
              original_price: null,
              promo_price: null,
              discount_percent: null,
              category: original.category ?? (mode === 'cerita' ? 'Utas Cerita' : mode === 'spill' ? 'Spill Rekomendasi' : 'Diskusi'),
              topic_tag: captions.topicTag,
              source_image_path: '',
              banner_image_path: '',
              banner_public_url: '',
              extra_image_paths: [],
              extra_image_public_urls: [],
              caption_threads: captions.threads,
              caption_x: captions.x,
              thread_replies: captions.replies ?? [],
              banner_style: settings.default_banner_style,
              link_mode: settings.default_link_mode,
              caption_style: discussionModeToCaptionStyle(mode),
              use_topic_tag: false,
            });
            draftSeenIdeas.set(draft.id, [original.caption_threads, captions.threads]);

            await ctx.api.editMessageText(chatId, wait.message_id, buildDiscussionPreviewHtml(draft), {
              parse_mode: 'HTML',
              link_preview_options: { is_disabled: true },
              reply_markup: buildDiscussionKeyboard(draft),
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await ctx.api
              .editMessageText(
                chatId,
                wait.message_id,
                `❌ Gagal membuat draft Part 2:\n<code>${escapeHtml(msg)}</code>`,
                { parse_mode: 'HTML' },
              )
              .catch(() => {});
          }
          return;
        }
      }

      // 1a4. Viral Soft-Sell Reply Preview actions (vsoft:send|regen|edit|cancel:<sessionKey>)
      if (data.startsWith('vsoft:')) {
        const [, vsAction, sessionKey] = data.split(':');
        const sess = viralSoftSellSessions.get(sessionKey);
        if (!sess) {
          await ctx.answerCallbackQuery({
            text: 'Sesi preview reply sudah kedaluwarsa. Tap tombol di notif post ramai lagi.',
            show_alert: true,
          });
          return;
        }

        if (vsAction === 'cancel') {
          viralSoftSellSessions.delete(sessionKey);
          await ctx.answerCallbackQuery({ text: '❌ Reply soft-sell dibatalkan.' });
          await ctx.editMessageText('❌ <i>Reply soft-sell dibatalkan.</i>', { parse_mode: 'HTML' });
          return;
        }

        if (vsAction === 'regen') {
          await ctx.answerCallbackQuery({ text: '🔄 Merangkai variasi teks baru…' });
          const nextReply = await generateSoftSellReply({
            storyParts: sess.storyParts,
            productHint: sess.productHint,
            shopeeUrl: sess.shopeeUrl,
          });
          sess.replyText = nextReply;
          await ctx.editMessageText(
            formatViralSoftSellPreviewHtml(sess.queueItemId, sess.postTitle, sess.replyText, sess.postUrl),
            {
              parse_mode: 'HTML',
              link_preview_options: { is_disabled: true },
              reply_markup: buildViralSoftSellPreviewKeyboard(sessionKey),
            },
          );
          return;
        }

        if (vsAction === 'edit' && chatId && messageId) {
          await ctx.answerCallbackQuery();
          const prev = pendingInputs.get(userId);
          if (prev) {
            await ctx.api.deleteMessage(chatId, prev.promptMessageId).catch(() => {});
          }
          const sent = await ctx.api.sendMessage(
            chatId,
            `✏️ <b>Edit Reply Soft-Sell untuk Post #${sess.queueItemId}</b>\nKetik teks reply lengkap (termasuk link Shopee-nya, maks 495 karakter):`,
            {
              parse_mode: 'HTML',
              reply_markup: buildCancelInputKeyboard(),
            },
          );
          pendingInputs.set(userId, {
            kind: 'viral_softsell_edit',
            sessionKey,
            previewChatId: chatId,
            previewMessageId: messageId,
            promptMessageId: sent.message_id,
            expiresAt: Date.now() + 10 * 60 * 1000,
          });
          return;
        }

        if (vsAction === 'send') {
          await ctx.answerCallbackQuery({ text: '📤 Mengirim reply soft-sell ke Threads…' });
          try {
            const sent = await replyToThreadsComment(sess.targetPostId, sess.replyText);
            viralSoftSellSessions.delete(sessionKey);
            const linkHtml = sent.permalink
              ? `\n🔗 <a href="${escapeHtml(sent.permalink)}">Lihat Reply di Threads</a>`
              : '';
            await ctx.editMessageText(
              `✅ <b>Reply Soft-Sell Terkirim ke Post #${sess.queueItemId}!</b>${linkHtml}\n\n<pre>${escapeHtml(sess.replyText)}</pre>`,
              {
                parse_mode: 'HTML',
                link_preview_options: { is_disabled: true },
              },
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await ctx.reply(
              `❌ Gagal mengirim reply soft-sell ke Post #${sess.queueItemId}:\n<code>${escapeHtml(msg)}</code>`,
              { parse_mode: 'HTML' },
            );
          }
          return;
        }
      }

      // 1b. Interactive /trending buttons (trend:<niche>, trend:refresh:<niche>, trend:discuss|spill|story:<niche>)
      if (data.startsWith('trend:')) {
        const parts = data.split(':');

        if ((parts[1] === 'discuss' || parts[1] === 'spill' || parts[1] === 'story') && chatId) {
          const mode: DiscussionMode =
            parts[1] === 'story' ? 'cerita' : parts[1] === 'spill' ? 'spill' : 'obrolan';
          const nicheKey = parts[2] ?? 'umum';
          const topicArg = nicheKey === 'umum' ? '' : nicheKey;
          await ctx.answerCallbackQuery({
            text:
              mode === 'cerita'
                ? '📖 Menyusun utas cerita 4 bagian dari tren ini…'
                : mode === 'spill'
                  ? '🎯 Membuat post minta rekomendasi (spill) dari tren ini…'
                  : '💬 Membuat post diskusi dari tren ini…',
          });

          const wait = await ctx.api.sendMessage(
            chatId,
            mode === 'cerita'
              ? '📖 Sedang menyusun utas cerita bersambung 4 bagian berdasarkan tren di atas…'
              : mode === 'spill'
                ? '🎯 Sedang menyusun post minta rekomendasi (spill) berdasarkan tren di atas…'
                : '💬 Sedang menyusun post diskusi organik berdasarkan tren di atas…',
          );
          try {
            const [settings, trendReport] = await Promise.all([
              getSettings(),
              fetchTrendingReport(topicArg),
            ]);
            const cursor = nextDiscussionCursor(chatId, topicArg);
            const focus = pickTrendingFocus(trendReport, cursor, {
              allowFallbackCategories: !topicArg,
            });
            const trendingContext = focus ? undefined : buildTrendingContextSnippet(trendReport);
            const generated = await generateDiscussionPost({
              topic: topicArg ? trendReport.niche : undefined,
              mode,
              trendingContext: trendingContext || undefined,
              focusProduct: focus?.promptLine,
              settings,
            });

            const draft = await createQueueDraft({
              telegram_user_id: userId,
              telegram_chat_id: chatId,
              post_type: 'discussion',
              shopee_url: '',
              product_name: formatDiscussionDraftTitle(
                mode,
                topicArg ? trendReport.niche : '',
                focus?.name,
                generated.topicTag,
              ),
              original_price: null,
              promo_price: null,
              discount_percent: null,
              category: topicArg || null,
              topic_tag: generated.topicTag,
              source_image_path: '',
              banner_image_path: '',
              banner_public_url: '',
              extra_image_paths: [],
              extra_image_public_urls: [],
              caption_threads: generated.threads,
              caption_x: generated.x,
              thread_replies: generated.replies ?? [],
              banner_style: 'P',
              link_mode: 'caption',
              caption_style: discussionModeToCaptionStyle(mode),
              use_topic_tag: settings.default_use_topic_tag,
            });
            recordDraftSeenIdea(draft.id, `${focus?.name ?? draft.product_name} — ${draft.caption_threads}`);

            await ctx.api.editMessageText(chatId, wait.message_id, buildDiscussionPreviewHtml(draft), {
              parse_mode: 'HTML',
              reply_markup: buildDiscussionKeyboard(draft),
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            await ctx.api
              .editMessageText(
                chatId,
                wait.message_id,
                `❌ Gagal membuat post diskusi:\n<code>${escapeHtml(msg)}</code>`,
                { parse_mode: 'HTML' },
              )
              .catch(() => {});
          }
          return;
        }

        const forceRefresh = parts[1] === 'refresh';
        const nicheKey = forceRefresh ? (parts[2] ?? 'umum') : (parts[1] ?? 'umum');

        await ctx.answerCallbackQuery({
          text: forceRefresh
            ? `🔄 Memuat ulang tren (${nicheKey})…`
            : `🔥 Mengambil tren ${nicheKey}…`,
        });

        const report = await fetchTrendingReport(nicheKey === 'umum' ? '' : nicheKey, {
          forceRefresh,
        });
        await ctx
          .editMessageText(formatTrendingHtml(report), {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: buildTrendingKeyboard(nicheKey),
          })
          .catch(() => {});
        return;
      }

      // 1c. Quick action buttons on Morning Digest (sends new message so digest stays intact)
      if (data === 'digest:trending' && chatId) {
        await ctx.answerCallbackQuery({ text: '🔥 Mengambil tren Indonesia…' });
        const wait = await ctx.api.sendMessage(
          chatId,
          '🔥 Sedang meriset produk trending Indonesia 7 hari terakhir (YouTube ID + Google Trends)…',
        );
        try {
          const report = await fetchTrendingReport('');
          await ctx.api.editMessageText(chatId, wait.message_id, formatTrendingHtml(report), {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: buildTrendingKeyboard('umum'),
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await ctx.api
            .editMessageText(
              chatId,
              wait.message_id,
              `❌ Gagal mengambil data trending:\n<code>${escapeHtml(msg)}</code>`,
              { parse_mode: 'HTML' },
            )
            .catch(() => {});
        }
        return;
      }

      if (data === 'digest:stok3' && chatId) {
        await ctx.answerCallbackQuery({ text: '📦 Menyiapkan 3 draft stok konten…' });
        await runBatchStockGeneration(bot, chatId, userId, 3, '');
        return;
      }

      if (data.startsWith('batchapprove:')) {
        const rawIds = data.slice('batchapprove:'.length);
        const ids = rawIds
          .split(',')
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0)
          .slice(0, 10);

        const enqueuedIds: number[] = [];
        for (const draftId of ids) {
          const enq = await enqueueDraft(draftId);
          if (enq) {
            enqueuedIds.push(enq.id);
            draftSeenIdeas.delete(enq.id);
          }
        }

        if (enqueuedIds.length === 0) {
          await ctx.answerCallbackQuery({ text: 'Semua draft di batch ini sudah diproses/dibatalkan.' });
          await ctx
            .editMessageText('ℹ️ <i>Semua draft pada batch ini sudah diproses atau dibatalkan sebelumnya.</i>', {
              parse_mode: 'HTML',
            })
            .catch(() => {});
          return;
        }

        const skipped = ids.length - enqueuedIds.length;
        await ctx.answerCallbackQuery({
          text: `✅ ${enqueuedIds.length} draft masuk antrean!`,
        });
        const idList = enqueuedIds.map((id) => `#${id}`).join(', ');
        const skippedNote =
          skipped > 0 ? `\n<i>(${skipped} draft lainnya sudah diproses/dibatalkan sebelumnya)</i>` : '';
        await ctx
          .editMessageText(
            `✅ <b>${enqueuedIds.length} draft (${idList}) berhasil dimasukkan ke antrean!</b>${skippedNote}\nKetik /antrean untuk melihat urutan tayang.`,
            { parse_mode: 'HTML' },
          )
          .catch(() => {});
        return;
      }

      if (data === 'digest:queue' && chatId) {
        await ctx.answerCallbackQuery();
        const [settings, items, totalCount, failedItems] = await Promise.all([
          getSettings(),
          listQueuedItems(20),
          countQueuedItems(),
          listFailedItems(10),
        ]);
        await ctx.api.sendMessage(
          chatId,
          formatQueueListMessage(items, settings, totalCount, failedItems),
          {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: buildQueueKeyboard(items, failedItems),
          },
        );
        return;
      }

      // 2. Interactive /antrean buttons (q:refresh, q:up:<id>, q:edit:<id>, q:del:<id>, q:post:<id>, q:retry:<id>)
      if (data.startsWith('q:')) {
        const [, qAction, qIdStr] = data.split(':');

        const refreshQueueView = async () => {
          const [settings, items, totalCount, failedItems] = await Promise.all([
            getSettings(),
            listQueuedItems(20),
            countQueuedItems(),
            listFailedItems(10),
          ]);
          await ctx
            .editMessageText(formatQueueListMessage(items, settings, totalCount, failedItems), {
              parse_mode: 'HTML',
              link_preview_options: { is_disabled: true },
              reply_markup: buildQueueKeyboard(items, failedItems),
            })
            .catch(() => {});
        };

        if (qAction === 'refresh') {
          await ctx.answerCallbackQuery({ text: '🔄 Antrean diperbarui.' });
          await refreshQueueView();
          return;
        }

        const qId = Number(qIdStr);
        if (!Number.isInteger(qId) || qId <= 0) {
          await ctx.answerCallbackQuery({ text: 'ID antrean tidak valid.' });
          return;
        }

        if (qAction === 'up') {
          const bumped = await bumpQueueItemPriority(qId);
          if (!bumped) {
            await ctx.answerCallbackQuery({ text: `Item #${qId} tidak ditemukan di antrean.` });
          } else {
            await ctx.answerCallbackQuery({ text: `⬆️ #${qId} naik ke urutan teratas!` });
          }
          await refreshQueueView();
          return;
        }

        if (qAction === 'edit') {
          if (!chatId) {
            await ctx.answerCallbackQuery({ text: 'Chat tidak ditemukan.' });
            return;
          }
          const res = await reopenAndSendDraftCard(bot, chatId, qId);
          await ctx.answerCallbackQuery({
            text: res.message.slice(0, 195),
            show_alert: !res.ok,
          });
          if (res.reopened) {
            await refreshQueueView();
          }
          return;
        }

        if (qAction === 'del') {
          const deleted = await deleteQueueItem(qId);
          if (!deleted) {
            await ctx.answerCallbackQuery({ text: `Item #${qId} sudah tidak ada.` });
          } else {
            await deleteStorageFiles([
              deleted.source_image_path,
              deleted.banner_image_path,
              ...(deleted.extra_image_paths ?? []),
            ]);
            await ctx.answerCallbackQuery({ text: `🗑 Item #${qId} dihapus.` });
          }
          await refreshQueueView();
          return;
        }

        if (qAction === 'post' || qAction === 'retry') {
          await ctx.answerCallbackQuery({
            text: qAction === 'retry' ? `🔁 Mencoba ulang #${qId}…` : `🚀 Memposting #${qId}…`,
          });
          const res = await publishSpecificItem(
            qId,
            bot,
            qAction === 'retry' ? 'Retry /antrean' : 'Manual /antrean',
          );
          if (!res.item && res.errors.length > 0 && chatId) {
            await ctx.api.sendMessage(chatId, `ℹ️ ${res.errors[0].message}`);
          }
          await refreshQueueView();
          return;
        }
      }

      // 3. Interactive /setting menu callbacks (set:...)
      if (data.startsWith('set:')) {
        const parts = data.split(':');
        const subAction = parts[1];
        const arg = parts.slice(2).join(':');

        const editMenuView = async (view: SettingsView) => {
          const latest = await getSettings();
          const menu = renderSettingsMenu(latest, view);
          await ctx
            .editMessageText(menu.html, {
              parse_mode: 'HTML',
              reply_markup: menu.keyboard,
            })
            .catch(() => {});
        };

        if (subAction === 'view') {
          await ctx.answerCallbackQuery();
          await editMenuView(arg as SettingsView);
          return;
        }

        if (subAction === 'tz') {
          await updateSettings({ timezone: arg });
          await onSettingsChanged();
          await ctx.answerCallbackQuery({ text: `🌐 Timezone → ${arg}` });
          await editMenuView('schedule');
          return;
        }

        if (subAction === 'jitter') {
          const mins = Number(arg);
          await updateSettings({ schedule_jitter_minutes: mins });
          await onSettingsChanged();
          await ctx.answerCallbackQuery({ text: `🎲 Jitter → ±${mins} menit` });
          await editMenuView('schedule');
          return;
        }

        if (subAction === 'cmt_int') {
          const hours = Number(arg);
          await updateSettings({ comment_check_interval_hours: hours });
          await onSettingsChanged();
          await ctx.answerCallbackQuery({
            text: hours > 0 ? `💬 Cek Komentar → tiap ${hours} jam` : '💬 Cek Komentar otomatis → OFF',
          });
          await editMenuView('schedule');
          return;
        }

        if (subAction === 'viral_toggle') {
          const cur = await getSettings();
          const next = cur.viral_alert_enabled === false;
          await updateSettings({ viral_alert_enabled: next });
          await onSettingsChanged();
          await ctx.answerCallbackQuery({
            text: `🔥 Notif Post Ramai → ${next ? 'ON' : 'OFF'}`,
          });
          await editMenuView('schedule');
          return;
        }

        if (subAction === 'color') {
          await updateSettings({ accent_color: arg.toUpperCase() });
          await ctx.answerCallbackQuery({ text: `🎨 Warna → ${arg.toUpperCase()}` });
          await editMenuView('colors');
          return;
        }

        if (subAction === 'toggle') {
          const cur = await getSettings();
          if (arg === 'banner') {
            const next = nextBannerStyle(cur.default_banner_style);
            await updateSettings({ default_banner_style: next });
            await ctx.answerCallbackQuery({
              text: `🎨 Banner default → Gaya ${next} (${bannerStyleName(next)})`,
            });
          } else if (arg === 'link_mode') {
            const next = nextLinkMode(cur.default_link_mode);
            await updateSettings({ default_link_mode: next });
            await ctx.answerCallbackQuery({
              text: `🔗 Posisi default → ${linkModeFullLabel(next)}`,
            });
          } else if (arg === 'caption_style') {
            const next = nextCaptionStyle(cur.default_caption_style);
            await updateSettings({ default_caption_style: next });
            await ctx.answerCallbackQuery({ text: `✍️ Gaya caption → ${next}` });
          } else if (arg === 'topic_tag') {
            const next = !cur.default_use_topic_tag;
            await updateSettings({ default_use_topic_tag: next });
            await ctx.answerCallbackQuery({ text: `🏷️ Topic Tag → ${next ? 'ON' : 'OFF'}` });
          } else if (arg === 'smart_mix') {
            const next = cur.smart_queue_mixing === false;
            await updateSettings({ smart_queue_mixing: next });
            await ctx.answerCallbackQuery({
              text: `🔀 Smart Mixing → ${next ? 'ON (Selang-seling)' : 'OFF (FIFO)'}`,
            });
          } else if (arg === 'auto_fill') {
            const next = cur.auto_fill_morning_slots === false;
            await updateSettings({ auto_fill_morning_slots: next });
            await ctx.answerCallbackQuery({
              text: `🤖 Auto-Fill Pagi → ${next ? 'ON (Otomatis isi slot kosong)' : 'OFF (Manual)'}`,
            });
          }
          await editMenuView('defaults');
          return;
        }

        if (subAction === 'delreply') {
          const idx = Number(arg);
          const cur = await getSettings();
          if (cur.reply_templates.length <= 1) {
            await ctx.answerCallbackQuery({
              text: 'Minimal harus tersisa 1 template reply.',
              show_alert: true,
            });
            return;
          }
          if (!Number.isInteger(idx) || idx < 0 || idx >= cur.reply_templates.length) {
            await ctx.answerCallbackQuery({ text: 'Template sudah berubah, refresh…' });
            await editMenuView('replies_del');
            return;
          }
          const next = cur.reply_templates.filter((_, i) => i !== idx);
          await updateSettings({ reply_templates: next });
          await ctx.answerCallbackQuery({ text: `🗑 Template #${idx + 1} dihapus.` });
          await editMenuView(next.length <= 1 ? 'replies' : 'replies_del');
          return;
        }

        if (subAction === 'input' && chatId && messageId) {
          const field = arg as SettingInputField;
          const { promptHtml, returnView } = getSettingInputPrompt(field);
          await ctx.answerCallbackQuery();

          const prev = pendingInputs.get(userId);
          if (prev) {
            await ctx.api.deleteMessage(chatId, prev.promptMessageId).catch(() => {});
          }

          const sent = await ctx.api.sendMessage(chatId, promptHtml, {
            parse_mode: 'HTML',
            reply_markup: buildCancelInputKeyboard(),
          });

          pendingInputs.set(userId, {
            kind: 'setting',
            field,
            returnView,
            menuChatId: chatId,
            menuMessageId: messageId,
            promptMessageId: sent.message_id,
            expiresAt: Date.now() + 10 * 60 * 1000,
          });
          return;
        }
      }

      // 4. Draft Edit sub-menu callbacks (editmenu:<id>, editback:<id>, edit:<field>:<id>)
      if (data.startsWith('editmenu:') || data.startsWith('editback:')) {
        const [act, draftIdStr] = data.split(':');
        const draftId = Number(draftIdStr);
        const item = await getQueueItemById(draftId);
        if (!item || item.status !== 'draft') {
          await ctx.answerCallbackQuery({ text: 'Draft sudah tidak aktif.', show_alert: true });
          return;
        }
        await ctx.answerCallbackQuery();
        await ctx.editMessageReplyMarkup({
          reply_markup:
            act === 'editmenu' ? buildDraftEditKeyboard(item) : buildDraftKeyboard(item),
        });
        return;
      }

      if (data.startsWith('edit:')) {
        const [, editField, draftIdStr] = data.split(':');
        const draftId = Number(draftIdStr);
        const item = await getQueueItemById(draftId);
        if (!item || item.status !== 'draft') {
          await ctx.answerCallbackQuery({ text: 'Draft sudah tidak aktif.', show_alert: true });
          return;
        }
        if (!chatId || !messageId) return;

        await ctx.answerCallbackQuery();
        const prev = pendingInputs.get(userId);
        if (prev) {
          await ctx.api.deleteMessage(chatId, prev.promptMessageId).catch(() => {});
        }

        const promptText =
          editField === 'name'
            ? `✏️ <b>Edit Nama Produk (#${item.id})</b>\nSaat ini: <code>${escapeHtml(item.product_name)}</code>\n\nKetik nama produk baru:`
            : editField === 'price'
              ? `💰 <b>Edit Harga Produk (#${item.id})</b>\nKetik harga baru:\n• Diskon: <code>299k -> 149k</code>\n• Non-diskon: <code>89k</code>\n• Hapus harga: <code>hapus</code>`
              : `📝 <b>Edit Caption Threads (#${item.id})</b>\nKetik caption baru Anda (mode link saat ini: <b>${item.link_mode}</b>):`;

        const sent = await ctx.api.sendMessage(chatId, promptText, {
          parse_mode: 'HTML',
          reply_markup: buildCancelInputKeyboard(),
        });

        pendingInputs.set(userId, {
          kind: 'draft_edit',
          draftId: item.id,
          field: editField as DraftEditField,
          previewChatId: chatId,
          previewMessageId: messageId,
          promptMessageId: sent.message_id,
          expiresAt: Date.now() + 10 * 60 * 1000,
        });
        return;
      }

      // 5. Standard Draft & Retry callbacks (<action>:<id>)
      const [action, idStr] = data.split(':');
      const id = Number(idStr);

      if (!Number.isInteger(id) || id <= 0) {
        await ctx.answerCallbackQuery({ text: 'ID item tidak valid.' });
        return;
      }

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
        draftSeenIdeas.delete(id);
        await ctx.answerCallbackQuery({ text: `✅ #${id} masuk antrean!` });
        if (updated.post_type === 'discussion') {
          const mode = getDiscussionModeFromItem(updated);
          const photoCount = getReplyPhotoCount(updated);
          const hasLink = Boolean(updated.shopee_url?.trim());
          const partsCount =
            1 + (updated.thread_replies?.length ?? 0) + (photoCount > 0 && !hasLink ? 1 : 0);
          const modeBit =
            mode === 'cerita'
              ? ` | 📖 Utas ${partsCount} bagian`
              : mode === 'spill'
                ? ' | 🎯 Spill'
                : ' | 💬 Obrolan';
          const replyBits = [
            hasLink ? '🔗 Link' : null,
            photoCount > 0 ? `🖼 ${photoCount} foto` : null,
          ].filter(Boolean);
          const replyNote = replyBits.length > 0 ? ` | Reply: ${replyBits.join(' + ')}` : '';
          await ctx.editMessageText(
            `✅ <b>Masuk Antrean (#${updated.id})</b>\n💬 ${escapeHtml(updated.product_name)}${modeBit}${replyNote}\n🏷️ Tag: ${updated.use_topic_tag ? 'ON' : 'OFF'}\n\n${escapeHtml(updated.caption_threads)}`,
            { parse_mode: 'HTML' },
          );
        } else if (isTextOnlyProduct(updated)) {
          await ctx.editMessageText(
            `✅ <b>Masuk Antrean (#${updated.id})</b>\n📦 ${escapeHtml(updated.product_name)}\n📝 Teks Only (Tanpa Gambar) | 🔗 ${linkModeShortLabel(updated.link_mode)} | ✍️ ${updated.caption_style} | 🏷️ Tag: ${updated.use_topic_tag ? 'ON' : 'OFF'}`,
            { parse_mode: 'HTML', link_preview_options: { is_disabled: true } },
          );
        } else {
          const slideCount = 1 + (updated.extra_image_public_urls?.length ?? 0);
          const mediaNote = slideCount > 1 ? ` | 🖼 ${slideCount} foto` : '';
          await ctx.editMessageCaption({
            caption: `✅ <b>Masuk Antrean (#${updated.id})</b>\n📦 ${escapeHtml(updated.product_name)}\n🎨 Gaya ${updated.banner_style} (${bannerStyleName(updated.banner_style)}) | 🔗 ${linkModeShortLabel(updated.link_mode)} | ✍️ ${updated.caption_style} | 🏷️ Tag: ${updated.use_topic_tag ? 'ON' : 'OFF'}${mediaNote}`,
            parse_mode: 'HTML',
          });
        }
        return;
      }

      if (action === 'postdraft') {
        const queued = await enqueueDraft(id);
        if (!queued) {
          await ctx.answerCallbackQuery({ text: `Draft #${id} sudah diproses sebelumnya.` });
          return;
        }
        draftSeenIdeas.delete(id);
        await ctx.answerCallbackQuery({ text: `🚀 Memposting #${id} sekarang…` });
        if (queued.post_type === 'discussion' || isTextOnlyProduct(queued)) {
          await ctx.editMessageText(`🚀 <b>Sedang diposting sekarang (#${id})…</b>`, {
            parse_mode: 'HTML',
          });
        } else {
          await ctx.editMessageCaption({
            caption: `🚀 <b>Sedang diposting sekarang (#${id})…</b>`,
            parse_mode: 'HTML',
          });
        }
        await publishSpecificItem(id, bot, 'Instant Post');
        return;
      }

      if (action === 'cancel') {
        await deleteQueueItem(id);
        draftSeenIdeas.delete(id);
        await deleteStorageFiles([
          item.source_image_path,
          item.banner_image_path,
          ...(item.extra_image_paths ?? []),
        ]);
        await ctx.answerCallbackQuery({ text: `❌ Draft #${id} dibatalkan.` });
        if (item.post_type === 'discussion') {
          await ctx.editMessageText(`❌ <i>Draft diskusi #${id} dibatalkan &amp; dihapus.</i>`, {
            parse_mode: 'HTML',
          });
        } else if (isTextOnlyProduct(item)) {
          await ctx.editMessageText(`❌ <i>Draft produk teks #${id} dibatalkan &amp; dihapus.</i>`, {
            parse_mode: 'HTML',
          });
        } else {
          await ctx.editMessageCaption({
            caption: `❌ <i>Draft #${id} dibatalkan &amp; dihapus.</i>`,
            parse_mode: 'HTML',
          });
        }
        return;
      }

      if (action === 'dregen' || action === 'dmode') {
        const currentMode = getDiscussionModeFromItem(item);
        const targetMode: DiscussionMode =
          action === 'dmode' ? nextDiscussionMode(currentMode) : currentMode;

        await ctx.answerCallbackQuery({
          text:
            targetMode === 'cerita'
              ? '📖 Ganti produk & susun utas cerita 4 bagian…'
              : targetMode === 'spill'
                ? '🎯 Ganti produk & buat mode Spill Rekomendasi…'
                : '💬 Ganti produk & buat ide diskusi baru…',
        });

        const settings = await getSettings();
        const nicheTopic = item.category ?? '';
        const avoidPrevious = recordDraftSeenIdea(
          id,
          `${item.product_name} — ${item.caption_threads}`,
        );

        let trendingContext: string | undefined;
        let focusProductLine: string | undefined;
        let focusProductName: string | undefined;
        try {
          const trendReport = await fetchTrendingReport(nicheTopic);
          const cursor = nextDiscussionCursor(chatId ?? item.telegram_chat_id, nicheTopic);
          const focus = pickTrendingFocus(trendReport, cursor, {
            allowFallbackCategories: !nicheTopic,
          });
          if (focus) {
            focusProductLine = focus.promptLine;
            focusProductName = focus.name;
          } else {
            const snippet = buildTrendingContextSnippet(trendReport);
            if (snippet) trendingContext = snippet;
          }
        } catch {
          // Non-fatal fallback
        }

        const generated = await generateDiscussionPost({
          topic: nicheTopic || undefined,
          mode: targetMode,
          trendingContext,
          focusProduct: focusProductLine,
          avoidPrevious,
          settings,
        });

        const nextTitle = formatDiscussionDraftTitle(
          targetMode,
          nicheTopic,
          focusProductName,
          generated.topicTag,
        );
        const oldReplyPhotos = [item.banner_image_path, ...(item.extra_image_paths ?? [])].filter(
          (p) => Boolean(p && p.trim()),
        );
        const updated = await updateQueueItem(id, {
          product_name: nextTitle,
          caption_style: discussionModeToCaptionStyle(targetMode),
          caption_threads: generated.threads,
          caption_x: generated.x,
          thread_replies: generated.replies ?? [],
          shopee_url: '',
          banner_image_path: '',
          banner_public_url: '',
          extra_image_paths: [],
          extra_image_public_urls: [],
          topic_tag: generated.topicTag ?? item.topic_tag,
        });
        if (oldReplyPhotos.length > 0) {
          await deleteStorageFiles(oldReplyPhotos);
        }
        recordDraftSeenIdea(id, `${focusProductName ?? nextTitle} — ${updated.caption_threads}`);

        await ctx.editMessageText(buildDiscussionPreviewHtml(updated), {
          parse_mode: 'HTML',
          reply_markup: buildDiscussionKeyboard(updated),
        });
        return;
      }

      if (action === 'dtag') {
        const updated = await updateQueueItem(id, {
          use_topic_tag: !item.use_topic_tag,
        });
        await ctx.answerCallbackQuery({
          text: `🏷️ Topic Tag: ${updated.use_topic_tag ? 'ON' : 'OFF'}`,
        });
        await ctx.editMessageText(buildDiscussionPreviewHtml(updated), {
          parse_mode: 'HTML',
          reply_markup: buildDiscussionKeyboard(updated),
        });
        return;
      }

      if (action === 'dtopic') {
        if (!chatId || !messageId) return;
        await ctx.answerCallbackQuery();
        const prev = pendingInputs.get(userId);
        if (prev) {
          await ctx.api.deleteMessage(chatId, prev.promptMessageId).catch(() => {});
        }
        const sent = await ctx.api.sendMessage(
          chatId,
          [
            `🎯 <b>Ganti Topik / Produk Diskusi (#${item.id})</b>`,
            `Saat ini: <code>${escapeHtml(item.product_name)}</code>`,
            '',
            'Ketik nama produk atau topik baru yang ingin dibahas (AI akan langsung generate ulang dengan mode saat ini):',
            '<i>Contoh: kipas angin portable, sunscreen kulit berminyak, atau tips belanja anak kos</i>',
          ].join('\n'),
          {
            parse_mode: 'HTML',
            reply_markup: buildCancelInputKeyboard(),
          },
        );
        pendingInputs.set(userId, {
          kind: 'draft_edit',
          draftId: item.id,
          field: 'topic',
          previewChatId: chatId,
          previewMessageId: messageId,
          promptMessageId: sent.message_id,
          expiresAt: Date.now() + 10 * 60 * 1000,
        });
        return;
      }

      if (action === 'dedit') {
        if (!chatId || !messageId) return;
        await ctx.answerCallbackQuery();
        const prev = pendingInputs.get(userId);
        if (prev) {
          await ctx.api.deleteMessage(chatId, prev.promptMessageId).catch(() => {});
        }
        const isStory = getDiscussionModeFromItem(item) === 'cerita';
        const editHint = isStory
          ? `✏️ <b>Edit Utas Cerita (#${item.id})</b>\nKetik ulang semua bagian cerita, pisahkan tiap bagian dengan baris <code>---</code>:\n\n<pre>Bagian 1 (Post Utama)\n---\nBagian 2 (Reply 1)\n---\nBagian 3 (Reply 2)\n---\nBagian 4 (Reply 3)</pre>`
          : `✏️ <b>Edit Teks Diskusi (#${item.id})</b>\nKetik teks postingan baru Anda (tanpa link; pakai pemisah baris <code>---</code> jika ingin menjadikannya utas bersambung):`;

        const sent = await ctx.api.sendMessage(chatId, editHint, {
          parse_mode: 'HTML',
          reply_markup: buildCancelInputKeyboard(),
        });
        pendingInputs.set(userId, {
          kind: 'draft_edit',
          draftId: item.id,
          field: 'caption',
          previewChatId: chatId,
          previewMessageId: messageId,
          promptMessageId: sent.message_id,
          expiresAt: Date.now() + 10 * 60 * 1000,
        });
        return;
      }

      if (action === 'dlink' || action === 'dsoftsell') {
        if (!chatId || !messageId) return;
        await ctx.answerCallbackQuery();
        const prev = pendingInputs.get(userId);
        if (prev) {
          await ctx.api.deleteMessage(chatId, prev.promptMessageId).catch(() => {});
        }
        const mode = getDiscussionModeFromItem(item);
        const targetLabel =
          mode === 'cerita' ? 'Reply Penutup / Bagian 5' : 'Reply 1 di bawah post';
        const currentNote = item.shopee_url
          ? `\nLink aktif saat ini: <code>${escapeHtml(item.shopee_url)}</code>\nKetik <code>hapus</code> jika ingin membuang link (foto reply tetap aman).`
          : '';
        const sent = await ctx.api.sendMessage(
          chatId,
          [
            `🔗 <b>Link Produk di ${targetLabel} (#${item.id})</b>${currentNote}`,
            '',
            'Kirim link Shopee (boleh tambah 1 kalimat info produk di baris atasnya), AI akan merangkai kalimat reply yang halus &amp; nyambung:',
            '<pre>Kipas Portable Mini 39rb\nhttps://s.shopee.co.id/xxxx</pre>',
          ].join('\n'),
          {
            parse_mode: 'HTML',
            reply_markup: buildCancelInputKeyboard(),
          },
        );
        pendingInputs.set(userId, {
          kind: 'draft_edit',
          draftId: item.id,
          field: 'softsell',
          previewChatId: chatId,
          previewMessageId: messageId,
          promptMessageId: sent.message_id,
          expiresAt: Date.now() + 10 * 60 * 1000,
        });
        return;
      }

      if (action === 'dphoto') {
        if (!chatId || !messageId) return;
        await ctx.answerCallbackQuery();
        const prev = pendingInputs.get(userId);
        if (prev) {
          await ctx.api.deleteMessage(chatId, prev.promptMessageId).catch(() => {});
        }
        const photoCount = getReplyPhotoCount(item);
        const mode = getDiscussionModeFromItem(item);
        const targetLabel =
          mode === 'cerita' ? 'Reply Penutup / Bagian 5' : 'Reply 1 di bawah post';
        const currentNote =
          photoCount > 0
            ? `\nFoto aktif saat ini: <b>${photoCount} foto asli polos</b>.\nKetik <code>hapus</code> untuk menghapus foto (link tetap aman), atau kirim foto baru untuk menggantinya.`
            : '';
        const sent = await ctx.api.sendMessage(
          chatId,
          [
            `🖼 <b>Foto Asli Polos di ${targetLabel} (#${item.id})</b>${currentNote}`,
            '',
            'Kirim <b>1 foto produk asli</b> atau <b>album 2–10 foto</b> (langsung polos tanpa banner). Jika kamu juga memasang <b>🔗 Link Reply</b>, foto &amp; link otomatis tergabung dalam 1 reply yang sama.',
          ].join('\n'),
          {
            parse_mode: 'HTML',
            reply_markup: buildCancelInputKeyboard(),
          },
        );
        pendingInputs.set(userId, {
          kind: 'discussion_reply_photo',
          draftId: item.id,
          previewChatId: chatId,
          previewMessageId: messageId,
          promptMessageId: sent.message_id,
          expiresAt: Date.now() + 10 * 60 * 1000,
        });
        return;
      }

      if (action === 'banner') {
        if (isTextOnlyProduct(item)) {
          await ctx.answerCallbackQuery({ text: 'Draft ini mode Teks Only (tanpa gambar).' });
          return;
        }
        const nextStyle = nextBannerStyle(item.banner_style);
        await ctx.answerCallbackQuery({
          text: `🎨 Merender Gaya ${nextStyle} (${bannerStyleName(nextStyle)})…`,
        });
        const settings = await getSettings();
        const srcBuffer = await downloadImageFromStorage(item.source_image_path);
        const newBanner = await renderBannerPng({
          productImageBuffer: srcBuffer,
          productName: item.product_name,
          originalPrice: item.original_price,
          promoPrice: item.promo_price,
          discountPercent: item.discount_percent,
          style: nextStyle,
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

      if (action === 'linkmode') {
        const nextMode: LinkMode = isTextOnlyProduct(item)
          ? item.link_mode === 'caption'
            ? 'reply'
            : 'caption'
          : nextLinkMode(item.link_mode);
        await ctx.answerCallbackQuery({
          text:
            nextMode === 'reply_media'
              ? '🔗 Mode Reply Semua (Post Teks Only, Foto+Link di Reply)…'
              : nextMode === 'caption'
                ? '🔗 Pindah link ke caption (isi caption tetap)…'
                : '🔗 Mode Reply Link (Foto di Post, Link di Reply)…',
        });

        const nextThreadsCaption = adaptCaptionForLinkMode(
          item.caption_threads,
          item.shopee_url,
          nextMode,
          495,
        );
        const nextXCaption = adaptCaptionForLinkMode(
          item.caption_x,
          item.shopee_url,
          nextMode,
          275,
        );

        const updated = await updateQueueItem(id, {
          link_mode: nextMode,
          caption_threads: nextThreadsCaption,
          caption_x: nextXCaption,
        });

        await refreshPreviewMessage(ctx, updated);
        return;
      }

      if (action === 'regen' || action === 'capstyle') {
        await ctx.answerCallbackQuery({ text: '🔄 Memperbarui caption via AI…' });
        const settings = await getSettings();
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
          linkMode: item.link_mode,
          useTopicTag: item.use_topic_tag,
          settings,
        });

        const updated = await updateQueueItem(id, {
          caption_style: nextCapStyle,
          caption_threads: captions.threads,
          caption_x: captions.x,
          topic_tag: captions.topicTag ?? item.topic_tag,
        });
        await refreshPreviewMessage(ctx, updated);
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
