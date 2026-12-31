import { getEnv } from './config/env.js';
import { getSettings } from './db/settings.repo.js';
import { resetStalePostingItems } from './db/queue.repo.js';
import { createTelegramBot } from './telegram/bot.js';
import { DynamicScheduler } from './scheduler/cron.js';

async function main(): Promise<void> {
  const env = getEnv();
  console.log('[startup] Memeriksa koneksi Supabase & memuat bot_settings…');
  const settings = await getSettings();
  console.log(
    `[startup] Supabase OK! Timezone=${settings.timezone}, Threads=${env.ENABLE_THREADS}, X=${env.ENABLE_X}`,
  );

  const recovered = await resetStalePostingItems(5);
  if (recovered > 0) {
    console.warn(`[startup] Memulihkan ${recovered} item yang terjebak di status "posting" menjadi "failed".`);
  }

  let scheduler: DynamicScheduler | null = null;
  const bot = createTelegramBot(async () => {
    if (scheduler) {
      await scheduler.reload();
    }
  });

  // Register Telegram slash command menu for convenient mobile autocomplete
  await bot.api
    .setMyCommands([
      { command: 'help', description: 'Panduan penggunaan & daftar perintah' },
      { command: 'format', description: 'Salin template format kirim produk' },
      { command: 'trending', description: 'Riset produk viral (YouTube & Google Trends)' },
      { command: 'diskusi', description: 'Buat post diskusi, spill, atau utas cerita' },
      { command: 'stok', description: 'Buat 3-6 draft organik sekaligus (/stok 3)' },
      { command: 'balas', description: 'Asisten balas cepat post Threads (teks/SS)' },
      { command: 'komen', description: 'Scan & balas komentar masuk Threads' },
      { command: 'antrean', description: 'Lihat daftar antrean aktif & item gagal' },
      { command: 'postnow', description: 'Posting 1 item teratas sekarang' },
      { command: 'report', description: 'Laporan performa & perbandingan A/B' },
      { command: 'test', description: 'Tes AI 9Router & akses Threads API' },
      { command: 'cleanup', description: 'Bersihkan draft & file Storage lama' },
      { command: 'setting', description: 'Lihat & ubah pengaturan dinamis' },
      { command: 'hapus', description: 'Hapus item antrean (/hapus <id>)' },
    ])
    .catch((err) => console.warn('[startup] setMyCommands gagal:', err));

  scheduler = new DynamicScheduler(bot);
  await scheduler.reload();

  const shutdown = (signal: string) => {
    console.log(`[shutdown] Menerima ${signal}, menghentikan bot & scheduler…`);
    scheduler?.stopAll();
    void bot.stop();
    process.exit(0);
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  console.log('[startup] Telegram Bot mulai mendengarkan pesan (long polling)…');
  await bot.start();
}

main().catch((err) => {
  console.error('[fatal] Bot gagal dijalankan:', err);
  process.exit(1);
});
