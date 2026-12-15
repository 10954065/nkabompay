/** Row shapes for the tables in schema.sql. */

export type Mode = 'live' | 'test';
export type ChannelCode = 'momo_mtn' | 'momo_telecel' | 'momo_at' | 'card_visa' | 'card_mastercard' | 'bank_transfer';
export type ChannelKind = 'momo' | 'card' | 'bank';
export type TxnStatus = 'pending' | 'successful' | 'failed' | 'reversed';
export type TxnSource = 'qr' | 'prompt' | 'link' | 'tap_to_pay' | 'card_terminal' | 'api';
export type Role = 'owner' | 'finance' | 'outlet_manager' | 'accountant' | 'developer';
export type MerchantStatus = 'onboarding' | 'live' | 'suspended' | 'closed';
export type SettlementStatus = 'scheduled' | 'paid' | 'under_review' | 'bounced';
export type CaseTopic = 'payment' | 'settlement' | 'dispute' | 'tools' | 'account';
export type CaseStatus = 'new' | 'in_progress' | 'with_partner' | 'waiting_on_merchant' | 'resolved' | 'closed';

export interface ChannelRow {
  code: ChannelCode;
  kind: ChannelKind;
  label: string;
  network_partner_id: string | null;
  processor_partner_id: string;
  fee_bps: number;
  fee_cap: number | null;
  status: 'normal' | 'degraded' | 'down';
  base_success_rate: number;
  avg_seconds: number;
}

export interface MerchantRow {
  id: number;
  legal_name: string;
  trading_name: string;
  business_type: 'company' | 'sole_proprietor';
  industry: string;
  region: string;
  city: string;
  email: string;
  phone: string;
  registration_number: string | null;
  tin: string | null;
  expected_monthly_sales: number | null;
  status: MerchantStatus;
  onboarding_step: number;
  onboarding_owner_id: number | null;
  waiting_on: string | null;
  step_started_at: string | null;
  risk_level: 'low' | 'medium' | 'high' | null;
  risk_reason: string | null;
  psp_merchant_ref: string | null;
  daily_limit: number | null;
  approved_channels: string | null;
  requested_channels: string | null;
  created_at: string;
  submitted_at: string | null;
  live_at: string | null;
}

export interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  password_salt: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  kind: 'merchant' | 'staff';
  staff_team: string | null;
  staff_title: string | null;
  email_verified_at: string | null;
  created_at: string;
  last_active_at: string | null;
}

export interface MembershipRow {
  id: number;
  merchant_id: number;
  user_id: number | null;
  display_name: string;
  email: string;
  role: Role;
  outlet_id: number | null;
  status: 'active' | 'invited' | 'awaiting_approval' | 'removed';
  invited_by: number | null;
  approved_by: number | null;
  created_at: string;
  last_active_at: string | null;
  invite_token: string | null;
  invite_expires_at: string | null;
}

export interface MerchantSettingsRow {
  merchant_id: number;
  session_timeout_minutes: 15 | 30 | 60 | 240;
  sign_in_alerts: 'email_sms' | 'email' | 'off';
  updated_by: string | null;
  updated_at: string | null;
}

export interface SessionRow {
  token: string;
  user_id: number;
  merchant_id: number | null;
  mode: Mode;
  created_at: string;
  expires_at: string;
}

export interface OutletRow {
  id: number;
  merchant_id: number;
  name: string;
  address: string;
  city: string;
  manager_name: string | null;
  status: 'active' | 'setup_review' | 'closed';
  created_at: string;
}

export interface CounterRow {
  id: number;
  outlet_id: number;
  name: string;
  method: 'static_qr' | 'qr_prompt' | 'card_terminal' | 'payment_link' | 'tap_to_pay';
  qr_code: string;
  status: 'active' | 'disabled';
  created_at: string;
}

export interface CustomerRow {
  id: number;
  merchant_id: number;
  name: string;
  contact_key: string;
  contact_masked: string;
  email: string | null;
  preferred_channel: ChannelCode | null;
  home_outlet_id: number | null;
  note: string | null;
  first_seen_at: string;
}

