/**
 * The five core processes as documented for the operations console: who does
 * each step, what record it leaves, its target, and where it sits on the
 * swimlane map. Live figures come from opsHealth.ts; this file is the agreed
 * process, so it only changes when the process itself changes.
 */

export type ProcessKey = 'onboarding' | 'payments' | 'settlement' | 'support' | 'incidents';
export type LaneTone = 'merchant' | 'nkabompay' | 'bank' | 'partner' | 'customer';

export interface Lane {
  name: string;
  sub: string;
  tone: LaneTone;
}

export interface StepDef {
  n: number;
  title: string;
  what: string;
  who: string;
  record: string;
  target: string;
  /** Target in hours, for steps whose time is measured from our records. */
  targetHours?: number;
  /** The typical time from the partner's or our weekly report, for steps not measured live. */
  typical: string;
  /** Label on the swimlane map. */
  label: string;
  lane: number;
  col: number;
}

export interface Risk {
  step: number;
  freq: string;
  problem: string;
  action: string;
}

export interface ProcessDef {
  key: ProcessKey;
  no: number;
  title: string;
  path: string;
  intro: string;
  owner: string;
  team: string;
  facts: [string, string][];
  lanes: Lane[];
  steps: StepDef[];
  mapNote?: string;
  risks: Risk[];
  sipoc: [string, string, string][];
}

type StepRow = [n: number, title: string, what: string, who: string, record: string, target: string, typical: string, label: string, lane: number, col: number, targetHours?: number];

const steps = (rows: StepRow[]): StepDef[] =>
  rows.map(([n, title, what, who, record, target, typical, label, lane, col, targetHours]) => ({ n, title, what, who, record, target, typical, label, lane, col, targetHours }));

const risks = (rows: [number, string, string, string][]): Risk[] => rows.map(([step, freq, problem, action]) => ({ step, freq, problem, action }));

