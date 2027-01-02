import { InlineKeyboard } from 'grammy';
import type {
  BannerStyle,
  BotSettings,
  CaptionStyle,
  DiscussionMode,
  IncomingComment,
  LinkMode,
  PostLog,
  PostMetrics,
  QueueItem,
} from '../types/index.js';
import type { PerformanceReportData, GroupStats } from '../services/report.service.js';
import {
  classifyIncomingComment,
  containsExternalUrl,
  isTopLevelThreadsComment,
  type CommentHistoryTurn,
  type ReplyAssistResult,
} from '../services/ai.service.js';
import type { AutoFillResult } from '../services/autofill.service.js';
import { formatRupiah } from './parsers.js';

export function discussionModeToCaptionStyle(mode: DiscussionMode): CaptionStyle {
  if (mode === 'spill') return 'santai';
  if (mode === 'cerita') return 'to_the_point';
  return 'variatif';
}

export function getDiscussionModeFromItem(item: QueueItem): DiscussionMode {
  if (item.caption_style === 'to_the_point') {
    return 'cerita';
  }
  if (item.caption_style === 'santai') return 'spill';
  return 'obrolan';
}

export function getReplyPhotoCount(
  item: Pick<QueueItem, 'banner_public_url' | 'extra_image_public_urls'>,
): number {
  return [item.banner_public_url, ...(item.extra_image_public_urls ?? [])].filter((u) =>
    Boolean(u && u.trim()),
  ).length;
}

export function nextDiscussionMode(current: DiscussionMode): DiscussionMode {
  const order: DiscussionMode[] = ['obrolan', 'spill', 'cerita'];
  const idx = order.indexOf(current);
  return order[(idx + 1) % order.length];
}

function getBannerStyleDisplay(style: BannerStyle): string {
  if (style === 'P') return 'Gaya P (Polos)';
  if (style === 'A') return 'Gaya A (Kartu Promo)';
  return 'Gaya B (Minimalis)';
}

function getNextBannerStyle(current: BannerStyle): BannerStyle {
  const order: BannerStyle[] = ['B', 'A', 'P'];
  const idx = order.indexOf(current);
  return order[(idx + 1) % order.length];
}

function getNextLinkMode(current: LinkMode): LinkMode {
  const order: LinkMode[] = ['reply', 'reply_media', 'caption'];
  const idx = order.indexOf(current);
  return order[(idx + 1) % order.length];
}

function getLinkModeDisplay(mode: LinkMode): string {
  if (mode === 'reply_media') return 'Reply Semua (Foto+Link)';
  if (mode === 'reply') return 'Reply Link';
  return 'Caption';
}

