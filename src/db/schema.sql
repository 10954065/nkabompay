-- NkabomPay database schema (SQLite).
--
-- Conventions
--   * Money is stored as whole pesewas (INTEGER). GH₵ 1.00 = 100.
--   * Timestamps are ISO 8601 strings in UTC. Ghana uses UTC all year.
--   * Calendar dates (settlement periods) are 'YYYY-MM-DD'.
--   * Every business record carries merchant_id so each merchant only sees its own data.

PRAGMA foreign_keys = ON;

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Partners and payment channels
-- NkabomPay is not a bank. Licensed partners process and settle the money.
-- ---------------------------------------------------------------------------

CREATE TABLE partners (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL CHECK (kind IN ('psp', 'bank', 'network', 'scheme')),
  name            TEXT NOT NULL,
  responsibility  TEXT NOT NULL,
  support_contact TEXT
);

CREATE TABLE channels (
  code                 TEXT PRIMARY KEY,
  kind                 TEXT NOT NULL CHECK (kind IN ('momo', 'card', 'bank')),
  label                TEXT NOT NULL,
  network_partner_id   TEXT REFERENCES partners (id),
  processor_partner_id TEXT NOT NULL REFERENCES partners (id),
  fee_bps              INTEGER NOT NULL CHECK (fee_bps >= 0),
  fee_cap              INTEGER,
  status               TEXT NOT NULL DEFAULT 'normal' CHECK (status IN ('normal', 'degraded', 'down')),
  base_success_rate    REAL NOT NULL CHECK (base_success_rate BETWEEN 0 AND 1),
  avg_seconds          INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- Merchants, people and access
-- ---------------------------------------------------------------------------

CREATE TABLE merchants (
  id                     INTEGER PRIMARY KEY,
  legal_name             TEXT NOT NULL,
  trading_name           TEXT NOT NULL,
  business_type          TEXT NOT NULL CHECK (business_type IN ('company', 'sole_proprietor')),
  industry               TEXT NOT NULL,
  region                 TEXT NOT NULL,
  city                   TEXT NOT NULL,
  email                  TEXT NOT NULL,
  phone                  TEXT NOT NULL,
  registration_number    TEXT,
  tin                    TEXT,
  expected_monthly_sales INTEGER,
  status                 TEXT NOT NULL DEFAULT 'onboarding' CHECK (status IN ('onboarding', 'live', 'suspended', 'closed')),
  onboarding_step        INTEGER NOT NULL DEFAULT 1 CHECK (onboarding_step BETWEEN 1 AND 12),
  onboarding_owner_id    INTEGER REFERENCES users (id),
  waiting_on             TEXT,
  step_started_at        TEXT,
  risk_level             TEXT CHECK (risk_level IN ('low', 'medium', 'high')),
  risk_reason            TEXT,
  psp_merchant_ref       TEXT,
  daily_limit            INTEGER,
  approved_channels      TEXT,
  requested_channels     TEXT,
  created_at             TEXT NOT NULL,
  submitted_at           TEXT,
  live_at                TEXT
);

-- The eleven steps of Process 1 (merchant onboarding). Step 12 means complete.
CREATE TABLE onboarding_steps (
  step         INTEGER PRIMARY KEY,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL,
  actor        TEXT NOT NULL,
  record       TEXT NOT NULL,
  target_hours REAL NOT NULL
);

CREATE TABLE users (
  id              INTEGER PRIMARY KEY,
  email           TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash   TEXT NOT NULL,
  password_salt   TEXT NOT NULL,
  first_name      TEXT NOT NULL,
  last_name       TEXT NOT NULL,
  phone           TEXT,
  kind            TEXT NOT NULL CHECK (kind IN ('merchant', 'staff')),
  staff_team      TEXT,
  staff_title     TEXT,
  email_verified_at TEXT,
  created_at      TEXT NOT NULL,
  last_active_at  TEXT
);

CREATE TABLE memberships (
  id           INTEGER PRIMARY KEY,
  merchant_id  INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  user_id      INTEGER REFERENCES users (id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  email        TEXT NOT NULL COLLATE NOCASE,
  role         TEXT NOT NULL CHECK (role IN ('owner', 'finance', 'outlet_manager', 'accountant', 'developer')),
  outlet_id    INTEGER REFERENCES outlets (id),
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'awaiting_approval', 'removed')),
  invited_by   INTEGER REFERENCES users (id),
  approved_by  INTEGER REFERENCES users (id),
  created_at   TEXT NOT NULL,
  last_active_at TEXT,
  -- Set when an approved invitation is emailed; cleared when the person joins.
  invite_token      TEXT UNIQUE,
  invite_expires_at TEXT,
  UNIQUE (merchant_id, email)
);

