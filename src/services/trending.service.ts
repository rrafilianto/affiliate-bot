import OpenAI from 'openai';
import { InlineKeyboard } from 'grammy';
import { getEnv } from '../config/env.js';
import { escapeHtml } from '../telegram/formatters.js';

export interface YouTubeTrendingVideo {
  videoId: string;
  title: string;
  channelTitle: string;
  description: string;
  publishedAt: string;
  viewCount: number;
  likeCount: number;
  url: string;
}

export interface GoogleTrendItem {
  title: string;
  approxTraffic: string | null;
}

export interface SummarizedTrendingProduct {
  name: string;
  whyTrending: string;
  category: string;
  videoUrl: string | null;
  videoViews: number | null;
}

export interface TrendingReport {
  niche: string;
  generatedAt: number;
  youtubeVideos: YouTubeTrendingVideo[];
  googleTrends: GoogleTrendItem[];
  products: SummarizedTrendingProduct[];
  trendAngles: string[];
  warnings: string[];
}

export const TRENDING_NICHES: Array<{ key: string; label: string; query: string }> = [
  {
    key: 'umum',
    label: '🔥 Umum',
    query: 'racun shopee OR rekomendasi shopee OR barang viral shopee',
  },
  {
    key: 'rumah',
    label: '🏠 Rumah Tangga',
    query: 'racun shopee rumah tangga OR perlengkapan dapur viral shopee',
  },
  {
    key: 'skincare',
    label: '✨ Skincare',
    query: 'skincare viral shopee OR rekomendasi skincare shopee',
  },
  {
    key: 'gadget',
    label: '📱 Gadget',
    query: 'gadget murah shopee OR racun shopee elektronik aksesoris hp',
  },
  {
    key: 'bayi',
    label: '👶 Ibu & Bayi',
    query: 'perlengkapan bayi shopee OR rekomendasi produk bayi shopee',
  },
  {
    key: 'fashion',
    label: '👗 Fashion',
    query: 'haul shopee fashion OR outfit viral shopee',
  },
];

const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes cache to conserve free YouTube quota
const trendCache = new Map<string, TrendingReport>();

function decodeXmlEntities(text: string): string {
  return text
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&apos;', "'")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .trim();
}

export function parseGoogleTrendsRss(xml: string): GoogleTrendItem[] {
  const items: GoogleTrendItem[] = [];
  const itemMatches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);

  for (const match of itemMatches) {
    const block = match[1];
    const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
    if (!titleMatch) continue;
    const title = decodeXmlEntities(titleMatch[1]);
    if (!title) continue;

    const trafficMatch = block.match(/<ht:approx_traffic>([\s\S]*?)<\/ht:approx_traffic>/i);
    const approxTraffic = trafficMatch ? decodeXmlEntities(trafficMatch[1]) : null;
    items.push({ title, approxTraffic });
  }

  return items.slice(0, 10);
}

async function fetchGoogleTrendsIndonesia(): Promise<GoogleTrendItem[]> {
  const res = await fetch('https://trends.google.com/trending/rss?geo=ID', {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; AffiliateBot/1.0)',
    },
  });
  if (!res.ok) {
    throw new Error(`Google Trends RSS HTTP ${res.status}`);
  }
  const xml = await res.text();
  return parseGoogleTrendsRss(xml);
}

function buildYouTubeQuery(nicheRaw: string): { nicheLabel: string; query: string } {
  const clean = nicheRaw.trim().toLowerCase();
  if (!clean || clean === 'umum') {
    const def = TRENDING_NICHES[0];
    return { nicheLabel: 'Umum', query: def.query };
  }

  const preset = TRENDING_NICHES.find((n) => n.key === clean);
  if (preset) {
    return { nicheLabel: preset.label.replace(/^[^\w]+\s*/, ''), query: preset.query };
  }

  return {
    nicheLabel: nicheRaw.trim(),
    query: `racun shopee ${nicheRaw.trim()} OR rekomendasi ${nicheRaw.trim()} shopee`,
  };
}

