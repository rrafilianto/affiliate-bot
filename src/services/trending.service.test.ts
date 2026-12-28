import { describe, expect, it } from 'vitest';
import {
  buildTrendingContextSnippet,
  buildTrendingKeyboard,
  formatCompactViews,
  formatTrendingHtml,
  parseGoogleTrendsRss,
  pickTrendingFocus,
  type TrendingReport,
} from './trending.service.js';

describe('trending.service', () => {
  it('parses Google Trends Indonesia RSS XML cleanly', () => {
    const sampleXml = `
      <rss xmlns:ht="https://trends.google.com/trending/rss">
        <channel>
          <item>
            <title><![CDATA[Kipas Angin Portable Mini]]></title>
            <ht:approx_traffic>50K+</ht:approx_traffic>
          </item>
          <item>
            <title>Skincare &amp; Sunscreen Lokal</title>
            <ht:approx_traffic>20K+</ht:approx_traffic>
          </item>
        </channel>
      </rss>
    `;

    const parsed = parseGoogleTrendsRss(sampleXml);
    expect(parsed).toEqual([
      { title: 'Kipas Angin Portable Mini', approxTraffic: '50K+' },
      { title: 'Skincare & Sunscreen Lokal', approxTraffic: '20K+' },
    ]);
  });

  it('formats compact Indonesian view counts accurately', () => {
    expect(formatCompactViews(1_500_000)).toBe('1.5jt');
    expect(formatCompactViews(2_000_000)).toBe('2jt');
    expect(formatCompactViews(42_500)).toBe('42.5rb');
    expect(formatCompactViews(850)).toBe('850');
  });

  it('formats trending report HTML safely and builds niche shortcut keyboard', () => {
    const report: TrendingReport = {
      niche: 'Skincare',
      generatedAt: Date.now(),
      youtubeVideos: [],
      googleTrends: [{ title: 'Sunscreen Spray', approxTraffic: '20K+' }],
      products: [
        {
          name: 'Serum Niacinamide 10% <Glow>',
          whyTrending: 'Banyak direview untuk mencerahkan kulit & harga di bawah 50rb.',
          category: 'Skincare',
          videoUrl: 'https://youtu.be/abc123',
          videoViews: 125_000,
        },
      ],
      trendAngles: ['Cuaca panas bikin sunscreen spray lagi banyak dicari'],
      warnings: [],
    };

    const html = formatTrendingHtml(report);
    expect(html).toContain('Serum Niacinamide 10% &lt;Glow&gt;');
    expect(html).toContain('125rb views');
    expect(html).toContain('https://youtu.be/abc123');
    expect(html).toContain('sunscreen spray');

    const contextSnippet = buildTrendingContextSnippet(report);
    expect(contextSnippet).toContain('Serum Niacinamide 10% <Glow>');
    expect(contextSnippet).toContain('sunscreen spray');

    const kb = buildTrendingKeyboard('skincare');
    expect(kb.inline_keyboard.length).toBe(6); // 3 rows of 2 niches + Discuss/Spill + Story Thread + Refresh/Tutup
    expect(JSON.stringify(kb.inline_keyboard)).toContain('trend:story:skincare');
    expect(JSON.stringify(kb.inline_keyboard)).toContain('trend:spill:skincare');
  });

  it('rotates through different trending products and fallback categories on each cursor step', () => {
    const report: TrendingReport = {
      niche: 'Umum',
      generatedAt: Date.now(),
      youtubeVideos: [],
      googleTrends: [],
      products: [
        { name: 'Kipas Portable Mini', whyTrending: 'Lagi viral', category: 'Rumah' },
        { name: 'Earbuds ANC Pro', whyTrending: 'Murah bass oke', category: 'Gadget' },
      ],
      trendAngles: ['Cuaca panas bikin alat pendingin dicari'],
      warnings: [],
    };

    const f0 = pickTrendingFocus(report, 0, { allowFallbackCategories: true });
    const f1 = pickTrendingFocus(report, 1, { allowFallbackCategories: true });
    const f2 = pickTrendingFocus(report, 2, { allowFallbackCategories: true });
    const f3 = pickTrendingFocus(report, 3, { allowFallbackCategories: true });

    expect(f0?.name).toBe('Kipas Portable Mini');
    expect(f1?.name).toBe('Earbuds ANC Pro');
    expect(f2?.name).toContain('Cuaca panas');
    // Cursor 3 moves beyond cached trending pool into diverse daily category fallback
    expect(f3?.name).toBeTruthy();
    expect(f3?.name).not.toBe('Kipas Portable Mini');
    expect(f3?.name).not.toBe('Earbuds ANC Pro');
  });
});
