import { describe, expect, it, vi } from 'vitest';
import {
  checkAndNotifyViralPosts,
  evaluatePostViralStatus,
  type ViralCheckDeps,
} from './viral.service.js';
import type { BotSettings, PostLog } from '../types/index.js';

function makeSettings(overrides?: Partial<BotSettings>): BotSettings {
  return {
    id: 1,
    timezone: 'Asia/Jakarta',
    digest_time: '07:30',
    post_times: ['08:00', '12:00', '19:30'],
    report_time: '21:00',
    schedule_jitter_minutes: 10,
    default_banner_style: 'B',
    default_link_mode: 'reply',
    default_caption_style: 'variatif',
    default_use_topic_tag: false,
    smart_queue_mixing: true,
    auto_fill_morning_slots: true,
    comment_check_interval_hours: 2,
    comment_lookback_days: 7,
    viral_alert_enabled: true,
    viral_views_threshold: 100,
    viral_replies_threshold: 5,
    watermark_text: 'Chackout Hemat',
    accent_color: '#EE4D2D',
    no_discount_badge: 'WORTH IT',
    caption_prompts: { santai: 's', to_the_point: 't', variatif: 'v' },
    reply_templates: ['Cek di sini {link}'],
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

function makeLog(id: number, queueItemId: number, overrides?: Partial<PostLog>): PostLog {
  return {
    id,
    queue_item_id: queueItemId,
    platform: 'threads',
    post_type: 'discussion',
    status: 'success',
    post_id: `th_post_${queueItemId}`,
    reply_id: null,
    post_url: `https://www.threads.com/@checkouthemat/post/p${queueItemId}`,
    banner_style: 'B',
    link_mode: 'reply',
    caption_style: 'santai',
    use_topic_tag: false,
    error_message: null,
    metrics: {},
    metrics_updated_at: null,
    viral_alerted_at: null,
    posted_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    queue_items: { product_name: `Spill: Produk Dapur #${queueItemId}` },
    ...overrides,
  };
}

describe('viral.service', () => {
  it('evaluates viral thresholds accurately across views and replies', () => {
    const settings = makeSettings({ viral_views_threshold: 100, viral_replies_threshold: 5 });
    expect(evaluatePostViralStatus({ views: 40, replies: 2 }, settings).hot).toBe(false);
    expect(evaluatePostViralStatus({ views: 100, replies: 0 }, settings)).toMatchObject({
      hot: true,
      hitViews: true,
      hitReplies: false,
    });
    expect(evaluatePostViralStatus({ views: 35, replies: 5 }, settings)).toMatchObject({
      hot: true,
      hitViews: false,
      hitReplies: true,
    });
    expect(evaluatePostViralStatus({ views: 155, replies: 12 }, settings)).toMatchObject({
      hot: true,
      hitViews: true,
      hitReplies: true,
    });
  });

  it('syncs insights, alerts hot posts up to maxAlerts, and marks viral_alerted_at to prevent duplicates', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ message_id: 1 });
    const fakeBot = { api: { sendMessage } } as never;
    const markLogViralAlerted = vi.fn().mockResolvedValue(undefined);
    const updateLogMetrics = vi.fn().mockResolvedValue(undefined);
    const fetchThreadsPostInsights = vi
      .fn()
      .mockResolvedValueOnce({ views: 30, likes: 1, replies: 1 }) // cold
      .mockResolvedValueOnce({ views: 142, likes: 2, replies: 14 }) // hot #1
      .mockResolvedValueOnce({ views: 85, likes: 1, replies: 6 }); // hot #2 (replies >= 5)

    const deps: Partial<ViralCheckDeps> = {
      getSettings: vi.fn().mockResolvedValue(makeSettings()),
      getUnalertedRecentThreadsLogs: vi
        .fn()
        .mockResolvedValue([makeLog(1, 101), makeLog(2, 102), makeLog(3, 103)]),
      fetchThreadsPostInsights,
      updateLogMetrics,
      markLogViralAlerted,
      threadsEnabled: () => true,
    };

    const res = await checkAndNotifyViralPosts(fakeBot, 999, { maxAlerts: 2 }, deps);
    expect(res.checkedPosts).toBe(3);
    expect(res.alertedCount).toBe(2);
    expect(res.alertedQueueItemIds).toEqual([102, 103]);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(markLogViralAlerted).toHaveBeenCalledTimes(2);
    expect(markLogViralAlerted).toHaveBeenCalledWith(2);
    expect(markLogViralAlerted).toHaveBeenCalledWith(3);
  });

  it('skips checking when viral_alert_enabled is false and reuses fresh metrics (<15m) without re-fetching', async () => {
    const sendMessage = vi.fn().mockResolvedValue({ message_id: 1 });
    const fakeBot = { api: { sendMessage } } as never;
    const fetchThreadsPostInsights = vi.fn();

    const disabledRes = await checkAndNotifyViralPosts(
      fakeBot,
      999,
      undefined,
      {
        getSettings: vi.fn().mockResolvedValue(makeSettings({ viral_alert_enabled: false })),
        fetchThreadsPostInsights,
        threadsEnabled: () => true,
      },
    );
    expect(disabledRes.alertedCount).toBe(0);
    expect(fetchThreadsPostInsights).not.toHaveBeenCalled();

    // Fresh metrics (<15 min) should trigger alert directly without extra Threads insights call
    const freshLog = makeLog(9, 209, {
      metrics: { views: 160, likes: 4, replies: 11 },
      metrics_updated_at: new Date().toISOString(),
    });
    const markLogViralAlerted = vi.fn().mockResolvedValue(undefined);
    const freshRes = await checkAndNotifyViralPosts(
      fakeBot,
      999,
      undefined,
      {
        getSettings: vi.fn().mockResolvedValue(makeSettings()),
        getUnalertedRecentThreadsLogs: vi.fn().mockResolvedValue([freshLog]),
        fetchThreadsPostInsights,
        updateLogMetrics: vi.fn(),
        markLogViralAlerted,
        threadsEnabled: () => true,
      },
    );
    expect(freshRes.alertedCount).toBe(1);
    expect(fetchThreadsPostInsights).not.toHaveBeenCalled();
    expect(markLogViralAlerted).toHaveBeenCalledWith(9);
  });
});
