-- Applied to Supabase project: affiliates (lmyyljbtwrpahdkaatpp)
-- Keep this file in git as a reproducible schema reference.

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.bot_settings (
  id smallint primary key default 1 check (id = 1),
  timezone text not null default 'Asia/Jakarta',
  digest_time text not null default '07:30',
  post_times text[] not null default array['08:00', '12:00', '19:30'],
  report_time text not null default '21:00',
  schedule_jitter_minutes smallint not null default 10 check (schedule_jitter_minutes between 0 and 60),
  default_banner_style text not null default 'B' check (default_banner_style in ('A', 'B')),
  default_link_mode text not null default 'reply' check (default_link_mode in ('reply', 'caption')),
  default_caption_style text not null default 'variatif' check (default_caption_style in ('santai', 'to_the_point', 'variatif')),
  default_use_topic_tag boolean not null default false,
  watermark_text text not null default '@affiliate_id',
  accent_color text not null default '#EE4D2D',
  no_discount_badge text not null default 'REKOMENDASI',
  caption_prompts jsonb not null default jsonb_build_object(
    'santai',
    'Tulis caption bahasa Indonesia yang santai, akrab seperti teman berbagi rekomendasi barang bagus di Shopee. Hindari kata klise spam seperti "yuk buruan checkout sekarang juga". Buat hook pembuka yang natural dan menarik perhatian di 1 kalimat pertama.',
    'to_the_point',
    'Tulis caption bahasa Indonesia yang ringkas, informatif, jelas, dan rapi. Langsung soroti keunggulan utama produk dan harganya (atau potongan diskon jika ada). Tanpa basa-basi berlebihan dan tanpa terkesan spam.',
    'variatif',
    'Pilih secara acak salah satu sudut pandang yang terasa organik: (1) cerita singkat kenapa barang ini kepake banget sehari-hari, (2) perbandingan harga/value yang bikin kaget, atau (3) pertanyaan ringan yang memancing interaksi. Bahasa Indonesia natural, tidak kaku, tidak seperti robot.'
  ),
  reply_templates text[] not null default array[
    'Cek detail & harganya di sini ya 👉 {link}',
    'Link Shopee-nya saya taruh sini 👇\n{link}',
    'Yang mau lihat ulasan atau langsung checkout di sini: {link}',
    'Buat yang nanya link produknya, bisa cek langsung di sini ya:\n{link}',
    'Stok & harga terbarunya bisa dicek lewat link ini 👉 {link}',
    'Simpan dulu atau cek detail lengkapnya di sini 👇\n{link}',
    'Link produknya ada di sini ya, mumpung masih ready:\n{link}',
    'Langsung cek halaman Shopee-nya di sini 👉 {link}',
    'Biar gampang nyari, link-nya saya sematkan di sini ya:\n{link}',
    'Mau lihat varian & review pembelinya? Cek di sini 👇\n{link}'
  ],
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_bot_settings_updated_at on public.bot_settings;
create trigger trg_bot_settings_updated_at
before update on public.bot_settings
for each row execute function public.set_updated_at();

insert into public.bot_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.queue_items (
  id bigint generated always as identity primary key,
  telegram_user_id bigint not null,
  telegram_chat_id bigint not null,
  shopee_url text not null,
  product_name text not null,
  original_price bigint check (original_price is null or original_price >= 0),
  promo_price bigint check (promo_price is null or promo_price >= 0),
  discount_percent smallint check (discount_percent is null or (discount_percent between 0 and 99)),
  category text,
  topic_tag text,
  source_image_path text not null,
  banner_image_path text not null,
  banner_public_url text not null,
  caption_threads text not null,
  caption_x text not null,
  banner_style text not null default 'B' check (banner_style in ('A', 'B')),
  link_mode text not null default 'reply' check (link_mode in ('reply', 'caption')),
  caption_style text not null default 'variatif' check (caption_style in ('santai', 'to_the_point', 'variatif')),
  use_topic_tag boolean not null default false,
  status text not null default 'draft' check (status in ('draft', 'queued', 'posting', 'posted', 'failed', 'cancelled')),
  priority integer not null default 0,
  queued_at timestamptz,
  posted_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_queue_items_updated_at on public.queue_items;
create trigger trg_queue_items_updated_at
before update on public.queue_items
for each row execute function public.set_updated_at();

create index if not exists idx_queue_items_next_queued
  on public.queue_items (priority desc, queued_at asc, id asc)
  where status = 'queued';

create index if not exists idx_queue_items_shopee_url
  on public.queue_items (shopee_url);

create table if not exists public.post_logs (
  id bigint generated always as identity primary key,
  queue_item_id bigint not null references public.queue_items(id) on delete cascade,
  platform text not null check (platform in ('threads', 'x')),
  status text not null check (status in ('success', 'failed')),
  post_id text,
  reply_id text,
  post_url text,
  banner_style text not null check (banner_style in ('A', 'B')),
  link_mode text not null check (link_mode in ('reply', 'caption')),
  caption_style text not null check (caption_style in ('santai', 'to_the_point', 'variatif')),
  use_topic_tag boolean not null default false,
  error_message text,
  metrics jsonb not null default '{}'::jsonb,
  metrics_updated_at timestamptz,
  posted_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists idx_post_logs_queue_item_id
  on public.post_logs (queue_item_id);

create index if not exists idx_post_logs_platform_posted_at
  on public.post_logs (platform, posted_at desc);

create table if not exists public.app_tokens (
  provider text primary key check (provider in ('threads', 'x')),
  user_id text,
  access_token text not null,
  refresh_token text,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_app_tokens_updated_at on public.app_tokens;
create trigger trg_app_tokens_updated_at
before update on public.app_tokens
for each row execute function public.set_updated_at();

alter table public.bot_settings enable row level security;
alter table public.queue_items enable row level security;
alter table public.post_logs enable row level security;
alter table public.app_tokens enable row level security;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'banners',
  'banners',
  true,
  5242880,
  array['image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Public read banners" on storage.objects;
create policy "Public read banners"
  on storage.objects for select
  to public
  using (bucket_id = 'banners');
