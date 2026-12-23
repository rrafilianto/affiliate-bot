import { describe, expect, it } from 'vitest';
import { buildDraftPreviewCaption } from './formatters.js';
import { adaptCaptionForLinkMode, sanitizeThreadsTopicTag } from '../services/ai.service.js';
import type { QueueItem } from '../types/index.js';

describe('formatters & sanitization', () => {
  it('keeps Telegram preview HTML under 1024 chars without breaking tags', () => {
    const longCaption = 'Promo gila & mantap <wajib cek> '.repeat(60);
    const item: QueueItem = {
      id: 42,
      telegram_user_id: 1,
      telegram_chat_id: 1,
      shopee_url: 'https://s.shopee.co.id/abc',
      product_name: 'Headset Bluetooth <Pro> & Bass',
      original_price: 300_000,
      promo_price: 150_000,
      discount_percent: 50,
      category: 'Gadget',
      topic_tag: 'Gadget Murah',
      source_image_path: 'sources/a.png',
      banner_image_path: 'rendered/a.png',
      banner_public_url: 'https://example.com/a.png',
      extra_image_paths: ['extras/b.png', 'extras/c.png'],
      extra_image_public_urls: ['https://example.com/b.png', 'https://example.com/c.png'],
      caption_threads: longCaption,
      caption_x: 'Short',
      banner_style: 'B',
      link_mode: 'reply',
      caption_style: 'variatif',
      use_topic_tag: true,
      status: 'draft',
      priority: 0,
      queued_at: null,
      posted_at: null,
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const html = buildDraftPreviewCaption(item);
    expect(html.length).toBeLessThanOrEqual(1024);
    expect(html).toContain('Carousel: <b>3 foto</b>');
    expect(html.endsWith('…')).toBe(true);
    // Ensure balanced <b> and </b> tags
    const openB = (html.match(/<b>/g) ?? []).length;
    const closeB = (html.match(/<\/b>/g) ?? []).length;
    expect(openB).toBe(closeB);
  });

  it('sanitizes Threads topic_tag forbidden characters (#, ., &)', () => {
    expect(sanitizeThreadsTopicTag('#Gadget & Tech. Murah!')).toBe('Gadget Tech Murah!');
    expect(sanitizeThreadsTopicTag('   ')).toBeNull();
  });

  it('preserves main caption body when toggling link mode between reply and caption', () => {
    const url = 'https://s.shopee.co.id/abc123';
    const initialReplyCaption =
      'Earbuds ANC ini bass-nya mantap banget untuk harga 149rb!\n\nLink-nya saya taruh di komentar ya 👇';

    const asCaption = adaptCaptionForLinkMode(initialReplyCaption, url, 'caption', 495);
    expect(asCaption).toBe(`Earbuds ANC ini bass-nya mantap banget untuk harga 149rb!\n\n${url}`);

    const backToReply = adaptCaptionForLinkMode(asCaption, url, 'reply', 495);
    expect(backToReply).toBe(
      'Earbuds ANC ini bass-nya mantap banget untuk harga 149rb!\n\nLink-nya di kolom komentar ya 👇',
    );
  });
});
