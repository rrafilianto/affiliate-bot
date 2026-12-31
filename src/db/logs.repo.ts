import { getSupabase } from './supabase.js';
import type {
  BannerStyle,
  CaptionStyle,
  LinkMode,
  PlatformName,
  PostLog,
  PostMetrics,
  PostType,
} from '../types/index.js';

export interface CreatePostLogInput {
  queue_item_id: number;
  platform: PlatformName;
  post_type?: PostType;
  status: 'success' | 'failed';
  post_id?: string | null;
  reply_id?: string | null;
  post_url?: string | null;
  banner_style: BannerStyle;
  link_mode: LinkMode;
  caption_style: CaptionStyle;
  use_topic_tag: boolean;
  error_message?: string | null;
}

export async function insertPostLog(input: CreatePostLogInput): Promise<PostLog> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('post_logs')
    .insert({
      ...input,
      post_type: input.post_type ?? 'product',
      post_id: input.post_id ?? null,
      reply_id: input.reply_id ?? null,
      post_url: input.post_url ?? null,
      error_message: input.error_message ?? null,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(`Gagal menyimpan post_log: ${error?.message ?? 'unknown error'}`);
  }
  return data as PostLog;
}

export async function getRecentThreadsLogs(days = 7): Promise<PostLog[]> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('post_logs')
    .select('*')
    .eq('platform', 'threads')
    .eq('status', 'success')
    .not('post_id', 'is', null)
    .gte('posted_at', since)
    .order('posted_at', { ascending: false });

  if (error) {
    throw new Error(`Gagal membaca post_logs Threads: ${error.message}`);
  }
  return (data ?? []) as PostLog[];
}

export async function updateLogMetrics(logId: number, metrics: PostMetrics): Promise<void> {
  const supabase = getSupabase();
  const { error } = await supabase
    .from('post_logs')
    .update({
      metrics,
      metrics_updated_at: new Date().toISOString(),
    })
    .eq('id', logId);

  if (error) {
    throw new Error(`Gagal update metrics untuk post_log #${logId}: ${error.message}`);
  }
}

export async function getAllLogsSince(days = 7): Promise<PostLog[]> {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('post_logs')
    .select('*, queue_items(product_name, banner_public_url)')
    .gte('posted_at', since)
    .order('posted_at', { ascending: false });

  if (error) {
    throw new Error(`Gagal membaca post_logs report: ${error.message}`);
  }
  return (data ?? []) as PostLog[];
}
