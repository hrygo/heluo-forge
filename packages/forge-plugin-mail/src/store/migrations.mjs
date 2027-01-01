/**
 * Stage 1 unified SQLite schema (`schema_version = 1`) for `@heluo/forge-plugin-mail`.
 *
 * Exact contract from `CORP-DSH-DESIGN-040H §6` and `CORP-DSH-DESIGN-040I`:
 * - 16 `STRICT` tables
 * - 9 indexes (1 partial unique index + 8 secondary indexes)
 * - Composite `(account_id, ...)` foreign keys with uniform `ON DELETE RESTRICT`
 * - `json_valid(...) = 1` checks on every JSON column
 */

export const SCHEMA_VERSION = 14;

export const SCHEMA_V2_COLUMNS = Object.freeze(['has_attachment', 'attachments_json']);

export const STAGE1_TABLES = Object.freeze([
  'mail_meta',
  'account_binding',
  'mail_settings',
  'mail_folder',
  'mail_message',
  'mail_draft',
  'mail_draft_revision',
  'mail_protected_policy',
  'mail_dlp_eval',
  'mail_send_confirmation',
  'mail_send_job',
  'mail_send_attempt',
  'mail_sent_evidence',
  'mail_oab_contact',
  'mail_contact_binding',
  'mail_audit_event',
]);

export const STAGE3_TABLES = Object.freeze([
  'mail_triage',
  'mail_todo',
  'mail_knowledge_card',
  'mail_priority_rule',
  'mail_priority_history_receipt',
]);

export const STAGE2_4_TABLES = Object.freeze([
  'mail_daily_report',
  'mail_daily_report_email',
  'mail_commitment',
  'mail_commitment_receipt',
]);

export const STAGE5_TABLES = Object.freeze([
  'mail_recall_request',
  'mail_template',
]);

export const STAGE7_TABLES = Object.freeze([
  'mail_draft_attachment',
]);

export const STAGE8_TABLES = Object.freeze([
  'mail_attachment_cache',
]);

export const STAGE10_TABLES = Object.freeze([
  'mail_knowledge_revision',
]);

export const STAGE12_TABLES = Object.freeze([
  'mail_daily_schedule',
]);

export const STAGE13_TABLES = Object.freeze([
  'mail_workspace_binding',
  'mail_message_session',
]);

/** Reverse-topological purge order for deleting one account's local data (audit kept separately). */
export const ACCOUNT_PURGE_ORDER = Object.freeze([
  'mail_message_session',
  'mail_workspace_binding',
  'mail_recall_request',
  'mail_template',
  'mail_commitment_receipt',
  'mail_commitment',
  'mail_daily_report_email',
  'mail_daily_report',
  'mail_daily_schedule',
  'mail_triage',
  'mail_todo',
  'mail_knowledge_revision',
  'mail_knowledge_card',
  'mail_priority_rule',
  'mail_priority_history_receipt',
  'mail_sent_evidence',
  'mail_send_attempt',
  'mail_send_job',
  'mail_send_confirmation',
  'mail_dlp_eval',
  'mail_draft_revision',
  'mail_draft_attachment',
  'mail_draft',
  'mail_attachment_cache',
  'mail_message',
  'mail_folder',
  'mail_oab_contact',
  'mail_contact_binding',
  'mail_protected_policy',
  'mail_settings',
  'account_binding',
]);

