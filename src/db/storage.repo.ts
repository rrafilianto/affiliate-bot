import { getEnv } from '../config/env.js';
import { getSupabase } from './supabase.js';

export async function uploadImageToStorage(
  storagePath: string,
  buffer: Buffer,
  contentType: 'image/png' | 'image/jpeg' | 'image/webp' = 'image/png',
): Promise<{ path: string; publicUrl: string }> {
  const env = getEnv();
  const supabase = getSupabase();

  const { error } = await supabase.storage
    .from(env.SUPABASE_STORAGE_BUCKET)
    .upload(storagePath, buffer, {
      contentType,
      upsert: true,
      cacheControl: '3600',
    });

  if (error) {
    throw new Error(`Gagal upload gambar ke Supabase Storage (${storagePath}): ${error.message}`);
  }

  const { data } = supabase.storage
    .from(env.SUPABASE_STORAGE_BUCKET)
    .getPublicUrl(storagePath);

  return {
    path: storagePath,
    publicUrl: data.publicUrl,
  };
}

export async function downloadImageFromStorage(storagePath: string): Promise<Buffer> {
  const env = getEnv();
  const supabase = getSupabase();

  const { data, error } = await supabase.storage
    .from(env.SUPABASE_STORAGE_BUCKET)
    .download(storagePath);

  if (error || !data) {
    throw new Error(`Gagal mengunduh gambar dari Supabase Storage (${storagePath}): ${error?.message ?? 'empty'}`);
  }

  const arrayBuffer = await data.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

export interface DeleteStorageResult {
  deletedCount: number;
  errors: string[];
}

export async function deleteStorageFiles(paths: string[]): Promise<DeleteStorageResult> {
  const uniquePaths = [...new Set(paths.map((p) => p.trim()).filter((p) => p.length > 0))];
  if (uniquePaths.length === 0) {
    return { deletedCount: 0, errors: [] };
  }

  const env = getEnv();
  const supabase = getSupabase();
  let deletedCount = 0;
  const errors: string[] = [];

  // Delete in safe batches of 100 paths per request
  for (let i = 0; i < uniquePaths.length; i += 100) {
    const chunk = uniquePaths.slice(i, i + 100);
    const { data, error } = await supabase.storage
      .from(env.SUPABASE_STORAGE_BUCKET)
      .remove(chunk);

    if (error) {
      const msg = `Gagal hapus batch Storage (${chunk.length} file): ${error.message}`;
      console.warn(`[storage] ${msg}`);
      errors.push(msg);
    } else {
      deletedCount += data?.length ?? chunk.length;
    }
  }

  return { deletedCount, errors };
}
