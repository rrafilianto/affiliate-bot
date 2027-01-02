import { InlineKeyboard } from 'grammy';
import type { BannerStyle, BotSettings, LinkMode } from '../types/index.js';
import { escapeHtml } from './formatters.js';

export function bannerStyleName(style: BannerStyle): string {
  if (style === 'A') return 'Kartu Promo';
  if (style === 'P') return 'Polos';
  return 'Minimalis';
}

export function nextBannerStyle(current: BannerStyle): BannerStyle {
  const order: BannerStyle[] = ['B', 'A', 'P'];
  const idx = order.indexOf(current);
  return order[(idx + 1) % order.length];
}

export function nextLinkMode(current: LinkMode): LinkMode {
  const order: LinkMode[] = ['reply', 'reply_media', 'caption'];
  const idx = order.indexOf(current);
  return order[(idx + 1) % order.length];
}

export function linkModeShortLabel(mode: LinkMode): string {
  if (mode === 'reply_media') return 'Reply Semua';
  if (mode === 'reply') return 'Reply Link';
  return 'Caption';
}

export function linkModeFullLabel(mode: LinkMode): string {
  if (mode === 'reply_media') return 'Reply Semua (Post Teks Only, Foto+Link di Reply)';
  if (mode === 'reply') return 'Reply Link (Foto di Post, Link di Reply)';
  return 'Caption (Foto+Link di Post)';
}

export type SettingsView =
  | 'main'
  | 'schedule'
  | 'defaults'
  | 'colors'
  | 'prompts'
  | 'replies'
  | 'replies_del';

export type SettingInputField =
  | 'post_times'
  | 'digest_time'
  | 'report_time'
  | 'timezone'
  | 'jitter'
  | 'comment_days'
  | 'viral_thresholds'
  | 'accent_color'
  | 'no_discount_badge'
  | 'prompt_santai'
  | 'prompt_to_the_point'
  | 'prompt_variatif'
  | 'prompt_diskusi'
  | 'prompt_diskusi_spill'
  | 'prompt_diskusi_cerita'
  | 'add_reply';

export const COLOR_PRESETS: Array<{ label: string; hex: string }> = [
  { label: '🟠 Shopee', hex: '#EE4D2D' },
  { label: '⚫ Hitam', hex: '#18181B' },
  { label: '🔴 Merah', hex: '#DC2626' },
  { label: '🔵 Biru', hex: '#2563EB' },
  { label: '🟢 Hijau', hex: '#16A34A' },
  { label: '🟣 Ungu', hex: '#7C3AED' },
];

export const TIMEZONE_PRESETS: Array<{ label: string; tz: string }> = [
  { label: 'WIB', tz: 'Asia/Jakarta' },
  { label: 'WITA', tz: 'Asia/Makassar' },
  { label: 'WIT', tz: 'Asia/Jayapura' },
];

export const JITTER_PRESETS = [0, 5, 10, 15];
export const COMMENT_INTERVAL_PRESETS: Array<{ label: string; hours: number }> = [
  { label: 'OFF', hours: 0 },
  { label: '2 jam', hours: 2 },
  { label: '3 jam', hours: 3 },
  { label: '6 jam', hours: 6 },
];

function shortTzLabel(tz: string): string {
  if (tz === 'Asia/Jakarta') return 'WIB (Asia/Jakarta)';
  if (tz === 'Asia/Makassar') return 'WITA (Asia/Makassar)';
  if (tz === 'Asia/Jayapura') return 'WIT (Asia/Jayapura)';
  return tz;
}

