import fs from 'node:fs';
import { createRequire } from 'node:module';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import sharp from 'sharp';
import type { BannerStyle, BotSettings, LinkMode } from '../types/index.js';
import { formatRupiah } from '../telegram/parsers.js';

const require = createRequire(import.meta.url);

interface LoadedFonts {
  regular: Buffer;
  bold: Buffer;
  extraBold: Buffer;
}

let cachedFonts: LoadedFonts | null = null;

function loadFonts(): LoadedFonts {
  if (cachedFonts) return cachedFonts;
  const regularPath = require.resolve(
    '@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-500-normal.woff',
  );
  const boldPath = require.resolve(
    '@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-700-normal.woff',
  );
  const extraBoldPath = require.resolve(
    '@fontsource/plus-jakarta-sans/files/plus-jakarta-sans-latin-800-normal.woff',
  );

  cachedFonts = {
    regular: fs.readFileSync(regularPath),
    bold: fs.readFileSync(boldPath),
    extraBold: fs.readFileSync(extraBoldPath),
  };
  return cachedFonts;
}

export interface RenderBannerInput {
  productImageBuffer: Buffer;
  productName: string;
  originalPrice: number | null;
  promoPrice: number | null;
  discountPercent: number | null;
  style: BannerStyle;
  linkMode: LinkMode;
  settings: BotSettings;
}

interface SatoriNode {
  type: string;
  props: {
    style?: Record<string, string | number>;
    src?: string;
    children?: SatoriNode | string | Array<SatoriNode | string | null | false>;
  };
}

