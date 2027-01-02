import { describe, expect, it, vi } from 'vitest';
import {
  autoFillMissingSlotsForToday,
  buildShuffledModePlan,
  type AutoFillDeps,
} from './autofill.service.js';
import type { BotSettings, QueueItem } from '../types/index.js';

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
    watermark_text: '',
    accent_color: '#EE4D2D',
    no_discount_badge: 'REKOMENDASI',
    caption_prompts: {
      santai: 'santai',
      to_the_point: 'ringkas',
      variatif: 'variatif',
    },
    reply_templates: ['Cek {link}'],
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

describe('autofill.service', () => {
  it('builds a shuffled alternating plan covering all 3 modes without back-to-back repeats', () => {
    const plan3 = buildShuffledModePlan(3, () => 0.42);
    expect(plan3).toHaveLength(3);
    expect(new Set(plan3)).toEqual(new Set(['obrolan', 'spill', 'cerita']));

    const plan6 = buildShuffledModePlan(6, () => 0.15);
    expect(plan6).toHaveLength(6);
    expect(new Set(plan6.slice(0, 3))).toEqual(new Set(['obrolan', 'spill', 'cerita']));
    expect(new Set(plan6.slice(3, 6))).toEqual(new Set(['obrolan', 'spill', 'cerita']));
    expect(plan6[2]).not.toBe(plan6[3]);
  });

  it('skips auto-fill when disabled or when daily slots are already full', async () => {
    const disabledRes = await autoFillMissingSlotsForToday({
      getSettings: vi.fn().mockResolvedValue(makeSettings({ auto_fill_morning_slots: false })),
      countQueuedItems: vi.fn().mockResolvedValue(0),
    });
    expect(disabledRes).toEqual({ enabled: false, needed: 0, created: [], errors: [] });

    const fullRes = await autoFillMissingSlotsForToday({
      getSettings: vi.fn().mockResolvedValue(makeSettings()),
      countQueuedItems: vi.fn().mockResolvedValue(3),
    });
    expect(fullRes).toEqual({ enabled: true, needed: 0, created: [], errors: [] });
  });

  it('auto-fills missing slots directly into queued status using distinct trending products and modes', async () => {
    let seq = 50;
    const generatedModes: string[] = [];
    const focusedProducts: string[] = [];

    const deps: AutoFillDeps = {
      getSettings: vi.fn().mockResolvedValue(makeSettings()),
      countQueuedItems: vi.fn().mockResolvedValue(1), // 3 slots - 1 queued = 2 missing
      listQueuedItems: vi.fn().mockResolvedValue([]),
      fetchTrendingReport: vi.fn().mockResolvedValue({
        niche: 'Umum',
        generatedAt: Date.now(),
        youtubeVideos: [],
        googleTrends: [],
        products: [
          { name: 'Kipas Mini Portable', whyTrending: 'Lagi viral', category: 'Rumah' },
          { name: 'Sunscreen Spray Lokal', whyTrending: 'Banyak dicari', category: 'Skincare' },
          { name: 'Earbuds ANC Murah', whyTrending: 'Review ramai', category: 'Gadget' },
        ],
        trendAngles: [],
        warnings: [],
      }),
      generateDiscussionPost: vi.fn().mockImplementation(async (input) => {
        generatedModes.push(input.mode ?? 'obrolan');
        if (input.focusProduct) focusedProducts.push(input.focusProduct);
        return {
          threads: `Konten ${input.mode} untuk ${input.focusProduct}`,
          x: `X ${input.mode}`,
          replies: input.mode === 'cerita' ? ['Bagian 2', 'Bagian 3', 'Bagian 4'] : [],
          topicTag: 'Belanja Hemat',
        };
      }),
      createQueueDraft: vi.fn().mockImplementation(async (input) => {
        seq += 1;
        return {
          id: seq,
          status: 'draft',
          priority: 0,
          queued_at: null,
          posted_at: null,
          last_error: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ...input,
        } as QueueItem;
      }),
      enqueueDraft: vi.fn().mockImplementation(async (id) => ({
        id,
        status: 'queued',
        product_name: `Auto #${id}`,
        caption_threads: `Caption #${id}`,
      }) as QueueItem),
      getAdminIds: () => ({ userId: 123, chatId: 456 }),
      rng: () => 0.1,
    };

    const res = await autoFillMissingSlotsForToday(deps);

    expect(res.enabled).toBe(true);
    expect(res.needed).toBe(2);
    expect(res.created).toHaveLength(2);
    expect(res.errors).toEqual([]);
    expect(new Set(generatedModes).size).toBe(2); // 2 distinct modes
    expect(new Set(focusedProducts).size).toBe(2); // 2 distinct trending products
    expect(deps.enqueueDraft).toHaveBeenCalledTimes(2);
  });
});
