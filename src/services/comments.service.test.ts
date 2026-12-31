import { describe, expect, it, vi } from 'vitest';
import {
  filterNewExternalReplies,
  isWithinQuietHours,
  syncIncomingComments,
  type SyncCommentsDeps,
} from './comments.service.js';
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
    watermark_text: '',
    accent_color: '#EE4D2D',
    no_discount_badge: 'REKOMENDASI',
    caption_prompts: { santai: 'a', to_the_point: 'b', variatif: 'c' },
    reply_templates: ['{link}'],
    updated_at: new Date().toISOString(),
    ...overrides,
  };
}

describe('comments.service', () => {
  it('detects quiet hours (23:00–06:59) accurately in Asia/Jakarta', () => {
    // 2026-12-31T16:30:00Z = 23:30 WIB (quiet)
    expect(isWithinQuietHours(new Date('2026-12-31T16:30:00Z'), 'Asia/Jakarta', 23, 7)).toBe(true);
    // 2026-12-31T23:30:00Z = 06:30 WIB (quiet)
    expect(isWithinQuietHours(new Date('2026-12-31T23:30:00Z'), 'Asia/Jakarta', 23, 7)).toBe(true);
    // 2026-12-31T01:00:00Z = 08:00 WIB (active)
    expect(isWithinQuietHours(new Date('2026-12-31T01:00:00Z'), 'Asia/Jakarta', 23, 7)).toBe(false);
    // 2026-12-31T15:30:00Z = 22:30 WIB (active)
    expect(isWithinQuietHours(new Date('2026-12-31T15:30:00Z'), 'Asia/Jakarta', 23, 7)).toBe(false);
  });

  it('filters out owner replies, hidden replies, and comments already replied to manually by owner', () => {
    const res = filterNewExternalReplies(
      [
        // Owner's own Part 2 of story thread
        { id: 'c_part2', username: 'ChackoutHemat', text: 'Bagian 2 cerita...', replied_to: { id: 'root_1' } },
        // External comment #1 that owner already answered manually
        { id: 'c_ext1', username: 'budi_shop', text: 'Spill link kak!', replied_to: { id: 'c_part2' } },
        // Owner's manual reply to c_ext1
        { id: 'c_owner_ans', username: 'chackouthemat', text: 'Sudah di bio ya kak!', replied_to: { id: 'c_ext1' } },
        // External comment #2 waiting for reply
        { id: 'c_ext2', username: 'siti_hemat', text: 'Relate banget, aku juga pernah zonk', replied_to: { id: 'c_part2' } },
        // Hidden spam comment
        { id: 'c_spam', username: 'spammer', text: 'promo judi', hide_status: 'HIDDEN' },
      ],
      'chackouthemat',
    );

    expect(res.alreadyRepliedByOwnerIds).toEqual(['c_ext1']);
    expect(res.externalReplies.map((r) => r.id)).toEqual(['c_ext2']);
  });

  it('scans deduplicated posts within lookback window and saves external comments cleanly', async () => {
    const insertedRows: unknown[] = [];
    const deps: SyncCommentsDeps = {
      getSettings: vi.fn().mockResolvedValue(makeSettings({ comment_lookback_days: 7 })),
      getRecentThreadsLogs: vi.fn().mockResolvedValue([
        { id: 1, queue_item_id: 10, post_id: 'post_A' } as PostLog,
        { id: 2, queue_item_id: 10, post_id: 'post_A' } as PostLog, // duplicate post_id should be scanned once
        { id: 3, queue_item_id: 11, post_id: 'post_B' } as PostLog,
      ]),
      fetchThreadsConversation: vi
        .fn()
        .mockResolvedValueOnce({
          ownerUserId: 'u1',
          ownerUsername: 'chackouthemat',
          replies: [
            { id: 'r1', username: 'ani', text: 'Beli dimana kak?', permalink: 'https://threads.net/r1' },
          ],
        })
        .mockResolvedValueOnce({
          ownerUserId: 'u1',
          ownerUsername: 'chackouthemat',
          replies: [],
        }),
      insertNewIncomingComments: vi.fn().mockImplementation(async (rows) => {
        insertedRows.push(...rows);
        return rows.length;
      }),
      markCommentsRepliedExternally: vi.fn().mockResolvedValue(0),
      threadsEnabled: () => true,
    };

    const res = await syncIncomingComments(deps);
    expect(res.scannedPosts).toBe(2);
    expect(res.newCommentsInserted).toBe(1);
    expect(res.lookbackDays).toBe(7);
    expect(res.errors).toEqual([]);
    expect(deps.fetchThreadsConversation).toHaveBeenCalledTimes(2);
    expect(insertedRows).toHaveLength(1);
  });
});
