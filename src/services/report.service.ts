import { getEnv } from '../config/env.js';
import { getSettings } from '../db/settings.repo.js';
import {
  countQueuedItems,
  getLastPostedType,
  listQueuedItems,
  orderQueueWithSmartMix,
} from '../db/queue.repo.js';
import { getAllLogsSince, getRecentThreadsLogs, updateLogMetrics } from '../db/logs.repo.js';
import { fetchThreadsPostInsights } from '../publishers/threads.publisher.js';
import type { PostLog } from '../types/index.js';
import type { AutoFillResult } from './autofill.service.js';
import { escapeHtml, formatDigestMessage, formatPerformanceReport } from '../telegram/formatters.js';

export interface GroupStats {
  label: string;
  posts: number;
  avgViews: number;
  avgLikes: number;
  avgReplies: number;
  totalViews: number;
  totalLikes: number;
  totalReplies: number;
}

export interface TopPostStat {
  queueItemId: number;
  title: string;
  typeLabel: string;
  postUrl: string | null;
  views: number;
  likes: number;
  replies: number;
  reposts: number;
}

export interface PerformanceReportData {
  days: number;
  totalSuccess: number;
  totalFailed: number;
  syncedCount: number;
  totalViews: number;
  totalLikes: number;
  totalReplies: number;
  totalReposts: number;
  syncErrors: string[];
  byPostType: GroupStats[];
  byDiscussionMode: GroupStats[];
  byBannerStyle: GroupStats[];
  byLinkMode: GroupStats[];
  byCaptionStyle: GroupStats[];
  byTopicTag: GroupStats[];
  topPosts: TopPostStat[];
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
      totalViews: stat.views,
      totalLikes: stat.likes,
      totalReplies: stat.replies,
    }))
    .sort((a, b) => b.avgViews - a.avgViews);
}

export async function buildMorningDigestHtml(autoFill?: AutoFillResult): Promise<string> {
  const settings = await getSettings();
  const slotsNeeded = settings.post_times.length;
  const smartMix = settings.smart_queue_mixing !== false;
  const [queued, totalQueued, lastPostedType] = await Promise.all([
    listQueuedItems(Math.max(slotsNeeded, 20)),
    countQueuedItems(),
    smartMix ? getLastPostedType() : Promise.resolve(null),
  ]);
  const projected = orderQueueWithSmartMix(queued, lastPostedType, smartMix);
  return formatDigestMessage(projected, settings, totalQueued, autoFill);
}

function isTextOnlyProductLog(log: PostLog): boolean {
  return (
    (log.post_type ?? 'product') === 'product' &&
    log.queue_items !== undefined &&
    log.queue_items !== null &&
    log.queue_items.banner_public_url !== undefined &&
    log.queue_items.banner_public_url.trim() === ''
  );
}

function getLogTypeLabel(log: PostLog): string {
  if ((log.post_type ?? 'product') === 'discussion') {
    if (log.caption_style === 'to_the_point') return '📖 Utas Cerita';
    if (log.caption_style === 'santai') return '🎯 Spill';
    return '💬 Obrolan';
  }
  if (isTextOnlyProductLog(log)) return '🛍️ Produk (Teks)';
  return `🛍️ Produk (${log.banner_style})`;
}

