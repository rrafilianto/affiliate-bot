-- Applied to Supabase project: affiliates (lmyyljbtwrpahdkaatpp)
-- Adds multi-image carousel support (Slide 2..N original product photos)

alter table public.queue_items
  add column if not exists extra_image_paths text[] not null default '{}',
  add column if not exists extra_image_public_urls text[] not null default '{}';
