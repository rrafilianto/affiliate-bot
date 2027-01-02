import cron, { type ScheduledTask } from 'node-cron';
import type { Bot } from 'grammy';
import { getEnv } from '../config/env.js';
import { getSettings } from '../db/settings.repo.js';
import { publishNextFromQueue } from '../services/publish.service.js';
import { buildMorningDigestHtml, syncInsightsAndBuildReportHtml } from '../services/report.service.js';
import { autoFillMissingSlotsForToday, type AutoFillResult } from '../services/autofill.service.js';
import {
  DEFAULT_MAX_COMMENT_NOTIFS_PER_CYCLE,
  deliverPendingCommentsToTelegram,
  isWithinQuietHours,
  syncIncomingComments,
} from '../services/comments.service.js';
import { checkAndNotifyViralPosts } from '../services/viral.service.js';
import { formatCleanupSummaryHtml, runAutoCleanup } from '../services/cleanup.service.js';
import { refreshThreadsLongLivedToken } from '../publishers/threads.publisher.js';
import { getAppToken } from '../db/tokens.repo.js';
import { buildDigestKeyboard, buildReportKeyboard, escapeHtml } from '../telegram/formatters.js';

function hhmmToCron(hhmm: string): string {
  const [hourStr, minStr] = hhmm.trim().split(':');
  const hour = Number(hourStr);
  const min = Number(minStr);
  if (!Number.isInteger(hour) || !Number.isInteger(min)) {
    throw new Error(`Jam cron tidak valid: ${hhmm}`);
  }
  return `${min} ${hour} * * *`;
}

function scheduleSignature(settings: {
  timezone: string;
  digest_time: string;
  post_times: string[];
  report_time: string;
  schedule_jitter_minutes: number;
  comment_check_interval_hours?: number;
  comment_lookback_days?: number;
  viral_alert_enabled?: boolean;
  viral_views_threshold?: number;
  viral_replies_threshold?: number;
}): string {
  return JSON.stringify([
    settings.timezone,
    settings.digest_time,
    settings.post_times,
    settings.report_time,
    settings.schedule_jitter_minutes,
    settings.comment_check_interval_hours ?? 2,
    settings.comment_lookback_days ?? 7,
    settings.viral_alert_enabled !== false,
    settings.viral_views_threshold ?? 100,
    settings.viral_replies_threshold ?? 5,
  ]);
}

export class DynamicScheduler {
  private tasks: ScheduledTask[] = [];
  private watcherTask: ScheduledTask | null = null;
  private lastSignature = '';
  private pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  constructor(private readonly bot: Bot) {}

  stopAll(): void {
    for (const t of this.tasks) {
      t.stop();
    }
    this.tasks = [];

    if (this.watcherTask) {
      this.watcherTask.stop();
      this.watcherTask = null;
    }

    for (const timer of this.pendingTimers) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();
  }

  private stopScheduledJobsOnly(): void {
    for (const t of this.tasks) {
      t.stop();
    }
    this.tasks = [];

    for (const timer of this.pendingTimers) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();
  }

