import { all, get, run, scalar, transaction } from '../db/core';
import type { ChannelCode, MerchantRow, OutletRow, SettlementAccountRow } from '../db/types';
import { now } from '../lib/clock';
import { apiKey, randomString } from '../lib/crypto';
import { MINUTE } from '../lib/dates';
import { audit, notify, sendMessage } from './notify';
import { moveToStep } from './onboardingTimings';
import { isValidGhanaMobile, normalisePhone } from './payments';

/**
 * The merchant side of Process 1: the six-part application a business fills in
 * before NkabomPay and its partners check it (process steps 1 and 2).
 */

export const APPLICATION_STEPS = ['Business details', 'Owners & directors', 'Outlets', 'Settlement account', 'Payment channels', 'Review & submit'] as const;

export const SETTLEMENT_BANKS = [
  'Absa Bank Ghana', 'Access Bank Ghana', 'CalBank', 'Ecobank Ghana', 'Fidelity Bank', 'GCB Bank', 'Stanbic Bank', 'Zenith Bank Ghana',
] as const;
/** How each payment channel is named to a merchant during setup. */
export const CHANNEL_NAMES: Record<ChannelCode, string> = {
  momo_mtn: 'MTN MoMo', momo_telecel: 'Telecel Cash', momo_at: 'AT Money', card_visa: 'Visa', card_mastercard: 'Mastercard', bank_transfer: 'Bank transfer',
};

export const MOMO_WALLETS = ['MTN MoMo merchant wallet', 'Telecel Cash merchant wallet', 'AT Money merchant wallet'] as const;
export const INDUSTRIES = [
  'Restaurant and food', 'Retail and shops', 'Pharmacy and health', 'Education and schools', 'Transport and logistics', 'Services', 'Something else',
] as const;
export const REGIONS = ['Greater Accra', 'Ashanti', 'Western', 'Central', 'Eastern', 'Northern', 'Volta', 'Another region'] as const;

export type DocumentKind = 'owner_id' | 'registration_certificate' | 'tin_certificate' | 'proof_of_address' | 'bank_letter' | 'signed_terms';
export const DOCUMENT_LABEL: Record<DocumentKind, string> = {
  owner_id: 'Ghana Card for each owner',
  registration_certificate: 'Business registration certificate',
  tin_certificate: 'TIN certificate',
  proof_of_address: 'Proof of business address',
  bank_letter: 'Bank letter or statement',
  signed_terms: 'Signed merchant terms',
};
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export class ApplicationError extends Error {}

export interface OwnerInput {
  fullName: string;
  role: 'owner' | 'director' | 'owner_director';
  ghanaCard: string;
  phone: string;
  ownershipPct: number;
}

export interface OwnerRow {
  id: number;
  full_name: string;
  role: OwnerInput['role'];
  ghana_card: string;
  phone: string;
  ownership_pct: number;
}

export interface DocumentRow {
  id: number;
  kind: DocumentKind;
  file_name: string;
  file_size: number;
  status: 'uploaded' | 'accepted' | 'rejected';
  review_note: string | null;
  uploaded_at: string;
}

export interface Application {
  merchant: MerchantRow;
  owners: OwnerRow[];
  outlets: OutletRow[];
  account: SettlementAccountRow | undefined;
  documents: Map<DocumentKind, DocumentRow>;
  complete: boolean[];
}

