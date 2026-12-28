import { getEnv } from '../config/env.js';
import { getSettings } from '../db/settings.repo.js';
import {
  countQueuedItems,
  createQueueDraft,
  enqueueDraft,
  listQueuedItems,
  type CreateQueueDraftInput,
} from '../db/queue.repo.js';
import { generateDiscussionPost, type GenerateDiscussionInput } from './ai.service.js';
import {
  buildTrendingContextSnippet,
  fetchTrendingReport,
  pickTrendingFocus,
  type TrendingReport,
} from './trending.service.js';
import { discussionModeToCaptionStyle } from '../telegram/formatters.js';
import type { BotSettings, DiscussionMode, GeneratedCaptions, QueueItem } from '../types/index.js';

export interface AutoFillResult {
  enabled: boolean;
  needed: number;
  created: QueueItem[];
  errors: string[];
}

export interface AutoFillDeps {
  getSettings: () => Promise<BotSettings>;
  countQueuedItems: () => Promise<number>;
  listQueuedItems: (limit?: number) => Promise<QueueItem[]>;
  fetchTrendingReport: (niche?: string) => Promise<TrendingReport>;
  generateDiscussionPost: (input: GenerateDiscussionInput) => Promise<GeneratedCaptions>;
  createQueueDraft: (input: CreateQueueDraftInput) => Promise<QueueItem>;
  enqueueDraft: (id: number) => Promise<QueueItem | null>;
  getAdminIds: () => { userId: number; chatId: number };
  rng: () => number;
}

const ALL_DISCUSSION_MODES: DiscussionMode[] = ['obrolan', 'spill', 'cerita'];

/**
 * Generates an alternating mode sequence of length `count` where every cycle of 3
 * contains all 3 modes (obrolan, spill, cerita) in a freshly shuffled random order.
 */
export function buildShuffledModePlan(
  count: number,
  rng: () => number = Math.random,
): DiscussionMode[] {
  const result: DiscussionMode[] = [];
  while (result.length < count) {
    const cycle: DiscussionMode[] = [...ALL_DISCUSSION_MODES];
    for (let i = cycle.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [cycle[i], cycle[j]] = [cycle[j], cycle[i]];
    }
    // Avoid back-to-back duplicate mode across cycle boundary when count > 3
    if (result.length > 0 && cycle[0] === result[result.length - 1] && cycle.length > 1) {
      [cycle[0], cycle[1]] = [cycle[1], cycle[0]];
    }
    for (const mode of cycle) {
      if (result.length < count) {
        result.push(mode);
      }
    }
  }
  return result;
}

function buildAutoFillTitle(
  mode: DiscussionMode,
  focusName?: string | null,
  topicTag?: string | null,
): string {
  const prefix = mode === 'cerita' ? 'Cerita' : mode === 'spill' ? 'Spill' : 'Diskusi';
  const subject = focusName?.trim() || topicTag?.trim() || 'Belanja Hemat';
  return `${prefix}: ${subject.slice(0, 60)}`;
}

const defaultDeps: AutoFillDeps = {
  getSettings,
  countQueuedItems,
  listQueuedItems,
  fetchTrendingReport: (niche = '') => fetchTrendingReport(niche),
  generateDiscussionPost,
  createQueueDraft,
  enqueueDraft,
  getAdminIds: () => {
    const env = getEnv();
    return {
      userId: env.ALLOWED_TELEGRAM_USER_IDS[0] ?? 0,
      chatId: Number(env.TELEGRAM_ADMIN_CHAT_ID) || 0,
    };
  },
  rng: Math.random,
};

/**
 * Automatically fills any missing daily post slots for today with varied organic posts
 * (random daily rotation across obrolan, spill, and cerita) directly into 'queued' status.
 */
export async function autoFillMissingSlotsForToday(
  overrides?: Partial<AutoFillDeps>,
): Promise<AutoFillResult> {
  const deps: AutoFillDeps = { ...defaultDeps, ...overrides };
  const settings = await deps.getSettings();

  if (settings.auto_fill_morning_slots === false) {
    return { enabled: false, needed: 0, created: [], errors: [] };
  }

  const slotsNeeded = settings.post_times.length;
  const currentQueued = await deps.countQueuedItems();
  const missing = Math.min(6, Math.max(0, slotsNeeded - currentQueued));

  if (missing === 0) {
    return { enabled: true, needed: 0, created: [], errors: [] };
  }

  const existingQueued = await deps.listQueuedItems(10).catch(() => [] as QueueItem[]);
  const avoidPrevious: string[] = existingQueued
    .map((q) => `${q.product_name} — ${q.caption_threads.slice(0, 100)}`)
    .slice(0, 5);

  let trendReport: TrendingReport | null = null;
  try {
    trendReport = await deps.fetchTrendingReport('');
  } catch (err) {
    console.warn('[autofill] Gagal ambil tren pagi, lanjut dengan fallback umum:', err);
  }

  const modePlan = buildShuffledModePlan(missing, deps.rng);
  const { userId, chatId } = deps.getAdminIds();
  const basePoolSize = Math.max(
    1,
    (trendReport?.products.length ?? 0) + (trendReport?.trendAngles.length ?? 0),
  );
  const startOffset = Math.floor(deps.rng() * basePoolSize);

  const created: QueueItem[] = [];
  const errors: string[] = [];

  for (let i = 0; i < missing; i++) {
    const mode = modePlan[i];
    try {
      let focusProductLine: string | undefined;
      let focusProductName: string | undefined;
      let trendingContext: string | undefined;

      if (trendReport) {
        const focus = pickTrendingFocus(trendReport, startOffset + i, {
          allowFallbackCategories: true,
        });
        if (focus) {
          focusProductLine = focus.promptLine;
          focusProductName = focus.name;
        } else {
          const snippet = buildTrendingContextSnippet(trendReport);
          if (snippet) trendingContext = snippet;
        }
      }

      const generated = await deps.generateDiscussionPost({
        mode,
        trendingContext,
        focusProduct: focusProductLine,
        avoidPrevious: avoidPrevious.length > 0 ? avoidPrevious : undefined,
        settings,
      });

      const title = buildAutoFillTitle(mode, focusProductName, generated.topicTag);
      const draft = await deps.createQueueDraft({
        telegram_user_id: userId,
        telegram_chat_id: chatId,
        post_type: 'discussion',
        shopee_url: '',
        product_name: title,
        original_price: null,
        promo_price: null,
        discount_percent: null,
        category: null,
        topic_tag: generated.topicTag,
        source_image_path: '',
        banner_image_path: '',
        banner_public_url: '',
        extra_image_paths: [],
        extra_image_public_urls: [],
        caption_threads: generated.threads,
        caption_x: generated.x,
        thread_replies: generated.replies ?? [],
        banner_style: 'P',
        link_mode: 'caption',
        caption_style: discussionModeToCaptionStyle(mode),
        use_topic_tag: settings.default_use_topic_tag,
      });

      const queued = await deps.enqueueDraft(draft.id);
      const finalItem = queued ?? draft;
      created.push(finalItem);
      avoidPrevious.push(`${focusProductName ?? title} — ${finalItem.caption_threads.slice(0, 100)}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Slot #${i + 1} (${mode}): ${msg}`);
      console.error(`[autofill] Gagal mengisi slot #${i + 1} (${mode}):`, err);
    }
  }

  return { enabled: true, needed: missing, created, errors };
}
