import type { MerchantRow } from '../db/types';
import { shortDate, time24 } from '../lib/dates';
import { cedis } from '../lib/money';
import { collectedThrough, paidWith, refundTotals } from './transactions';
import type { TxnDetail } from './transactions';

/** A printable receipt for one payment, as a standalone HTML file. */

const STATUS_WORD: Record<TxnDetail['txn']['status'], string> = {
  successful: 'Paid',
  pending: 'Pending',
  failed: 'Failed',
  reversed: 'Reversed',
};

/** Escapes text for safe use inside HTML. Payer names and notes come from customers. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
}

function row(label: string, value: string): string {
  return `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`;
}

export function receiptFileName(reference: string): string {
  return `receipt-${reference.replace(/[^A-Za-z0-9-]/g, '')}.html`;
}

export function receiptHtml(d: TxnDetail, merchant: Pick<MerchantRow, 'trading_name' | 'legal_name' | 'tin' | 'phone' | 'email'>): string {
  const t = d.txn;
  const refunds = refundTotals(d.refunds);
  const when = `${shortDate(t.created_at)}, ${time24(t.created_at)}`;
  const rows = [
    row('Reference', t.reference),
    row('Date', when),
    row('Paid by', t.payer_name),
    row('Method', paidWith(d.channelLabel, t.payer_contact)),
    row('Collected through', collectedThrough(d)),
    d.outlet ? row('Outlet', d.outlet.name) : '',
    t.description ? row('Note', t.description) : '',
    t.psp_reference ? row('Partner reference', t.psp_reference) : '',
    row('Status', STATUS_WORD[t.status]),
    refunds.processed > 0 ? row('Refunded', cedis(refunds.processed)) : '',
  ].join('');
  const tin = merchant.tin ? ` · TIN ${escapeHtml(merchant.tin)}` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Receipt ${escapeHtml(t.reference)}</title>
<style>
  body { font-family: Inter, system-ui, sans-serif; color: #0e1726; background: #f6f7f9; margin: 0; padding: 32px 16px; }
  .sheet { max-width: 440px; margin: 0 auto; background: #fff; border: 1px solid #e4e7ec; border-radius: 12px; padding: 28px; }
  h1 { font-size: 18px; margin: 0 0 4px; }
  .muted { color: #586174; font-size: 13px; margin: 0; }
  .amount { font-size: 30px; font-weight: 600; letter-spacing: -0.02em; margin: 24px 0 4px; }
  table { width: 100%; border-collapse: collapse; margin-top: 20px; font-size: 14px; }
  th { text-align: left; font-weight: 400; color: #586174; padding: 8px 0; width: 42%; vertical-align: top; }
  td { padding: 8px 0; text-align: right; }
  tr + tr th, tr + tr td { border-top: 1px solid #eef0f3; }
  .foot { margin-top: 24px; font-size: 12px; color: #586174; line-height: 1.5; }
  @media print { body { background: #fff; padding: 0; } .sheet { border: 0; } }
</style>
</head>
<body>
<div class="sheet">
  <h1>${escapeHtml(merchant.trading_name)}</h1>
  <p class="muted">${escapeHtml(merchant.legal_name)}${tin}</p>
  <p class="muted">${escapeHtml(merchant.phone)} · ${escapeHtml(merchant.email)}</p>
  <p class="amount">${escapeHtml(cedis(t.amount))}</p>
  <p class="muted">${escapeHtml(STATUS_WORD[t.status])} on ${escapeHtml(when)}</p>
  <table>${rows}</table>
  <p class="foot">Payment processed by a licensed PSP partner and recorded by NkabomPay.${t.mode === 'test' ? ' This is a test payment. No money moved.' : ''}</p>
</div>
</body>
</html>
`;
}