const ONBOARDING: ProcessDef = {
  key: 'onboarding',
  no: 1,
  title: 'Merchant onboarding',
  path: '/ops/onboarding',
  intro:
    'How a business goes from applying on our website to taking its first live payment and receiving its first settlement. Four parties are involved, and every hand-off between them is shown on the map below.',
  owner: 'Merchant Services Operations Manager',
  team: 'Merchant Services Ops',
  facts: [
    ['Starts when', 'A business submits the online application'],
    ['Ends when', 'The merchant receives its first settlement'],
    ['Process owner', 'Merchant Services Operations Manager'],
    ['How often', 'About 45 new applications a month'],
    ['Target time, start to end', '5 working days'],
  ],
  lanes: [
    { name: 'Merchant', sub: 'Business owner', tone: 'merchant' },
    { name: 'NkabomPay', sub: 'Onboarding team, Risk & Compliance', tone: 'nkabompay' },
    { name: 'Bank partner', sub: 'Settlement bank', tone: 'bank' },
    { name: 'PSP partner', sub: 'Licensed payment processor', tone: 'partner' },
  ],
  steps: steps([
    [1, 'Applies online', 'The business owner fills in the application and accepts the merchant terms.', 'Merchant', 'Application form, signed terms', 'Same day', 'Same day', 'Applies online and accepts terms', 0, 1],
    [2, 'Uploads documents', 'Registration certificate, owner ID, proof of address and a bank letter are uploaded.', 'Merchant', 'Document set (6 items)', '1 day', '1.4 days', 'Uploads documents and bank details', 0, 2, 24],
    [3, 'Checks documents are complete', 'Onboarding checks every document is present, readable and in date. Incomplete files go back to step 2.', 'NkabomPay Onboarding', 'Checklist with reviewer name', '4 working hours', '3 hours', 'Checks documents are complete', 1, 2, 4],
    [4, 'Risk review', 'Risk & Compliance looks at the type of business and expected sales and sets a low, medium or high risk level.', 'NkabomPay Risk & Compliance', 'Risk level and reason', '1 day', '0.6 days', 'Risk review, sets a risk level', 1, 3, 24],
    [5, 'Bank verifies account', 'The bank partner confirms the account exists and the name matches the registered business.', 'Bank partner', 'Account confirmation', '1 day', '0.8 days', 'Verifies account name and number', 2, 3, 24],
    [6, 'Background checks (KYB)', 'The PSP partner checks the business is real and legally owned, then approves which payment channels it may accept.', 'PSP partner', 'KYB decision, approved channels', '1 day', '2.8 days', 'Background checks (KYB), approves channels', 3, 3, 24],
    [7, 'Creates merchant ID', 'The PSP partner registers the merchant on its system and sets daily payment limits.', 'PSP partner', 'Merchant ID, limits', '4 working hours', '5 hours', 'Creates merchant ID and limits', 3, 4, 4],
    [8, 'Sets up dashboard', 'Onboarding creates the dashboard login, outlets and counter QR codes.', 'NkabomPay Onboarding', 'Account set-up record', '4 working hours', '2 hours', 'Sets up dashboard and QR codes', 1, 4, 4],
    [9, 'Training and go-live check', 'A 30-minute call to show the dashboard; a test payment is made and reversed.', 'NkabomPay Merchant Services', 'Training sign-off, test payment', '1 day', '0.7 days', 'Training call and go-live check', 1, 5, 24],
    [10, 'First live payment', 'The merchant takes its first real customer payment.', 'Merchant', 'First transaction reference', '2 days after go-live', '1.1 days', 'Takes first live payment', 0, 5],
    [11, 'First settlement', 'The bank partner pays the first day’s takings into the merchant’s account. The process is complete.', 'Bank partner', 'First settlement batch', 'Next working day', '1 day', 'Receives first settlement', 0, 6],
  ]),
  risks: risks([
    [2, 'about 1 in 4 applications', 'Documents missing or unreadable', 'Send a message listing exactly what is missing; pause the target clock until they arrive.'],
    [5, 'about 1 in 20', 'Account name does not match the business name', 'Ask for a letter from the bank or a different business account. Personal accounts are never accepted.'],
    [6, 'about 1 in 15', 'Partner declines the business or asks for more information', 'Explain the reason to the merchant in plain words; Risk & Compliance decides if we re-apply.'],
    [6, 'happening now', 'Partner checks take longer than the agreed 1 day', 'Daily chase list sent to the partner at 09:00; escalated to Banking & Partner Relations after 2 days.'],
    [9, 'occasional', 'Merchant cannot attend training', 'Offer a recorded video and a call-back within 2 days; do not go live without the test payment.'],
  ]),
  sipoc: [
    ['S', 'Suppliers', 'Merchant, PSP partner, bank partner, Registrar-General records (provisional).'],
    ['I', 'Inputs', 'Application form, business documents, bank account details, partner rules for each risk level.'],
    ['P', 'Process', 'Apply, check documents, review risk, run bank and partner checks, set up and train, then go live.'],
    ['O', 'Outputs', 'Approved merchant account, dashboard login, QR codes, onboarding record kept for audit.'],
    ['C', 'Customers', 'The merchant; also Risk & Compliance and the partners, who rely on the onboarding record.'],
  ],
};