function truncate(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

export function renderSettingsMenu(
  settings: BotSettings,
  view: SettingsView = 'main',
): { html: string; keyboard: InlineKeyboard } {
  if (view === 'schedule') {
    const cmtInterval = settings.comment_check_interval_hours ?? 2;
    const cmtDays = settings.comment_lookback_days ?? 7;
    const cmtLabel =
      cmtInterval > 0
        ? `Tiap ${cmtInterval} jam (${cmtDays} hari terakhir, tenang 23:00–07:00)`
        : 'OFF (manual via /komen saja)';
    const viralOn = settings.viral_alert_enabled !== false;
    const viralViews = settings.viral_views_threshold ?? 100;
    const viralReplies = settings.viral_replies_threshold ?? 5;
    const viralLabel = viralOn
      ? `ON (≥${viralViews} views atau ≥${viralReplies} replies)`
      : 'OFF';

    const html = [
      '⏰ <b>Pengaturan Jadwal &amp; Timezone</b>',
      '',
      `• Timezone: <b>${escapeHtml(shortTzLabel(settings.timezone))}</b>`,
      `• Digest Pagi: <b>${escapeHtml(settings.digest_time)}</b>`,
      `• Jam Post: <b>${escapeHtml(settings.post_times.join(', '))}</b>`,
      `• Report Harian: <b>${escapeHtml(settings.report_time)}</b>`,
      `• Random Jitter: <b>±${settings.schedule_jitter_minutes} menit</b>`,
      `• Monitor Komentar: <b>${escapeHtml(cmtLabel)}</b>`,
      `• Notif Post Ramai: <b>${escapeHtml(viralLabel)}</b>`,
      '',
      '<i>Pilih preset 1× tap atau klik Edit untuk ubah jam (cron otomatis reload).</i>',
    ].join('\n');

    const kb = new InlineKeyboard();
    for (const preset of TIMEZONE_PRESETS) {
      const active = settings.timezone === preset.tz ? '✓ ' : '';
      kb.text(`${active}${preset.label}`, `set:tz:${preset.tz}`);
    }
    kb.text('✏️ TZ Lain', 'set:input:timezone').row();

    for (const j of JITTER_PRESETS) {
      const active = settings.schedule_jitter_minutes === j ? '✓ ' : '';
      kb.text(`${active}Jitter ${j}m`, `set:jitter:${j}`);
    }
    kb.row();

    for (const preset of COMMENT_INTERVAL_PRESETS) {
      const active = cmtInterval === preset.hours ? '✓ ' : '';
      kb.text(`${active}💬 ${preset.label}`, `set:cmt_int:${preset.hours}`);
    }
    kb.row()
      .text('✏️ Jam Post', 'set:input:post_times')
      .text('✏️ Digest', 'set:input:digest_time')
      .text('✏️ Report', 'set:input:report_time')
      .row()
      .text(`✏️ Rentang Komen (${cmtDays}h)`, 'set:input:comment_days')
      .text(`🔥 Post Ramai: ${viralOn ? 'ON' : 'OFF'}`, 'set:viral_toggle')
      .row()
      .text(`✏️ Ambang Ramai (${viralViews}v/${viralReplies}r)`, 'set:input:viral_thresholds')
      .row()
      .text('⬅️ Kembali', 'set:view:main')
      .text('❌ Tutup', 'ui:close');

    return { html, keyboard: kb };
  }

  if (view === 'defaults') {
    const nextBanner = nextBannerStyle(settings.default_banner_style);
    const nextLink = nextLinkMode(settings.default_link_mode);

    const html = [
      '🎨 <b>Pengaturan Default &amp; Banner</b>',
      '',
      `• Banner Default: <b>Gaya ${settings.default_banner_style}</b> (${bannerStyleName(settings.default_banner_style)})`,
      `• Posisi Foto &amp; Link: <b>${linkModeFullLabel(settings.default_link_mode)}</b>`,
      `• Gaya Caption: <b>${settings.default_caption_style}</b>`,
      `• Topic Tag: <b>${settings.default_use_topic_tag ? 'ON' : 'OFF'}</b>`,
      `• Smart Mixing (Selang-Seling): <b>${settings.smart_queue_mixing !== false ? 'ON' : 'OFF'}</b>`,
      `• Auto-Fill Pagi (${escapeHtml(settings.digest_time)}): <b>${settings.auto_fill_morning_slots !== false ? 'ON' : 'OFF'}</b>`,
      `• Warna Aksen: <b>${escapeHtml(settings.accent_color)}</b>`,
      `• Label Non-Diskon: <b>${escapeHtml(settings.no_discount_badge)}</b>`,
      '',
      '<i>Tap tombol di bawah untuk langsung mengganti nilai default. (Gaya P = Foto Asli Polos tanpa banner)</i>',
    ].join('\n');

    const kb = new InlineKeyboard()
      .text(`🎨 Banner: ${settings.default_banner_style} → ${nextBanner}`, 'set:toggle:banner')
      .text(`🔗 Ke ${linkModeShortLabel(nextLink)}`, 'set:toggle:link_mode')
      .row()
      .text(`✍️ Caption: ${settings.default_caption_style}`, 'set:toggle:caption_style')
      .text(`🏷️ Tag: ${settings.default_use_topic_tag ? 'ON → OFF' : 'OFF → ON'}`, 'set:toggle:topic_tag')
      .row()
      .text(
        `🔀 Smart Mix: ${settings.smart_queue_mixing !== false ? 'ON → OFF' : 'OFF → ON'}`,
        'set:toggle:smart_mix',
      )
      .text(
        `🤖 Auto-Fill: ${settings.auto_fill_morning_slots !== false ? 'ON → OFF' : 'OFF → ON'}`,
        'set:toggle:auto_fill',
      )
      .row()
      .text(`🎨 Warna (${settings.accent_color})`, 'set:view:colors')
      .text('✏️ Label Non-Diskon', 'set:input:no_discount_badge')
      .row()
      .text('⬅️ Kembali', 'set:view:main')
      .text('❌ Tutup', 'ui:close');

    return { html, keyboard: kb };
  }

  if (view === 'colors') {
    const html = [
      '🎨 <b>Pilih Warna Aksen Banner</b>',
      '',
      `Warna aktif saat ini: <b>${escapeHtml(settings.accent_color)}</b>`,
      '<i>Pilih warna preset di bawah atau klik Custom HEX untuk warna bebas.</i>',
    ].join('\n');

    const kb = new InlineKeyboard();
    COLOR_PRESETS.forEach((preset, idx) => {
      const active = settings.accent_color.toUpperCase() === preset.hex ? '✓ ' : '';
      kb.text(`${active}${preset.label}`, `set:color:${preset.hex}`);
      if (idx % 2 === 1) kb.row();
    });
    kb.text('✏️ Custom HEX', 'set:input:accent_color')
      .row()
      .text('⬅️ Kembali', 'set:view:defaults')
      .text('❌ Tutup', 'ui:close');

    return { html, keyboard: kb };
  }

  if (view === 'prompts') {
    const diskusiSnippet = settings.caption_prompts.diskusi
      ? truncate(settings.caption_prompts.diskusi, 120)
      : '(default bawaan)';
    const spillSnippet = settings.caption_prompts.diskusi_spill
      ? truncate(settings.caption_prompts.diskusi_spill, 100)
      : '(default bawaan)';
    const ceritaSnippet = settings.caption_prompts.diskusi_cerita
      ? truncate(settings.caption_prompts.diskusi_cerita, 100)
      : '(default bawaan)';
    const html = [
      '🧠 <b>Prompt Copywriting AI</b>',
      '',
      `• <b>santai:</b>\n<i>${escapeHtml(truncate(settings.caption_prompts.santai, 100))}</i>`,
      '',
      `• <b>to_the_point:</b>\n<i>${escapeHtml(truncate(settings.caption_prompts.to_the_point, 100))}</i>`,
      '',
      `• <b>variatif:</b>\n<i>${escapeHtml(truncate(settings.caption_prompts.variatif, 100))}</i>`,
      '',
      `• <b>diskusi (/diskusi):</b>\n<i>${escapeHtml(diskusiSnippet)}</i>`,
      '',
      `• <b>diskusi_spill (/diskusi spill):</b>\n<i>${escapeHtml(spillSnippet)}</i>`,
      '',
      `• <b>diskusi_cerita (/diskusi cerita):</b>\n<i>${escapeHtml(ceritaSnippet)}</i>`,
      '',
      '<i>Klik gaya yang ingin diubah, lalu ketik instruksi barunya langsung di chat.</i>',
    ].join('\n');

    const kb = new InlineKeyboard()
      .text('✏️ Edit Santai', 'set:input:prompt_santai')
      .text('✏️ Edit To-the-point', 'set:input:prompt_to_the_point')
      .row()
      .text('✏️ Edit Variatif', 'set:input:prompt_variatif')
      .text('✏️ Edit Diskusi', 'set:input:prompt_diskusi')
      .row()
      .text('🎯 Edit Spill', 'set:input:prompt_diskusi_spill')
      .text('📖 Edit Cerita Utas', 'set:input:prompt_diskusi_cerita')
      .row()
      .text('⬅️ Kembali', 'set:view:main')
      .text('❌ Tutup', 'ui:close');

    return { html, keyboard: kb };
  }

  if (view === 'replies') {
    const listLines = settings.reply_templates.map(
      (t, i) => `${i + 1}. <code>${escapeHtml(truncate(t, 85))}</code>`,
    );
    const html = [
      `💬 <b>Template Reply Link (${settings.reply_templates.length} variasi)</b>`,
      '',
      ...listLines,
      '',
      '<i>Bot memilih 1 kalimat secara acak saat mode link = reply. Gunakan <code>{link}</code> sebagai posisi URL.</i>',
    ].join('\n');

    const kb = new InlineKeyboard()
      .text('➕ Tambah Reply', 'set:input:add_reply')
      .text('🗑 Hapus Reply', 'set:view:replies_del')
      .row()
      .text('⬅️ Kembali', 'set:view:main')
      .text('❌ Tutup', 'ui:close');

    return { html, keyboard: kb };
  }

  if (view === 'replies_del') {
    const listLines = settings.reply_templates.map(
      (t, i) => `${i + 1}. <code>${escapeHtml(truncate(t, 75))}</code>`,
    );
    const html = [
      '🗑 <b>Hapus Template Reply</b>',
      '',
      ...listLines,
      '',
      '<i>Tap nomor template yang ingin dihapus (minimal tersisa 1 template).</i>',
    ].join('\n');

    const kb = new InlineKeyboard();
    settings.reply_templates.forEach((_, idx) => {
      kb.text(`🗑 #${idx + 1}`, `set:delreply:${idx}`);
      if (idx % 4 === 3) kb.row();
    });
    if (settings.reply_templates.length % 4 !== 0) kb.row();
    kb.text('⬅️ Kembali', 'set:view:replies').text('❌ Tutup', 'ui:close');

    return { html, keyboard: kb };
  }

  // Main overview
  const cmtInterval = settings.comment_check_interval_hours ?? 2;
  const cmtDays = settings.comment_lookback_days ?? 7;
  const cmtSummary = cmtInterval > 0 ? `Tiap ${cmtInterval}j (${cmtDays}h, tenang 23–07)` : 'OFF';
  const viralOn = settings.viral_alert_enabled !== false;
  const viralSummary = viralOn
    ? `ON (≥${settings.viral_views_threshold ?? 100}v / ≥${settings.viral_replies_threshold ?? 5}r)`
    : 'OFF';

  const html = [
    '⚙️ <b>Pengaturan Bot</b>',
    '',
    `⏰ <b>Jadwal:</b> ${escapeHtml(settings.post_times.join(', '))} (<i>${escapeHtml(shortTzLabel(settings.timezone))}</i>, jitter ±${settings.schedule_jitter_minutes}m)`,
    `🌅 <b>Digest / Report:</b> ${escapeHtml(settings.digest_time)} / ${escapeHtml(settings.report_time)}`,
    `💬 <b>Cek Komentar:</b> ${escapeHtml(cmtSummary)} | 🔥 <b>Post Ramai:</b> ${escapeHtml(viralSummary)}`,
    `🎨 <b>Default:</b> Gaya <b>${settings.default_banner_style}</b> (${bannerStyleName(settings.default_banner_style)}) | Link: <b>${linkModeShortLabel(settings.default_link_mode)}</b> | Caption: <b>${settings.default_caption_style}</b> | Tag: <b>${settings.default_use_topic_tag ? 'ON' : 'OFF'}</b> | Mix: <b>${settings.smart_queue_mixing !== false ? 'ON' : 'OFF'}</b> | Auto-Fill: <b>${settings.auto_fill_morning_slots !== false ? 'ON' : 'OFF'}</b>`,
    `🎯 <b>Banner:</b> Warna <code>${escapeHtml(settings.accent_color)}</code> | Non-diskon: <b>${escapeHtml(settings.no_discount_badge)}</b>`,
    '',
    'Pilih kategori pengaturan di bawah:',
  ].join('\n');

  const kb = new InlineKeyboard()
    .text('⏰ Jadwal & Timezone', 'set:view:schedule')
    .text('🎨 Default & Banner', 'set:view:defaults')
    .row()
    .text('🧠 Prompt AI', 'set:view:prompts')
    .text(`💬 Reply (${settings.reply_templates.length})`, 'set:view:replies')
    .row()
    .text('❌ Tutup', 'ui:close');

  return { html, keyboard: kb };
}

export function getSettingInputPrompt(field: SettingInputField): {
  promptHtml: string;
  returnView: SettingsView;
} {
  switch (field) {
    case 'post_times':
      return {
        promptHtml:
          '✏️ <b>Ubah Jam Post Harian</b>\nKetik daftar jam (format <code>HH:MM</code>, pisahkan koma).\nContoh: <code>08:00, 12:00, 19:30</code>',
        returnView: 'schedule',
      };
    case 'digest_time':
      return {
        promptHtml:
          '✏️ <b>Ubah Jam Digest Pagi</b>\nKetik jam dalam format <code>HH:MM</code>.\nContoh: <code>07:30</code>',
        returnView: 'schedule',
      };
    case 'report_time':
      return {
        promptHtml:
          '✏️ <b>Ubah Jam Report Harian</b>\nKetik jam dalam format <code>HH:MM</code>.\nContoh: <code>21:00</code>',
        returnView: 'schedule',
      };
    case 'timezone':
      return {
        promptHtml:
          '🌐 <b>Ubah Timezone Custom</b>\nKetik nama IANA timezone.\nContoh: <code>Asia/Jakarta</code>, <code>Asia/Singapore</code>, <code>Asia/Tokyo</code>',
        returnView: 'schedule',
      };
    case 'jitter':
      return {
        promptHtml:
          '🎲 <b>Ubah Random Jitter (Menit)</b>\nKetik angka bulat antara <code>0</code> sampai <code>60</code>.\nContoh: <code>10</code>',
        returnView: 'schedule',
      };
    case 'comment_days':
      return {
        promptHtml:
          '💬 <b>Ubah Rentang Hari Scan Komentar</b>\nKetik angka bulat antara <code>1</code> sampai <code>30</code> hari terakhir (default <code>7</code>).\nContoh: <code>7</code> atau <code>14</code>',
        returnView: 'schedule',
      };
    case 'viral_thresholds':
      return {
        promptHtml:
          '🔥 <b>Ubah Ambang Notif Post Ramai</b>\nKetik 2 angka dipisah koma: <code>views, replies</code>.\nNotif muncul jika post menembus salah satu angka ini dalam 72 jam.\nContoh: <code>100, 5</code> atau <code>250, 10</code>',
        returnView: 'schedule',
      };
    case 'accent_color':
      return {
        promptHtml:
          '🎨 <b>Ubah Warna Aksen Custom</b>\nKetik kode warna HEX 6 digit.\nContoh: <code>#EE4D2D</code>',
        returnView: 'colors',
      };
    case 'no_discount_badge':
      return {
        promptHtml:
          '🏷️ <b>Ubah Label Non-Diskon</b>\nKetik teks singkat (maks 24 karakter) untuk produk tanpa diskon.\nContoh: <code>WORTH IT</code> atau <code>BEST PICK</code>',
        returnView: 'defaults',
      };
    case 'prompt_santai':
      return {
        promptHtml:
          '🧠 <b>Edit Prompt AI — Gaya Santai</b>\nKetik instruksi copywriting baru untuk gaya <b>santai</b>:',
        returnView: 'prompts',
      };
    case 'prompt_to_the_point':
      return {
        promptHtml:
          '🧠 <b>Edit Prompt AI — Gaya To-the-point</b>\nKetik instruksi copywriting baru untuk gaya <b>to_the_point</b>:',
        returnView: 'prompts',
      };
    case 'prompt_variatif':
      return {
        promptHtml:
          '🧠 <b>Edit Prompt AI — Gaya Variatif</b>\nKetik instruksi copywriting baru untuk gaya <b>variatif</b>:',
        returnView: 'prompts',
      };
    case 'prompt_diskusi':
      return {
        promptHtml:
          '🧠 <b>Edit Prompt AI — Post /diskusi</b>\nKetik instruksi baru untuk generator post obrolan/pertanyaan organik (<code>/diskusi</code>):',
        returnView: 'prompts',
      };
    case 'prompt_diskusi_spill':
      return {
        promptHtml:
          '🎯 <b>Edit Prompt AI — Post /diskusi spill</b>\nKetik instruksi baru untuk generator post pancingan minta rekomendasi / spill produk (<code>/diskusi spill</code>):',
        returnView: 'prompts',
      };
    case 'prompt_diskusi_cerita':
      return {
        promptHtml:
          '📖 <b>Edit Prompt AI — Utas /diskusi cerita</b>\nKetik instruksi baru untuk generator cerita bersambung 4 bagian (<code>/diskusi cerita</code>):',
        returnView: 'prompts',
      };
    case 'add_reply':
      return {
        promptHtml:
          '➕ <b>Tambah Template Reply Baru</b>\nKetik kalimat reply baru. Sertakan <code>{link}</code> sebagai posisi link Shopee.\nContoh: <code>Cek produknya langsung di sini ya 👉 {link}</code>',
        returnView: 'replies',
      };
  }
}

export function buildCancelInputKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text('❌ Batal', 'input:cancel');
}
