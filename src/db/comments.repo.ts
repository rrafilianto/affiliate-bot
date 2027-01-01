import { getSupabase } from './supabase.js';
import type { CommentStatus, IncomingComment } from '../types/index.js';

export interface UpsertIncomingCommentInput {
  comment_id: string;
  root_post_id: string;
  queue_item_id: number | null;
  parent_comment_id: string | null;
  author_username: string;
  comment_text: string;
  comment_permalink: string | null;
  comment_timestamp: string | null;
}

const SELECT_WITH_ITEM =
  '*, queue_items(product_name, post_type, caption_style, shopee_url, original_price, promo_price, discount_percent, caption_threads, thread_replies)';

/**
 * Inserts newly discovered Threads comments while ignoring any comment_id already recorded
 * (never overwrites existing pending/replied/ignored rows).
 */
export async function insertNewIncomingComments(
  rows: UpsertIncomingCommentInput[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('incoming_comments')
    .upsert(rows, { onConflict: 'comment_id', ignoreDuplicates: true })
    .select('id');

  if (error) {
    throw new Error(`Gagal menyimpan komentar baru: ${error.message}`);
  }
  return data?.length ?? 0;
}

/**
 * Marks pending comments as 'replied' when we detect the owner already replied manually
 * directly inside the Threads mobile app.
 */
export async function markCommentsRepliedExternally(commentIds: string[]): Promise<number> {
  if (commentIds.length === 0) return 0;
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('incoming_comments')
    .update({
      status: 'replied' satisfies CommentStatus,
      replied_at: new Date().toISOString(),
    })
    .in('comment_id', commentIds)
    .eq('status', 'pending')
    .select('id');

  if (error) {
    console.warn('[comments.repo] Gagal menandai komentar sudah dibalas manual:', error.message);
    return 0;
  }
  return data?.length ?? 0;
}

export async function listPendingUnnotifiedComments(limit = 10): Promise<IncomingComment[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('incoming_comments')
    .select(SELECT_WITH_ITEM)
    .eq('status', 'pending')
    .is('notified_at', null)
    .order('comment_timestamp', { ascending: true, nullsFirst: false })
    .order('id', { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`Gagal mengambil komentar pending baru: ${error.message}`);
  }
  return (data ?? []) as IncomingComment[];
}

export async function countPendingUnnotifiedComments(): Promise<number> {
  const supabase = getSupabase();
  const { count, error } = await supabase
    .from('incoming_comments')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending')
    .is('notified_at', null);

  if (error) {
    throw new Error(`Gagal menghitung sisa komentar baru: ${error.message}`);
  }
  return count ?? 0;
}

export async function listPendingComments(limit = 10): Promise<IncomingComment[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('incoming_comments')
    .select(SELECT_WITH_ITEM)
    .eq('status', 'pending')
    .order('notified_at', { ascending: true, nullsFirst: true })
    .order('comment_timestamp', { ascending: true, nullsFirst: false })
    .order('id', { ascending: true })
    .limit(limit);

  if (error) {
    throw new Error(`Gagal mengambil daftar komentar pending: ${error.message}`);
  }
  return (data ?? []) as IncomingComment[];
}

export async function countPendingComments(): Promise<number> {
  const supabase = getSupabase();
  const { count, error } = await supabase
    .from('incoming_comments')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending');

  if (error) {
    throw new Error(`Gagal menghitung komentar pending: ${error.message}`);
  }
  return count ?? 0;
}

export async function getIncomingCommentById(id: number): Promise<IncomingComment | null> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('incoming_comments')
    .select(SELECT_WITH_ITEM)
    .eq('id', id)
    .maybeSingle();

  if (error) {
    throw new Error(`Gagal mengambil incoming_comment #${id}: ${error.message}`);
  }
  return (data as IncomingComment) ?? null;
}

export async function listCommentsByRootPostId(rootPostId: string): Promise<IncomingComment[]> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('incoming_comments')
    .select('*')
    .eq('root_post_id', rootPostId)
    .order('id', { ascending: true })
    .limit(200);

  if (error) {
    throw new Error(`Gagal mengambil riwayat komentar post ${rootPostId}: ${error.message}`);
  }
  return (data ?? []) as IncomingComment[];
}

export async function updateIncomingComment(
  id: number,
  patch: Partial<
    Pick<
      IncomingComment,
      'ai_draft_reply' | 'status' | 'notified_at' | 'replied_at' | 'reply_post_id' | 'last_error'
    >
  >,
): Promise<IncomingComment> {
  const supabase = getSupabase();
  const { data, error } = await supabase
    .from('incoming_comments')
    .update(patch)
    .eq('id', id)
    .select(SELECT_WITH_ITEM)
    .single();

  if (error || !data) {
    throw new Error(`Gagal update incoming_comment #${id}: ${error?.message ?? 'unknown error'}`);
  }
  return data as IncomingComment;
}
