import { InlineKeyboard } from 'grammy';
import type { BotSettings, QueueItem } from '../types/index.js';
import type { PerformanceReportData, GroupStats } from '../services/report.service.js';
import { formatRupiah } from './parsers.js';

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function buildDraftPreviewCaption(
  item: QueueItem,
  options?: { duplicateWarning?: string | null },
): string {
  const priceLine =
    item.promo_price && item.original_price && item.original_price > item.promo_price
      ? `<s>${formatRupiah(item.original_price)}</s> → <b>${formatRupiah(item.promo_price)}</b> (${item.discount_percent ?? 0}% OFF)`
      : item.promo_price
        ? `<b>${formatRupiah(item.promo_price)}</b>`
        : '<i>Tanpa info harga</i>';

  const extraCount = item.extra_image_public_urls?.length ?? 0;
  const lines = [
    `📝 <b>Preview Draft #${item.id}</b>`,
    `📦 <b>${escapeHtml(item.product_name)}</b>`,
    `💰 ${priceLine}`,
    `🎨 Banner: <b>Gaya ${item.banner_style}</b> | 🔗 Link: <b>${item.link_mode}</b>`,
    `✍️ Caption: <b>${item.caption_style}</b> | 🏷️ Tag: <b>${item.use_topic_tag ? `ON (${escapeHtml(item.topic_tag ?? '-')})` : 'OFF'}</b>`,
  ];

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
  // Safely budget plain caption text BEFORE escaping so HTML tags are never broken
  const maxEscapedCaptionLen = Math.max(80, 1010 - headerHtml.length);
  let rawCaption = item.caption_threads;
  while (escapeHtml(rawCaption).length > maxEscapedCaptionLen && rawCaption.length > 20) {
    rawCaption = `${rawCaption.slice(0, Math.max(20, rawCaption.length - 15)).trim()}…`;
  }
  return `${headerHtml}${escapeHtml(rawCaption)}`;
}

export function buildDraftKeyboard(item: QueueItem): InlineKeyboard {
  const nextBanner = item.banner_style === 'B' ? 'A' : 'B';
  const nextLink = item.link_mode === 'reply' ? 'caption' : 'reply';

  return new InlineKeyboard()
    .text('✅ Masuk Antrean', `approve:${item.id}`)
    .text('🚀 Post Sekarang', `postdraft:${item.id}`)
    .row()
    .text('🔄 Ubah Caption', `regen:${item.id}`)
    .text(`🎨 Ganti Gaya ${nextBanner}`, `banner:${item.id}`)
    .row()
    .text(`🔗 Link: ${nextLink}`, `linkmode:${item.id}`)
    .text(`✍️ Gaya: ${item.caption_style}`, `capstyle:${item.id}`)
    .row()
    .text(`🏷️ Tag: ${item.use_topic_tag ? 'ON → OFF' : 'OFF → ON'}`, `tag:${item.id}`)
    .text('❌ Batal', `cancel:${item.id}`);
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
    '• Boleh kirim <b>foto/album + caption format</b> sekaligus, atau kirim <b>teks format dulu</b> baru kirim foto/albumnya.',
  ].join('\n');
}