export interface PaymentLinkRow {
  id: number;
  merchant_id: number;
  mode: Mode;
  slug: string;
  name: string;
  description: string | null;
  amount: number | null;
  /** Comma-separated channel kinds: momo, card, bank. */
  channels: string;
  outlet_id: number | null;
  status: 'active' | 'paused' | 'expired';
  expires_at: string | null;
  created_by: number | null;
  created_at: string;
}

export interface TransactionRow {
  id: number;
  reference: string;
  merchant_id: number;
  mode: Mode;
  outlet_id: number | null;
  counter_id: number | null;
  link_id: number | null;
  customer_id: number | null;
  channel: ChannelCode;
  source: TxnSource;
  payer_name: string;
  payer_contact: string;
  amount: number;
  fee: number;
  net: number;
  status: TxnStatus;
  failure_reason: string | null;
  psp_reference: string | null;
  description: string | null;
  incident_id: string | null;
  settlement_id: number | null;
  created_at: string;
  completed_at: string | null;
  taken_by: number | null;
  sale_token: string | null;
}

export type RefundStatus = 'awaiting_approval' | 'with_partner' | 'processed' | 'declined';

export interface RefundRow {
  id: number;
  reference: string;
  transaction_id: number;
  merchant_id: number;
  amount: number;
  reason: string;
  status: RefundStatus;
  requested_by: string;
  requested_by_user: number | null;
  approved_by: string | null;
  approved_by_user: number | null;
  approved_at: string | null;
  decline_note: string | null;
  case_id: number | null;
  settlement_id: number | null;
  created_at: string;
  processed_at: string | null;
}

export interface SettlementRow {
  id: number;
  reference: string;
  merchant_id: number;
  period_start: string;
  period_end: string;
  txn_count: number;
  gross: number;
  fees: number;
  refunds: number;
  net: number;
  status: SettlementStatus;
  reconciliation: 'pending' | 'matched' | 'differences';
  settlement_account_id: number | null;
  due_at: string;
  paid_at: string | null;
  bank_reference: string | null;
  created_at: string;
}

export interface SettlementDifferenceRow {
  id: number;
  settlement_id: number;
  kind: 'missing_from_bank_file' | 'fee_charged_twice' | 'payout_bounced' | 'refund_deducted_twice' | 'not_in_our_records';
  transaction_reference: string | null;
  amount: number;
  description: string;
  status: 'checking' | 'resolved';
  case_id: number | null;
  owner: string | null;
  found_at: string;
  raised_at: string | null;
  resolved_at: string | null;
  resolution: string | null;
}

export interface SettlementAccountRow {
  id: number;
  merchant_id: number;
  kind: 'bank' | 'momo';
  provider: string;
  branch: string | null;
  account_name: string;
  account_number: string;
  status: 'pending' | 'verified' | 'rejected' | 'replaced';
  is_active: number;
  requested_by: number | null;
  approved_by: number | null;
  verified_at: string | null;
  created_at: string;
}

