export interface ParsedStockArgs {
  count: number;
  topic: string;
  clamped: boolean;
}

/**
 * Parses `/stok [count] [topic]` arguments cleanly.
 * Examples: "" -> 3/'', "5" -> 5/'', "4 skincare" -> 4/'skincare', "gadget" -> 3/'gadget'.
 */
export function parseStockCommandArgs(raw: string): ParsedStockArgs {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { count: 3, topic: '', clamped: false };
  }

  const match = trimmed.match(/^(-?\d+)(?:\s+(.*))?$/);
  if (match) {
    const parsed = Number(match[1]);
    const topic = (match[2] ?? '').trim();
    if (parsed < 1) {
      return { count: 1, topic, clamped: true };
    }
    if (parsed > 6) {
      return { count: 6, topic, clamped: true };
    }
    return { count: parsed, topic, clamped: false };
  }

  return { count: 3, topic: trimmed, clamped: false };
}

export type ParsedReportDaysResult =
  | { ok: true; days: number }
  | { ok: false; error: string };

/**
 * Parses `/report [days]` arguments (default 7, allowed range 1..90).
 * Accepts "14", "14h", or "14 hari".
 */
export function parseReportDaysArg(raw: string): ParsedReportDaysResult {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) {
    return { ok: true, days: 7 };
  }
  const match = trimmed.match(/^(\d+)(?:\s*(?:h|hari|d|days?))?$/);
  if (!match) {
    return {
      ok: false,
      error: 'Format salah. Gunakan angka 1–90 hari (contoh: <code>/report</code>, <code>/report 14</code>, atau <code>/report 30</code>).',
    };
  }
  const days = Number(match[1]);
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    return {
      ok: false,
      error: 'Rentang hari laporan harus antara <b>1 sampai 90 hari</b>.',
    };
  }
  return { ok: true, days };
}

export interface ParsedProductInput {
  productName: string | null;
  originalPrice: number | null;
  promoPrice: number | null;
  discountPercent: number | null;
  category: string | null;
  notes: string | null;
  shopeeUrl: string | null;
}

const SHOPEE_URL_RE =
  /https?:\/\/(?:www\.)?(?:s\.shopee\.co\.id|shope\.ee|shopee\.co\.id|shp\.ee)\/[^\s<>()]+/i;

const GENERIC_URL_RE = /https?:\/\/[^\s<>()]+/i;

const PRICE_PATTERN =
  /(?:rp\.?\s*)?(?:\d+(?:[.,]\d+)?\s*(?:jt|juta|k|rb|ribu)|\d{1,3}(?:[.,]\d{3})+|\b\d{4,9}\b)/gi;

export function extractShopeeUrl(text: string): string | null {
  const shopeeMatch = text.match(SHOPEE_URL_RE);
  if (shopeeMatch) {
    return cleanUrl(shopeeMatch[0]);
  }
  const genericMatch = text.match(GENERIC_URL_RE);
  if (genericMatch && /shopee|shope\.ee|shp\.ee/i.test(genericMatch[0])) {
    return cleanUrl(genericMatch[0]);
  }
  return null;
}

function cleanUrl(raw: string): string {
  return raw.replace(/[),.;!?]+$/, '');
}

/**
 * Parses Indonesian price tokens like:
 * - "250k", "129.5k", "129,5k"
 * - "250rb", "129ribu"
 * - "1.2jt", "1,5jt"
 * - "Rp250.000", "Rp 129.000", "129000"
 */
export function parsePriceToken(token: string): number | null {
  const normalized = token.trim().toLowerCase().replace(/^rp\.?\s*/i, '');
  if (!normalized) return null;

  const jtMatch = normalized.match(/^(\d+(?:[.,]\d+)?)\s*(?:jt|juta)$/);
  if (jtMatch) {
    const val = Number(jtMatch[1].replace(',', '.'));
    return Number.isFinite(val) ? Math.round(val * 1_000_000) : null;
  }

  const kMatch = normalized.match(/^(\d+(?:[.,]\d+)?)\s*(?:k|rb|ribu)$/);
  if (kMatch) {
    const val = Number(kMatch[1].replace(',', '.'));
    return Number.isFinite(val) ? Math.round(val * 1_000) : null;
  }

  const plainMatch = normalized.match(/^(\d{1,3}(?:[.,]\d{3})+|\d{4,9})$/);
  if (plainMatch) {
    const digits = plainMatch[1].replace(/[.,]/g, '');
    const val = Number(digits);
    return Number.isFinite(val) && val >= 100 ? val : null;
  }

  return null;
}

