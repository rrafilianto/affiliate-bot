import { getSupabase } from './supabase.js';
import type { PostType, QueueItem, QueueStatus } from '../types/index.js';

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
  const existing = await getQueueItemById(id);
  if (!existing || existing.status !== 'draft') {
    return null;
  }

  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .update({
      status: 'queued' satisfies QueueStatus,
      // Preserve original queued_at when re-enqueuing an item reopened from /antrean
      queued_at: existing.queued_at ?? new Date().toISOString(),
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
 * Pulls a queued or failed item back to 'draft' status so the user can safely edit it
 * without the scheduler posting it mid-edit. Preserves priority & queued_at so re-enqueuing
 * restores its original queue position.
 */
export async function reopenQueueItemAsDraft(id: number): Promise<QueueItem | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .update({
      status: 'draft' satisfies QueueStatus,
    })
    .eq('id', id)
    .in('status', ['queued', 'failed'])
    .select('*')
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal membuka ulang item #${id} ke mode draft: ${error.message}`);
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

export async function listFailedItems(limit = 10): Promise<QueueItem[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .select('*')
    .eq('status', 'failed')
    .order('updated_at', { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(`Gagal membaca item gagal: ${error.message}`);
  }
  return (data ?? []) as QueueItem[];
}

export async function getLastPostedType(): Promise<PostType | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('queue_items')
    .select('post_type')
    .eq('status', 'posted')
    .order('posted_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();

  if (error || !data) return null;
  return ((data as { post_type?: PostType }).post_type ?? 'product') as PostType;
}

/**
 * Selects the next queued item, alternating product vs discussion posts within the same priority tier
 * when smartMix is enabled, while strictly respecting manually prioritized items (higher priority).
 */
export function selectNextQueueItem(
  items: QueueItem[],
  lastPostedType: PostType | null,
  smartMix: boolean,
): QueueItem | null {
  if (items.length === 0) return null;
  if (!smartMix || !lastPostedType) return items[0];

  const topPriority = items[0].priority;
  const sameTier = items.filter((i) => i.priority === topPriority);
  const alternate = sameTier.find((i) => (i.post_type ?? 'product') !== lastPostedType);
  return alternate ?? items[0];
}

/**
 * Simulates the upcoming smart-mixed publish order for display in Morning Digest / Queue preview.
 */
export function orderQueueWithSmartMix(
  items: QueueItem[],
  lastPostedType: PostType | null,
  smartMix: boolean,
): QueueItem[] {
  if (!smartMix || items.length <= 1) return [...items];
  const remaining = [...items];
  const ordered: QueueItem[] = [];
  let prevType = lastPostedType;

  while (remaining.length > 0) {
    const chosen = selectNextQueueItem(remaining, prevType, true);
    if (!chosen) break;
    ordered.push(chosen);
    prevType = chosen.post_type ?? 'product';
    const idx = remaining.findIndex((r) => r.id === chosen.id);
    if (idx >= 0) remaining.splice(idx, 1);
  }
  return ordered;
}

/**
 * Moves a queued item to the very top of the queue by setting priority = maxQueuedPriority + 1.
 */
export async function bumpQueueItemPriority(id: number): Promise<QueueItem | null> {
  const supabase = getSupabase();
  const { data: topRows, error: topErr } = await supabase
    .from('queue_items')
    .select('priority')
    .eq('status', 'queued')
    .order('priority', { ascending: false })
    .limit(1);

  if (topErr) {
    throw new Error(`Gagal membaca prioritas tertinggi: ${topErr.message}`);
  }

  const maxPriority = (topRows?.[0] as { priority?: number } | undefined)?.priority ?? 0;
  const nextPriority = Math.max(1, maxPriority + 1);

  const { data, error } = await supabase
    .from('queue_items')
    .update({ priority: nextPriority })
    .eq('id', id)
    .eq('status', 'queued')
    .select('*')
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal menaikkan prioritas #${id}: ${error.message}`);
  }
  return (data as QueueItem) ?? null;
}

/**
 * Atomically claims the next queued item by transitioning status queued -> posting.
 */
export async function claimNextQueuedItem(options?: { smartMix?: boolean }): Promise<QueueItem | null> {
  const supabase = getSupabase();
  const smartMix = options?.smartMix ?? true;
  const [items, lastPostedType] = await Promise.all([
    listQueuedItems(20),
    smartMix ? getLastPostedType() : Promise.resolve(null),
  ]);

  const target = selectNextQueueItem(items, lastPostedType, smartMix);
  if (!target) return null;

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