function getLinkModeShortButton(mode: LinkMode): string {
  if (mode === 'reply_media') return 'Reply Semua';
  if (mode === 'reply') return 'Reply Link';
  return 'Caption';
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function isTextOnlyProduct(
  item: Pick<QueueItem, 'post_type' | 'banner_public_url' | 'source_image_path'>,
): boolean {
  return (
    (item.post_type ?? 'product') === 'product' &&
    !item.banner_public_url?.trim() &&
    !item.source_image_path?.trim()
  );
}

export function buildDraftPreviewCaption(
  item: QueueItem,
  options?: { duplicateWarning?: string | null },
): string {
  const textOnly = isTextOnlyProduct(item);
  const priceLine =
    item.promo_price && item.original_price && item.original_price > item.promo_price
      ? `<s>${formatRupiah(item.original_price)}</s> → <b>${formatRupiah(item.promo_price)}</b> (${item.discount_percent ?? 0}% OFF)`
      : item.promo_price
        ? `<b>${formatRupiah(item.promo_price)}</b>`
        : '<i>Tanpa info harga</i>';

  const extraCount = textOnly ? 0 : (item.extra_image_public_urls?.length ?? 0);
  const lines = [
    `📝 <b>Preview Draft #${item.id}</b>`,
    ...(item.status === 'draft' && item.queued_at
      ? [
          '✏️ <i>Mode Edit Antrean — selesai edit, tap <b>✅ Masuk Antrean</b> untuk mengembalikan ke urutan semula.</i>',
        ]
      : []),
    `📦 <b>${escapeHtml(item.product_name)}</b>`,
    `💰 ${priceLine}`,
    textOnly
      ? `📝 Media: <b>Teks Only (Tanpa Gambar)</b> | 🔗 Link: <b>${getLinkModeDisplay(item.link_mode)}</b>`
      : `🎨 Banner: <b>${getBannerStyleDisplay(item.banner_style)}</b> | 🔗 Posisi: <b>${getLinkModeDisplay(item.link_mode)}</b>`,
    `✍️ Caption: <b>${item.caption_style}</b> | 🏷️ Tag: <b>${item.use_topic_tag ? `ON (${escapeHtml(item.topic_tag ?? '-')})` : 'OFF'}</b>`,
  ];

  if (!textOnly && item.link_mode === 'reply_media') {
    lines.push('📝 <i>Post Utama = Teks Only • Foto/Carousel + Link terbit di Reply 1</i>');
  }

  if (extraCount > 0) {
    lines.push(
      `🖼 Carousel: <b>${1 + extraCount} foto</b> (Slide 1 banner + ${extraCount} foto asli)`,
    );
  }

  if (options?.duplicateWarning) {
    lines.push(`⚠️ <i>${escapeHtml(options.duplicateWarning)}</i>`);
  }

  lines.push('');
  lines.push('<b>Threads Caption:</b>');

  const headerHtml = `${lines.join('\n')}\n`;
  // Photo captions are capped at 1024 chars by Telegram; text-only previews have 4096 chars
  const maxTotalLen = textOnly ? 3800 : 1010;
  const maxEscapedCaptionLen = Math.max(80, maxTotalLen - headerHtml.length);
  let rawCaption = item.caption_threads;
  while (escapeHtml(rawCaption).length > maxEscapedCaptionLen && rawCaption.length > 20) {
    rawCaption = `${rawCaption.slice(0, Math.max(20, rawCaption.length - 15)).trim()}…`;
  }
  return `${headerHtml}${escapeHtml(rawCaption)}`;
}

export function buildDraftKeyboard(item: QueueItem): InlineKeyboard {
  const textOnly = isTextOnlyProduct(item);
  if (textOnly) {
    const nextLink: LinkMode = item.link_mode === 'caption' ? 'reply' : 'caption';
    return new InlineKeyboard()
      .text('✅ Masuk Antrean', `approve:${item.id}`)
      .text('🚀 Post Sekarang', `postdraft:${item.id}`)
      .row()
      .text('🔄 Ubah Caption', `regen:${item.id}`)
      .text(`🔗 Ke ${getLinkModeShortButton(nextLink)}`, `linkmode:${item.id}`)
      .row()
      .text(`✍️ Gaya: ${item.caption_style}`, `capstyle:${item.id}`)
      .text(`🏷️ Tag: ${item.use_topic_tag ? 'ON → OFF' : 'OFF → ON'}`, `tag:${item.id}`)
      .row()
      .text('✏️ Edit Info', `editmenu:${item.id}`)
      .text('❌ Batal', `cancel:${item.id}`);
  }

  const nextBanner = getNextBannerStyle(item.banner_style);
  const nextBannerLabel = nextBanner === 'P' ? 'Polos (P)' : `Gaya ${nextBanner}`;
  const nextLink = getNextLinkMode(item.link_mode);

  return new InlineKeyboard()
    .text('✅ Masuk Antrean', `approve:${item.id}`)
    .text('🚀 Post Sekarang', `postdraft:${item.id}`)
    .row()
    .text('🔄 Ubah Caption', `regen:${item.id}`)
    .text(`🎨 Ke ${nextBannerLabel}`, `banner:${item.id}`)
    .row()
    .text(`🔗 Ke ${getLinkModeShortButton(nextLink)}`, `linkmode:${item.id}`)
    .text(`✍️ Gaya: ${item.caption_style}`, `capstyle:${item.id}`)
    .row()
    .text(`🏷️ Tag: ${item.use_topic_tag ? 'ON → OFF' : 'OFF → ON'}`, `tag:${item.id}`)
    .text('✏️ Edit Info', `editmenu:${item.id}`)
    .row()
    .text('❌ Batal', `cancel:${item.id}`);
}

export function buildPendingProductNoPhotoKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text('📝 Lanjut Tanpa Gambar', 'prod:noimg')
    .text('❌ Batal', 'prod:cancel');
}

export function buildDiscussionPreviewHtml(item: QueueItem): string {
  const mode = getDiscussionModeFromItem(item);
  const replies = (item.thread_replies ?? []).filter((r) => r.trim().length > 0);
  const photoCount = getReplyPhotoCount(item);
  const hasLink = Boolean(item.shopee_url?.trim());
  const hasLinkClosing =
    hasLink && replies.length > 0 && replies[replies.length - 1].includes(item.shopee_url.trim());
  const needsPhotoOnlyClosing = photoCount > 0 && !hasLinkClosing;
  const totalParts = 1 + replies.length + (needsPhotoOnlyClosing ? 1 : 0);

  const modeLabel =
    mode === 'cerita'
      ? `📖 Cerita Bersambung (${totalParts} bagian)`
      : mode === 'spill'
        ? '🎯 Spill Rekomendasi (Pancing Komen)'
        : '💬 Obrolan Organik';

  const metaExtras: string[] = [];
  if (hasLink) metaExtras.push('🔗 Link: <b>ON</b>');
  if (photoCount > 0) metaExtras.push(`🖼 Foto Reply: <b>${photoCount} foto</b>`);
  const extraSuffix = metaExtras.length > 0 ? ` | ${metaExtras.join(' | ')}` : '';

  const lines = [
    `💬 <b>Preview Draft Diskusi #${item.id}</b>`,
    ...(item.status === 'draft' && item.queued_at
      ? [
          '✏️ <i>Mode Edit Antrean — selesai edit, tap <b>✅ Masuk Antrean</b> untuk mengembalikan ke urutan semula.</i>',
        ]
      : []),
    `📌 <b>${escapeHtml(item.product_name)}</b>`,
    `🎭 Mode: <b>${modeLabel}</b> | 🏷️ Tag: <b>${item.use_topic_tag ? `ON (${escapeHtml(item.topic_tag ?? '-')})` : 'OFF'}</b>${extraSuffix}`,
    '',
  ];

  if (replies.length > 0 || needsPhotoOnlyClosing) {
    lines.push(`<b>[1/${totalParts}] Post Utama:</b>`);
    lines.push(escapeHtml(item.caption_threads));
    replies.forEach((replyText, idx) => {
      const isClosingWithLink = hasLinkClosing && idx === replies.length - 1;
      const closingTag = isClosingWithLink
        ? photoCount > 0
          ? ` (🔗 Link + 🖼 ${photoCount} foto polos)`
          : ' (🔗 Link Produk)'
        : '';
      lines.push('');
      lines.push(`<b>[${idx + 2}/${totalParts}] Reply ${idx + 1}${closingTag}:</b>`);
      lines.push(escapeHtml(replyText));
    });
    if (needsPhotoOnlyClosing) {
      lines.push('');
      lines.push(`<b>[${totalParts}/${totalParts}] Reply Penutup (🖼 ${photoCount} foto asli polos):</b>`);
      lines.push(
        photoCount > 1
          ? `<i>(Carousel ${photoCount} foto produk asli tanpa banner)</i>`
          : '<i>(1 foto produk asli tanpa banner)</i>',
      );
    }
  } else {
    lines.push('<b>Isi Post Threads:</b>');
    lines.push(escapeHtml(item.caption_threads));
  }

  return lines.join('\n');
}