export function getApplication(merchantId: number): Application {
  const merchant = get<MerchantRow>('SELECT * FROM merchants WHERE id = ?', [merchantId]);
  if (!merchant) throw new ApplicationError('That application was not found.');
  const owners = all<OwnerRow>('SELECT * FROM merchant_owners WHERE merchant_id = ? ORDER BY id', [merchantId]);
  const outlets = all<OutletRow>("SELECT * FROM outlets WHERE merchant_id = ? AND status <> 'closed' ORDER BY id", [merchantId]);
  const account = get<SettlementAccountRow>("SELECT * FROM settlement_accounts WHERE merchant_id = ? AND status <> 'replaced' ORDER BY id DESC LIMIT 1", [merchantId]);
  const documents = new Map(all<DocumentRow>('SELECT * FROM merchant_documents WHERE merchant_id = ?', [merchantId]).map((d) => [d.kind, d]));
  const has = (kind: DocumentKind): boolean => documents.has(kind);
  const complete = [
    Boolean(merchant.tin && merchant.expected_monthly_sales && has('registration_certificate') && has('tin_certificate')),
    owners.length > 0 && has('owner_id') && has('proof_of_address'),
    outlets.length > 0,
    Boolean(account && has('bank_letter')),
    Boolean(merchant.requested_channels),
    merchant.submitted_at !== null,
  ];
  return { merchant, owners, outlets, account, documents, complete };
}

export function isSubmitted(merchant: MerchantRow): boolean {
  return merchant.submitted_at !== null;
}

function event(merchantId: number, step: number, action: string, actor: string, note: string | null = null): void {
  run('INSERT INTO onboarding_events (merchant_id, step, action, actor, note, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
    merchantId, step, action, actor, note, now().toISOString(),
  ]);
}

function assertEditable(merchantId: number): void {
  const submitted = get<{ submitted_at: string | null }>('SELECT submitted_at FROM merchants WHERE id = ?', [merchantId]);
  if (submitted?.submitted_at) throw new ApplicationError('This application has been submitted. Ask onboarding if something needs to change.');
}

export interface BusinessInput {
  legalName: string;
  tradingName: string;
  registrationNumber: string;
  tin: string;
  industry: string;
  region: string;
  city: string;
  expectedMonthlySales: number | null;
}

export function validateBusiness(input: BusinessInput, businessType: MerchantRow['business_type']): Record<string, string> {
  const errors: Record<string, string> = {};
  if (input.legalName.trim().length < 3) errors.legalName = 'Enter the registered business name.';
  if (input.tradingName.trim().length < 2) errors.tradingName = 'Enter the name customers know you by.';
  if (businessType === 'company' && !/^(CS|PL|BN)\d{6,12}$/i.test(input.registrationNumber.trim())) {
    errors.registrationNumber = 'Use the number on your certificate, like CS123456789.';
  }
  if (businessType === 'sole_proprietor' && input.registrationNumber.trim().length < 5) errors.registrationNumber = 'Enter your business name registration number.';
  if (!/^[CP]\d{10}$/i.test(input.tin.trim())) errors.tin = 'A TIN is a letter and 10 digits, like C0012345678.';
  if (!input.city.trim()) errors.city = 'Enter the town or city.';
  if (!input.expectedMonthlySales || input.expectedMonthlySales < 100_000) errors.expectedMonthlySales = 'Enter your expected monthly sales, at least GH₵ 1,000.';
  return errors;
}

export function saveBusiness(merchantId: number, input: BusinessInput, actor: string): void {
  assertEditable(merchantId);
  run(
    `UPDATE merchants SET legal_name = ?, trading_name = ?, registration_number = ?, tin = ?, industry = ?, region = ?, city = ?, expected_monthly_sales = ?
     WHERE id = ?`,
    [
      input.legalName.trim(), input.tradingName.trim(), input.registrationNumber.trim().toUpperCase(), input.tin.trim().toUpperCase(),
      input.industry, input.region, input.city.trim(), input.expectedMonthlySales, merchantId,
    ],
  );
  event(merchantId, 1, 'Saved business details', actor);
}

export function validateOwner(owner: OwnerInput): string | null {
  if (owner.fullName.trim().split(/\s+/).length < 2) return 'Enter the full name as it appears on the Ghana Card.';
  if (!/^GHA-\d{9}-\d$/i.test(owner.ghanaCard.trim())) return 'A Ghana Card number looks like GHA-123456789-0.';
  if (!isValidGhanaMobile(owner.phone)) return 'Enter a Ghana mobile number, like 024 412 7781.';
  if (owner.role !== 'director' && (owner.ownershipPct < 1 || owner.ownershipPct > 100)) return 'Ownership must be between 1 and 100 percent.';
  return null;
}