const PAYMENTS: ProcessDef = {
  key: 'payments',
  no: 2,
  title: 'Payment collection',
  path: '/ops/payments',
  intro:
    'How a customer pays a merchant, from the moment staff ring up the sale to the money showing on the dashboard. Most of it happens in seconds and runs automatically; the map shows who is involved at each moment.',
  owner: 'Merchant Services Operations Manager',
  team: 'Merchant Services Ops',
  facts: [
    ['Starts when', 'Shop staff ask a customer to pay'],
    ['Ends when', 'The payment is on the dashboard and in the day’s settlement batch'],
    ['Process owner', 'Merchant Services Operations Manager'],
    ['How often', 'Every payment, all day'],
    ['Target time', '"Paid" shown within 30 seconds of the request'],
  ],
  lanes: [
    { name: 'Merchant', sub: 'Staff at the counter', tone: 'merchant' },
    { name: 'Customer', sub: 'The shopper paying', tone: 'customer' },
    { name: 'PSP partner', sub: 'With the mobile network or card scheme', tone: 'partner' },
    { name: 'NkabomPay', sub: 'Platform, runs automatically', tone: 'nkabompay' },
  ],
  steps: steps([
    [1, 'Rings up the sale', 'Staff enter the amount, then show the counter QR code or type the customer’s number to send a payment prompt.', 'Merchant staff', 'Payment request (amount, outlet, counter)', 'None', '20 sec', 'Rings up the sale, shows QR or sends prompt', 0, 1],
    [2, 'Customer receives the request', 'The customer scans the QR code with their mobile money or banking app, or a pop-up appears on their phone.', 'Customer', 'Request delivered', '5 sec', '3 sec', 'Scans QR or receives a prompt', 1, 1],
    [3, 'Customer approves', 'The customer enters their mobile money PIN or card details. They have 60 seconds before it times out.', 'Customer', 'Approval or decline', '60 sec limit', '22 sec', 'Approves with PIN or card', 1, 2],
    [4, 'Network and PSP authorise', 'The mobile network or card scheme checks the balance and approves; the PSP partner receives the answer.', 'PSP partner and network', 'Partner reference number', '5 sec', '9 sec', 'Network and PSP authorise the payment', 2, 2],
    [5, 'PSP confirms the result', 'The PSP partner tells NkabomPay whether the payment succeeded or failed.', 'PSP partner', 'Confirmation message', '2 sec', '1.4 sec', 'PSP confirms success or failure', 2, 3],
    [6, 'Records the payment', 'Our platform saves the payment and links it to the right merchant, outlet and counter.', 'NkabomPay platform', 'Transaction record (NKP-…)', '1 sec', '0.3 sec', 'Records the payment, tags the outlet', 3, 3],
    [7, 'Updates dashboard', 'The web dashboard, mobile app and any connected till or accounting system are updated.', 'NkabomPay platform', 'Dashboard entry, notification log', '2 sec', '0.8 sec', 'Updates dashboard, app and merchant systems', 3, 4],
    [8, 'Staff sees "Paid"', 'A sound and green "Paid" screen tell staff it is safe to hand over the goods.', 'Merchant staff', 'None', 'None', 'Instant', 'Staff sees "Paid", hands over goods', 0, 4],
    [9, 'Customer gets a receipt', 'An SMS or e-receipt with the reference number, so the customer can prove they paid.', 'Customer', 'Receipt sent log', '10 sec', '4 sec', 'Customer gets a receipt', 1, 5],
    [10, 'Added to settlement batch', 'The payment is counted in the merchant’s total for the day, ready for Process 3.', 'NkabomPay platform', 'Batch line', 'End of day', 'On time', 'Added to the day’s settlement batch', 3, 6],
  ]),
  risks: risks([
    [3, 'about 1 in 20 payments', 'Customer does not approve in time', 'Payment is marked failed and nothing is charged. Staff see "Ask the customer to try again" with a one-tap resend.'],
    [4, 'during incidents', 'One mobile network is slow', 'Notice shown to affected merchants, suggesting QR or card instead. Handled as a partner incident (Process 5).'],
    [5, 'about 1 in 10,000', 'Customer is charged but we never receive the result', 'Automatic re-check with the partner every 2 minutes for 30 minutes. If still unclear, a support case is opened (Process 4).'],
    [7, 'occasional', 'Merchant’s own till or accounting system misses the update', 'We retry 6 times over about 21 hours and email the merchant’s developer. The dashboard is always correct.'],
    [1, 'rare', 'Staff enter the wrong amount', 'Cancel before the customer approves. After approval, a refund is requested through Process 4.'],
  ]),
  sipoc: [
    ['S', 'Suppliers', 'Customer, merchant staff, PSP partner, mobile networks and card schemes.'],
    ['I', 'Inputs', 'Amount, outlet and counter, customer’s phone or card, partner limits and rules.'],
    ['P', 'Process', 'Request, approve, authorise, confirm, record, show "Paid", then send the receipt.'],
    ['O', 'Outputs', 'A successful or failed payment record, a receipt, a dashboard update, a line in the settlement batch.'],
    ['C', 'Customers', 'The merchant, the shopper, and Finance (who use the records for reconciliation).'],
  ],
};

