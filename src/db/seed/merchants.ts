import { get, run } from '../core';
import type { CounterRow, Role } from '../types';
import { apiKey, randomHex } from '../../lib/crypto';
import { DAY, HOUR, addDays, iso } from '../../lib/dates';
import { Random } from '../../lib/random';
import { STAFF } from './reference';

export interface Credential {
  salt: string;
  hash: string;
}

export interface SeededCounter {
  id: number;
  name: string;
  method: CounterRow['method'];
}

export interface SeededOutlet {
  id: number;
  name: string;
  weight: number;
  counters: SeededCounter[];
}

export interface SeededLink {
  id: number;
  amount: number | null;
  weight: number;
}

export interface SeededMerchant {
  id: number;
  tradingName: string;
  liveSince: Date;
  outlets: SeededOutlet[];
  links: SeededLink[];
  accountId: number;
}

export interface SeedContext {
  at: Date;
  rnd: Random;
  credentials: Map<string, Credential>;
  staffIds: Map<string, number>;
}

function credentialFor(ctx: SeedContext, email: string): Credential {
  return ctx.credentials.get(email) ?? { salt: randomHex(16), hash: randomHex(32) };
}

function insertUser(ctx: SeedContext, u: { email: string; first: string; last: string; phone: string; kind: 'merchant' | 'staff'; team?: string; title?: string; createdAt: Date; verified?: boolean }): number {
  const cred = credentialFor(ctx, u.email);
  return run(
    `INSERT INTO users (email, password_hash, password_salt, first_name, last_name, phone, kind, staff_team, staff_title, email_verified_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [u.email, cred.hash, cred.salt, u.first, u.last, u.phone, u.kind, u.team ?? null, u.title ?? null, u.verified === false ? null : iso(u.createdAt), iso(u.createdAt)],
  ).lastId;
}

export function seedStaff(ctx: SeedContext): void {
  STAFF.forEach((s) => {
    const id = insertUser(ctx, { email: s.email, first: s.first, last: s.last, phone: s.phone, kind: 'staff', team: s.team, title: s.title, createdAt: addDays(ctx.at, -700) });
    ctx.staffIds.set(s.key, id);
  });
}

export interface OutletSpec {
  name: string;
  address: string;
  city: string;
  manager: string;
  status?: 'active' | 'setup_review';
  weight: number;
  counters: [string, CounterRow['method']][];
}

export interface MemberSpec {
  name: string;
  email: string;
  role: Role;
  outlet?: string;
  phone: string;
  lastActiveHoursAgo: number;
}

export interface MerchantSpec {
  id: number;
  legal: string;
  trading: string;
  type: 'company' | 'sole_proprietor';
  industry: string;
  region: string;
  city: string;
  email: string;
  phone: string;
  liveDaysAgo: number;
  monthly: number;
  bank: [string, string, string];
  outlets: OutletSpec[];
  team: MemberSpec[];
  channels: string;
  limit: number;
}

function insertCounters(ctx: SeedContext, outletId: number, specs: [string, CounterRow['method']][], createdAt: Date): SeededCounter[] {
  return specs.map(([name, method]) => {
    const id = run('INSERT INTO counters (outlet_id, name, method, qr_code, created_at) VALUES (?, ?, ?, ?, ?)', [
      outletId, name, method, `q${ctx.rnd.string(9, 'abcdefghjkmnpqrstuvwxyz23456789')}`, iso(createdAt),
    ]).lastId;
    return { id, name, method };
  });
}

const ALL_DOCS = ['owner_id', 'registration_certificate', 'tin_certificate', 'proof_of_address', 'bank_letter', 'signed_terms'] as const;
const DOC_FILES: Record<(typeof ALL_DOCS)[number], string> = {
  owner_id: 'ghana-card-owner.pdf',
  registration_certificate: 'certificate-of-incorporation.pdf',
  tin_certificate: 'tin-certificate.pdf',
  proof_of_address: 'utility-bill.pdf',
  bank_letter: 'bank-confirmation-letter.pdf',
  signed_terms: 'signed-merchant-terms.pdf',
};

function insertDocuments(ctx: SeedContext, merchantId: number, kinds: readonly (typeof ALL_DOCS)[number][], status: 'uploaded' | 'accepted', at: Date): void {
  kinds.forEach((kind) =>
    run(
      `INSERT INTO merchant_documents (merchant_id, kind, file_name, file_size, status, reviewed_by, uploaded_at, reviewed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [merchantId, kind, DOC_FILES[kind], ctx.rnd.int(180, 2400) * 1024, status, status === 'accepted' ? ctx.staffIds.get('onb1') ?? null : null, iso(at), status === 'accepted' ? iso(addDays(at, 1)) : null],
    ),
  );
}

