import {
  clearStoragePathsOnQueueItems,
  deleteQueueItemsByIds,
  findCleanableCompletedItems,
  findStaleDrafts,
} from '../db/queue.repo.js';
import { deleteStorageFiles } from '../db/storage.repo.js';
import { escapeHtml } from '../telegram/formatters.js';

export interface CleanupOptions {
  draftMaxAgeHours?: number;
  postedStorageMaxAgeDays?: number;
}

export interface CleanupResult {
  draftMaxAgeHours: number;
  postedStorageMaxAgeDays: number;
  deletedDrafts: number;
  cleanedCompletedItems: number;
  deletedStorageFiles: number;
  errors: string[];
}

export interface CleanupDeps {
  findStaleDrafts: typeof findStaleDrafts;
  deleteQueueItemsByIds: typeof deleteQueueItemsByIds;
  findCleanableCompletedItems: typeof findCleanableCompletedItems;
  clearStoragePathsOnQueueItems: typeof clearStoragePathsOnQueueItems;
  deleteStorageFiles: typeof deleteStorageFiles;
}

const defaultDeps: CleanupDeps = {
  findStaleDrafts,
  deleteQueueItemsByIds,
  findCleanableCompletedItems,
  clearStoragePathsOnQueueItems,
  deleteStorageFiles,
};

/**
 * Cleans up:
 * 1. Abandoned drafts older than `draftMaxAgeHours` (deletes DB row + Storage PNGs)
 * 2. Old posted/cancelled items older than `postedStorageMaxAgeDays` (deletes Storage PNGs ONLY;
 *    keeps DB rows & post_logs intact so A/B analytics remain accurate).
 * Never touches 'queued', 'posting', or 'failed' items.
 */
export async function runAutoCleanup(
  options?: CleanupOptions,
  deps: CleanupDeps = defaultDeps,
): Promise<CleanupResult> {
  const draftMaxAgeHours = options?.draftMaxAgeHours ?? 24;
  const postedStorageMaxAgeDays = options?.postedStorageMaxAgeDays ?? 14;

  const errors: string[] = [];
  let deletedDrafts = 0;
  let cleanedCompletedItems = 0;
  let deletedStorageFiles = 0;

  // 1. Stale hanging drafts (> 24h)
  try {
    const staleDrafts = await deps.findStaleDrafts(draftMaxAgeHours);
    if (staleDrafts.length > 0) {
      const draftPaths = staleDrafts.flatMap((d) => [
        d.source_image_path,
        d.banner_image_path,
        ...(d.extra_image_paths ?? []),
      ]);
      const storageRes = await deps.deleteStorageFiles(draftPaths);
      deletedStorageFiles += storageRes.deletedCount;
      errors.push(...storageRes.errors);

      // Only delete draft rows if storage cleanup succeeded (or they had no files)
      if (storageRes.errors.length === 0) {
        deletedDrafts = await deps.deleteQueueItemsByIds(staleDrafts.map((d) => d.id));
      }
    }
  } catch (err) {
    errors.push(`Draft cleanup: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 2. Old posted/cancelled Storage files (> 14 days), preserving DB history & post_logs
  try {
    const oldCompleted = await deps.findCleanableCompletedItems(postedStorageMaxAgeDays);
    if (oldCompleted.length > 0) {
      const completedPaths = oldCompleted.flatMap((item) => [
        item.source_image_path,
        item.banner_image_path,
        ...(item.extra_image_paths ?? []),
      ]);
      const storageRes = await deps.deleteStorageFiles(completedPaths);
      deletedStorageFiles += storageRes.deletedCount;
      errors.push(...storageRes.errors);

      if (storageRes.errors.length === 0) {
        cleanedCompletedItems = await deps.clearStoragePathsOnQueueItems(
          oldCompleted.map((item) => item.id),
        );
      }
    }
  } catch (err) {
    errors.push(`Storage cleanup: ${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    draftMaxAgeHours,
    postedStorageMaxAgeDays,
    deletedDrafts,
    cleanedCompletedItems,
    deletedStorageFiles,
    errors,
  };
}

export function formatCleanupSummaryHtml(result: CleanupResult, triggerLabel: string): string {
  const lines = [
    `🧹 <b>Cleanup Storage & Draft (${escapeHtml(triggerLabel)})</b>`,
    `• Draft menggantung (&gt;${result.draftMaxAgeHours} jam) dihapus: <b>${result.deletedDrafts}</b>`,
    `• Post lama (&gt;${result.postedStorageMaxAgeDays} hari) dibersihkan gambarnya: <b>${result.cleanedCompletedItems}</b>`,
    `• Total file dihapus di Supabase Storage: <b>${result.deletedStorageFiles}</b>`,
  ];

  if (result.deletedDrafts === 0 && result.cleanedCompletedItems === 0 && result.errors.length === 0) {
    lines.push('', '✨ <i>Sudah bersih, tidak ada draft lama atau file berlebih.</i>');
  }

  if (result.errors.length > 0) {
    lines.push('', '<b>⚠️ Catatan Error:</b>');
    for (const err of result.errors.slice(0, 5)) {
      lines.push(`• <code>${escapeHtml(err.slice(0, 160))}</code>`);
    }
  }

  return lines.join('\n');
}