-- Business-wide security settings (Settings, Security). A missing row means the defaults.
CREATE TABLE merchant_settings (
  merchant_id             INTEGER PRIMARY KEY REFERENCES merchants (id) ON DELETE CASCADE,
  session_timeout_minutes INTEGER NOT NULL DEFAULT 30 CHECK (session_timeout_minutes IN (15, 30, 60, 240)),
  sign_in_alerts          TEXT NOT NULL DEFAULT 'email_sms' CHECK (sign_in_alerts IN ('email_sms', 'email', 'off')),
  updated_by              TEXT,
  updated_at              TEXT
);

-- The emails and texts each person chooses to get (Settings, Notifications).
-- A missing row means the default for their role.
CREATE TABLE notification_preferences (
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  merchant_id INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  event       TEXT NOT NULL CHECK (event IN ('settlements', 'refunds', 'disputes', 'cases')),
  email       INTEGER NOT NULL CHECK (email IN (0, 1)),
  sms         INTEGER NOT NULL CHECK (sms IN (0, 1)),
  PRIMARY KEY (user_id, merchant_id, event)
);

CREATE TABLE sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  merchant_id INTEGER REFERENCES merchants (id) ON DELETE CASCADE,
  mode        TEXT NOT NULL DEFAULT 'live' CHECK (mode IN ('live', 'test')),
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);

CREATE TABLE verification_codes (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('verify_email', 'sign_in')),
  code       TEXT NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at    TEXT
);

-- Email, SMS and WhatsApp messages the platform sends. The demo shows them in an inbox.
CREATE TABLE messages (
  id          INTEGER PRIMARY KEY,
  channel     TEXT NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp')),
  recipient   TEXT NOT NULL,
  subject     TEXT,
  body        TEXT NOT NULL,
  merchant_id INTEGER REFERENCES merchants (id) ON DELETE CASCADE,
  created_at  TEXT NOT NULL,
  read_at     TEXT
);

-- ---------------------------------------------------------------------------
-- Onboarding records
-- ---------------------------------------------------------------------------

CREATE TABLE merchant_documents (
  id          INTEGER PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('owner_id', 'registration_certificate', 'tin_certificate', 'proof_of_address', 'bank_letter', 'signed_terms')),
  file_name   TEXT NOT NULL,
  file_size   INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded', 'accepted', 'rejected')),
  review_note TEXT,
  reviewed_by INTEGER REFERENCES users (id),
  uploaded_at TEXT NOT NULL,
  reviewed_at TEXT,
  UNIQUE (merchant_id, kind)
);

-- Owners and directors named on the application (Process 1, step 1).
CREATE TABLE merchant_owners (
  id            INTEGER PRIMARY KEY,
  merchant_id   INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  full_name     TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('owner', 'director', 'owner_director')),
  ghana_card    TEXT NOT NULL,
  phone         TEXT NOT NULL,
  ownership_pct INTEGER NOT NULL DEFAULT 0 CHECK (ownership_pct BETWEEN 0 AND 100),
  created_at    TEXT NOT NULL
);

CREATE TABLE settlement_accounts (
  id             INTEGER PRIMARY KEY,
  merchant_id    INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('bank', 'momo')),
  provider       TEXT NOT NULL,
  branch         TEXT,
  account_name   TEXT NOT NULL,
  account_number TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'rejected', 'replaced')),
  is_active      INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  requested_by   INTEGER REFERENCES users (id),
  approved_by    INTEGER REFERENCES users (id),
  verified_at    TEXT,
  created_at     TEXT NOT NULL
);