export const SCHEMA_V1_DDL = `
CREATE TABLE IF NOT EXISTS mail_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS account_binding (
  account_id TEXT PRIMARY KEY,
  employee_scope TEXT NOT NULL,
  mailbox_email TEXT NOT NULL,
  bound_at TEXT NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0, 1)),
  unbound_at TEXT,
  UNIQUE(employee_scope, mailbox_email)
) STRICT;

CREATE TABLE IF NOT EXISTS mail_settings (
  account_id TEXT PRIMARY KEY REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  sync_interval_sec INTEGER NOT NULL DEFAULT 60 CHECK(sync_interval_sec BETWEEN 15 AND 3600),
  oab_sync_interval_sec INTEGER NOT NULL DEFAULT 21600 CHECK(oab_sync_interval_sec BETWEEN 3600 AND 86400),
  undo_delay_ms INTEGER NOT NULL DEFAULT 4500 CHECK(undo_delay_ms BETWEEN 0 AND 10000),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS mail_folder (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  folder_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('inbox', 'sent', 'archive', 'spam', 'other', 'unknown')),
  unread_count INTEGER CHECK(unread_count IS NULL OR unread_count >= 0),
  sync_cursor TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, folder_id)
) STRICT;

CREATE TABLE IF NOT EXISTS mail_message (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  message_id TEXT NOT NULL,
  ingest_seq INTEGER NOT NULL CHECK(ingest_seq >= 1),
  server_mid TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  thread_id TEXT,
  direction TEXT NOT NULL DEFAULT 'inbound' CHECK(direction IN ('inbound', 'outbound')),
  is_read INTEGER NOT NULL DEFAULT 0 CHECK(is_read IN (0, 1)),
  spam_state TEXT NOT NULL CHECK(spam_state IN ('clean', 'spam', 'unknown')),
  spam_source TEXT NOT NULL CHECK(spam_source IN ('folder_role', 'server_classifier', 'none')),
  spam_rule_version TEXT NOT NULL,
  from_name TEXT,
  from_addr TEXT,
  to_json TEXT NOT NULL CHECK(json_valid(to_json) = 1),
  cc_json TEXT NOT NULL CHECK(json_valid(cc_json) = 1),
  subject TEXT NOT NULL,
  sent_at TEXT,
  received_at TEXT NOT NULL,
  snippet TEXT NOT NULL DEFAULT '',
  body_text TEXT,
  body_html_sanitized TEXT,
  raw_headers_whitelist_json TEXT NOT NULL CHECK(json_valid(raw_headers_whitelist_json) = 1),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, message_id),
  UNIQUE(account_id, ingest_seq),
  UNIQUE(account_id, server_mid),
  FOREIGN KEY(account_id, folder_id) REFERENCES mail_folder(account_id, folder_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_draft (
  draft_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  state TEXT NOT NULL CHECK(state IN ('active', 'cancelled')),
  kind TEXT NOT NULL CHECK(kind IN ('new', 'reply', 'reply_all', 'forward')),
  source_message_id TEXT,
  from_addr TEXT NOT NULL,
  to_json TEXT NOT NULL CHECK(json_valid(to_json) = 1),
  cc_json TEXT NOT NULL CHECK(json_valid(cc_json) = 1),
  bcc_json TEXT NOT NULL CHECK(json_valid(bcc_json) = 1),
  subject TEXT NOT NULL,
  text_body TEXT NOT NULL,
  thread_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(thread_json) = 1),
  draft_digest TEXT NOT NULL CHECK(draft_digest GLOB 'sha256:*'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, draft_id)
) STRICT;

CREATE TABLE IF NOT EXISTS mail_draft_revision (
  account_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  digest TEXT NOT NULL CHECK(digest GLOB 'sha256:*'),
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json) = 1),
  created_at TEXT NOT NULL,
  PRIMARY KEY(account_id, draft_id, revision),
  FOREIGN KEY(account_id, draft_id) REFERENCES mail_draft(account_id, draft_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_protected_policy (
  account_id TEXT PRIMARY KEY REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK(status IN ('ready')),
  version INTEGER NOT NULL CHECK(version >= 1),
  recipients_json TEXT NOT NULL CHECK(json_valid(recipients_json) = 1),
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS mail_dlp_eval (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL CHECK(digest GLOB 'sha256:*'),
  rule_set_version TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('pass', 'block', 'confirm_required', 'unavailable')),
  hit_codes_json TEXT NOT NULL CHECK(json_valid(hit_codes_json) = 1),
  created_at TEXT NOT NULL,
  FOREIGN KEY(account_id, draft_id, revision)
    REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_send_confirmation (
  confirmation_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  digest TEXT NOT NULL CHECK(digest GLOB 'sha256:*'),
  protected_version INTEGER NOT NULL,
  rule_set_version TEXT NOT NULL,
  challenges_json TEXT NOT NULL CHECK(json_valid(challenges_json) = 1),
  state TEXT NOT NULL CHECK(state IN ('valid', 'consumed', 'expired', 'cancelled')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(account_id, confirmation_id),
  FOREIGN KEY(account_id, draft_id, revision)
    REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_send_job (
  job_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  confirmation_id TEXT UNIQUE,
  idempotency_key TEXT NOT NULL,
  digest TEXT NOT NULL CHECK(digest GLOB 'sha256:*'),
  rule_set_version TEXT NOT NULL,
  protected_version INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN (
    'pending_undo', 'ready', 'cancelled', 'expired_unsent',
    'sending', 'failed_known', 'sent', 'sent_unknown'
  )),
  cancel_before TEXT,
  dispatch_before TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  error_code TEXT,
  sent_at TEXT,
  reconcile_checked_at TEXT,
  UNIQUE(account_id, idempotency_key),
  UNIQUE(account_id, job_id),
  FOREIGN KEY(account_id, draft_id, revision)
    REFERENCES mail_draft_revision(account_id, draft_id, revision) ON DELETE RESTRICT,
  FOREIGN KEY(account_id, confirmation_id)
    REFERENCES mail_send_confirmation(account_id, confirmation_id) ON DELETE RESTRICT
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS mail_one_effective_job_per_draft
  ON mail_send_job(account_id, draft_id)
  WHERE state IN ('pending_undo', 'ready', 'sending', 'sent', 'failed_known', 'sent_unknown');

CREATE TABLE IF NOT EXISTS mail_send_attempt (
  account_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  attempt_no INTEGER NOT NULL CHECK(attempt_no = 1),
  claimed_at TEXT NOT NULL,
  claim_token TEXT NOT NULL UNIQUE,
  attempt_correlation_id TEXT NOT NULL UNIQUE,
  outcome TEXT NOT NULL CHECK(outcome IN ('in_flight', 'accepted', 'rejected_known', 'unknown')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, job_id),
  FOREIGN KEY(account_id, job_id) REFERENCES mail_send_job(account_id, job_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_sent_evidence (
  account_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('server_ack', 'sent_lookup')),
  server_message_id TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  PRIMARY KEY(account_id, job_id),
  UNIQUE(account_id, job_id, server_message_id),
  FOREIGN KEY(account_id, job_id) REFERENCES mail_send_job(account_id, job_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_oab_contact (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  duty TEXT NOT NULL DEFAULT '',
  dept TEXT NOT NULL DEFAULT '',
  org_order INTEGER NOT NULL DEFAULT 0,
  oab_id TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, email)
) STRICT;

CREATE TABLE IF NOT EXISTS mail_contact_binding (
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  normalized_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, normalized_name)
) STRICT;

CREATE TABLE IF NOT EXISTS mail_audit_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  account_id TEXT NOT NULL,
  actor_event TEXT NOT NULL,
  action TEXT NOT NULL,
  outcome TEXT NOT NULL,
  code TEXT,
  job_id TEXT,
  draft_id TEXT,
  digest TEXT,
  count INTEGER,
  rule_set_version TEXT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_mail_message_folder_recv ON mail_message(account_id, folder_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_mail_message_spam_dir ON mail_message(account_id, spam_state, direction, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_mail_message_thread ON mail_message(account_id, thread_id, received_at ASC);
CREATE INDEX IF NOT EXISTS idx_mail_message_ingest ON mail_message(account_id, ingest_seq ASC);
CREATE INDEX IF NOT EXISTS idx_mail_draft_acct_state ON mail_draft(account_id, state, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_mail_send_job_acct_state ON mail_send_job(account_id, state, cancel_before);
CREATE INDEX IF NOT EXISTS idx_mail_contact_binding_email ON mail_contact_binding(account_id, email);
CREATE INDEX IF NOT EXISTS idx_mail_audit_acct_at ON mail_audit_event(account_id, at DESC);
`;

