import { describe, expect, it } from 'vitest';
import { formatDiagnosticsHtml, type DiagnosticsResult } from './diagnostics.service.js';

describe('diagnostics.service', () => {
  it('formats complete passing diagnostics report cleanly in HTML', () => {
    const res: DiagnosticsResult = {
      scope: 'all',
      supabase: { ok: true, latencyMs: 120, timezone: 'Asia/Jakarta', queuedCount: 4 },
      ai: {
        baseUrl: 'http://127.0.0.1:20128/v1',
        caption: { ok: true, model: 'gemini-2.5-flash', latencyMs: 410, reply: 'OK' },
        vision: { ok: true, model: 'gemini-2.5-flash', latencyMs: 650, reply: 'Oranye' },
      },
      threads: {
        enabled: true,
        ok: true,
        latencyMs: 280,
        userId: '123456789',
        username: 'radardiskon_id',
        tokenDaysLeft: 58,
        publishPermissionOk: true,
        postQuotaUsed: 1,
        postQuotaTotal: 250,
        replyQuotaUsed: 1,
        replyQuotaTotal: 1000,
        insightsPermissionOk: true,
        readRepliesPermissionOk: true,
        warnings: [],
      },
      youtube: {
        configured: true,
        ok: true,
        latencyMs: 190,
        sampleTitle: 'Review Kipas Mini Portable Viral',
      },
      googleTrends: {
        ok: true,
        latencyMs: 140,
        itemCount: 10,
        topTrend: 'Sunscreen Spray (50K+)',
      },
    };

    const html = formatDiagnosticsHtml(res);
    expect(html).toContain('Terhubung (120ms)');
    expect(html).toContain('@radardiskon_id');
    expect(html).toContain('Post 1/250 | Reply 1/1000');
    expect(html).toContain('threads_read_replies');
    expect(html).toContain('YouTube Data API v3: OK (190ms)');
    expect(html).toContain('Google Trends ID: OK (140ms, 10 tren)');
    expect(html).toContain('Oranye');
    expect(html).not.toContain('9Router');
  });

  it('escapes HTML characters in error responses safely', () => {
    const res: DiagnosticsResult = {
      scope: 'ai',
      ai: {
        baseUrl: 'http://127.0.0.1:20128/v1',
        caption: { ok: false, model: 'test-model', latencyMs: 50, error: '<Connection refused & timeout>' },
        vision: { ok: true, model: 'test-vision', latencyMs: 200, reply: 'Orange' },
      },
    };

    const html = formatDiagnosticsHtml(res);
    expect(html).toContain('&lt;Connection refused &amp; timeout&gt;');
    expect(html).not.toContain('<Connection');
  });
});