async function fetchYouTubeTrendingVideos(query: string): Promise<YouTubeTrendingVideo[]> {
  const env = getEnv();
  if (!env.YOUTUBE_API_KEY) {
    throw new Error('YOUTUBE_API_KEY belum diisi di .env');
  }

  const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  // Step 1: 1x search.list call (fetches top 15 videos in last 7 days by viewCount in Indonesia)
  const searchUrl = new URL('https://www.googleapis.com/youtube/v3/search');
  searchUrl.searchParams.set('part', 'snippet');
  searchUrl.searchParams.set('type', 'video');
  searchUrl.searchParams.set('regionCode', 'ID');
  searchUrl.searchParams.set('relevanceLanguage', 'id');
  searchUrl.searchParams.set('order', 'viewCount');
  searchUrl.searchParams.set('publishedAfter', sevenDaysAgo);
  searchUrl.searchParams.set('maxResults', '15');
  searchUrl.searchParams.set('q', query);
  searchUrl.searchParams.set('key', env.YOUTUBE_API_KEY);

  const searchRes = await fetch(searchUrl.toString());
  const searchText = await searchRes.text();
  if (!searchRes.ok) {
    throw new Error(`YouTube search API (${searchRes.status}): ${searchText.slice(0, 220)}`);
  }

  const searchJson = JSON.parse(searchText) as {
    items?: Array<{ id?: { videoId?: string } }>;
  };

  const videoIds = (searchJson.items ?? [])
    .map((it) => it.id?.videoId)
    .filter((id): id is string => Boolean(id));

  if (videoIds.length === 0) {
    return [];
  }

  // Step 2: 1x videos.list batch call (1 unit from 10k general pool) for full description + stats
  const videosUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
  videosUrl.searchParams.set('part', 'snippet,statistics');
  videosUrl.searchParams.set('id', videoIds.join(','));
  videosUrl.searchParams.set('key', env.YOUTUBE_API_KEY);

  const vidRes = await fetch(videosUrl.toString());
  const vidText = await vidRes.text();
  if (!vidRes.ok) {
    throw new Error(`YouTube videos API (${vidRes.status}): ${vidText.slice(0, 220)}`);
  }

  const vidJson = JSON.parse(vidText) as {
    items?: Array<{
      id: string;
      snippet?: {
        title?: string;
        channelTitle?: string;
        description?: string;
        publishedAt?: string;
      };
      statistics?: {
        viewCount?: string;
        likeCount?: string;
      };
    }>;
  };

  return (vidJson.items ?? [])
    .map((v) => ({
      videoId: v.id,
      title: (v.snippet?.title ?? '').trim(),
      channelTitle: (v.snippet?.channelTitle ?? '').trim(),
      description: (v.snippet?.description ?? '').trim(),
      publishedAt: v.snippet?.publishedAt ?? '',
      viewCount: Number(v.statistics?.viewCount ?? 0) || 0,
      likeCount: Number(v.statistics?.likeCount ?? 0) || 0,
      url: `https://youtu.be/${v.id}`,
    }))
    .filter((v) => v.title.length > 0)
    .sort((a, b) => b.viewCount - a.viewCount)
    .slice(0, 10);
}

