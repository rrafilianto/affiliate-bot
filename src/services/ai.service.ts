import OpenAI from 'openai';
import sharp from 'sharp';
import { getEnv } from '../config/env.js';
import type {
  BotSettings,
  CaptionStyle,
  DiscussionMode,
  ExtractedProduct,
  GeneratedCaptions,
  LinkMode,
} from '../types/index.js';
import { calculateDiscountPercent, formatRupiah } from '../telegram/parsers.js';

let openaiClient: OpenAI | null = null;

function getAIClient(): OpenAI {
  if (openaiClient) return openaiClient;
  const env = getEnv();
  openaiClient = new OpenAI({
    baseURL: env.NINEROUTER_BASE_URL,
    apiKey: env.NINEROUTER_API_KEY,
  });
  return openaiClient;
}

function parseJsonFromModel<T>(raw: string): T {
  const trimmed = raw.trim();
  // Strip optional markdown code fences
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Respons AI bukan JSON valid: ${trimmed.slice(0, 200)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1)) as T;
}

function toNullableInt(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
    return Math.round(val);
  }
  if (typeof val === 'string') {
    const digits = val.replace(/[^\d]/g, '');
    if (!digits) return null;
    const n = Number(digits);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

/**
 * Uses 9Router Vision model to inspect a Shopee screenshot or product image
 * and extract product name, original price, promo price, discount %, and category.
 */
export async function extractProductFromImage(
  imageBuffer: Buffer,
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp',
  manualNotes?: string,
): Promise<ExtractedProduct> {
  const env = getEnv();
  const client = getAIClient();
  const base64 = imageBuffer.toString('base64');

  const systemPrompt = [
    'Kamu adalah asisten ekstraksi data produk Shopee Indonesia.',
    'Analisis gambar (bisa berupa screenshot halaman produk Shopee atau foto produk saja) dan catatan teks user jika ada.',
    'Kembalikan HANYA JSON valid tanpa teks tambahan dengan struktur persis:',
    '{',
    '  "product_name": "nama produk ringkas & jelas maksimal 90 karakter",',
    '  "original_price": 250000 atau null (harga coret sebelum diskon dalam rupiah angka bulat),',
    '  "promo_price": 129000 atau null (harga jual aktif saat ini dalam rupiah angka bulat),',
    '  "discount_percent": 48 atau null (angka bulat 1-99 jika ada diskon),',
    '  "category": "kategori singkat seperti Gadget / Skincare / Rumah Tangga / Fashion / Makanan / Lainnya",',
    '  "is_screenshot": true atau false (true jika ini screenshot aplikasi Shopee/HP yang ada UI layar HP)',
    '}',
    'Aturan penting:',
    '- Jika hanya ada 1 harga tanpa harga coret, masukkan ke promo_price dan biarkan original_price = null.',
    '- Jika tidak ada harga terlihat di gambar maupun teks, isi original_price = null dan promo_price = null.',
    '- Jangan mengarang harga jika tidak terlihat.',
  ].join('\n');

  const userText = manualNotes
    ? `Ekstrak informasi produk dari gambar ini. Catatan tambahan dari user: "${manualNotes}"`
    : 'Ekstrak informasi produk dari gambar ini.';

  const response = await client.chat.completions.create({
    model: env.NINEROUTER_VISION_MODEL,
    temperature: 0.1,
    messages: [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: [
          { type: 'text', text: userText },
          {
            type: 'image_url',
            image_url: {
              url: `data:${mimeType};base64,${base64}`,
            },
          },
        ],
      },
    ],
  });

  const content = response.choices[0]?.message?.content ?? '';
  const parsed = parseJsonFromModel<{
    product_name?: string;
    original_price?: unknown;
    promo_price?: unknown;
    discount_percent?: unknown;
    category?: string | null;
    is_screenshot?: boolean;
  }>(content);

  let originalPrice = toNullableInt(parsed.original_price);
  let promoPrice = toNullableInt(parsed.promo_price);

  if (originalPrice && promoPrice && originalPrice < promoPrice) {
    [originalPrice, promoPrice] = [promoPrice, originalPrice];
  }

  let discountPercent = calculateDiscountPercent(originalPrice, promoPrice);
  if (discountPercent === null) {
    const rawPct = toNullableInt(parsed.discount_percent);
    if (rawPct !== null && rawPct > 0 && rawPct < 100) {
      discountPercent = rawPct;
    }
  }

  return {
    productName: (parsed.product_name ?? '').trim() || 'Produk Pilihan Shopee',
    originalPrice,
    promoPrice,
    discountPercent,
    category: parsed.category?.trim() || null,
    isScreenshot: Boolean(parsed.is_screenshot),
  };
}

function fitCaptionWithUrl(caption: string, url: string, maxLen: number): string {
  const cleanedBody = caption.replaceAll(url, '').trim();
  const maxBodyLen = Math.max(20, maxLen - url.length - 2);
  const body =
    cleanedBody.length > maxBodyLen
      ? `${cleanedBody.slice(0, maxBodyLen - 1).trim()}…`
      : cleanedBody;
  return body ? `${body}\n\n${url}` : url;
}

const REPLY_CTA_PATTERN =
  /(?:(?:foto(?:\s+produk)?\s*(?:&|dan)\s*)?(?:link|tautan))[^\n]*(?:komen|komentar|reply|balasan|bawah)/i;
const TRAILING_LINK_LEAD_PATTERN =
  /(?:^|\n)[^\n]{0,60}(?:link|cek\s+di\s+sini|beli\s+di\s+sini|checkout\s+di\s+sini|produknya\s+di\s+sini)[:\s👉👇⬇️➡️-]*$/i;

function stripTrailingReplyCta(body: string): string {
  let cleaned = body.trim();
  const lines = cleaned.split('\n');
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
    lines.pop();
  }
  if (lines.length > 1 && REPLY_CTA_PATTERN.test(lines[lines.length - 1])) {
    lines.pop();
    cleaned = lines.join('\n').trim();
  } else if (lines.length > 0) {
    const lastLine = lines[lines.length - 1];
    const strippedInline = lastLine
      .replace(
        /(?:^|[.!?]\s+)[^.!?]*(?:link|tautan)[^.!?]*(?:komen|komentar|reply|balasan|bawah)[^.!?]*$/i,
        (m) => {
          const leadPunct = m.match(/^[.!?]/);
          return leadPunct ? leadPunct[0] : '';
        },
      )
      .trim();
    if (strippedInline.length > 0) {
      lines[lines.length - 1] = strippedInline;
      cleaned = lines.join('\n').trim();
    }
  }
  return cleaned;
}

/**
 * Deterministically adapts an existing caption when switching between `caption`, `reply`,
 * and `reply_media` link modes without re-running the LLM, preserving the user's approved copy.
 */
export function adaptCaptionForLinkMode(
  caption: string,
  shopeeUrl: string,
  targetLinkMode: LinkMode,
  maxLen: number,
): string {
  let body = caption.replaceAll(shopeeUrl, '').trim();

  if (targetLinkMode === 'caption') {
    body = stripTrailingReplyCta(body);
    return fitCaptionWithUrl(body, shopeeUrl, maxLen);
  }

  // targetLinkMode === 'reply' or 'reply_media': remove URL, old reply CTA & dangling lead-in, then add matching CTA
  body = stripTrailingReplyCta(body).replace(TRAILING_LINK_LEAD_PATTERN, '').trim();
  const replyCta =
    targetLinkMode === 'reply_media'
      ? 'Foto produk & link-nya di kolom komentar ya 👇'
      : 'Link-nya di kolom komentar ya 👇';

  const maxBodyLen = Math.max(20, maxLen - replyCta.length - 2);
  const trimmedBody =
    body.length > maxBodyLen ? `${body.slice(0, maxBodyLen - 1).trim()}…` : body;
  return trimmedBody ? `${trimmedBody}\n\n${replyCta}` : replyCta;
}