function el(
  type: string,
  style: Record<string, string | number>,
  children?: SatoriNode | string | Array<SatoriNode | string | null | false>,
): SatoriNode {
  const cleaned = Array.isArray(children)
    ? children.filter((c): c is SatoriNode | string => c !== null && c !== false)
    : children;
  return {
    type,
    props: {
      style,
      ...(cleaned !== undefined ? { children: cleaned } : {}),
    },
  };
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trim()}…`;
}

/**
 * Style B (Default): Minimalis / Organik Threads look (1080x1350, 4:5).
 * Product photo fills the frame with a subtle dark bottom vignette, crisp Shopee-orange
 * pill badge at top-left, clean price strip & watermark at bottom.
 */
async function buildStyleBTree(input: RenderBannerInput): Promise<SatoriNode> {
  const accent = input.settings.accent_color || '#EE4D2D';
  const watermark = input.settings.watermark_text || '';
  const hasDiscount = Boolean(input.discountPercent && input.discountPercent > 0);
  const badgeLabel = hasDiscount
    ? `DISKON ${input.discountPercent}%`
    : (input.settings.no_discount_badge || 'REKOMENDASI').toUpperCase();

  // Prepare 4:5 full-bleed background image as JPEG data URI for fast Satori rendering
  const bgBuffer = await sharp(input.productImageBuffer)
    .resize(1080, 1350, { fit: 'cover', position: 'centre' })
    .jpeg({ quality: 90 })
    .toBuffer();
  const bgDataUri = `data:image/jpeg;base64,${bgBuffer.toString('base64')}`;

  const hasAnyPrice = Boolean(input.promoPrice || input.originalPrice);

  return el(
    'div',
    {
      width: 1080,
      height: 1350,
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      position: 'relative',
      fontFamily: 'Plus Jakarta Sans',
      backgroundColor: '#111111',
    },
    [
      // Full-bleed product photo
      {
        type: 'img',
        props: {
          src: bgDataUri,
          style: {
            position: 'absolute',
            top: 0,
            left: 0,
            width: 1080,
            height: 1350,
            objectFit: 'cover',
          },
        },
      },
      // Subtle top-to-bottom dark gradient at bottom so text is always readable
      el('div', {
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        height: 440,
        backgroundImage:
          'linear-gradient(to top, rgba(0,0,0,0.82) 0%, rgba(0,0,0,0.45) 55%, rgba(0,0,0,0) 100%)',
      }),
      // Top row: compact Shopee-accent pill badge + subtle watermark
      el(
        'div',
        {
          display: 'flex',
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          padding: '44px 48px 0 48px',
          position: 'relative',
        },
        [
          el(
            'div',
            {
              display: 'flex',
              alignItems: 'center',
              backgroundColor: accent,
              color: '#FFFFFF',
              fontSize: 32,
              fontWeight: 800,
              letterSpacing: 1,
              padding: '14px 28px',
              borderRadius: 999,
              boxShadow: '0 8px 24px rgba(0,0,0,0.28)',
            },
            badgeLabel,
          ),
          watermark
            ? el(
                'div',
                {
                  display: 'flex',
                  backgroundColor: 'rgba(17, 17, 17, 0.58)',
                  color: '#FFFFFF',
                  fontSize: 26,
                  fontWeight: 700,
                  padding: '10px 22px',
                  borderRadius: 999,
                },
                watermark,
              )
            : null,
        ],
      ),
      // Bottom floating translucent glass card (only compact price & short title)
      el(
        'div',
        {
          display: 'flex',
          flexDirection: 'column',
          padding: '0 44px 48px 44px',
          position: 'relative',
          gap: 16,
        },
        [
          el(
            'div',
            {
              display: 'flex',
              flexDirection: 'column',
              backgroundColor: 'rgba(20, 20, 20, 0.72)',
              borderRadius: 28,
              padding: '28px 34px',
              border: '1px solid rgba(255,255,255,0.16)',
              gap: 14,
            },
            [
              el(
                'div',
                {
                  display: 'flex',
                  color: '#FFFFFF',
                  fontSize: 34,
                  fontWeight: 700,
                  lineHeight: 1.25,
                },
                truncateText(input.productName, 68),
              ),
              hasAnyPrice
                ? el(
                    'div',
                    {
                      display: 'flex',
                      flexDirection: 'row',
                      alignItems: 'baseline',
                      gap: 18,
                    },
                    [
                      input.promoPrice
                        ? el(
                            'div',
                            {
                              display: 'flex',
                              color: '#FFFFFF',
                              backgroundColor: accent,
                              padding: '8px 22px',
                              borderRadius: 14,
                              fontSize: 42,
                              fontWeight: 800,
                            },
                            formatRupiah(input.promoPrice),
                          )
                        : null,
                      input.originalPrice &&
                      (!input.promoPrice || input.originalPrice > input.promoPrice)
                        ? el(
                            'div',
                            {
                              display: 'flex',
                              color: 'rgba(255,255,255,0.72)',
                              fontSize: 30,
                              fontWeight: 500,
                              textDecoration: 'line-through',
                            },
                            formatRupiah(input.originalPrice),
                          )
                        : null,
                    ],
                  )
                : el(
                    'div',
                    {
                      display: 'flex',
                      color: '#FFD7CE',
                      fontSize: 28,
                      fontWeight: 700,
                    },
                    'Cek harga & detail terbaru di Shopee',
                  ),
            ],
          ),
        ],
      ),
    ],
  );
}

/**
 * Style A (Backup / A-B Test): Kartu Promo Lengkap (1080x1350, 4:5).
 * Clean white/warm Shopee-themed promo poster card with framed product image,
 * big strikethrough + promo price block, discount badge, and bottom CTA bar.
 */
async function buildStyleATree(input: RenderBannerInput): Promise<SatoriNode> {
  const accent = input.settings.accent_color || '#EE4D2D';
  const watermark = input.settings.watermark_text || '';
  const hasDiscount = Boolean(input.discountPercent && input.discountPercent > 0);
  const badgeLabel = hasDiscount
    ? `HEMAT ${input.discountPercent}%`
    : (input.settings.no_discount_badge || 'REKOMENDASI').toUpperCase();

  const prodBuffer = await sharp(input.productImageBuffer)
    .resize(920, 740, { fit: 'cover', position: 'centre' })
    .jpeg({ quality: 92 })
    .toBuffer();
  const prodDataUri = `data:image/jpeg;base64,${prodBuffer.toString('base64')}`;

  const hasAnyPrice = Boolean(input.promoPrice || input.originalPrice);

  return el(
    'div',
    {
      width: 1080,
      height: 1350,
      display: 'flex',
      flexDirection: 'column',
      justifyContent: 'space-between',
      backgroundColor: '#FFF7F5',
      padding: '44px 48px',
      fontFamily: 'Plus Jakarta Sans',
    },
    [
      // Header bar
      el(
        'div',
        {
          display: 'flex',
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
        },
        [
          el(
            'div',
            {
              display: 'flex',
              backgroundColor: accent,
              color: '#FFFFFF',
              fontSize: 32,
              fontWeight: 800,
              padding: '14px 30px',
              borderRadius: 18,
              letterSpacing: 1,
            },
            badgeLabel,
          ),
          el(
            'div',
            {
              display: 'flex',
              color: accent,
              fontSize: 28,
              fontWeight: 800,
              backgroundColor: '#FFE8E2',
              padding: '12px 24px',
              borderRadius: 16,
            },
            'SHOPEE FIND',
          ),
        ],
      ),
      // Framed product image card
      el(
        'div',
        {
          display: 'flex',
          width: 984,
          height: 750,
          borderRadius: 32,
          overflow: 'hidden',
          backgroundColor: '#FFFFFF',
          border: '2px solid #F3DCD6',
          boxShadow: '0 16px 40px rgba(238, 77, 45, 0.12)',
          alignItems: 'center',
          justifyContent: 'center',
        },
        [
          {
            type: 'img',
            props: {
              src: prodDataUri,
              style: {
                width: 984,
                height: 750,
                objectFit: 'cover',
              },
            },
          },
        ],
      ),
      // Product details & pricing card
      el(
        'div',
        {
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: '#FFFFFF',
          borderRadius: 28,
          padding: '30px 36px',
          border: '2px solid #F3DCD6',
          gap: 18,
        },
        [
          el(
            'div',
            {
              display: 'flex',
              color: '#1A1A1A',
              fontSize: 36,
              fontWeight: 800,
              lineHeight: 1.25,
            },
            truncateText(input.productName, 74),
          ),
          el(
            'div',
            {
              display: 'flex',
              flexDirection: 'row',
              justifyContent: 'space-between',
              alignItems: 'flex-end',
            },
            [
              hasAnyPrice
                ? el(
                    'div',
                    {
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    },
                    [
                      input.originalPrice &&
                      (!input.promoPrice || input.originalPrice > input.promoPrice)
                        ? el(
                            'div',
                            {
                              display: 'flex',
                              color: '#8C8C8C',
                              fontSize: 30,
                              fontWeight: 500,
                              textDecoration: 'line-through',
                            },
                            formatRupiah(input.originalPrice),
                          )
                        : null,
                      el(
                        'div',
                        {
                          display: 'flex',
                          color: accent,
                          fontSize: 56,
                          fontWeight: 800,
                        },
                        formatRupiah(input.promoPrice ?? input.originalPrice),
                      ),
                    ],
                  )
                : el(
                    'div',
                    {
                      display: 'flex',
                      color: accent,
                      fontSize: 38,
                      fontWeight: 800,
                    },
                    'Cek Harga di Shopee',
                  ),
              el(
                'div',
                {
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'flex-end',
                  gap: 6,
                },
                [
                  el(
                    'div',
                    {
                      display: 'flex',
                      backgroundColor: accent,
                      color: '#FFFFFF',
                      fontSize: 24,
                      fontWeight: 800,
                      letterSpacing: 0.5,
                      padding: '12px 24px',
                      borderRadius: 14,
                    },
                    input.linkMode === 'reply' ? 'CEK LINK DI KOMEN' : 'CEK LINK DI CAPTION',
                  ),
                  watermark
                    ? el(
                        'div',
                        {
                          display: 'flex',
                          color: '#737373',
                          fontSize: 22,
                          fontWeight: 700,
                        },
                        watermark,
                      )
                    : null,
                ],
              ),
            ],
          ),
        ],
      ),
    ],
  );
}

export async function renderBannerPng(input: RenderBannerInput): Promise<Buffer> {
  const fonts = loadFonts();
  const tree =
    input.style === 'A' ? await buildStyleATree(input) : await buildStyleBTree(input);

  const svg = await satori(tree as unknown as Parameters<typeof satori>[0], {
    width: 1080,
    height: 1350,
    fonts: [
      { name: 'Plus Jakarta Sans', data: fonts.regular, weight: 500, style: 'normal' },
      { name: 'Plus Jakarta Sans', data: fonts.bold, weight: 700, style: 'normal' },
      { name: 'Plus Jakarta Sans', data: fonts.extraBold, weight: 800, style: 'normal' },
    ],
  });

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: 1080 },
  });
  const pngData = resvg.render();
  return Buffer.from(pngData.asPng());
}
