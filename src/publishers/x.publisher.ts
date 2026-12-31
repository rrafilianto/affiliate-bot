import { TwitterApi } from 'twitter-api-v2';
import { getEnv } from '../config/env.js';
import { downloadImageFromStorage } from '../db/storage.repo.js';
import { pickRandomReplyText } from '../db/settings.repo.js';
import { withTransientRetry } from '../utils/retry.js';
import type { BotSettings, PublishResult, QueueItem } from '../types/index.js';
import type { SocialPublisher } from './publisher.interface.js';

export class XPublisher implements SocialPublisher {
  readonly platform = 'x' as const;

  isEnabled(): boolean {
    const env = getEnv();
    return Boolean(
      env.ENABLE_X &&
        env.X_API_KEY &&
        env.X_API_SECRET &&
        env.X_ACCESS_TOKEN &&
        env.X_ACCESS_SECRET,
    );
  }

  async publish(item: QueueItem, settings: BotSettings): Promise<PublishResult> {
    const env = getEnv();
    if (!this.isEnabled()) {
      throw new Error('XPublisher belum aktif. Isi kredensial X_* dan set ENABLE_X=true di .env');
    }

    const client = new TwitterApi({
      appKey: env.X_API_KEY,
      appSecret: env.X_API_SECRET,
      accessToken: env.X_ACCESS_TOKEN,
      accessSecret: env.X_ACCESS_SECRET,
    });

    const isDiscussion = item.post_type === 'discussion';
    const mediaInReply = !isDiscussion && item.link_mode === 'reply_media';
    // X allows up to 4 images per tweet
    const imagePaths = [item.banner_image_path, ...(item.extra_image_paths ?? [])]
      .filter((p) => Boolean(p && p.trim()))
      .slice(0, 4);
    const mainImagePaths = isDiscussion || mediaInReply ? [] : imagePaths;
    const replyImagePaths = isDiscussion || mediaInReply ? imagePaths : [];

    const uploadMediaTuple = async (paths: string[]) => {
      const mediaIds: string[] = [];
      for (const imgPath of paths) {
        const imageBuffer = await downloadImageFromStorage(imgPath);
        const mediaId = await client.v1.uploadMedia(imageBuffer, { mimeType: 'image/png' });
        mediaIds.push(mediaId);
      }
      return mediaIds as
        | [string]
        | [string, string]
        | [string, string, string]
        | [string, string, string, string];
    };

    let tweetRes;
    if (mainImagePaths.length === 0) {
      tweetRes = await client.v2.tweet({ text: item.caption_x });
    } else {
      const mediaTuple = await uploadMediaTuple(mainImagePaths);
      tweetRes = await client.v2.tweet({
        text: item.caption_x,
        media: { media_ids: mediaTuple },
      });
    }

    const postId = tweetRes.data.id;
    let replyId: string | null = null;
    let publishedReplyCount = 0;
    let partialWarning: string | null = null;
    let remainingReplies: string[] = [];

    const storyReplies = isDiscussion
      ? (item.thread_replies ?? []).map((r) => r.trim()).filter((r) => r.length > 0)
      : [];

    if (isDiscussion && (storyReplies.length > 0 || replyImagePaths.length > 0)) {
      const hasLinkClosingReply =
        Boolean(item.shopee_url?.trim()) &&
        storyReplies.length > 0 &&
        storyReplies[storyReplies.length - 1].includes(item.shopee_url.trim());

      const replySteps: Array<{ text: string; paths: string[] }> = storyReplies.map((r, idx) => ({
        text: r.slice(0, 275),
        paths:
          hasLinkClosingReply && idx === storyReplies.length - 1 && replyImagePaths.length > 0
            ? replyImagePaths
            : [],
      }));

      if (replyImagePaths.length > 0 && !hasLinkClosingReply) {
        replySteps.push({ text: '', paths: replyImagePaths });
      }

      let parentId = postId;
      for (let i = 0; i < replySteps.length; i++) {
        const step = replySteps[i];
        try {
          const replyMediaTuple =
            step.paths.length > 0 ? await uploadMediaTuple(step.paths) : null;
          const replyRes = await withTransientRetry(
            () =>
              replyMediaTuple
                ? client.v2.reply(step.text, parentId, { media: { media_ids: replyMediaTuple } })
                : client.v2.reply(step.text, parentId),
            { maxRetries: 2, baseDelayMs: 4000 },
          );
          parentId = replyRes.data.id;
          replyId = parentId;
          publishedReplyCount += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const totalParts = 1 + replySteps.length;
          partialWarning = `Utas X terbit ${1 + publishedReplyCount}/${totalParts} bagian. Reply ${i + 1} gagal: ${msg}`;
          remainingReplies = replySteps
            .slice(i)
            .map((s) => s.text || `[Lampiran ${s.paths.length} foto produk]`);
          break;
        }
      }
    } else if (
      !isDiscussion &&
      (item.link_mode === 'reply' || item.link_mode === 'reply_media') &&
      (item.shopee_url || replyImagePaths.length > 0)
    ) {
      const replyText = item.shopee_url ? pickRandomReplyText(settings, item.shopee_url) : '';
      try {
        const replyMediaTuple =
          replyImagePaths.length > 0 ? await uploadMediaTuple(replyImagePaths) : null;
        const replyRes = await withTransientRetry(
          () =>
            replyMediaTuple
              ? client.v2.reply(replyText, postId, { media: { media_ids: replyMediaTuple } })
              : client.v2.reply(replyText, postId),
          { maxRetries: 2, baseDelayMs: 4000 },
        );
        replyId = replyRes.data.id;
        publishedReplyCount = 1;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        partialWarning =
          replyImagePaths.length > 0
            ? `Tweet utama (teks) terbit, tapi reply foto + link Shopee gagal: ${msg}`
            : `Tweet utama terbit, tapi reply link Shopee gagal: ${msg}`;
        remainingReplies = replyText ? [replyText] : [];
      }
    }

    return {
      platform: 'x',
      postId,
      replyId,
      postUrl: `https://x.com/i/web/status/${postId}`,
      publishedReplyCount,
      partialWarning,
      remainingReplies,
    };
  }
}