export function sanitizeThreadsTopicTag(raw: string | null | undefined): string | null {
  if (!raw) return null;
  // Threads API forbids '.' and '&' in topic_tag, max 50 chars
  const cleaned = raw
    .replace(/[#&.,]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 50);
  return cleaned || null;
}

const CASUAL_THREADS_WORD_GUIDE =
  '- Wajib pakai kosa kata kasual harian: "udah" (bukan sudah), "yg" (bukan yang), "gak" (bukan tidak), "kalo" (bukan kalau), "gimana" (bukan bagaimana), "emang" (bukan memang), "aja" (bukan saja), "tapi" (bukan tetapi/namun), "kenapa" (bukan mengapa), "kayak" (bukan seperti), "pake" (bukan memakai/menggunakan/pakai), "bikin" (bukan membuat), "beli" (bukan membeli), "liat" (bukan melihat), "makasih" (bukan terima kasih), "karna" (bukan karena), "beneran", "sebenernya", "dikit", "cuma" (bukan hanya).';

const CASUAL_THREADS_POST_STYLE_RULES = [
  '- Tulis dgn gaya bahasa Threads Indonesia yg beneran natural kayak orang biasa curhat/ngobrol di HP (pakai kata ganti "aku", BUKAN "saya"/"Anda").',
  CASUAL_THREADS_WORD_GUIDE,
  '- Hindari bahasa iklan kaku & template AI seperti "Halo sobat hemat!", "Halo teman-teman!", "Halo semuanya!", "Wah, menarik sekali!", "Jangan sampai ketinggalan!", "Sangat direkomendasikan!", "sangat ...", "... sekali", atau "apakah ..." (ganti jadi "... banget", "... gak?", atau "... kah?").',
  '- Boleh selipkan partikel ngobrol santai seperlunya (sih, kok, nih, dong, deh, ya) dan sesekali mulai pakai huruf kecil biar gak kaku kayak bot. Hindari spam tanda seru (!).',
];

const CASUAL_THREADS_REPLY_STYLE_RULES = [
  '- DILARANG keras menyebut atau menulis @username / nama akun siapa pun (baik pengomentar maupun pemilik post). Kalau mau menyapa, cukup panggil "kak" atau "kakak", atau langsung jawab santai tanpa sapaan.',
  '- Tulis dgn gaya chat Threads Indonesia yg beneran natural kayak ngetik santai di HP (pakai kata ganti "aku", BUKAN "saya"/"Anda").',
  CASUAL_THREADS_WORD_GUIDE,
  '- Hindari pola baku & template CS/AI seperti "Halo kak!", "Wah, menarik sekali!", "Terima kasih banyak atas...", "Tentu saja!", "Semoga bermanfaat ya!", "Sangat membantu", "sangat ...", "... sekali", atau "apakah ..." (ganti jadi "... banget", "... gak?", atau "... kah?").',
  '- Boleh selipkan partikel ngobrol santai seperlunya (sih, kok, nih, dong, deh, ya) dan sesekali mulai pakai huruf kecil biar gak kaku kayak bot. Maksimal 1 emoji natural, 0% hashtag (#), hindari spam tanda seru (!).',
  '- Contoh JANGAN (kaku/bot): "Halo @budi123, terima kasih sudah berbagi rekomendasi yang sangat bagus!"',
  '- Contoh BAGUS (natural Threads): "wah makasih kak infonya, itu udah dipake brp lama awet gak?"',
];

const URL_SEGMENT_RE = /(https?:\/\/\S+|www\.\S+)/gi;

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchReplacementCase(
  original: string,
  replacement: string,
  fullText: string,
  offset: number,
): string {
  if (!original) return replacement;
  const first = original[0];
  const isOriginalUpper = first >= 'A' && first <= 'Z';
  if (!isOriginalUpper) return replacement;
  // Only capitalize if it's genuinely at the start of a sentence (avoids mid-sentence "menurut Anda" -> "menurut Kak")
  const before = fullText.slice(0, offset);
  const atSentenceStart = offset === 0 || /(?:[.!?\n]\s*)$/.test(before);
  if (atSentenceStart) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

const BASE_CASUAL_WORD_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\bterima\s+kasih\b/gi, 'makasih'],
  [/\bbenar[\s-]+benar\b/gi, 'beneran'],
  [/\bsudah\b/gi, 'udah'],
  [/\byang\b/gi, 'yg'],
  [/\btidak\b/gi, 'gak'],
  [/\bkalau\b/gi, 'kalo'],
  [/\bbagaimana\b/gi, 'gimana'],
  [/\bmemang\b/gi, 'emang'],
  [/\bsaja\b/gi, 'aja'],
  [/\btetapi\b/gi, 'tapi'],
  [/\bnamun\b/gi, 'tapi'],
  [/\bmengapa\b/gi, 'kenapa'],
  [/\bseperti\b/gi, 'kayak'],
  [/\b(?:memakai|menggunakan|pakai)\b/gi, 'pake'],
  [/\bmembuat\b/gi, 'bikin'],
  [/\bmembeli\b/gi, 'beli'],
  [/\bmelihat\b/gi, 'liat'],
  [/\bsaya\b/gi, 'aku'],
  [/\bsebenarnya\b/gi, 'sebenernya'],
  [/\bsedikit\b/gi, 'dikit'],
  [/\bkarena\b/gi, 'karna'],
];

/**
 * Normalizes AI-generated Threads copy (posts, discussions, stories, soft-sell replies, and comment replies)
 * to sound like a natural Indonesian Threads user while preserving URLs and line breaks intact.
 */
export function humanizeIndonesianThreadsText(
  text: string,
  options?: { isReply?: boolean; commenterUsername?: string },
): string {
  if (!text) return '';

  const isReply = options?.isReply ?? false;
  const parts = text.split(URL_SEGMENT_RE);
  const rawUser = (options?.commenterUsername ?? '').replace(/^@+/, '').trim();
  const shouldStripBareUsername =
    isReply &&
    rawUser.length > 0 &&
    rawUser.toLowerCase() !== 'netizen' &&
    (/[0-9_.]/.test(rawUser) || rawUser.length >= 7);
  const bareUserRe = shouldStripBareUsername
    ? new RegExp(`\\b${escapeRegexLiteral(rawUser)}\\b`, 'gi')
    : null;

  const wordRules: Array<[RegExp, string]> = [
    ...BASE_CASUAL_WORD_REPLACEMENTS,
    [/\banda\b/gi, isReply ? 'kak' : 'kamu'],
  ];

  const processed = parts.map((segment, idx) => {
    // Odd indices are captured URL segments — keep them 100% untouched
    if (idx % 2 === 1) return segment;

    let out = segment;

    if (isReply) {
      // 1. Remove robotic opening greetings with username or "Halo kak!"
      out = out.replace(/^\s*(?:halo|hai|hi)\s+(?:kak(?:ak)?\s+)?@[A-Za-z0-9._]{2,}[,!:\s-]*/i, '');
      out = out.replace(/^\s*@[A-Za-z0-9._]{2,}[,!:\s-]+/, '');
      out = out.replace(/^\s*(?:halo|hai)\s+kak(?:ak)?[,!]?\s+/i, '');

      // 2. Replace "kak @username" -> "kak" and remaining "@username" -> "kak"
      out = out.replace(/\b(kak(?:ak)?)\s+@[A-Za-z0-9._]{2,}\b/gi, '$1');
      out = out.replace(/@[A-Za-z0-9._]{2,}/g, 'kak');

      // 3. Also clean bare username without "@" if it looks like an account handle
      if (bareUserRe) {
        out = out.replace(
          new RegExp(
            `^\\s*(?:halo|hai|hi)\\s+(?:kak(?:ak)?\\s+)?${escapeRegexLiteral(rawUser)}[,!:\\s-]*`,
            'i',
          ),
          '',
        );
        out = out.replace(new RegExp(`\\b(kak(?:ak)?)\\s+${escapeRegexLiteral(rawUser)}\\b`, 'gi'), '$1');
        out = out.replace(bareUserRe, 'kak');
      }
    } else {
      // Strip stiff broadcast openings on posts ("Halo sobat hemat!", "Halo teman-teman!", "Halo semuanya!")
      out = out.replace(
        /^\s*(?:halo|hai)\s+(?:sobat(?:\s+hemat)?|teman-teman|semuanya|guys|bestie)[,!]?\s+/i,
        '',
      );
    }

    // 4. Normalize formal Indonesian words -> casual Threads equivalents
    for (const [pattern, replacement] of wordRules) {
      out = out.replace(pattern, (match, offset: number, whole: string) =>
        matchReplacementCase(match, replacement, whole, offset),
      );
    }

    // 5. Collapse accidental duplicate "kak kak" and tidy horizontal spacing (keep newlines)
    if (isReply) {
      out = out.replace(/\bkak(?:ak)?(?:\s+kak(?:ak)?)+\b/gi, (m, offset: number, whole: string) =>
        matchReplacementCase(m, 'kak', whole, offset),
      );
    }
    out = out.replace(/[ \t]{2,}/g, ' ');
    out = out.replace(/[ \t]+([,!?.)])/g, '$1');
    return out;
  });

  return processed.join('').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Convenience wrapper for replies (/komen and /balas): strips @usernames and maps "Anda" -> "kak".
 */
export function humanizeIndonesianThreadsReply(text: string, commenterUsername?: string): string {
  return humanizeIndonesianThreadsText(text, { isReply: true, commenterUsername });
}

export interface GenerateCaptionInput {
  productName: string;
  originalPrice: number | null;
  promoPrice: number | null;
  discountPercent: number | null;
  category: string | null;
  shopeeUrl: string;
  captionStyle: CaptionStyle;
  linkMode: LinkMode;
  useTopicTag: boolean;
  settings: BotSettings;
  extraHint?: string;
}

/**
 * Generates Threads caption, X caption, and an optional single Threads topic_tag
 * using dynamic prompts stored in Supabase bot_settings.
 */
export async function generateAffiliateCaptions(
  input: GenerateCaptionInput,
): Promise<GeneratedCaptions> {
  const env = getEnv();
  const client = getAIClient();

  const styleInstruction =
    input.settings.caption_prompts?.[input.captionStyle] ??
    input.settings.caption_prompts?.variatif ??
    'Tulis caption rekomendasi produk Shopee berbahasa Indonesia yang natural dan menarik.';

  const priceSummary = [
    input.promoPrice ? `Harga sekarang: ${formatRupiah(input.promoPrice)}` : null,
    input.originalPrice ? `Harga normal: ${formatRupiah(input.originalPrice)}` : null,
    input.discountPercent ? `Diskon: ${input.discountPercent}%` : 'Tidak sedang diskon khusus (tetap rekomendasikan secara natural berdasarkan manfaat/value)',
  ]
    .filter(Boolean)
    .join(' | ');

  const linkRule =
    input.linkMode === 'reply_media'
      ? 'JANGAN masukkan URL/link di dalam teks caption. Post utama ini 100% TEKS ONLY (tanpa foto & tanpa link). Tulis hook/cerita/review yg bikin penasaran & akhiri dgn ajakan halus bahwa foto produk + link ada di komentar/reply (contoh: "Foto produk & link-nya aku taruh di komentar ya 👇").'
      : input.linkMode === 'reply'
        ? 'JANGAN masukkan URL/link di dalam teks caption. Akhiri dgn ajakan halus bahwa link ada di kolom komentar/reply (contoh: "Link-nya aku taruh di komentar ya 👇").'
        : `Sertakan link Shopee ini secara rapi di bagian akhir caption: ${input.shopeeUrl}`;

  const systemPrompt = [
    'Kamu adalah copywriter affiliate Shopee untuk media sosial Threads dan X (Twitter) berbahasa Indonesia.',
    `Gaya yang diminta (${input.captionStyle}): ${styleInstruction}`,
    '',
    'Aturan wajib:',
    `- ${linkRule}`,
    ...CASUAL_THREADS_POST_STYLE_RULES,
    '- Jangan pakai hashtag (#) di dalam badan teks caption (karna Threads pake fitur Topic Tag terpisah).',
    '- Caption Threads: 2-4 kalimat, maksimal 420 karakter, enak dibaca di HP (boleh pakai 1-2 baris kosong & maksimal 2 emoji relevan).',
    '- Caption X: ringkas, punchy, maksimal 220 karakter (sisakan ruang jika link di caption).',
    '- topic_tag: 1 kata/frasa singkat bahasa Indonesia tanpa tanda # (contoh: "Rekomendasi Shopee", "Gadget Murah", "Skincare Lokal", "Perlengkapan Rumah") maksimal 30 karakter.',
    '- Kembalikan HANYA JSON valid dengan format:',
    '{ "threads": "...", "x": "...", "topic_tag": "..." }',
  ].join('\n');

  const userPrompt = [
    `Nama produk: ${input.productName}`,
    `Kategori: ${input.category ?? 'Umum'}`,
    `Info harga: ${priceSummary}`,
    input.extraHint ? `Catatan tambahan: ${input.extraHint}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  const response = await client.chat.completions.create({
    model: env.NINEROUTER_CAPTION_MODEL,
    temperature: 0.85,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  });

  const content = response.choices[0]?.message?.content ?? '';
  const parsed = parseJsonFromModel<{
    threads?: string;
    x?: string;
    topic_tag?: string;
  }>(content);

  let threadsCaption = humanizeIndonesianThreadsText((parsed.threads ?? '').trim());
  let xCaption = humanizeIndonesianThreadsText((parsed.x ?? '').trim());

  // Safety enforcement for link placement without ever cutting off the affiliate URL
  if (input.linkMode === 'caption') {
    threadsCaption = fitCaptionWithUrl(threadsCaption, input.shopeeUrl, 495);
    xCaption = fitCaptionWithUrl(xCaption, input.shopeeUrl, 275);
  } else {
    threadsCaption = threadsCaption.replaceAll(input.shopeeUrl, '').trim().slice(0, 495);
    xCaption = xCaption.replaceAll(input.shopeeUrl, '').trim().slice(0, 275);
  }

  const rawTag = sanitizeThreadsTopicTag(parsed.topic_tag ?? input.category ?? 'Rekomendasi Shopee');

  return {
    threads: threadsCaption,
    x: xCaption,
    topicTag: rawTag,
  };
}

export interface GenerateDiscussionInput {
  topic?: string;
  mode?: DiscussionMode;
  trendingContext?: string;
  focusProduct?: string;
  avoidPrevious?: string[];
  settings: BotSettings;
}

const DEFAULT_DISCUSSION_PROMPT =
  'Buat 1 postingan teks pendek khas Threads Indonesia (1-3 kalimat) yang murni obrolan/pertanyaan ringan soal belanja hemat, barang kepake sehari-hari, atau kebiasaan belanja online — 0% jualan, 0% link, 0% hashtag. Pilih acak salah satu sudut pandang: (1) minta rekomendasi produk dengan budget tertentu agar orang-orang ikut spill barang/link andalan mereka di komentar, (2) debat ringan "tim A vs tim B" soal belanja, (3) pengakuan relatable isi keranjang belanja, (4) kebiasaan/trik anti-zonk sebelum beli online, atau (5) barang kecil yang ternyata kepake tiap hari. Bahasa santai seperti teman ngobrol (jangan pakai sapaan kaku seperti "Halo sobat hemat!"), wajib ditutup 1 pertanyaan terbuka yang gampang dibalas.';

const DEFAULT_SPILL_PROMPT =
  'Buat 1 postingan teks pendek khas Threads Indonesia (1-3 kalimat) dengan gaya sedang mencari & meminta rekomendasi produk nyata dari netizen (sebutkan jenis barang yang sedang banyak dicari + kisaran budget wajar atau kriteria awet/anti-zonk). Tujuannya agar pembaca dan kreator lain ramai membalas sambil berbagi pengalaman, merk andalan, atau link produk di kolom komentar. Aturan ketat: terasa 100% organik seperti pembeli biasa yang sedang bingung memilih, JANGAN menyebut kata "affiliate" atau "promosi", cukup akhiri dengan kalimat natural seperti "Yang punya rekomendasi atau link barangnya boleh banget spill di komentar ya 👇". Tanpa link dan tanpa hashtag.';

const DEFAULT_STORY_PROMPT =
  'Buat cerita bersambung (utas / thread) 4 bagian khas Threads Indonesia yang sangat menarik, relatable, emosional atau lucu, dan berpotensi viral/banyak direpost tentang pengalaman belanja online, trik hemat nyata, atau pelajaran menghadapi barang murah vs mahal. Struktur wajib 4 bagian: (1) Hook pembuka yang bikin penasaran & stop scroll, diakhiri ajakan baca lanjut di bawah (🧵👇), (2) Konflik/kejadian nyata yang bikin pembaca merasa relate banget, (3) Titik balik atau 2-3 pelajaran praktis yang langsung berguna & layak di-save, (4) Penutup hangat + 1 pertanyaan terbuka agar pembaca ikut curhat pengalaman mereka di komentar. Bahasa santai seperti cerita ke teman, 0% jualan, 0% link, 0% hashtag.';

/**
 * Generates an organic, non-promotional text-only discussion post (single or 4-part story thread)
 * for Threads & X designed to drive replies, retention, and organic reach.
 */
export async function generateDiscussionPost(
  input: GenerateDiscussionInput,
): Promise<GeneratedCaptions> {
  const env = getEnv();
  const client = getAIClient();

  const mode: DiscussionMode = input.mode ?? 'obrolan';
  const topicText = input.topic?.trim();
  const trendText = input.trendingContext?.trim();
  const focusProduct = input.focusProduct?.trim();
  const avoidList = (input.avoidPrevious ?? [])
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0)
    .slice(-5);

  const avoidBlock =
    avoidList.length > 0
      ? [
          '',
          '=== DILARANG MENGULANG PRODUK / TOPIK DARI DRAFT SEBELUMNYA INI ===',
          ...avoidList.map((prev, i) => `${i + 1}. "${prev.slice(0, 140)}"`),
          '(WAJIB bahas produk/jenis barang & sudut pandang yang BENAR-BENAR BERBEDA dari daftar di atas!)',
        ]
      : [];

  // Mode 3: Cerita Bersambung (4-part viral story thread: 1 main post + 3 chained replies)
  if (mode === 'cerita') {
    const storyInstruction =
      input.settings.caption_prompts?.diskusi_cerita?.trim() || DEFAULT_STORY_PROMPT;

    const systemPrompt = [
      'Kamu adalah storyteller organik di Threads dan X (Twitter) berbahasa Indonesia dengan tema belanja hemat, pengalaman belanja online, dan kehidupan sehari-hari.',
      `Instruksi gaya (cerita bersambung / utas): ${storyInstruction}`,
      '',
      'Aturan wajib:',
      '- Buat TEPAT 4 bagian cerita yang saling menyambung mulus (Part 1 = Post Utama, Part 2-4 = Reply berantai).',
      '- Setiap bagian panjangnya 150-260 karakter (maksimal 270 karakter agar enak dibaca di HP di Threads sekaligus muat rapi di X).',
      '- Part 1 wajib punya hook kuat yang bikin penasaran & akhiri dengan penanda utas ringan seperti "🧵👇" atau "(lanjut di bawah 👇)".',
      '- Part 4 wajib ditutup dengan 1 pertanyaan terbuka yang memancing orang ikut bercerita di kolom komentar.',
      '- 0% jualan, 0% promosi, 0% link/URL, 0% hashtag (#) di dalam teks.',
      ...CASUAL_THREADS_POST_STYLE_RULES,
      '- topic_tag: 1 frasa topik singkat bahasa Indonesia tanpa # (maks 30 karakter, contoh: "Cerita Belanja", "Tips Hemat", "Belanja Online").',
      '- Kembalikan HANYA JSON valid dengan format:',
      '{ "parts": ["bagian 1...", "bagian 2...", "bagian 3...", "bagian 4..."], "topic_tag": "..." }',
    ].join('\n');

    const userParts: string[] = [
      topicText
        ? `Buatkan utas cerita bersambung 4 bagian yang menarik & relatable tentang: "${topicText}".`
        : 'Buatkan utas cerita bersambung 4 bagian yang segar, relatable, dan berpotensi viral untuk pengguna Threads Indonesia.',
    ];
    if (focusProduct) {
      userParts.push(
        '',
        `Fokus produk/objek UTAMA yang WAJIB dijadikan latar cerita kali ini: ${focusProduct}`,
      );
    } else if (trendText) {
      userParts.push(
        '',
        '=== Konteks Tren Minggu Ini di Indonesia (boleh jadikan inspirasi latar cerita secara natural) ===',
        trendText,
      );
    }
    userParts.push(...avoidBlock);

    const response = await client.chat.completions.create({
      model: env.NINEROUTER_CAPTION_MODEL,
      temperature: 0.9,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userParts.join('\n') },
      ],
    });

    const content = response.choices[0]?.message?.content ?? '';
    const parsed = parseJsonFromModel<{
      parts?: string[];
      topic_tag?: string;
    }>(content);

    const parts = (parsed.parts ?? [])
      .map((p) => humanizeIndonesianThreadsText(String(p).trim()).slice(0, 460))
      .filter((p) => p.length > 0)
      .slice(0, 6);

    if (parts.length < 2) {
      throw new Error('AI tidak mengembalikan minimal 2 bagian cerita utas.');
    }

    const topicTag = sanitizeThreadsTopicTag(parsed.topic_tag ?? topicText ?? 'Cerita Belanja');
    return {
      threads: parts[0],
      x: parts[0].slice(0, 275),
      replies: parts.slice(1),
      topicTag,
    };
  }

  const instruction =
    mode === 'spill'
      ? input.settings.caption_prompts?.diskusi_spill?.trim() || DEFAULT_SPILL_PROMPT
      : input.settings.caption_prompts?.diskusi?.trim() || DEFAULT_DISCUSSION_PROMPT;

  const modeExtraRule =
    mode === 'spill'
      ? '- WAJIB berbentuk permintaan rekomendasi barang yang konkret (sebutkan 1 kategori/jenis produk + kriteria atau budget) dan ajak pembaca secara natural untuk spill merk/link produk andalan mereka di kolom komentar (JANGAN sebut kata "affiliate").'
      : '- Jika diberikan konteks tren saat ini, pilih SATU produk/fenomena paling menarik & relatable dari tren tersebut untuk dijadikan bahan obrolan/pertanyaan jujur (misalnya menanyakan pengalaman, apakah worth it, atau minta rekomendasi alternatif lebih hemat).';

  const systemPrompt = [
    'Kamu adalah kreator konten organik di Threads dan X (Twitter) berbahasa Indonesia dengan tema belanja hemat & kebutuhan sehari-hari.',
    `Instruksi gaya (${mode}): ${instruction}`,
    '',
    'Aturan wajib:',
    '- 0% jualan, 0% promosi, 0% link/URL, 0% hashtag (#) di dalam teks.',
    modeExtraRule,
    ...CASUAL_THREADS_POST_STYLE_RULES,
    '- Teks Threads: 1-3 kalimat pendek, maksimal 280 karakter, terasa seperti orang asli sedang ngobrol (maksimal 1-2 emoji natural).',
    '- Teks X: versi ringkas maksimal 240 karakter.',
    '- topic_tag: 1 frasa topik singkat bahasa Indonesia tanpa # (maks 30 karakter, contoh: "Rekomendasi Barang", "Belanja Hemat", "Skincare Lokal").',
    '- Kembalikan HANYA JSON valid dengan format:',
    '{ "threads": "...", "x": "...", "topic_tag": "..." }',
  ].join('\n');

  const userParts: string[] = [
    mode === 'spill'
      ? topicText
        ? `Buatkan 1 post minta rekomendasi / spill produk yang natural tentang: "${topicText}".`
        : 'Buatkan 1 post minta rekomendasi / spill produk yang natural & bikin banyak orang ingin ikut nimbrung berbagi rekomendasi di komentar.'
      : topicText
        ? `Buatkan 1 post diskusi ringan tentang topik/niche: "${topicText}".`
        : 'Buatkan 1 post diskusi ringan yang segar, kontekstual, & relatable untuk pengguna Threads Indonesia.',
  ];

  if (focusProduct) {
    userParts.push(
      '',
      `Fokus produk/objek UTAMA yang WAJIB dibahas di postingan kali ini (bukan produk lain): ${focusProduct}`,
    );
  } else if (trendText) {
    userParts.push(
      '',
      '=== Konteks Tren Minggu Ini di Indonesia (gunakan 1 produk/hal paling relatable sebagai bahan pertanyaan) ===',
      trendText,
    );
  }
  userParts.push(...avoidBlock);

  const response = await client.chat.completions.create({
    model: env.NINEROUTER_CAPTION_MODEL,
    temperature: 0.95,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userParts.join('\n') },
    ],
  });

  const content = response.choices[0]?.message?.content ?? '';
  const parsed = parseJsonFromModel<{
    threads?: string;
    x?: string;
    topic_tag?: string;
  }>(content);

  const threadsText = humanizeIndonesianThreadsText((parsed.threads ?? '').trim()).slice(0, 495);
  const xText = humanizeIndonesianThreadsText(((parsed.x ?? threadsText) || '').trim()).slice(0, 275);
  const topicTag = sanitizeThreadsTopicTag(parsed.topic_tag ?? topicText ?? 'Belanja Hemat');

  if (!threadsText) {
    throw new Error('AI mengembalikan teks diskusi kosong.');
  }

  return {
    threads: threadsText,
    x: xText,
    replies: [],
    topicTag,
  };
}

export interface GenerateSoftSellReplyInput {
  storyParts: string[];
  productHint?: string;
  shopeeUrl: string;
}

/**
 * Generates a subtle, non-spammy final reply for a story thread that organically
 * bridges the story into a Shopee product recommendation link.
 */
export async function generateSoftSellReply(
  input: GenerateSoftSellReplyInput,
): Promise<string> {
  const env = getEnv();
  const client = getAIClient();
  const fallbackBody = input.productHint
    ? `Btw buat yg penasaran sama ${input.productHint} yg aku bahas di atas, ini link tokonya yg amanah kemarin aku cek 👇`
    : 'Btw buat yg penasaran barang yg aku ceritain di atas, link produknya aku taruh di sini ya biar gampang nyarinya 👇';

  try {
    const storyContext = input.storyParts
      .map((p, idx) => `Bagian ${idx + 1}: ${p}`)
      .join('\n');

    const response = await client.chat.completions.create({
      model: env.NINEROUTER_CAPTION_MODEL,
      temperature: 0.8,
      max_tokens: 180,
      messages: [
        {
          role: 'system',
          content: [
            'Kamu menulis 1 reply penutup (soft-selling sangat halus) untuk utas cerita Threads Indonesia.',
            'Aturan wajib:',
            '- Tulis HANYA 1-2 kalimat pendek yg super natural kayak teman berbagi info, BUKAN iklan hard-sell.',
            '- JANGAN sertakan URL, JANGAN pakai hashtag (#), JANGAN pakai kata "affiliate" atau "buruan checkout".',
            ...CASUAL_THREADS_POST_STYLE_RULES,
            '- Maksimal 170 karakter, akhiri dengan ajakan halus seperti "bisa cek di sini ya 👇".',
            '- Kembalikan teks reply langsung tanpa tanda kutip dan tanpa JSON.',
          ].join('\n'),
        },
        {
          role: 'user',
          content: [
            'Ringkasan utas cerita:',
            storyContext,
            '',
            input.productHint
              ? `Produk yang ingin disisipkan secara halus: ${input.productHint}`
              : 'Sisipkan rekomendasi link produk terkait cerita di atas secara halus.',
          ].join('\n'),
        },
      ],
    });

    const raw = humanizeIndonesianThreadsText(
      (response.choices[0]?.message?.content ?? '')
        .replace(/^["'`]+|["'`]+$/g, '')
        .replaceAll(input.shopeeUrl, '')
        .trim(),
    );

    const body = raw.length >= 12 ? raw : fallbackBody;
    return fitCaptionWithUrl(body, input.shopeeUrl, 480);
  } catch (err) {
    console.warn('[ai:softsell] Fallback ke template halus:', err);
    return fitCaptionWithUrl(fallbackBody, input.shopeeUrl, 480);
  }
}