export interface CaseRow {
  id: number;
  reference: string;
  merchant_id: number;
  topic: CaseTopic;
  subject: string;
  description: string | null;
  status: CaseStatus;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  owner_party: string;
  assignee: string | null;
  raised_by: string;
  raised_by_user: number | null;
  transaction_id: number | null;
  settlement_id: number | null;
  incident_id: string | null;
  partner_reference: string | null;
  due_at: string | null;
  rating: number | null;
  root_cause: string | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface CaseMessageRow {
  id: number;
  case_id: number;
  author_kind: 'merchant' | 'staff' | 'partner' | 'system';
  author_name: string;
  body: string;
  internal: 0 | 1;
  created_at: string;
}

export interface CaseAttachmentRow {
  id: number;
  case_id: number;
  message_id: number | null;
  file_name: string;
  file_size: number;
  content_type: string;
  uploaded_by: string;
  uploaded_at: string;
}

export type DisputeStatus = 'evidence_needed' | 'with_partner' | 'won' | 'lost' | 'accepted';

export interface DisputeRow {
  id: number;
  transaction_id: number;
  merchant_id: number;
  case_id: number;
  reason: string;
  amount: number;
  status: DisputeStatus;
  respond_by: string;
  evidence: string | null;
  evidence_at: string | null;
  created_at: string;
  decided_at: string | null;
}

export interface IncidentRow {
  id: string;
  title: string;
  channel: ChannelCode | null;
  partner_id: string | null;
  level: 1 | 2 | 3;
  status: 'open' | 'monitoring' | 'resolved';
  merchant_notice: string | null;
  partner_ticket: string | null;
  affected_merchants: number;
  owner: string;
  opened_at: string;
  resolved_at: string | null;
  lesson: string | null;
}

export interface NotificationRow {
  id: number;
  merchant_id: number | null;
  audience: 'merchant' | 'staff';
  kind: 'info' | 'success' | 'warning' | 'danger';
  title: string;
  body: string | null;
  link: string | null;
  created_at: string;
  read_at: string | null;
}

export interface MessageRow {
  id: number;
  channel: 'email' | 'sms' | 'whatsapp';
  recipient: string;
  subject: string | null;
  body: string;
  merchant_id: number | null;
  created_at: string;
  read_at: string | null;
}

export type ApprovalKind = 'settlement_account' | 'invite_member' | 'change_role' | 'remove_member' | 'roll_live_keys';

export interface ApprovalRow {
  id: number;
  merchant_id: number;
  kind: ApprovalKind;
  summary: string;
  subject_id: number;
  payload: string;
  status: 'pending' | 'approved' | 'declined' | 'cancelled';
  requested_by: number;
  requested_by_name: string;
  decided_by: number | null;
  decided_by_name: string | null;
  decision_note: string | null;
  created_at: string;
  decided_at: string | null;
}

export type ReportFormat = 'csv' | 'pdf' | 'xlsx';
export type ReportFrequency = 'daily' | 'weekly' | 'monthly';

export interface ReportScheduleRow {
  id: number;
  merchant_id: number;
  template: string;
  frequency: ReportFrequency;
  recipients: string;
  recipient_emails: string;
  format: ReportFormat;
  outlet_id: number | null;
  next_run_at: string;
  last_run_at: string | null;
  active: number;
  created_by: string | null;
  created_at: string;
}

export interface ReportExportRow {
  id: number;
  merchant_id: number;
  mode: Mode;
  template: string;
  name: string;
  format: ReportFormat;
  period_start: string | null;
  period_end: string | null;
  outlet_id: number | null;
  row_count: number;
  pages: number | null;
  created_by: string;
  created_at: string;
}

export interface ApiKeyRow {
  id: number;
  merchant_id: number;
  mode: Mode;
  public_key: string;
  secret_key: string;
  status: 'active' | 'rolled';
  created_by: string;
  created_at: string;
  last_used_at: string | null;
  rolled_at: string | null;
}

export type EndpointHealth = 'healthy' | 'failing' | 'retrying';

export interface WebhookEndpointRow {
  id: number;
  merchant_id: number;
  mode: Mode;
  url: string;
  label: string;
  events: string;
  signing_secret: string;
  status: EndpointHealth;
  paused_at: string | null;
  paused_reason: string | null;
  created_by: string;
  created_at: string;
}

export interface WebhookDeliveryRow {
  id: number;
  endpoint_id: number;
  event_type: string;
  reference: string;
  http_status: number;
  attempt: number;
  is_test: 0 | 1;
  created_at: string;
  attempted_at: string | null;
  next_attempt_at: string | null;
}

export interface ApiRequestRow {
  id: number;
  merchant_id: number;
  mode: Mode;
  method: string;
  path: string;
  status_code: number;
  duration_ms: number;
  summary: string;
  created_at: string;
}

export interface IntegrationProjectRow {
  id: number;
  merchant_id: number;
  name: string;
  partner: string;
  status: string;
  note: string | null;
  updated_at: string;
}