export function buildPerformanceReportData(
  allLogs: PostLog[],
  options: { days: number; syncedCount: number; syncErrors: string[] },
): PerformanceReportData {
  const successLogs = allLogs.filter((l) => l.status === 'success');
  const failedLogs = allLogs.filter((l) => l.status === 'failed');
  // Use Threads logs (or logs that have insights metrics) for A/B averages so X logs without views don't skew averages
  const insightsLogs = successLogs.filter((l) => l.platform === 'threads');
  const abSourceLogs = insightsLogs.length > 0 ? insightsLogs : successLogs;
  const productAbLogs = abSourceLogs.filter((l) => (l.post_type ?? 'product') === 'product');
  const discussionAbLogs = abSourceLogs.filter((l) => l.post_type === 'discussion');

  const topPosts: TopPostStat[] = [...abSourceLogs]
    .sort((a, b) => {
      const viewsDiff = (b.metrics?.views ?? 0) - (a.metrics?.views ?? 0);
      if (viewsDiff !== 0) return viewsDiff;
      const engA = (a.metrics?.likes ?? 0) + (a.metrics?.replies ?? 0) * 2 + (a.metrics?.reposts ?? 0) * 2;
      const engB = (b.metrics?.likes ?? 0) + (b.metrics?.replies ?? 0) * 2 + (b.metrics?.reposts ?? 0) * 2;
      return engB - engA;
    })
    .slice(0, 3)
    .map((l) => ({
      queueItemId: l.queue_item_id,
      title: l.queue_items?.product_name?.trim() || `Post #${l.queue_item_id}`,
      typeLabel: getLogTypeLabel(l),
      postUrl: l.post_url ?? null,
      views: l.metrics?.views ?? 0,
      likes: l.metrics?.likes ?? 0,
      replies: l.metrics?.replies ?? 0,
      reposts: l.metrics?.reposts ?? 0,
    }));

  const totalViews = abSourceLogs.reduce((sum, l) => sum + (l.metrics?.views ?? 0), 0);
  const totalLikes = abSourceLogs.reduce((sum, l) => sum + (l.metrics?.likes ?? 0), 0);
  const totalReplies = abSourceLogs.reduce((sum, l) => sum + (l.metrics?.replies ?? 0), 0);
  const totalReposts = abSourceLogs.reduce((sum, l) => sum + (l.metrics?.reposts ?? 0), 0);

  return {
    days: options.days,
    totalSuccess: successLogs.length,
    totalFailed: failedLogs.length,
    syncedCount: options.syncedCount,
    totalViews,
    totalLikes,
    totalReplies,
    totalReposts,
    syncErrors: options.syncErrors.slice(0, 3),
    byPostType: aggregateBy(
      abSourceLogs,
      (l) => l.post_type ?? 'product',
      (k) => (k === 'discussion' ? '💬 Post Diskusi (Teks)' : '🛍️ Post Produk Affiliate'),
    ),
    byDiscussionMode: aggregateBy(
      discussionAbLogs,
      (l) => l.caption_style,
      (k) =>
        k === 'to_the_point'
          ? '📖 Utas Cerita'
          : k === 'santai'
            ? '🎯 Spill Rekomendasi'
            : '💬 Obrolan Organik',
    ),
    byBannerStyle: aggregateBy(
      productAbLogs,
      (l) => (isTextOnlyProductLog(l) ? 'TEXT' : l.banner_style),
      (k) =>
        k === 'TEXT'
          ? 'Teks Only (Tanpa Gambar)'
          : k === 'P'
            ? 'Gaya P (Polos)'
            : k === 'B'
              ? 'Gaya B (Minimalis)'
              : 'Gaya A (Kartu Promo)',
    ),
    byLinkMode: aggregateBy(
      productAbLogs,
      (l) => l.link_mode,
      (k) =>
        k === 'reply_media'
          ? 'Foto + Link di Reply (Post Teks)'
          : k === 'reply'
            ? 'Link di Reply'
            : 'Link di Caption',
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
    topPosts,
    recentErrors: failedLogs.slice(0, 5).map((l) => ({
      queueItemId: l.queue_item_id,
      platform: l.platform,
      error: escapeHtml((l.error_message ?? 'unknown error').slice(0, 120)),
    })),
  };
}

export async function syncInsightsAndBuildReportHtml(days = 7): Promise<string> {
  const env = getEnv();
  const syncErrors: string[] = [];
  let syncedCount = 0;

  if (env.ENABLE_THREADS) {
    try {
      // Cap live Insights API sync to the 50 most recent posts to stay fast & quota-safe on 30-90d reports
      // (older posts already retain their previously synced metrics in post_logs.metrics)
      const threadsLogs = (await getRecentThreadsLogs(days)).slice(0, 50);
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
  const report = buildPerformanceReportData(allLogs, { days, syncedCount, syncErrors });
  return formatPerformanceReport(report);
}