export function buildDiscussionKeyboard(item: QueueItem): InlineKeyboard {
  const mode = getDiscussionModeFromItem(item);
  const photoCount = getReplyPhotoCount(item);
  const nextMode = nextDiscussionMode(mode);
  const nextModeLabel =
    nextMode === 'cerita'
      ? '📖 Ke Mode Cerita'
      : nextMode === 'spill'
        ? '🎯 Ke Mode Spill'
        : '💬 Ke Mode Obrolan';

  return new InlineKeyboard()
    .text('✅ Masuk Antrean', `approve:${item.id}`)
    .text('🚀 Post Sekarang', `postdraft:${item.id}`)
    .row()
    .text('🔄 Ganti Produk/Ide', `dregen:${item.id}`)
    .text(nextModeLabel, `dmode:${item.id}`)
    .row()
    .text('🎯 Ganti Topik', `dtopic:${item.id}`)
    .text('✏️ Edit Teks', `dedit:${item.id}`)
    .row()
    .text(item.shopee_url ? '🔗 Edit/Hapus Link' : '🔗 + Link Reply', `dlink:${item.id}`)
    .text(photoCount > 0 ? `🖼 Foto (${photoCount})` : '🖼 + Foto Reply', `dphoto:${item.id}`)
    .row()
    .text(`🏷️ Tag: ${item.use_topic_tag ? 'ON → OFF' : 'OFF → ON'}`, `dtag:${item.id}`)
    .text('❌ Batal', `cancel:${item.id}`);
}

export function buildDraftEditKeyboard(item: QueueItem): InlineKeyboard {
  return new InlineKeyboard()
    .text('✏️ Edit Nama', `edit:name:${item.id}`)
    .text('💰 Edit Harga', `edit:price:${item.id}`)
    .row()
    .text('📝 Edit Caption', `edit:caption:${item.id}`)
    .row()
    .text('⬅️ Kembali ke Preview', `editback:${item.id}`);
}

export function buildQueueKeyboard(items: QueueItem[], failedItems: QueueItem[] = []): InlineKeyboard {
  const kb = new InlineKeyboard();
  // Show direct Priority Up, Edit, Post & Delete buttons for the top 6 queued items
  items.slice(0, 6).forEach((item, idx) => {
    if (idx > 0) {
      kb.text(`⬆️ #${item.id}`, `q:up:${item.id}`);
    }
    kb.text(`✏️ #${item.id}`, `q:edit:${item.id}`)
      .text(idx === 0 ? `🚀 Post #${item.id}` : `🚀 #${item.id}`, `q:post:${item.id}`)
      .text(`🗑 #${item.id}`, `q:del:${item.id}`)
      .row();
  });

  // Show direct Edit, Retry & Delete buttons for failed items (up to 4)
  for (const failed of failedItems.slice(0, 4)) {
    kb.text(`✏️ #${failed.id}`, `q:edit:${failed.id}`)
      .text(`🔁 Retry #${failed.id}`, `q:retry:${failed.id}`)
      .text(`🗑 #${failed.id}`, `q:del:${failed.id}`)
      .row();
  }

  kb.text('🔄 Refresh', 'q:refresh').text('❌ Tutup', 'ui:close');
  return kb;
}

export function buildDigestKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text('💬 Buat Diskusi', 'trend:discuss:umum')
    .text('🎯 Buat Spill', 'trend:spill:umum')
    .row()
    .text('📖 Buat Utas Cerita', 'trend:story:umum')
    .text('🔥 Cek Trending', 'digest:trending')
    .row()
    .text('📦 Stok 3 Draft', 'digest:stok3')
    .text('📋 Lihat Antrean', 'digest:queue');
}

export function buildBatchStockSummaryHtml(
  drafts: QueueItem[],
  failedCount: number,
  topic: string,
): string {
  const header = topic
    ? `📦 <b>Stok Konten Selesai (Topik: ${escapeHtml(topic)})</b>`
    : '📦 <b>Stok Konten Selesai (Sesuai Tren Hari Ini)</b>';

  const lines = [header, `✅ Berhasil dibuat: <b>${drafts.length} draft</b>`];
  if (failedCount > 0) {
    lines.push(`⚠️ Gagal dibuat: <b>${failedCount}</b>`);
  }

  if (drafts.length > 0) {
    lines.push('');
    drafts.forEach((d, idx) => {
      const mode = getDiscussionModeFromItem(d);
      const badge = mode === 'cerita' ? '📖 Utas' : mode === 'spill' ? '🎯 Spill' : '💬 Obrolan';
      lines.push(`${idx + 1}. <b>#${d.id}</b> [${badge}] ${escapeHtml(d.product_name.slice(0, 55))}`);
    });
    lines.push(
      '',
      '<i>Kamu bisa review/edit satu per satu di atas, atau klik tombol di bawah untuk langsung memasukkan semua draft aktif ke antrean.</i>',
    );
  }
  return lines.join('\n');
}