CREATE TABLE onboarding_events (
  id          INTEGER PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  step        INTEGER NOT NULL,
  action      TEXT NOT NULL,
  actor       TEXT NOT NULL,
  note        TEXT,
  created_at  TEXT NOT NULL
);

-- When each onboarding step started and finished for each business, so the
-- operations console can show how long every step really takes.
CREATE TABLE onboarding_timings (
  id          INTEGER PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  step        INTEGER NOT NULL CHECK (step BETWEEN 1 AND 11),
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  handled_by  TEXT
);

CREATE INDEX idx_onboarding_timings ON onboarding_timings (step, finished_at);
CREATE INDEX idx_onboarding_timings_merchant ON onboarding_timings (merchant_id, step);

-- ---------------------------------------------------------------------------
-- Outlets, counters and customers
-- ---------------------------------------------------------------------------

CREATE TABLE outlets (
  id           INTEGER PRIMARY KEY,
  merchant_id  INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  address      TEXT NOT NULL,
  city         TEXT NOT NULL,
  manager_name TEXT,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'setup_review', 'closed')),
  created_at   TEXT NOT NULL
);

CREATE TABLE counters (
  id         INTEGER PRIMARY KEY,
  outlet_id  INTEGER NOT NULL REFERENCES outlets (id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  method     TEXT NOT NULL CHECK (method IN ('static_qr', 'qr_prompt', 'card_terminal', 'payment_link', 'tap_to_pay')),
  qr_code    TEXT NOT NULL UNIQUE,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL
);

CREATE TABLE customers (
  id                INTEGER PRIMARY KEY,
  merchant_id       INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  name              TEXT NOT NULL,
  contact_key       TEXT NOT NULL,
  contact_masked    TEXT NOT NULL,
  email             TEXT,
  preferred_channel TEXT REFERENCES channels (code),
  home_outlet_id    INTEGER REFERENCES outlets (id),
  note              TEXT,
  first_seen_at     TEXT NOT NULL,
  UNIQUE (merchant_id, contact_key)
);

CREATE INDEX idx_customers_merchant ON customers (merchant_id);

-- ---------------------------------------------------------------------------
-- Payment collection (Process 2)
-- ---------------------------------------------------------------------------

CREATE TABLE payment_links (
  id          INTEGER PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  mode        TEXT NOT NULL DEFAULT 'live' CHECK (mode IN ('live', 'test')),
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  description TEXT,
  amount      INTEGER CHECK (amount IS NULL OR amount > 0),
  -- Comma-separated channel kinds the customer may pay with: momo, card, bank.
  channels    TEXT NOT NULL DEFAULT 'momo,card',
  outlet_id   INTEGER REFERENCES outlets (id),
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'expired')),
  expires_at  TEXT,
  created_by  INTEGER REFERENCES users (id),
  created_at  TEXT NOT NULL
);

CREATE TABLE incidents (
  id                 TEXT PRIMARY KEY,
  title              TEXT NOT NULL,
  channel            TEXT REFERENCES channels (code),
  partner_id         TEXT REFERENCES partners (id),
  level              INTEGER NOT NULL CHECK (level BETWEEN 1 AND 3),
  status             TEXT NOT NULL CHECK (status IN ('open', 'monitoring', 'resolved')),
  merchant_notice    TEXT,
  partner_ticket     TEXT,
  affected_merchants INTEGER NOT NULL DEFAULT 0,
  owner              TEXT NOT NULL,
  opened_at          TEXT NOT NULL,
  resolved_at        TEXT,
  lesson             TEXT
);

CREATE TABLE incident_updates (
  id          INTEGER PRIMARY KEY,
  incident_id TEXT NOT NULL REFERENCES incidents (id) ON DELETE CASCADE,
  body        TEXT NOT NULL,
  author      TEXT NOT NULL,
  source      TEXT NOT NULL DEFAULT 'nkabompay' CHECK (source IN ('nkabompay', 'partner', 'monitoring')),
  created_at  TEXT NOT NULL
);

