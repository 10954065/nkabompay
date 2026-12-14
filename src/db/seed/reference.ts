import { run } from '../core';

/**
 * Partner names stay generic on purpose: the corporate profile describes
 * NkabomPay's partners by role, not by brand.
 */
const PARTNERS = [
  ['psp', 'psp', 'PSP partner', 'Licensed payment service provider. Processes card and mobile money payments, holds funds until payout, decides refunds and chargebacks.', 'psp-ops@partner.example'],
  ['bank', 'bank', 'Bank partner', 'Settlement bank. Verifies merchant accounts and pays each merchant the next working day.', 'settlements@bank.example'],
  ['mtn', 'network', 'MTN Ghana', 'Mobile money network. Sends approval prompts and confirms MoMo payments.', null],
  ['telecel', 'network', 'Telecel Ghana', 'Mobile money network. Sends approval prompts and confirms Telecel Cash payments.', null],
  ['at', 'network', 'AT Ghana', 'Mobile money network. Sends approval prompts and confirms AT Money payments.', null],
  ['visa', 'scheme', 'Visa', 'Card scheme. Routes card authorisations to the issuing bank.', null],
  ['mastercard', 'scheme', 'Mastercard', 'Card scheme. Routes card authorisations to the issuing bank.', null],
] as const;

/** code, kind, label, network, processor, fee (basis points), cap (pesewas), success rate, seconds to "Paid" */
const CHANNELS = [
  ['momo_mtn', 'momo', 'MoMo · MTN', 'mtn', 'psp', 100, null, 0.979, 11],
  ['momo_telecel', 'momo', 'MoMo · Telecel', 'telecel', 'psp', 100, null, 0.958, 14],
  ['momo_at', 'momo', 'MoMo · AT', 'at', 'psp', 100, null, 0.961, 13],
  ['card_visa', 'card', 'Card · Visa', 'visa', 'psp', 150, null, 0.986, 6],
  ['card_mastercard', 'card', 'Card · Mastercard', 'mastercard', 'psp', 150, null, 0.986, 6],
  ['bank_transfer', 'bank', 'Bank transfer', null, 'bank', 25, 2000, 0.992, 42],
] as const;

/** Process 1 steps, from the onboarding process map. */
const ONBOARDING_STEPS = [
  [1, 'Applies online', 'The business owner fills in the application and accepts the merchant terms.', 'Merchant', 'Application form, signed terms', 8],
  [2, 'Uploads documents', 'Registration certificate, owner ID, proof of address and a bank letter are uploaded.', 'Merchant', 'Document set (6 items)', 24],
  [3, 'Checks documents are complete', 'Onboarding checks every document is present, readable and in date. Incomplete files go back to step 2.', 'NkabomPay Onboarding', 'Checklist with reviewer name', 4],
  [4, 'Risk review', 'Risk & Compliance looks at the type of business and expected sales and sets a low, medium or high risk level.', 'NkabomPay Risk & Compliance', 'Risk level and reason', 24],
  [5, 'Bank verifies account', 'The bank partner confirms the account exists and the name matches the registered business.', 'Bank partner', 'Account confirmation', 24],
  [6, 'Background checks (KYB)', 'The PSP partner checks the business is real and legally owned, then approves which payment channels it may accept.', 'PSP partner', 'KYB decision, approved channels', 24],
  [7, 'Creates merchant ID', 'The PSP partner registers the merchant on its system and sets daily payment limits.', 'PSP partner', 'Merchant ID, limits', 4],
  [8, 'Sets up dashboard', 'Onboarding creates the dashboard login, outlets and counter QR codes.', 'NkabomPay Onboarding', 'Account set-up record', 4],
  [9, 'Training and go-live check', 'A 30-minute call to show the dashboard; a test payment is made and reversed.', 'NkabomPay Merchant Services', 'Training sign-off, test payment', 24],
  [10, 'First live payment', 'The merchant takes its first real customer payment.', 'Merchant', 'First transaction reference', 48],
  [11, 'First settlement', 'The bank partner pays the first day’s takings into the merchant’s account. The process is complete.', 'Bank partner', 'First settlement batch', 24],
] as const;

export function seedReferenceData(): void {
  PARTNERS.forEach((p) => run('INSERT INTO partners (id, kind, name, responsibility, support_contact) VALUES (?, ?, ?, ?, ?)', [...p]));
  CHANNELS.forEach((c) =>
    run(
      `INSERT INTO channels (code, kind, label, network_partner_id, processor_partner_id, fee_bps, fee_cap, base_success_rate, avg_seconds)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...c],
    ),
  );
  ONBOARDING_STEPS.forEach((s) =>
    run('INSERT INTO onboarding_steps (step, title, description, actor, record, target_hours) VALUES (?, ?, ?, ?, ?, ?)', [...s]),
  );
}

export interface StaffMember {
  key: string;
  first: string;
  last: string;
  email: string;
  team: string;
  title: string;
  phone: string;
  demo?: boolean;
}

/** NkabomPay employees who use the internal operations console. */
export const STAFF: StaffMember[] = [
  { key: 'ops', first: 'Kwame', last: 'Asare', email: 'kwame.asare@nkabompay.com.gh', team: 'Merchant Services Ops', title: 'Merchant Services Operations Manager', phone: '0244001122', demo: true },
  { key: 'onb1', first: 'Abena', last: 'Darko', email: 'abena.darko@nkabompay.com.gh', team: 'Merchant Services Ops', title: 'Onboarding Specialist', phone: '0244001123' },
  { key: 'onb2', first: 'Kofi', last: 'Mensah', email: 'kofi.mensah@nkabompay.com.gh', team: 'Merchant Services Ops', title: 'Onboarding Specialist', phone: '0244001124' },
  { key: 'risk', first: 'Efua', last: 'Boateng', email: 'efua.boateng@nkabompay.com.gh', team: 'Risk & Compliance', title: 'Risk and Regulatory Compliance Manager', phone: '0244001125' },
  { key: 'bank', first: 'Yaa', last: 'Asantewaa', email: 'yaa.asantewaa@nkabompay.com.gh', team: 'Banking & Partner Relations', title: 'Banking and Partner Relationships Manager', phone: '0244001126' },
  { key: 'tech', first: 'Kojo', last: 'Antwi', email: 'kojo.antwi@nkabompay.com.gh', team: 'Technology & Data Security', title: 'Technology and Data Security Manager', phone: '0244001127' },
  { key: 'finance', first: 'Comfort', last: 'Adjei', email: 'comfort.adjei@nkabompay.com.gh', team: 'Finance & Controls', title: 'Finance and Controls Manager', phone: '0244001128' },
  { key: 'support', first: 'Selorm', last: 'Dogbe', email: 'selorm.dogbe@nkabompay.com.gh', team: 'Commercial & Merchant Relations', title: 'Merchant Support Lead', phone: '0244001129' },
];
