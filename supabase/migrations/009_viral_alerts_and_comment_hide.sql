-- Applied to Supabase project: affiliates (lmyyljbtwrpahdkaatpp)
-- Adds viral post alert settings to bot_settings, viral_alerted_at tracking to post_logs,
-- and expands incoming_comments.status to support 'hidden' replies via Threads manage_reply API.

alter table public.bot_settings
  add column if not exists viral_alert_enabled boolean not null default true,
  add column if not exists viral_views_threshold integer not null default 100
    check (viral_views_threshold between 10 and 1000000),
  add column if not exists viral_replies_threshold integer not null default 5
    check (viral_replies_threshold between 1 and 10000);

alter table public.post_logs
  add column if not exists viral_alerted_at timestamptz;

create index if not exists idx_post_logs_threads_viral_pending
  on public.post_logs (posted_at desc)
  where platform = 'threads'
    and status = 'success'
    and post_id is not null
    and viral_alerted_at is null;

alter table public.incoming_comments
  drop constraint if exists incoming_comments_status_check;

alter table public.incoming_comments
  add constraint incoming_comments_status_check
  check (status in ('pending', 'replied', 'ignored', 'hidden'));
