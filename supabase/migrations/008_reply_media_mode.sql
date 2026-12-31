-- Applied to Supabase project: affiliates (lmyyljbtwrpahdkaatpp)
-- Adds 'reply_media' link_mode option (Main Post = Text Only, Reply 1 = Photo/Carousel + Shopee Link)
-- across bot_settings, queue_items, and post_logs for A/B/C testing.

alter table public.bot_settings
  drop constraint if exists bot_settings_default_link_mode_check,
  add constraint bot_settings_default_link_mode_check
    check (default_link_mode in ('reply', 'reply_media', 'caption'));

alter table public.queue_items
  drop constraint if exists queue_items_link_mode_check,
  add constraint queue_items_link_mode_check
    check (link_mode in ('reply', 'reply_media', 'caption'));

alter table public.post_logs
  drop constraint if exists post_logs_link_mode_check,
  add constraint post_logs_link_mode_check
    check (link_mode in ('reply', 'reply_media', 'caption'));