export interface ReplyAssistOption {
  style: 'santai' | 'lucu' | 'membantu';
  text: string;
}

export interface ReplyAssistResult {
  detectedContext: string;
  options: ReplyAssistOption[];
}

export interface GenerateReplyAssistInput {
  postText?: string;
  screenshotBuffer?: Buffer;
  extraHint?: string;
  shopeeUrl?: string | null;
  avoidPrevious?: string[];
}

/**
 * Generates 3 natural Indonesian reply options (Santai, Lucu/Witty, Membantu/Solusi)
 * for replying manually to someone else's viral/trending Threads post via text or screenshot.
 */
export async function generateReplySuggestions(
  input: GenerateReplyAssistInput,
): Promise<ReplyAssistResult> {
  const env = getEnv();
  const client = getAIClient();

  const hasImage = Boolean(input.screenshotBuffer && input.screenshotBuffer.length > 0);
  const postText = input.postText?.trim() ?? '';
  const extraHint = input.extraHint?.trim() ?? '';
  const shopeeUrl = input.shopeeUrl?.trim() || null;
  const avoidList = (input.avoidPrevious ?? [])
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0)
    .slice(-6);

  if (!hasImage && !postText) {
    throw new Error('Kirim teks postingan atau screenshot post Threads yang ingin dibalas.');
  }

  const systemPrompt = [
    'Kamu adalah asisten copywriter pribadi untuk membalas postingan orang lain di Threads Indonesia secara natural, ramah, dan tidak terkesan bot/spam.',
    'Tugasmu: pahami isi & nada postingan target (dari teks atau screenshot yang diberikan), lalu buat TEPAT 3 pilihan balasan singkat yang sangat manusiawi:',
    '1. "santai": ikut nimbrung akrab & relatable seperti teman biasa (0% jualan, 0% link).',
    '2. "lucu": balasan ringan, hangat, sedikit jenaka/witty yang bikin orang tersenyum atau tertarik klik profil (tetap sopan, 0% jualan, 0% link).',
    shopeeUrl
      ? '3. "membantu": jawaban membantu/rekomendasi super halus dan jujur yang cocok disambung dengan link produk di akhir (JANGAN tulis URL sendiri, cukup akhiri dengan kalimat pengantar natural seperti "aku pake yg ini lumayan awet 👇").'
      : '3. "membantu": jawaban paling berguna, informatif, atau kasih tips/solusi praktis terkait isi postingan (0% jualan, 0% link).',
    '',
    'Aturan wajib:',
    '- Setiap balasan 1-2 kalimat pendek, maksimal 210 karakter, enak dibaca di HP.',
    ...CASUAL_THREADS_REPLY_STYLE_RULES,
    '- detected_context: ringkasan sangat singkat (maks 80 karakter) tentang apa yang dibahas di postingan target.',
    '- Kembalikan HANYA JSON valid dengan format:',
    '{ "detected_context": "...", "santai": "...", "lucu": "...", "membantu": "..." }',
  ].join('\n');

  const userLines: string[] = [];
  if (hasImage) {
    userLines.push(
      'Baca teks postingan Threads utama pada screenshot ini, lalu buatkan 3 pilihan balasan yang nyambung dengan konteksnya.',
    );
  }
  if (postText) {
    userLines.push(`Isi postingan target:\n"""\n${postText.slice(0, 1200)}\n"""`);
  }
  if (extraHint) {
    userLines.push(`Catatan tambahan dari pengguna: ${extraHint}`);
  }
  if (avoidList.length > 0) {
    userLines.push(
      '',
      '=== Jangan ulangi kalimat/sudut pandang dari opsi sebelumnya ini ===',
      ...avoidList.map((a, i) => `${i + 1}. "${a.slice(0, 140)}"`),
    );
  }

  let content = '';
  if (hasImage && input.screenshotBuffer) {
    const jpegBuf = await sharp(input.screenshotBuffer)
      .rotate()
      .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82 })
      .toBuffer();

    const response = await client.chat.completions.create({
      model: env.NINEROUTER_VISION_MODEL,
      temperature: 0.9,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: userLines.join('\n') },
            {
              type: 'image_url',
              image_url: { url: `data:image/jpeg;base64,${jpegBuf.toString('base64')}` },
            },
          ],
        },
      ],
    });
    content = response.choices[0]?.message?.content ?? '';
  } else {
    const response = await client.chat.completions.create({
      model: env.NINEROUTER_CAPTION_MODEL,
      temperature: 0.9,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userLines.join('\n') },
      ],
    });
    content = response.choices[0]?.message?.content ?? '';
  }

  const parsed = parseJsonFromModel<{
    detected_context?: string;
    santai?: string;
    lucu?: string;
    membantu?: string;
  }>(content);

  const santaiText = humanizeIndonesianThreadsReply((parsed.santai ?? '').trim()).slice(0, 320);
  const lucuText = humanizeIndonesianThreadsReply((parsed.lucu ?? '').trim()).slice(0, 320);
  let membantuText = humanizeIndonesianThreadsReply((parsed.membantu ?? '').trim()).slice(0, 320);

  if (shopeeUrl && membantuText) {
    membantuText = fitCaptionWithUrl(membantuText.replaceAll(shopeeUrl, '').trim(), shopeeUrl, 450);
  }

  const options: ReplyAssistOption[] = [
    ...(santaiText ? [{ style: 'santai' as const, text: santaiText }] : []),
    ...(lucuText ? [{ style: 'lucu' as const, text: lucuText }] : []),
    ...(membantuText ? [{ style: 'membantu' as const, text: membantuText }] : []),
  ];

  if (options.length === 0) {
    throw new Error('AI tidak mengembalikan opsi balasan. Coba ulangi.');
  }

  const detectedContext = (parsed.detected_context ?? postText.slice(0, 80) ?? 'Postingan Threads')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);

  return {
    detectedContext: detectedContext || 'Postingan Threads',
    options,
  };
}

