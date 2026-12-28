-- Applied to Supabase project: affiliates (lmyyljbtwrpahdkaatpp)
-- Adds smart_queue_mixing toggle to bot_settings (alternating product vs discussion posts)
-- and a partial index for fast lookup of the most recently posted item.

alter table public.bot_settings
  add column if not exists smart_queue_mixing boolean not null default true;

create index if not exists idx_queue_items_last_posted
  on public.queue_items (posted_at desc)
  where status = 'posted';
