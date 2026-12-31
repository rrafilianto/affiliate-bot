import { describe, expect, it } from 'vitest';
import {
  calculateDiscountPercent,
  extractShopeeUrl,
  formatRupiah,
  parsePriceInputLine,
  parsePriceToken,
  parseProductSubmissionText,
  parseReportDaysArg,
  parseStockCommandArgs,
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

  it('parses Opsi 1 labeled format with discount and notes', () => {
    const input = [
      'Nama: Earbuds Wireless ANC Pro',
      'Harga Asli: 299k',
      'Harga Promo: 149k',
      'Catatan: baterai awet 30 jam, bass mantap',
      'Link: https://s.shopee.co.id/abc123',
    ].join('\n');

    const res = parseProductSubmissionText(input);
    expect(res.productName).toBe('Earbuds Wireless ANC Pro');
    expect(res.originalPrice).toBe(299_000);
    expect(res.promoPrice).toBe(149_000);
    expect(res.discountPercent).toBe(50);
    expect(res.notes).toBe('baterai awet 30 jam, bass mantap');
    expect(res.shopeeUrl).toBe('https://s.shopee.co.id/abc123');
  });

  it('parses Opsi 1 labeled format for non-discount product (only Harga Asli)', () => {
    const input = [
      'Nama: Botol Minum Vacuum 1L',
      'Harga Asli: Rp89.000',
      'Link: https://s.shopee.co.id/xyz999',
    ].join('\n');

    const res = parseProductSubmissionText(input);
    expect(res.productName).toBe('Botol Minum Vacuum 1L');
    expect(res.originalPrice).toBeNull();
    expect(res.promoPrice).toBe(89_000);
    expect(res.discountPercent).toBeNull();
    expect(res.shopeeUrl).toBe('https://s.shopee.co.id/xyz999');
  });

  it('supports friendly aliases (Harga: 299k -> 149k and Normal/Promo) and unlabeled quick format', () => {
    const arrowRes = parseProductSubmissionText(
      'Nama: Kipas Mini Portable\nHarga: 120k -> 60k\nLink: https://s.shopee.co.id/kipas1',
    );
    expect(arrowRes.originalPrice).toBe(120_000);
    expect(arrowRes.promoPrice).toBe(60_000);
    expect(arrowRes.discountPercent).toBe(50);

    const quickRes = parseProductSubmissionText(
      'Powerbank 20000mAh Fast Charging\n250k -> 125k\nhttps://s.shopee.co.id/pb20k',
    );
    expect(quickRes.productName).toBe('Powerbank 20000mAh Fast Charging');
    expect(quickRes.originalPrice).toBe(250_000);
    expect(quickRes.promoPrice).toBe(125_000);
    expect(quickRes.discountPercent).toBe(50);
    expect(quickRes.shopeeUrl).toBe('https://s.shopee.co.id/pb20k');
  });

  it('calculates discount percent and formats rupiah', () => {
    expect(calculateDiscountPercent(200_000, 150_000)).toBe(25);
    expect(calculateDiscountPercent(100_000, 120_000)).toBeNull();
    expect(formatRupiah(129000)).toBe('Rp129.000');
  });

  it('parses conversational price edit inputs (discount, non-discount, clear, invalid)', () => {
    expect(parsePriceInputLine('299k -> 149k')).toEqual({
      ok: true,
      originalPrice: 299_000,
      promoPrice: 149_000,
      discountPercent: 50,
    });
    expect(parsePriceInputLine('89k')).toEqual({
      ok: true,
      originalPrice: null,
      promoPrice: 89_000,
      discountPercent: null,
    });
    expect(parsePriceInputLine('hapus')).toEqual({
      ok: true,
      originalPrice: null,
      promoPrice: null,
      discountPercent: null,
    });
    expect(parsePriceInputLine('abc').ok).toBe(false);
  });

  it('parses /stok [count] [topic] arguments and clamps count between 1 and 6', () => {
    expect(parseStockCommandArgs('')).toEqual({ count: 3, topic: '', clamped: false });
    expect(parseStockCommandArgs('4')).toEqual({ count: 4, topic: '', clamped: false });
    expect(parseStockCommandArgs('4 skincare lokal')).toEqual({
      count: 4,
      topic: 'skincare lokal',
      clamped: false,
    });
    expect(parseStockCommandArgs('skincare')).toEqual({
      count: 3,
      topic: 'skincare',
      clamped: false,
    });
    expect(parseStockCommandArgs('10 gadget')).toEqual({
      count: 6,
      topic: 'gadget',
      clamped: true,
    });
    expect(parseStockCommandArgs('0')).toEqual({ count: 1, topic: '', clamped: true });
  });

  it('parses /report [days] arguments with range validation (1..90)', () => {
    expect(parseReportDaysArg('')).toEqual({ ok: true, days: 7 });
    expect(parseReportDaysArg('14')).toEqual({ ok: true, days: 14 });
    expect(parseReportDaysArg('30 hari')).toEqual({ ok: true, days: 30 });
    expect(parseReportDaysArg('90h')).toEqual({ ok: true, days: 90 });
    expect(parseReportDaysArg('0').ok).toBe(false);
    expect(parseReportDaysArg('120').ok).toBe(false);
    expect(parseReportDaysArg('abc').ok).toBe(false);
  });
});
