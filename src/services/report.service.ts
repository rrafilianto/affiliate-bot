import { getEnv } from '../config/env.js';
import { getSettings } from '../db/settings.repo.js';
import { countQueuedItems, listQueuedItems } from '../db/queue.repo.js';
import { getAllLogsSince, getRecentThreadsLogs, updateLogMetrics } from '../db/logs.repo.js';
import { fetchThreadsPostInsights } from '../publishers/threads.publisher.js';
import type { PostLog } from '../types/index.js';
import { escapeHtml, formatDigestMessage, formatPerformanceReport } from '../telegram/formatters.js';

export interface GroupStats {
  label: string;
  posts: number;
  avgViews: number;
  avgLikes: number;
  avgReplies: number;
}

export interface PerformanceReportData {
  days: number;
  totalSuccess: number;
  totalFailed: number;
  syncedCount: number;
  syncErrors: string[];
  byPostType: GroupStats[];
  byBannerStyle: GroupStats[];
  byLinkMode: GroupStats[];
  byCaptionStyle: GroupStats[];
  byTopicTag: GroupStats[];
  recentErrors: Array<{ queueItemId: number; platform: string; error: string }>;
}

function aggregateBy<K extends string>(
  logs: PostLog[],
  keyFn: (log: PostLog) => K,
  labelFn: (key: K) => string,
): GroupStats[] {
  const map = new Map<K, { count: number; views: number; likes: number; replies: number }>();

  for (const log of logs) {
    if (log.status !== 'success') continue;
    const key = keyFn(log);
    const cur = map.get(key) ?? { count: 0, views: 0, likes: 0, replies: 0 };
    cur.count += 1;
    cur.views += log.metrics?.views ?? 0;
    cur.likes += log.metrics?.likes ?? 0;
    cur.replies += log.metrics?.replies ?? 0;
    map.set(key, cur);
  }

  return [...map.entries()]
    .map(([key, stat]) => ({
      label: labelFn(key),
      posts: stat.count,
      avgViews: Math.round(stat.views / stat.count),
      avgLikes: Math.round((stat.likes / stat.count) * 10) / 10,
      avgReplies: Math.round((stat.replies / stat.count) * 10) / 10,
    }))
    .sort((a, b) => b.avgViews - a.avgViews);
}

export async function buildMorningDigestHtml(): Promise<string> {
  const settings = await getSettings();
  const slotsNeeded = settings.post_times.length;
  const [queued, totalQueued] = await Promise.all([
    listQueuedItems(Math.max(slotsNeeded, 10)),
    countQueuedItems(),
  ]);
  return formatDigestMessage(queued, settings, totalQueued);
}

export async function syncInsightsAndBuildReportHtml(days = 7): Promise<string> {
  const env = getEnv();
  const syncErrors: string[] = [];
  let syncedCount = 0;

  if (env.ENABLE_THREADS) {
    try {
      const threadsLogs = await getRecentThreadsLogs(days);
      for (const log of threadsLogs) {
        if (!log.post_id) continue;
        try {
          const metrics = await fetchThreadsPostInsights(log.post_id);
          await updateLogMetrics(log.id, metrics);
          syncedCount += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          syncErrors.push(`Post #${log.queue_item_id}: ${msg}`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      syncErrors.push(`Sync Threads Insights: ${msg}`);
    }
  }

  const allLogs = await getAllLogsSince(days);
  const successLogs = allLogs.filter((l) => l.status === 'success');
  const failedLogs = allLogs.filter((l) => l.status === 'failed');
  // Use Threads logs (or logs that have insights metrics) for A/B averages so X logs without views don't skew averages
  const insightsLogs = successLogs.filter((l) => l.platform === 'threads');
  const abSourceLogs = insightsLogs.length > 0 ? insightsLogs : successLogs;
  const productAbLogs = abSourceLogs.filter((l) => (l.post_type ?? 'product') === 'product');

  const report: PerformanceReportData = {
    days,
    totalSuccess: successLogs.length,
    totalFailed: failedLogs.length,
    syncedCount,
    syncErrors: syncErrors.slice(0, 3),
    byPostType: aggregateBy(
      abSourceLogs,
      (l) => l.post_type ?? 'product',
      (k) => (k === 'discussion' ? '💬 Post Diskusi (Teks)' : '🛍️ Post Produk Affiliate'),
    ),
    byBannerStyle: aggregateBy(
      productAbLogs,
      (l) => l.banner_style,
      (k) =>
        k === 'P'
          ? 'Gaya P (Polos)'
          : k === 'B'
            ? 'Gaya B (Minimalis)'
            : 'Gaya A (Kartu Promo)',
    ),
    byLinkMode: aggregateBy(
      productAbLogs,
      (l) => l.link_mode,
      (k) => (k === 'reply' ? 'Link di Reply' : 'Link di Caption'),
    ),
    byCaptionStyle: aggregateBy(
      productAbLogs,
      (l) => l.caption_style,
      (k) => k,
    ),
    byTopicTag: aggregateBy(
      abSourceLogs,
      (l) => (l.use_topic_tag ? 'on' : 'off'),
      (k) => (k === 'on' ? 'Topic Tag ON' : 'Topic Tag OFF'),
    ),
    recentErrors: failedLogs.slice(0, 5).map((l) => ({
      queueItemId: l.queue_item_id,
      platform: l.platform,
      error: escapeHtml((l.error_message ?? 'unknown error').slice(0, 120)),
    })),
  };

  return formatPerformanceReport(report);
}