const SETTLEMENT: ProcessDef = {
  key: 'settlement',
  no: 3,
  title: 'Settlement & reconciliation',
  path: '/ops/settlement',
  intro:
    'How merchants get paid for the day’s sales, and how we check that every cedi matches across our records, the PSP partner’s file and the bank partner’s file.',
  owner: 'Finance and Controls Manager',
  team: 'Finance & Controls',
  facts: [
    ['Starts when', 'The trading day closes at midnight'],
    ['Ends when', 'Every merchant is paid and every payout is matched'],
    ['Process owner', 'Finance and Controls Manager'],
    ['How often', 'Every working day'],
    ['Target time', 'Paid by 10:00, fully matched by 14:00 the next working day'],
  ],
  lanes: [
    { name: 'PSP partner', sub: 'Closes the day', tone: 'partner' },
    { name: 'Bank partner', sub: 'Pays the merchants', tone: 'bank' },
    { name: 'NkabomPay', sub: 'Finance & Controls', tone: 'nkabompay' },
    { name: 'Merchant', sub: 'Owner and accountant', tone: 'merchant' },
  ],
  steps: steps([
    [1, 'Closes the trading day', 'At midnight the PSP partner adds up each merchant’s successful payments and its fees.', 'PSP partner', 'Daily totals per merchant', '00:30', '00:21', 'Closes the trading day at midnight', 0, 1],
    [2, 'Sends payout file', 'The PSP partner tells the bank who to pay and how much, and sends us a copy.', 'PSP partner', 'Settlement instruction file', '06:00', '06:02', 'Sends payout file to bank and to us', 0, 2],
    [3, 'Pays merchants', 'The bank partner pays each merchant’s net amount (sales minus fees) into its registered account.', 'Bank partner', 'Bank transfer records', 'By 10:00', '09:14', 'Pays each merchant’s net amount', 1, 2],
    [4, 'Sends payout confirmation', 'The bank sends back a file confirming each payout as paid or bounced.', 'Bank partner', 'Payout confirmation file', '10:30', '10:52', 'Sends payout confirmation file', 1, 3],
    [5, 'Matches every payout', 'An automatic check compares three records: our payments, the PSP file and the bank file. Every cedi must agree.', 'NkabomPay Finance & Controls (automatic)', 'Reconciliation report', '11:00', '11:20', 'Matches every payout to its payments', 2, 3],
    [6, 'Investigates differences', 'A person reviews each mismatch, finds the cause and raises a case with the right partner.', 'NkabomPay Finance & Controls', 'Difference log, partner case number', '2 days', '3.4 days', 'Investigates any differences', 2, 4, 48],
    [7, 'Publishes settlement report', 'Each merchant’s dashboard shows the payout, the payments in it and the fees.', 'NkabomPay platform', 'Settlement report per merchant', '14:00', '12:05', 'Publishes the settlement report', 2, 5],
    [8, 'Merchant sees the payout', 'The merchant checks the dashboard and sees the money arrive in the bank.', 'Merchant', 'None', 'Same day', 'Same day', 'Sees the payout on dashboard and bank', 3, 5],
    [9, 'Accountant reconciles', 'The merchant’s accountant downloads the report and closes the books.', 'Merchant’s accountant', 'Downloaded report', 'Weekly', 'Weekly', 'Accountant reconciles the books', 3, 6],
  ]),
  risks: risks([
    [2, 'about once a month', 'Payout file arrives late', 'Merchants told by 09:00 that payouts will be late; escalated to Banking & Partner Relations at 08:00.'],
    [3, 'about 3 a week', 'A payout bounces (account closed or name wrong)', 'Money stays with the bank partner. The merchant is called the same day and updates the account through the two-approval change process.'],
    [5, 'about 4 batches a week', 'Figures do not match', 'Logged with the exact amount and cause, raised with the partner within 1 working day, and shown to the merchant with an expected date.'],
    [6, 'happening now', 'Differences take longer than 2 days to clear', 'Management decision requested: a daily call with the bank partner, or a rule for small differences.'],
    [3, 'public holidays', 'Banks are closed', 'Payouts move to the next working day. A notice goes to merchants a week ahead.'],
  ]),
  sipoc: [
    ['S', 'Suppliers', 'PSP partner, bank partner, NkabomPay payment records (Process 2).'],
    ['I', 'Inputs', 'The day’s payments, partner fee rules, merchant bank accounts, bank holiday calendar.'],
    ['P', 'Process', 'Close the day, send the payout file, bank pays, bank confirms, match all three records, clear differences, publish the report.'],
    ['O', 'Outputs', 'Merchant payouts, settlement reports, a difference log, monthly statements.'],
    ['C', 'Customers', 'Merchants and their accountants; Finance & Controls; Risk & Compliance (audit trail).'],
  ],
};