  async reload(): Promise<void> {
    this.stopScheduledJobsOnly();
    const env = getEnv();
    const settings = await getSettings();
    const tz = settings.timezone || 'Asia/Jakarta';
    const jitterMax = Math.max(0, settings.schedule_jitter_minutes || 0);
    this.lastSignature = scheduleSignature(settings);

    // 1. Morning digest (default 07:30): auto-fill any missing daily slots first, then send digest + buttons
    const digestTask = cron.schedule(
      hhmmToCron(settings.digest_time),
      async () => {
        try {
          let autoFill: AutoFillResult | undefined;
          try {
            autoFill = await autoFillMissingSlotsForToday();
            if (autoFill.created.length > 0) {
              console.log(
                `[cron:digest] Auto-fill menambahkan ${autoFill.created.length}/${autoFill.needed} konten organik ke antrean.`,
              );
            }
          } catch (fillErr) {
            console.error('[cron:digest:autofill] error:', fillErr);
            const msg = fillErr instanceof Error ? fillErr.message : String(fillErr);
            autoFill = { enabled: true, needed: 0, created: [], errors: [msg] };
          }

          const html = await buildMorningDigestHtml(autoFill);
          await this.bot.api.sendMessage(env.TELEGRAM_ADMIN_CHAT_ID, html, {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: buildDigestKeyboard(),
          });
        } catch (err) {
          console.error('[cron:digest] error:', err);
        }
      },
      { timezone: tz },
    );
    this.tasks.push(digestTask);

    // 2. Auto-post slots (default 08:00, 12:00, 19:30) with random jitter
    for (const slotTime of settings.post_times) {
      const postTask = cron.schedule(
        hhmmToCron(slotTime),
        () => {
          const jitterMinutes = jitterMax > 0 ? Math.floor(Math.random() * (jitterMax + 1)) : 0;
          const jitterMs = jitterMinutes * 60 * 1000;
          console.log(
            `[cron:post] Slot ${slotTime} terpicu — jitter ${jitterMinutes} menit (${tz})`,
          );

          const timer = setTimeout(async () => {
            this.pendingTimers.delete(timer);
            try {
              const label =
                jitterMinutes > 0
                  ? `Jadwal ${slotTime} (+${jitterMinutes}m)`
                  : `Jadwal ${slotTime}`;
              await publishNextFromQueue(this.bot, label);
            } catch (err) {
              console.error(`[cron:post:${slotTime}] error:`, err);
            }
          }, jitterMs);

          this.pendingTimers.add(timer);
        },
        { timezone: tz },
      );
      this.tasks.push(postTask);
    }

    // 3. Daily performance & A/B report (default 21:00)
    const reportTask = cron.schedule(
      hhmmToCron(settings.report_time),
      async () => {
        try {
          const html = await syncInsightsAndBuildReportHtml(7);
          await this.bot.api.sendMessage(env.TELEGRAM_ADMIN_CHAT_ID, html, {
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
            reply_markup: buildReportKeyboard(7),
          });
          // Reuse freshly-synced insights to catch any hot posts right away
          await checkAndNotifyViralPosts(this.bot, env.TELEGRAM_ADMIN_CHAT_ID).catch((vErr) =>
            console.warn('[cron:report:viral] error:', vErr),
          );
        } catch (err) {
          console.error('[cron:report] error:', err);
          const msg = err instanceof Error ? err.message : String(err);
          await this.bot.api
            .sendMessage(
              env.TELEGRAM_ADMIN_CHAT_ID,
              `❌ Gagal kirim laporan harian:\n<code>${escapeHtml(msg)}</code>`,
              { parse_mode: 'HTML' },
            )
            .catch(() => {});
        }
      },
      { timezone: tz },
    );
    this.tasks.push(reportTask);

    // 4. Daily Threads Long-Lived Token check + auto-refresh (<20 days) + H-7 expiry warning (03:00 daily)
    const tokenTask = cron.schedule(
      '0 3 * * *',
      async () => {
        try {
          const res = await refreshThreadsLongLivedToken();
          if (res.refreshed) {
            await this.bot.api.sendMessage(
              env.TELEGRAM_ADMIN_CHAT_ID,
              `🔑 <b>Threads Access Token berhasil di-refresh otomatis!</b>\nBerlaku sampai: <code>${escapeHtml(res.expiresAt ?? '-')}</code>`,
              { parse_mode: 'HTML' },
            );
            return;
          }
          console.log(`[cron:token] Skip refresh: ${res.reason}`);
        } catch (err) {
          console.error('[cron:token] error:', err);
          const msg = err instanceof Error ? err.message : String(err);
          const dbToken = await getAppToken('threads').catch(() => null);
          const daysLeft = dbToken?.expires_at
            ? Math.max(0, Math.ceil((new Date(dbToken.expires_at).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
            : null;
          const urgency =
            daysLeft !== null && daysLeft <= 7
              ? `\n🚨 <b>Sisa masa berlaku token: ~${daysLeft} hari!</b> Segera perbarui di Meta Dashboard.`
              : '';
          await this.bot.api
            .sendMessage(
              env.TELEGRAM_ADMIN_CHAT_ID,
              `⚠️ <b>Gagal auto-refresh Threads Token!</b>${urgency}\n<code>${escapeHtml(msg)}</code>`,
              { parse_mode: 'HTML' },
            )
            .catch(() => {});
        }
      },
      { timezone: tz },
    );
    this.tasks.push(tokenTask);

    // 5. Weekly auto-cleanup for hanging drafts (>24h) & old posted Storage PNGs (>14d) (every Sunday 03:30)
    const cleanupTask = cron.schedule(
      '30 3 * * 0',
      async () => {
        try {
          const result = await runAutoCleanup();
          const hasActivity =
            result.deletedDrafts > 0 ||
            result.cleanedCompletedItems > 0 ||
            result.errors.length > 0;
          if (hasActivity) {
            await this.bot.api.sendMessage(
              env.TELEGRAM_ADMIN_CHAT_ID,
              formatCleanupSummaryHtml(result, 'Jadwal Mingguan'),
              { parse_mode: 'HTML' },
            );
          } else {
            console.log('[cron:cleanup] Storage & draft sudah bersih.');
          }
        } catch (err) {
          console.error('[cron:cleanup] error:', err);
        }
      },
      { timezone: tz },
    );
    this.tasks.push(cleanupTask);

    // 5b. Incoming Threads comments monitor + Viral Post Alert (every N hours, skipping quiet hours 23:00-06:59)
    const commentInterval = settings.comment_check_interval_hours ?? 2;
    const viralEnabled = settings.viral_alert_enabled !== false;
    if (commentInterval > 0 && env.ENABLE_THREADS) {
      const commentTask = cron.schedule(
        `0 */${commentInterval} * * *`,
        async () => {
          if (isWithinQuietHours(new Date(), tz, 23, 7)) {
            console.log(`[cron:comments] Jam tenang (23:00–07:00 ${tz}), skip cek komentar & post ramai.`);
            return;
          }
          try {
            const syncRes = await syncIncomingComments();
            const delivRes = await deliverPendingCommentsToTelegram(
              this.bot,
              env.TELEGRAM_ADMIN_CHAT_ID,
              {
                maxBatch: DEFAULT_MAX_COMMENT_NOTIFS_PER_CYCLE,
                includeAlreadyNotified: false,
              },
            );
            if (syncRes.newCommentsInserted > 0 || delivRes.sentCount > 0) {
              console.log(
                `[cron:comments] Scan ${syncRes.scannedPosts} post: +${syncRes.newCommentsInserted} baru, kirim ${delivRes.sentCount} notif (sisa ${delivRes.remainingUnnotified}).`,
              );
            }
          } catch (err) {
            console.error('[cron:comments] error:', err);
          }

          if (viralEnabled) {
            try {
              const viralRes = await checkAndNotifyViralPosts(this.bot, env.TELEGRAM_ADMIN_CHAT_ID);
              if (viralRes.alertedCount > 0) {
                console.log(
                  `[cron:viral] Cek ${viralRes.checkedPosts} post: kirim ${viralRes.alertedCount} notif post ramai (${viralRes.alertedQueueItemIds.map((i) => `#${i}`).join(', ')}).`,
                );
              }
            } catch (err) {
              console.error('[cron:viral] error:', err);
            }
          }
        },
        { timezone: tz },
      );
      this.tasks.push(commentTask);
    } else if (viralEnabled && env.ENABLE_THREADS) {
      // If comment auto-check is OFF but Viral Alert is ON, still check hot posts every 3 hours (outside quiet hours)
      const viralOnlyTask = cron.schedule(
        '0 */3 * * *',
        async () => {
          if (isWithinQuietHours(new Date(), tz, 23, 7)) return;
          try {
            const viralRes = await checkAndNotifyViralPosts(this.bot, env.TELEGRAM_ADMIN_CHAT_ID);
            if (viralRes.alertedCount > 0) {
              console.log(
                `[cron:viral] Cek ${viralRes.checkedPosts} post: kirim ${viralRes.alertedCount} notif post ramai.`,
              );
            }
          } catch (err) {
            console.error('[cron:viral] error:', err);
          }
        },
        { timezone: tz },
      );
      this.tasks.push(viralOnlyTask);
    }

    // 6. Watch for direct Supabase Table Editor changes to schedule/timezone every 5 minutes
    if (!this.watcherTask) {
      this.watcherTask = cron.schedule('*/5 * * * *', async () => {
        try {
          const latest = await getSettings();
          const sig = scheduleSignature(latest);
          if (sig !== this.lastSignature) {
            console.log('[scheduler] Perubahan jadwal terdeteksi di Supabase, reload cron…');
            await this.reload();
          }
        } catch (err) {
          console.warn('[scheduler:watcher] Gagal cek perubahan bot_settings:', err);
        }
      });
    }

    console.log(
      `[scheduler] Aktif (${tz}): digest=${settings.digest_time}, posts=[${settings.post_times.join(', ')}] (jitter 0-${jitterMax}m), report=${settings.report_time}, comments=${commentInterval > 0 ? `tiap ${commentInterval}j (${settings.comment_lookback_days ?? 7}h)` : 'OFF'}`,
    );
  }
}