export type CommentPostKind = 'product' | 'obrolan' | 'spill' | 'cerita';

export function resolveCommentPostKind(
  postType: 'product' | 'discussion' | undefined,
  captionStyle: BotSettings['default_caption_style'] | undefined,
): CommentPostKind {
  if ((postType ?? 'product') === 'product') return 'product';
  if (captionStyle === 'to_the_point') return 'cerita';
  if (captionStyle === 'santai') return 'spill';
  return 'obrolan';
}

export interface CommentHistoryTurn {
  author: string;
  isOwner: boolean;
  text: string;
}

export interface GenerateIncomingCommentReplyInput {
  postTitle: string;
  postKind: CommentPostKind;
  postCaption: string;
  threadReplies?: string[];
  originalPrice?: number | null;
  promoPrice?: number | null;
  discountPercent?: number | null;
  shopeeUrl?: string | null;
  forceIncludeLink?: boolean;
  forceLinkHint?: string;
  conversationHistory?: CommentHistoryTurn[];
  commenterUsername: string;
  commentText: string;
  avoidPrevious?: string[];
}

const EXTERNAL_URL_RE =
  /(?:https?:\/\/\S+|www\.\S+|\b(?:s\.shopee\.co\.id|shopee\.co\.id|shope\.ee|vt\.tiktok\.com|vm\.tiktok\.com|tokopedia\.link|tokopedia\.com|bit\.ly|s\.lazada\.co\.id|blibli\.app\.link)\/\S*)/i;