/**
 * Forward idempotent migration v1 -> v2: adds read-only attachment metadata
 * columns to `mail_message` without recreating any of the 16 STRICT tables.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV1ToV2(db) {
  const existingCols = new Set(
    db.prepare('PRAGMA table_info(mail_message)').all().map((row) => String(row.name)),
  );
  if (!existingCols.has('has_attachment')) {
    db.exec('ALTER TABLE mail_message ADD COLUMN has_attachment INTEGER NOT NULL DEFAULT 0 CHECK(has_attachment IN (0, 1))');
  }
  if (!existingCols.has('attachments_json')) {
    db.exec("ALTER TABLE mail_message ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(attachments_json) = 1)");
  }
}

export const SCHEMA_V3_DDL = `
CREATE TABLE IF NOT EXISTS mail_triage (
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'P2' CHECK(priority IN ('P0', 'P1', 'P2')),
  priority_source TEXT NOT NULL DEFAULT 'system_default',
  priority_rule_id TEXT,
  triage_state TEXT NOT NULL DEFAULT 'open' CHECK(triage_state IN ('open', 'done', 'snoozed', 'archived')),
  previous_state TEXT CHECK(previous_state IS NULL OR previous_state IN ('open', 'done', 'snoozed', 'archived')),
  snooze_until TEXT,
  undo_expires_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, message_id),
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_todo (
  todo_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  message_id TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'done', 'dismissed')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('high', 'normal', 'low')),
  due_date TEXT,
  provenance TEXT NOT NULL DEFAULT 'manual' CHECK(provenance IN ('manual', 'ai_assisted', 'briefing')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, todo_id),
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_knowledge_card (
  card_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK(kind IN ('fact', 'decision', 'contact_note', 'process', 'summary')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json) = 1),
  source_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'confirmed', 'archived')),
  provenance TEXT NOT NULL DEFAULT 'manual' CHECK(provenance IN ('manual', 'ai_assisted')),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, card_id),
  FOREIGN KEY(account_id, source_message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_priority_rule (
  rule_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  mode TEXT NOT NULL CHECK(mode IN ('fixed', 'watch')),
  target_priority TEXT NOT NULL CHECK(target_priority IN ('P0', 'P1', 'P2')),
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  match_json TEXT NOT NULL CHECK(json_valid(match_json) = 1),
  label TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, rule_id)
) STRICT;

CREATE TABLE IF NOT EXISTS mail_priority_history_receipt (
  receipt_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  evaluated_count INTEGER NOT NULL CHECK(evaluated_count >= 0),
  changed_count INTEGER NOT NULL CHECK(changed_count >= 0),
  rule_snapshot_hash TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS idx_mail_triage_acct_state_prio ON mail_triage(account_id, triage_state, priority);
CREATE INDEX IF NOT EXISTS idx_mail_todo_acct_status_due ON mail_todo(account_id, status, due_date);
CREATE INDEX IF NOT EXISTS idx_mail_knowledge_acct_status ON mail_knowledge_card(account_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_mail_priority_rule_acct_ord ON mail_priority_rule(account_id, mode, ordinal ASC);
`;

/**
 * Forward idempotent migration v2 -> v3: adds Stage 3 STRICT tables for triage,
 * todos, knowledge cards, priority rules, and recalculation receipts.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV2ToV3(db) {
  db.exec(SCHEMA_V3_DDL);
}

export const SCHEMA_V4_DDL = `
CREATE TABLE IF NOT EXISTS mail_daily_report (
  run_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  report_date TEXT NOT NULL,
  batch_seq INTEGER NOT NULL CHECK(batch_seq >= 1),
  status TEXT NOT NULL CHECK(status IN ('ready', 'empty', 'failed')),
  cursor_start_seq INTEGER CHECK(cursor_start_seq IS NULL OR cursor_start_seq >= 0),
  cursor_end_seq INTEGER CHECK(cursor_end_seq IS NULL OR cursor_end_seq >= 0),
  report_hash TEXT NOT NULL,
  headline TEXT NOT NULL DEFAULT '',
  counts_json TEXT NOT NULL CHECK(json_valid(counts_json) = 1),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json) = 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, run_id),
  UNIQUE(account_id, report_date, batch_seq)
) STRICT;

CREATE TABLE IF NOT EXISTS mail_daily_report_email (
  run_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  level TEXT NOT NULL CHECK(level IN ('P0', 'P1', 'P2')),
  has_risk INTEGER NOT NULL DEFAULT 0 CHECK(has_risk IN (0, 1)),
  has_gap INTEGER NOT NULL DEFAULT 0 CHECK(has_gap IN (0, 1)),
  summary_json TEXT NOT NULL CHECK(json_valid(summary_json) = 1),
  PRIMARY KEY(account_id, run_id, message_id),
  FOREIGN KEY(account_id, run_id) REFERENCES mail_daily_report(account_id, run_id) ON DELETE RESTRICT,
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_commitment (
  commitment_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  source_message_id TEXT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting' CHECK(status IN ('active', 'waiting', 'completed', 'cancelled')),
  deadline_date TEXT,
  next_follow_up_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, commitment_id),
  FOREIGN KEY(account_id, source_message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_commitment_receipt (
  receipt_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  commitment_id TEXT NOT NULL,
  recipient_email TEXT NOT NULL,
  recipient_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'pending_confirmation', 'confirmed', 'waived')),
  receipt_message_id TEXT,
  matched_by TEXT NOT NULL DEFAULT 'manual' CHECK(matched_by IN ('manual', 'direct_reply', 'delegate_cc', 'references_thread')),
  note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, commitment_id, recipient_email),
  FOREIGN KEY(account_id, commitment_id) REFERENCES mail_commitment(account_id, commitment_id) ON DELETE RESTRICT,
  FOREIGN KEY(account_id, receipt_message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_mail_daily_report_acct_date ON mail_daily_report(account_id, report_date DESC, batch_seq DESC);
CREATE INDEX IF NOT EXISTS idx_mail_daily_report_email_msg ON mail_daily_report_email(account_id, message_id);
CREATE INDEX IF NOT EXISTS idx_mail_commitment_acct_status_due ON mail_commitment(account_id, status, deadline_date);
CREATE INDEX IF NOT EXISTS idx_mail_commitment_receipt_commit ON mail_commitment_receipt(account_id, commitment_id, status);
`;

/**
 * Forward idempotent migration v3 -> v4: adds Stage 2/4 STRICT tables for
 * persisted daily briefings and outbound commitment receipt tracking, plus
 * additive columns on `mail_settings` (signature, local internal domains) and
 * `mail_todo` (3-view lifecycle bucket, waiting_on, planned_for, snoozed_until).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV3ToV4(db) {
  db.exec(SCHEMA_V4_DDL);

  const settingsCols = new Set(db.prepare('PRAGMA table_info(mail_settings)').all().map((c) => c.name));
  if (!settingsCols.has('signature_text')) {
    db.exec("ALTER TABLE mail_settings ADD COLUMN signature_text TEXT NOT NULL DEFAULT ''");
  }
  if (!settingsCols.has('internal_domains_json')) {
    db.exec("ALTER TABLE mail_settings ADD COLUMN internal_domains_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(internal_domains_json) = 1)");
  }

  const todoCols = new Set(db.prepare('PRAGMA table_info(mail_todo)').all().map((c) => c.name));
  if (!todoCols.has('lifecycle_bucket')) {
    db.exec("ALTER TABLE mail_todo ADD COLUMN lifecycle_bucket TEXT NOT NULL DEFAULT 'active' CHECK(lifecycle_bucket IN ('active', 'waiting'))");
  }
  if (!todoCols.has('waiting_on')) {
    db.exec("ALTER TABLE mail_todo ADD COLUMN waiting_on TEXT NOT NULL DEFAULT ''");
  }
  if (!todoCols.has('waiting_since')) {
    db.exec('ALTER TABLE mail_todo ADD COLUMN waiting_since TEXT');
  }
  if (!todoCols.has('planned_for')) {
    db.exec('ALTER TABLE mail_todo ADD COLUMN planned_for TEXT');
  }
  if (!todoCols.has('snoozed_until')) {
    db.exec('ALTER TABLE mail_todo ADD COLUMN snoozed_until TEXT');
  }
}

/**
 * Forward idempotent migration v4 -> v5: adds STRICT tables for post-send
 * recall approval requests and user-defined plain-text templates.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export const SCHEMA_V5_DDL = `
CREATE TABLE IF NOT EXISTS mail_recall_request (
  recall_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  message_id TEXT NOT NULL,
  server_mid TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending_approval', 'cancelled', 'recalled', 'failed_known', 'recall_unverified')),
  recipients_result_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(recipients_result_json) = 1),
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, recall_id),
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE TABLE IF NOT EXISTS mail_template (
  template_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'custom' CHECK(category IN ('office', 'notice', 'minutes', 'business', 'custom')),
  subject_prefix TEXT NOT NULL DEFAULT '',
  body_template TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(account_id, template_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_mail_recall_acct_msg ON mail_recall_request(account_id, message_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_mail_template_acct_updated ON mail_template(account_id, updated_at DESC);
`;

export function migrateV4ToV5(db) {
  db.exec(SCHEMA_V5_DDL);
}

/**
 * Forward idempotent migration v5 -> v6: adds folder total message count and
 * per-account trusted external-image sender list.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV5ToV6(db) {
  const folderCols = new Set(db.prepare('PRAGMA table_info(mail_folder)').all().map((c) => String(c.name)));
  if (!folderCols.has('total_count')) {
    db.exec('ALTER TABLE mail_folder ADD COLUMN total_count INTEGER CHECK(total_count IS NULL OR total_count >= 0)');
  }
  if (!folderCols.has('depth')) {
    db.exec('ALTER TABLE mail_folder ADD COLUMN depth INTEGER NOT NULL DEFAULT 0 CHECK(depth >= 0 AND depth <= 8)');
  }
  if (!folderCols.has('sort_order')) {
    db.exec('ALTER TABLE mail_folder ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0 CHECK(sort_order >= 0)');
  }
  const settingsCols = new Set(db.prepare('PRAGMA table_info(mail_settings)').all().map((c) => String(c.name)));
  if (!settingsCols.has('trusted_image_senders_json')) {
    db.exec("ALTER TABLE mail_settings ADD COLUMN trusted_image_senders_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(trusted_image_senders_json) = 1)");
  }
}

export const SCHEMA_V7_DDL = `
CREATE TABLE IF NOT EXISTS mail_draft_attachment (
  attachment_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  draft_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK(byte_size >= 0 AND byte_size <= 26214400),
  sha256 TEXT NOT NULL CHECK(sha256 GLOB 'sha256:*'),
  source_kind TEXT NOT NULL CHECK(source_kind IN ('upload', 'forward_source')),
  source_message_id TEXT,
  source_attachment_id TEXT,
  content_blob BLOB NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(account_id, attachment_id),
  FOREIGN KEY(account_id, draft_id) REFERENCES mail_draft(account_id, draft_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_mail_draft_att_acct_draft
  ON mail_draft_attachment(account_id, draft_id, created_at ASC);
`;

/**
 * Forward idempotent migration v6 -> v7: adds optional HTML compose body column
 * on `mail_draft` and account-scoped `mail_draft_attachment` STRICT table.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV6ToV7(db) {
  const draftCols = new Set(db.prepare('PRAGMA table_info(mail_draft)').all().map((c) => String(c.name)));
  if (!draftCols.has('html_body')) {
    db.exec('ALTER TABLE mail_draft ADD COLUMN html_body TEXT');
  }
  db.exec(SCHEMA_V7_DDL);
}

export const SCHEMA_V8_DDL = `
CREATE TABLE IF NOT EXISTS mail_attachment_cache (
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('attachment', 'inline', 'trs')),
  file_name TEXT NOT NULL,
  declared_mime TEXT NOT NULL,
  declared_size INTEGER NOT NULL CHECK(declared_size >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'downloading', 'ready', 'failed')),
  rel_path TEXT,
  sha256 TEXT CHECK(sha256 IS NULL OR sha256 GLOB 'sha256:*'),
  sniffed_mime TEXT,
  byte_size INTEGER CHECK(byte_size IS NULL OR byte_size >= 0),
  received_bytes INTEGER NOT NULL DEFAULT 0 CHECK(received_bytes >= 0),
  error_code TEXT,
  last_access_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, message_id, attachment_id),
  FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_mail_att_cache_acct_status
  ON mail_attachment_cache(account_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_mail_att_cache_acct_lru
  ON mail_attachment_cache(account_id, status, last_access_at ASC, updated_at ASC);
`;

/**
 * Forward idempotent migration v7 -> v8: adds `mail_attachment_cache` STRICT
 * table and `mail_settings.auto_download_max_bytes` (default 50 MB).
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV7ToV8(db) {
  db.exec(SCHEMA_V8_DDL);
  const settingsCols = new Set(db.prepare('PRAGMA table_info(mail_settings)').all().map((c) => String(c.name)));
  if (!settingsCols.has('auto_download_max_bytes')) {
    db.exec('ALTER TABLE mail_settings ADD COLUMN auto_download_max_bytes INTEGER NOT NULL DEFAULT 52428800 CHECK(auto_download_max_bytes BETWEEN 0 AND 2147483648)');
  }
}

/**
 * Forward idempotent migration v8 -> v9: adds `mail_message.remote_deleted_at`
 * to persist cloud-deleted status across restarts and protect orphan local-only
 * attachments from LRU eviction, plus a partial index for unhydrated clean rows.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV8ToV9(db) {
  const msgCols = new Set(db.prepare('PRAGMA table_info(mail_message)').all().map((c) => String(c.name)));
  if (!msgCols.has('remote_deleted_at')) {
    db.exec('ALTER TABLE mail_message ADD COLUMN remote_deleted_at TEXT');
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS idx_mail_message_unhydrated
       ON mail_message(account_id, received_at DESC, message_id ASC)
       WHERE spam_state = 'clean'
         AND body_html_sanitized IS NULL
         AND body_text IS NULL
         AND remote_deleted_at IS NULL
         AND server_mid != ''`,
  );
}

export const SCHEMA_V10_DDL = `
CREATE TABLE IF NOT EXISTS mail_knowledge_revision (
  account_id TEXT NOT NULL,
  card_id TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version >= 1),
  kind TEXT NOT NULL CHECK(kind IN ('fact', 'decision', 'contact_note', 'process', 'summary')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json) = 1),
  status TEXT NOT NULL CHECK(status IN ('draft', 'confirmed', 'archived')),
  change_action TEXT NOT NULL CHECK(change_action IN ('create', 'update', 'confirm', 'archive', 'restore', 'backfill')),
  created_at TEXT NOT NULL,
  PRIMARY KEY(account_id, card_id, version),
  FOREIGN KEY(account_id, card_id) REFERENCES mail_knowledge_card(account_id, card_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_mail_knowledge_rev_acct_card
  ON mail_knowledge_revision(account_id, card_id, version DESC);
`;

/**
 * Forward idempotent migration v9 -> v10: adds `mail_knowledge_revision` STRICT
 * table and backfills current snapshots for existing knowledge cards.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV9ToV10(db) {
  db.exec(SCHEMA_V10_DDL);
  db.exec(
    `INSERT OR IGNORE INTO mail_knowledge_revision (
       account_id, card_id, version, kind, title, summary, tags_json, status, change_action, created_at
     )
     SELECT account_id, card_id, version, kind, title, summary, tags_json, status, 'backfill', updated_at
     FROM mail_knowledge_card`,
  );
}

/**
 * Forward idempotent migration v10 -> v11: adds `substeps_json` JSON array column
 * to `mail_todo` for F9 checklist substeps.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV10ToV11(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(mail_todo)').all().map((c) => String(c.name)));
  if (!cols.has('substeps_json')) {
    db.exec("ALTER TABLE mail_todo ADD COLUMN substeps_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(substeps_json) = 1)");
  }
}

export const SCHEMA_V12_DDL = `
CREATE TABLE IF NOT EXISTS mail_daily_schedule (
  account_id TEXT PRIMARY KEY REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  schedule_id TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
`;

/**
 * Forward idempotent migration v11 -> v12: persists the verified host
 * `ctx.schedule` task identity owned by each account so lookup, updates, and
 * deletion never rely on matching a user-created same-title schedule.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV11ToV12(db) {
  db.exec(SCHEMA_V12_DDL);
}

export const SCHEMA_V13_DDL = `
CREATE TABLE IF NOT EXISTS mail_workspace_binding (
  account_id TEXT PRIMARY KEY REFERENCES account_binding(account_id) ON DELETE RESTRICT,
  workspace_id TEXT,
  default_directory TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('bound', 'deleted_by_user')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS mail_message_session (
  account_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  subject_snapshot TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY(account_id, message_id),
  FOREIGN KEY(account_id) REFERENCES account_binding(account_id) ON DELETE RESTRICT
) STRICT;

CREATE INDEX IF NOT EXISTS idx_mail_message_session_acct_updated
  ON mail_message_session(account_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_mail_message_session_acct_sid
  ON mail_message_session(account_id, session_id);
`;

/**
 * Forward idempotent migration v12 -> v13: adds `mail_workspace_binding` and
 * `mail_message_session` STRICT tables for default workspace binding and
 * email-to-session continuation, plus `mail_settings.embedded_chat_enabled`.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV12ToV13(db) {
  db.exec(SCHEMA_V13_DDL);
  const settingsCols = new Set(db.prepare('PRAGMA table_info(mail_settings)').all().map((c) => String(c.name)));
  if (!settingsCols.has('embedded_chat_enabled')) {
    db.exec('ALTER TABLE mail_settings ADD COLUMN embedded_chat_enabled INTEGER NOT NULL DEFAULT 1 CHECK(embedded_chat_enabled IN (0, 1))');
  }
}

/**
 * Forward idempotent migration v13 -> v14: widens `mail_recall_request.state`
 * CHECK constraint to include `'submitting'` so in-flight recalls cannot be
 * raced by `cancel` or re-attempted after a crash.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateV13ToV14(db) {
  const row = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'mail_recall_request'",
  ).get();
  if (!row || typeof row.sql !== 'string') return;
  if (row.sql.includes("'submitting'")) return;
  db.exec(`
    CREATE TABLE mail_recall_request_v14 (
      recall_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL REFERENCES account_binding(account_id) ON DELETE RESTRICT,
      message_id TEXT NOT NULL,
      server_mid TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('pending_approval', 'submitting', 'cancelled', 'recalled', 'failed_known', 'recall_unverified')),
      recipients_result_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(recipients_result_json) = 1),
      error_code TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(account_id, recall_id),
      FOREIGN KEY(account_id, message_id) REFERENCES mail_message(account_id, message_id) ON DELETE RESTRICT
    ) STRICT;
    INSERT INTO mail_recall_request_v14 (
      recall_id, account_id, message_id, server_mid, state,
      recipients_result_json, error_code, created_at, updated_at
    )
    SELECT recall_id, account_id, message_id, server_mid, state,
           recipients_result_json, error_code, created_at, updated_at
    FROM mail_recall_request;
    DROP TABLE mail_recall_request;
    ALTER TABLE mail_recall_request_v14 RENAME TO mail_recall_request;
    CREATE INDEX IF NOT EXISTS idx_mail_recall_acct_msg ON mail_recall_request(account_id, message_id, updated_at DESC);
  `);
}

/**
 * Lazily ensure optional FTS5 trigram virtual table. Falls back cleanly when
 * the SQLite build lacks FTS5 or the trigram tokenizer.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ available: boolean }}
 */
export function ensureFtsTable(db) {
  try {
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS mail_message_fts USING fts5(
         account_id UNINDEXED,
         message_id UNINDEXED,
         subject,
         from_name,
         from_addr,
         snippet,
         body_text,
         tokenize = 'trigram'
       )`,
    );
    return { available: true };
  } catch {
    return { available: false };
  }
}