const SUPPORT: ProcessDef = {
  key: 'support',
  no: 4,
  title: 'Support & disputes',
  path: '/ops/support',
  intro:
    'How a merchant’s question, problem or customer dispute gets to the right party and is tracked until it is solved and explained in plain words.',
  owner: 'Commercial and Merchant Relations Manager',
  team: 'Commercial & Merchant Relations',
  facts: [
    ['Starts when', 'A merchant raises a concern by dashboard, phone or WhatsApp'],
    ['Ends when', 'The merchant confirms it is resolved and the case is closed with a reason'],
    ['Process owner', 'Commercial and Merchant Relations Manager'],
    ['How often', 'About 280 cases a month'],
    ['Target time', 'First reply in 4 working hours; resolved in 2 working days'],
  ],
  lanes: [
    { name: 'Merchant', sub: 'Owner or staff', tone: 'merchant' },
    { name: 'NkabomPay', sub: 'Support desk', tone: 'nkabompay' },
    { name: 'NkabomPay', sub: 'Specialist team (Finance, Technology, Onboarding)', tone: 'nkabompay' },
    { name: 'Partner', sub: 'PSP or bank partner', tone: 'partner' },
  ],
  mapNote: 'If the merchant is not satisfied at step 9, the case goes back to step 3 and a manager is told automatically.',
  steps: steps([
    [1, 'Raises a concern', 'The merchant contacts us through the dashboard, the merchant phone line or WhatsApp, and gets a case number straight away.', 'Merchant', 'Case number', 'None', 'Instant', 'Raises a concern', 0, 1],
    [2, 'Logs and sorts the case', 'The support desk records what happened and tags the type and how urgent it is.', 'NkabomPay Support desk', 'Case record: type, urgency, payment reference', '1 working hour', '35 min', 'Logs the case, sorts by type and urgency', 1, 1, 1],
    [3, 'Answers or routes it', 'About 1 in 3 cases are answered on the spot. The rest go to the team that owns that type of problem.', 'NkabomPay Support desk', 'Assigned owner and target date', '4 working hours', '20 min', 'Answers it or routes to the right owner', 1, 2, 4],
    [4, 'Checks our records', 'A specialist in Finance, Technology or Onboarding checks our records and collects the evidence.', 'NkabomPay specialist team', 'Investigation notes', '1 working day', '0.6 days', 'Specialist checks our records', 2, 2, 24],
    [5, 'Partner investigates', 'Only when the answer sits with a partner (refunds, chargebacks, bank payouts). The partner decides under its own rules.', 'PSP or bank partner', 'Partner case number and decision', '2 working days', '3.1 days', 'Partner investigates and decides', 3, 3, 48],
    [6, 'Partner sends outcome', 'The partner returns its decision with evidence, such as a bank statement line or network report.', 'PSP or bank partner', 'Outcome letter or file', 'Same day', 'Same day', 'Sends the outcome and evidence', 3, 4],
    [7, 'Checks the outcome', 'We check the decision makes sense and correct the payment or settlement record if needed.', 'NkabomPay specialist team', 'Corrected record, audit note', '4 working hours', '3 hours', 'Checks the outcome, corrects records', 2, 4],
    [8, 'Explains in plain words', 'Support tells the merchant what happened, what changes and when, without jargon.', 'NkabomPay Support desk', 'Message to merchant', '4 working hours', '2 hours', 'Explains the outcome in plain words', 1, 5],
    [9, 'Merchant confirms', 'The merchant agrees it is resolved. If not, the case reopens at step 3 and a manager is told.', 'Merchant', 'Confirmation or reopen', '2 working days', '1 day', 'Confirms it is resolved', 0, 5],
    [10, 'Rates and closes', 'The merchant rates the help from 1 to 5. We close the case with the root cause, so repeat problems can be spotted.', 'Merchant and Support desk', 'Rating, root-cause code', 'None', 'Same day', 'Rates the support; case closed', 0, 6],
  ]),
  risks: risks([
    [2, 'about 1 in 12 cases', 'Case tagged with the wrong type, so it bounces between teams', 'Weekly review of every reassigned case; desk staff get a one-page guide to the five types.'],
    [5, 'happening now', 'Partner misses its deadline', 'Automatic reminder when 75% of the time has passed; escalated to Banking & Partner Relations when it is overdue.'],
    [5, 'disputes only', 'Merchant misses the deadline to send evidence', 'Reminders 3 days and 1 day before. We explain at the start that late evidence usually means the dispute is lost.'],
    [9, 'about 1 in 25', 'Merchant disagrees with the partner’s decision', 'The Commercial & Merchant Relations Manager calls the merchant and explains how to appeal through the partner.'],
    [1, 'during incidents', 'Many merchants report the same problem', 'Cases are linked to the incident (Process 5) and everyone gets one update, rather than separate replies.'],
  ]),
  sipoc: [
    ['S', 'Suppliers', 'Merchants, PSP partner, bank partner, NkabomPay specialist teams.'],
    ['I', 'Inputs', 'The merchant’s description, payment and settlement records, partner rules and deadlines.'],
    ['P', 'Process', 'Raise, log and sort, route, check records, get the partner decision if needed, explain, confirm, close.'],
    ['O', 'Outputs', 'A resolved case, a plain-language explanation, corrected records, a root-cause log.'],
    ['C', 'Customers', 'The merchant; Commercial & Merchant Relations (trends); Risk & Compliance (complaint records, provisional).'],
  ],
};

