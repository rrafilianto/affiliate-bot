export interface ParsedManualInput {
  shopeeUrl: string | null;
  originalPrice: number | null;
  promoPrice: number | null;
  discountPercent: number | null;
  productNameHint: string | null;
  rawNotes: string;
}

const SHOPEE_URL_RE =
  /https?:\/\/(?:www\.)?(?:s\.shopee\.co\.id|shope\.ee|shopee\.co\.id|shp\.ee)\/[^\s<>()]+/i;

const GENERIC_URL_RE = /https?:\/\/[^\s<>()]+/i;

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

  // Suffix: jt / juta
  const jtMatch = normalized.match(/^(\d+(?:[.,]\d+)?)\s*(?:jt|juta)$/);
  if (jtMatch) {
    const val = Number(jtMatch[1].replace(',', '.'));
    return Number.isFinite(val) ? Math.round(val * 1_000_000) : null;
  }

  // Suffix: k / rb / ribu
  const kMatch = normalized.match(/^(\d+(?:[.,]\d+)?)\s*(?:k|rb|ribu)$/);
  if (kMatch) {
    const val = Number(kMatch[1].replace(',', '.'));
    return Number.isFinite(val) ? Math.round(val * 1_000) : null;
  }

  // Plain formatted IDR number (e.g. 129.000, 1.250.000, 129000)
  const plainMatch = normalized.match(/^(\d{1,3}(?:[.,]\d{3})+|\d{4,9})$/);
  if (plainMatch) {
    const digits = plainMatch[1].replace(/[.,]/g, '');
    const val = Number(digits);
    return Number.isFinite(val) && val >= 100 ? val : null;
  }

  return null;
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

/**
 * Extracts Shopee URL, optional manual price hints (e.g. "250k -> 129k" or "Rp199.000 99.000"),
 * and any remaining product name / notes from a Telegram message caption or text.
 */
export function parseManualInput(rawText: string): ParsedManualInput {
  const text = rawText.trim();
  const shopeeUrl = extractShopeeUrl(text);

  // Strip the URL before searching for prices so numbers in URLs don't get parsed
  const withoutUrl = shopeeUrl ? text.replace(shopeeUrl, ' ').trim() : text;

  const pricePattern =
    /(?:rp\.?\s*)?(?:\d+(?:[.,]\d+)?\s*(?:jt|juta|k|rb|ribu)|\d{1,3}(?:[.,]\d{3})+|\b\d{4,9}\b)/gi;

  const matches = [...withoutUrl.matchAll(pricePattern)];
  const parsedPrices: number[] = [];

  for (const m of matches) {
    const parsed = parsePriceToken(m[0]);
    if (parsed !== null) {
      parsedPrices.push(parsed);
    }
  }

  let originalPrice: number | null = null;
  let promoPrice: number | null = null;

  if (parsedPrices.length >= 2) {
    // If two prices provided, treat the higher one as original and the lower as promo
    const [p1, p2] = parsedPrices;
    if (p1 > p2) {
      originalPrice = p1;
      promoPrice = p2;
    } else if (p2 > p1) {
      originalPrice = p2;
      promoPrice = p1;
    } else {
      promoPrice = p1;
    }
  } else if (parsedPrices.length === 1) {
    promoPrice = parsedPrices[0];
  }

  // Extract a clean product name hint (remove price tokens & separator arrows)
  let hint = withoutUrl
    .replace(pricePattern, ' ')
    .replace(/->|=>|→|>|\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Ignore very short leftovers like "harga" or "rp"
  if (hint.length < 4) {
    hint = '';
  }

  return {
    shopeeUrl,
    originalPrice,
    promoPrice,
    discountPercent: calculateDiscountPercent(originalPrice, promoPrice),
    productNameHint: hint || null,
    rawNotes: withoutUrl,
  };
}