function parseJsonObject<T>(raw: string): T {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`Respons AI trending bukan JSON valid: ${trimmed.slice(0, 180)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1)) as T;
}

async function synthesizeTrendsWithAI(
  nicheLabel: string,
  videos: YouTubeTrendingVideo[],
  googleTrends: GoogleTrendItem[],
): Promise<{ products: SummarizedTrendingProduct[]; trendAngles: string[] }> {
  const env = getEnv();
  const client = new OpenAI({
    baseURL: env.NINEROUTER_BASE_URL,
    apiKey: env.NINEROUTER_API_KEY,
  });

  const videoContext = videos
    .map((v, i) => {
      const descSnippet = v.description.replace(/\s+/g, ' ').slice(0, 260);
      return `[${i + 1}] Judul: ${v.title} | Views: ${v.viewCount.toLocaleString('id-ID')} | Channel: ${v.channelTitle} | Deskripsi: ${descSnippet}`;
    })
    .join('\n');

  const gTrendsContext = googleTrends
    .map((t, i) => `${i + 1}. ${t.title}${t.approxTraffic ? ` (${t.approxTraffic})` : ''}`)
    .join('\n');

  const systemPrompt = [
    'Kamu adalah analis riset produk affiliate Shopee Indonesia.',
    'Tugasmu: baca daftar video YouTube Indonesia 7 hari terakhir yang paling banyak ditonton + daftar Google Trends Indonesia hari ini, lalu ekstrak 5 sampai 7 produk/barang spesifik yang paling potensial untuk dipromosikan di Shopee Affiliate.',
    'Aturan wajib:',
    '- Fokus ke nama produk atau jenis barang nyata yang bisa dicari di Shopee (jangan mengarang barang yang tidak ada di sumber).',
    '- Jika 1 video membahas beberapa barang, pilih barang yang paling menarik/spesifik.',
    '- Untuk trend_angles: pilih 0-2 tren dari Google Trends Indonesia HANYA jika relevan untuk ide konten/produk/diskusi (jika semua berita politik/bola/tidak relevan, isi array kosong []).',
    '- Kembalikan HANYA JSON valid dengan struktur:',
    '{',
    '  "products": [',
    '    { "name": "Nama produk singkat & spesifik", "why_trending": "1 kalimat singkat kenapa menarik/kepake", "category": "Kategori", "video_index": 1 }',
    '  ],',
    '  "trend_angles": ["Ide singkat jika relevan"]',
    '}',
  ].join('\n');

  const userPrompt = [
    `Niche yang dicari: ${nicheLabel}`,
    '',
    '=== Video YouTube Terpopuler 7 Hari Terakhir (ID) ===',
    videoContext || '(Tidak ada video YouTube)',
    '',
    '=== Google Trends Indonesia Hari Ini ===',
    gTrendsContext || '(Tidak ada data Google Trends)',
  ].join('\n');

  const response = await client.chat.completions.create({
    model: env.NINEROUTER_CAPTION_MODEL,
    temperature: 0.3,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
  });

  const raw = response.choices[0]?.message?.content ?? '';
  const parsed = parseJsonObject<{
    products?: Array<{
      name?: string;
      why_trending?: string;
      category?: string;
      video_index?: number;
    }>;
    trend_angles?: string[];
  }>(raw);

  const products: SummarizedTrendingProduct[] = (parsed.products ?? [])
    .filter((p) => Boolean(p.name && p.name.trim()))
    .slice(0, 7)
    .map((p) => {
      const idx = Number(p.video_index);
      const matchedVideo =
        Number.isInteger(idx) && idx >= 1 && idx <= videos.length ? videos[idx - 1] : null;
      return {
        name: p.name!.trim(),
        whyTrending: (p.why_trending ?? '').trim() || 'Ramai dibahas di video review minggu ini.',
        category: (p.category ?? nicheLabel).trim(),
        videoUrl: matchedVideo?.url ?? null,
        videoViews: matchedVideo?.viewCount ?? null,
      };
    });

  const trendAngles = (parsed.trend_angles ?? [])
    .map((s) => String(s).trim())
    .filter((s) => s.length > 0)
    .slice(0, 3);

  return { products, trendAngles };
}

export function formatCompactViews(views: number): string {
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1).replace('.0', '')}jt`;
  if (views >= 1_000) return `${(views / 1_000).toFixed(1).replace('.0', '')}rb`;
  return String(views);
}