export function containsExternalUrl(text: string): boolean {
  return EXTERNAL_URL_RE.test(text);
}

/**
 * Conservative heuristic fallback for detecting whether a commenter is genuinely
 * asking for our product link, shop, or price (used only if AI JSON intent parsing fails).
 * Explicitly ignores comments containing external URLs (e.g. other affiliates self-promoting)
 * and casual statements mentioning "beli", "harga", "toko", "spill", or "shopee".
 */
const EXPLICIT_LINK_REQUEST_RE =
  /(?:\b(?:link(?:nya)?|tautan(?:nya)?|etalase(?:nya)?|keranjang(?:\s*kuning)?)\b|\b(?:minta|bagi|share|kasih|kirim|spill|spil|dm|drop|mana|ada)\s+(?:link|tautan|toko|tokonya|produk|barang|etalase)\b|\b(?:beli|order|checkout|co|dapet|dapat)\s*(?:nya\s*)?(?:di\s*mana|dimana|di\s*toko\s*mana)\b|\bmau\s+(?:beli|order|checkout|co)\b|\b(?:toko(?:nya)?|nama\s*toko)\s*(?:apa|mana|dimana|di\s*mana)\b|\b(?:harga(?:nya)?\s*(?:berapa|brp|berapaan|kisaran)|berapa(?:an)?\s*(?:harga|harganya|duit|rp|rupiah)|berapaan|brp(?:an)?)\b)/i;

