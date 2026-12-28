import { describe, expect, it } from 'vitest';
import { orderQueueWithSmartMix, selectNextQueueItem } from './queue.repo.js';
import type { QueueItem } from '../types/index.js';

function makeQueueItem(overrides: Partial<QueueItem> & { id: number }): QueueItem {
  return {
    telegram_user_id: 1,
    telegram_chat_id: 1,
    post_type: 'product',
    shopee_url: 'https://s.shopee.co.id/test',
    product_name: `Item ${overrides.id}`,
    original_price: null,
    promo_price: 50_000,
    discount_percent: null,
    category: null,
    topic_tag: null,
    source_image_path: '',
    banner_image_path: '',
    banner_public_url: '',
    extra_image_paths: [],
    extra_image_public_urls: [],
    caption_threads: 'test',
    caption_x: 'test',
    thread_replies: [],
    banner_style: 'B',
    link_mode: 'reply',
    caption_style: 'variatif',
    use_topic_tag: false,
    status: 'queued',
    priority: 0,
    queued_at: new Date().toISOString(),
    posted_at: null,
    last_error: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

describe('smart queue mixing', () => {
  it('alternates product and discussion items within the same priority tier', () => {
    const items = [
      makeQueueItem({ id: 1, post_type: 'product', priority: 0 }),
      makeQueueItem({ id: 2, post_type: 'product', priority: 0 }),
      makeQueueItem({ id: 3, post_type: 'discussion', priority: 0 }),
      makeQueueItem({ id: 4, post_type: 'discussion', priority: 0 }),
    ];

    // If last posted was product, next should pick discussion #3
    expect(selectNextQueueItem(items, 'product', true)?.id).toBe(3);

    // Projected full order starting after a product post: 3 (disc) -> 1 (prod) -> 4 (disc) -> 2 (prod)
    const ordered = orderQueueWithSmartMix(items, 'product', true);
    expect(ordered.map((i) => i.id)).toEqual([3, 1, 4, 2]);
  });

  it('strictly respects manually prioritized items even if same post_type as last posted', () => {
    const items = [
      makeQueueItem({ id: 10, post_type: 'product', priority: 5 }),
      makeQueueItem({ id: 11, post_type: 'discussion', priority: 0 }),
    ];

    expect(selectNextQueueItem(items, 'product', true)?.id).toBe(10);
  });

  it('uses strict FIFO when smartMix is disabled', () => {
    const items = [
      makeQueueItem({ id: 1, post_type: 'product', priority: 0 }),
      makeQueueItem({ id: 2, post_type: 'discussion', priority: 0 }),
    ];

    expect(selectNextQueueItem(items, 'product', false)?.id).toBe(1);
  });
});
