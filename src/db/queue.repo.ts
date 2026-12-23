import { getSupabase } from './supabase.js';
import type { QueueItem, QueueStatus } from '../types/index.js';

export type CreateQueueDraftInput = Omit<
  QueueItem,
  'id' | 'status' | 'priority' | 'queued_at' | 'posted_at' | 'last_error' | 'created_at' | 'updated_at'
>;

export async function createQueueDraft(input: CreateQueueDraftInput): Promise<QueueItem> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .insert({
      ...input,
      status: 'draft' satisfies QueueStatus,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(`Gagal membuat draft antrean: ${error?.message ?? 'unknown error'}`);
  }
  return data as QueueItem;
}

export async function getQueueItemById(id: number): Promise<QueueItem | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .select('*')
    .eq('id', id)
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal mengambil queue_item #${id}: ${error.message}`);
  }
  return (data as QueueItem) ?? null;
}

export async function updateQueueItem(
  id: number,
  patch: Partial<Omit<QueueItem, 'id' | 'created_at' | 'updated_at'>>,
): Promise<QueueItem> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .update(patch)
    .eq('id', id)
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(`Gagal update queue_item #${id}: ${error?.message ?? 'unknown error'}`);
  }
  return data as QueueItem;
}

export async function enqueueDraft(id: number): Promise<QueueItem | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .update({
      status: 'queued' satisfies QueueStatus,
      queued_at: new Date().toISOString(),
      last_error: null,
    })
    .eq('id', id)
    .eq('status', 'draft')
    .select('*')
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal memasukkan draft #${id} ke antrean: ${error.message}`);
  }
  return (data as QueueItem) ?? null;
}

/**
 * Recovers any items left stuck in 'posting' status if the process crashed mid-publish.
 */
export async function resetStalePostingItems(staleMinutes = 5): Promise<number> {
  const cutoff = new Date(Date.now() - staleMinutes * 60 * 1000).toISOString();
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .update({
      status: 'failed' satisfies QueueStatus,
      last_error: 'Proses posting terhenti karena server restart. Gunakan tombol Retry atau /antrean.',
    })
    .eq('status', 'posting')
    .lt('updated_at', cutoff)
    .select('id');

  if (error) {
    console.warn('[queue.repo] Gagal reset stale posting items:', error.message);
    return 0;
  }
  return data?.length ?? 0;
}

export async function listQueuedItems(limit = 20): Promise<QueueItem[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .select('*')
    .eq('status', 'queued')
    .order('priority', { ascending: false })
    .order('queued_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`Gagal membaca antrean: ${error.message}`);
  }
  return (data ?? []) as QueueItem[];
}

export async function countQueuedItems(): Promise<number> {
  const supabase = getSupabase();
  const { count, error } = await supabase
    .from('queue_items')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'queued');

  if (error) {
    throw new Error(`Gagal menghitung antrean: ${error.message}`);
  }
  return count ?? 0;
}

export async function findDuplicateShopeeUrl(shopeeUrl: string): Promise<QueueItem | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .select('*')
    .eq('shopee_url', shopeeUrl)
    .in('status', ['queued', 'posting', 'posted'])
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    return null;
  }
  return (data as QueueItem) ?? null;
}

/**
 * Atomically claims the next queued item by transitioning status queued -> posting.
 */
export async function claimNextQueuedItem(): Promise<QueueItem | null> {
  const supabase = getSupabase();
  const items = await listQueuedItems(1);
  if (items.length === 0) return null;

  const target = items[0];
  const { data, error } = await supabase
    .from('queue_items')
    .update({ status: 'posting' satisfies QueueStatus, last_error: null })
    .eq('id', target.id)
    .eq('status', 'queued')
    .select('*')
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal claim antrean #${target.id}: ${error.message}`);
  }
  return (data as QueueItem) ?? null;
}

export async function claimQueueItemById(id: number): Promise<QueueItem | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .update({ status: 'posting' satisfies QueueStatus, last_error: null })
    .eq('id', id)
    .in('status', ['queued', 'failed'])
    .select('*')
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal claim antrean #${id}: ${error.message}`);
  }
  return (data as QueueItem) ?? null;
}

export async function deleteQueueItem(id: number): Promise<QueueItem | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .delete()
    .eq('id', id)
    .select('*')
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal menghapus item #${id}: ${error.message}`);
  }
  return (data as QueueItem) ?? null;
}

export async function findStaleDrafts(olderThanHours = 24): Promise<QueueItem[]> {
  const cutoff = new Date(Date.now() - olderThanHours * 60 * 60 * 1000).toISOString();
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .select('*')
    .eq('status', 'draft')
    .lt('updated_at', cutoff)
    .order('id', { ascending: true })
    .limit(200);

  if (error) {
    throw new Error(`Gagal mencari draft menggantung: ${error.message}`);
  }
  return (data ?? []) as QueueItem[];
}

export async function deleteQueueItemsByIds(ids: number[]): Promise<number> {
  if (ids.length === 0) return 0;
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .delete()
    .in('id', ids)
    .eq('status', 'draft')
    .select('id');

  if (error) {
    throw new Error(`Gagal menghapus draft lama: ${error.message}`);
  }
  return data?.length ?? 0;
}

export async function findCleanableCompletedItems(olderThanDays = 14): Promise<QueueItem[]> {
  const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000).toISOString();
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .select('*')
    .in('status', ['posted', 'cancelled'])
    .lt('updated_at', cutoff)
    .or('source_image_path.neq.,banner_image_path.neq.')
    .order('id', { ascending: true })
    .limit(200);

  if (error) {
    throw new Error(`Gagal mencari file Storage post lama: ${error.message}`);
  }
  return (data ?? []) as QueueItem[];
}

export async function clearStoragePathsOnQueueItems(ids: number[]): Promise<number> {
  if (ids.length === 0) return 0;
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .update({
      source_image_path: '',
      banner_image_path: '',
      extra_image_paths: [],
    })
    .in('id', ids)
    .in('status', ['posted', 'cancelled'])
    .select('id');

  if (error) {
    throw new Error(`Gagal mengosongkan path Storage item lama: ${error.message}`);
  }
  return data?.length ?? 0;
}