export function buildBatchStockSummaryKeyboard(draftIds: number[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (draftIds.length > 0) {
    kb.text(`✅ Masuk Antrean Semua (${draftIds.length})`, `batchapprove:${draftIds.join(',')}`).row();
  }
  kb.text('❌ Tutup', 'ui:close');
  return kb;
}

export function formatReplyAssistHtml(result: ReplyAssistResult): string {
  const styleMeta: Record<'santai' | 'lucu' | 'membantu', string> = {
    santai: '1️⃣ 😊 <b>Santai / Relatable</b>',
    lucu: '2️⃣ 😄 <b>Lucu / Witty</b>',
    membantu: '3️⃣ 🤝 <b>Membantu / Solusi</b>',
  };

  const lines = [
    '💬 <b>Asisten Balas Cepat Threads (Tap untuk Copy)</b>',
    `📌 Konteks: <i>${escapeHtml(result.detectedContext)}</i>`,
    '',
  ];

  for (const opt of result.options) {
    lines.push(styleMeta[opt.style]);
    lines.push(`<pre>${escapeHtml(opt.text)}</pre>`);
    lines.push('');
  }

  lines.push('<i>Tap salah satu kotak di atas untuk copy, lalu paste langsung di kolom reply Threads.</i>');
  return lines.join('\n');
}

export function buildReplyAssistKeyboard(sessionKey: string): InlineKeyboard {
  return new InlineKeyboard()
    .text('🔄 Buat 3 Opsi Lain', `rassist:regen:${sessionKey}`)
    .text('❌ Tutup', 'ui:close');
}

export function formatIncomingCommentHtml(
  comment: IncomingComment,
  parentTurn?: CommentHistoryTurn | null,
): string {
  const qi = comment.queue_items;
  const postTitle = qi?.product_name ?? `Post #${comment.queue_item_id ?? '-'}`;
  const kindBadge =
    (qi?.post_type ?? 'product') === 'product'
      ? '🛍️ Produk'
      : qi?.caption_style === 'to_the_point'
        ? '📖 Utas Cerita'
        : qi?.caption_style === 'santai'
          ? '🎯 Spill'
          : '💬 Obrolan';
  const authorLabel = `@${escapeHtml(comment.author_username || 'netizen')}`;
  const postLink = comment.comment_permalink
    ? ` (<a href="${escapeHtml(comment.comment_permalink)}">Lihat di Threads</a>)`
    : '';
  const draft = (comment.ai_draft_reply ?? '').trim() || '(Belum ada draf balasan)';
  const classification = classifyIncomingComment(comment.comment_text);

  const lines = [
    `💬 <b>Komentar Baru (#${comment.id})</b> · <b>${classification.badge}</b>${postLink}`,
    `📌 Post [${kindBadge}]: <b>${escapeHtml(postTitle.slice(0, 55))}</b>`,
  ];

  if (parentTurn && parentTurn.text.trim()) {
    const cleanParent = parentTurn.text.replace(/\s+/g, ' ').trim();
    const snippet = cleanParent.length > 90 ? `${cleanParent.slice(0, 89)}…` : cleanParent;
    lines.push(`↩️ <i>Membalas ${escapeHtml(parentTurn.author)}: "${escapeHtml(snippet)}"</i>`);
  }

  lines.push(
    `👤 <b>${authorLabel}:</b>`,
    `<blockquote>${escapeHtml(comment.comment_text.slice(0, 500))}</blockquote>`,
    '',
    '🤖 <b>Draf Balasan AI:</b>',
    `<pre>${escapeHtml(draft.slice(0, 495))}</pre>`,
  );

  return lines.join('\n');
}

export function buildIncomingCommentKeyboard(comment: IncomingComment): InlineKeyboard {
  const draftHasLink = containsExternalUrl(comment.ai_draft_reply ?? '');
  const canHide = isTopLevelThreadsComment(comment);

  const kb = new InlineKeyboard()
    .text('✅ Kirim Balasan', `cmt:send:${comment.id}`)
    .text('🔄 Ganti Draf', `cmt:regen:${comment.id}`)
    .row()
    .text('✏️ Edit Balasan', `cmt:edit:${comment.id}`)
    .text(draftHasLink ? '🔗 Lepas Link' : '🔗 + Link Produk', draftHasLink ? `cmt:unlink:${comment.id}` : `cmt:addlink:${comment.id}`)
    .row();

  if (canHide) {
    kb.text('🙈 Sembunyikan', `cmt:hide:${comment.id}`);
  }
  kb.text('❌ Abaikan', `cmt:ignore:${comment.id}`);
  return kb;
}

export function buildUnhideCommentKeyboard(commentId: number): InlineKeyboard {
  return new InlineKeyboard()
    .text('👁 Tampilkan Lagi', `cmt:unhide:${commentId}`)
    .text('❌ Tutup', 'ui:close');
}

export function formatViralPostAlertHtml(
  log: PostLog,
  metrics: PostMetrics,
  settings: Pick<BotSettings, 'viral_views_threshold' | 'viral_replies_threshold'>,
): string {
  const title = log.queue_items?.product_name?.trim() || `Post #${log.queue_item_id}`;
  const kindLabel =
    (log.post_type ?? 'product') === 'discussion'
      ? log.caption_style === 'to_the_point'
        ? '📖 Utas Cerita'
        : log.caption_style === 'santai'
          ? '🎯 Spill'
          : '💬 Obrolan'
      : '🛍️ Produk';
  const views = metrics.views ?? 0;
  const likes = metrics.likes ?? 0;
  const replies = metrics.replies ?? 0;
  const reposts = metrics.reposts ?? 0;
  const repostPart = reposts > 0 ? ` | 🔁 ${reposts}` : '';
  const linkLine = log.post_url
    ? `🔗 <a href="${escapeHtml(log.post_url)}">Buka Postingan di Threads</a>`
    : '';
  const hasExistingLink = Boolean(log.queue_items?.shopee_url?.trim());
  const linkNote = hasExistingLink
    ? '<i>(Post ini sudah ada link produk — kamu tetap bisa tambah reply soft-sell produk lain atau bikin Part 2!)</i>'
    : '<i>Post organik ini lagi didorong algoritma! Cocok buat selipkan 1 reply soft-sell link Shopee atau langsung bikin Part 2 di niche yg sama.</i>';

  return [
    `🔥 <b>Post Lagi Ramai! (#${log.queue_item_id})</b>`,
    `📌 [${kindLabel}]: <b>${escapeHtml(title.slice(0, 65))}</b>`,
    `👀 <b>${views}</b> views | ❤️ <b>${likes}</b> | 💬 <b>${replies}</b> replies${repostPart}`,
    ...(linkLine ? [linkLine] : []),
    '',
    linkNote,
    `<i>Ambang batas aktif: ≥${settings.viral_views_threshold ?? 100} views atau ≥${settings.viral_replies_threshold ?? 5} replies (bisa diatur di /setting).</i>`,
  ].join('\n');
}

export function buildViralPostAlertKeyboard(log: PostLog): InlineKeyboard {
  return new InlineKeyboard()
    .text('🔗 Tambah Reply Link Produk', `viral:link:${log.queue_item_id}`)
    .row()
    .text('✨ Buat Post Part 2', `viral:part2:${log.queue_item_id}`)
    .text('❌ Tutup', 'ui:close');
}

export function formatViralSoftSellPreviewHtml(
  queueItemId: number,
  postTitle: string,
  replyText: string,
  postUrl?: string | null,
): string {
  const linkPart = postUrl ? ` (<a href="${escapeHtml(postUrl)}">Post Asli</a>)` : '';
  return [
    `🔗 <b>Preview Reply Soft-Sell untuk Post #${queueItemId}</b>${linkPart}`,
    `📌 ${escapeHtml(postTitle.slice(0, 65))}`,
    '',
    `<pre>${escapeHtml(replyText.slice(0, 495))}</pre>`,
    '',
    '<i>Review dulu sebelum dikirim sebagai reply di bawah post yg lagi ramai ini.</i>',
  ].join('\n');
}

export function buildViralSoftSellPreviewKeyboard(sessionKey: string): InlineKeyboard {
  return new InlineKeyboard()
    .text('✅ Kirim Reply ke Threads', `vsoft:send:${sessionKey}`)
    .text('🔄 Ganti Teks', `vsoft:regen:${sessionKey}`)
    .row()
    .text('✏️ Edit Manual', `vsoft:edit:${sessionKey}`)
    .text('❌ Batal', `vsoft:cancel:${sessionKey}`);
}

export function buildMoreCommentsKeyboard(nextBatchSize: number): InlineKeyboard {
  return new InlineKeyboard()
    .text(`📥 Muat ${nextBatchSize} Berikutnya`, 'cmt:more')
    .text('❌ Tutup', 'ui:close');
}

export function buildReportKeyboard(activeDays: number): InlineKeyboard {
  const presets = [7, 14, 30];
  const kb = new InlineKeyboard();
  for (const d of presets) {
    const mark = activeDays === d ? '✓ ' : '';
    kb.text(`${mark}${d} Hari`, `rep:${d}`);
  }
  kb.row()
    .text('🔄 Refresh', `rep:${activeDays}`)
    .text('❌ Tutup', 'ui:close');
  return kb;
}

export function formatTemplateMessage(): string {
  return [
    '📋 <b>Format Pengiriman Produk (Tap untuk Copy)</b>',
    '',
    '<b>1️⃣ Produk Diskon (kirim bersama 1 foto produk asli atau album 2–10 foto untuk Carousel):</b>',
    '<pre>Nama: Earbuds Wireless ANC Pro\nHarga Asli: 299k\nHarga Promo: 149k\nCatatan: baterai awet 30 jam, bass mantap\nLink: https://s.shopee.co.id/xxxx</pre>',
    '',
    '<b>2️⃣ Produk Tanpa Diskon:</b>',
    '<pre>Nama: Botol Minum Vacuum 1 Liter\nHarga Asli: 89k\nCatatan: tahan dingin 12 jam, anti bocor\nLink: https://s.shopee.co.id/xxxx</pre>',
    '',
    '<b>Catatan:</b>',
    '• Wajib diisi: <b>Nama</b> &amp; <b>Link</b>',
    '• Opsional: <b>Harga Asli</b>, <b>Harga Promo</b>, <b>Catatan</b> (bahan AI tulis caption)',
    '• <b>Carousel (2–10 foto):</b> Slide 1 otomatis jadi banner (harga/diskon), Slide 2 dst. tampil sebagai foto asli bersih.',
    '• <b>Foto bersifat opsional:</b> boleh kirim <b>foto/album + teks format</b> sekaligus, kirim <b>teks dulu lalu fotonya</b>, atau kirim <b>teks saja</b> lalu tap <b>📝 Lanjut Tanpa Gambar</b>.',
  ].join('\n');
}

export function formatHelpMessage(settings: BotSettings): string {
  const cmtInterval = settings.comment_check_interval_hours ?? 2;
  const cmtDays = settings.comment_lookback_days ?? 7;
  const cmtScheduleLine =
    cmtInterval > 0
      ? `• Cek Komentar: <b>Tiap ${cmtInterval} jam</b> (${cmtDays} hari terakhir, jam tenang 23:00–07:00)`
      : '• Cek Komentar: <b>OFF</b> (manual via /komen)';
  const viralLine =
    settings.viral_alert_enabled !== false
      ? `• Notif Post Ramai: <b>ON</b> (≥${settings.viral_views_threshold ?? 100} views atau ≥${settings.viral_replies_threshold ?? 5} replies)`
      : '• Notif Post Ramai: <b>OFF</b>';

  return [
    '🤖 <b>Shopee Affiliate Bot — Panduan & Perintah</b>',
    '',
    '<b>📥 Cara Tambah Produk ke Antrean:</b>',
    'Kirim <b>1 foto produk asli</b> atau <b>album 2–10 foto (Carousel)</b> dengan caption sesuai format (ketik /format untuk template siap copy):',
    '<pre>Nama: Earbuds Wireless ANC Pro\nHarga Asli: 299k\nHarga Promo: 149k\nCatatan: baterai awet 30 jam\nLink: https://s.shopee.co.id/xxxx</pre>',
    '<i>(Foto opsional: boleh kirim teks dulu lalu fotonya, atau langsung tap <b>📝 Lanjut Tanpa Gambar</b>. Jika tidak diskon, hapus baris Harga Promo.)</i>',
    '',
    '<b>🛠 Daftar Perintah:</b>',
    '• /help — Tampilkan panduan &amp; daftar perintah ini',
    '• /format — Salin template format pengiriman produk',
    '• /trending — Riset produk viral 7 hari terakhir via YouTube ID &amp; Google Trends (bisa <code>/trending niche</code>)',
    '• /diskusi — Buat post obrolan organik, <code>/diskusi spill [topik]</code>, atau <code>/diskusi cerita [topik]</code> (opsional tambah link &amp; foto polos di reply)',
    '• /stok — Buat 3–6 draft organik sekaligus dari produk tren berbeda (contoh: <code>/stok 3</code> atau <code>/stok 4 rumah</code>)',
    '• /balas — Asisten balas cepat post Threads orang lain (kirim <code>/balas teks post</code>, ketik <code>/balas</code> lalu kirim teks/screenshot, atau screenshot + caption <code>/balas</code>)',
    '• /komen — Scan &amp; balas komentar masuk (prioritas tanya link/harga, tombol + link produk, &amp; sembunyikan spam)',
    '• /antrean — Kelola &amp; edit antrean atau item gagal (edit via tombol ✏️ atau <code>/antrean edit ID</code>, naikkan prioritas, post sekarang, retry, hapus)',
    '• /report — Laporan performa (avg &amp; total) &amp; eksperimen A/B (default 7 hari, bisa <code>/report 14</code> atau <code>/report 30</code>)',
    '• /test — Tes koneksi Supabase, AI, Threads API, YouTube &amp; Google Trends (bisa <code>/test ai</code>, <code>/test threads</code>, <code>/test trend</code>)',
    '• /cleanup — Bersihkan draft menggantung (&gt;24 jam) &amp; file Storage post lama (&gt;14 hari)',
    '• /setting — Atur jadwal, timezone, jitter, auto-fill pagi, smart mix, gaya banner, link/foto, prompt AI, reply, notif post ramai, &amp; monitor komentar',
    '',
    `⏰ <b>Jadwal Aktif (${escapeHtml(settings.timezone)}):</b>`,
    `• Digest &amp; Auto-Fill Pagi: <b>${escapeHtml(settings.digest_time)}</b> (${settings.auto_fill_morning_slots !== false ? 'Auto-Fill ON' : 'Auto-Fill OFF'})`,
    `• Auto-Post: <b>${escapeHtml(settings.post_times.join(', '))}</b> (jitter ±${settings.schedule_jitter_minutes} mnt)`,
    `• Report Harian: <b>${escapeHtml(settings.report_time)}</b>`,
    cmtScheduleLine,
    viralLine,
  ].join('\n');
}

export function formatQueueListMessage(
  items: QueueItem[],
  settings: BotSettings,
  totalCount?: number,
  failedItems: QueueItem[] = [],
): string {
  const total = totalCount ?? items.length;
  if (items.length === 0 && failedItems.length === 0) {
    return '📭 <b>Antrean kosong.</b>\nKirim foto + link Shopee atau buat /diskusi untuk menambahkan postingan baru.';
  }

  const lines = [
    `📋 <b>Antrean Aktif (${total} item${total > items.length ? `, menampilkan ${items.length} teratas` : ''})</b>`,
    `⏰ Slot harian: <b>${escapeHtml(settings.post_times.join(', '))}</b> (${escapeHtml(settings.timezone)}) | 🔀 Smart Mix: <b>${settings.smart_queue_mixing !== false ? 'ON' : 'OFF'}</b>`,
    '',
  ];

  if (items.length === 0) {
    lines.push('<i>Belum ada item berstatus antrean.</i>');
  } else {
    items.forEach((item, idx) => {
      const priorityBadge = item.priority > 0 ? ' ⭐' : '';
      lines.push(
        `${idx + 1}. <b>#${item.id}</b>${priorityBadge} ${escapeHtml(item.product_name.slice(0, 55))}`,
      );
      if (item.post_type === 'discussion') {
        const mode = getDiscussionModeFromItem(item);
        const photoCount = getReplyPhotoCount(item);
        const hasLink = Boolean(item.shopee_url?.trim());
        const partsCount =
          1 + (item.thread_replies?.length ?? 0) + (photoCount > 0 && !hasLink ? 1 : 0);
        const discLabel =
          mode === 'cerita'
            ? `📖 Utas Cerita (${partsCount} bagian)`
            : mode === 'spill'
              ? '🎯 Spill Rekomendasi'
              : '💬 Obrolan Organik';
        const extras = [
          hasLink ? '🔗 Link' : null,
          photoCount > 0 ? `🖼 ${photoCount} foto` : null,
        ].filter(Boolean);
        const extraNote = extras.length > 0 ? ` | ${extras.join(' + ')}` : '';
        lines.push(`   ${discLabel} | Tag: ${item.use_topic_tag ? 'ON' : 'OFF'}${extraNote}`);
      } else {
        const textOnly = isTextOnlyProduct(item);
        const price = item.promo_price ? formatRupiah(item.promo_price) : 'Tanpa harga';
        const disc = item.discount_percent ? ` (-${item.discount_percent}%)` : '';
        const slideCount = textOnly ? 0 : 1 + (item.extra_image_public_urls?.length ?? 0);
        const carouselNote = slideCount > 1 ? ` | 🖼 ${slideCount} foto` : '';
        const styleText = textOnly ? '📝 Teks Only' : `Gaya ${item.banner_style}`;
        lines.push(
          `   💰 ${price}${disc} | ${styleText} | ${getLinkModeShortButton(item.link_mode)} | Tag: ${item.use_topic_tag ? 'ON' : 'OFF'}${carouselNote}`,
        );
      }
    });
  }

  if (failedItems.length > 0) {
    lines.push('', `⚠️ <b>Gagal Posting (${failedItems.length}):</b>`);
    failedItems.slice(0, 6).forEach((failed) => {
      const errSnippet = failed.last_error
        ? escapeHtml(failed.last_error.slice(0, 90))
        : 'Error tidak diketahui';
      lines.push(
        `• <b>#${failed.id}</b> ${escapeHtml(failed.product_name.slice(0, 45))}\n  <code>${errSnippet}</code>`,
      );
    });
  }

  lines.push('');
  lines.push(
    'Tap tombol di bawah untuk <b>✏️ Edit</b>, naikkan prioritas (<b>⬆️</b>), <b>🚀 Post</b>, <b>🔁 Retry</b>, atau <b>🗑 Hapus</b>.',
  );
  if (total > 6) {
    lines.push('<i>Tip: untuk edit item di luar 6 teratas, ketik <code>/antrean edit ID</code>.</i>');
  }
  return lines.join('\n');
}

export function formatDigestMessage(
  items: QueueItem[],
  settings: BotSettings,
  totalCount?: number,
  autoFill?: AutoFillResult,
): string {
  const total = totalCount ?? items.length;
  const slots = settings.post_times;
  const todayItems = items.slice(0, slots.length);
  const missing = Math.max(0, slots.length - todayItems.length);
  const autoFilledIds = new Set((autoFill?.created ?? []).map((c) => c.id));

  const flags: string[] = [];
  if (settings.smart_queue_mixing !== false) flags.push('🔀 Smart Mix');
  if (settings.auto_fill_morning_slots !== false) flags.push('🤖 Auto-Fill');
  const flagSuffix = flags.length > 0 ? ` | ${flags.join(' · ')}` : '';

  const lines = [
    `☀️ <b>Rangkuman "Best Deal" Hari Ini</b>`,
    `🗓 Zona waktu: <b>${escapeHtml(settings.timezone)}</b> | Total antrean: <b>${total}</b>${flagSuffix}`,
    '',
  ];

  if (todayItems.length === 0) {
    lines.push('⚠️ <b>Antrean masih kosong!</b> Belum ada konten untuk jadwal hari ini.');
  } else {
    todayItems.forEach((item, i) => {
      const slot = slots[i] ?? '-';
      const autoBadge = autoFilledIds.has(item.id) ? ' 🤖' : '';
      lines.push(
        `⏰ <b>${escapeHtml(slot)}</b> — #${item.id}${autoBadge} ${escapeHtml(item.product_name.slice(0, 55))}`,
      );
      if (item.post_type === 'discussion') {
        const mode = getDiscussionModeFromItem(item);
        const photoCount = getReplyPhotoCount(item);
        const hasLink = Boolean(item.shopee_url?.trim());
        const partsCount =
          1 + (item.thread_replies?.length ?? 0) + (photoCount > 0 && !hasLink ? 1 : 0);
        const discLabel =
          mode === 'cerita'
            ? `📖 Utas Cerita (${partsCount} bag.)`
            : mode === 'spill'
              ? '🎯 Spill Rekomendasi'
              : '💬 Obrolan Organik';
        const extras = [
          hasLink ? '🔗 Link' : null,
          photoCount > 0 ? `🖼 ${photoCount} foto` : null,
        ].filter(Boolean);
        const extraNote = extras.length > 0 ? ` | ${extras.join(' + ')}` : '';
        lines.push(`   ${discLabel} | Tag: ${item.use_topic_tag ? 'ON' : 'OFF'}${extraNote}`);
      } else {
        const textOnly = isTextOnlyProduct(item);
        const price = item.promo_price ? formatRupiah(item.promo_price) : '-';
        const disc = item.discount_percent ? ` <b>(-${item.discount_percent}%)</b>` : '';
        const styleText = textOnly ? '📝 Teks Only' : `Gaya ${item.banner_style}`;
        lines.push(`   💰 ${price}${disc} | ${styleText} | ${getLinkModeShortButton(item.link_mode)}`);
      }
    });
  }

  if (autoFill && autoFill.created.length > 0) {
    lines.push('', `🤖 <b>Auto-Fill Pagi (+${autoFill.created.length} slot otomatis masuk antrean):</b>`);
    autoFill.created.forEach((item) => {
      const snippet = item.caption_threads.replace(/\s+/g, ' ').trim().slice(0, 85);
      lines.push(`• <b>#${item.id}</b> — <i>"${escapeHtml(snippet)}${item.caption_threads.length > 85 ? '…' : ''}"</i>`);
    });
    lines.push('<i>(Masih bisa hapus/ganti sebelum jam tayang lewat tombol 📋 Lihat Antrean di bawah.)</i>');
  }

  if (autoFill && autoFill.errors.length > 0) {
    lines.push('', `⚠️ <b>Catatan Auto-Fill:</b> <code>${escapeHtml(autoFill.errors[0].slice(0, 140))}</code>`);
  }

  if (missing > 0) {
    lines.push('');
    lines.push(`🔔 <b>Pengingat:</b> Antrean untuk hari ini masih kurang <b>${missing} konten</b> lagi. Kirim foto + link Shopee atau pakai tombol cepat di bawah.`);
  }

  return lines.join('\n');
}

function formatGroupBlock(title: string, groups: GroupStats[]): string {
  if (groups.length === 0) return '';
  const rows = groups.map(
    (g) =>
      `• <b>${escapeHtml(g.label)}</b> (${g.posts} post)\n` +
      `   avg: <b>${g.avgViews}</b> views · ${g.avgLikes} likes · ${g.avgReplies} replies\n` +
      `   total: <b>${g.totalViews}</b> views · ${g.totalLikes} likes · ${g.totalReplies} replies`,
  );
  return `<b>${title}:</b>\n${rows.join('\n')}`;
}

export function formatPerformanceReport(data: PerformanceReportData): string {
  const repostSummary = data.totalReposts > 0 ? ` | ${data.totalReposts} reposts` : '';
  const sections: string[] = [
    `📊 <b>Laporan Performa & Eksperimen (${data.days} Hari Terakhir)</b>`,
    `✅ Berhasil: <b>${data.totalSuccess}</b> | ❌ Gagal: <b>${data.totalFailed}</b> | 🔄 Insights tersinkron: <b>${data.syncedCount}</b>`,
    `📈 Total Keseluruhan: <b>${data.totalViews}</b> views | <b>${data.totalLikes}</b> likes | <b>${data.totalReplies}</b> replies${repostSummary}`,
  ];

  const blocks = [
    formatGroupBlock('📌 Tipe Post', data.byPostType),
    formatGroupBlock('🎭 Mode Diskusi', data.byDiscussionMode),
    formatGroupBlock('🎨 Gaya Banner (Produk)', data.byBannerStyle),
    formatGroupBlock('🔗 Posisi Link (Produk)', data.byLinkMode),
    formatGroupBlock('✍️ Gaya Caption (Produk)', data.byCaptionStyle),
    formatGroupBlock('🏷️ Topic Tag', data.byTopicTag),
  ].filter(Boolean);

  if (blocks.length > 0) {
    sections.push('', ...blocks.join('\n\n').split('\n'));
  } else {
    sections.push('', '<i>Belum ada data post sukses dalam periode ini.</i>');
  }

  if (data.topPosts && data.topPosts.length > 0) {
    const medals = ['🥇', '🥈', '🥉'];
    sections.push('', '<b>🏆 Top 3 Post Terbaik:</b>');
    data.topPosts.forEach((p, idx) => {
      const medal = medals[idx] ?? `${idx + 1}.`;
      const shortTitle = escapeHtml(p.title.slice(0, 50));
      const titleHtml = p.postUrl
        ? `<a href="${escapeHtml(p.postUrl)}">${shortTitle}</a>`
        : `<b>${shortTitle}</b>`;
      const repostPart = p.reposts > 0 ? ` | ${p.reposts} reposts` : '';
      sections.push(
        `${medal} ${titleHtml} (${escapeHtml(p.typeLabel)})\n   👀 <b>${p.views}</b> views | ❤️ ${p.likes} | 💬 ${p.replies}${repostPart}`,
      );
    });
  }

  if (data.recentErrors.length > 0) {
    sections.push('');
    sections.push('<b>⚠️ Error Terbaru:</b>');
    for (const err of data.recentErrors) {
      sections.push(`• #${err.queueItemId} (${err.platform}): <code>${err.error}</code>`);
    }
  }

  if (data.syncErrors.length > 0) {
    sections.push('');
    sections.push('<b>ℹ️ Catatan Sync Insights:</b>');
    for (const se of data.syncErrors) {
      sections.push(`• <code>${escapeHtml(se.slice(0, 140))}</code>`);
    }
  }

  return sections.join('\n');
}