export function saveOwners(merchantId: number, owners: OwnerInput[], actor: string): void {
  assertEditable(merchantId);
  if (owners.length === 0) throw new ApplicationError('Add at least one owner or director.');
  owners.forEach((o, i) => {
    const problem = validateOwner(o);
    if (problem) throw new ApplicationError(`Person ${i + 1}: ${problem}`);
  });
  const total = owners.filter((o) => o.role !== 'director').reduce((sum, o) => sum + o.ownershipPct, 0);
  if (total > 100) throw new ApplicationError(`Ownership adds up to ${total}%. It cannot be more than 100%.`);
  transaction(() => {
    run('DELETE FROM merchant_owners WHERE merchant_id = ?', [merchantId]);
    const at = now().toISOString();
    owners.forEach((o) =>
      run('INSERT INTO merchant_owners (merchant_id, full_name, role, ghana_card, phone, ownership_pct, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
        merchantId, o.fullName.trim(), o.role, o.ghanaCard.trim().toUpperCase(), normalisePhone(o.phone), o.role === 'director' ? 0 : o.ownershipPct, at,
      ]),
    );
    event(merchantId, 1, 'Saved owners and directors', actor, `${owners.length} ${owners.length === 1 ? 'person' : 'people'}`);
  });
}

export interface OutletInput {
  id?: number;
  name: string;
  address: string;
  city: string;
  managerName: string;
}

export function saveOutlets(merchantId: number, outlets: OutletInput[], actor: string): void {
  assertEditable(merchantId);
  if (outlets.length === 0) throw new ApplicationError('Add at least one outlet, even if it is your only shop.');
  outlets.forEach((o, i) => {
    if (o.name.trim().length < 2) throw new ApplicationError(`Outlet ${i + 1}: enter a name, like "Osu" or "Main shop".`);
    if (o.address.trim().length < 5) throw new ApplicationError(`Outlet ${i + 1}: enter the street address or a landmark.`);
    if (!o.city.trim()) throw new ApplicationError(`Outlet ${i + 1}: enter the town or city.`);
  });
  transaction(() => {
    const at = now().toISOString();
    const keep = outlets.filter((o) => o.id).map((o) => o.id as number);
    run(`DELETE FROM outlets WHERE merchant_id = ? AND id NOT IN (${keep.map(() => '?').join(',') || 'NULL'})`, [merchantId, ...keep]);
    for (const o of outlets) {
      if (o.id) {
        run('UPDATE outlets SET name = ?, address = ?, city = ?, manager_name = ? WHERE id = ? AND merchant_id = ?', [
          o.name.trim(), o.address.trim(), o.city.trim(), o.managerName.trim() || null, o.id, merchantId,
        ]);
      } else {
        run("INSERT INTO outlets (merchant_id, name, address, city, manager_name, status, created_at) VALUES (?, ?, ?, ?, ?, 'setup_review', ?)", [
          merchantId, o.name.trim(), o.address.trim(), o.city.trim(), o.managerName.trim() || null, at,
        ]);
      }
    }
    event(merchantId, 1, 'Saved outlets', actor, `${outlets.length} ${outlets.length === 1 ? 'outlet' : 'outlets'}`);
  });
}

export interface AccountInput {
  kind: 'bank' | 'momo';
  provider: string;
  branch: string;
  accountNumber: string;
}

