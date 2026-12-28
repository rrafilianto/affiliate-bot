-- Applied to Supabase project: affiliates (lmyyljbtwrpahdkaatpp)
-- Adds thread_replies text[] to queue_items for multi-part story threads (Utas)
-- and seeds the diskusi_cerita prompt in bot_settings.caption_prompts.

alter table public.queue_items
  add column if not exists thread_replies text[] not null default '{}';

update public.bot_settings
set caption_prompts = caption_prompts || jsonb_build_object(
  'diskusi_cerita',
  'Buat cerita bersambung (utas / thread) 4 bagian khas Threads Indonesia yang sangat menarik, relatable, emosional atau lucu, dan berpotensi viral/banyak direpost tentang pengalaman belanja online, trik hemat nyata, atau pelajaran menghadapi barang murah vs mahal. Struktur wajib 4 bagian: (1) Hook pembuka yang bikin penasaran & stop scroll, diakhiri ajakan baca lanjut di bawah (🧵👇), (2) Konflik/kejadian nyata yang bikin pembaca merasa relate banget, (3) Titik balik atau 2-3 pelajaran praktis yang langsung berguna & layak di-save, (4) Penutup hangat + 1 pertanyaan terbuka agar pembaca ikut curhat pengalaman mereka di komentar. Bahasa santai seperti cerita ke teman, 0% jualan, 0% link, 0% hashtag.'
)
where id = 1;
