import { beforeAll, describe, expect, it } from 'vitest';
import { get } from '../db/core';
import type { MerchantRow } from '../db/types';
import { ASANTEWAA, openDemoDatabase } from '../test/demoDatabase';
import { escapeHtml, receiptFileName, receiptHtml } from './receipts';
import { transactionDetail } from './transactions';
import type { TxnDetail } from './transactions';

const MERCHANT = { trading_name: 'Asantewaa <Kitchen>', legal_name: 'Asantewaa & Sons Ltd', tin: 'C0012345678', phone: '0302 123 456', email: 'hello@example.com' } satisfies Pick<
  MerchantRow,
  'trading_name' | 'legal_name' | 'tin' | 'phone' | 'email'
>;

function successfulDetail(): TxnDetail {
  const row = get<{ reference: string }>("SELECT reference FROM transactions WHERE merchant_id = ? AND mode = 'live' AND status = 'successful' ORDER BY created_at DESC LIMIT 1", [ASANTEWAA]);
  const detail = row ? transactionDetail(ASANTEWAA, row.reference) : null;
  if (!detail) throw new Error('The demo data has no successful payment.');
  return detail;
}

beforeAll(() => openDemoDatabase(), 120_000);

describe('payment receipts', () => {
  it('escapes every character that could start markup', () => {
    expect(escapeHtml(`<img src=x onerror="alert('x')">&`)).toBe('&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;&amp;');
  });

  it('shows the payment and keeps customer text inert', () => {
    const detail = successfulDetail();
    const hostile = { ...detail, txn: { ...detail.txn, payer_name: '<script>steal()</script>', description: 'Order <b>#12</b>' } };
    const html = receiptHtml(hostile, MERCHANT);
    expect(html).toContain(detail.txn.reference);
    expect(html).toContain('Asantewaa &lt;Kitchen&gt;');
    expect(html).toContain('Asantewaa &amp; Sons Ltd · TIN C0012345678');
    expect(html).toContain('&lt;script&gt;steal()&lt;/script&gt;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>');
    expect(html).toContain('Paid');
  });

  it('marks test payments so nobody mistakes them for real money', () => {
    const detail = successfulDetail();
    expect(receiptHtml({ ...detail, txn: { ...detail.txn, mode: 'test' } }, MERCHANT)).toContain('This is a test payment. No money moved.');
    expect(receiptHtml(detail, MERCHANT)).not.toContain('test payment');
  });

  it('names the file after the reference without unsafe characters', () => {
    expect(receiptFileName('NKP-1412-8F3K2')).toBe('receipt-NKP-1412-8F3K2.html');
    expect(receiptFileName('../../etc/passwd')).toBe('receipt-etcpasswd.html');
  });
});