export function validateAccount(input: AccountInput): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!input.provider) errors.provider = input.kind === 'bank' ? 'Choose your bank.' : 'Choose the wallet.';
  const digits = input.accountNumber.replace(/\D/g, '');
  if (input.kind === 'bank') {
    if (!input.branch.trim()) errors.branch = 'Enter the branch.';
    if (digits.length < 10 || digits.length > 16) errors.accountNumber = 'Bank account numbers have 10 to 16 digits.';
  } else if (!isValidGhanaMobile(input.accountNumber)) {
    errors.accountNumber = 'Enter the wallet number, like 024 412 7781.';
  }
  return errors;
}

export function saveSettlementAccount(merchantId: number, input: AccountInput, userId: number, actor: string): void {
  assertEditable(merchantId);
  const errors = validateAccount(input);
  const first = Object.values(errors)[0];
  if (first) throw new ApplicationError(first);
  const merchant = get<{ legal_name: string }>('SELECT legal_name FROM merchants WHERE id = ?', [merchantId]);
  transaction(() => {
    run("DELETE FROM settlement_accounts WHERE merchant_id = ? AND status = 'pending'", [merchantId]);
    const number = input.kind === 'bank' ? input.accountNumber.replace(/\D/g, '') : normalisePhone(input.accountNumber);
    run(
      `INSERT INTO settlement_accounts (merchant_id, kind, provider, branch, account_name, account_number, status, is_active, requested_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)`,
      [merchantId, input.kind, input.provider, input.kind === 'bank' ? input.branch.trim() : null, (merchant?.legal_name ?? '').toUpperCase(), number, userId, now().toISOString()],
    );
    event(merchantId, 1, 'Saved settlement account', actor, `${input.provider} ••••${number.slice(-4)}`);
  });
}

export function saveChannels(merchantId: number, channels: ChannelCode[], actor: string): void {
  assertEditable(merchantId);
  if (channels.length === 0) throw new ApplicationError('Choose at least one way for customers to pay you.');
  run('UPDATE merchants SET requested_channels = ? WHERE id = ?', [channels.join(','), merchantId]);
  event(merchantId, 1, 'Chose payment channels', actor, channels.map((c) => CHANNEL_NAMES[c]).join(', '));
}

/** Stores the document record. The demo keeps the file name and size; the file itself stays on the device. */
export function uploadDocument(merchantId: number, kind: DocumentKind, file: { name: string; size: number }, actor: string): void {
  if (file.size > MAX_UPLOAD_BYTES) throw new ApplicationError('That file is larger than 10 MB. Upload a smaller scan or photo.');
  if (!/\.(pdf|jpe?g|png|heic)$/i.test(file.name)) throw new ApplicationError('Upload a PDF, JPG or PNG file.');
  run(
    `INSERT INTO merchant_documents (merchant_id, kind, file_name, file_size, status, uploaded_at) VALUES (?, ?, ?, ?, 'uploaded', ?)
     ON CONFLICT (merchant_id, kind) DO UPDATE SET file_name = excluded.file_name, file_size = excluded.file_size, status = 'uploaded',
       review_note = NULL, reviewed_by = NULL, reviewed_at = NULL, uploaded_at = excluded.uploaded_at`,
    [merchantId, kind, file.name, file.size, now().toISOString()],
  );
  event(merchantId, 2, 'Uploaded a document', actor, DOCUMENT_LABEL[kind]);
}

/**
 * After NkabomPay returns documents (step 2 again), the merchant uploads new
 * ones. When none are left to replace, the application goes back to the
 * document check.
 */
