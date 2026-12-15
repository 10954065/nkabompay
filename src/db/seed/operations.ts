import { all, get, run } from '../core';
import type { ChannelCode, SettlementRow, TransactionRow, TxnSource, TxnStatus } from '../types';
import { DAY, HOUR, MINUTE, addDays, dayMonth, iso, startOfDay } from '../../lib/dates';
import type { Random } from '../../lib/random';
import { randomString } from '../../lib/crypto';
import { audit } from '../../services/notify';
import { FAILURE_REASONS } from '../../services/payments';
import type { IncidentWindow, TxnWriter } from './activity';
import type { SeededMerchant } from './merchants';

const TELECEL_NOTICE =
  'Mobile money prompts on one network are slower than usual. The PSP partner reports it is investigating. No action is needed from you.';

/** The open Telecel incident (Process 5) plus the incident history table. */
export function seedIncidents(at: Date): IncidentWindow {
  const todayOpen = new Date(startOfDay(at).getTime() + 8 * HOUR + 4 * MINUTE);
  const opened = todayOpen <= at ? todayOpen : addDays(todayOpen, -1);
  run(
    `INSERT INTO incidents (id, title, channel, partner_id, level, status, merchant_notice, partner_ticket, affected_merchants, owner, opened_at)
     VALUES ('INC-0412', 'Telecel mobile money payments slow', 'momo_telecel', 'psp', 2, 'open', ?, 'PSP-INC-5531', 412, 'Kwame Asare', ?)`,
    [TELECEL_NOTICE, iso(opened)],
  );
  const updates: [number, string, string, 'nkabompay' | 'partner' | 'monitoring'][] = [
    [-2, 'Alert: Telecel mobile money success rate fell to 88%', 'Monitoring, automatic', 'monitoring'],
    [0, 'Incident opened at Level 2', 'Kwame Asare, Merchant Services Ops', 'nkabompay'],
    [9, 'PSP partner told, with 40 example payments · partner ticket PSP-INC-5531', 'Kojo Antwi, Technology', 'nkabompay'],
    [11, 'Banner, SMS and WhatsApp sent to 412 affected merchants, suggesting QR or card', 'Kwame Asare, Merchant Services Ops', 'nkabompay'],
    [86, 'Partner update: the mobile network is investigating its approval system', 'PSP partner', 'partner'],
    [156, 'Partner update: a fix is being tested; next update within the hour', 'PSP partner', 'partner'],
  ];
  updates
    .filter(([minutes]) => opened.getTime() + minutes * MINUTE <= at.getTime())
    .forEach(([minutes, body, author, source]) =>
      run('INSERT INTO incident_updates (incident_id, body, author, source, created_at) VALUES (?, ?, ?, ?, ?)', [
        'INC-0412', body, author, source, iso(new Date(opened.getTime() + minutes * MINUTE)),
      ]),
    );
  const history: [string, number, string, ChannelCode | null, string | null, number, number, string][] = [
    ['INC-0407', 23, 'Bank settlement file arrived 3 hours late', null, 'bank', 2, 185, 'Agreed a 07:00 latest-delivery rule with the bank partner'],
    ['INC-0401', 34, 'Card payments failing at 2 outlets', 'card_visa', 'psp', 3, 80, 'Partner now warns us before card terminal updates'],
    ['INC-0396', 44, 'Dashboard slow to load at month end', null, null, 3, 45, 'Month-end reports now prepared overnight'],
    ['INC-0390', 60, 'MTN mobile money prompts delayed', 'momo_mtn', 'psp', 2, 280, 'Merchants were warned late; alert level lowered from 90% to 95%'],
    ['INC-0384', 71, 'All payments stopped for 25 minutes', null, 'psp', 1, 25, 'Added a second partner connection (provisional)'],
    ['INC-0381', 73, 'Wrong outlet shown on some payments', null, null, 3, 135, 'Extra check added before releasing changes'],
  ];
  history.forEach(([id, daysAgo, title, channel, partner, level, minutes, lesson]) => {
    const start = new Date(startOfDay(addDays(at, -daysAgo)).getTime() + 10 * HOUR + 12 * MINUTE);
    run(
      `INSERT INTO incidents (id, title, channel, partner_id, level, status, merchant_notice, affected_merchants, owner, opened_at, resolved_at, lesson)
       VALUES (?, ?, ?, ?, ?, 'resolved', ?, ?, 'Kwame Asare', ?, ?, ?)`,
      [id, title, channel, partner, level, `${title}. This has now been resolved.`, level === 1 ? 980 : 120 + daysAgo * 3, iso(start), iso(new Date(start.getTime() + minutes * MINUTE)), lesson],
    );
  });
  return { id: 'INC-0412', channel: 'momo_telecel', from: opened };
}