const SELF_SHARING_LINK_RE =
  /\b(?:cek\s+(?:sekarang|disini|di\s*sini|link\s*ini)|buruan\s+cek|aku\s+(?:ikut\s+)?spill|ikut\s+spill|nih\s+link|ini\s+link|link(?:nya)?\s+(?:di\s*sini|disini))\b/i;

export function isLikelyAskingForLink(commentText: string): boolean {
  const trimmed = commentText.trim();
  if (!trimmed) return false;
  if (containsExternalUrl(trimmed)) return false;
  if (SELF_SHARING_LINK_RE.test(trimmed)) return false;
  return EXPLICIT_LINK_REQUEST_RE.test(trimmed);
}

export type CommentCategory = 'lead' | 'chat' | 'promo';

export interface CommentClassification {
  category: CommentCategory;
  priority: 1 | 2 | 3;
  badge: string;
}

/**
 * Classifies an incoming Threads comment so high-intent buyer inquiries jump to the top
 * of /komen notifications while affiliate self-promo comments are clearly labeled.
 */
export function classifyIncomingComment(commentText: string): CommentClassification {
  if (containsExternalUrl(commentText)) {
    return { category: 'promo', priority: 3, badge: '🔗 NITIP LINK' };
  }
  if (isLikelyAskingForLink(commentText)) {
    return { category: 'lead', priority: 1, badge: '🔥 TANYA LINK/HARGA' };
  }
  return { category: 'chat', priority: 2, badge: '💬 NGOBROL' };
}

/**
 * Meta Threads `POST /{reply_id}/manage_reply?hide=true` only applies to top-level replies
 * directly beneath our root post (not deeply nested sub-replies).
 */
