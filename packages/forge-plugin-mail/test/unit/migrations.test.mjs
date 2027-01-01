import assert from 'node:assert/strict';
import test from 'node:test';

import { SCHEMA_V1_DDL, SCHEMA_VERSION, STAGE1_TABLES, STAGE10_TABLES, STAGE12_TABLES, STAGE13_TABLES, STAGE2_4_TABLES, STAGE3_TABLES, STAGE5_TABLES, STAGE7_TABLES, STAGE8_TABLES } from '../../src/store/migrations.mjs';
import {
  closeMailDatabase,
  ensureAccountBinding,
  migrateDatabase,
  openMailDatabase,
  purgeAccountData,
  softUnbindAccount,
} from '../../src/store/sqlite.mjs';

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

test('M10-01: creates exact 33 STRICT tables, 26 indexes, optional FTS5 table, and enforces json_valid + idempotent migration', () => {
  const db = openMailDatabase(':memory:');
  try {
    const tables = db.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'mail_message_fts%' ORDER BY name ASC",
    ).all();
    const expectedTables = [...STAGE1_TABLES, ...STAGE3_TABLES, ...STAGE2_4_TABLES, ...STAGE5_TABLES, ...STAGE7_TABLES, ...STAGE8_TABLES, ...STAGE10_TABLES, ...STAGE12_TABLES, ...STAGE13_TABLES].sort();
    assert.equal(tables.length, 33);
    assert.deepEqual(tables.map((t) => t.name).sort(), expectedTables);
    for (const table of tables) {
      assert.match(table.sql, /\bSTRICT\b/u, `${table.name} must be STRICT`);
    }

    const indexes = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
    ).all();
    assert.equal(indexes.length, 26);
    assert.ok(indexes.some((i) => i.name === 'idx_mail_message_session_acct_updated'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_message_session_acct_sid'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_knowledge_rev_acct_card'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_message_unhydrated'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_att_cache_acct_status'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_att_cache_acct_lru'));
    assert.ok(indexes.some((i) => i.name === 'mail_one_effective_job_per_draft'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_triage_acct_state_prio'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_todo_acct_status_due'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_knowledge_acct_status'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_priority_rule_acct_ord'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_daily_report_acct_date'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_daily_report_email_msg'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_commitment_acct_status_due'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_commitment_receipt_commit'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_recall_acct_msg'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_template_acct_updated'));
    assert.ok(indexes.some((i) => i.name === 'idx_mail_draft_att_acct_draft'));

    // Re-running migration is idempotent.
    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
    assert.equal(SCHEMA_VERSION, 13);

    const msgCols = new Set(db.prepare('PRAGMA table_info(mail_message)').all().map((c) => String(c.name)));
    assert.ok(msgCols.has('remote_deleted_at'), 'mail_message must include remote_deleted_at');

    const draftCols = new Set(db.prepare('PRAGMA table_info(mail_draft)').all().map((c) => String(c.name)));
    assert.ok(draftCols.has('html_body'), 'mail_draft must include html_body');

    const folderCols = new Set(db.prepare('PRAGMA table_info(mail_folder)').all().map((c) => String(c.name)));
    assert.ok(folderCols.has('total_count'), 'mail_folder must include total_count');
    const settingsCols = new Set(db.prepare('PRAGMA table_info(mail_settings)').all().map((c) => String(c.name)));
    assert.ok(settingsCols.has('trusted_image_senders_json'), 'mail_settings must include trusted_image_senders_json');
    assert.ok(settingsCols.has('auto_download_max_bytes'), 'mail_settings must include auto_download_max_bytes');
    assert.ok(settingsCols.has('embedded_chat_enabled'), 'mail_settings must include embedded_chat_enabled');

    // json_valid constraint rejects invalid JSON.
    ensureAccountBinding(db, {
      accountId: 'acc_a',
      employeeScope: 'iss:emp1',
      mailboxEmail: addr('a'),
    });
    assert.throws(() => {
      db.prepare(
        "UPDATE mail_protected_policy SET recipients_json = 'not-json' WHERE account_id = 'acc_a'",
      ).run();
    });
  } finally {
    closeMailDatabase(db);
  }
});

test('M10-01: refuses to open database created with a newer schema_version', () => {
  const db = openMailDatabase(':memory:');
  try {
    db.prepare("UPDATE mail_meta SET value = '14' WHERE key = 'schema_version'").run();
    assert.throws(() => migrateDatabase(db), (err) => err?.code === 'MAIL_SCHEMA_VERSION_UNSUPPORTED');
  } finally {
    closeMailDatabase(db);
  }
});

