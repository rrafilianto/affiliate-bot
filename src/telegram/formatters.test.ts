import { describe, expect, it } from 'vitest';
import {
  buildBatchStockSummaryHtml,
  buildBatchStockSummaryKeyboard,
  buildDigestKeyboard,
  buildDiscussionKeyboard,
  buildDiscussionPreviewHtml,
  buildDraftKeyboard,
  buildDraftPreviewCaption,
  buildIncomingCommentKeyboard,
  buildPendingProductNoPhotoKeyboard,
  buildQueueKeyboard,
  buildReplyAssistKeyboard,
  buildReportKeyboard,
  buildUnhideCommentKeyboard,
  buildViralPostAlertKeyboard,
  formatDigestMessage,
  formatIncomingCommentHtml,
  formatQueueListMessage,
  formatReplyAssistHtml,
  formatViralPostAlertHtml,
  isTextOnlyProduct,
  nextDiscussionMode,
} from './formatters.js';
import { nextBannerStyle, nextLinkMode, renderSettingsMenu, type SettingsView } from './settings.menu.js';
import { adaptCaptionForLinkMode, sanitizeThreadsTopicTag } from '../services/ai.service.js';
import type { BotSettings, QueueItem } from '../types/index.js';

describe('formatters & sanitization', () => {
  it('keeps Telegram preview HTML under 1024 chars without breaking tags', () => {
    const longCaption = 'Promo gila & mantap <wajib cek> '.repeat(60);
    const item: QueueItem = {
      id: 42,
      telegram_user_id: 1,
      telegram_chat_id: 1,
      post_type: 'product',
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
      thread_replies: [],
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

  it('preserves main caption body when toggling link mode across reply, reply_media, and caption', () => {
    const url = 'https://s.shopee.co.id/abc123';
    const initialReplyCaption =
      'Earbuds ANC ini bass-nya mantap banget untuk harga 149rb!\n\nLink-nya saya taruh di komentar ya 👇';

    const asReplyMedia = adaptCaptionForLinkMode(initialReplyCaption, url, 'reply_media', 495);
    expect(asReplyMedia).toBe(
      'Earbuds ANC ini bass-nya mantap banget untuk harga 149rb!\n\nFoto produk & link-nya di kolom komentar ya 👇',
    );

    const asCaption = adaptCaptionForLinkMode(asReplyMedia, url, 'caption', 495);
    expect(asCaption).toBe(`Earbuds ANC ini bass-nya mantap banget untuk harga 149rb!\n\n${url}`);

    const backToReply = adaptCaptionForLinkMode(asCaption, url, 'reply', 495);
    expect(backToReply).toBe(
      'Earbuds ANC ini bass-nya mantap banget untuk harga 149rb!\n\nLink-nya di kolom komentar ya 👇',
    );
  });

  it('renders all interactive /setting menu views and /antrean keyboard cleanly', () => {
    const settings: BotSettings = {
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
        santai: 'prompt santai',
        to_the_point: 'prompt ringkas',
        variatif: 'prompt variatif',
      },
      reply_templates: ['Cek di sini {link}', 'Link produk {link}'],
      updated_at: new Date().toISOString(),
    };

    const views: SettingsView[] = [
      'main',
      'schedule',
      'defaults',
      'colors',
      'prompts',
      'replies',
      'replies_del',
    ];
    for (const view of views) {
      const rendered = renderSettingsMenu(settings, view);
      expect(rendered.html.length).toBeGreaterThan(20);
      expect(rendered.keyboard.inline_keyboard.length).toBeGreaterThan(0);
    }

    const qKb = buildQueueKeyboard([]);
    expect(qKb.inline_keyboard.length).toBe(1); // Refresh + Tutup row

    const digestKb = buildDigestKeyboard();
    const digestJson = JSON.stringify(digestKb.inline_keyboard);
    expect(digestJson).toContain('trend:discuss:umum');
    expect(digestJson).toContain('trend:story:umum');
    expect(digestJson).toContain('digest:trending');
    expect(digestJson).toContain('digest:stok3');
    expect(digestJson).toContain('digest:queue');

    // Verify 3-way banner style rotation B -> A -> P -> B and 3-way link mode rotation
    expect(nextBannerStyle('B')).toBe('A');
    expect(nextBannerStyle('A')).toBe('P');
    expect(nextBannerStyle('P')).toBe('B');
    expect(nextLinkMode('reply')).toBe('reply_media');
    expect(nextLinkMode('reply_media')).toBe('caption');
    expect(nextLinkMode('caption')).toBe('reply');

    // Verify /diskusi preview HTML & keyboard
    const discussionItem: QueueItem = {
      id: 99,
      telegram_user_id: 1,
      telegram_chat_id: 1,
      post_type: 'discussion',
      shopee_url: '',
      product_name: 'Diskusi: Belanja Hemat',
      original_price: null,
      promo_price: null,
      discount_percent: null,
      category: 'Belanja Hemat',
      topic_tag: 'Belanja Hemat',
      source_image_path: '',
      banner_image_path: '',
      banner_public_url: '',
      extra_image_paths: [],
      extra_image_public_urls: [],
      caption_threads: 'Barang di bawah 50rb apa yang paling kepake di rumah kalian?',
      caption_x: 'Barang di bawah 50rb apa yang paling kepake?',
      thread_replies: [],
      banner_style: 'P',
      link_mode: 'caption',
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

    const discHtml = buildDiscussionPreviewHtml(discussionItem);
    expect(discHtml).toContain('Preview Draft Diskusi #99');
    expect(discHtml).toContain('Obrolan Organik');
    const discKb = buildDiscussionKeyboard(discussionItem);
    expect(discKb.inline_keyboard.length).toBe(5);
    const discKbJson = JSON.stringify(discKb.inline_keyboard);
    expect(discKbJson).toContain('dtopic:99');
    expect(discKbJson).toContain('dlink:99');
    expect(discKbJson).toContain('dphoto:99');

    // Obrolan with optional link + 2 plain photos stays in Obrolan mode (NOT misclassified as Cerita)
    const obrolanWithLinkAndPhoto: QueueItem = {
      ...discussionItem,
      caption_style: 'variatif',
      shopee_url: 'https://s.shopee.co.id/obr',
      thread_replies: ['Btw link produknya di sini ya 👇\nhttps://s.shopee.co.id/obr'],
      banner_public_url: 'https://example.com/p1.png',
      extra_image_public_urls: ['https://example.com/p2.png'],
    };
    const obrHtml = buildDiscussionPreviewHtml(obrolanWithLinkAndPhoto);
    expect(obrHtml).toContain('Obrolan Organik');
    expect(obrHtml).toContain('🔗 Link: <b>ON</b>');
    expect(obrHtml).toContain('🖼 Foto Reply: <b>2 foto</b>');
    expect(obrHtml).toContain('🔗 Link + 🖼 2 foto polos');

    const batchHtml = buildBatchStockSummaryHtml([discussionItem], 0, 'skincare');
    expect(batchHtml).toContain('Stok Konten Selesai');
    expect(batchHtml).toContain('#99');
    const batchKb = JSON.stringify(buildBatchStockSummaryKeyboard([99, 100]).inline_keyboard);
    expect(batchKb).toContain('batchapprove:99,100');

    const spillItem: QueueItem = { ...discussionItem, caption_style: 'santai' };
    expect(buildDiscussionPreviewHtml(spillItem)).toContain('Spill Rekomendasi');

    // Verify 3-way discussion mode cycle & multi-part story thread preview
    expect(nextDiscussionMode('obrolan')).toBe('spill');
    expect(nextDiscussionMode('spill')).toBe('cerita');
    expect(nextDiscussionMode('cerita')).toBe('obrolan');

    const storyItem: QueueItem = {
      ...discussionItem,
      caption_style: 'to_the_point',
      caption_threads: 'Awalnya cuma iseng beli barang 20rb di Shopee 🧵👇',
      thread_replies: ['Bagian 2 konflik', 'Bagian 3 pelajaran', 'Bagian 4 penutup?'],
    };
    const storyHtml = buildDiscussionPreviewHtml(storyItem);
    expect(storyHtml).toContain('Cerita Bersambung (4 bagian)');
    expect(storyHtml).toContain('[1/4] Post Utama:');
    expect(storyHtml).toContain('[2/4] Reply 1:');
    expect(storyHtml).toContain('[4/4] Reply 3:');

    const storyKb = buildDiscussionKeyboard(storyItem);
    expect(JSON.stringify(storyKb.inline_keyboard)).toContain('dlink:99');
    expect(JSON.stringify(storyKb.inline_keyboard)).toContain('dphoto:99');

    // Story with photo only (no link) renders dedicated Part 5 photo closing reply
    const photoOnlyStory: QueueItem = {
      ...storyItem,
      banner_public_url: 'https://example.com/story-photo.png',
    };
    const photoOnlyStoryHtml = buildDiscussionPreviewHtml(photoOnlyStory);
    expect(photoOnlyStoryHtml).toContain('Cerita Bersambung (5 bagian)');
    expect(photoOnlyStoryHtml).toContain('[5/5] Reply Penutup (🖼 1 foto asli polos)');

    // Verify /antrean shows priority button for item #2+ and failed retry buttons
    const qItems: QueueItem[] = [
      { ...discussionItem, id: 10, status: 'queued', priority: 2 },
      { ...discussionItem, id: 11, status: 'queued', priority: 0 },
    ];
    const failedItems: QueueItem[] = [
      { ...discussionItem, id: 12, status: 'failed', last_error: 'Timeout 504' },
    ];
    const queueMsg = formatQueueListMessage(qItems, settings, 2, failedItems);
    expect(queueMsg).toContain('Smart Mix: <b>ON</b>');
    expect(queueMsg).toContain('⭐');
    expect(queueMsg).toContain('Gagal Posting (1)');
    expect(queueMsg).toContain('Timeout 504');

    const queueFullKb = JSON.stringify(buildQueueKeyboard(qItems, failedItems).inline_keyboard);
    expect(queueFullKb).not.toContain('q:up:10');
    expect(queueFullKb).toContain('q:up:11');
    expect(queueFullKb).toContain('q:edit:10');
    expect(queueFullKb).toContain('q:edit:11');
    expect(queueFullKb).toContain('q:edit:12');
    expect(queueFullKb).toContain('q:retry:12');

    // Verify reopened queue drafts display the Mode Edit Antrean hint
    const reopenedDiscHtml = buildDiscussionPreviewHtml({
      ...discussionItem,
      status: 'draft',
      queued_at: new Date().toISOString(),
    });
    expect(reopenedDiscHtml).toContain('Mode Edit Antrean');

    const reopenedProdHtml = buildDraftPreviewCaption({
      ...discussionItem,
      post_type: 'product',
      shopee_url: 'https://s.shopee.co.id/test',
      status: 'draft',
      queued_at: new Date().toISOString(),
    });
    expect(reopenedProdHtml).toContain('Mode Edit Antrean');

    // Verify /balas reply assistant HTML & keyboard
    const replyHtml = formatReplyAssistHtml({
      detectedContext: 'Tanya rekomendasi kipas mini <50rb',
      options: [
        { style: 'santai', text: 'Sama banget, kemarin juga nyari yang baterainya awet.' },
        { style: 'lucu', text: 'Cuaca sekarang emang bikin kipas mini jadi kebutuhan primer 😅' },
        { style: 'membantu', text: 'Cari yang port Type-C & minimal 2000mAh biar gak cepet habis.' },
      ],
    });
    expect(replyHtml).toContain('Asisten Balas Cepat Threads');
    expect(replyHtml).toContain('&lt;50rb');
    expect(replyHtml).toContain('<pre>Sama banget');
    const replyKb = JSON.stringify(buildReplyAssistKeyboard('abc123').inline_keyboard);
    expect(replyKb).toContain('rassist:regen:abc123');

    // Verify Morning Digest renders auto-fill summary block cleanly
    const digestHtml = formatDigestMessage([discussionItem], settings, 1, {
      enabled: true,
      needed: 1,
      created: [discussionItem],
      errors: [],
    });
    expect(digestHtml).toContain('Auto-Fill Pagi (+1 slot otomatis masuk antrean)');
    expect(digestHtml).toContain('#99 🤖');

    // Verify incoming comment card & keyboard
    const cmtHtml = formatIncomingCommentHtml({
      id: 7,
      comment_id: 'th_cmt_7',
      root_post_id: 'th_root_1',
      queue_item_id: 42,
      parent_comment_id: null,
      author_username: 'pembeli_pintar',
      comment_text: 'Spill link dong kak <3',
      comment_permalink: 'https://www.threads.net/t/abc',
      comment_timestamp: new Date().toISOString(),
      ai_draft_reply: 'Ini linknya kak 👉 https://s.shopee.co.id/abc',
      status: 'pending',
      notified_at: null,
      replied_at: null,
      reply_post_id: null,
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      queue_items: {
        product_name: 'Kipas Portable Mini',
        post_type: 'product',
        caption_style: 'variatif',
        shopee_url: 'https://s.shopee.co.id/abc',
        original_price: 80_000,
        promo_price: 45_000,
        discount_percent: 44,
        caption_threads: 'Kipas mini',
        thread_replies: [],
      },
    });
    expect(cmtHtml).toContain('Komentar Baru (#7)');
    expect(cmtHtml).toContain('🔥 TANYA LINK/HARGA');
    expect(cmtHtml).toContain('🛍️ Produk');

    const nestedCmt = {
      id: 8,
      comment_id: 'th_cmt_8',
      root_post_id: 'th_root_1',
      queue_item_id: 42,
      parent_comment_id: 'th_reply_owner',
      author_username: 'budi',
      comment_text: 'Tahan 5 jam kak!',
      comment_permalink: null,
      comment_timestamp: null,
      ai_draft_reply: 'Wah lumayan awet banget ya!',
      status: 'pending' as const,
      notified_at: null,
      replied_at: null,
      reply_post_id: null,
      last_error: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const nestedCmtHtml = formatIncomingCommentHtml(
      nestedCmt,
      { author: 'Kita (Chackout Hemat)', isOwner: true, text: 'Baterainya tahan berapa jam kak?' },
    );
    expect(nestedCmtHtml).toContain('💬 NGOBROL');
    expect(nestedCmtHtml).toContain('↩️ <i>Membalas Kita (Chackout Hemat): "Baterainya tahan berapa jam kak?"</i>');
    expect(cmtHtml).toContain('@pembeli_pintar');
    expect(cmtHtml).toContain('&lt;3');

    // Top-level comment with link in draft shows Unlink + Hide buttons
    const topLevelWithLinkKb = JSON.stringify(
      buildIncomingCommentKeyboard({
        id: 7,
        root_post_id: 'th_root_1',
        parent_comment_id: null,
        ai_draft_reply: 'Ini linknya kak https://s.shopee.co.id/abc',
      } as never).inline_keyboard,
    );
    expect(topLevelWithLinkKb).toContain('cmt:send:7');
    expect(topLevelWithLinkKb).toContain('cmt:regen:7');
    expect(topLevelWithLinkKb).toContain('cmt:edit:7');
    expect(topLevelWithLinkKb).toContain('cmt:unlink:7');
    expect(topLevelWithLinkKb).toContain('cmt:hide:7');
    expect(topLevelWithLinkKb).toContain('cmt:ignore:7');

    // Nested sub-reply without link shows + Link Produk and omits Hide (Meta only allows hiding top-level replies)
    const nestedKb = JSON.stringify(buildIncomingCommentKeyboard(nestedCmt).inline_keyboard);
    expect(nestedKb).toContain('cmt:addlink:8');
    expect(nestedKb).not.toContain('cmt:hide:8');

    // Unhide button works for undo after hiding
    expect(JSON.stringify(buildUnhideCommentKeyboard(7).inline_keyboard)).toContain('cmt:unhide:7');

    // Verify Viral Post Alert card & keyboard
    const viralAlertHtml = formatViralPostAlertHtml(
      {
        id: 55,
        queue_item_id: 99,
        platform: 'threads',
        post_type: 'discussion',
        status: 'success',
        post_id: 'th_viral_99',
        reply_id: null,
        post_url: 'https://www.threads.com/@checkouthemat/post/viral99',
        banner_style: 'B',
        link_mode: 'reply',
        caption_style: 'santai',
        use_topic_tag: false,
        error_message: null,
        metrics: { views: 155, likes: 3, replies: 14 },
        metrics_updated_at: new Date().toISOString(),
        posted_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        queue_items: { product_name: 'Spill: Peralatan Dapur Hemat' },
      },
      { views: 155, likes: 3, replies: 14 },
      settings,
    );
    expect(viralAlertHtml).toContain('Post Lagi Ramai! (#99)');
    expect(viralAlertHtml).toContain('155');
    expect(viralAlertHtml).toContain('14');
    const viralKb = JSON.stringify(
      buildViralPostAlertKeyboard({ queue_item_id: 99 } as never).inline_keyboard,
    );
    expect(viralKb).toContain('viral:link:99');
    expect(viralKb).toContain('viral:part2:99');

    const repKb = JSON.stringify(buildReportKeyboard(14).inline_keyboard);
    expect(repKb).toContain('✓ 14 Hari');
    expect(repKb).toContain('rep:30');

    // Verify text-only product preview & keyboard (no banner button, only reply/caption link toggle)
    const textOnlyProd: QueueItem = {
      ...discussionItem,
      id: 77,
      post_type: 'product',
      shopee_url: 'https://s.shopee.co.id/textonly',
      product_name: 'Kabel Data Type-C Fast Charging',
      promo_price: 25_000,
      source_image_path: '',
      banner_image_path: '',
      banner_public_url: '',
      link_mode: 'reply',
      caption_threads: 'Kabel Type-C 25rb ini awet banget dipakai setahun.',
    };
    expect(isTextOnlyProduct(textOnlyProd)).toBe(true);
    expect(buildDraftPreviewCaption(textOnlyProd)).toContain('Teks Only (Tanpa Gambar)');
    const textOnlyKb = JSON.stringify(buildDraftKeyboard(textOnlyProd).inline_keyboard);
    expect(textOnlyKb).not.toContain('banner:77');
    expect(textOnlyKb).toContain('Ke Caption');
    expect(JSON.stringify(buildPendingProductNoPhotoKeyboard().inline_keyboard)).toContain('prod:noimg');
  });
});