export async function fetchTrendingReport(
  nicheRaw = '',
  options?: { forceRefresh?: boolean },
): Promise<TrendingReport> {
  const { nicheLabel, query } = buildYouTubeQuery(nicheRaw);
  const cacheKey = nicheLabel.toLowerCase();

  if (!options?.forceRefresh) {
    const cached = trendCache.get(cacheKey);
    if (cached && Date.now() - cached.generatedAt < CACHE_TTL_MS) {
      return cached;
    }
  }

  const warnings: string[] = [];

  const [ytRes, gtRes] = await Promise.allSettled([
    fetchYouTubeTrendingVideos(query),
    fetchGoogleTrendsIndonesia(),
  ]);

  const youtubeVideos = ytRes.status === 'fulfilled' ? ytRes.value : [];
  if (ytRes.status === 'rejected') {
    warnings.push(
      `YouTube: ${ytRes.reason instanceof Error ? ytRes.reason.message : String(ytRes.reason)}`,
    );
  }

  const googleTrends = gtRes.status === 'fulfilled' ? gtRes.value : [];
  if (gtRes.status === 'rejected') {
    warnings.push(
      `Google Trends: ${gtRes.reason instanceof Error ? gtRes.reason.message : String(gtRes.reason)}`,
    );
  }

  let products: SummarizedTrendingProduct[] = [];
  let trendAngles: string[] = [];

  if (youtubeVideos.length > 0 || googleTrends.length > 0) {
    try {
      const aiRes = await synthesizeTrendsWithAI(nicheLabel, youtubeVideos, googleTrends);
      products = aiRes.products;
      trendAngles = aiRes.trendAngles;
    } catch (err) {
      warnings.push(
        `AI Ringkasan gagal (menampilkan data mentah): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const report: TrendingReport = {
    niche: nicheLabel,
    generatedAt: Date.now(),
    youtubeVideos,
    googleTrends,
    products,
    trendAngles,
    warnings,
  };

  if (youtubeVideos.length > 0 || googleTrends.length > 0) {
    trendCache.set(cacheKey, report);
  }

  return report;
}

export function formatTrendingHtml(report: TrendingReport): string {
  const lines: string[] = [
    `🔥 <b>Riset Produk Trending — ${escapeHtml(report.niche)}</b>`,
    '<i>Sumber: YouTube Indonesia (7 hari terakhir) + Google Trends ID</i>',
    '',
  ];

  if (report.products.length > 0) {
    lines.push('<b>🛍️ Produk yang Lagi Ramai Dibahas:</b>');
    report.products.forEach((p, idx) => {
      const viewsPart = p.videoViews ? ` (${formatCompactViews(p.videoViews)} views)` : '';
      const linkPart = p.videoUrl
        ? ` — <a href="${escapeHtml(p.videoUrl)}">Referensi${viewsPart}</a>`
        : '';
      lines.push(`${idx + 1}. <b>${escapeHtml(p.name)}</b> [${escapeHtml(p.category)}]`);
      lines.push(`   ${escapeHtml(p.whyTrending)}${linkPart}`);
    });
  } else if (report.youtubeVideos.length > 0) {
    lines.push('<b>🎬 Video Review/Racun Shopee Terpopuler (7 Hari):</b>');
    report.youtubeVideos.slice(0, 6).forEach((v, idx) => {
      lines.push(
        `${idx + 1}. <a href="${escapeHtml(v.url)}">${escapeHtml(v.title.slice(0, 80))}</a> (${formatCompactViews(v.viewCount)} views)`,
      );
    });
  } else {
    lines.push('<i>Belum ada hasil video YouTube yang ditemukan untuk niche ini.</i>');
  }

  if (report.trendAngles.length > 0) {
    lines.push('');
    lines.push('<b>💡 Sudut Tren Google Indonesia (Bisa Jadi Ide /diskusi):</b>');
    for (const angle of report.trendAngles) {
      lines.push(`• ${escapeHtml(angle)}`);
    }
  } else if (report.googleTrends.length > 0) {
    const topFive = report.googleTrends
      .slice(0, 5)
      .map((t) => `${escapeHtml(t.title)}${t.approxTraffic ? ` (${escapeHtml(t.approxTraffic)})` : ''}`)
      .join(' • ');
    lines.push('');
    lines.push(`<b>📈 Google Trends ID Hari Ini:</b>\n${topFive}`);
  }

  if (report.warnings.length > 0) {
    lines.push('');
    lines.push('<b>⚠️ Catatan:</b>');
    for (const w of report.warnings.slice(0, 2)) {
      lines.push(`• <code>${escapeHtml(w.slice(0, 160))}</code>`);
    }
  }

  lines.push('');
  lines.push('<i>Tips: Cari produk menarik di aplikasi Shopee Affiliate → kirim foto + format (/format) ke sini.</i>');
  return lines.join('\n');
}

export interface TrendingFocusItem {
  name: string;
  category: string;
  detail: string;
  promptLine: string;
  index: number;
  total: number;
}

const FALLBACK_DIVERSE_CATEGORIES = [
  'Peralatan Dapur & Masak Praktis di bawah 100rb',
  'Organizer & Perlengkapan Kamar/Rumah Hemat Ruang',
  'Gadget & Aksesoris HP Harian (charger, kabel, stand, TWS)',
  'Skincare, Sunscreen & Bodycare Lokal Ramah Kantong',
  'Perlengkapan Kebersihan Rumah & Laundry Praktis',
  'Botol Minum, Tumbler & Kotak Bekal Anti Bocor',
  'Fashion Harian, Tas Kerja & Sandal Nyaman Murah',
  'Lampu Tidur, Kipas Portable & Elektronik Mini Hemat Listrik',
];

/**
 * Picks a specific trending product/angle by rotating through the trending report using `cursor`.
 * Once all trending candidates in the cached report have been visited (cursor >= total),
 * returns a fresh rotating category/angle for general mode so repeated clicks never get stuck on product #1.
 */
export function pickTrendingFocus(
  report: TrendingReport,
  cursor: number,
  options?: { allowFallbackCategories?: boolean },
): TrendingFocusItem | null {
  const candidates: Array<{ name: string; category: string; detail: string }> = [];

  for (const p of report.products) {
    if (p.name.trim()) {
      candidates.push({
        name: p.name.trim(),
        category: p.category || report.niche,
        detail: p.whyTrending || 'Sedang banyak direview minggu ini',
      });
    }
  }

  if (candidates.length === 0) {
    for (const v of report.youtubeVideos.slice(0, 6)) {
      if (v.title.trim()) {
        candidates.push({
          name: v.title.trim().slice(0, 70),
          category: report.niche,
          detail: `Video populer oleh ${v.channelTitle} (${formatCompactViews(v.viewCount)} views)`,
        });
      }
    }
  }

  for (const angle of report.trendAngles.slice(0, 2)) {
    if (angle.trim()) {
      candidates.push({
        name: angle.trim().slice(0, 60),
        category: report.niche,
        detail: 'Tren pencarian Google Indonesia hari ini',
      });
    }
  }

  const safeCursor = Math.max(0, Math.floor(cursor));

  // If user cycled past all cached trending items on general niche, rotate through diverse daily categories
  if (
    options?.allowFallbackCategories &&
    (candidates.length === 0 || safeCursor >= candidates.length)
  ) {
    const fallbackIdx =
      (safeCursor - candidates.length + FALLBACK_DIVERSE_CATEGORIES.length) %
      FALLBACK_DIVERSE_CATEGORIES.length;
    const cat = FALLBACK_DIVERSE_CATEGORIES[fallbackIdx];
    return {
      name: cat.split('(')[0].trim(),
      category: 'Umum',
      detail: 'Kategori kebutuhan harian populer di Shopee Indonesia',
      promptLine: `${cat} — pilih 1 contoh barang spesifik yang sangat relatable & sering dicari orang Indonesia`,
      index: safeCursor,
      total: candidates.length + FALLBACK_DIVERSE_CATEGORIES.length,
    };
  }

  if (candidates.length === 0) return null;

  const idx = safeCursor % candidates.length;
  const picked = candidates[idx];
  return {
    name: picked.name,
    category: picked.category,
    detail: picked.detail,
    promptLine: `${picked.name} (${picked.category}) — ${picked.detail}`,
    index: idx,
    total: candidates.length,
  };
}

export function buildTrendingContextSnippet(report: TrendingReport): string {
  const parts: string[] = [];

  if (report.products.length > 0) {
    parts.push('Produk lagi viral di YouTube Indonesia 7 hari terakhir:');
    for (const p of report.products.slice(0, 5)) {
      parts.push(`- ${p.name} (${p.category}): ${p.whyTrending}`);
    }
  } else if (report.youtubeVideos.length > 0) {
    parts.push('Judul video review/racun Shopee terpopuler 7 hari terakhir:');
    for (const v of report.youtubeVideos.slice(0, 5)) {
      parts.push(`- ${v.title}`);
    }
  }

  if (report.trendAngles.length > 0) {
    parts.push('Sudut tren Google Indonesia hari ini:');
    for (const angle of report.trendAngles.slice(0, 2)) {
      parts.push(`- ${angle}`);
    }
  }

  return parts.join('\n').trim();
}

export interface YouTubeDiagnosticResult {
  configured: boolean;
  ok: boolean;
  latencyMs: number;
  sampleTitle?: string;
  error?: string;
}

export interface GoogleTrendsDiagnosticResult {
  ok: boolean;
  latencyMs: number;
  itemCount?: number;
  topTrend?: string;
  error?: string;
}

/**
 * Lightweight 1-unit diagnostic check for YouTube Data API v3 (uses videos.list chart=mostPopular,
 * costing only 1 quota unit instead of 100 units for search.list).
 */
export async function testYouTubeTrendsAccess(): Promise<YouTubeDiagnosticResult> {
  const env = getEnv();
  const start = Date.now();
  if (!env.YOUTUBE_API_KEY) {
    return {
      configured: false,
      ok: false,
      latencyMs: 0,
      error: 'YOUTUBE_API_KEY belum diisi di .env',
    };
  }

  try {
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('chart', 'mostPopular');
    url.searchParams.set('regionCode', 'ID');
    url.searchParams.set('maxResults', '1');
    url.searchParams.set('key', env.YOUTUBE_API_KEY);

    const res = await fetch(url.toString());
    const text = await res.text();
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } };
        if (parsed.error?.message) msg = `HTTP ${res.status}: ${parsed.error.message}`;
      } catch {
        msg = `HTTP ${res.status}: ${text.slice(0, 160)}`;
      }
      return {
        configured: true,
        ok: false,
        latencyMs: Date.now() - start,
        error: msg,
      };
    }

    const json = JSON.parse(text) as {
      items?: Array<{ snippet?: { title?: string } }>;
    };
    const sampleTitle = (json.items?.[0]?.snippet?.title ?? '').trim().slice(0, 70) || undefined;
    return {
      configured: true,
      ok: true,
      latencyMs: Date.now() - start,
      sampleTitle,
    };
  } catch (err) {
    return {
      configured: true,
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Diagnostic check for Google Trends Indonesia RSS feed (free, no API key required).
 */
export async function testGoogleTrendsAccess(): Promise<GoogleTrendsDiagnosticResult> {
  const start = Date.now();
  try {
    const items = await fetchGoogleTrendsIndonesia();
    if (items.length === 0) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        itemCount: 0,
        error: 'Feed RSS merespons kosong (0 item tren)',
      };
    }
    const top = items[0];
    const topTrend = top.approxTraffic ? `${top.title} (${top.approxTraffic})` : top.title;
    return {
      ok: true,
      latencyMs: Date.now() - start,
      itemCount: items.length,
      topTrend: topTrend.slice(0, 70),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function buildTrendingKeyboard(activeNicheKey = 'umum'): InlineKeyboard {
  const kb = new InlineKeyboard();
  TRENDING_NICHES.forEach((n, idx) => {
    const mark = n.key === activeNicheKey ? '✓ ' : '';
    kb.text(`${mark}${n.label}`, `trend:${n.key}`);
    if (idx % 2 === 1) kb.row();
  });
  kb.text('💬 Post Diskusi', `trend:discuss:${activeNicheKey}`)
    .text('🎯 Post Spill', `trend:spill:${activeNicheKey}`)
    .row()
    .text('📖 Utas Cerita Bersambung', `trend:story:${activeNicheKey}`)
    .row()
    .text('🔄 Refresh', `trend:refresh:${activeNicheKey}`)
    .text('❌ Tutup', 'ui:close');
  return kb;
}
