import { all, get, run } from '../core';
import { DAY, HOUR, addDays, iso, startOfDay } from '../../lib/dates';
import { Random } from '../../lib/random';
import { runSettlementCycle } from '../../services/settlements';
import { FOOD_HOURS, RETAIL_HOURS, TxnWriter, generateActivity } from './activity';
import type { ActivityProfile } from './activity';
import { insertLiveMerchant } from './merchants';
import type { MerchantSpec, SeedContext } from './merchants';

/**
 * Onboarding history for the operations console: when each step started and
 * finished for the businesses in the queue, and a dozen businesses that went
 * live in the last three weeks, so every figure on Process 1 is measured from
 * records rather than typed in.
 */

/**
 * How long each step takes, in hours. Most applications move at the base pace;
 * about one in five hits a long delay at step 2 (documents) or step 6 (the
 * partner's KYB, the known bottleneck), which is what makes some of them late.
 */
const HOURS: Record<number, { base: [number, number]; tail?: [number, number] }> = {
  2: { base: [4, 20], tail: [50, 96] },
  3: { base: [1.5, 5] },
  4: { base: [4, 14] },
  5: { base: [6, 20] },
  6: { base: [24, 44], tail: [100, 160] },
  7: { base: [3, 8] },
  8: { base: [1, 3.5] },
  9: { base: [5, 16] },
};
const TAIL_CHANCE = 0.2;

const HANDLER: Record<number, string> = {
  2: 'Merchant',
  3: 'Abena Darko',
  4: 'Efua Boateng',
  5: 'Bank partner',
  6: 'PSP partner',
  7: 'PSP partner',
  8: 'Abena Darko',
  9: 'Kwame Asare',
};

/** What the activity log says when each step finishes. */
export const STEP_DONE: Record<number, string> = {
  2: 'Documents complete',
  3: 'Documents checked and complete',
  4: 'Risk level set',
  5: 'Bank confirmed the account',
  6: 'KYB passed and channels approved',
  7: 'Merchant ID created',
  8: 'Dashboard and QR codes set up',
  9: 'Training done; went live',
  10: 'First live payment',
  11: 'First settlement paid',
};

function timing(merchantId: number, step: number, started: Date, finished: Date | null, by: string): void {
  run('INSERT INTO onboarding_timings (merchant_id, step, started_at, finished_at, handled_by) VALUES (?, ?, ?, ?, ?)', [
    merchantId,
    step,
    iso(started),
    finished ? iso(finished) : null,
    by,
  ]);
}

/** Hours for one step. `delayed` forces the long delay (true) or the base pace (false); otherwise it is drawn. */
function hoursFor(rnd: Random, step: number, delayed?: boolean): number {
  const { base, tail } = HOURS[step];
  const late = tail !== undefined && (delayed ?? rnd.next() < TAIL_CHANCE);
  const [low, high] = late && tail ? tail : base;
  return low + rnd.next() * (high - low);
}

/** Gives each queued application what a real one has: an owner record, an outlet in review and the channels asked for. */
function completeQueueApplications(rnd: Random): void {
  const queue = all<{ id: number; city: string; owner: string; phone: string; created_at: string }>(
    `SELECT m.id, m.city, ms.display_name AS owner, m.phone, m.created_at FROM merchants m
     JOIN memberships ms ON ms.merchant_id = m.id AND ms.role = 'owner' WHERE m.status = 'onboarding' AND m.submitted_at IS NOT NULL`,
  );
  for (const m of queue) {
    run("INSERT INTO merchant_owners (merchant_id, full_name, role, ghana_card, phone, ownership_pct, created_at) VALUES (?, ?, 'owner_director', ?, ?, 100, ?)", [
      m.id,
      m.owner,
      `GHA-${rnd.string(9, '0123456789')}-${rnd.string(1, '0123456789')}`,
      m.phone,
      m.created_at,
    ]);
    run("INSERT INTO outlets (merchant_id, name, address, city, manager_name, status, created_at) VALUES (?, ?, ?, ?, ?, 'setup_review', ?)", [
      m.id,
      m.city,
      `High Street, ${m.city}`,
      m.city,
      m.owner,
      m.created_at,
    ]);
    run("UPDATE merchants SET requested_channels = 'momo_mtn,momo_telecel,momo_at,card_visa,card_mastercard' WHERE id = ?", [m.id]);
  }
}

/** Past step times for the businesses waiting in the queue, ending where each one is now. */
function seedQueueTimings(rnd: Random): void {
  const queue = all<{ id: number; onboarding_step: number; step_started_at: string; handler: string | null }>(
    `SELECT m.id, m.onboarding_step, m.step_started_at, u.first_name || ' ' || u.last_name AS handler
     FROM merchants m LEFT JOIN users u ON u.id = m.onboarding_owner_id WHERE m.status = 'onboarding' AND m.onboarding_step >= 2`,
  );
  for (const m of queue) {
    let end = new Date(m.step_started_at);
    timing(m.id, m.onboarding_step, end, null, m.handler ?? HANDLER[m.onboarding_step]);
    for (let step = m.onboarding_step - 1; step >= 2; step--) {
      const start = new Date(end.getTime() - hoursFor(rnd, step) * HOUR);
      timing(m.id, step, start, end, HANDLER[step]);
      end = start;
    }
  }
}

