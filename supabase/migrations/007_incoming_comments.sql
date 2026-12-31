-- Applied to Supabase project: affiliates (lmyyljbtwrpahdkaatpp)
-- Adds comment monitoring settings to bot_settings and creates incoming_comments
-- table to track Threads replies and semi-automated AI reply drafts without duplicates.

alter table public.bot_settings
  add column if not exists comment_check_interval_hours smallint not null default 2
    check (comment_check_interval_hours in (0, 2, 3, 6)),
  add column if not exists comment_lookback_days smallint not null default 7
    check (comment_lookback_days between 1 and 30);

create table if not exists public.incoming_comments (
  id bigint generated always as identity primary key,
  comment_id text not null unique,
  root_post_id text not null,
  queue_item_id bigint references public.queue_items(id) on delete set null,
  parent_comment_id text,
  author_username text not null default '',
  comment_text text not null default '',
  comment_permalink text,
  comment_timestamp timestamptz,
  ai_draft_reply text,
  status text not null default 'pending' check (status in ('pending', 'replied', 'ignored')),
  notified_at timestamptz,
  replied_at timestamptz,
  reply_post_id text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_incoming_comments_updated_at on public.incoming_comments;
create trigger trg_incoming_comments_updated_at
before update on public.incoming_comments
for each row execute function public.set_updated_at();

create index if not exists idx_incoming_comments_pending_unnotified
  on public.incoming_comments (comment_timestamp asc, id asc)
  where status = 'pending' and notified_at is null;

create index if not exists idx_incoming_comments_pending
  on public.incoming_comments (id asc)
  where status = 'pending';

create index if not exists idx_incoming_comments_root_post_id
  on public.incoming_comments (root_post_id);

alter table public.incoming_comments enable row level security;