export function replaceReturnedDocument(
  merchantId: number,
  kind: DocumentKind,
  file: { name: string; size: number },
  by: { userId: number; name: string },
): { backWithUs: boolean } {
  if (!get("SELECT 1 FROM memberships WHERE merchant_id = ? AND user_id = ? AND role = 'owner' AND status = 'active'", [merchantId, by.userId])) {
    throw new ApplicationError('Only an owner of this business can send its documents.');
  }
  if (!(kind in DOCUMENT_LABEL)) throw new ApplicationError('That is not one of the application documents.');
  const merchant = get<MerchantRow>('SELECT * FROM merchants WHERE id = ?', [merchantId]);
  if (!merchant || merchant.status !== 'onboarding' || !merchant.submitted_at || merchant.onboarding_step !== 2) {
    throw new ApplicationError('Your documents are already with us. We will tell you if we need anything else.');
  }
  const current = get<{ status: string }>('SELECT status FROM merchant_documents WHERE merchant_id = ? AND kind = ?', [merchantId, kind]);
  if (current && current.status !== 'rejected') throw new ApplicationError('We already have this document. Only the ones we returned need uploading again.');
  const actor = by.name;
  return transaction(() => {
    uploadDocument(merchantId, kind, file, actor);
    const outstanding = scalar<number>(
      "SELECT 6 - COUNT(*) + SUM(status = 'rejected') FROM merchant_documents WHERE merchant_id = ?",
      [merchantId],
      6,
    );
    if (outstanding > 0) return { backWithUs: false };
    const at = now().toISOString();
    moveToStep(merchantId, 3, at, actor);
    event(merchantId, 2, 'Documents complete', actor, 'Replacements uploaded');
    notify(null, 'info', `${merchant.trading_name} sent new documents`, { audience: 'staff', link: `/ops/onboarding?app=${merchantId}`, body: 'Ready for the document check.', at });
    audit(actor, 'Uploaded replacement documents', { merchantId, at });
    return { backWithUs: true };
  });
}

/** Sends the application to NkabomPay. Moves Process 1 to step 3 (document check). */
export function submitApplication(merchantId: number, actor: string): void {
  const app = getApplication(merchantId);
  const missing = app.complete.slice(0, 5).findIndex((done) => !done);
  if (missing >= 0) throw new ApplicationError(`Finish "${APPLICATION_STEPS[missing]}" before you submit.`);
  transaction(() => {
    const at = now();
    run(
      `INSERT INTO merchant_documents (merchant_id, kind, file_name, file_size, status, uploaded_at)
       VALUES (?, 'signed_terms', 'merchant-terms-accepted.pdf', 48000, 'uploaded', ?) ON CONFLICT (merchant_id, kind) DO NOTHING`,
      [merchantId, at.toISOString()],
    );
    run('UPDATE merchants SET submitted_at = ? WHERE id = ?', [at.toISOString(), merchantId]);
    moveToStep(merchantId, 3, at.toISOString(), actor);
    event(merchantId, 1, 'Submitted the application', actor);
    event(merchantId, 2, 'Documents complete', actor, '6 of 6 uploaded');
    notify(null, 'info', `New application from ${app.merchant.trading_name}`, { audience: 'staff', link: '/ops/onboarding', body: 'Documents are ready to check.' });
    sendMessage(
      'email',
      app.merchant.email,
      `Thank you for applying to NkabomPay. Our onboarding team will check your documents within 4 working hours. Your application reference is APP-${merchantId}.`,
      { subject: 'We received your application', merchantId },
    );
    audit(actor, 'Submitted merchant application', { merchantId });
  });
}

/** Recorded as the holder of steps run by the demo shortcut. */
export const FAST_TRACK_HOLDER = 'Demo fast track';

const FAST_TRACK: [number, string, string, string][] = [
  [3, 'Documents checked and complete', 'Abena Darko', 'All 6 documents readable and in date'],
  [4, 'Risk level set to low', 'Efua Boateng', 'Expected sales in line with business type'],
  [5, 'Account name confirmed', 'Bank partner', 'Name matches the registered business'],
  [6, 'KYB passed and channels approved', 'PSP partner', 'Business verified'],
  [7, 'Merchant ID created', 'PSP partner', 'Daily limit set'],
  [8, 'Dashboard and QR codes set up', 'Abena Darko', 'One counter QR per outlet'],
  [9, 'Training call completed', 'Kwame Asare', 'Test payment made and reversed'],
];

