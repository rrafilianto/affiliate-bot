import { TwitterApi } from 'twitter-api-v2';
import { getEnv } from '../config/env.js';
import { downloadImageFromStorage } from '../db/storage.repo.js';
import { pickRandomReplyText } from '../db/settings.repo.js';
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
    // X allows up to 4 images per tweet (or 0 for text-only discussion posts)
    const imagePaths = isDiscussion
      ? []
      : [item.banner_image_path, ...(item.extra_image_paths ?? [])]
          .filter((p) => Boolean(p && p.trim()))
          .slice(0, 4);

    let tweetRes;
    if (imagePaths.length === 0) {
      tweetRes = await client.v2.tweet({ text: item.caption_x });
    } else {
      const mediaIds: string[] = [];
      for (const imgPath of imagePaths) {
        const imageBuffer = await downloadImageFromStorage(imgPath);
        const mediaId = await client.v1.uploadMedia(imageBuffer, { mimeType: 'image/png' });
        mediaIds.push(mediaId);
      }

      const mediaTuple = mediaIds as
        | [string]
        | [string, string]
        | [string, string, string]
        | [string, string, string, string];

      tweetRes = await client.v2.tweet({
        text: item.caption_x,
        media: { media_ids: mediaTuple },
      });
    }

    const postId = tweetRes.data.id;
    let replyId: string | null = null;

    const storyReplies = isDiscussion
      ? (item.thread_replies ?? []).map((r) => r.trim()).filter((r) => r.length > 0)
      : [];

    if (storyReplies.length > 0) {
      let parentId = postId;
      for (const partText of storyReplies) {
        const replyRes = await client.v2.reply(partText.slice(0, 275), parentId);
        parentId = replyRes.data.id;
        replyId = parentId;
      }
    } else if (!isDiscussion && item.link_mode === 'reply' && item.shopee_url) {
      const replyText = pickRandomReplyText(settings, item.shopee_url);
      const replyRes = await client.v2.reply(replyText, postId);
      replyId = replyRes.data.id;
    }

    return {
      platform: 'x',
      postId,
      replyId,
      postUrl: `https://x.com/i/web/status/${postId}`,
    };
  }
}