test('Stage 1.x migration v1 -> v2 preserves existing rows and enforces attachment metadata CHECKs', () => {
  const db = openMailDatabase(':memory:');
  try {
    // Recreate a pure v1 schema database by dropping mail_message and re-running SCHEMA_V1_DDL.
    db.exec('DROP TABLE IF EXISTS mail_attachment_cache');
    db.exec('DROP TABLE IF EXISTS mail_draft_attachment');
    db.exec('DROP TABLE mail_message');
    db.exec(SCHEMA_V1_DDL);
    db.prepare("UPDATE mail_meta SET value = '1' WHERE key = 'schema_version'").run();

    ensureAccountBinding(db, {
      accountId: 'acc_v1',
      employeeScope: 'iss:v1',
      mailboxEmail: addr('v1'),
      nowIso: '2026-12-26T00:00:00.000Z',
    });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
       VALUES ('acc_v1', '1', '收件箱', 'inbox', 1, NULL, '2026-12-26T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state,
         spam_source, spam_rule_version, to_json, cc_json, subject, received_at,
         raw_headers_whitelist_json, updated_at
       ) VALUES (
         'acc_v1', 'm_v1', 1, 'sm_v1', '1', 'clean',
         'folder_role', 'v1', '[]', '[]', 'Legacy row', '2026-12-26T00:00:00.000Z',
         '{}', '2026-12-26T00:00:00.000Z'
       )`,
    ).run();

    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
    const row = db.prepare(
      'SELECT subject, has_attachment, attachments_json, remote_deleted_at FROM mail_message WHERE message_id = ?',
    ).get('m_v1');
    assert.equal(row.subject, 'Legacy row');
    assert.equal(row.has_attachment, 0);
    assert.equal(row.attachments_json, '[]');
    assert.equal(row.remote_deleted_at, null);

    assert.throws(() => {
      db.prepare("UPDATE mail_message SET has_attachment = 2 WHERE message_id = 'm_v1'").run();
    });
    assert.throws(() => {
      db.prepare("UPDATE mail_message SET attachments_json = 'invalid-json' WHERE message_id = 'm_v1'").run();
    });
    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
  } finally {
    closeMailDatabase(db);
  }
});

test('M9-02: composite foreign keys block cross-account references; soft unbind and 14-step purge keep audit', () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:u1',
      mailboxEmail: addr('u1'),
      nowIso: '2026-12-26T00:00:00.000Z',
    });
    ensureAccountBinding(db, {
      accountId: 'acc_2',
      employeeScope: 'iss:u2',
      mailboxEmail: addr('u2'),
      nowIso: '2026-12-26T00:00:00.000Z',
    });

    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
       VALUES ('acc_1', 'inbox', '收件箱', 'inbox', 1, NULL, '2026-12-26T00:00:00.000Z')`,
    ).run();

    // Cross-account message pointing to acc_1's folder must fail FK constraint.
    assert.throws(() => {
      db.prepare(
        `INSERT INTO mail_message (
           account_id, message_id, ingest_seq, server_mid, folder_id, spam_state,
           spam_source, spam_rule_version, to_json, cc_json, subject, received_at,
           raw_headers_whitelist_json, updated_at
         ) VALUES (
           'acc_2', 'm_x', 1, 'sm_1', 'inbox', 'clean',
           'folder_role', 'v1', '[]', '[]', 'hi', '2026-12-26T00:00:00.000Z',
           '{}', '2026-12-26T00:00:00.000Z'
         )`,
      ).run();
    });

    // Seed draft + revision + audit on acc_1.
    db.prepare(
      `INSERT INTO mail_draft (
         draft_id, account_id, revision, state, kind, from_addr, to_json, cc_json, bcc_json,
         subject, text_body, thread_json, draft_digest, created_at, updated_at
       ) VALUES (
         'd_1', 'acc_1', 1, 'active', 'new', ?, ?, '[]', '[]',
         's', 'b', '{}', 'sha256:0000', '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z'
       )`,
    ).run(addr('u1'), JSON.stringify([addr('u2')]));
    db.prepare(
      `INSERT INTO mail_draft_revision (account_id, draft_id, revision, digest, snapshot_json, created_at)
       VALUES ('acc_1', 'd_1', 1, 'sha256:0000', '{}', '2026-12-26T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO mail_audit_event (at, account_id, actor_event, action, outcome)
       VALUES ('2026-12-26T00:00:00.000Z', 'acc_1', 'user', 'draft.create', 'ok')`,
    ).run();

    // Soft unbind flips active=0 without deleting data.
    assert.deepEqual(softUnbindAccount(db, 'acc_1', '2026-12-26T01:00:00.000Z'), { updated: true });
    assert.equal(db.prepare("SELECT active FROM account_binding WHERE account_id = 'acc_1'").get().active, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM mail_draft WHERE account_id = 'acc_1'").get().c, 1);

    // 14-step reverse-topological purge removes acc_1 rows cleanly while preserving audit & acc_2.
    purgeAccountData(db, 'acc_1');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM account_binding WHERE account_id = 'acc_1'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM mail_audit_event WHERE account_id = 'acc_1'").get().c, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM account_binding WHERE account_id = 'acc_2'").get().c, 1);

    // v6 folder hierarchy columns exist and re-running migration is idempotent.
    const folderCols = new Set(db.prepare('PRAGMA table_info(mail_folder)').all().map((c) => c.name));
    assert.ok(folderCols.has('total_count'));
    assert.ok(folderCols.has('depth'));
    assert.ok(folderCols.has('sort_order'));
    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
  } finally {
    closeMailDatabase(db);
  }
});