function extractPricesFromText(text: string): number[] {
  const matches = [...text.matchAll(PRICE_PATTERN)];
  const prices: number[] = [];
  for (const m of matches) {
    const parsed = parsePriceToken(m[0]);
    if (parsed !== null) {
      prices.push(parsed);
    }
  }
  return prices;
}

export function calculateDiscountPercent(
  originalPrice: number | null,
  promoPrice: number | null,
): number | null {
  if (!originalPrice || !promoPrice || originalPrice <= promoPrice) {
    return null;
  }
  const pct = Math.round(((originalPrice - promoPrice) / originalPrice) * 100);
  return pct > 0 && pct < 100 ? pct : null;
}

export function formatRupiah(amount: number | null | undefined): string {
  if (amount == null || !Number.isFinite(amount) || amount <= 0) return '-';
  return `Rp${Math.round(amount).toLocaleString('id-ID')}`;
}

function normalizePrices(
  originalPrice: number | null,
  promoPrice: number | null,
): { originalPrice: number | null; promoPrice: number | null; discountPercent: number | null } {
  // If user only filled Harga Asli (for non-discount product), show it as active price with no strikethrough
  if (originalPrice !== null && promoPrice === null) {
    return { originalPrice: null, promoPrice: originalPrice, discountPercent: null };
  }
  if (originalPrice !== null && promoPrice !== null) {
    if (originalPrice === promoPrice) {
      return { originalPrice: null, promoPrice, discountPercent: null };
    }
    const high = Math.max(originalPrice, promoPrice);
    const low = Math.min(originalPrice, promoPrice);
    return {
      originalPrice: high,
      promoPrice: low,
      discountPercent: calculateDiscountPercent(high, low),
    };
  }
  return { originalPrice: null, promoPrice, discountPercent: null };
}

export type ParsePriceLineResult =
  | {
      ok: true;
      originalPrice: number | null;
      promoPrice: number | null;
      discountPercent: number | null;
    }
  | { ok: false; error: string };

/**
 * Parses a standalone price edit string from conversational input:
 * - "299k -> 149k" or "299k 149k" (discount)
 * - "89k" or "Rp89.000" (no discount)
 * - "hapus" / "none" / "-" (clear prices)
 */
export function parsePriceInputLine(raw: string): ParsePriceLineResult {
  const trimmed = raw.trim().toLowerCase();
  if (['hapus', 'none', 'kosong', '-'].includes(trimmed)) {
    return { ok: true, originalPrice: null, promoPrice: null, discountPercent: null };
  }

  const prices = extractPricesFromText(raw);
  if (prices.length === 0) {
    return {
      ok: false,
      error: 'Harga tidak terbaca. Contoh: 299k -> 149k (diskon), 89k (non-diskon), atau hapus.',
    };
  }

  if (prices.length === 1) {
    return { ok: true, originalPrice: null, promoPrice: prices[0], discountPercent: null };
  }

  const norm = normalizePrices(prices[0], prices[1]);
  return { ok: true, ...norm };
}

/**
 * Parses structured Telegram product submission (Opsi 1 primary format):
 *   Nama: Earbuds Wireless ANC Pro
 *   Harga Asli: 299k
 *   Harga Promo: 149k
 *   Catatan: baterai awet 30 jam
 *   Link: https://s.shopee.co.id/xxxx
 *
 * Also supports friendly aliases (Normal/Promo, Harga: 299k -> 149k, Harga: 149k, Kategori:)
 * and compact unlabeled multiline format:
 *   Earbuds Wireless ANC Pro
 *   299k -> 149k
 *   https://s.shopee.co.id/xxxx
 */