CREATE TABLE transactions (
  id             INTEGER PRIMARY KEY,
  reference      TEXT NOT NULL UNIQUE,
  merchant_id    INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  mode           TEXT NOT NULL CHECK (mode IN ('live', 'test')),
  outlet_id      INTEGER REFERENCES outlets (id),
  counter_id     INTEGER REFERENCES counters (id),
  link_id        INTEGER REFERENCES payment_links (id),
  customer_id    INTEGER REFERENCES customers (id),
  channel        TEXT NOT NULL REFERENCES channels (code),
  source         TEXT NOT NULL CHECK (source IN ('qr', 'prompt', 'link', 'tap_to_pay', 'card_terminal', 'api')),
  payer_name     TEXT NOT NULL,
  payer_contact  TEXT NOT NULL,
  amount         INTEGER NOT NULL CHECK (amount > 0),
  fee            INTEGER NOT NULL DEFAULT 0 CHECK (fee >= 0),
  net            INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL CHECK (status IN ('pending', 'successful', 'failed', 'reversed')),
  failure_reason TEXT,
  psp_reference  TEXT,
  description    TEXT,
  incident_id    TEXT REFERENCES incidents (id),
  settlement_id  INTEGER REFERENCES settlements (id),
  created_at     TEXT NOT NULL,
  completed_at   TEXT,
  -- The team member who took the payment in the mobile app (prompt or Tap to Pay).
  taken_by       INTEGER REFERENCES users (id),
  -- One sale's QR code shown in the mobile app, so the till sees that customer's payment and no other.
  sale_token     TEXT
);

CREATE INDEX idx_transactions_merchant_time ON transactions (merchant_id, mode, created_at);
CREATE INDEX idx_transactions_status ON transactions (merchant_id, mode, status);
CREATE INDEX idx_transactions_customer ON transactions (customer_id);
CREATE INDEX idx_transactions_settlement ON transactions (settlement_id);
CREATE INDEX idx_transactions_created ON transactions (created_at);
CREATE INDEX idx_transactions_sale ON transactions (sale_token) WHERE sale_token IS NOT NULL;

-- Phones set up for Tap to Pay: one per person per phone, with that person's staff PIN.
CREATE TABLE tap_devices (
  id           INTEGER PRIMARY KEY,
  merchant_id  INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  counter_id   INTEGER NOT NULL REFERENCES counters (id),
  -- A random id the phone keeps; a phone set up again gets a new row.
  device_key   TEXT NOT NULL,
  label        TEXT NOT NULL,
  pin_hash     TEXT NOT NULL,
  pin_salt     TEXT NOT NULL,
  failed_pins  INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'locked', 'removed')),
  enabled_at   TEXT NOT NULL,
  unlocked_at  TEXT,
  last_sale_at TEXT
);
CREATE UNIQUE INDEX idx_tap_devices_key ON tap_devices (device_key) WHERE status <> 'removed';

CREATE TABLE refunds (
  id             INTEGER PRIMARY KEY,
  reference      TEXT NOT NULL UNIQUE,
  transaction_id INTEGER NOT NULL REFERENCES transactions (id) ON DELETE CASCADE,
  merchant_id    INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  amount         INTEGER NOT NULL CHECK (amount > 0),
  reason         TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('awaiting_approval', 'with_partner', 'processed', 'declined')),
  requested_by   TEXT NOT NULL,
  -- Who asked and who decided, by user, so the approver is never the requester.
  requested_by_user INTEGER REFERENCES users (id),
  approved_by    TEXT,
  approved_by_user  INTEGER REFERENCES users (id),
  approved_at    TEXT,
  decline_note   TEXT,
  case_id        INTEGER REFERENCES cases (id),
  settlement_id  INTEGER REFERENCES settlements (id),
  created_at     TEXT NOT NULL,
  processed_at   TEXT
);

CREATE INDEX idx_refunds_transaction ON refunds (transaction_id);