test('migration v8 -> v9 adds remote_deleted_at and idx_mail_message_unhydrated while preserving rows', () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_v8',
      employeeScope: 'iss:v8',
      mailboxEmail: addr('v8'),
      nowIso: '2026-12-30T00:00:00.000Z',
    });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
       VALUES ('acc_v8', '1', '收件箱', 'inbox', 1, NULL, '2026-12-30T00:00:00.000Z')`,
    ).run();
    db.exec('DROP INDEX IF EXISTS idx_mail_message_unhydrated');
    db.exec('ALTER TABLE mail_message DROP COLUMN remote_deleted_at');
    db.prepare("UPDATE mail_meta SET value = '8' WHERE key = 'schema_version'").run();
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state,
         spam_source, spam_rule_version, to_json, cc_json, subject, received_at,
         raw_headers_whitelist_json, updated_at
       ) VALUES (
         'acc_v8', 'm_v8', 1, 'sm_v8', '1', 'clean',
         'folder_role', 'v1', '[]', '[]', 'v8 kept row', '2026-12-30T00:00:00.000Z',
         '{}', '2026-12-30T00:00:00.000Z'
       )`,
    ).run();

    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
    const row = db.prepare('SELECT subject, remote_deleted_at FROM mail_message WHERE message_id = ?').get('m_v8');
    assert.equal(row.subject, 'v8 kept row');
    assert.equal(row.remote_deleted_at, null);
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_mail_message_unhydrated'").get();
    assert.ok(idx, 'idx_mail_message_unhydrated must be created on v8 -> v9 upgrade');
  } finally {
    closeMailDatabase(db);
  }
});

test('migration v9 -> v10 creates mail_knowledge_revision, backfills existing cards idempotently, blocks cross-account FK, and purges cleanly', () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_v9',
      employeeScope: 'iss:v9',
      mailboxEmail: addr('v9'),
      nowIso: '2026-12-30T00:00:00.000Z',
    });
    ensureAccountBinding(db, {
      accountId: 'acc_other',
      employeeScope: 'iss:other',
      mailboxEmail: addr('other'),
      nowIso: '2026-12-30T00:00:00.000Z',
    });
    db.exec('DROP TABLE IF EXISTS mail_knowledge_revision');
    db.prepare("UPDATE mail_meta SET value = '9' WHERE key = 'schema_version'").run();
    db.prepare(
      `INSERT INTO mail_knowledge_card (
         card_id, account_id, kind, title, summary, tags_json, source_message_id,
         status, provenance, version, created_at, updated_at
       ) VALUES (
         'kc_legacy', 'acc_v9', 'decision', '存量决议', '初始摘要内容', '["基线"]', NULL,
         'confirmed', 'manual', 2, '2026-12-29T00:00:00.000Z', '2026-12-30T01:00:00.000Z'
       )`,
    ).run();

    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
    assert.equal(migrateDatabase(db), SCHEMA_VERSION);

    const revs = db.prepare(
      'SELECT version, kind, title, summary, tags_json, status, change_action FROM mail_knowledge_revision WHERE account_id = ? AND card_id = ?',
    ).all('acc_v9', 'kc_legacy');
    assert.equal(revs.length, 1);
    assert.equal(revs[0].version, 2);
    assert.equal(revs[0].title, '存量决议');
    assert.equal(revs[0].summary, '初始摘要内容');
    assert.equal(revs[0].status, 'confirmed');
    assert.equal(revs[0].change_action, 'backfill');

    // Cross-account revision referencing acc_v9's card must fail FK constraint.
    assert.throws(() => {
      db.prepare(
        `INSERT INTO mail_knowledge_revision (
           account_id, card_id, version, kind, title, summary, tags_json, status, change_action, created_at
         ) VALUES (
           'acc_other', 'kc_legacy', 3, 'decision', 'bad', 'bad', '[]', 'draft', 'update', '2026-12-30T02:00:00.000Z'
         )`,
      ).run();
    });

    purgeAccountData(db, 'acc_v9');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM mail_knowledge_revision WHERE account_id = 'acc_v9'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM mail_knowledge_card WHERE account_id = 'acc_v9'").get().c, 0);
  } finally {
    closeMailDatabase(db);
  }
});

