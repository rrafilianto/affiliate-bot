import type { BotSettings, PlatformName, PublishResult, QueueItem } from '../types/index.js';

export interface SocialPublisher {
  readonly platform: PlatformName;
  isEnabled(): boolean;
  publish(item: QueueItem, settings: BotSettings): Promise<PublishResult>;
}