-- ---------------------------------------------------------------------------
-- Settlement and reconciliation (Process 3)
-- ---------------------------------------------------------------------------

CREATE TABLE settlements (
  id                    INTEGER PRIMARY KEY,
  reference             TEXT NOT NULL,
  merchant_id           INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  period_start          TEXT NOT NULL,
  period_end            TEXT NOT NULL,
  txn_count             INTEGER NOT NULL,
  gross                 INTEGER NOT NULL,
  fees                  INTEGER NOT NULL,
  refunds               INTEGER NOT NULL DEFAULT 0,
  net                   INTEGER NOT NULL,
  status                TEXT NOT NULL CHECK (status IN ('scheduled', 'paid', 'under_review', 'bounced')),
  reconciliation        TEXT NOT NULL DEFAULT 'pending' CHECK (reconciliation IN ('pending', 'matched', 'differences')),
  settlement_account_id INTEGER REFERENCES settlement_accounts (id),
  due_at                TEXT NOT NULL,
  paid_at               TEXT,
  bank_reference        TEXT,
  created_at            TEXT NOT NULL,
  UNIQUE (merchant_id, reference)
);

CREATE INDEX idx_settlements_merchant ON settlements (merchant_id, period_end);

CREATE TABLE settlement_differences (
  id                    INTEGER PRIMARY KEY,
  settlement_id         INTEGER NOT NULL REFERENCES settlements (id) ON DELETE CASCADE,
  kind                  TEXT NOT NULL CHECK (kind IN ('missing_from_bank_file', 'fee_charged_twice', 'payout_bounced', 'refund_deducted_twice', 'not_in_our_records')),
  transaction_reference TEXT,
  amount                INTEGER NOT NULL,
  description           TEXT NOT NULL,
  status                TEXT NOT NULL DEFAULT 'checking' CHECK (status IN ('checking', 'resolved')),
  case_id               INTEGER REFERENCES cases (id),
  owner                 TEXT,
  found_at              TEXT NOT NULL,
  raised_at             TEXT,
  resolved_at           TEXT,
  resolution            TEXT
);

-- ---------------------------------------------------------------------------
-- Support and disputes (Process 4)
-- ---------------------------------------------------------------------------

CREATE TABLE cases (
  id                INTEGER PRIMARY KEY,
  reference         TEXT NOT NULL UNIQUE,
  merchant_id       INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  topic             TEXT NOT NULL CHECK (topic IN ('payment', 'settlement', 'dispute', 'tools', 'account')),
  subject           TEXT NOT NULL,
  description       TEXT,
  status            TEXT NOT NULL CHECK (status IN ('new', 'in_progress', 'with_partner', 'waiting_on_merchant', 'resolved', 'closed')),
  priority          TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  owner_party       TEXT NOT NULL,
  assignee          TEXT,
  raised_by         TEXT NOT NULL,
  -- The team member who opened the case, when it was opened from the dashboard.
  raised_by_user    INTEGER REFERENCES users (id),
  transaction_id    INTEGER REFERENCES transactions (id),
  settlement_id     INTEGER REFERENCES settlements (id),
  incident_id       TEXT REFERENCES incidents (id),
  partner_reference TEXT,
  due_at            TEXT,
  rating            INTEGER CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  root_cause        TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  resolved_at       TEXT
);

CREATE INDEX idx_cases_merchant ON cases (merchant_id, status);

CREATE TABLE case_messages (
  id          INTEGER PRIMARY KEY,
  case_id     INTEGER NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('merchant', 'staff', 'partner', 'system')),
  author_name TEXT NOT NULL,
  body        TEXT NOT NULL,
  internal    INTEGER NOT NULL DEFAULT 0 CHECK (internal IN (0, 1)),
  created_at  TEXT NOT NULL
);

CREATE INDEX idx_case_messages_case ON case_messages (case_id, created_at);