/**
 * Demo shortcut: runs every partner and NkabomPay check at once so a visitor can
 * see the live dashboard. In the operations console these happen step by step.
 */
export function fastTrackApproval(merchantId: number): void {
  const app = getApplication(merchantId);
  if (!app.merchant.submitted_at) throw new ApplicationError('Submit the application first.');
  if (app.merchant.status === 'live') return;
  transaction(() => {
    const start = now().getTime();
    FAST_TRACK.forEach(([step, action, actor, note], i) =>
      run('INSERT INTO onboarding_events (merchant_id, step, action, actor, note, created_at) VALUES (?, ?, ?, ?, ?, ?)', [
        merchantId, step, action, actor, note, new Date(start + i * MINUTE).toISOString(),
      ]),
    );
    const at = new Date(start + FAST_TRACK.length * MINUTE).toISOString();
    const channels = app.merchant.requested_channels ?? 'momo_mtn';
    run(
      `UPDATE merchants SET status = 'live', onboarding_step = 10, waiting_on = 'Merchant to take the first live payment', step_started_at = ?, live_at = ?,
         risk_level = 'low', risk_reason = 'Expected sales in line with business type.', psp_merchant_ref = ?, daily_limit = 5000000, approved_channels = ?
       WHERE id = ?`,
      [at, at, `PSP-M-${merchantId}`, channels, merchantId],
    );
    run("UPDATE merchant_documents SET status = 'accepted', reviewed_at = ? WHERE merchant_id = ?", [at, merchantId]);
    // Marked as a fast track, so the operations console leaves it out of its averages.
    run('INSERT INTO onboarding_timings (merchant_id, step, started_at, finished_at, handled_by) VALUES (?, 9, ?, ?, ?)', [merchantId, at, at, FAST_TRACK_HOLDER]);
    moveToStep(merchantId, 10, at, FAST_TRACK_HOLDER);
    run("UPDATE settlement_accounts SET status = 'verified', is_active = 1, verified_at = ? WHERE merchant_id = ? AND status = 'pending'", [at, merchantId]);
    run("UPDATE outlets SET status = 'active' WHERE merchant_id = ? AND status = 'setup_review'", [merchantId]);
    const outlets = all<{ id: number }>('SELECT id FROM outlets WHERE merchant_id = ?', [merchantId]);
    outlets.forEach((o) => {
      const hasCounter = scalar<number>('SELECT COUNT(*) FROM counters WHERE outlet_id = ?', [o.id], 0);
      if (!hasCounter) {
        run("INSERT INTO counters (outlet_id, name, method, qr_code, created_at) VALUES (?, 'Counter 1', 'static_qr', ?, ?)", [o.id, `q-${randomString(10)}`, at]);
      }
    });
    if (!get("SELECT 1 FROM api_keys WHERE merchant_id = ? AND mode = 'live'", [merchantId])) {
      run("INSERT INTO api_keys (merchant_id, mode, public_key, secret_key, created_at) VALUES (?, 'live', ?, ?, ?)", [
        merchantId, apiKey('pk', 'live', merchantId), apiKey('sk', 'live', merchantId), at,
      ]);
    }
    notify(merchantId, 'success', 'Your business is live', { body: 'You can now accept real payments. Your first settlement is paid the next working day.', link: '/', at });
    sendMessage('email', app.merchant.email, `Good news: ${app.merchant.trading_name} is approved and live on NkabomPay. Sign in to start accepting payments.`, {
      subject: 'You are live on NkabomPay',
      merchantId,
      at,
    });
    audit('NkabomPay Onboarding', 'Approved merchant (demo fast track)', { merchantId, at });
  });
}

/** Expected hours left for the remaining process steps, for the status page. */
export function remainingHours(step: number): number {
  return scalar<number>('SELECT COALESCE(SUM(target_hours), 0) FROM onboarding_steps WHERE step >= ? AND step <= 9', [step], 0);
}
