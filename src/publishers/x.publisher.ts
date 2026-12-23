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

    // X allows up to 4 images per tweet
    const imagePaths = [item.banner_image_path, ...(item.extra_image_paths ?? [])]
      .filter((p) => Boolean(p && p.trim()))
      .slice(0, 4);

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

    const tweetRes = await client.v2.tweet({
      text: item.caption_x,
      media: { media_ids: mediaTuple },
    });

    const postId = tweetRes.data.id;
    let replyId: string | null = null;

    if (item.link_mode === 'reply') {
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
