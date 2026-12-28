-- Applied to Supabase project: affiliates (lmyyljbtwrpahdkaatpp)
-- Adds auto_fill_morning_slots toggle to bot_settings so the 07:30 morning digest
-- can automatically fill missing daily post slots with varied organic posts.

alter table public.bot_settings
  add column if not exists auto_fill_morning_slots boolean not null default true;
