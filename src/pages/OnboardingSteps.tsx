import { useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { ChannelCode } from '../db/types';
import { Icon } from '../components/Icon';
import { Field, errorMessage, useToast } from '../components/ui';
import { cedis, parseCedis } from '../lib/money';
import {
  DOCUMENT_LABEL, INDUSTRIES, MOMO_WALLETS, REGIONS, SETTLEMENT_BANKS, saveBusiness, saveChannels, saveOutlets, saveOwners, saveSettlementAccount,
  uploadDocument, validateAccount, validateBusiness,
} from '../services/onboarding';
import type { AccountInput, Application, BusinessInput, DocumentKind, OutletInput, OwnerInput } from '../services/onboarding';

export type StepProps = {
  app: Application;
  actor: string;
  userId: number;
  phone: string;
  onDone: () => void;
  onBack?: () => void;
};

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Upload slot for one required document. Only the file name and size are kept in the demo. */
export function DocumentSlot({ app, kind, actor, hint }: { app: Application; kind: DocumentKind; actor: string; hint?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const doc = app.documents.get(kind);
  const pick = (file: File | undefined): void => {
    if (!file) return;
    try {
      uploadDocument(app.merchant.id, kind, { name: file.name, size: file.size }, actor);
    } catch (e) {
      toast.show(errorMessage(e), 'error');
    }
  };
  return (
    <div className="stack">
      <span className="small strong">{DOCUMENT_LABEL[kind]}</span>
      <div className="spread" style={{ padding: '12px 14px', border: `1px ${doc ? 'solid' : 'dashed'} var(--input)`, borderRadius: 10, background: doc ? 'var(--panel)' : 'var(--muted-bg)' }}>
        <span className="row" style={{ minWidth: 0 }}>
          <span className="tile-icon" style={{ background: doc ? 'var(--ok-bg)' : 'var(--neutral-bg)', color: doc ? 'var(--green)' : 'var(--slate)' }}>
            <Icon name={doc ? 'file' : 'upload'} size={16} />
          </span>
          <span className="stack" style={{ gap: 0, minWidth: 0 }}>
            <span className="small strong" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {doc ? doc.file_name : 'No file yet'}
            </span>
            <span className="tiny muted">{doc ? `${formatSize(doc.file_size)} · uploaded` : hint ?? 'PDF, JPG or PNG, up to 10 MB'}</span>
          </span>
        </span>
        <button type="button" className="btn btn-sm" onClick={() => input.current?.click()}>
          {doc ? 'Replace' : 'Upload'}
        </button>
        <input ref={input} type="file" accept=".pdf,.jpg,.jpeg,.png,.heic" hidden onChange={(e) => pick(e.target.files?.[0])} />
      </div>
    </div>
  );
}

export function StepActions({ onBack, saveLabel = 'Save and continue' }: { onBack?: () => void; saveLabel?: string }) {
  return (
    <div className="spread" style={{ borderTop: '1px solid var(--line)', paddingTop: 20 }}>
      {onBack ? (
        <button type="button" className="btn" onClick={onBack}>
          Back
        </button>
      ) : (
        <span />
      )}
      <button type="submit" className="btn btn-primary">
        {saveLabel}
      </button>
    </div>
  );
}

function useSaver(onDone: () => void): [string, (action: () => void) => void] {
  const [error, setError] = useState('');
  const save = (action: () => void): void => {
    setError('');
    try {
      action();
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return [error, save];
}

function FormError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div className="notice notice-bad" role="alert">
      {message}
    </div>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>{children}</div>;
}

export function BusinessStep({ app, actor, onDone, onBack }: StepProps) {
  const m = app.merchant;
  const [form, setForm] = useState<BusinessInput>({
    legalName: m.legal_name,
    tradingName: m.trading_name,
    registrationNumber: m.registration_number ?? '',
    tin: m.tin ?? '',
    industry: m.industry,
    region: m.region,
    city: m.city === m.region ? '' : m.city,
    expectedMonthlySales: m.expected_monthly_sales,
  });
  const [salesText, setSalesText] = useState(m.expected_monthly_sales ? String(m.expected_monthly_sales / 100) : '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, save] = useSaver(onDone);
  const set = <K extends keyof BusinessInput>(key: K, value: BusinessInput[K]): void => setForm((f) => ({ ...f, [key]: value }));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const input = { ...form, expectedMonthlySales: parseCedis(salesText) };
    const found = validateBusiness(input, m.business_type);
    if (!app.documents.has('registration_certificate')) found.docs = 'Upload your business registration certificate.';
    else if (!app.documents.has('tin_certificate')) found.docs = 'Upload your TIN certificate.';
    setErrors(found);
    if (Object.keys(found).length) return;
    save(() => saveBusiness(m.id, input, actor));
  };
  const field = (key: keyof BusinessInput, label: string, hint?: string, placeholder?: string): ReactNode => (
    <Field label={label} error={errors[key]} hint={hint}>
      {(id, d) => (
        <input id={id} aria-describedby={d} aria-invalid={Boolean(errors[key])} className="input" placeholder={placeholder} value={String(form[key] ?? '')} onChange={(e) => set(key, e.target.value as never)} />
      )}
    </Field>
  );
  return (
    <form className="stack" style={{ gap: 20 }} onSubmit={submit} noValidate>
      <FormError message={error || errors.docs || ''} />
      <Grid>
        {field('legalName', m.business_type === 'company' ? 'Registered business name' : 'Business name', 'As it appears on your registration certificate.')}
        {field('tradingName', 'Trading name', 'The name on your shop sign and customer receipts.')}
        {field('registrationNumber', m.business_type === 'company' ? 'Company registration number' : 'Business name registration number', undefined, m.business_type === 'company' ? 'CS123456789' : 'BN1234567')}
        {field('tin', 'Tax Identification Number (TIN)', undefined, 'C0012345678')}
        <Field label="Industry">
          {(id) => (
            <select id={id} className="select" style={{ height: 44 }} value={form.industry} onChange={(e) => set('industry', e.target.value)}>
              {INDUSTRIES.map((i) => (
                <option key={i}>{i}</option>
              ))}
            </select>
          )}
        </Field>
        <Field label="Region">
          {(id) => (
            <select id={id} className="select" style={{ height: 44 }} value={form.region} onChange={(e) => set('region', e.target.value)}>
              {REGIONS.map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          )}
        </Field>
        {field('city', 'Town or city', undefined, 'Accra')}
        <Field label="Expected sales per month (GH₵)" error={errors.expectedMonthlySales} hint="An estimate is fine. It helps set your daily limit.">
          {(id, d) => <input id={id} aria-describedby={d} aria-invalid={Boolean(errors.expectedMonthlySales)} className="input" inputMode="decimal" placeholder="50,000" value={salesText} onChange={(e) => setSalesText(e.target.value)} />}
        </Field>
      </Grid>
      <Grid>
        <DocumentSlot app={app} kind="registration_certificate" actor={actor} />
        <DocumentSlot app={app} kind="tin_certificate" actor={actor} />
      </Grid>
      <StepActions onBack={onBack} />
    </form>
  );
}

const ROLE_LABEL: Record<OwnerInput['role'], string> = { owner: 'Owner', director: 'Director', owner_director: 'Owner and director' };

export function OwnersStep({ app, actor, phone, onDone, onBack }: StepProps) {
  const initial: OwnerInput[] = app.owners.length
    ? app.owners.map((o) => ({ fullName: o.full_name, role: o.role, ghanaCard: o.ghana_card, phone: o.phone, ownershipPct: o.ownership_pct }))
    : [{ fullName: actor, role: 'owner_director', ghanaCard: '', phone, ownershipPct: 100 }];
  const [owners, setOwners] = useState<OwnerInput[]>(initial);
  const [error, save] = useSaver(onDone);
  const update = (index: number, patch: Partial<OwnerInput>): void => setOwners((list) => list.map((o, i) => (i === index ? { ...o, ...patch } : o)));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (!app.documents.has('owner_id')) {
      save(() => {
        throw new Error('Upload the Ghana Card for each owner.');
      });
      return;
    }
    if (!app.documents.has('proof_of_address')) {
      save(() => {
        throw new Error('Upload a proof of business address, like a utility bill.');
      });
      return;
    }
    save(() => saveOwners(app.merchant.id, owners, actor));
  };
  return (
    <form className="stack" style={{ gap: 20 }} onSubmit={submit} noValidate>
      <FormError message={error} />
      {owners.map((o, i) => (
        <fieldset key={i} className="card" style={{ padding: 18, margin: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="spread">
            <legend className="strong" style={{ float: 'left', padding: 0 }}>
              Person {i + 1}
            </legend>
            {owners.length > 1 ? (
              <button type="button" className="link-btn small" style={{ color: 'var(--bad-fg)' }} onClick={() => setOwners((list) => list.filter((_, j) => j !== i))}>
                Remove
              </button>
            ) : null}
          </div>
          <Grid>
            <Field label="Full name">{(id) => <input id={id} className="input" value={o.fullName} onChange={(e) => update(i, { fullName: e.target.value })} />}</Field>
            <Field label="Role">
              {(id) => (
                <select id={id} className="select" style={{ height: 44 }} value={o.role} onChange={(e) => update(i, { role: e.target.value as OwnerInput['role'] })}>
                  {(Object.keys(ROLE_LABEL) as OwnerInput['role'][]).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Ghana Card number">{(id) => <input id={id} className="input" placeholder="GHA-123456789-0" value={o.ghanaCard} onChange={(e) => update(i, { ghanaCard: e.target.value })} />}</Field>
            <Field label="Mobile number">{(id) => <input id={id} className="input" type="tel" placeholder="024 412 7781" value={o.phone} onChange={(e) => update(i, { phone: e.target.value })} />}</Field>
            {o.role !== 'director' ? (
              <Field label="Ownership (%)">
                {(id) => <input id={id} className="input" inputMode="numeric" value={o.ownershipPct || ''} onChange={(e) => update(i, { ownershipPct: Number(e.target.value.replace(/\D/g, '').slice(0, 3)) })} />}
              </Field>
            ) : null}
          </Grid>
        </fieldset>
      ))}
      <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setOwners((list) => [...list, { fullName: '', role: 'owner', ghanaCard: '', phone: '', ownershipPct: 0 }])}>
        <Icon name="plus" size={16} />
        Add another person
      </button>
      <Grid>
        <DocumentSlot app={app} kind="owner_id" actor={actor} hint="One file with every owner's card is fine" />
        <DocumentSlot app={app} kind="proof_of_address" actor={actor} hint="Utility bill or lease, less than 3 months old" />
      </Grid>
      <StepActions onBack={onBack} />
    </form>
  );
}

export function OutletsStep({ app, actor, onDone, onBack }: StepProps) {
  const initial: OutletInput[] = app.outlets.length
    ? app.outlets.map((o) => ({ id: o.id, name: o.name, address: o.address, city: o.city, managerName: o.manager_name ?? '' }))
    : [{ name: 'Main shop', address: '', city: app.merchant.city === app.merchant.region ? '' : app.merchant.city, managerName: '' }];
  const [outlets, setOutlets] = useState<OutletInput[]>(initial);
  const [error, save] = useSaver(onDone);
  const update = (index: number, patch: Partial<OutletInput>): void => setOutlets((list) => list.map((o, i) => (i === index ? { ...o, ...patch } : o)));
  return (
    <form className="stack" style={{ gap: 20 }} onSubmit={(e) => (e.preventDefault(), save(() => saveOutlets(app.merchant.id, outlets, actor)))} noValidate>
      <FormError message={error} />
      <p className="small muted">Each outlet gets its own QR codes and appears separately in reports. You can add more outlets later.</p>
      {outlets.map((o, i) => (
        <fieldset key={o.id ?? `new-${i}`} className="card" style={{ padding: 18, margin: 0, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="spread">
            <legend className="strong" style={{ float: 'left', padding: 0 }}>
              Outlet {i + 1}
            </legend>
            {outlets.length > 1 ? (
              <button type="button" className="link-btn small" style={{ color: 'var(--bad-fg)' }} onClick={() => setOutlets((list) => list.filter((_, j) => j !== i))}>
                Remove
              </button>
            ) : null}
          </div>
          <Grid>
            <Field label="Outlet name">{(id) => <input id={id} className="input" value={o.name} onChange={(e) => update(i, { name: e.target.value })} />}</Field>
            <Field label="Manager (optional)">{(id) => <input id={id} className="input" value={o.managerName} onChange={(e) => update(i, { managerName: e.target.value })} />}</Field>
            <Field label="Street address or landmark">{(id) => <input id={id} className="input" value={o.address} onChange={(e) => update(i, { address: e.target.value })} />}</Field>
            <Field label="Town or city">{(id) => <input id={id} className="input" value={o.city} onChange={(e) => update(i, { city: e.target.value })} />}</Field>
          </Grid>
        </fieldset>
      ))}
      <button type="button" className="btn" style={{ alignSelf: 'flex-start' }} onClick={() => setOutlets((list) => [...list, { name: '', address: '', city: '', managerName: '' }])}>
        <Icon name="plus" size={16} />
        Add another outlet
      </button>
      <StepActions onBack={onBack} />
    </form>
  );
}

export function SettlementStep({ app, actor, userId, onDone, onBack }: StepProps) {
  const existing = app.account;
  const [form, setForm] = useState<AccountInput>({
    kind: existing?.kind ?? 'bank',
    provider: existing?.provider ?? '',
    branch: existing?.branch ?? '',
    accountNumber: existing?.account_number ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, save] = useSaver(onDone);
  const set = <K extends keyof AccountInput>(key: K, value: AccountInput[K]): void => setForm((f) => ({ ...f, [key]: value }));
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const found = validateAccount(form);
    setErrors(found);
    if (Object.keys(found).length) return;
    if (!app.documents.has('bank_letter')) {
      save(() => {
        throw new Error('Upload a bank letter or recent statement that shows the account name.');
      });
      return;
    }
    save(() => saveSettlementAccount(app.merchant.id, form, userId, actor));
  };
  const options = form.kind === 'bank' ? SETTLEMENT_BANKS : MOMO_WALLETS;
  return (
    <form className="stack" style={{ gap: 20 }} onSubmit={submit} noValidate>
      <FormError message={error} />
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small strong" style={{ marginBottom: 8 }}>
          Account type
        </legend>
        <Grid>
          {(
            [
              ['bank', 'Bank account', 'Next working day (T+1)'],
              ['momo', 'Mobile money merchant wallet', 'Same day, subject to partner limits'],
            ] as const
          ).map(([kind, title, desc]) => (
            <button key={kind} type="button" className="choice" aria-pressed={form.kind === kind} onClick={() => setForm({ kind, provider: '', branch: '', accountNumber: '' })}>
              <span className="stack" style={{ gap: 2 }}>
                <span className="strong">{title}</span>
                <span className="small muted">{desc}</span>
              </span>
            </button>
          ))}
        </Grid>
      </fieldset>
      <Grid>
        <Field label={form.kind === 'bank' ? 'Bank' : 'Wallet'} error={errors.provider}>
          {(id) => (
            <select id={id} className="select" style={{ height: 44 }} value={form.provider} onChange={(e) => set('provider', e.target.value)}>
              <option value="">{form.kind === 'bank' ? 'Select your bank' : 'Select the wallet'}</option>
              {options.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          )}
        </Field>
        {form.kind === 'bank' ? (
          <Field label="Branch" error={errors.branch}>
            {(id) => <input id={id} className="input" value={form.branch} onChange={(e) => set('branch', e.target.value)} />}
          </Field>
        ) : null}
        <Field label={form.kind === 'bank' ? 'Account number' : 'Wallet number'} error={errors.accountNumber}>
          {(id) => <input id={id} className="input" inputMode="numeric" value={form.accountNumber} onChange={(e) => set('accountNumber', e.target.value)} />}
        </Field>
        <Field label="Account name" hint={<span className="row" style={{ gap: 6, color: 'var(--green)' }}><Icon name="check" size={14} />Must match your registered business</span>}>
          {(id) => <input id={id} className="input" readOnly value={app.merchant.legal_name.toUpperCase()} style={{ background: 'var(--muted-bg)' }} />}
        </Field>
      </Grid>
      <DocumentSlot app={app} kind="bank_letter" actor={actor} hint="A letter or statement from the last 3 months" />
      <StepActions onBack={onBack} />
    </form>
  );
}

const CHANNEL_OPTIONS: [ChannelCode, string, string][] = [
  ['momo_mtn', 'MTN Mobile Money', 'Fee 1% per payment'],
  ['momo_telecel', 'Telecel Cash', 'Fee 1% per payment'],
  ['momo_at', 'AT Money', 'Fee 1% per payment'],
  ['card_visa', 'Visa cards', 'Fee 1.5% per payment'],
  ['card_mastercard', 'Mastercard cards', 'Fee 1.5% per payment'],
  ['bank_transfer', 'Bank transfer', `Fee 0.25%, at most ${cedis(2000)}`],
];

export function ChannelsStep({ app, actor, onDone, onBack }: StepProps) {
  const [chosen, setChosen] = useState<Set<ChannelCode>>(
    new Set((app.merchant.requested_channels?.split(',') as ChannelCode[] | undefined) ?? ['momo_mtn', 'momo_telecel', 'momo_at']),
  );
  const [error, save] = useSaver(onDone);
  const toggle = (code: ChannelCode): void =>
    setChosen((set) => {
      const next = new Set(set);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  return (
    <form className="stack" style={{ gap: 20 }} onSubmit={(e) => (e.preventDefault(), save(() => saveChannels(app.merchant.id, [...chosen], actor)))} noValidate>
      <FormError message={error} />
      <p className="small muted">Choose how customers can pay you. The PSP partner approves each channel during its checks. Fees are taken before settlement.</p>
      <Grid>
        {CHANNEL_OPTIONS.map(([code, title, fee]) => (
          <button key={code} type="button" className="choice" aria-pressed={chosen.has(code)} onClick={() => toggle(code)}>
            <span className="tile-icon" style={{ background: chosen.has(code) ? 'var(--green)' : 'var(--neutral-bg)', color: chosen.has(code) ? '#fff' : 'var(--slate)', width: 22, height: 22, borderRadius: 6 }}>
              {chosen.has(code) ? <Icon name="check" size={14} strokeWidth={2.6} /> : null}
            </span>
            <span className="stack" style={{ gap: 2 }}>
              <span className="strong">{title}</span>
              <span className="small muted">{fee}</span>
            </span>
          </button>
        ))}
      </Grid>
      <StepActions onBack={onBack} />
    </form>
  );
}