interface Moment {
  name: string;
  minutesAgo: number;
  channel: ChannelCode;
  outlet: string;
  counter: string | null;
  amount: number;
  status: TxnStatus;
  source: TxnSource;
  reason?: string;
}

/** The ten most recent payments, matching the Overview and Transactions designs. */
const MOMENTS: Moment[] = [
  { name: 'Kwame Boateng', minutesAgo: 2, channel: 'momo_mtn', outlet: 'East Legon', counter: 'Counter 2', amount: 24_500, status: 'successful', source: 'qr' },
  { name: 'Ama Owusu', minutesAgo: 5, channel: 'card_visa', outlet: 'Osu', counter: 'Counter 1', amount: 112_000, status: 'successful', source: 'card_terminal' },
  { name: 'Yaw Asante', minutesAgo: 1, channel: 'momo_telecel', outlet: 'Kumasi · Adum', counter: 'Counter 1', amount: 8_650, status: 'pending', source: 'prompt' },
  { name: 'Efua Addo', minutesAgo: 15, channel: 'momo_mtn', outlet: 'East Legon', counter: 'Counter 1', amount: 31_200, status: 'failed', source: 'prompt', reason: FAILURE_REASONS.timeout },
  { name: 'Kofi Danso', minutesAgo: 24, channel: 'bank_transfer', outlet: 'Osu', counter: null, amount: 240_000, status: 'successful', source: 'link' },
  { name: 'Abena Ofori', minutesAgo: 40, channel: 'momo_at', outlet: 'East Legon', counter: 'Counter 1', amount: 5_800, status: 'reversed', source: 'qr' },
  { name: 'Nana Agyei', minutesAgo: 51, channel: 'card_mastercard', outlet: 'Kumasi · Adum', counter: null, amount: 64_000, status: 'successful', source: 'tap_to_pay' },
  { name: 'Esi Quaye', minutesAgo: 58, channel: 'momo_mtn', outlet: 'Osu', counter: 'Counter 2', amount: 13_200, status: 'successful', source: 'qr' },
  { name: 'Kojo Badu', minutesAgo: 65, channel: 'momo_telecel', outlet: 'East Legon', counter: 'Counter 1', amount: 7_400, status: 'failed', source: 'prompt', reason: FAILURE_REASONS.network },
  { name: 'Adwoa Sarpong', minutesAgo: 82, channel: 'momo_mtn', outlet: 'Kumasi · Adum', counter: 'Counter 1', amount: 41_000, status: 'successful', source: 'qr' },
];

/** How far back the design moments reach, plus a small margin. */
export const DESIGN_MOMENT_MINUTES = Math.max(...MOMENTS.map((m) => m.minutesAgo)) + 3;

/** Successful volume the design moments add to today, in pesewas. */
export const DESIGN_MOMENT_VOLUME = MOMENTS.filter((m) => m.status === 'successful').reduce((sum, m) => sum + m.amount, 0);

/** Inserts the design moments relative to `at`. */
export function seedDesignMoments(writer: TxnWriter, merchant: SeededMerchant, customers: Map<string, number>, at: Date, incident: IncidentWindow): void {
  const invoiceLink = get<{ id: number }>("SELECT id FROM payment_links WHERE slug = 'asantewaa-invoice'")?.id ?? null;
  for (const m of MOMENTS) {
    const customerId = customers.get(m.name) ?? null;
    const customer = customerId ? get<{ contact_masked: string }>('SELECT contact_masked FROM customers WHERE id = ?', [customerId]) : undefined;
    const outlet = merchant.outlets.find((o) => o.name === m.outlet) ?? merchant.outlets[0];
    const counter = m.counter ? outlet.counters.find((c) => c.name.startsWith(m.counter as string)) ?? null : null;
    const createdAt = new Date(at.getTime() - m.minutesAgo * MINUTE);
    writer.insert({
      merchantId: merchant.id, mode: 'live', outletId: outlet.id, counterId: counter?.id ?? null, linkId: m.source === 'link' ? invoiceLink : null,
      customerId, channel: m.channel, source: m.source, payerName: m.name, payerContact: customer?.contact_masked ?? 'Unknown', amount: m.amount,
      status: m.status, failureReason: m.reason ?? null,
      incidentId: m.status === 'failed' && m.channel === incident.channel && createdAt >= incident.from ? incident.id : null, createdAt,
    });
  }
}

function txnFor(sql: string, params: (string | number)[]): TransactionRow | undefined {
  return get<TransactionRow>(sql, params);
}