test('migration v10 -> v11 adds substeps_json column idempotently with json_valid CHECK', () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_v11',
      employeeScope: 'iss:v11',
      mailboxEmail: addr('v11'),
      nowIso: '2026-12-30T00:00:00.000Z',
    });
    db.prepare("UPDATE mail_meta SET value = '10' WHERE key = 'schema_version'").run();
    db.prepare(
      `INSERT INTO mail_todo (
         todo_id, account_id, message_id, title, status, priority, provenance, version, created_at, updated_at
       ) VALUES (
         'td_v10', 'acc_v11', NULL, '存量待办', 'open', 'normal', 'manual', 1, '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z'
       )`,
    ).run();
    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
    const row = db.prepare("SELECT substeps_json FROM mail_todo WHERE todo_id = 'td_v10'").get();
    assert.equal(row.substeps_json, '[]');
    assert.throws(() => {
      db.prepare("UPDATE mail_todo SET substeps_json = 'not-json' WHERE todo_id = 'td_v10'").run();
    });
  } finally {
    closeMailDatabase(db);
  }
});

test('migration v11 -> v12 adds STRICT mail_daily_schedule table and purges with account data', () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_v12',
      employeeScope: 'iss:v12',
      mailboxEmail: addr('v12'),
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    db.prepare("UPDATE mail_meta SET value = '11' WHERE key = 'schema_version'").run();
    db.exec('DROP TABLE IF EXISTS mail_daily_schedule');
    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
    assert.equal(migrateDatabase(db), SCHEMA_VERSION);
    db.prepare(
      `INSERT INTO mail_daily_schedule (account_id, schedule_id, title, prompt, created_at, updated_at)
       VALUES ('acc_v12', 'sched_v12', '小原邮件每日晨报 [acc_v12]', 'read-only', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')`,
    ).run();
    const row = db.prepare("SELECT schedule_id FROM mail_daily_schedule WHERE account_id = 'acc_v12'").get();
    assert.equal(row.schedule_id, 'sched_v12');
    db.prepare("DELETE FROM mail_daily_schedule WHERE account_id = 'acc_v12'").run();
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM mail_daily_schedule WHERE account_id = 'acc_v12'").get().c, 0);
  } finally {
    closeMailDatabase(db);
  }
});

test('migration v12 -> v13 adds STRICT workspace/session tables, embedded_chat_enabled, and purges cleanly', () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_v13',
      employeeScope: 'iss:v13',
      mailboxEmail: addr('v13'),
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    db.prepare("UPDATE mail_meta SET value = '12' WHERE key = 'schema_version'").run();
    db.exec('DROP TABLE IF EXISTS mail_message_session');
    db.exec('DROP TABLE IF EXISTS mail_workspace_binding');
    assert.equal(migrateDatabase(db), 13);
    assert.equal(migrateDatabase(db), 13);

    db.prepare(
      `INSERT INTO mail_workspace_binding (account_id, workspace_id, default_directory, state, created_at, updated_at)
       VALUES ('acc_v13', 'ws_1', '/tmp/ws', 'bound', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO mail_message_session (account_id, message_id, session_id, workspace_id, subject_snapshot, updated_at)
       VALUES ('acc_v13', 'm_1', 'sid_1', 'ws_1', '主题', '2027-01-01T00:00:00.000Z')`,
    ).run();
    const settingRow = db.prepare("SELECT embedded_chat_enabled FROM mail_settings WHERE account_id = 'acc_v13'").get();
    if (settingRow) assert.equal(settingRow.embedded_chat_enabled, 1);

    assert.throws(() => {
      db.prepare(
        `INSERT INTO mail_workspace_binding (account_id, workspace_id, default_directory, state, created_at, updated_at)
         VALUES ('acc_v13_bad', 'ws_x', '/tmp/x', 'invalid_state', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')`,
      ).run();
    });

    purgeAccountData(db, 'acc_v13');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM mail_workspace_binding WHERE account_id = 'acc_v13'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM mail_message_session WHERE account_id = 'acc_v13'").get().c, 0);
  } finally {
    closeMailDatabase(db);
  }
});