export function isTopLevelThreadsComment(comment: {
  parent_comment_id: string | null;
  root_post_id: string;
}): boolean {
  return !comment.parent_comment_id || comment.parent_comment_id === comment.root_post_id;
}

export function parseIncomingCommentDraftResponse(
  raw: string,
  allowLinkOffer: boolean,
  fallbackIncludeLink: boolean,
): { reply: string; includeLink: boolean } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { reply: '', includeLink: allowLinkOffer && fallbackIncludeLink };
  }

  if (allowLinkOffer) {
    try {
      const parsed = parseJsonFromModel<{ include_link?: unknown; reply?: unknown }>(trimmed);
      if (typeof parsed.reply === 'string' && parsed.reply.trim().length > 0) {
        const reply = parsed.reply.replace(/^["'`]+|["'`]+$/g, '').trim();
        const aiWantsLink =
          parsed.include_link === true ||
          (typeof parsed.include_link === 'string' && parsed.include_link.toLowerCase() === 'true');
        return {
          reply,
          includeLink: aiWantsLink,
        };
      }
    } catch {
      // Handle slightly truncated JSON cleanly so raw JSON braces never leak into Telegram
      const partialReplyMatch = trimmed.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/);
      if (partialReplyMatch && partialReplyMatch[1].trim().length > 0) {
        const unescaped = partialReplyMatch[1].replace(/\\"/g, '"').replace(/\\n/g, '\n').trim();
        const partialInclude = /"include_link"\s*:\s*true\b/i.test(trimmed);
        return {
          reply: unescaped,
          includeLink: partialInclude,
        };
      }
    }
  }

  const cleaned = trimmed.replace(/^["'`]+|["'`]+$/g, '').trim();
  return {
    reply: cleaned,
    includeLink: allowLinkOffer && fallbackIncludeLink,
  };
}

export function buildIncomingCommentReplyPrompts(input: GenerateIncomingCommentReplyInput): {
  systemPrompt: string;
  userPrompt: string;
  allowLinkOffer: boolean;
  shouldIncludeLink: boolean;
  forceLinkMode: boolean;
} {
  const hasShopeeUrl = Boolean(input.shopeeUrl?.trim());
  const forceLinkMode = Boolean(input.forceIncludeLink && hasShopeeUrl);
  const commenterSharedUrl = containsExternalUrl(input.commentText);
  // Hard guardrail: NEVER auto-offer our link if post has none or commenter dropped an external URL,
  // unless the user explicitly clicked "+ Link Produk" (forceLinkMode).
  const allowLinkOffer = forceLinkMode || (hasShopeeUrl && !commenterSharedUrl);
  const shouldIncludeLink = forceLinkMode || (allowLinkOffer && isLikelyAskingForLink(input.commentText));

  const avoidList = (input.avoidPrevious ?? [])
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(-4);

  const roleGuidanceMap: Record<CommentPostKind, string> = {
    product:
      'Konteks post ini adalah REKOMENDASI PRODUK SHOPEE. Jika penanya menanyakan harga/detail, gunakan informasi harga yang tersedia secara akurat dan ramah.',
    obrolan:
      'Konteks post ini adalah OBROLAN ORGANIK SANTAI (0% jualan). Balas akrab seperti teman ngobrol dan boleh lempar 1 pertanyaan balik singkat agar diskusi makin hidup.',
    spill:
      'Konteks post ini adalah POST MINTA REKOMENDASI / SPILL (posisi kamu sedang meminta masukan barang bagus dari netizen). Jika komentator ikut spill merk/produk/link andalannya, ucapkan terima kasih dengan antusias lalu tanyakan 1 detail pemakaian/keawetannya agar mereka senang membalas lagi. Jika komentator ikut nimbrung/ikut nyari juga, balas santai & ajak pantau kolom komentar bareng.',
    cerita:
      'Konteks post ini adalah UTAS CERITA BERSAMBUNG (4 bagian). Pahami keseluruhan alur cerita dari Bagian 1 sampai akhir, lalu balas dengan empatik, hangat, dan nyambung dengan bagian cerita yang sedang ditanggapi komentator.',
  };

  const linkInstruction = forceLinkMode
    ? [
        '- Pemilik akun secara sengaja ingin MENYELIPKAN LINK PRODUK Shopee di akhir balasan ini.',
        '- Tulis balasan ramah yg nyambung dgn komentarnya lalu selipkan rekomendasi produk secara super halus & natural (seperti teman berbagi info, BUKAN iklan hard-sell), diakhiri kalimat pengantar singkat seperti "bisa cek di sini ya kak 👇" TANPA menulis URL sendiri.',
        '- Kembalikan teks balasan langsung tanpa tanda kutip dan tanpa JSON.',
      ].join('\n')
    : allowLinkOffer
      ? [
          '- Post kita memiliki link produk Shopee, TETAPI kamu wajib menilai niat komentator lewat field "include_link":',
          '  • Set "include_link": true HANYA jika komentator secara eksplisit meminta link, menanyakan tempat beli/toko/etalase, atau menanyakan harga/cara order produk yang kita bahas (dan kita belum mengirim linknya di riwayat percakapan sebelumnya). Jika true, akhiri balasan dengan kalimat pengantar halus seperti "cek langsung di sini ya 👇" TANPA menulis URL sendiri.',
          '  • Set "include_link": false jika komentator hanya nimbrung santai, berbagi pengalaman/cerita pribadi (meski menyebut kata "beli", "harga", "toko", atau "Shopee"), ikut merekomendasikan/spill produk lain, menitip promo sendiri, mengucapkan terima kasih, atau komentar umum. Jika false, JANGAN jualan, JANGAN tawarkan link, dan JANGAN tulis URL.',
          '- Kembalikan HANYA JSON valid dengan format persis: { "include_link": true/false, "reply": "teks balasan tanpa URL" }',
        ].join('\n')
      : [
          '- JANGAN jualan, JANGAN tawarkan link, dan JANGAN tulis URL/link. Fokus merespons komentar dengan hangat, natural, dan mendorong obrolan berlanjut (membantu engagement Threads).',
          '- Kembalikan teks balasan langsung tanpa tanda kutip dan tanpa JSON.',
        ].join('\n');

  const hasHistory = Boolean(input.conversationHistory && input.conversationHistory.length > 0);
  const systemPrompt = [
    'Kamu adalah pemilik akun Threads "Chackout Hemat" yang ramah, santai, dan hangat saat membalas komentar netizen di postinganmu sendiri.',
    roleGuidanceMap[input.postKind],
    'Aturan wajib:',
    '- Tulis HANYA 1 balasan singkat (1-2 kalimat, maks 220 karakter) berbahasa Indonesia santai khas Threads.',
    ...CASUAL_THREADS_REPLY_STYLE_RULES,
    ...(hasHistory
      ? [
          '- Perhatikan seluruh riwayat saling balas sebelumnya di cabang komentar ini agar balasanmu 100% nyambung (JANGAN mengulang pertanyaan yg udah dijawab atau mengulang hal yg udah kita katakan sebelumnya). Label @username di riwayat hanya untuk membedakan penutur — JANGAN tulis @username di balasanmu.',
        ]
      : []),
    linkInstruction,
  ].join('\n');

  const kindLabelMap: Record<CommentPostKind, string> = {
    product: 'Post Produk Shopee Affiliate',
    obrolan: 'Post Diskusi / Obrolan Organik',
    spill: 'Post Spill / Minta Rekomendasi',
    cerita: 'Utas Cerita Bersambung',
  };

  const userLines: string[] = [
    `Tipe post kita: ${kindLabelMap[input.postKind]}`,
    `Judul/Topik post kita: ${input.postTitle}`,
  ];

  if (input.postKind === 'product') {
    const priceBits = [
      input.originalPrice ? `Harga normal: ${formatRupiah(input.originalPrice)}` : null,
      input.promoPrice ? `Harga promo/sekarang: ${formatRupiah(input.promoPrice)}` : null,
      input.discountPercent ? `Diskon: ${input.discountPercent}%` : null,
    ].filter(Boolean);
    if (priceBits.length > 0) {
      userLines.push(`Info harga produk: ${priceBits.join(' | ')}`);
    }
  }

  const extraParts = (input.threadReplies ?? []).map((p) => p.trim()).filter(Boolean);
  if (input.postKind === 'cerita' && extraParts.length > 0) {
    const allParts = [input.postCaption.trim(), ...extraParts].filter(Boolean);
    userLines.push('Isi lengkap utas cerita kita:');
    allParts.slice(0, 6).forEach((part, idx) => {
      userLines.push(`[${idx + 1}/${allParts.length}] ${part.slice(0, 260)}`);
    });
  } else {
    userLines.push(`Isi post kita: ${input.postCaption.slice(0, 450)}`);
  }

  // Include the full conversation history of this comment branch (with a generous 4500-char safety budget)
  const historyTurns = (input.conversationHistory ?? []).filter((t) => t.text.trim().length > 0);
  if (historyTurns.length > 0) {
    const formattedTurns: string[] = [];
    let charBudget = 4500;
    // Walk backwards from most recent turn so if a super-long branch exceeds 4500 chars we always keep the latest turns
    for (let i = historyTurns.length - 1; i >= 0; i--) {
      const t = historyTurns[i];
      const line = `${i + 1}. ${t.author}: "${t.text.replace(/\s+/g, ' ').trim().slice(0, 300)}"`;
      if (charBudget - line.length < 0 && formattedTurns.length > 0) break;
      formattedTurns.unshift(line);
      charBudget -= line.length + 1;
    }
    userLines.push(
      '',
      '=== Riwayat percakapan sebelumnya di cabang komentar ini (berurutan dari awal) ===',
      ...formattedTurns,
    );
  }

  userLines.push(
    '',
    hasHistory
      ? `Komentar terbaru yg perlu dibalas (dari @${input.commenterUsername || 'netizen'} — JANGAN sebut username-nya di balasan):`
      : 'Komentar netizen yg perlu dibalas:',
    `"${input.commentText.slice(0, 500)}"`,
  );

  if (forceLinkMode && input.forceLinkHint?.trim()) {
    userLines.push(
      '',
      `Catatan produk yg ingin diselipkan di balasan: ${input.forceLinkHint.trim().slice(0, 200)}`,
    );
  }

  if (avoidList.length > 0) {
    userLines.push(
      '',
      'Buat variasi kalimat yang berbeda dari draf sebelumnya:',
      ...avoidList.map((p, i) => `${i + 1}. "${p.slice(0, 140)}"`),
    );
  }

  return {
    systemPrompt,
    userPrompt: userLines.join('\n'),
    allowLinkOffer,
    shouldIncludeLink,
    forceLinkMode,
  };
}

/**
 * Generates a single warm, conversational Indonesian reply draft tailored to the exact post kind
 * (Produk Affiliate, Obrolan Organik, Spill Rekomendasi, or Utas Cerita + optional Soft-Sell).
 */
export async function generateIncomingCommentReplyDraft(
  input: GenerateIncomingCommentReplyInput,
): Promise<string> {
  const env = getEnv();
  const client = getAIClient();
  const { systemPrompt, userPrompt, allowLinkOffer, shouldIncludeLink, forceLinkMode } =
    buildIncomingCommentReplyPrompts(input);

  try {
    const res = await client.chat.completions.create({
      model: env.NINEROUTER_CAPTION_MODEL,
      temperature: 0.9,
      max_tokens: allowLinkOffer && !forceLinkMode ? 260 : 180,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    });

    const rawContent = res.choices[0]?.message?.content ?? '';
    const parsed = forceLinkMode
      ? { reply: rawContent.replace(/^["'`]+|["'`]+$/g, '').trim(), includeLink: true }
      : parseIncomingCommentDraftResponse(rawContent, allowLinkOffer, shouldIncludeLink);
    let body = humanizeIndonesianThreadsReply(parsed.reply, input.commenterUsername);
    const finalIncludeLink = forceLinkMode || (allowLinkOffer && parsed.includeLink);

    if (!body) {
      body = finalIncludeLink
        ? 'Ini link produknya ya kak, semoga cocok 👇'
        : input.postKind === 'spill'
          ? 'Wah makasih banyak udah spill kak! Itu pemakaiannya awet kah?'
          : 'Makasih banyak udah mampir & komen ya! Boleh banget share pengalamanmu juga 🙌';
    }

    if (finalIncludeLink && input.shopeeUrl) {
      return fitCaptionWithUrl(body.replaceAll(input.shopeeUrl, '').trim(), input.shopeeUrl, 480);
    }
    const cleanBody = input.shopeeUrl ? body.replaceAll(input.shopeeUrl, '').trim() : body;
    return cleanBody.slice(0, 480);
  } catch (err) {
    console.warn('[ai:comment-reply] Fallback template:', err);
    if (shouldIncludeLink && input.shopeeUrl) {
      return fitCaptionWithUrl('Ini link produknya ya kak, bisa langsung cek di sini 👇', input.shopeeUrl, 480);
    }
    return input.postKind === 'spill'
      ? 'Makasih udah ikut spill rekomendasinya kak! Awet dipakai harian gak tuh?'
      : 'Makasih udah komen ya! Setuju banget sih 🙌';
  }
}

export interface ModelCheckResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  reply?: string;
  error?: string;
}

export interface NineRouterTestResult {
  baseUrl: string;
  caption: ModelCheckResult;
  vision: ModelCheckResult;
}

/**
 * Tests both the configured Caption model and Vision model on 9Router.
 * Sends a tiny text ping and a 16x16 orange PNG image ping.
 */
export async function testNineRouterAI(): Promise<NineRouterTestResult> {
  const env = getEnv();
  const client = getAIClient();

  const captionCheck = (async (): Promise<ModelCheckResult> => {
    const start = Date.now();
    try {
      const res = await client.chat.completions.create({
        model: env.NINEROUTER_CAPTION_MODEL,
        temperature: 0,
        max_tokens: 20,
        messages: [{ role: 'user', content: 'Balas hanya dengan kata: OK' }],
      });
      const reply = (res.choices[0]?.message?.content ?? '').trim().slice(0, 60);
      return {
        ok: true,
        model: env.NINEROUTER_CAPTION_MODEL,
        latencyMs: Date.now() - start,
        reply: reply || 'OK',
      };
    } catch (err) {
      return {
        ok: false,
        model: env.NINEROUTER_CAPTION_MODEL,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  })();

  const visionCheck = (async (): Promise<ModelCheckResult> => {
    const start = Date.now();
    try {
      const tinyPng = await sharp({
        create: {
          width: 16,
          height: 16,
          channels: 3,
          background: { r: 238, g: 77, b: 45 },
        },
      })
        .png()
        .toBuffer();

      const res = await client.chat.completions.create({
        model: env.NINEROUTER_VISION_MODEL,
        temperature: 0,
        max_tokens: 20,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Sebutkan warna dominan gambar ini dalam 1 kata.' },
              {
                type: 'image_url',
                image_url: { url: `data:image/png;base64,${tinyPng.toString('base64')}` },
              },
            ],
          },
        ],
      });
      const reply = (res.choices[0]?.message?.content ?? '').trim().slice(0, 60);
      return {
        ok: true,
        model: env.NINEROUTER_VISION_MODEL,
        latencyMs: Date.now() - start,
        reply: reply || 'OK',
      };
    } catch (err) {
      return {
        ok: false,
        model: env.NINEROUTER_VISION_MODEL,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  })();

  const [caption, vision] = await Promise.all([captionCheck, visionCheck]);
  return {
    baseUrl: env.NINEROUTER_BASE_URL,
    caption,
    vision,
  };
}
