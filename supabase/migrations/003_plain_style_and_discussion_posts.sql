-- Applied to Supabase project: affiliates (lmyyljbtwrpahdkaatpp)
-- Adds banner style 'P' (Polos / clean original photo without banner),
-- post_type ('product' | 'discussion') for text-only /diskusi posts,
-- and updates AI caption prompts to Threads-optimized organic styles.

alter table public.bot_settings
  drop constraint if exists bot_settings_default_banner_style_check,
  add constraint bot_settings_default_banner_style_check
    check (default_banner_style in ('A', 'B', 'P'));

alter table public.queue_items
  drop constraint if exists queue_items_banner_style_check,
  add constraint queue_items_banner_style_check
    check (banner_style in ('A', 'B', 'P'));

alter table public.post_logs
  drop constraint if exists post_logs_banner_style_check,
  add constraint post_logs_banner_style_check
    check (banner_style in ('A', 'B', 'P'));

alter table public.queue_items
  add column if not exists post_type text not null default 'product'
    check (post_type in ('product', 'discussion'));

alter table public.post_logs
  add column if not exists post_type text not null default 'product'
    check (post_type in ('product', 'discussion'));

update public.bot_settings
set caption_prompts = jsonb_build_object(
  'santai',
  'Tulis seperti curhat atau cerita natural seorang pengguna Threads Indonesia yang baru nemu barang kepake banget sehari-hari. Hindari gaya brosur/sales dan dilarang memakai kata klise seperti "yuk buruan", "promo gila", "jangan sampai kehabisan", atau "checkout sekarang". Soroti 1 masalah nyata yang terbantu oleh barang ini, sebutkan harga secara kasual jika ada, dan tutup dengan 1 pertanyaan ringan agar orang tertarik membalas komentar.',
  'to_the_point',
  'Tulis review jujur yang ringkas, jelas, dan terasa ditulis manusia (bukan katalog iklan). Langsung sebutkan 1-2 keunggulan yang paling terasa dan gambaran harganya secara natural. Tanpa basa-basi berlebihan, tanpa terkesan hard-selling, lalu akhiri dengan 1 pertanyaan singkat atau ajakan diskusi ringan.',
  'variatif',
  'Pilih secara acak 1 sudut pandang organik khas pengguna Threads Indonesia: (1) cerita singkat pengalaman pakai barang ini di keseharian, (2) opini ringan/kaget soal barang harga segini tapi kualitasnya kepake, atau (3) pertanyaan pancingan pengalaman ke audiens terkait fungsi barang ini. Bahasa santai, mengalir, tidak kaku seperti robot, hindari nada sales, dan pancing interaksi balasan.',
  'diskusi',
  'Buat 1 postingan teks pendek khas Threads Indonesia (1-3 kalimat) yang murni obrolan/pertanyaan ringan soal belanja hemat, barang kepake sehari-hari, atau kebiasaan belanja online — 0% jualan, 0% link, 0% hashtag. Pilih acak salah satu sudut pandang: (1) tanya rekomendasi crowdsourcing barang murah tapi kepake, (2) debat ringan "tim A vs tim B" soal belanja, (3) pengakuan relatable isi keranjang belanja, (4) kebiasaan/trik anti-zonk sebelum beli online, atau (5) barang kecil yang ternyata kepake tiap hari. Bahasa santai seperti teman ngobrol (jangan pakai sapaan kaku seperti "Halo sobat hemat!"), wajib ditutup 1 pertanyaan terbuka yang gampang dibalas singkat.'
)
where id = 1;
