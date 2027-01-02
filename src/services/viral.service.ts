import type { Bot } from 'grammy';
import { getEnv } from '../config/env.js';
import { getSettings } from '../db/settings.repo.js';
import {
  getUnalertedRecentThreadsLogs,
  markLogViralAlerted,
  updateLogMetrics,
} from '../db/logs.repo.js';
import { fetchThreadsPostInsights } from '../publishers/threads.publisher.js';
import {
  buildViralPostAlertKeyboard,
  formatViralPostAlertHtml,
} from '../telegram/formatters.js';
import type { BotSettings, PostLog, PostMetrics } from '../types/index.js';

export const DEFAULT_VIRAL_LOOKBACK_HOURS = 72;
export const MAX_VIRAL_ALERTS_PER_CYCLE = 3;
const RECENT_METRICS_FRESH_MS = 15 * 60 * 1000;

export interface ViralCheckEvaluation {
  hot: boolean;
  hitViews: boolean;
  hitReplies: boolean;
  views: number;
  likes: number;
  replies: number;
  reposts: number;
}

export function evaluatePostViralStatus(
  metrics: PostMetrics | null | undefined,
  settings: Pick<BotSettings, 'viral_views_threshold' | 'viral_replies_threshold'>,
): ViralCheckEvaluation {
  const views = metrics?.views ?? 0;
  const likes = metrics?.likes ?? 0;
  const replies = metrics?.replies ?? 0;
  const reposts = metrics?.reposts ?? 0;
  const viewsThreshold = Math.max(10, settings.viral_views_threshold ?? 100);
  const repliesThreshold = Math.max(1, settings.viral_replies_threshold ?? 5);

  const hitViews = views >= viewsThreshold;
  const hitReplies = replies >= repliesThreshold;
  return {
    hot: hitViews || hitReplies,
    hitViews,
    hitReplies,
    views,
    likes,
    replies,
    reposts,
  };
}

export interface ViralCheckResult {
  checkedPosts: number;
  alertedCount: number;
  alertedQueueItemIds: number[];
  errors: string[];
}

export interface ViralCheckDeps {
  getSettings: () => Promise<BotSettings>;
  getUnalertedRecentThreadsLogs: typeof getUnalertedRecentThreadsLogs;
  fetchThreadsPostInsights: typeof fetchThreadsPostInsights;
  updateLogMetrics: typeof updateLogMetrics;
  markLogViralAlerted: typeof markLogViralAlerted;
  threadsEnabled: () => boolean;
}

const defaultViralDeps: ViralCheckDeps = {
  getSettings,
  getUnalertedRecentThreadsLogs,
  fetchThreadsPostInsights,
  updateLogMetrics,
  markLogViralAlerted,
  threadsEnabled: () => getEnv().ENABLE_THREADS,
};

/**
 * Checks recent Threads posts (default last 72h) that haven't been viral-alerted yet.
 * Syncs live insights and sends a Telegram alert with 1-click Soft-Sell Reply & Part 2 buttons
 * whenever a post crosses the configured views or replies threshold.
 */
export async function checkAndNotifyViralPosts(
  bot: Pick<Bot, 'api'>,
  chatId: number | string,
  options?: { lookbackHours?: number; maxAlerts?: number },
  overrides?: Partial<ViralCheckDeps>,
): Promise<ViralCheckResult> {
  const deps: ViralCheckDeps = { ...defaultViralDeps, ...overrides };
  const settings = await deps.getSettings();

  if (settings.viral_alert_enabled === false || !deps.threadsEnabled()) {
    return { checkedPosts: 0, alertedCount: 0, alertedQueueItemIds: [], errors: [] };
  }

  const lookbackHours = options?.lookbackHours ?? DEFAULT_VIRAL_LOOKBACK_HOURS;
  const maxAlerts = Math.max(1, options?.maxAlerts ?? MAX_VIRAL_ALERTS_PER_CYCLE);
  const logs = await deps.getUnalertedRecentThreadsLogs(lookbackHours, 15);

  const uniqueByPostId = new Map<string, PostLog>();
  for (const log of logs) {
    if (log.post_id && !uniqueByPostId.has(log.post_id)) {
      uniqueByPostId.set(log.post_id, log);
    }
  }

  let checkedPosts = 0;
  let alertedCount = 0;
  const alertedQueueItemIds: number[] = [];
  const errors: string[] = [];

  for (const log of uniqueByPostId.values()) {
    if (!log.post_id) continue;
    checkedPosts += 1;

    let metrics: PostMetrics = log.metrics ?? {};
    const metricsAgeMs = log.metrics_updated_at
      ? Date.now() - new Date(log.metrics_updated_at).getTime()
      : Number.POSITIVE_INFINITY;

    if (metricsAgeMs > RECENT_METRICS_FRESH_MS) {
      try {
        metrics = await deps.fetchThreadsPostInsights(log.post_id);
        await deps.updateLogMetrics(log.id, metrics);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`Post #${log.queue_item_id}: ${msg}`);
        continue;
      }
    }

    const evalRes = evaluatePostViralStatus(metrics, settings);
    if (!evalRes.hot) continue;

    if (alertedCount >= maxAlerts) {
      break;
    }

    try {
      await bot.api.sendMessage(
        chatId,
        formatViralPostAlertHtml(log, metrics, settings),
        {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
          reply_markup: buildViralPostAlertKeyboard(log),
        },
      );
      await deps.markLogViralAlerted(log.id);
      alertedCount += 1;
      alertedQueueItemIds.push(log.queue_item_id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Alert #${log.queue_item_id}: ${msg}`);
    }
  }

  return {
    checkedPosts,
    alertedCount,
    alertedQueueItemIds,
    errors: errors.slice(0, 5),
  };
}