export function insertLiveMerchant(ctx: SeedContext, spec: MerchantSpec): SeededMerchant {
  const liveSince = addDays(ctx.at, -spec.liveDaysAgo);
  const created = addDays(liveSince, -6);
  run(
    `INSERT INTO merchants (id, legal_name, trading_name, business_type, industry, region, city, email, phone, registration_number, tin,
       expected_monthly_sales, status, onboarding_step, risk_level, risk_reason, psp_merchant_ref, daily_limit, approved_channels, created_at, submitted_at, live_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'live', 12, 'low', ?, ?, ?, ?, ?, ?, ?)`,
    [
      spec.id, spec.legal, spec.trading, spec.type, spec.industry, spec.region, spec.city, spec.email, spec.phone,
      `CS${ctx.rnd.string(9, '0123456789')}`, `C00${ctx.rnd.string(8, '0123456789')}`, spec.monthly,
      'Established food and retail business with steady card and mobile money sales.', `PSP-M-${spec.id}`, spec.limit,
      spec.channels, iso(created), iso(addDays(created, 1)), iso(liveSince),
    ],
  );
  const outlets: SeededOutlet[] = spec.outlets.map((o) => {
    const id = run('INSERT INTO outlets (merchant_id, name, address, city, manager_name, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      spec.id, o.name, o.address, o.city, o.manager, o.status ?? 'active', iso(liveSince),
    ]).lastId;
    return { id, name: o.name, weight: o.weight, counters: insertCounters(ctx, id, o.counters, liveSince) };
  });
  const outletByName = new Map(outlets.map((o) => [o.name, o.id]));
  let ownerId: number | null = null;
  spec.team.forEach((m, index) => {
    const [first, ...rest] = m.name.split(' ');
    const userId = insertUser(ctx, { email: m.email, first, last: rest.join(' ') || first, phone: m.phone, kind: 'merchant', createdAt: addDays(created, index) });
    if (index === 0) ownerId = userId;
    run(
      `INSERT INTO memberships (merchant_id, user_id, display_name, email, role, outlet_id, status, invited_by, approved_by, created_at, last_active_at)
       VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`,
      [
        spec.id, userId, m.name, m.email, m.role, m.outlet ? outletByName.get(m.outlet) ?? null : null,
        index === 0 ? null : ownerId, index === 0 ? null : ownerId, iso(addDays(created, index)),
        iso(new Date(ctx.at.getTime() - m.lastActiveHoursAgo * HOUR)),
      ],
    );
  });
  const accountId = run(
    `INSERT INTO settlement_accounts (merchant_id, kind, provider, branch, account_name, account_number, status, is_active, verified_at, created_at)
     VALUES (?, 'bank', ?, ?, ?, ?, 'verified', 1, ?, ?)`,
    [spec.id, spec.bank[0], spec.bank[1], spec.legal.replace(/\.$/, ''), spec.bank[2], iso(addDays(created, 2)), iso(created)],
  ).lastId;
  insertDocuments(ctx, spec.id, ALL_DOCS, 'accepted', created);
  const keyHolder = (spec.team.find((m) => m.role === 'developer') ?? spec.team[0]).name;
  (['live', 'test'] as const).forEach((mode) =>
    run('INSERT INTO api_keys (merchant_id, mode, public_key, secret_key, created_by, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      spec.id, mode, apiKey('pk', mode, spec.id), apiKey('sk', mode, spec.id), keyHolder, iso(created), iso(addDays(ctx.at, mode === 'live' ? 0 : -1)),
    ]),
  );
  const steps: [number, string, string][] = [
    [1, 'Application submitted', spec.team[0].name],
    [3, 'Documents complete', 'Abena Darko'],
    [4, 'Risk level set to low', 'Efua Boateng'],
    [5, 'Bank confirmed the account', 'Bank partner'],
    [6, 'KYB approved', 'PSP partner'],
    [9, 'Training signed off', 'Kwame Asare'],
    [11, 'First settlement paid', 'Bank partner'],
  ];
  steps.forEach(([step, action, actor], i) =>
    run('INSERT INTO onboarding_events (merchant_id, step, action, actor, created_at) VALUES (?, ?, ?, ?, ?)', [spec.id, step, action, actor, iso(addDays(created, i))]),
  );
  return { id: spec.id, tradingName: spec.trading, liveSince, outlets, links: [], accountId };
}