/** The step where a recent application hit a long delay, if it did: four of the twelve, so two in three went live on time. */
type Graduate = [id: number, trading: string, industry: string, city: string, region: string, owner: string, liveDaysAgo: number, food: boolean, delayedAt?: 2 | 6];

const GRADUATES: Graduate[] = [
  [10430, 'Kokrobite Fish Grill', 'Food service', 'Kokrobite', 'Greater Accra', 'Esi Amissah', 0.6, true],
  [10431, 'Teshie Phone Repairs', 'Retail', 'Teshie', 'Greater Accra', 'Fiifi Mensah', 1.3, false],
  [10432, 'Madina Fresh Mart', 'Retail', 'Madina', 'Greater Accra', 'Amina Sulemana', 2.2, false],
  [10433, 'Takoradi Harbour Cafe', 'Food service', 'Takoradi', 'Western', 'Ekua Aidoo', 3.1, true, 6],
  [10434, 'Kasoa Building Supplies', 'Retail', 'Kasoa', 'Central', 'Kwesi Arthur', 4.4, false],
  [10435, 'Ho Garden Restaurant', 'Food service', 'Ho', 'Volta', 'Selasi Agbeko', 5.6, true],
  [10436, 'Tema Community 1 Pharmacy', 'Retail', 'Tema', 'Greater Accra', 'Nana Ampofo', 6.5, false, 2],
  [10437, 'Koforidua Bead Market', 'Retail', 'Koforidua', 'Eastern', 'Akua Ofori', 9.2, false],
  [10438, 'Achimota Jollof Spot', 'Food service', 'Accra', 'Greater Accra', 'Kofi Boadu', 11.5, true, 6],
  [10439, 'Sunyani Agro Inputs', 'Retail', 'Sunyani', 'Another region', 'Yaw Boateng', 14.3, false],
  [10440, 'Cantonments Barbers', 'Services', 'Accra', 'Greater Accra', 'Kwame Tetteh', 17.1, false, 6],
  [10441, 'Bolga Basket Weavers', 'Retail', 'Bolgatanga', 'Another region', 'Asibi Ayamga', 20.4, false],
];

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function graduateSpec(g: Graduate, index: number): MerchantSpec {
  const [id, trading, industry, city, region, owner, liveDaysAgo, food] = g;
  const email = `${owner.split(' ')[0].toLowerCase()}@${slug(trading)}.com.gh`;
  const phone = `020${String(4400000 + index * 9137).padStart(7, '0')}`;
  return {
    id, legal: `${trading} Ltd.`, trading, type: 'company', industry, region, city, email, phone, liveDaysAgo,
    monthly: (food ? 4 : 3) * 1_000_000, bank: ['GCB Bank', city, `10${String(3300000 + index * 711).padStart(8, '0')}`],
    channels: 'momo_mtn,momo_telecel,momo_at,card_visa,card_mastercard', limit: 2_000_000,
    outlets: [{ name: city, address: `Main Street, ${city}`, city, manager: owner, weight: 1, counters: [['Counter 1', 'qr_prompt']] }],
    team: [{ name: owner, email, role: 'owner', phone, lastActiveHoursAgo: 4 + index }],
  };
}

/** Rewrites a graduate's onboarding record with a realistic, step-by-step history ending at go-live. */
function graduateTimeline(rnd: Random, merchantId: number, liveAt: Date, delayedAt: number | undefined): void {
  const hours = [2, 3, 4, 5, 6, 7, 8, 9].map((step) => [step, hoursFor(rnd, step, step === delayedAt)] as const);
  const total = hours.reduce((sum, [, h]) => sum + h, 0);
  const submitted = new Date(liveAt.getTime() - total * HOUR);
  run('DELETE FROM onboarding_events WHERE merchant_id = ?', [merchantId]);
  run('UPDATE merchants SET created_at = ?, submitted_at = ? WHERE id = ?', [iso(addDays(submitted, -1)), iso(submitted), merchantId]);
  const owner = get<{ display_name: string }>("SELECT display_name FROM memberships WHERE merchant_id = ? AND role = 'owner'", [merchantId])?.display_name ?? 'Merchant';
  run("INSERT INTO onboarding_events (merchant_id, step, action, actor, created_at) VALUES (?, 1, 'Submitted the application', ?, ?)", [merchantId, owner, iso(submitted)]);
  let at = submitted;
  for (const [step, h] of hours) {
    const end = new Date(at.getTime() + h * HOUR);
    const by = step === 2 ? owner : HANDLER[step];
    timing(merchantId, step, at, end, by);
    run('INSERT INTO onboarding_events (merchant_id, step, action, actor, created_at) VALUES (?, ?, ?, ?, ?)', [merchantId, step, STEP_DONE[step], by, iso(end)]);
    at = end;
  }
}