export function formatHelpMessage(settings: BotSettings): string {
  return [
    '🤖 <b>Shopee Affiliate Bot — Panduan & Perintah</b>',
    '',
    '<b>📥 Cara Tambah Produk ke Antrean:</b>',
    'Kirim <b>1 foto produk asli</b> atau <b>album 2–10 foto (Carousel)</b> dengan caption sesuai format (ketik /format untuk template siap copy):',
    '<pre>Nama: Earbuds Wireless ANC Pro\nHarga Asli: 299k\nHarga Promo: 149k\nCatatan: baterai awet 30 jam\nLink: https://s.shopee.co.id/xxxx</pre>',
    '<i>(Boleh juga kirim teks format dulu lalu kirim foto produknya di pesan berikutnya. Jika tidak diskon, hapus baris Harga Promo.)</i>',
    '',
    '<b>🛠 Daftar Perintah:</b>',
    '• /help — Tampilkan panduan ini',
    '• /format — Template format pengiriman produk siap copy',
    '• /antrean — Lihat daftar antrean & hapus item',
    '• /hapus <code>&lt;id&gt;</code> — Hapus 1 item dari antrean (contoh: <code>/hapus 5</code>)',
    '• /postnow — Langsung post 1 item teratas sekarang juga',
    '• /report — Tarik metrik Threads Insights & perbandingan A/B (7 hari)',
    '• /test — Tes koneksi AI 9Router (Caption & Vision) & Threads API (bisa <code>/test ai</code> / <code>/test threads</code>)',
    '• /cleanup — Bersihkan draft menggantung (>24 jam) & gambar post lama (>14 hari)',
    '• /setting — Lihat & ubah pengaturan dinamis (jadwal, timezone, jitter, gaya, prompt, reply)',
    '',
    `⏰ <b>Jadwal Aktif (${escapeHtml(settings.timezone)}):</b>`,
    `• Digest Pagi: <b>${escapeHtml(settings.digest_time)}</b>`,
    `• Auto-Post: <b>${escapeHtml(settings.post_times.join(', '))}</b> (jitter ±${settings.schedule_jitter_minutes} mnt)`,
    `• Report Harian: <b>${escapeHtml(settings.report_time)}</b>`,
  ].join('\n');
}

export function formatQueueListMessage(
  items: QueueItem[],
  settings: BotSettings,
  totalCount?: number,
): string {
  const total = totalCount ?? items.length;
  if (items.length === 0) {
    return '📭 <b>Antrean kosong.</b>\nKirim foto/screenshot + link Shopee untuk menambahkan produk baru.';
  }

  const lines = [
    `📋 <b>Antrean Aktif (${total} produk${total > items.length ? `, menampilkan ${items.length} teratas` : ''})</b>`,
    `⏰ Slot harian: <b>${escapeHtml(settings.post_times.join(', '))}</b> (${escapeHtml(settings.timezone)})`,
    '',
  ];

  items.forEach((item, idx) => {
    const price = item.promo_price ? formatRupiah(item.promo_price) : 'Tanpa harga';
    const disc = item.discount_percent ? ` (-${item.discount_percent}%)` : '';
    const slideCount = 1 + (item.extra_image_public_urls?.length ?? 0);
    const carouselNote = slideCount > 1 ? ` | 🖼 ${slideCount} foto` : '';
    lines.push(
      `${idx + 1}. <b>#${item.id}</b> ${escapeHtml(item.product_name.slice(0, 55))}`,
    );
    lines.push(
      `   💰 ${price}${disc} | Gaya ${item.banner_style} | Link: ${item.link_mode} | Tag: ${item.use_topic_tag ? 'ON' : 'OFF'}${carouselNote}`,
    );
  });

  lines.push('');
  lines.push('Gunakan <code>/hapus &lt;id&gt;</code> untuk menghapus, atau /postnow untuk langsung posting item #1.');
  return lines.join('\n');
}

export function formatDigestMessage(
  items: QueueItem[],
  settings: BotSettings,
  totalCount?: number,
): string {
  const total = totalCount ?? items.length;
  const slots = settings.post_times;
  const todayItems = items.slice(0, slots.length);
  const missing = Math.max(0, slots.length - todayItems.length);

  const lines = [
    `☀️ <b>Rangkuman "Best Deal" Hari Ini</b>`,
    `🗓 Zona waktu: <b>${escapeHtml(settings.timezone)}</b> | Total antrean: <b>${total}</b>`,
    '',
  ];

  if (todayItems.length === 0) {
    lines.push('⚠️ <b>Antrean masih kosong!</b> Belum ada produk untuk jadwal hari ini.');
  } else {
    todayItems.forEach((item, i) => {
      const slot = slots[i] ?? '-';
      const price = item.promo_price ? formatRupiah(item.promo_price) : '-';
      const disc = item.discount_percent ? ` <b>(-${item.discount_percent}%)</b>` : '';
      lines.push(`⏰ <b>${escapeHtml(slot)}</b> — #${item.id} ${escapeHtml(item.product_name.slice(0, 55))}`);
      lines.push(`   💰 ${price}${disc} | Gaya ${item.banner_style} | Link: ${item.link_mode}`);
    });
  }

  if (missing > 0) {
    lines.push('');
    lines.push(`🔔 <b>Pengingat:</b> Antrean untuk hari ini masih kurang <b>${missing} produk</b> lagi. Kirim foto + link Shopee untuk melengkapi slot.`);
  }

  return lines.join('\n');
}

