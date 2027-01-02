import { getSupabase } from './supabase.js';
import type { BotSettings } from '../types/index.js';

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function isValidTimeHHMM(value: string): boolean {
  return TIME_RE.test(value.trim());
}

export function isValidHexColor(value: string): boolean {
  return HEX_COLOR_RE.test(value.trim());
}

export async function getSettings(): Promise<BotSettings> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('bot_settings')
    .select('*')
    .eq('id', 1)
    .single();

  if (error || !data) {
    throw new Error(`Gagal memuat bot_settings dari Supabase: ${error?.message ?? 'row tidak ditemukan'}`);
  }
  return data as BotSettings;
}

export type BotSettingsPatch = Partial<Omit<BotSettings, 'id' | 'updated_at'>>;

export async function updateSettings(patch: BotSettingsPatch): Promise<BotSettings> {
  if (patch.timezone !== undefined && !isValidTimezone(patch.timezone)) {
    throw new Error(`Timezone tidak valid: "${patch.timezone}". Contoh valid: Asia/Jakarta, Asia/Makassar, Asia/Jayapura`);
  }
  if (patch.digest_time !== undefined && !isValidTimeHHMM(patch.digest_time)) {
    throw new Error(`Format digest_time harus HH:MM (contoh 07:30)`);
  }
  if (patch.report_time !== undefined && !isValidTimeHHMM(patch.report_time)) {
    throw new Error(`Format report_time harus HH:MM (contoh 21:00)`);
  }
  if (patch.post_times !== undefined) {
    if (patch.post_times.length === 0) {
      throw new Error('post_times minimal harus berisi 1 jam tayang');
    }
    for (const t of patch.post_times) {
      if (!isValidTimeHHMM(t)) {
        throw new Error(`Format jam post tidak valid: "${t}". Gunakan HH:MM (contoh 08:00)`);
      }
    }
  }
  if (
    patch.schedule_jitter_minutes !== undefined &&
    (!Number.isInteger(patch.schedule_jitter_minutes) ||
      patch.schedule_jitter_minutes < 0 ||
      patch.schedule_jitter_minutes > 60)
  ) {
    throw new Error('schedule_jitter_minutes harus angka bulat antara 0 sampai 60');
  }
  if (patch.accent_color !== undefined && !isValidHexColor(patch.accent_color)) {
    throw new Error(`accent_color harus format HEX 6 digit, contoh #EE4D2D`);
  }
  if (
    patch.comment_check_interval_hours !== undefined &&
    ![0, 2, 3, 6].includes(patch.comment_check_interval_hours)
  ) {
    throw new Error('comment_check_interval_hours harus salah satu dari: 0 (OFF), 2, 3, atau 6 jam');
  }
  if (
    patch.comment_lookback_days !== undefined &&
    (!Number.isInteger(patch.comment_lookback_days) ||
      patch.comment_lookback_days < 1 ||
      patch.comment_lookback_days > 30)
  ) {
    throw new Error('comment_lookback_days harus angka bulat antara 1 sampai 30 hari');
  }
  if (
    patch.viral_views_threshold !== undefined &&
    (!Number.isInteger(patch.viral_views_threshold) ||
      patch.viral_views_threshold < 10 ||
      patch.viral_views_threshold > 1_000_000)
  ) {
    throw new Error('viral_views_threshold harus angka bulat antara 10 sampai 1000000');
  }
  if (
    patch.viral_replies_threshold !== undefined &&
    (!Number.isInteger(patch.viral_replies_threshold) ||
      patch.viral_replies_threshold < 1 ||
      patch.viral_replies_threshold > 10_000)
  ) {
    throw new Error('viral_replies_threshold harus angka bulat antara 1 sampai 10000');
  }

  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('bot_settings')
    .update(patch)
    .eq('id', 1)
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(`Gagal update bot_settings: ${error?.message ?? 'unknown error'}`);
  }
  return data as BotSettings;
}

export function pickRandomReplyText(settings: BotSettings, shopeeUrl: string): string {
  const templates = settings.reply_templates?.length
    ? settings.reply_templates
    : ['Cek detail & harganya di sini ya 👉 {link}'];
  const chosen = templates[Math.floor(Math.random() * templates.length)];
  return chosen.includes('{link}') ? chosen.replaceAll('{link}', shopeeUrl) : `${chosen}\n${shopeeUrl}`;
}