function insertCase(c: {
  reference: string; merchantId: number; topic: string; subject: string; description: string; status: string; priority?: string;
  owner: string; assignee?: string | null; raisedBy: string; transactionId?: number | null; settlementId?: number | null; incidentId?: string | null;
  partnerRef?: string | null; due?: Date | null; rating?: number | null; rootCause?: string | null; created: Date; updated: Date; resolved?: Date | null;
}): number {
  return run(
    `INSERT INTO cases (reference, merchant_id, topic, subject, description, status, priority, owner_party, assignee, raised_by, transaction_id,
       settlement_id, incident_id, partner_reference, due_at, rating, root_cause, created_at, updated_at, resolved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      c.reference, c.merchantId, c.topic, c.subject, c.description, c.status, c.priority ?? 'normal', c.owner, c.assignee ?? null, c.raisedBy,
      c.transactionId ?? null, c.settlementId ?? null, c.incidentId ?? null, c.partnerRef ?? null, c.due ? iso(c.due) : null, c.rating ?? null,
      c.rootCause ?? null, iso(c.created), iso(c.updated), c.resolved ? iso(c.resolved) : null,
    ],
  ).lastId;
}

function message(caseId: number, kind: 'merchant' | 'staff' | 'partner' | 'system', author: string, body: string, at: Date, internal = 0): void {
  run('INSERT INTO case_messages (case_id, author_kind, author_name, body, internal, created_at) VALUES (?, ?, ?, ?, ?, ?)', [caseId, kind, author, body, internal, iso(at)]);
}

function nextMonday(at: Date): Date {
  let d = addDays(startOfDay(at), 1);
  while (d.getUTCDay() !== 1) d = addDays(d, 1);
  if (d.getTime() - at.getTime() < 2 * DAY) d = addDays(d, 7);
  return new Date(d.getTime() + 17 * HOUR);
}

/** Refunds and the open chargeback. Runs before settlement so refunds are deducted from payouts. */
export function seedRefundsAndDispute(at: Date, customers: Map<string, number>): void {
  const abena = customers.get('Abena Ofori') ?? 0;
  const refunded = txnFor(
    "SELECT * FROM transactions WHERE customer_id = ? AND status = 'successful' AND created_at < ? ORDER BY created_at DESC LIMIT 1",
    [abena, iso(addDays(at, -9))],
  );
  if (refunded) {
    const opened = new Date(new Date(refunded.created_at).getTime() + 5 * HOUR);
    const closed = addDays(opened, 2);
    const caseId = insertCase({
      reference: 'SUP-3251', merchantId: 10482, topic: 'dispute', subject: 'Refund to Abena Ofori', description: 'Customer was charged for an order that was cancelled at the counter.',
      status: 'resolved', owner: 'PSP partner via NkabomPay', assignee: 'Selorm Dogbe', raisedBy: 'Akosua Mensah', transactionId: refunded.id,
      partnerRef: 'PSP-RF-20931', rating: 5, rootCause: 'Order cancelled after payment', created: opened, updated: closed, resolved: closed,
    });
    message(caseId, 'merchant', 'Akosua Mensah', 'Please refund this customer. Her order was cancelled after she paid.', opened);
    message(caseId, 'staff', 'Selorm Dogbe', 'Sent to the PSP partner as a full refund. They usually finish within 2 working days.', new Date(opened.getTime() + 2 * HOUR));
    message(caseId, 'partner', 'PSP partner', `Refund processed to ${refunded.payer_contact}.`, closed);
    run(
      `INSERT INTO refunds (reference, transaction_id, merchant_id, amount, reason, status, requested_by, requested_by_user, approved_by, approved_by_user, case_id, created_at, processed_at)
       VALUES ('RFD-20931', ?, 10482, ?, 'Order cancelled after payment', 'processed', 'Akosua Mensah', (SELECT id FROM users WHERE email = 'akosua@asantewaakitchen.com.gh'),
         'Kwabena Mensah', (SELECT id FROM users WHERE email = 'kwabena@asantewaakitchen.com.gh'), ?, ?, ?)`,
      [refunded.id, refunded.amount, caseId, iso(opened), iso(closed)],
    );
  }
  const kwame = txnFor(
    "SELECT * FROM transactions WHERE customer_id = ? AND status = 'successful' AND created_at < ? ORDER BY created_at DESC LIMIT 1",
    [customers.get('Kwame Boateng') ?? 0, iso(addDays(at, -1))],
  );
  if (kwame) {
    run(
      `INSERT INTO refunds (reference, transaction_id, merchant_id, amount, reason, status, requested_by, requested_by_user, created_at)
       VALUES ('RFD-21107', ?, 10482, ?, 'Charged twice for the same order at the counter', 'awaiting_approval', 'Ama Kyei',
         (SELECT id FROM users WHERE email = 'finance@asantewaakitchen.com.gh'), ?)`,
      [kwame.id, kwame.amount, iso(new Date(at.getTime() - 3 * HOUR))],
    );
  }
  const disputed = txnFor(
    "SELECT * FROM transactions WHERE merchant_id = 10482 AND channel = 'card_mastercard' AND status = 'successful' AND created_at BETWEEN ? AND ? ORDER BY amount DESC LIMIT 1",
    [iso(addDays(at, -12)), iso(addDays(at, -6))],
  );
  if (disputed) {
    run('UPDATE transactions SET amount = 64000, fee = 960, net = 63040 WHERE id = ?', [disputed.id]);
    const opened = new Date(Math.min(at.getTime() - 20 * MINUTE, startOfDay(at).getTime() + 9 * HOUR + 14 * MINUTE));
    const respondBy = nextMonday(at);
    const caseId = insertCase({
      reference: 'SUP-3342', merchantId: 10482, topic: 'dispute', subject: 'Customer dispute · GH₵ 640.00', description: 'Chargeback request on a card payment. The cardholder says the order was not delivered.',
      status: 'waiting_on_merchant', priority: 'high', owner: 'PSP partner via NkabomPay', assignee: 'Selorm Dogbe', raisedBy: 'PSP partner', transactionId: disputed.id,
      partnerRef: 'PSP-CB-55120', due: respondBy, created: opened, updated: opened,
    });
    message(caseId, 'system', 'NkabomPay', 'Case opened from a chargeback notice sent by the PSP partner.', opened);
    message(caseId, 'staff', 'Selorm Dogbe', 'The cardholder says the order was not delivered. Please upload the delivery note or rider log before the deadline so the PSP partner can decide in your favour.', new Date(opened.getTime() + 4 * MINUTE));
    run(
      `INSERT INTO disputes (transaction_id, merchant_id, case_id, reason, amount, status, respond_by, created_at)
       VALUES (?, 10482, ?, 'Cardholder says the order was not delivered', 64000, 'evidence_needed', ?, ?)`,
      [disputed.id, caseId, iso(respondBy), iso(opened)],
    );
  }
}

function batchFor(merchantId: number, where: string, params: (string | number)[] = []): SettlementRow | undefined {
  return get<SettlementRow>(`SELECT * FROM settlements WHERE merchant_id = ? AND ${where}`, [merchantId, ...params]);
}

function flagBatch(batch: SettlementRow, status: 'under_review' | 'bounced'): void {
  run("UPDATE settlements SET status = ?, reconciliation = 'differences' WHERE id = ?", [status, batch.id]);
}

function difference(batchId: number, kind: string, ref: string | null, amount: number, description: string, caseId: number | null, owner: string, found: Date): void {
  run(
    `INSERT INTO settlement_differences (settlement_id, kind, transaction_reference, amount, description, status, case_id, owner, found_at, raised_at)
     VALUES (?, ?, ?, ?, ?, 'checking', ?, ?, ?, ?)`,
    [batchId, kind, ref, amount, description, caseId, owner, iso(found), iso(new Date(found.getTime() + 20 * HOUR))],
  );
}

/** Reconciliation differences under review (Process 3, step 6) and the cases raised for them. */
export function seedSettlementDifferences(at: Date): void {
  const weekend = batchFor(10482, "period_start <> period_end AND paid_at <= ? ORDER BY period_end DESC LIMIT 1", [iso(addDays(at, -3))]);
  if (weekend) {
    const paid = new Date(weekend.paid_at as string);
    const missing = txnFor("SELECT * FROM transactions WHERE settlement_id = ? AND channel = 'momo_mtn' ORDER BY ABS(amount - 6000) LIMIT 1", [weekend.id]);
    const doubleFee = txnFor('SELECT * FROM transactions WHERE settlement_id = ? ORDER BY fee DESC LIMIT 1', [weekend.id]);
    const caseId = insertCase({
      reference: 'SUP-3318', merchantId: 10482, topic: 'settlement', subject: `Settlement ${weekend.reference} short`, description: 'Daily reconciliation found differences between our records and the bank partner file.',
      status: 'with_partner', owner: 'Bank partner via NkabomPay', assignee: 'Comfort Adjei', raisedBy: 'Reconciliation check', settlementId: weekend.id,
      partnerRef: 'BNK-CASE-88213', due: addDays(at, 1), created: new Date(paid.getTime() + DAY), updated: addDays(at, -1),
    });
    message(caseId, 'system', 'Reconciliation check', `Daily reconciliation found 2 differences in ${weekend.reference}.`, paid);
    message(caseId, 'staff', 'Comfort Adjei', 'We raised both items with the bank partner under their case BNK-CASE-88213. You do not need to do anything.', new Date(paid.getTime() + DAY));
    message(caseId, 'partner', 'Bank partner', 'Checking the settlement file against the PSP payout instruction. Update expected within 2 working days.', addDays(at, -1));
    if (missing) {
      const paidOn = dayMonth(missing.completed_at ?? missing.created_at);
      difference(weekend.id, 'missing_from_bank_file', missing.reference, missing.amount, `Your customer paid on ${paidOn}, but the payment is not in the settlement file the bank partner sent.`, caseId, 'Comfort Adjei', paid);
    }
    if (doubleFee) difference(weekend.id, 'fee_charged_twice', doubleFee.reference, doubleFee.fee, 'The processing fee for this payment was deducted two times.', caseId, 'Comfort Adjei', paid);
    flagBatch(weekend, 'under_review');
  }
  const others: [number, string, string, string, string, number, string, string][] = [
    [10311, 'payout_bounced', 'Payout bounced: account closed', 'account', 'Settlement account closed, new account needed', 2, 'waiting_on_merchant', 'SUP-3340'],
    [10377, 'refund_deducted_twice', 'Card refund deducted twice by PSP partner', 'settlement', 'Refund deducted twice from payout', 1, 'with_partner', 'SUP-3337'],
    [10425, 'not_in_our_records', 'Payment in PSP file but not in our records', 'settlement', 'Unknown payment in settlement file', 0, 'in_progress', 'SUP-3343'],
  ];
  others.forEach(([merchantId, kind, description, topic, subject, daysAgo, status, reference]) => {
    const batch = batchFor(merchantId, "status = 'paid' AND paid_at <= ? ORDER BY paid_at DESC LIMIT 1", [iso(addDays(at, -daysAgo))]);
    if (!batch) return;
    const found = new Date(batch.paid_at as string);
    const amount = kind === 'payout_bounced' ? batch.net : kind === 'refund_deducted_twice' ? 41_240 : 22_600;
    const caseId = insertCase({
      reference, merchantId, topic, subject, description, status, owner: kind === 'payout_bounced' ? 'NkabomPay Finance' : kind === 'refund_deducted_twice' ? 'PSP partner via NkabomPay' : 'NkabomPay Technology',
      assignee: kind === 'not_in_our_records' ? 'Kojo Antwi' : 'Comfort Adjei', raisedBy: 'Reconciliation check', settlementId: batch.id,
      partnerRef: kind === 'refund_deducted_twice' ? 'PSP-CASE-77104' : null, due: addDays(at, 1), created: found, updated: found,
    });
    message(caseId, 'system', 'Reconciliation check', `${description} (${batch.reference}).`, found);
    difference(batch.id, kind, null, amount, description, caseId, kind === 'not_in_our_records' ? 'Kojo Antwi' : 'Comfort Adjei', found);
    flagBatch(batch, kind === 'payout_bounced' ? 'bounced' : 'under_review');
  });
}

const OWNER_NAMES: Record<number, string> = { 10482: 'Akosua Mensah', 10311: 'Nii Lartey', 10377: 'Kwaku Boakye', 10425: 'Dzifa Agbeko' };

/** Open and closed support cases across merchants (Process 4). */
export function seedSupportCases(rnd: Random, at: Date, incidentId: string): void {
  const qr = insertCase({
    reference: 'SUP-3307', merchantId: 10482, topic: 'tools', subject: 'Kumasi outlet QR not printing', description: 'The QR code for Kumasi Counter 1 prints as a blank page.',
    status: 'in_progress', owner: 'NkabomPay support', assignee: 'Kojo Antwi', raisedBy: 'Yaw Asante', due: addDays(at, 1), created: addDays(at, -4), updated: addDays(at, -1),
  });
  message(qr, 'merchant', 'Yaw Asante', 'The QR code for Counter 1 prints as a blank page on our printer.', addDays(at, -4));
  message(qr, 'staff', 'Kojo Antwi', 'Thanks Yaw. Which printer do you use at the Kumasi counter? We are trying the same file on our side.', new Date(addDays(at, -4).getTime() + 2 * HOUR + 10 * MINUTE));
  message(qr, 'staff', 'Kojo Antwi', 'The PDF uses a font your printer driver does not support. A fixed download is being tested.', addDays(at, -1));
  const terminal = insertCase({
    reference: 'SUP-3328', merchantId: 10482, topic: 'tools', subject: 'Osu card terminal keeps disconnecting', description: 'The card terminal at Osu Counter 1 drops its connection several times a day.',
    status: 'resolved', owner: 'NkabomPay support', assignee: 'Kojo Antwi', raisedBy: 'Kojo Badu', created: addDays(at, -9), updated: addDays(at, -6), resolved: addDays(at, -6),
  });
  message(terminal, 'merchant', 'Kojo Badu', 'The card terminal at Osu Counter 1 drops its connection several times a day. Customers have to pay by MoMo instead.', addDays(at, -9));
  message(terminal, 'staff', 'Kojo Antwi', 'Sorry about this. The terminal belongs to the PSP partner, so we have asked them to check it remotely.', new Date(addDays(at, -9).getTime() + HOUR + 40 * MINUTE));
  message(terminal, 'partner', 'PSP partner', 'The terminal SIM was replaced. It has stayed online since this morning.', addDays(at, -6));
  const agreement = insertCase({
    reference: 'SUP-3299', merchantId: 10482, topic: 'account', subject: 'Upload signed partner agreement', description: 'The PSP partner needs the updated agreement signed by both owners.',
    status: 'waiting_on_merchant', owner: 'NkabomPay onboarding', assignee: 'Abena Darko', raisedBy: 'Abena Darko', due: addDays(at, 3), created: addDays(at, -6), updated: addDays(at, -6),
  });
  message(agreement, 'staff', 'Abena Darko', 'Please sign and upload the updated partner agreement. Both owners need to sign page 4.', addDays(at, -6));
  const open: [string, number, string, string, string, string, string | null, string | null][] = [
    ['SUP-3341', 10425, 'payment', 'Telecel payments failing this morning', 'in_progress', 'NkabomPay, then PSP partner', 'Selorm Dogbe', incidentId],
    ['SUP-3344', 10425, 'payment', 'Payment not showing on dashboard', 'new', 'NkabomPay, then PSP partner', null, null],
    ['SUP-3345', 10311, 'dispute', 'Customer says she was charged for a cancelled order', 'new', 'PSP partner via NkabomPay', null, null],
    ['SUP-3346', 10377, 'account', 'Add a second outlet in Kejetia', 'new', 'NkabomPay onboarding', null, null],
    ['SUP-3339', 10377, 'tools', 'Monthly report shows the wrong outlet name', 'in_progress', 'NkabomPay support', 'Kojo Antwi', null],
  ];
  open.forEach(([reference, merchantId, topic, subject, status, owner, assignee, incident], i) => {
    const created = new Date(at.getTime() - (i + 1) * 3 * HOUR);
    const raisedBy = OWNER_NAMES[merchantId] ?? 'Merchant';
    const id = insertCase({ reference, merchantId, topic, subject, description: subject, status, owner, assignee, raisedBy, incidentId: incident, due: addDays(created, 1), created, updated: created });
    message(id, 'merchant', raisedBy, subject, created);
  });
  const topics = ['payment', 'settlement', 'tools', 'account', 'payment', 'tools'] as const;
  const subjects: Record<string, string> = {
    payment: 'Payment showing as pending', settlement: 'Settlement arrived late', tools: 'Report download not working', account: 'Change of business phone number',
  };
  for (let i = 0; i < 14; i++) {
    const topic = topics[i % topics.length];
    const created = addDays(at, -rnd.int(8, 55));
    const resolved = new Date(created.getTime() + rnd.int(3, 60) * HOUR);
    const merchantId = rnd.pick([10482, 10311, 10377, 10425]);
    const assignee = rnd.pick(['Selorm Dogbe', 'Kojo Antwi', 'Comfort Adjei']);
    const id = insertCase({
      reference: `SUP-${3200 + i * 3}`, merchantId, topic, subject: subjects[topic], description: subjects[topic],
      status: 'closed', owner: 'NkabomPay support', assignee, raisedBy: OWNER_NAMES[merchantId],
      rating: rnd.int(3, 5), rootCause: rnd.pick(['Partner delay', 'Customer error', 'Our configuration', 'Network timeout']), created, updated: resolved, resolved,
    });
    // Fixed reply times keep the random sequence, and every figure seeded after this, unchanged.
    const replied = new Date(created.getTime() + Math.min(FIRST_REPLY_MINUTES[i] * MINUTE, (resolved.getTime() - created.getTime()) / 2));
    message(id, 'merchant', OWNER_NAMES[merchantId], `${subjects[topic]}.`, created);
    message(id, 'staff', assignee, 'Thanks for letting us know. We are looking into it and will update you here.', replied);
    message(id, 'staff', assignee, 'This is fixed now. Reply here if you still see the problem.', resolved);
  }
}

/** Minutes until the first answer on the older closed cases, so "Median first reply" has history. */
const FIRST_REPLY_MINUTES = [95, 130, 72, 210, 118, 160, 84, 145, 190, 101, 66, 175, 124, 138];

/** Links each case to the team member who opened it, so people who only see their own cases find them. */
export function linkCaseAuthors(): void {
  run(
    `UPDATE cases SET raised_by_user = (
       SELECT m.user_id FROM memberships m
       WHERE m.merchant_id = cases.merchant_id AND m.display_name = cases.raised_by AND m.user_id IS NOT NULL AND m.status = 'active'
       LIMIT 1)
     WHERE raised_by_user IS NULL`,
  );
}

/** Leadership decisions waiting in the operations control room. */
export function seedDecisions(at: Date): void {
  const review = dayMonth(addDays(at, 3));
  const finance = dayMonth(addDays(at, 5));
  const decisions: [string, string, string, string, string, number | null, number | null, string][] = [
    ['Partner background checks are too slow', 'Process 1 · step 6', '/ops/onboarding', 'New merchants wait almost a week to go live; two have said they may sign with a competitor.', 'Ask the PSP partner for a 1-day service level in the agreement, or pre-check low-risk merchants ourselves.', 1, 6, `Banking & Partner Relationships Manager, at the partner review on ${review}`],
    ['Settlement differences take 3.4 days to clear', 'Process 3 · step 6', '/ops/settlement', 'Merchants are short-paid until it is solved, and it damages trust in our reports.', 'Daily call with the bank partner, or a rule that we pay small differences up front and recover them later.', 3, 6, `Finance & Controls with Risk & Compliance, by ${finance}`],
    ['No one owns the "staff access review" process', 'Other processes', '/ops', 'Former staff could keep dashboard access; this is a data-security risk.', 'Assign to Technology & Data Security, with People & Change notifying leavers on their last day.', null, null, 'Managing Director, at the next leadership meeting'],
  ];
  decisions.forEach(([issue, process, link, why, options, processNo, step, decider], i) =>
    run('INSERT INTO management_decisions (issue, process, link, why, options, process_no, step, decider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      issue, process, link, why, options, processNo, step, decider, iso(addDays(at, -3 - i)),
    ]),
  );
}

/** The payment behind the refund waiting for approval, so the notice opens where the Owner can decide. */
function refundLink(): string {
  const row = get<{ reference: string }>("SELECT t.reference FROM refunds r JOIN transactions t ON t.id = r.transaction_id WHERE r.reference = 'RFD-21107'");
  return row ? `/transactions/${row.reference}` : '/transactions';
}

export function seedNotices(at: Date): void {
  const latestPaid = get<{ reference: string; net: number; paid_at: string }>(
    "SELECT reference, net, paid_at FROM settlements WHERE merchant_id = 10482 AND status = 'paid' ORDER BY paid_at DESC LIMIT 1",
  );
  const notes: [string, string, string, string, Date][] = [
    ['warning', 'Customer dispute needs your evidence', 'Upload a delivery note for case SUP-3342 before the deadline.', '/support?case=SUP-3342', new Date(at.getTime() - 50 * MINUTE)],
    ['info', 'Monthly statement is ready', 'Your statement for last month has been shared with your accountant.', '/reports', addDays(startOfDay(at), -Math.max(0, at.getUTCDate() - 1))],
    ['warning', 'Refund waiting for approval', 'Ama Kyei asked to refund a payment from Kwame Boateng.', refundLink(), new Date(at.getTime() - 3 * HOUR)],
  ];
  if (latestPaid) {
    notes.unshift(['success', `Settlement ${latestPaid.reference} paid`, `GH₵ ${(latestPaid.net / 100).toLocaleString('en-GH', { minimumFractionDigits: 2 })} was paid to account ••••4821.`, '/settlements', new Date(latestPaid.paid_at)]);
  }
  notes.forEach(([kind, title, body, link, when], i) =>
    run('INSERT INTO notifications (merchant_id, kind, title, body, link, created_at, read_at) VALUES (10482, ?, ?, ?, ?, ?, ?)', [
      kind, title, body, link, iso(when), i > 2 ? iso(at) : null,
    ]),
  );
  const staffNotes: [string, string, string][] = [
    ['danger', 'Incident INC-0412 is open', '/ops/incidents'],
    ['warning', 'Volta Fresh Juices has waited 4 days on partner checks', '/ops/onboarding'],
    ['warning', '4 settlement differences are open', '/ops/settlement'],
  ];
  staffNotes.forEach(([kind, title, link], i) =>
    run("INSERT INTO notifications (merchant_id, audience, kind, title, link, created_at) VALUES (NULL, 'staff', ?, ?, ?, ?)", [kind, title, link, iso(new Date(at.getTime() - (i + 1) * 40 * MINUTE))]),
  );
  const audits: [string, string, string, number | null, number][] = [
    ['Comfort Adjei, Finance & Controls', 'Approved settlement account change', 'Osu Grill House · second approver', 10311, 70],
    ['Kwame Asare, Merchant Services Ops', 'Opened incident INC-0412', 'Telecel mobile money delays', null, 150],
    ['Reconciliation check', 'Raised settlement difference with bank partner', 'Asantewaa Kitchen', 10482, 200],
    ['Abena Darko, Onboarding', 'Moved Volta Fresh Juices to partner background check', 'Process 1 · step 6', 10501, 1500],
    ['Efua Boateng, Risk & Compliance', 'Exported onboarding register for compliance review', '7 merchants', null, 1600],
  ];
  audits.forEach(([actor, action, detail, merchantId, minutesAgo]) =>
    run('INSERT INTO audit_log (actor, merchant_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)', [actor, merchantId, action, detail, iso(new Date(at.getTime() - minutesAgo * MINUTE))]),
  );
  all<{ reference: string; amount: number; payer_contact: string; created_at: string }>(
    "SELECT reference, amount, payer_contact, created_at FROM transactions WHERE merchant_id = 10482 AND status = 'successful' AND channel LIKE 'momo%' ORDER BY created_at DESC LIMIT 3",
  ).forEach((t) =>
    run("INSERT INTO messages (channel, recipient, body, merchant_id, created_at, read_at) VALUES ('sms', ?, ?, 10482, ?, ?)", [
      t.payer_contact, `You paid GH₵ ${(t.amount / 100).toFixed(2)} to Asantewaa Kitchen. Ref ${t.reference}. Keep this message as your receipt.`, t.created_at, t.created_at,
    ]),
  );
}

/**
 * Settings, Team & roles: a role change waiting for a second owner, and an
 * approved invitation Yaw Asante, the Kumasi manager, has not accepted yet.
 */
export function seedTeamRequests(at: Date): void {
  const user = (email: string): number | undefined => get<{ id: number }>('SELECT id FROM users WHERE email = ?', [email])?.id;
  const akosua = user('akosua@asantewaakitchen.com.gh');
  const kwabena = user('kwabena@asantewaakitchen.com.gh');
  const kojo = get<{ id: number }>("SELECT id FROM memberships WHERE merchant_id = 10482 AND email = 'kojo@asantewaakitchen.com.gh'");
  const kumasi = get<{ id: number }>("SELECT id FROM outlets WHERE merchant_id = 10482 AND name = 'Kumasi · Adum'");
  if (!akosua || !kwabena || !kojo || !kumasi) return;
  const asked = addDays(at, -12);
  const summary = 'Change role: Kojo Badu to Finance';
  run(
    `INSERT INTO approval_requests (merchant_id, kind, summary, subject_id, payload, requested_by, requested_by_name, created_at)
     VALUES (10482, 'change_role', ?, ?, '{"role":"finance","outlet_id":null}', ?, 'Kwabena Mensah', ?)`,
    [summary, kojo.id, kwabena, iso(asked)],
  );
  audit('Kwabena Mensah', `Asked for approval: ${summary}`, { merchantId: 10482, at: iso(asked) });
  const invited = addDays(at, -2);
  const invite = 'Invite Yaw Asante as Outlet manager (Kumasi · Adum)';
  const memberId = run(
    `INSERT INTO memberships (merchant_id, display_name, email, role, outlet_id, status, invited_by, approved_by, created_at, invite_token, invite_expires_at)
     VALUES (10482, 'Yaw Asante', 'yaw@asantewaakitchen.com.gh', 'outlet_manager', ?, 'invited', ?, ?, ?, ?, ?)`,
    [kumasi.id, akosua, kwabena, iso(invited), randomString(24, 'abcdefghjkmnpqrstuvwxyz23456789'), iso(addDays(invited, 7))],
  ).lastId;
  run(
    `INSERT INTO approval_requests (merchant_id, kind, summary, subject_id, payload, status, requested_by, requested_by_name, decided_by, decided_by_name, created_at, decided_at)
     VALUES (10482, 'invite_member', ?, ?, ?, 'approved', ?, 'Akosua Mensah', ?, 'Kwabena Mensah', ?, ?)`,
    [invite, memberId, JSON.stringify({ role: 'outlet_manager', outlet_id: kumasi.id }), akosua, kwabena, iso(invited), iso(new Date(invited.getTime() + 40 * MINUTE))],
  );
  audit('Akosua Mensah', `Asked for approval: ${invite}`, { merchantId: 10482, at: iso(invited) });
  audit('Kwabena Mensah', `Approved: ${invite}`, { merchantId: 10482, at: iso(new Date(invited.getTime() + 40 * MINUTE)) });
}