export function parseProductSubmissionText(rawText: string): ParsedProductInput {
  const text = rawText.trim();
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  let productName: string | null = null;
  let originalPrice: number | null = null;
  let promoPrice: number | null = null;
  let category: string | null = null;
  const noteParts: string[] = [];
  let shopeeUrl = extractShopeeUrl(text);

  const unlabeledLines: string[] = [];
  let hasAnyLabeledField = false;

  for (const line of lines) {
    const labelMatch = line.match(/^([a-zA-Z\s]{2,20})\s*:\s*(.*)$/);
    if (labelMatch) {
      const key = labelMatch[1].trim().toLowerCase().replace(/\s+/g, ' ');
      const val = labelMatch[2].trim();

      if (['nama', 'nama produk', 'produk', 'judul', 'item'].includes(key)) {
        hasAnyLabeledField = true;
        if (val) productName = val;
        continue;
      }

      if (['harga asli', 'harga normal', 'normal', 'asli'].includes(key)) {
        hasAnyLabeledField = true;
        const prices = extractPricesFromText(val);
        if (prices.length >= 1) originalPrice = prices[0];
        continue;
      }

      if (['harga promo', 'promo', 'harga diskon'].includes(key)) {
        hasAnyLabeledField = true;
        const prices = extractPricesFromText(val);
        if (prices.length >= 1) promoPrice = prices[0];
        continue;
      }

      if (['harga', 'price'].includes(key)) {
        hasAnyLabeledField = true;
        const prices = extractPricesFromText(val);
        if (prices.length >= 2) {
          originalPrice = Math.max(prices[0], prices[1]);
          promoPrice = Math.min(prices[0], prices[1]);
        } else if (prices.length === 1) {
          promoPrice = prices[0];
        }
        continue;
      }

      if (['catatan', 'note', 'notes', 'deskripsi', 'keunggulan', 'info'].includes(key)) {
        hasAnyLabeledField = true;
        if (val) noteParts.push(val);
        continue;
      }

      if (['kategori', 'category'].includes(key)) {
        hasAnyLabeledField = true;
        if (val) category = val;
        continue;
      }

      if (['link', 'url', 'shopee', 'link shopee'].includes(key)) {
        hasAnyLabeledField = true;
        const urlInVal = extractShopeeUrl(val);
        if (urlInVal) shopeeUrl = urlInVal;
        continue;
      }
    }

    unlabeledLines.push(line);
  }

  // Fallback parsing for unlabeled lines (quick format without labels)
  if (!hasAnyLabeledField && unlabeledLines.length > 0) {
    for (const line of unlabeledLines) {
      const urlInLine = extractShopeeUrl(line);
      const lineWithoutUrl = urlInLine ? line.replace(urlInLine, ' ').trim() : line;
      if (!lineWithoutUrl) continue;

      const prices = extractPricesFromText(lineWithoutUrl);
      const leftover = lineWithoutUrl
        .replace(PRICE_PATTERN, ' ')
        .replace(/->|=>|→|>|\|/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      // Pure price line (e.g. "299k -> 149k" or "Rp89.000")
      if (prices.length > 0 && leftover.length < 3) {
        if (prices.length >= 2) {
          originalPrice = Math.max(prices[0], prices[1]);
          promoPrice = Math.min(prices[0], prices[1]);
        } else if (promoPrice === null) {
          promoPrice = prices[0];
        }
        continue;
      }

      // First descriptive line becomes productName
      if (!productName) {
        if (prices.length > 0 && originalPrice === null && promoPrice === null) {
          if (prices.length >= 2) {
            originalPrice = Math.max(prices[0], prices[1]);
            promoPrice = Math.min(prices[0], prices[1]);
          } else {
            promoPrice = prices[0];
          }
          productName = leftover.length >= 3 ? leftover : lineWithoutUrl;
        } else {
          productName = lineWithoutUrl;
        }
      } else {
        noteParts.push(lineWithoutUrl);
      }
    }
  } else if (hasAnyLabeledField && unlabeledLines.length > 0) {
    // Allow extra notes lines under labeled format (ignoring pure URL lines)
    for (const line of unlabeledLines) {
      const urlInLine = extractShopeeUrl(line);
      const lineWithoutUrl = urlInLine ? line.replace(urlInLine, ' ').trim() : line;
      if (lineWithoutUrl) {
        noteParts.push(lineWithoutUrl);
      }
    }
  }

  const normalized = normalizePrices(originalPrice, promoPrice);

  return {
    productName: productName ? productName.replace(/\s+/g, ' ').trim() : null,
    originalPrice: normalized.originalPrice,
    promoPrice: normalized.promoPrice,
    discountPercent: normalized.discountPercent,
    category,
    notes: noteParts.length > 0 ? noteParts.join('\n') : null,
    shopeeUrl,
  };
}
