import { getSettings } from '../db/settings.repo.js';
import { countQueuedItems } from '../db/queue.repo.js';
import { testNineRouterAI, type NineRouterTestResult } from './ai.service.js';
import { testThreadsAccess, type ThreadsAccessTestResult } from '../publishers/threads.publisher.js';
import { escapeHtml } from '../telegram/formatters.js';

export type DiagnosticScope = 'all' | 'ai' | 'threads';

export interface SupabaseTestResult {
  ok: boolean;
  latencyMs: number;
  timezone?: string;
  queuedCount?: number;
  error?: string;
}

export interface DiagnosticsResult {
  scope: DiagnosticScope;
  supabase?: SupabaseTestResult;
  ai?: NineRouterTestResult;
  threads?: ThreadsAccessTestResult;
}

async function testSupabaseConnection(): Promise<SupabaseTestResult> {
  const start = Date.now();
  try {
    const [settings, queuedCount] = await Promise.all([getSettings(), countQueuedItems()]);
    return {
      ok: true,
      latencyMs: Date.now() - start,
      timezone: settings.timezone,
      queuedCount,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function runDiagnostics(scope: DiagnosticScope = 'all'): Promise<DiagnosticsResult> {
  const [supabase, ai, threads] = await Promise.all([
    scope === 'all' ? testSupabaseConnection() : Promise.resolve(undefined),
    scope === 'all' || scope === 'ai' ? testNineRouterAI() : Promise.resolve(undefined),
    scope === 'all' || scope === 'threads' ? testThreadsAccess() : Promise.resolve(undefined),
  ]);

  return { scope, supabase, ai, threads };
}

export function formatDiagnosticsHtml(res: DiagnosticsResult): string {
  const titleMap: Record<DiagnosticScope, string> = {
    all: '🩺 <b>Hasil Test Koneksi Bot</b>',
    ai: '🧠 <b>Hasil Test AI 9Router</b>',
    threads: '🧵 <b>Hasil Test Akses Threads API</b>',
  };

  const lines: string[] = [titleMap[res.scope]];

  if (res.supabase) {
    lines.push('');
    lines.push('<b>🗄 Supabase:</b>');
    if (res.supabase.ok) {
      lines.push(
        `• ✅ Terhubung (${res.supabase.latencyMs}ms) | TZ: <b>${escapeHtml(res.supabase.timezone ?? '-')}</b> | Antrean: <b>${res.supabase.queuedCount ?? 0}</b>`,
      );
    } else {
      lines.push(`• ❌ Gagal: <code>${escapeHtml((res.supabase.error ?? 'unknown').slice(0, 180))}</code>`);
    }
  }

  if (res.ai) {
    lines.push('');
    lines.push(`<b>🧠 AI 9Router</b> (<code>${escapeHtml(res.ai.baseUrl)}</code>):`);
    if (res.ai.caption.ok) {
      lines.push(
        `• ✅ Caption (<code>${escapeHtml(res.ai.caption.model)}</code>): OK (${res.ai.caption.latencyMs}ms) → "${escapeHtml(res.ai.caption.reply ?? 'OK')}"`,
      );
    } else {
      lines.push(
        `• ❌ Caption (<code>${escapeHtml(res.ai.caption.model)}</code>): <code>${escapeHtml((res.ai.caption.error ?? 'unknown').slice(0, 180))}</code>`,
      );
    }

    if (res.ai.vision.ok) {
      lines.push(
        `• ✅ Vision (<code>${escapeHtml(res.ai.vision.model)}</code>): OK (${res.ai.vision.latencyMs}ms) → "${escapeHtml(res.ai.vision.reply ?? 'OK')}"`,
      );
    } else {
      lines.push(
        `• ❌ Vision (<code>${escapeHtml(res.ai.vision.model)}</code>): <code>${escapeHtml((res.ai.vision.error ?? 'unknown').slice(0, 180))}</code>`,
      );
    }
  }

  if (res.threads) {
    lines.push('');
    lines.push('<b>🧵 Threads API:</b>');
    if (!res.threads.enabled) {
      lines.push('• ⏸️ Nonaktif (<code>ENABLE_THREADS=false</code> di .env)');
    } else if (res.threads.ok) {
      const userLabel = res.threads.username
        ? `@${escapeHtml(res.threads.username)} (<code>${escapeHtml(res.threads.userId ?? '')}</code>)`
        : `ID <code>${escapeHtml(res.threads.userId ?? '-')}</code>`;
      const expiryLabel =
        res.threads.tokenDaysLeft !== null && res.threads.tokenDaysLeft !== undefined
          ? ` | Sisa token: ~<b>${res.threads.tokenDaysLeft} hari</b>`
          : '';
      lines.push(`• ✅ Login: ${userLabel} (${res.threads.latencyMs}ms)${expiryLabel}`);

      if (res.threads.publishPermissionOk) {
        const postQ =
          res.threads.postQuotaUsed !== undefined && res.threads.postQuotaTotal !== undefined
            ? `Post ${res.threads.postQuotaUsed}/${res.threads.postQuotaTotal}`
            : 'OK';
        const replyQ =
          res.threads.replyQuotaUsed !== undefined && res.threads.replyQuotaTotal !== undefined
            ? ` | Reply ${res.threads.replyQuotaUsed}/${res.threads.replyQuotaTotal}`
            : '';
        lines.push(`• ✅ Izin Publish: <b>Aktif</b> (Kuota 24j: ${postQ}${replyQ})`);
      } else {
        lines.push('• ⚠️ Izin Publish (<code>threads_content_publish</code>): <b>Perlu dicek</b>');
      }

      lines.push(
        res.threads.insightsPermissionOk
          ? '• ✅ Izin Insights (<code>threads_manage_insights</code>): <b>Aktif</b>'
          : '• ⚠️ Izin Insights (<code>threads_manage_insights</code>): <b>Perlu dicek</b>',
      );

      if (res.threads.readRepliesPermissionOk !== undefined) {
        lines.push(
          res.threads.readRepliesPermissionOk
            ? '• ✅ Izin Baca Komentar (<code>threads_read_replies</code>): <b>Aktif</b>'
            : '• ⚠️ Izin Baca Komentar (<code>threads_read_replies</code>): <b>Perlu dicek</b>',
        );
      }
    } else {
      lines.push(
        `• ❌ Gagal (${res.threads.latencyMs}ms): <code>${escapeHtml((res.threads.error ?? 'unknown').slice(0, 220))}</code>`,
      );
    }

    if (res.threads.warnings.length > 0 && res.threads.enabled) {
      for (const w of res.threads.warnings.slice(0, 2)) {
        lines.push(`• ⚠️ <code>${escapeHtml(w.slice(0, 180))}</code>`);
      }
    }
  }

  return lines.join('\n');
}

