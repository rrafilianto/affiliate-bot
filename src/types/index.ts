export type BannerStyle = 'A' | 'B' | 'P';
export type LinkMode = 'reply' | 'reply_media' | 'caption';
export type CaptionStyle = 'santai' | 'to_the_point' | 'variatif';
export type DiscussionMode = 'obrolan' | 'spill' | 'cerita';
export type PostType = 'product' | 'discussion';
export type QueueStatus = 'draft' | 'queued' | 'posting' | 'posted' | 'failed' | 'cancelled';
export type PlatformName = 'threads' | 'x';

export interface CaptionPrompts {
  santai: string;
  to_the_point: string;
  variatif: string;
  diskusi?: string;
  diskusi_spill?: string;
  diskusi_cerita?: string;
}

export interface BotSettings {
  id: number;
  timezone: string;
  digest_time: string;
  post_times: string[];
  report_time: string;
  schedule_jitter_minutes: number;
  default_banner_style: BannerStyle;
  default_link_mode: LinkMode;
  default_caption_style: CaptionStyle;
  default_use_topic_tag: boolean;
  smart_queue_mixing: boolean;
  auto_fill_morning_slots: boolean;
  comment_check_interval_hours: number;
  comment_lookback_days: number;
  viral_alert_enabled: boolean;
  viral_views_threshold: number;
  viral_replies_threshold: number;
  watermark_text: string;
  accent_color: string;
  no_discount_badge: string;
  caption_prompts: CaptionPrompts;
  reply_templates: string[];
  updated_at: string;
}

export interface QueueItem {
  id: number;
  telegram_user_id: number;
  telegram_chat_id: number;
  post_type: PostType;
  shopee_url: string;
  product_name: string;
  original_price: number | null;
  promo_price: number | null;
  discount_percent: number | null;
  category: string | null;
  topic_tag: string | null;
  source_image_path: string;
  banner_image_path: string;
  banner_public_url: string;
  extra_image_paths: string[];
  extra_image_public_urls: string[];
  caption_threads: string;
  caption_x: string;
  thread_replies: string[];
  banner_style: BannerStyle;
  link_mode: LinkMode;
  caption_style: CaptionStyle;
  use_topic_tag: boolean;
  status: QueueStatus;
  priority: number;
  queued_at: string | null;
  posted_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface PostMetrics {
  views?: number;
  likes?: number;
  replies?: number;
  reposts?: number;
  quotes?: number;
  shares?: number;
}

export interface PostLog {
  id: number;
  queue_item_id: number;
  platform: PlatformName;
  post_type: PostType;
  status: 'success' | 'failed';
  post_id: string | null;
  reply_id: string | null;
  post_url: string | null;
  banner_style: BannerStyle;
  link_mode: LinkMode;
  caption_style: CaptionStyle;
  use_topic_tag: boolean;
  error_message: string | null;
  metrics: PostMetrics;
  metrics_updated_at: string | null;
  viral_alerted_at?: string | null;
  posted_at: string;
  created_at: string;
  queue_items?: {
    product_name: string;
    banner_public_url?: string;
    post_type?: PostType;
    caption_style?: CaptionStyle;
    shopee_url?: string;
    caption_threads?: string;
    thread_replies?: string[];
  } | null;
}

export interface AppToken {
  provider: PlatformName;
  user_id: string | null;
  access_token: string;
  refresh_token: string | null;
  expires_at: string | null;
  updated_at: string;
}

export interface ExtractedProduct {
  productName: string;
  originalPrice: number | null;
  promoPrice: number | null;
  discountPercent: number | null;
  category: string | null;
  isScreenshot: boolean;
}

export interface GeneratedCaptions {
  threads: string;
  x: string;
  replies?: string[];
  topicTag: string | null;
}

export interface PublishResult {
  platform: PlatformName;
  postId: string;
  replyId?: string | null;
  postUrl?: string | null;
  publishedReplyCount?: number;
  partialWarning?: string | null;
  remainingReplies?: string[];
}

export type CommentStatus = 'pending' | 'replied' | 'ignored' | 'hidden';

export interface IncomingComment {
  id: number;
  comment_id: string;
  root_post_id: string;
  queue_item_id: number | null;
  parent_comment_id: string | null;
  author_username: string;
  comment_text: string;
  comment_permalink: string | null;
  comment_timestamp: string | null;
  ai_draft_reply: string | null;
  status: CommentStatus;
  notified_at: string | null;
  replied_at: string | null;
  reply_post_id: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  queue_items?: {
    product_name: string;
    post_type: PostType;
    caption_style: CaptionStyle;
    shopee_url: string;
    original_price: number | null;
    promo_price: number | null;
    discount_percent: number | null;
    caption_threads: string;
    thread_replies: string[];
  } | null;
}