/** Steps 10 and 11 end with the first real payment and the first paid settlement. */
function finishLateSteps(merchantId: number, liveAt: Date): void {
  const first = get<{ at: string | null }>("SELECT MIN(completed_at) AS at FROM transactions WHERE merchant_id = ? AND mode = 'live' AND status = 'successful'", [merchantId])?.at;
  timing(merchantId, 10, liveAt, first ? new Date(first) : null, 'Merchant');
  let step = 10;
  if (first) {
    run('INSERT INTO onboarding_events (merchant_id, step, action, actor, created_at) VALUES (?, 10, ?, ?, ?)', [merchantId, STEP_DONE[10], 'Merchant', first]);
    const paid = get<{ at: string | null }>("SELECT MIN(paid_at) AS at FROM settlements WHERE merchant_id = ? AND status = 'paid'", [merchantId])?.at;
    timing(merchantId, 11, new Date(first), paid ? new Date(paid) : null, 'Bank partner');
    step = 11;
    if (paid) {
      run('INSERT INTO onboarding_events (merchant_id, step, action, actor, created_at) VALUES (?, 11, ?, ?, ?)', [merchantId, STEP_DONE[11], 'Bank partner', paid]);
      step = 12;
    }
  }
  run('UPDATE merchants SET onboarding_step = ?, waiting_on = ? WHERE id = ?', [
    step,
    step === 10 ? 'Merchant to take the first live payment' : step === 11 ? 'Bank partner to pay the first settlement' : null,
    merchantId,
  ]);
}

/** Recent staff actions for the Control room audit panel, timed around the seeded work. */
function seedOpsAudit(at: Date): void {
  const day = startOfDay(at).getTime();
  const incident = get<{ opened_at: string }>("SELECT opened_at FROM incidents WHERE id = 'INC-0412'")?.opened_at;
  const volta = get<{ step_started_at: string }>('SELECT step_started_at FROM merchants WHERE id = 10501')?.step_started_at;
  const entries: [actor: string, action: string, merchantId: number | null, when: string | undefined][] = [
    ['Abena Darko', 'Sent the application to the PSP partner for KYB', 10501, volta],
    ['Efua Boateng', 'Exported the onboarding register for compliance review', null, iso(new Date(day - 9 * HOUR))],
    ['Kwame Asare', 'Opened incident INC-0412 · Telecel mobile money payments slow', null, incident],
    ['Comfort Adjei', 'Checked a settlement account change before the second approval', 10311, iso(new Date(Math.max(day + HOUR, at.getTime() - 2 * HOUR)))],
  ];
  entries
    .filter((e): e is [string, string, number | null, string] => Boolean(e[3]) && new Date(e[3] as string) <= at)
    .forEach(([actor, action, merchantId, when]) =>
      run('INSERT INTO audit_log (actor, merchant_id, action, created_at) VALUES (?, ?, ?, ?)', [actor, merchantId, action, when]),
    );
}

/**
 * Seeds the queue timings and the recent graduates. Runs last, with its own
 * random sequence, so the rest of the demo data is the same as before.
 */
export function seedOnboardingHistory(ctx: SeedContext, at: Date): void {
  const rnd = new Random(20_261_215);
  completeQueueApplications(rnd);
  seedQueueTimings(rnd);
  const writer = new TxnWriter(rnd);
  const merchants = GRADUATES.map((g, i) => {
    const merchant = insertLiveMerchant(ctx, graduateSpec(g, i));
    graduateTimeline(rnd, merchant.id, addDays(at, -g[6]), g[8]);
    return merchant;
  });
  merchants.forEach((merchant, i) => {
    const [, , , , , , liveDaysAgo, food] = GRADUATES[i];
    const days = Math.floor(liveDaysAgo);
    if (days < 1) return;
    const profile: ActivityProfile = {
      merchant, days, perDay: food ? 18 : 9, customers: food ? 70 : 35, hours: food ? FOOD_HOURS : RETAIL_HOURS,
      mix: [['momo_mtn', 56], ['momo_telecel', 16], ['momo_at', 8], ['card_visa', 14], ['card_mastercard', 6]],
      tickets: { momo: [10, 300], card: [40, 800], bank: [100, 1500] },
    };
    generateActivity(rnd, writer, profile, at, null);
  });
  writer.close();
  const firstDay = startOfDay(addDays(at, -Math.ceil(Math.max(...GRADUATES.map((g) => g[6])))));
  for (let day = firstDay.getTime(); day < startOfDay(at).getTime(); day += DAY) {
    runSettlementCycle(new Date(day + DAY + 30 * 60_000), { sendNotices: false });
  }
  runSettlementCycle(at, { sendNotices: false });
  merchants.forEach((merchant, i) => finishLateSteps(merchant.id, addDays(at, -GRADUATES[i][6])));
  seedOpsAudit(at);
}
