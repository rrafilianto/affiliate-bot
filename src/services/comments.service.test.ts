import { describe, expect, it, vi } from 'vitest';
import {
  buildCommentConversationChain,
  classifyIncomingComment,
  filterNewExternalReplies,
  isTopLevelThreadsComment,
  isWithinQuietHours,
  sortIncomingCommentsByPriority,
  syncIncomingComments,
  type SyncCommentsDeps,
} from './comments.service.js';
import {
  buildIncomingCommentReplyPrompts,
  containsExternalUrl,
  humanizeIndonesianThreadsReply,
  humanizeIndonesianThreadsText,
  isLikelyAskingForLink,
  parseIncomingCommentDraftResponse,
  resolveCommentPostKind,
} from './ai.service.js';
import type { BotSettings, IncomingComment, PostLog } from '../types/index.js';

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

  it('tailors AI reply prompts accurately across all 4 post kinds (product, obrolan, spill, cerita)', () => {
    expect(resolveCommentPostKind('product', 'santai')).toBe('product');
    expect(resolveCommentPostKind('discussion', 'variatif')).toBe('obrolan');
    expect(resolveCommentPostKind('discussion', 'santai')).toBe('spill');
    expect(resolveCommentPostKind('discussion', 'to_the_point')).toBe('cerita');

    // 1. Product post with price & link query
    const prod = buildIncomingCommentReplyPrompts({
      postTitle: 'Kipas Portable Mini',
      postKind: 'product',
      postCaption: 'Kipas angin mini awet',
      originalPrice: 80_000,
      promoPrice: 40_000,
      discountPercent: 50,
      shopeeUrl: 'https://s.shopee.co.id/kipas',
      commenterUsername: 'rina',
      commentText: 'Berapaan kak? Spill linknya dong',
    });
    expect(prod.shouldIncludeLink).toBe(true);
    expect(prod.userPrompt).toContain('Rp80.000');
    expect(prod.userPrompt).toContain('Rp40.000');
    expect(prod.userPrompt).toContain('50%');

    // 2. Spill post (asking for recommendations — never auto-inserts link, thanks recommender)
    const spill = buildIncomingCommentReplyPrompts({
      postTitle: 'Spill: Botol Minum',
      postKind: 'spill',
      postCaption: 'Ada rekomendasi botol minum 1L anti bocor?',
      shopeeUrl: '',
      commenterUsername: 'dina',
      commentText: 'Coba merk X kak, linknya di sini...',
    });
    expect(spill.shouldIncludeLink).toBe(false);
    expect(spill.systemPrompt).toContain('POST MINTA REKOMENDASI / SPILL');

    // 3. Story thread with Parts 1-4 & Soft-Sell Link
    const story = buildIncomingCommentReplyPrompts({
      postTitle: 'Cerita: Beli Kipas Murah',
      postKind: 'cerita',
      postCaption: 'Bagian 1 hook 🧵👇',
      threadReplies: ['Bagian 2 konflik', 'Bagian 3 pelajaran penting', 'Bagian 4 penutup'],
      shopeeUrl: 'https://s.shopee.co.id/story-soft',
      commenterUsername: 'budi',
      commentText: 'Pelajaran bagian 3 relate banget! Link tokonya mana kak?',
    });
    expect(story.shouldIncludeLink).toBe(true);
    expect(story.userPrompt).toContain('[1/4] Bagian 1 hook');
    expect(story.userPrompt).toContain('[3/4] Bagian 3 pelajaran penting');
    expect(story.userPrompt).toContain('[4/4] Bagian 4 penutup');
  });

  it('reconstructs full multi-turn comment conversation chain (DB + live mobile fallback) in chronological order', () => {
    const mkCmt = (overrides: Partial<IncomingComment>): IncomingComment => ({
      id: 1,
      comment_id: 'c1',
      root_post_id: 'root_1',
      queue_item_id: 10,
      parent_comment_id: 'root_1',
      author_username: 'budi',
      comment_text: 'test',
      comment_permalink: null,
      comment_timestamp: null,
      ai_draft_reply: null,
      status: 'replied',
      notified_at: null,
      replied_at: null,
      reply_post_id: null,
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      ...overrides,
    });

    // 8-turn back-and-forth chain stored in DB (verifies > 6 turns are ALL kept!)
    const dbSiblings: IncomingComment[] = [
      mkCmt({
        id: 1,
        comment_id: 'c1',
        parent_comment_id: 'root_1',
        author_username: 'budi',
        comment_text: 'Coba kipas merk X kak!',
        reply_post_id: 'r1',
        ai_draft_reply: 'Wah makasih! Baterainya awet berapa jam?',
      }),
      mkCmt({
        id: 2,
        comment_id: 'c2',
        parent_comment_id: 'r1',
        author_username: 'budi',
        comment_text: 'Sekitar 5 jam di speed 2 kak.',
        reply_post_id: 'r2',
        ai_draft_reply: 'Lumayan awet ya! Sudah Type-C?',
      }),
      mkCmt({
        id: 3,
        comment_id: 'c3',
        parent_comment_id: 'r2',
        author_username: 'budi',
        comment_text: 'Iya sudah Type-C kak.',
        reply_post_id: 'r3',
        ai_draft_reply: 'Keren, ada warna apa aja?',
      }),
      mkCmt({
        id: 4,
        comment_id: 'c4',
        parent_comment_id: 'r3',
        author_username: 'ani',
        comment_text: 'Aku juga pakai yang warna putih, cakep banget!',
        reply_post_id: 'r4',
        ai_draft_reply: 'Wah putihnya gak gampang kotor kak?',
      }),
    ];

    const target = mkCmt({
      id: 5,
      comment_id: 'c5',
      parent_comment_id: 'r4',
      author_username: 'ani',
      comment_text: 'Gampang dilap kok bahannya doff.',
      status: 'pending',
    });

    const chain = buildCommentConversationChain(target, dbSiblings);
    expect(chain.missingParentDetected).toBe(false);
    expect(chain.history).toHaveLength(8);
    expect(chain.history[0]).toEqual({
      author: '@budi',
      isOwner: false,
      text: 'Coba kipas merk X kak!',
    });
    expect(chain.history[7]).toEqual({
      author: 'Kita (Chackout Hemat)',
      isOwner: true,
      text: 'Wah putihnya gak gampang kotor kak?',
    });

    // Verify AI prompt includes the full chain & anti-repetition rule
    const prompts = buildIncomingCommentReplyPrompts({
      postTitle: 'Spill: Kipas Portable',
      postKind: 'spill',
      postCaption: 'Ada rekomendasi kipas portable?',
      conversationHistory: chain.history,
      commenterUsername: 'ani',
      commentText: target.comment_text,
    });
    expect(prompts.systemPrompt).toContain('riwayat saling balas sebelumnya');
    expect(prompts.userPrompt).toContain('1. @budi: "Coba kipas merk X kak!"');
    expect(prompts.userPrompt).toContain('8. Kita (Chackout Hemat): "Wah putihnya gak gampang kotor kak?"');

    // Verify missing parent (e.g. manual mobile app reply) triggers missingParentDetected and stitches cleanly with liveReplies
    const targetAfterManual = mkCmt({
      id: 6,
      comment_id: 'c6',
      parent_comment_id: 'manual_owner_reply_id',
      author_username: 'budi',
      comment_text: 'Beli di toko resminya kak!',
      status: 'pending',
    });
    const dbOnly = buildCommentConversationChain(targetAfterManual, [dbSiblings[0]]);
    expect(dbOnly.missingParentDetected).toBe(true);

    const stitched = buildCommentConversationChain(
      targetAfterManual,
      [dbSiblings[0]],
      [
        {
          id: 'manual_owner_reply_id',
          username: 'ChackoutHemat',
          text: 'Dulu belinya di toko mana kak?',
          replied_to: { id: 'c1' },
        },
      ],
      'chackouthemat',
    );
    expect(stitched.missingParentDetected).toBe(false);
    expect(stitched.history.map((h) => h.text)).toEqual([
      'Coba kipas merk X kak!',
      'Dulu belinya di toko mana kak?',
    ]);
  });

  it('blocks auto-attaching product links when commenter shares an external URL or makes casual statements', () => {
    // Regression: commenter drops their own Shopee affiliate URL on our Obrolan post (contains "shopee" & ".co.")
    const affiliateComment =
      'Alat dapur yang beneran kepakai tiap hari salah satunya air fryer ini kak, lagi murah banget. Buruan cek sekarang: https://s.shopee.co.id/8KsGJ8Bx9g';
    expect(containsExternalUrl(affiliateComment)).toBe(true);
    expect(isLikelyAskingForLink(affiliateComment)).toBe(false);

    const obrolanWithLink = buildIncomingCommentReplyPrompts({
      postTitle: 'Diskusi: Chopper mini SAMONO SW-MC200',
      postKind: 'obrolan',
      postCaption: 'Alat dapur apa yang paling sering kepake di rumah kalian?',
      shopeeUrl: 'https://s.shopee.co.id/3Vn1kMw7QA',
      commenterUsername: 'puputsaputri8901',
      commentText: affiliateComment,
    });
    expect(obrolanWithLink.allowLinkOffer).toBe(false);
    expect(obrolanWithLink.shouldIncludeLink).toBe(false);
    expect(obrolanWithLink.systemPrompt).toContain('JANGAN jualan');

    // Bare Shopee/TikTok domains without https:// are also blocked
    expect(containsExternalUrl('Cek di s.shopee.co.id/abc123 murah banget')).toBe(true);
    expect(isLikelyAskingForLink('Cek di s.shopee.co.id/abc123 murah banget')).toBe(false);

    // Casual statements mentioning beli / harga / toko / shopee / spill / admin / choco should NOT trigger fallback link
    expect(isLikelyAskingForLink('Aku kemarin beli di toko sebelah harga 50rb awet banget')).toBe(false);
    expect(isLikelyAskingForLink('Di shopee banyak banget yang murah kok')).toBe(false);
    expect(isLikelyAskingForLink('Ikut spill ya kak, aku pakai merk Philips')).toBe(false);
    expect(isLikelyAskingForLink('Admin ramah banget, warna choco nya cakep')).toBe(false);
    expect(isLikelyAskingForLink('Coba merk X kak, linknya di sini aja')).toBe(false);

    // Genuine link/buy/price requests DO trigger heuristic
    expect(isLikelyAskingForLink('Linknya mana kak?')).toBe(true);
    expect(isLikelyAskingForLink('Spill link dong kak')).toBe(true);
    expect(isLikelyAskingForLink('Beli dimana kak? Harganya berapa?')).toBe(true);
    expect(isLikelyAskingForLink('Kak mau beli dong, toko mana ya?')).toBe(true);
    expect(isLikelyAskingForLink('Berapaan kak?')).toBe(true);

    // JSON AI intent parser respects AI include_link=false even when fallback heuristic was true
    const aiDeclined = parseIncomingCommentDraftResponse(
      '{"include_link": false, "reply": "Wah keren kak, awet banget ya!"}',
      true,
      true,
    );
    expect(aiDeclined).toEqual({
      reply: 'Wah keren kak, awet banget ya!',
      includeLink: false,
    });

    // JSON AI intent parser honors AI include_link=true when allowLinkOffer=true
    const aiApproved = parseIncomingCommentDraftResponse(
      '```json\n{"include_link": true, "reply": "Boleh cek di sini ya kak 👇"}\n```',
      true,
      false,
    );
    expect(aiApproved).toEqual({
      reply: 'Boleh cek di sini ya kak 👇',
      includeLink: true,
    });

    // Hard guardrail: even if raw JSON says include_link=true, allowLinkOffer=false forces includeLink=false
    const blocked = parseIncomingCommentDraftResponse(
      'Wah malah nyasar ke air fryer nih kak 😂 Anyway makasih infonya!',
      false,
      false,
    );
    expect(blocked.includeLink).toBe(false);

    // Truncated JSON fallback extracts reply cleanly without leaking braces
    const truncated = parseIncomingCommentDraftResponse(
      '{"include_link": false, "reply": "Wah seru banget kak ceritanya',
      true,
      true,
    );
    expect(truncated).toEqual({
      reply: 'Wah seru banget kak ceritanya',
      includeLink: false,
    });
  });

  it('humanizes Threads replies to casual Indonesian, strips @usernames, and preserves URLs untouched', () => {
    // 1. Strips robotic greeting + @username & converts all approved formal words
    const stiff1 =
      'Halo @puputsaputri8901, terima kasih sudah berbagi rekomendasi yang tidak biasa! Kalau saya memang memakai produk seperti ini karena benar-benar membuat dapur rapi.';
    expect(humanizeIndonesianThreadsReply(stiff1, 'puputsaputri8901')).toBe(
      'makasih udah berbagi rekomendasi yg gak biasa! Kalo aku emang pake produk kayak ini karna beneran bikin dapur rapi.',
    );

    // 2. Replaces mid-sentence @username with "kak" without duplicating "kak kak", and handles remaining words
    const stiff2 =
      'Wah kak @budi_99 bagaimana menurut Anda? Sebenarnya saya sedikit ragu membeli tetapi setelah melihat ulasannya mengapa tidak dicoba saja, namun tetap hemat.';
    expect(humanizeIndonesianThreadsReply(stiff2, 'budi_99')).toBe(
      'Wah kak gimana menurut kak? Sebenernya aku dikit ragu beli tapi setelah liat ulasannya kenapa gak dicoba aja, tapi tetap hemat.',
    );

    // 3. Strips bare username handle without "@" when it looks like a handle
    expect(humanizeIndonesianThreadsReply('Makasih puputsaputri8901 sudah komen!', 'puputsaputri8901')).toBe(
      'Makasih kak udah komen!',
    );

    // 4. Preserves URLs byte-for-byte even when URL path contains words like "Sudah", "Yang", "Tidak"
    const withUrl =
      'Ini link yang sudah saya pakai ya kak 👇\n\nhttps://s.shopee.co.id/YangSudahTidakKalau';
    expect(humanizeIndonesianThreadsReply(withUrl)).toBe(
      'Ini link yg udah aku pake ya kak 👇\n\nhttps://s.shopee.co.id/YangSudahTidakKalau',
    );

    // 5. Does not mangle substrings inside unrelated words (sayang, tanda, beranda, kesudahan)
    expect(humanizeIndonesianThreadsReply('Sayang banget tanda di beranda udah ilang')).toBe(
      'Sayang banget tanda di beranda udah ilang',
    );

    // 6. Single-turn comment prompt omits commenter @username and enforces anti-bot casual rules
    const singlePrompt = buildIncomingCommentReplyPrompts({
      postTitle: 'Diskusi: Dapur Hemat',
      postKind: 'obrolan',
      postCaption: 'Alat dapur andalan kalian apa?',
      commenterUsername: 'puputsaputri8901',
      commentText: 'Air fryer kak!',
    });
    expect(singlePrompt.userPrompt).not.toContain('puputsaputri8901');
    expect(singlePrompt.systemPrompt).toContain('DILARANG keras menyebut atau menulis @username');
    expect(singlePrompt.systemPrompt).toContain('"udah"');
    expect(singlePrompt.systemPrompt).toContain('"yg"');

    // 7. Post mode (Produk/Diskusi/Cerita/Soft-Sell) maps "Anda" -> "kamu", strips robotic broadcast intros, keeps URLs
    const stiffPost =
      'Halo sobat hemat! Kalau Anda sudah lama mencari alat dapur yang benar-benar awet, saya memakai ini karena tidak cepat rusak.\n\nLink di sini: https://s.shopee.co.id/SudahYangTidak';
    expect(humanizeIndonesianThreadsText(stiffPost)).toBe(
      'Kalo kamu udah lama mencari alat dapur yg beneran awet, aku pake ini karna gak cepat rusak.\n\nLink di sini: https://s.shopee.co.id/SudahYangTidak',
    );
  });

  it('classifies incoming comments, sorts leads before chats and promo link droppers, and supports forced product link injection', () => {
    expect(classifyIncomingComment('Kak spill linknya dong berapaan?')).toEqual({
      category: 'lead',
      priority: 1,
      badge: '🔥 TANYA LINK/HARGA',
    });
    expect(classifyIncomingComment('Setuju banget sih, aku juga suka yg praktis')).toEqual({
      category: 'chat',
      priority: 2,
      badge: '💬 NGOBROL',
    });
    expect(classifyIncomingComment('Cek murah banget https://s.shopee.co.id/abc123')).toEqual({
      category: 'promo',
      priority: 3,
      badge: '🔗 NITIP LINK',
    });

    const mk = (id: number, text: string, parentId: string | null = null): IncomingComment => ({
      id,
      comment_id: `c_${id}`,
      root_post_id: 'root_1',
      queue_item_id: 1,
      parent_comment_id: parentId,
      author_username: `u${id}`,
      comment_text: text,
      comment_permalink: null,
      comment_timestamp: `2027-01-02T01:0${id}:00Z`,
      ai_draft_reply: null,
      status: 'pending',
      notified_at: null,
      replied_at: null,
      reply_post_id: null,
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const sorted = sortIncomingCommentsByPriority([
      mk(1, 'Cek promo aku https://s.shopee.co.id/promo1'),
      mk(2, 'Wah relate banget kak!'),
      mk(3, 'Spill linknya mana kak?'),
      mk(4, 'Beli dimana kak?'),
    ]);
    expect(sorted.map((c) => c.id)).toEqual([3, 4, 2, 1]);

    // Top-level vs nested reply detection for Meta hide API
    expect(isTopLevelThreadsComment(mk(1, 'hi', null))).toBe(true);
    expect(isTopLevelThreadsComment(mk(2, 'hi', 'root_1'))).toBe(true);
    expect(isTopLevelThreadsComment(mk(3, 'hi', 'c_1'))).toBe(false);

    // Explicit forceIncludeLink overrides guardrail when user clicks "+ Link Produk"
    const forced = buildIncomingCommentReplyPrompts({
      postTitle: 'Diskusi: Dapur Hemat',
      postKind: 'obrolan',
      postCaption: 'Alat dapur andalan kalian apa?',
      shopeeUrl: 'https://s.shopee.co.id/our-product',
      forceIncludeLink: true,
      forceLinkHint: 'chopper mini awet',
      commenterUsername: 'dina',
      commentText: 'Wah aku lagi cari alat masak praktis nih!',
    });
    expect(forced.forceLinkMode).toBe(true);
    expect(forced.allowLinkOffer).toBe(true);
    expect(forced.shouldIncludeLink).toBe(true);
    expect(forced.userPrompt).toContain('chopper mini awet');
  });
});
