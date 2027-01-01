import { describe, expect, it } from 'vitest';
import { buildPerformanceReportData } from './report.service.js';
import { formatPerformanceReport } from '../telegram/formatters.js';
import type { PostLog } from '../types/index.js';

function makeLog(overrides: Partial<PostLog> & { id: number; queue_item_id: number }): PostLog {
  return {
    platform: 'threads',
    post_type: 'product',
    status: 'success',
    post_id: `post_${overrides.id}`,
    reply_id: null,
    post_url: `https://www.threads.net/@chackouthemat/post/${overrides.id}`,
    banner_style: 'B',
    link_mode: 'reply',
    caption_style: 'variatif',
    use_topic_tag: false,
    error_message: null,
    metrics: { views: 100, likes: 5, replies: 1, reposts: 0 },
    metrics_updated_at: new Date().toISOString(),
    posted_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    queue_items: { product_name: `Item ${overrides.queue_item_id}` },
    ...overrides,
  };
}

describe('report.service analytics', () => {
  it('breaks down 3 discussion modes and ranks Top 3 posts accurately', () => {
    const logs: PostLog[] = [
      makeLog({
        id: 1,
        queue_item_id: 101,
        post_type: 'discussion',
        caption_style: 'to_the_point', // Utas Cerita
        metrics: { views: 1200, likes: 45, replies: 18, reposts: 7 },
        queue_items: { product_name: 'Cerita: Beli Kipas 30rb vs 150rb' },
      }),
      makeLog({
        id: 2,
        queue_item_id: 102,
        post_type: 'discussion',
        caption_style: 'santai', // Spill Rekomendasi
        metrics: { views: 650, likes: 20, replies: 35, reposts: 2 },
        queue_items: { product_name: 'Spill: Rekomendasi Botol Minum' },
      }),
      makeLog({
        id: 3,
        queue_item_id: 103,
        post_type: 'discussion',
        caption_style: 'variatif', // Obrolan Organik
        metrics: { views: 250, likes: 8, replies: 5, reposts: 0 },
        queue_items: { product_name: 'Diskusi: Keranjang Shopee' },
      }),
      makeLog({
        id: 4,
        queue_item_id: 104,
        post_type: 'product',
        banner_style: 'P',
        link_mode: 'reply_media',
        caption_style: 'santai',
        metrics: { views: 410, likes: 12, replies: 3, reposts: 1 },
        queue_items: { product_name: 'Earbuds ANC Mini', banner_public_url: 'https://example.com/104.png' },
      }),
      makeLog({
        id: 5,
        queue_item_id: 105,
        post_type: 'product',
        banner_style: 'P',
        link_mode: 'reply',
        caption_style: 'variatif',
        metrics: { views: 390, likes: 10, replies: 2, reposts: 0 },
        queue_items: { product_name: 'Kabel Type-C 25rb', banner_public_url: '' },
      }),
    ];

    const data = buildPerformanceReportData(logs, { days: 7, syncedCount: 5, syncErrors: [] });

    expect(data.byDiscussionMode.map((g) => g.label)).toEqual([
      '📖 Utas Cerita',
      '🎯 Spill Rekomendasi',
      '💬 Obrolan Organik',
    ]);
    expect(data.byBannerStyle.map((g) => g.label)).toEqual([
      'Gaya P (Polos)',
      'Teks Only (Tanpa Gambar)',
    ]);
    expect(data.byLinkMode.map((g) => g.label)).toEqual([
      'Foto + Link di Reply (Post Teks)',
      'Link di Reply',
    ]);
    // Product caption style should not include discussion logs
    expect(data.byCaptionStyle).toHaveLength(2);
    expect(data.byCaptionStyle.reduce((sum, g) => sum + g.posts, 0)).toBe(2);

    // Top 3 ordered by views: 101 (1200) -> 102 (650) -> 104 (410)
    expect(data.topPosts.map((p) => p.queueItemId)).toEqual([101, 102, 104]);

    const html = formatPerformanceReport(data);
    expect(html).toContain('Total Keseluruhan:');
    expect(html).toContain('avg: <b>');
    expect(html).toContain('total: <b>');
    expect(html).toContain('🎭 Mode Diskusi');
    expect(html).toContain('🏆 Top 3 Post Terbaik');
    expect(html).toContain('Cerita: Beli Kipas 30rb vs 150rb');
    expect(html).toContain('7 reposts');
    expect(data.totalViews).toBe(2900);
    expect(data.totalLikes).toBe(95);
    expect(data.totalReplies).toBe(63);
  });
});