-- Files sent with a reply or as dispute evidence. The demo keeps the name and
-- size; the real platform stores the file with the PSP partner's case.
CREATE TABLE case_attachments (
  id           INTEGER PRIMARY KEY,
  case_id      INTEGER NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
  message_id   INTEGER REFERENCES case_messages (id) ON DELETE CASCADE,
  file_name    TEXT NOT NULL,
  file_size    INTEGER NOT NULL CHECK (file_size > 0),
  content_type TEXT NOT NULL,
  uploaded_by  TEXT NOT NULL,
  uploaded_at  TEXT NOT NULL
);

CREATE INDEX idx_case_attachments_case ON case_attachments (case_id);

CREATE TABLE disputes (
  id             INTEGER PRIMARY KEY,
  transaction_id INTEGER NOT NULL REFERENCES transactions (id) ON DELETE CASCADE,
  merchant_id    INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  case_id        INTEGER NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
  reason         TEXT NOT NULL,
  amount         INTEGER NOT NULL CHECK (amount > 0),
  status         TEXT NOT NULL CHECK (status IN ('evidence_needed', 'with_partner', 'won', 'lost', 'accepted')),
  respond_by     TEXT NOT NULL,
  evidence       TEXT,
  evidence_at    TEXT,
  created_at     TEXT NOT NULL,
  decided_at     TEXT
);

-- ---------------------------------------------------------------------------
-- Developers
-- ---------------------------------------------------------------------------

CREATE TABLE api_keys (
  id           INTEGER PRIMARY KEY,
  merchant_id  INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  mode         TEXT NOT NULL CHECK (mode IN ('live', 'test')),
  public_key   TEXT NOT NULL,
  secret_key   TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rolled')),
  -- Who issued the key, by name; "NkabomPay" for keys issued at sign up or approval.
  created_by   TEXT NOT NULL DEFAULT 'NkabomPay',
  created_at   TEXT NOT NULL,
  last_used_at TEXT,
  rolled_at    TEXT
);

CREATE INDEX idx_api_keys_merchant ON api_keys (merchant_id, mode, status);

CREATE TABLE webhook_endpoints (
  id             INTEGER PRIMARY KEY,
  merchant_id    INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  mode           TEXT NOT NULL CHECK (mode IN ('live', 'test')),
  url            TEXT NOT NULL,
  label          TEXT NOT NULL,
  events         TEXT NOT NULL,
  signing_secret TEXT NOT NULL,
  -- How the server has been answering. A paused endpoint keeps its last answer.
  status         TEXT NOT NULL DEFAULT 'healthy' CHECK (status IN ('healthy', 'failing', 'retrying')),
  paused_at      TEXT,
  paused_reason  TEXT,
  created_by     TEXT NOT NULL DEFAULT 'NkabomPay',
  created_at     TEXT NOT NULL
);

CREATE TABLE webhook_deliveries (
  id              INTEGER PRIMARY KEY,
  endpoint_id     INTEGER NOT NULL REFERENCES webhook_endpoints (id) ON DELETE CASCADE,
  event_type      TEXT NOT NULL,
  reference       TEXT NOT NULL,
  http_status     INTEGER NOT NULL,
  attempt         INTEGER NOT NULL DEFAULT 1,
  is_test         INTEGER NOT NULL DEFAULT 0 CHECK (is_test IN (0, 1)),
  created_at      TEXT NOT NULL,
  -- When the latest try was made; each try is signed with its own time.
  attempted_at    TEXT,
  next_attempt_at TEXT
);

CREATE INDEX idx_deliveries_endpoint ON webhook_deliveries (endpoint_id, created_at);

CREATE TABLE api_requests (
  id          INTEGER PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  mode        TEXT NOT NULL CHECK (mode IN ('live', 'test')),
  method      TEXT NOT NULL,
  path        TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  summary     TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);

CREATE INDEX idx_api_requests_merchant ON api_requests (merchant_id, mode, created_at);