/** The demo merchant from the designs, with the team and outlets shown in Settings and Outlets. */
export function seedAsantewaa(ctx: SeedContext): SeededMerchant {
  const merchant = insertLiveMerchant(ctx, {
    id: 10482,
    legal: 'Asantewaa Kitchen Ltd.',
    trading: 'Asantewaa Kitchen',
    type: 'company',
    industry: 'Food service',
    region: 'Greater Accra',
    city: 'Accra',
    email: 'akosua@asantewaakitchen.com.gh',
    phone: '0244127781',
    liveDaysAgo: 640,
    monthly: 46_000_000,
    bank: ['GCB Bank', 'East Legon', '1021304821'],
    channels: 'momo_mtn,momo_telecel,momo_at,card_visa,card_mastercard,bank_transfer',
    limit: 20_000_000,
    outlets: [
      { name: 'East Legon', address: 'Lagos Avenue, East Legon, Accra', city: 'Accra', manager: 'Esi Mensah', weight: 46,
        counters: [['Counter 1 · Takeaway', 'qr_prompt'], ['Counter 2 · Dine-in', 'static_qr'], ['Delivery riders', 'payment_link'], ['Owner phone · Tap to Pay', 'tap_to_pay']] },
      { name: 'Osu', address: 'Oxford Street, Osu, Accra', city: 'Accra', manager: 'Kojo Badu', weight: 34,
        counters: [['Counter 1', 'card_terminal'], ['Counter 2', 'static_qr']] },
      { name: 'Kumasi · Adum', address: 'Prempeh II Street, Adum, Kumasi', city: 'Kumasi', manager: 'Yaw Asante', status: 'setup_review', weight: 20,
        counters: [['Counter 1', 'qr_prompt']] },
    ],
    team: [
      { name: 'Akosua Mensah', email: 'akosua@asantewaakitchen.com.gh', role: 'owner', phone: '0244127781', lastActiveHoursAgo: 0 },
      { name: 'Kwabena Mensah', email: 'kwabena@asantewaakitchen.com.gh', role: 'owner', phone: '0244127782', lastActiveHoursAgo: 26 },
      { name: 'Ama Kyei', email: 'finance@asantewaakitchen.com.gh', role: 'finance', phone: '0244127783', lastActiveHoursAgo: 2 },
      { name: 'Esi Mensah', email: 'esi@asantewaakitchen.com.gh', role: 'outlet_manager', outlet: 'East Legon', phone: '0244127784', lastActiveHoursAgo: 0.2 },
      { name: 'Kojo Badu', email: 'kojo@asantewaakitchen.com.gh', role: 'outlet_manager', outlet: 'Osu', phone: '0244127785', lastActiveHoursAgo: 1 },
      { name: 'K. Ofori & Associates', email: 'audit@kofori.com.gh', role: 'accountant', phone: '0302771100', lastActiveHoursAgo: 14 * 24 },
      { name: 'Kwesi Owusu', email: 'dev@asantewaakitchen.com.gh', role: 'developer', phone: '0244127786', lastActiveHoursAgo: 11 * 24 },
    ],
  });
  const year = ctx.at.getUTCFullYear();
  const links: [string, string, string, number | null, 'active' | 'paused' | 'expired', string | null, number][] = [
    ['asantewaa-xmas-deposit', 'Christmas catering deposit', 'Deposit to book Christmas catering. The balance is due on delivery.', 50_000, 'active', `${year}-12-24T23:59:00.000Z`, 3],
    ['asantewaa-lunch-weekly', 'Office lunch subscription', 'Five lunches delivered to your office, Monday to Friday.', 17_500, 'active', null, 8],
    ['asantewaa-invoice', 'Pay what you owe', 'Pay an invoice from Asantewaa Kitchen. Enter the amount on your invoice.', null, 'active', null, 10],
    ['asantewaa-class-jan', 'Cooking class · January', 'Saturday cooking class at the East Legon kitchen.', 35_000, 'paused', null, 1],
    ['asantewaa-march6', 'Independence Day platter', 'Jollof, kelewele and grilled tilapia platter for six.', 22_000, 'expired', `${year}-03-07T23:59:00.000Z`, 0],
  ];
  const owner = get<{ id: number }>('SELECT id FROM users WHERE email = ?', ['akosua@asantewaakitchen.com.gh'])?.id ?? null;
  merchant.links = links.map(([slug, name, description, amount, status, expires, weight], i) => {
    const channels = slug === 'asantewaa-xmas-deposit' || slug === 'asantewaa-invoice' ? 'momo,card,bank' : 'momo,card';
    const id = run(
      `INSERT INTO payment_links (merchant_id, mode, slug, name, description, amount, channels, outlet_id, status, expires_at, created_by, created_at)
       VALUES (?, 'live', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [merchant.id, slug, name, description, amount, channels, merchant.outlets[0].id, status, expires, owner, iso(addDays(ctx.at, -90 - i * 20))],
    ).lastId;
    return { id, amount, weight };
  });
  run(
    `INSERT INTO payment_links (merchant_id, mode, slug, name, description, amount, outlet_id, status, created_at)
     VALUES (?, 'test', 'asantewaa-test-checkout', 'Test checkout', 'Used by the developer to try the checkout in test mode.', 2500, ?, 'active', ?)`,
    [merchant.id, merchant.outlets[0].id, iso(addDays(ctx.at, -12))],
  );
  return merchant;
}

/** Other live merchants, so the operations console sees more than one business. */
export function seedOtherLiveMerchants(ctx: SeedContext): SeededMerchant[] {
  const specs: MerchantSpec[] = [
    {
      id: 10311, legal: 'Osu Grill House Ltd.', trading: 'Osu Grill House', type: 'company', industry: 'Food service', region: 'Greater Accra', city: 'Accra',
      email: 'nii@osugrill.com.gh', phone: '0209981234', liveDaysAgo: 420, monthly: 18_000_000, bank: ['Ecobank Ghana', 'Osu', '0040217710'],
      channels: 'momo_mtn,momo_telecel,momo_at,card_visa,card_mastercard', limit: 8_000_000,
      outlets: [{ name: 'Osu', address: 'Cantonments Road, Osu, Accra', city: 'Accra', manager: 'Nii Lartey', weight: 1, counters: [['Counter 1', 'qr_prompt'], ['Bar', 'card_terminal']] }],
      team: [{ name: 'Nii Lartey', email: 'nii@osugrill.com.gh', role: 'owner', phone: '0209981234', lastActiveHoursAgo: 3 }],
    },
    {
      id: 10377, legal: 'Kumasi Mobile Hub', trading: 'Kumasi Mobile Hub', type: 'sole_proprietor', industry: 'Retail', region: 'Ashanti', city: 'Kumasi',
      email: 'kwaku@kumasimobilehub.com.gh', phone: '0541220987', liveDaysAgo: 300, monthly: 25_000_000, bank: ['Fidelity Bank', 'Adum', '2400118823'],
      channels: 'momo_mtn,momo_telecel,momo_at,card_visa,card_mastercard,bank_transfer', limit: 10_000_000,
      outlets: [{ name: 'Adum', address: 'Kejetia Road, Adum, Kumasi', city: 'Kumasi', manager: 'Kwaku Boakye', weight: 1, counters: [['Shop counter', 'qr_prompt'], ['Card machine', 'card_terminal']] }],
      team: [{ name: 'Kwaku Boakye', email: 'kwaku@kumasimobilehub.com.gh', role: 'owner', phone: '0541220987', lastActiveHoursAgo: 6 }],
    },
    {
      id: 10425, legal: 'Labone Bakery Ltd.', trading: 'Labone Bakery', type: 'company', industry: 'Food service', region: 'Greater Accra', city: 'Accra',
      email: 'dzifa@labonebakery.com.gh', phone: '0277114455', liveDaysAgo: 160, monthly: 9_000_000, bank: ['Stanbic Bank', 'Labone', '9040011220'],
      channels: 'momo_mtn,momo_telecel,momo_at,card_visa,card_mastercard', limit: 5_000_000,
      outlets: [{ name: 'Labone', address: 'Ollennu Street, Labone, Accra', city: 'Accra', manager: 'Dzifa Agbeko', weight: 1, counters: [['Front counter', 'static_qr']] }],
      team: [{ name: 'Dzifa Agbeko', email: 'dzifa@labonebakery.com.gh', role: 'owner', phone: '0277114455', lastActiveHoursAgo: 20 }],
    },
  ];
  return specs.map((spec) => insertLiveMerchant(ctx, spec));
}

interface QueueSpec {
  id: number;
  name: string;
  industry: string;
  region: string;
  city: string;
  step: number;
  owner: string;
  staff: string;
  waiting: string;
  ageHours: number;
  type: 'company' | 'sole_proprietor';
}

/** Businesses moving through Process 1, matching the onboarding work queue. */
export function seedOnboardingQueue(ctx: SeedContext): void {
  const queue: QueueSpec[] = [
    { id: 10501, name: 'Volta Fresh Juices', industry: 'Food service', region: 'Volta', city: 'Ho', step: 6, owner: 'Delali Agbenyo', staff: 'onb1', waiting: 'PSP partner background check', ageHours: 96, type: 'company' },
    { id: 10502, name: 'Labadi Beach Suites', industry: 'Hospitality', region: 'Greater Accra', city: 'Accra', step: 2, owner: 'Naa Ayeley Tetteh', staff: 'onb2', waiting: 'Merchant to upload proof of address', ageHours: 72, type: 'company' },
    { id: 10503, name: 'Osu Night Market Co-op', industry: 'Retail', region: 'Greater Accra', city: 'Accra', step: 6, owner: 'Nii Okai Quaye', staff: 'onb1', waiting: 'PSP partner background check', ageHours: 48, type: 'company' },
    { id: 10504, name: 'Tamale Tech Hub', industry: 'Services', region: 'Northern', city: 'Tamale', step: 4, owner: 'Abdul-Rashid Iddrisu', staff: 'risk', waiting: 'Risk review', ageHours: 24, type: 'company' },
    { id: 10505, name: 'Adum Fabrics', industry: 'Retail', region: 'Ashanti', city: 'Kumasi', step: 5, owner: 'Akosua Owusu-Ansah', staff: 'bank', waiting: 'Bank account confirmation', ageHours: 22, type: 'sole_proprietor' },
    { id: 10506, name: 'Cape Coast Pharmacy', industry: 'Retail', region: 'Central', city: 'Cape Coast', step: 2, owner: 'Ekow Arthur', staff: 'onb2', waiting: 'Merchant to upload 3 documents', ageHours: 6, type: 'company' },
    { id: 10507, name: 'Spintex Auto Parts', industry: 'Retail', region: 'Greater Accra', city: 'Accra', step: 3, owner: 'Kwabena Ofosu', staff: 'onb1', waiting: 'Document check', ageHours: 2, type: 'company' },
  ];
  const stepActions: Record<number, string> = {
    1: 'Application submitted', 2: 'Documents requested', 3: 'Documents complete', 4: 'Risk level set', 5: 'Bank confirmed the account', 6: 'Sent to PSP partner for KYB',
  };
  queue.forEach((q, index) => {
    const stepStarted = new Date(ctx.at.getTime() - q.ageHours * HOUR);
    const created = new Date(stepStarted.getTime() - (q.step + 1) * DAY);
    const slug = q.name.toLowerCase().replace(/[^a-z]+/g, '');
    const legal = q.type === 'company' ? `${q.name} Ltd.` : q.name;
    const [first, ...rest] = q.owner.split(' ');
    const email = `${first.toLowerCase()}@${slug}.com.gh`;
    const phone = `024${String(5500000 + index * 7331).padStart(7, '0')}`;
    run(
      `INSERT INTO merchants (id, legal_name, trading_name, business_type, industry, region, city, email, phone, registration_number, tin,
         expected_monthly_sales, status, onboarding_step, onboarding_owner_id, waiting_on, step_started_at, risk_level, risk_reason, created_at, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'onboarding', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        q.id, legal, q.name, q.type, q.industry, q.region, q.city, email, phone, `CS${ctx.rnd.string(9, '0123456789')}`,
        `C00${ctx.rnd.string(8, '0123456789')}`, ctx.rnd.int(20, 120) * 100_000, q.step, ctx.staffIds.get(q.staff) ?? null, q.waiting,
        iso(stepStarted), q.step > 4 ? 'medium' : null, q.step > 4 ? 'New business type for us; expected sales checked against bank statements.' : null,
        iso(created), iso(addDays(created, 1)),
      ],
    );
    const userId = insertUser(ctx, { email, first, last: rest.join(' '), phone, kind: 'merchant', createdAt: created });
    run("INSERT INTO memberships (merchant_id, user_id, display_name, email, role, status, created_at) VALUES (?, ?, ?, ?, 'owner', 'active', ?)", [
      q.id, userId, q.owner, email, iso(created),
    ]);
    const docs = q.step === 2 ? ALL_DOCS.slice(0, q.id === 10506 ? 3 : 5) : ALL_DOCS;
    insertDocuments(ctx, q.id, docs, q.step > 3 ? 'accepted' : 'uploaded', addDays(created, 1));
    run(
      `INSERT INTO settlement_accounts (merchant_id, kind, provider, branch, account_name, account_number, status, is_active, verified_at, created_at)
       VALUES (?, 'bank', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [q.id, ctx.rnd.pick(['GCB Bank', 'Ecobank Ghana', 'Absa Bank Ghana', 'Fidelity Bank']), q.city, legal.replace(/\.$/, ''), ctx.rnd.string(10, '0123456789'),
        q.step > 5 ? 'verified' : 'pending', 1, q.step > 5 ? iso(addDays(created, 3)) : null, iso(created)],
    );
    run('INSERT INTO api_keys (merchant_id, mode, public_key, secret_key, created_at) VALUES (?, ?, ?, ?, ?)', [
      q.id, 'test', apiKey('pk', 'test', q.id), apiKey('sk', 'test', q.id), iso(created),
    ]);
    for (let step = 1; step < q.step; step++) {
      run('INSERT INTO onboarding_events (merchant_id, step, action, actor, created_at) VALUES (?, ?, ?, ?, ?)', [
        q.id, step, stepActions[step] ?? 'Step completed', step <= 2 ? q.owner : 'NkabomPay Onboarding', iso(new Date(created.getTime() + step * 0.8 * DAY)),
      ]);
    }
  });
}
