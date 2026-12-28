import { describe, expect, it, vi } from 'vitest';
import { formatCleanupSummaryHtml, runAutoCleanup, type CleanupDeps } from './cleanup.service.js';
import type { QueueItem } from '../types/index.js';

function makeItem(overrides: Partial<QueueItem>): QueueItem {
  return {
    id: 1,
    telegram_user_id: 1,
    telegram_chat_id: 1,
    post_type: 'product',
    shopee_url: 'https://s.shopee.co.id/test',
    product_name: 'Produk Test',
    original_price: 200_000,
    promo_price: 100_000,
    discount_percent: 50,
    category: 'Gadget',
    topic_tag: 'Gadget',
    source_image_path: 'sources/1.png',
    banner_image_path: 'rendered/1.png',
    banner_public_url: 'https://example.com/1.png',
    extra_image_paths: [],
    extra_image_public_urls: [],
    caption_threads: 'test',
    caption_x: 'test',
    thread_replies: [],
    banner_style: 'B',
    link_mode: 'reply',
    caption_style: 'variatif',
    use_topic_tag: false,
    status: 'draft',
    priority: 0,
    queued_at: null,
    posted_at: null,
    last_error: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

describe('cleanup.service', () => {
  it('deletes stale drafts + their storage files and clears storage files on old posted items without deleting posted rows', async () => {
    const staleDraft = makeItem({
      id: 10,
      status: 'draft',
      source_image_path: 'sources/draft-10.png',
      banner_image_path: 'rendered/draft-10.png',
    });
    const oldPosted = makeItem({
      id: 20,
      status: 'posted',
      source_image_path: 'sources/post-20.png',
      banner_image_path: 'rendered/post-20.png',
      extra_image_paths: ['extras/post-20-2.png', 'extras/post-20-3.png'],
      extra_image_public_urls: ['https://example.com/2.png', 'https://example.com/3.png'],
    });

    const deps: CleanupDeps = {
      findStaleDrafts: vi.fn().mockResolvedValue([staleDraft]),
      deleteQueueItemsByIds: vi.fn().mockResolvedValue(1),
      findCleanableCompletedItems: vi.fn().mockResolvedValue([oldPosted]),
      clearStoragePathsOnQueueItems: vi.fn().mockResolvedValue(1),
      deleteStorageFiles: vi
        .fn()
        .mockResolvedValueOnce({ deletedCount: 2, errors: [] })
        .mockResolvedValueOnce({ deletedCount: 4, errors: [] }),
    };

    const res = await runAutoCleanup({ draftMaxAgeHours: 24, postedStorageMaxAgeDays: 14 }, deps);

    expect(res.deletedDrafts).toBe(1);
    expect(res.cleanedCompletedItems).toBe(1);
    expect(res.deletedStorageFiles).toBe(6);
    expect(res.errors).toEqual([]);
    expect(deps.deleteStorageFiles).toHaveBeenLastCalledWith([
      'sources/post-20.png',
      'rendered/post-20.png',
      'extras/post-20-2.png',
      'extras/post-20-3.png',
    ]);
    expect(deps.deleteQueueItemsByIds).toHaveBeenCalledWith([10]);
    expect(deps.clearStoragePathsOnQueueItems).toHaveBeenCalledWith([20]);

    const html = formatCleanupSummaryHtml(res, 'Manual /cleanup');
    expect(html).toContain('<b>1</b>');
    expect(html).toContain('<b>6</b>');
  });

  it('does not delete DB rows if Storage removal returns errors', async () => {
    const staleDraft = makeItem({ id: 11, status: 'draft' });

    const deps: CleanupDeps = {
      findStaleDrafts: vi.fn().mockResolvedValue([staleDraft]),
      deleteQueueItemsByIds: vi.fn().mockResolvedValue(1),
      findCleanableCompletedItems: vi.fn().mockResolvedValue([]),
      clearStoragePathsOnQueueItems: vi.fn().mockResolvedValue(0),
      deleteStorageFiles: vi.fn().mockResolvedValue({
        deletedCount: 0,
        errors: ['Storage timeout'],
      }),
    };

    const res = await runAutoCleanup(undefined, deps);

    expect(res.deletedDrafts).toBe(0);
    expect(res.errors).toContain('Storage timeout');
    expect(deps.deleteQueueItemsByIds).not.toHaveBeenCalled();
  });
});