CREATE TABLE integration_projects (
  id          INTEGER PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  partner     TEXT NOT NULL,
  status      TEXT NOT NULL,
  note        TEXT,
  updated_at  TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Reports, notifications, governance and audit
-- ---------------------------------------------------------------------------

CREATE TABLE report_schedules (
  id          INTEGER PRIMARY KEY,
  merchant_id INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  template    TEXT NOT NULL,
  frequency   TEXT NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  -- Who it goes to, as shown on screen, and the addresses it is emailed to.
  recipients  TEXT NOT NULL,
  recipient_emails TEXT NOT NULL DEFAULT '',
  format      TEXT NOT NULL DEFAULT 'csv' CHECK (format IN ('csv', 'pdf', 'xlsx')),
  outlet_id   INTEGER REFERENCES outlets (id),
  next_run_at TEXT NOT NULL,
  last_run_at TEXT,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_by  TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE report_exports (
  id           INTEGER PRIMARY KEY,
  merchant_id  INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  mode         TEXT NOT NULL DEFAULT 'live' CHECK (mode IN ('live', 'test')),
  template     TEXT NOT NULL,
  name         TEXT NOT NULL,
  format       TEXT NOT NULL CHECK (format IN ('csv', 'pdf', 'xlsx')),
  period_start TEXT,
  period_end   TEXT,
  outlet_id    INTEGER REFERENCES outlets (id),
  row_count    INTEGER NOT NULL,
  -- Printed pages, for PDF exports only.
  pages        INTEGER,
  created_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE notifications (
  id          INTEGER PRIMARY KEY,
  merchant_id INTEGER REFERENCES merchants (id) ON DELETE CASCADE,
  audience    TEXT NOT NULL DEFAULT 'merchant' CHECK (audience IN ('merchant', 'staff')),
  kind        TEXT NOT NULL CHECK (kind IN ('info', 'success', 'warning', 'danger')),
  title       TEXT NOT NULL,
  body        TEXT,
  link        TEXT,
  created_at  TEXT NOT NULL,
  read_at     TEXT
);

CREATE INDEX idx_notifications_merchant ON notifications (merchant_id, created_at);

CREATE TABLE management_decisions (
  id          INTEGER PRIMARY KEY,
  issue       TEXT NOT NULL,
  process     TEXT NOT NULL,
  -- The core process (1 to 5) and step it holds up, when it belongs to one.
  process_no  INTEGER CHECK (process_no IS NULL OR process_no BETWEEN 1 AND 5),
  step        INTEGER,
  link        TEXT NOT NULL,
  why         TEXT NOT NULL,
  options     TEXT NOT NULL,
  -- Who decides, and by when, in plain words.
  decider     TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'decided')),
  decision    TEXT,
  decided_by  TEXT,
  created_at  TEXT NOT NULL,
  decided_at  TEXT
);

-- Sensitive changes that a second owner must approve: settlement account and team changes.
CREATE TABLE approval_requests (
  id                INTEGER PRIMARY KEY,
  merchant_id       INTEGER NOT NULL REFERENCES merchants (id) ON DELETE CASCADE,
  kind              TEXT NOT NULL CHECK (kind IN ('settlement_account', 'invite_member', 'change_role', 'remove_member', 'roll_live_keys')),
  summary           TEXT NOT NULL,
  -- The settlement account, membership or API key the request is about.
  subject_id        INTEGER NOT NULL,
  -- JSON with the requested change, read by the code that applies it.
  payload           TEXT NOT NULL DEFAULT '{}',
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'cancelled')),
  requested_by      INTEGER NOT NULL REFERENCES users (id),
  requested_by_name TEXT NOT NULL,
  decided_by        INTEGER REFERENCES users (id),
  decided_by_name   TEXT,
  decision_note     TEXT,
  created_at        TEXT NOT NULL,
  decided_at        TEXT
);

CREATE INDEX idx_approvals_merchant ON approval_requests (merchant_id, status);

CREATE TABLE audit_log (
  id          INTEGER PRIMARY KEY,
  actor       TEXT NOT NULL,
  merchant_id INTEGER REFERENCES merchants (id) ON DELETE CASCADE,
  action      TEXT NOT NULL,
  detail      TEXT,
  created_at  TEXT NOT NULL
);

CREATE INDEX idx_audit_time ON audit_log (created_at);
