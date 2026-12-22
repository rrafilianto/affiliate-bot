import { describe, expect, it } from 'vitest';
import {
  calculateDiscountPercent,
  extractShopeeUrl,
  formatRupiah,
  parseManualInput,
  parsePriceToken,
} from './parsers.js';

describe('parsers', () => {
  it('extracts Shopee short and full URLs cleanly', () => {
    expect(extractShopeeUrl('Cek ini https://s.shopee.co.id/7zXabc123!')).toBe(
      'https://s.shopee.co.id/7zXabc123',
    );
    expect(extractShopeeUrl('https://shope.ee/99xyz 250k 129k')).toBe('https://shope.ee/99xyz');
    expect(extractShopeeUrl('tanpa link')).toBeNull();
  });

  it('parses Indonesian price formats accurately', () => {
    expect(parsePriceToken('250k')).toBe(250_000);
    expect(parsePriceToken('129.5k')).toBe(129_500);
    expect(parsePriceToken('89rb')).toBe(89_000);
    expect(parsePriceToken('1,5jt')).toBe(1_500_000);
    expect(parsePriceToken('Rp 199.000')).toBe(199_000);
    expect(parsePriceToken('Rp129.000')).toBe(129_000);
  });

  it('parses manual message with link, product hint, and two prices', () => {
    const res = parseManualInput('TWS Bluetooth ANC https://s.shopee.co.id/abc123 250k -> 129k');
    expect(res.shopeeUrl).toBe('https://s.shopee.co.id/abc123');
    expect(res.originalPrice).toBe(250_000);
    expect(res.promoPrice).toBe(129_000);
    expect(res.discountPercent).toBe(48);
    expect(res.productNameHint).toBe('TWS Bluetooth ANC');
  });

  it('handles single price without discount', () => {
    const res = parseManualInput('https://s.shopee.co.id/xyz999 Rp85.000');
    expect(res.originalPrice).toBeNull();
    expect(res.promoPrice).toBe(85_000);
    expect(res.discountPercent).toBeNull();
  });

  it('calculates discount percent and formats rupiah', () => {
    expect(calculateDiscountPercent(200_000, 150_000)).toBe(25);
    expect(calculateDiscountPercent(100_000, 120_000)).toBeNull();
    expect(formatRupiah(129000)).toBe('Rp129.000');
  });
});