export function formatSettingsMessage(settings: BotSettings): string {
  return [
    '⚙️ <b>Pengaturan Dinamis Bot (Supabase)</b>',
    '',
    `• <code>timezone</code>: <b>${escapeHtml(settings.timezone)}</b>`,
    `• <code>digest_time</code>: <b>${escapeHtml(settings.digest_time)}</b>`,
    `• <code>post_times</code>: <b>${escapeHtml(settings.post_times.join(','))}</b>`,
    `• <code>report_time</code>: <b>${escapeHtml(settings.report_time)}</b>`,
    `• <code>jitter</code>: <b>${settings.schedule_jitter_minutes}</b> menit`,
    `• <code>banner</code>: <b>Gaya ${settings.default_banner_style}</b>`,
    `• <code>link_mode</code>: <b>${settings.default_link_mode}</b>`,
    `• <code>caption_style</code>: <b>${settings.default_caption_style}</b>`,
    `• <code>topic_tag</code>: <b>${settings.default_use_topic_tag ? 'on' : 'off'}</b>`,
    `• <code>accent_color</code>: <b>${escapeHtml(settings.accent_color)}</b>`,
    `• <code>no_discount_badge</code>: <b>${escapeHtml(settings.no_discount_badge)}</b>`,
    `• <code>reply_templates</code>: <b>${settings.reply_templates.length} variasi aktif</b>`,
    '',
    '<b>Cara ubah lewat chat:</b>',
    '<code>/setting timezone Asia/Makassar</code>',
    '<code>/setting post_times 08:00,12:00,19:30</code>',
    '<code>/setting digest_time 07:30</code>',
    '<code>/setting report_time 21:00</code>',
    '<code>/setting jitter 10</code>',
    '<code>/setting banner A</code> (atau <code>B</code>)',
    '<code>/setting link_mode caption</code> (atau <code>reply</code>)',
    '<code>/setting caption_style santai</code> (<code>santai</code> | <code>to_the_point</code> | <code>variatif</code>)',
    '<code>/setting topic_tag on</code> (atau <code>off</code>)',
    '<code>/setting accent_color #EE4D2D</code>',
    '<code>/setting no_discount_badge WORTH IT</code>',
    '<code>/setting prompt santai Instruksi baru...</code>',
    '<code>/setting list_prompt</code>',
    '<code>/setting add_reply Teks reply baru {link}</code>',
    '<code>/setting list_reply</code>',
  ].join('\n');
}

function formatGroupBlock(title: string, groups: GroupStats[]): string {
  if (groups.length === 0) return '';
  const rows = groups.map(
    (g) =>
      `• <b>${escapeHtml(g.label)}</b> (${g.posts} post): avg <b>${g.avgViews}</b> views | ${g.avgLikes} likes | ${g.avgReplies} replies`,
  );
  return `<b>${title}:</b>\n${rows.join('\n')}`;
}

export function formatPerformanceReport(data: PerformanceReportData): string {
  const sections: string[] = [
    `📊 <b>Laporan Performa & Eksperimen (${data.days} Hari Terakhir)</b>`,
    `✅ Berhasil: <b>${data.totalSuccess}</b> | ❌ Gagal: <b>${data.totalFailed}</b> | 🔄 Insights tersinkron: <b>${data.syncedCount}</b>`,
  ];

  const blocks = [
    formatGroupBlock('🎨 Gaya Banner', data.byBannerStyle),
    formatGroupBlock('🔗 Posisi Link', data.byLinkMode),
    formatGroupBlock('✍️ Gaya Caption', data.byCaptionStyle),
    formatGroupBlock('🏷️ Topic Tag', data.byTopicTag),
  ].filter(Boolean);

  if (blocks.length > 0) {
    sections.push('', ...blocks.join('\n\n').split('\n'));
  } else {
    sections.push('', '<i>Belum ada data post sukses dalam periode ini.</i>');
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