const INCIDENTS: ProcessDef = {
  key: 'incidents',
  no: 5,
  title: 'Partner incidents',
  path: '/ops/incidents',
  intro:
    'What happens when a partner’s system slows down or fails: how we spot it, warn merchants, get it fixed and learn from it. This process protects the other four.',
  owner: 'Technology and Data Security Manager',
  team: 'Technology & Data Security',
  facts: [
    ['Starts when', 'An automatic alert fires, or 5 merchants report the same problem'],
    ['Ends when', 'Service is normal, merchants are told, and the written review is done'],
    ['Process owner', 'Technology and Data Security Manager'],
    ['How often', '2 to 3 incidents a month'],
    ['Target times', 'Merchants warned in 30 min · fixed in 4 hours · review in 3 days'],
  ],
  lanes: [
    { name: 'NkabomPay', sub: 'Monitoring, automatic', tone: 'nkabompay' },
    { name: 'NkabomPay', sub: 'Merchant Services Ops and Technology', tone: 'nkabompay' },
    { name: 'Partner', sub: 'PSP or bank partner, and networks', tone: 'partner' },
    { name: 'Merchants', sub: 'Everyone affected', tone: 'merchant' },
  ],
  mapNote: 'Merchants are warned within 30 minutes of step 2 by dashboard banner, SMS and WhatsApp, and updated until step 8.',
  steps: steps([
    [1, 'Alert raised', 'Our monitoring sees a channel’s success rate stay below 95% for 10 minutes, or 5 merchants report the same problem.', 'NkabomPay platform (automatic)', 'Alert: time, channel, success rate', '10 min', '6 min', 'Alert: success rate drops', 0, 1],
    [2, 'Opens the incident', 'Ops confirms the impact is real, sets the level (1 to 3), opens the incident and warns affected merchants.', 'NkabomPay Merchant Services Ops', 'Incident record, level, first notice', '30 min', '18 min', 'Confirms impact, opens incident, warns merchants', 1, 1],
    [3, 'Tells the partner', 'Technology sends the partner examples of affected payments with times and error messages.', 'NkabomPay Technology', 'Partner ticket number', '15 min', '9 min', 'Tells the partner, with evidence', 1, 2],
    [4, 'Partner investigates', 'The partner finds the cause in its own systems or with the mobile network or bank.', 'PSP or bank partner', 'Partner updates, logged by us', '2 hours', '1h 50m', 'Partner investigates the cause', 2, 2, 2],
    [5, 'Partner fixes and confirms', 'The partner applies a fix and tells us it is done.', 'PSP or bank partner', 'Fix confirmation', '4 hours from alert', '3h 10m', 'Partner fixes and confirms', 2, 3, 4],
    [6, 'Checks recovery', 'We watch live payments for 30 minutes to make sure the success rate is back above 97%.', 'NkabomPay Ops and Technology', 'Recovery check', '30 min', '30 min', 'Checks live payments have recovered', 1, 3],
    [7, 'Updates the merchant notice', 'The banner and messages change to "resolved", with a plain explanation of what happened.', 'NkabomPay Merchant Services Ops', 'Final notice', '15 min', '10 min', 'Updates the merchant notice', 1, 4],
    [8, 'Merchants see it is resolved', 'Merchants can go back to offering every payment method.', 'Merchants', 'None', 'None', 'Instant', 'See "resolved" and what happened', 3, 4],
    [9, 'Writes the review', 'A short written review: what happened, how many payments and cedis were affected, why, and what will change.', 'Technology & Data Security, with Risk & Compliance', 'Incident review', '3 working days', '2.1 days', 'Writes the incident review', 1, 5, 72],
    [10, 'Tunes alerts and agrees fixes', 'Alert levels are adjusted; actions agreed with the partner are tracked until done.', 'Technology & Data Security', 'Action list with owners and dates', '2 weeks', '11 days', 'Tunes alerts, agrees fixes with partner', 1, 6],
  ]),
  risks: risks([
    [1, 'occasional', 'The alert does not fire, and merchants notice first', 'Five matching reports from merchants count as an alert. Alert levels are reviewed after every incident.'],
    [3, 'out of hours', 'Partner cannot be reached', 'Each partner agreement names a 24-hour contact and a backup. Escalated to Banking & Partner Relations after 30 minutes.'],
    [4, 'during long incidents', 'Partner takes longer than 2 hours to find the cause', 'Hourly chase; merchants told which payment method still works; Managing Director told if it passes 4 hours.'],
    [7, 'rare', 'Merchants are not told that it is fixed', 'The incident cannot be closed until the final notice is sent; this is checked in the review.'],
    [9, 'rare', 'Lessons are written but not acted on', 'Every action has an owner and a date and is reviewed at the monthly partner performance meeting.'],
  ]),
  sipoc: [
    ['S', 'Suppliers', 'NkabomPay monitoring, merchants reporting problems, PSP and bank partners, mobile networks (provisional).'],
    ['I', 'Inputs', 'Alerts, live success rates, merchant reports, partner contact list, notice templates.'],
    ['P', 'Process', 'Raise the alert, open the incident and warn merchants, tell the partner, partner fixes it, check recovery, send the final notice, write the review.'],
    ['O', 'Outputs', 'Merchant notices, incident record, written review, agreed follow-up actions.'],
    ['C', 'Customers', 'Merchants; leadership; Risk & Compliance; partners (who receive our evidence and review).'],
  ],
};

