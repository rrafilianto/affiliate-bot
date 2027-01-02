import { getEnv } from '../config/env.js';
import { getAppToken, upsertAppToken } from '../db/tokens.repo.js';
import { pickRandomReplyText } from '../db/settings.repo.js';
import { sanitizeThreadsTopicTag } from '../services/ai.service.js';
import { withTransientRetry } from '../utils/retry.js';
import type { BotSettings, PostMetrics, PublishResult, QueueItem } from '../types/index.js';
import type { SocialPublisher } from './publisher.interface.js';

const THREADS_ROOT_BASE = 'https://graph.threads.net';
const THREADS_API_BASE = `${THREADS_ROOT_BASE}/v1.0`;

interface ThreadsErrorPayload {
  error?: {
    message?: string;
    type?: string;
    code?: number;
    error_subcode?: number;
  };
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function threadsFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Threads API HTTP ${res.status}: ${text.slice(0, 300)}`);
  }

  if (!res.ok) {
    const errPayload = json as ThreadsErrorPayload;
    const msg = errPayload.error?.message ?? text.slice(0, 300);
    throw new Error(`Threads API error (${res.status}): ${msg}`);
  }
  return json as T;
}

/**
 * Resolves the active Threads access token and user ID from Supabase app_tokens,
 * falling back to .env THREADS_ACCESS_TOKEN (and seeding app_tokens on first use).
 */
export async function resolveThreadsCredentials(): Promise<{
  accessToken: string;
  userId: string;
  expiresAt: string | null;
}> {
  const env = getEnv();
  const dbToken = await getAppToken('threads');

  const dbTokenExpired =
    Boolean(dbToken?.expires_at) && new Date(dbToken!.expires_at!).getTime() <= Date.now();
  const useFreshEnvOverride =
    dbTokenExpired && Boolean(env.THREADS_ACCESS_TOKEN) && env.THREADS_ACCESS_TOKEN !== dbToken?.access_token;

  const accessToken = useFreshEnvOverride
    ? env.THREADS_ACCESS_TOKEN
    : dbToken?.access_token || env.THREADS_ACCESS_TOKEN;
  let userId = dbToken?.user_id || env.THREADS_USER_ID || '';
  const expiresAt = useFreshEnvOverride ? null : (dbToken?.expires_at ?? null);

  if (!accessToken) {
    throw new Error(
      'THREADS_ACCESS_TOKEN belum diisi di .env maupun di Supabase app_tokens. Ikuti panduan setup Threads API di README.md.',
    );
  }

  if (!userId) {
    const meUrl = new URL(`${THREADS_API_BASE}/me`);
    meUrl.searchParams.set('fields', 'id,username');
    meUrl.searchParams.set('access_token', accessToken);
    const me = await threadsFetch<{ id: string; username?: string }>(meUrl.toString());
    userId = me.id;
  }

  // Persist initial or updated env token into app_tokens
  if (!dbToken || useFreshEnvOverride) {
    const defaultExpiry = new Date(Date.now() + 55 * 24 * 60 * 60 * 1000).toISOString();
    await upsertAppToken({
      provider: 'threads',
      user_id: userId,
      access_token: accessToken,
      expires_at: defaultExpiry,
    });
  }

  return { accessToken, userId, expiresAt };
}

/**
 * Refreshes the Threads Long-Lived Access Token (valid 60 days) and stores it in Supabase.
 */
export async function refreshThreadsLongLivedToken(): Promise<{
  refreshed: boolean;
  expiresAt?: string;
  reason?: string;
}> {
  const env = getEnv();
  if (!env.ENABLE_THREADS) {
    return { refreshed: false, reason: 'Threads disabled' };
  }

  const dbToken = await getAppToken('threads');
  const currentToken = dbToken?.access_token || env.THREADS_ACCESS_TOKEN;
  if (!currentToken) {
    return { refreshed: false, reason: 'Token Threads belum tersedia' };
  }

  // Only refresh if expiring within 20 days (or expires_at unknown)
  if (dbToken?.expires_at) {
    const msLeft = new Date(dbToken.expires_at).getTime() - Date.now();
    const daysLeft = msLeft / (1000 * 60 * 60 * 24);
    if (daysLeft > 20) {
      return { refreshed: false, reason: `Masih berlaku ${Math.floor(daysLeft)} hari` };
    }
  }

  const refreshUrl = new URL(`${THREADS_ROOT_BASE}/refresh_access_token`);
  refreshUrl.searchParams.set('grant_type', 'th_refresh_token');
  refreshUrl.searchParams.set('access_token', currentToken);

  const data = await threadsFetch<{
    access_token: string;
    token_type: string;
    expires_in: number;
  }>(refreshUrl.toString());

  const newExpiresAt = new Date(Date.now() + data.expires_in * 1000).toISOString();

  await upsertAppToken({
    provider: 'threads',
    user_id: dbToken?.user_id || env.THREADS_USER_ID || null,
    access_token: data.access_token,
    expires_at: newExpiresAt,
  });

  return { refreshed: true, expiresAt: newExpiresAt };
}

async function waitForContainerReady(containerId: string, accessToken: string): Promise<void> {
  for (let attempt = 0; attempt < 15; attempt++) {
    const statusUrl = new URL(`${THREADS_API_BASE}/${containerId}`);
    statusUrl.searchParams.set('fields', 'status,error_message');
    statusUrl.searchParams.set('access_token', accessToken);

    const statusRes = await threadsFetch<{
      status?: 'IN_PROGRESS' | 'FINISHED' | 'PUBLISHED' | 'ERROR' | 'EXPIRED';
      error_message?: string;
    }>(statusUrl.toString());

    if (statusRes.status === 'FINISHED' || statusRes.status === 'PUBLISHED') {
      return;
    }
    if (statusRes.status === 'ERROR' || statusRes.status === 'EXPIRED') {
      throw new Error(
        `Threads media container gagal (${statusRes.status}): ${statusRes.error_message ?? 'unknown'}`,
      );
    }
    await sleep(2000);
  }
  throw new Error('Timeout menunggu Threads media container siap dipublish');
}

async function publishContainer(
  userId: string,
  creationId: string,
  accessToken: string,
): Promise<string> {
  const body = new URLSearchParams({
    creation_id: creationId,
    access_token: accessToken,
  });
  const res = await threadsFetch<{ id: string }>(
    `${THREADS_API_BASE}/${userId}/threads_publish`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    },
  );
  return res.id;
}

export async function fetchThreadsPostInsights(postId: string): Promise<PostMetrics> {
  const { accessToken } = await resolveThreadsCredentials();
  const url = new URL(`${THREADS_API_BASE}/${postId}/insights`);
  url.searchParams.set('metric', 'views,likes,replies,reposts,quotes,shares');
  url.searchParams.set('access_token', accessToken);

  const res = await threadsFetch<{
    data: Array<{
      name: string;
      values?: Array<{ value?: number }>;
    }>;
  }>(url.toString());

  const metrics: PostMetrics = {};
  for (const entry of res.data ?? []) {
    const value = entry.values?.[0]?.value;
    if (typeof value === 'number') {
      if (entry.name === 'views') metrics.views = value;
      else if (entry.name === 'likes') metrics.likes = value;
      else if (entry.name === 'replies') metrics.replies = value;
      else if (entry.name === 'reposts') metrics.reposts = value;
      else if (entry.name === 'quotes') metrics.quotes = value;
      else if (entry.name === 'shares') metrics.shares = value;
    }
  }
  return metrics;
}

export class ThreadsPublisher implements SocialPublisher {
  readonly platform = 'threads' as const;

  isEnabled(): boolean {
    const env = getEnv();
    return env.ENABLE_THREADS;
  }

  async publish(item: QueueItem, settings: BotSettings): Promise<PublishResult> {
    const { accessToken, userId } = await resolveThreadsCredentials();

    const isDiscussion = item.post_type === 'discussion';
    const mediaInReply = !isDiscussion && item.link_mode === 'reply_media';
    const safeTopicTag = item.use_topic_tag ? sanitizeThreadsTopicTag(item.topic_tag) : null;
    const allImageUrls = [item.banner_public_url, ...(item.extra_image_public_urls ?? [])]
      .filter((u) => Boolean(u && u.trim()))
      .slice(0, 20);
    const mainImageUrls = isDiscussion || mediaInReply ? [] : allImageUrls;
    const replyImageUrls = isDiscussion || mediaInReply ? allImageUrls : [];

    let mainContainerId: string;

    if (mainImageUrls.length === 0) {
      // Text-only post (/diskusi organic post OR product post with link_mode === 'reply_media')
      const textParams = new URLSearchParams({
        media_type: 'TEXT',
        text: item.caption_threads,
        access_token: accessToken,
      });
      if (safeTopicTag) {
        textParams.set('topic_tag', safeTopicTag);
      }

      const createRes = await threadsFetch<{ id: string }>(
        `${THREADS_API_BASE}/${userId}/threads`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: textParams.toString(),
        },
      );
      await waitForContainerReady(createRes.id, accessToken);
      mainContainerId = createRes.id;
    } else if (mainImageUrls.length >= 2) {
      // 3-step CAROUSEL flow (2..20 images)
      // Step 1: Create individual child containers with is_carousel_item=true
      const childIds: string[] = [];
      for (const imgUrl of mainImageUrls) {
        const childParams = new URLSearchParams({
          media_type: 'IMAGE',
          image_url: imgUrl,
          is_carousel_item: 'true',
          access_token: accessToken,
        });
        const childRes = await threadsFetch<{ id: string }>(
          `${THREADS_API_BASE}/${userId}/threads`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: childParams.toString(),
          },
        );
        await waitForContainerReady(childRes.id, accessToken);
        childIds.push(childRes.id);
      }

      // Step 2: Create parent CAROUSEL container referencing children
      const parentParams = new URLSearchParams({
        media_type: 'CAROUSEL',
        children: childIds.join(','),
        text: item.caption_threads,
        access_token: accessToken,
      });
      if (safeTopicTag) {
        parentParams.set('topic_tag', safeTopicTag);
      }

      const parentRes = await threadsFetch<{ id: string }>(
        `${THREADS_API_BASE}/${userId}/threads`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: parentParams.toString(),
        },
      );
      await waitForContainerReady(parentRes.id, accessToken);
      mainContainerId = parentRes.id;
    } else {
      // 2-step single IMAGE flow
      const params = new URLSearchParams({
        media_type: 'IMAGE',
        image_url: mainImageUrls[0],
        text: item.caption_threads,
        access_token: accessToken,
      });
      if (safeTopicTag) {
        params.set('topic_tag', safeTopicTag);
      }

      const createRes = await threadsFetch<{ id: string }>(
        `${THREADS_API_BASE}/${userId}/threads`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
        },
      );
      await waitForContainerReady(createRes.id, accessToken);
      mainContainerId = createRes.id;
    }

    // 3. Publish main post (single IMAGE or CAROUSEL)
    const postId = await publishContainer(userId, mainContainerId, accessToken);

    // Fetch permalink if available
    let postUrl: string | null = null;
    try {
      const linkUrl = new URL(`${THREADS_API_BASE}/${postId}`);
      linkUrl.searchParams.set('fields', 'permalink');
      linkUrl.searchParams.set('access_token', accessToken);
      const linkRes = await threadsFetch<{ permalink?: string }>(linkUrl.toString());
      postUrl = linkRes.permalink ?? null;
    } catch {
      // Non-fatal
    }

    // 4. Replies:
    //    - If discussion story thread (thread_replies), chain replies sequentially (Post 1 -> Reply 2 -> Reply 3 -> ...)
    //    - Else if product post with link_mode === 'reply', post Shopee affiliate link as first reply
    //    Important: Once main postId is published, NEVER throw on reply failure (prevents duplicate repost on retry).
    let replyId: string | null = null;
    let publishedReplyCount = 0;
    let partialWarning: string | null = null;
    let remainingReplies: string[] = [];

    const publishSingleReply = async (
      replyText: string,
      parentId: string,
      imageUrls: string[] = [],
    ): Promise<string> => {
      return withTransientRetry(
        async () => {
          let containerId: string;

          if (imageUrls.length >= 2) {
            // Carousel reply: create child item containers then parent CAROUSEL container with reply_to_id
            const childIds: string[] = [];
            for (const imgUrl of imageUrls) {
              const childParams = new URLSearchParams({
                media_type: 'IMAGE',
                image_url: imgUrl,
                is_carousel_item: 'true',
                access_token: accessToken,
              });
              const childRes = await threadsFetch<{ id: string }>(
                `${THREADS_API_BASE}/${userId}/threads`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                  body: childParams.toString(),
                },
              );
              await waitForContainerReady(childRes.id, accessToken);
              childIds.push(childRes.id);
            }

            const parentParams = new URLSearchParams({
              media_type: 'CAROUSEL',
              children: childIds.join(','),
              reply_to_id: parentId,
              access_token: accessToken,
            });
            if (replyText) {
              parentParams.set('text', replyText);
            }
            const parentRes = await threadsFetch<{ id: string }>(
              `${THREADS_API_BASE}/${userId}/threads`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: parentParams.toString(),
              },
            );
            await waitForContainerReady(parentRes.id, accessToken);
            containerId = parentRes.id;
          } else if (imageUrls.length === 1) {
            // Single IMAGE reply
            const imgParams = new URLSearchParams({
              media_type: 'IMAGE',
              image_url: imageUrls[0],
              reply_to_id: parentId,
              access_token: accessToken,
            });
            if (replyText) {
              imgParams.set('text', replyText);
            }
            const imgRes = await threadsFetch<{ id: string }>(
              `${THREADS_API_BASE}/${userId}/threads`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: imgParams.toString(),
              },
            );
            await waitForContainerReady(imgRes.id, accessToken);
            containerId = imgRes.id;
          } else {
            // TEXT reply
            const replyParams = new URLSearchParams({
              media_type: 'TEXT',
              text: replyText,
              reply_to_id: parentId,
              access_token: accessToken,
            });
            const replyContainer = await threadsFetch<{ id: string }>(
              `${THREADS_API_BASE}/${userId}/threads`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: replyParams.toString(),
              },
            );
            await waitForContainerReady(replyContainer.id, accessToken);
            containerId = replyContainer.id;
          }

          return publishContainer(userId, containerId, accessToken);
        },
        {
          maxRetries: 2,
          baseDelayMs: 4000,
          onRetry: (err, attempt, delayMs) => {
            console.warn(
              `[threads:reply] Retry ${attempt}/2 dalam ${delayMs}ms: ${err instanceof Error ? err.message : String(err)}`,
            );
          },
        },
      );
    };

    const storyReplies = isDiscussion
      ? (item.thread_replies ?? []).map((r) => r.trim()).filter((r) => r.length > 0)
      : [];

    if (isDiscussion && (storyReplies.length > 0 || replyImageUrls.length > 0)) {
      // Build ordered reply steps for discussion posts (Obrolan / Spill / Cerita):
      // - If optional Shopee link exists in the last reply, attach optional replyImageUrls to that same closing reply.
      // - If only optional photos exist (no link), append a separate final media-only reply (Reply 1 for Obrolan/Spill, Part 5 for Cerita).
      const hasLinkClosingReply =
        Boolean(item.shopee_url?.trim()) &&
        storyReplies.length > 0 &&
        storyReplies[storyReplies.length - 1].includes(item.shopee_url.trim());

      const replySteps: Array<{ text: string; images: string[] }> = storyReplies.map((r, idx) => ({
        text: r.slice(0, 495),
        images:
          hasLinkClosingReply && idx === storyReplies.length - 1 && replyImageUrls.length > 0
            ? replyImageUrls
            : [],
      }));

      if (replyImageUrls.length > 0 && !hasLinkClosingReply) {
        replySteps.push({ text: '', images: replyImageUrls });
      }

      let parentId = postId;
      for (let i = 0; i < replySteps.length; i++) {
        const step = replySteps[i];
        await sleep(3000);
        try {
          parentId = await publishSingleReply(step.text, parentId, step.images);
          replyId = parentId;
          publishedReplyCount += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const totalParts = 1 + replySteps.length;
          partialWarning = `Utas/Reply terbit ${1 + publishedReplyCount}/${totalParts} bagian. Reply ${i + 1} gagal: ${msg}`;
          remainingReplies = replySteps
            .slice(i)
            .map((s) => s.text || `[Lampiran ${s.images.length} foto produk]`);
          console.error(`[threads:story] ${partialWarning}`);
          break;
        }
      }
    } else if (
      !isDiscussion &&
      (item.link_mode === 'reply' || item.link_mode === 'reply_media') &&
      (item.shopee_url || replyImageUrls.length > 0)
    ) {
      await sleep(2500);
      const replyText = item.shopee_url ? pickRandomReplyText(settings, item.shopee_url) : '';
      try {
        replyId = await publishSingleReply(replyText, postId, replyImageUrls);
        publishedReplyCount = 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        partialWarning =
          replyImageUrls.length > 0
            ? `Post utama (teks) sudah terbit, tapi reply foto + link Shopee gagal: ${msg}`
            : `Post utama sudah terbit, tapi reply link Shopee gagal: ${msg}`;
        remainingReplies = replyText ? [replyText] : [];
        console.error(`[threads:reply-link] ${partialWarning}`);
      }
    }

    return {
      platform: 'threads',
      postId,
      replyId,
      postUrl,
      publishedReplyCount,
      partialWarning,
      remainingReplies,
    };
  }
}

export interface ThreadsAccessTestResult {
  enabled: boolean;
  ok: boolean;
  latencyMs: number;
  userId?: string;
  username?: string;
  tokenDaysLeft?: number | null;
  publishPermissionOk?: boolean;
  readRepliesPermissionOk?: boolean;
  postQuotaUsed?: number;
  postQuotaTotal?: number;
  replyQuotaUsed?: number;
  replyQuotaTotal?: number;
  insightsPermissionOk?: boolean;
  warnings: string[];
  error?: string;
}

export interface ThreadsConversationReply {
  id: string;
  text?: string;
  username?: string;
  permalink?: string;
  timestamp?: string;
  is_reply?: boolean;
  has_replies?: boolean;
  hide_status?: string;
  replied_to?: { id?: string };
}

let cachedOwnerProfile: { userId: string; username: string | null; expiresAt: number } | null = null;

async function resolveOwnerProfile(
  accessToken: string,
  fallbackUserId: string,
): Promise<{ userId: string; username: string | null }> {
  if (cachedOwnerProfile && cachedOwnerProfile.expiresAt > Date.now()) {
    return { userId: cachedOwnerProfile.userId, username: cachedOwnerProfile.username };
  }
  const meUrl = new URL(`${THREADS_API_BASE}/me`);
  meUrl.searchParams.set('fields', 'id,username');
  meUrl.searchParams.set('access_token', accessToken);
  const me = await threadsFetch<{ id: string; username?: string }>(meUrl.toString());
  const profile = {
    userId: me.id || fallbackUserId,
    username: me.username?.trim() || null,
    expiresAt: Date.now() + 60 * 60 * 1000,
  };
  cachedOwnerProfile = profile;
  return { userId: profile.userId, username: profile.username };
}

/**
 * Fetches all replies across an entire Threads conversation tree (including nested replies
 * on Part 4 of story threads) using GET /v1.0/{rootPostId}/conversation.
 */
export async function fetchThreadsConversation(rootPostId: string): Promise<{
  replies: ThreadsConversationReply[];
  ownerUserId: string;
  ownerUsername: string | null;
}> {
  const { accessToken, userId } = await resolveThreadsCredentials();
  const owner = await resolveOwnerProfile(accessToken, userId);

  const allReplies: ThreadsConversationReply[] = [];
  let nextUrl: string | null = (() => {
    const url = new URL(`${THREADS_API_BASE}/${rootPostId}/conversation`);
    url.searchParams.set(
      'fields',
      'id,text,username,permalink,timestamp,is_reply,has_replies,hide_status,replied_to',
    );
    url.searchParams.set('reverse', 'false');
    url.searchParams.set('limit', '50');
    url.searchParams.set('access_token', accessToken);
    return url.toString();
  })();

  for (let page = 0; page < 2 && nextUrl; page++) {
    const res: {
      data?: ThreadsConversationReply[];
      paging?: { next?: string };
    } = await threadsFetch<{
      data?: ThreadsConversationReply[];
      paging?: { next?: string };
    }>(nextUrl);
    if (res.data?.length) {
      allReplies.push(...res.data);
    }
    nextUrl = res.paging?.next ?? null;
  }

  return {
    replies: allReplies,
    ownerUserId: owner.userId,
    ownerUsername: owner.username,
  };
}

/**
 * Publishes a text reply to a specific Threads comment on one of our own posts.
 */
export async function replyToThreadsComment(
  targetCommentId: string,
  replyText: string,
): Promise<{ replyId: string; permalink: string | null }> {
  const { accessToken, userId } = await resolveThreadsCredentials();
  const cleanText = replyText.trim().slice(0, 495);
  if (!cleanText) {
    throw new Error('Teks balasan tidak boleh kosong.');
  }

  const replyId = await withTransientRetry(
    async () => {
      const params = new URLSearchParams({
        media_type: 'TEXT',
        text: cleanText,
        reply_to_id: targetCommentId,
        access_token: accessToken,
      });
      const container = await threadsFetch<{ id: string }>(
        `${THREADS_API_BASE}/${userId}/threads`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
        },
      );
      await waitForContainerReady(container.id, accessToken);
      return publishContainer(userId, container.id, accessToken);
    },
    {
      maxRetries: 2,
      baseDelayMs: 3500,
    },
  );

  let permalink: string | null = null;
  try {
    const linkUrl = new URL(`${THREADS_API_BASE}/${replyId}`);
    linkUrl.searchParams.set('fields', 'permalink');
    linkUrl.searchParams.set('access_token', accessToken);
    const linkRes = await threadsFetch<{ permalink?: string }>(linkUrl.toString());
    permalink = linkRes.permalink ?? null;
  } catch {
    // Non-fatal
  }

  return { replyId, permalink };
}

/**
 * Hides or unhides a top-level reply on one of our own Threads posts via
 * POST /v1.0/{reply_id}/manage_reply (requires threads_manage_replies).
 */
export async function manageThreadsReplyVisibility(
  replyId: string,
  hide: boolean,
): Promise<{ success: boolean }> {
  const { accessToken } = await resolveThreadsCredentials();
  const params = new URLSearchParams({
    hide: hide ? 'true' : 'false',
    access_token: accessToken,
  });

  const res = await withTransientRetry(
    async () =>
      threadsFetch<{ success?: boolean }>(
        `${THREADS_API_BASE}/${encodeURIComponent(replyId)}/manage_reply`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: params.toString(),
        },
      ),
    {
      maxRetries: 2,
      baseDelayMs: 2000,
    },
  );

  return { success: res.success !== false };
}

/**
 * Read-only diagnostic check for Threads API:
 * - Verifies token + threads_basic via GET /v1.0/me
 * - Verifies threads_content_publish + daily quotas via GET /v1.0/{userId}/threads_publishing_limit
 * - Verifies threads_manage_insights via GET /v1.0/{userId}/threads_insights
 */
export async function testThreadsAccess(): Promise<ThreadsAccessTestResult> {
  const env = getEnv();
  const start = Date.now();
  const warnings: string[] = [];

  if (!env.ENABLE_THREADS) {
    return {
      enabled: false,
      ok: false,
      latencyMs: 0,
      warnings: ['ENABLE_THREADS=false di .env'],
    };
  }

  try {
    const { accessToken, userId, expiresAt } = await resolveThreadsCredentials();

    // 1. Verify token & threads_basic
    const meUrl = new URL(`${THREADS_API_BASE}/me`);
    meUrl.searchParams.set('fields', 'id,username');
    meUrl.searchParams.set('access_token', accessToken);
    const me = await threadsFetch<{ id: string; username?: string }>(meUrl.toString());

    const resolvedUserId = me.id || userId;
    const tokenDaysLeft = expiresAt
      ? Math.max(0, Math.floor((new Date(expiresAt).getTime() - Date.now()) / (1000 * 60 * 60 * 24)))
      : null;

    // 2. Verify threads_content_publish + quotas (read-only)
    let publishPermissionOk = false;
    let postQuotaUsed: number | undefined;
    let postQuotaTotal: number | undefined;
    let replyQuotaUsed: number | undefined;
    let replyQuotaTotal: number | undefined;

    try {
      const limitUrl = new URL(`${THREADS_API_BASE}/${resolvedUserId}/threads_publishing_limit`);
      limitUrl.searchParams.set('fields', 'quota_usage,config,reply_quota_usage,reply_config');
      limitUrl.searchParams.set('access_token', accessToken);

      const limitRes = await threadsFetch<{
        data?: Array<{
          quota_usage?: number;
          config?: { quota_total?: number };
          reply_quota_usage?: number;
          reply_config?: { quota_total?: number };
        }>;
      }>(limitUrl.toString());

      const row = limitRes.data?.[0];
      publishPermissionOk = true;
      postQuotaUsed = row?.quota_usage;
      postQuotaTotal = row?.config?.quota_total;
      replyQuotaUsed = row?.reply_quota_usage;
      replyQuotaTotal = row?.reply_config?.quota_total;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Cek kuota publish gagal (pastikan izin threads_content_publish aktif): ${msg}`);
    }

    // 3. Verify threads_manage_insights (read-only)
    let insightsPermissionOk = false;
    try {
      const insUrl = new URL(`${THREADS_API_BASE}/${resolvedUserId}/threads_insights`);
      insUrl.searchParams.set('metric', 'views');
      insUrl.searchParams.set('access_token', accessToken);
      await threadsFetch<unknown>(insUrl.toString());
      insightsPermissionOk = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Cek Insights gagal (pastikan izin threads_manage_insights aktif): ${msg}`);
    }

    // 4. Verify threads_read_replies (read-only)
    let readRepliesPermissionOk = false;
    try {
      const repUrl = new URL(`${THREADS_API_BASE}/${resolvedUserId}/replies`);
      repUrl.searchParams.set('fields', 'id');
      repUrl.searchParams.set('limit', '1');
      repUrl.searchParams.set('access_token', accessToken);
      await threadsFetch<unknown>(repUrl.toString());
      readRepliesPermissionOk = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      warnings.push(`Cek Baca Komentar gagal (pastikan izin threads_read_replies aktif): ${msg}`);
    }

    return {
      enabled: true,
      ok: true,
      latencyMs: Date.now() - start,
      userId: resolvedUserId,
      username: me.username,
      tokenDaysLeft,
      publishPermissionOk,
      readRepliesPermissionOk,
      postQuotaUsed,
      postQuotaTotal,
      replyQuotaUsed,
      replyQuotaTotal,
      insightsPermissionOk,
      warnings,
    };
  } catch (err) {
    return {
      enabled: true,
      ok: false,
      latencyMs: Date.now() - start,
      warnings,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
