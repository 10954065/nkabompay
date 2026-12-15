/**
 * Reference content on the Control room: who answers for each process, the
 * recurring processes not yet studied, and the words used on these pages.
 */

export type RaciCode = 'A' | 'R' | 'C' | 'I' | '';

export const RACI_LABEL: Record<Exclude<RaciCode, ''>, string> = {
  A: 'Answers for the result',
  R: 'Does the work',
  C: 'Must be asked first',
  I: 'Kept informed',
};

export const LEADERSHIP_ROLES = [
  'MD / CEO',
  'Business Process Analyst',
  'Merchant Services Ops',
  'Commercial & Merchant Relations',
  'Finance & Controls',
  'Banking & Partner Relations',
  'Technology & Data Security',
  'Risk & Compliance',
  'People & Change',
] as const;

const row = (name: string, codes: string): { name: string; cells: RaciCode[] } => ({
  name,
  cells: codes.split(' ').map((c) => (c === '-' ? '' : (c as RaciCode))),
});

export const RACI = [
  row('1 · Merchant onboarding', 'I C A R - C C R -'),
  row('2 · Payment collection', 'I C A I I R R C -'),
  row('3 · Settlement & reconciliation', 'I C R I A R C C -'),
  row('4 · Support & disputes', 'I C R A C C C I -'),
  row('5 · Partner incidents', 'I - R C I R A C -'),
  row('Settlement account changes', '- C R I A C C R -'),
  row('Integration projects', 'I C C R - C A C -'),
  row('Staff access reviews', 'A C I - - - R C R'),
];

export const UNMAPPED: { name: string; trigger: string; owner: string; freq: string; next: string }[] = [
  { name: 'Settlement account change', trigger: 'Merchant asks to be paid into a new account', owner: 'Finance & Controls', freq: '~6 a month', next: 'Collect the last 10 requests and the approvals recorded for each' },
  { name: 'Integration project delivery', trigger: 'Merchant asks to connect a till or accounting system', owner: 'Technology & Data Security', freq: '~2 a month', next: 'Interview the integration partner on hand-offs and sign-off' },
  { name: 'Monthly merchant statements', trigger: 'First working day of the month', owner: 'Finance & Controls', freq: 'Monthly', next: 'Compare last month’s statement with the bank partner file' },
  { name: 'Partner performance review', trigger: 'End of each month', owner: 'Banking & Partner Relations', freq: 'Monthly', next: 'List the measures in each partner agreement' },
  { name: 'Staff access review', trigger: 'Staff join, move or leave', owner: 'Not yet agreed', freq: 'Ongoing', next: 'Leadership decision needed (see above)' },
  { name: 'Merchant offboarding', trigger: 'Merchant closes or is suspended', owner: 'Merchant Services Ops', freq: '~3 a month', next: 'Confirm with Risk & Compliance what records must be kept' },
];

export const GLOSSARY: [term: string, definition: string][] = [
  ['Merchant', 'A business that uses NkabomPay to see and manage the payments it receives, such as a restaurant or shop.'],
  ['PSP partner (payment service provider)', 'The licensed company that actually processes customer payments and holds the money until it is paid out.'],
  ['Bank partner', 'The bank that pays the money into each merchant’s bank account.'],
  ['KYB (know your business)', 'Background checks that confirm a business is real, legally registered and owned by who it says.'],
  ['Settlement', 'Paying a merchant the money its customers paid, minus fees. Usually the next working day ("T+1").'],
  ['Reconciliation', 'Checking that every payment, fee and payout matches across our records and the partners’ records.'],
  ['Batch', 'All of one merchant’s payments for one trading day, settled together as one payout.'],
  ['Dispute / chargeback', 'When a customer says a payment was wrong and asks for their money back through their bank or network.'],
  ['Service level (target time)', 'The time we or a partner have promised to finish a step in, such as "reply within 4 working hours".'],
  ['Incident', 'An unplanned problem with a system (ours or a partner’s) that affects merchants or customers.'],
  ['Bottleneck', 'The step where work piles up and waits longest. Fixing it speeds up the whole process.'],
  ['SIPOC', 'A one-line summary of a process: Suppliers, Inputs, Process steps, Outputs and Customers.'],
];