export const PROCESSES: ProcessDef[] = [ONBOARDING, PAYMENTS, SETTLEMENT, SUPPORT, INCIDENTS];

export function processDef(key: ProcessKey): ProcessDef {
  return PROCESSES.find((p) => p.key === key) as ProcessDef;
}

/** The end-to-end chain on the Control room: steps 1 to 4 of the business, with Process 5 as the safety net. */
export const CHAIN: { key: ProcessKey; title: string; desc: string; owner: string }[] = [
  { key: 'onboarding', title: 'A merchant joins', desc: 'A business applies, is checked, and is set up to accept payments.', owner: 'Merchant Services Ops' },
  { key: 'payments', title: 'Customers pay', desc: 'A shopper pays by mobile money, card or bank, and the merchant sees it instantly.', owner: 'Merchant Services Ops' },
  { key: 'settlement', title: 'Money is settled', desc: 'Partners pay the merchant the next working day; we check every cedi matches.', owner: 'Finance & Controls' },
  { key: 'support', title: 'Merchant gets help', desc: 'Questions and disputes go to the right party and are tracked to a close.', owner: 'Commercial & Merchant Relations' },
];

export const PROCESS_DESC: Record<ProcessKey, string> = {
  onboarding: 'From a business applying online to its first live payment and first settlement.',
  payments: 'From a customer being asked to pay to the money showing on the merchant dashboard.',
  settlement: 'From the end of the trading day to merchants being paid and every payout matched.',
  support: 'From a merchant raising a concern to it being resolved and closed with a reason.',
  incidents: 'From a partner system slowing down to full recovery and a written review.',
};
