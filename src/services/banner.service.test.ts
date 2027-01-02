import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { renderBannerPng } from './banner.service.js';
import { prepareProductImage } from './image.service.js';
import type { BotSettings } from '../types/index.js';

const mockSettings: BotSettings = {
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
  watermark_text: '@radardiskon_id',
  accent_color: '#EE4D2D',
  no_discount_badge: 'REKOMENDASI',
  caption_prompts: {
    santai: 'test',
    to_the_point: 'test',
    variatif: 'test',
  },
  reply_templates: ['Cek di sini {link}'],
  updated_at: new Date().toISOString(),
};

describe('image & banner pipeline', () => {
  it('preserves original product photo aspect ratio without screenshot cropping', async () => {
    const originalPhoto = await sharp({
      create: {
        width: 800,
        height: 1000,
        channels: 3,
        background: { r: 245, g: 245, b: 245 },
      },
    })
      .png()
      .toBuffer();

    const prepared = await prepareProductImage(originalPhoto);
    expect(prepared.width).toBe(1080);
    expect(prepared.height).toBe(1350);
  });

  it('renders both Style B (Minimalis) and Style A (Kartu Promo) valid PNGs (1080x1350)', async () => {
    const productImg = await sharp({
      create: {
        width: 800,
        height: 800,
        channels: 3,
        background: { r: 238, g: 77, b: 45 },
      },
    })
      .png()
      .toBuffer();

    const bannerB = await renderBannerPng({
      productImageBuffer: productImg,
      productName: 'Earbuds Wireless ANC Low Latency Garansi Resmi',
      originalPrice: 299_000,
      promoPrice: 149_000,
      discountPercent: 50,
      style: 'B',
      settings: mockSettings,
    });

    const metaB = await sharp(bannerB).metadata();
    expect(metaB.format).toBe('png');
    expect(metaB.width).toBe(1080);
    expect(metaB.height).toBe(1350);

    // Non-discount item rendered in Style A
    const bannerA = await renderBannerPng({
      productImageBuffer: productImg,
      productName: 'Botol Minum Vacuum Flask Stainless 1 Liter',
      originalPrice: null,
      promoPrice: 89_000,
      discountPercent: null,
      style: 'A',
      settings: mockSettings,
    });

    const metaA = await sharp(bannerA).metadata();
    expect(metaA.format).toBe('png');
    expect(metaA.width).toBe(1080);
    expect(metaA.height).toBe(1350);

    // Style P (Polos): pure original product photo without banner text/badges
    const bannerP = await renderBannerPng({
      productImageBuffer: productImg,
      productName: 'Botol Minum Vacuum Flask Stainless 1 Liter',
      originalPrice: 150_000,
      promoPrice: 89_000,
      discountPercent: 41,
      style: 'P',
      settings: mockSettings,
    });

    const metaP = await sharp(bannerP).metadata();
    expect(metaP.format).toBe('png');
    expect(metaP.width).toBe(1080);
    expect(metaP.height).toBe(1080);
  });
});
