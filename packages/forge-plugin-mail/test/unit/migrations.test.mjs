import assert from 'node:assert/strict';
import test from 'node:test';

import { SCHEMA_V1_DDL, STAGE1_TABLES } from '../../src/store/migrations.mjs';
import {
  closeMailDatabase,
  ensureAccountBinding,
  migrateDatabase,
  openMailDatabase,
  purgeAccountData,
  softUnbindAccount,
} from '../../src/store/sqlite.mjs';

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

test('M9-01: creates exact 16 STRICT tables, 9 indexes, and enforces json_valid + idempotent migration', () => {
  const db = openMailDatabase(':memory:');
  try {
    const tables = db.prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
    ).all();
    assert.equal(tables.length, 16);
    assert.deepEqual(tables.map((t) => t.name).sort(), [...STAGE1_TABLES].sort());
    for (const table of tables) {
      assert.match(table.sql, /\bSTRICT\b/u, `${table.name} must be STRICT`);
    }

    const indexes = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC",
    ).all();
    assert.equal(indexes.length, 9);
    assert.ok(indexes.some((i) => i.name === 'mail_one_effective_job_per_draft'));

    // Re-running migration is idempotent.
    assert.equal(migrateDatabase(db), 2);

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

test('M9-01: refuses to open database created with a newer schema_version', () => {
  const db = openMailDatabase(':memory:');
  try {
    db.prepare("UPDATE mail_meta SET value = '3' WHERE key = 'schema_version'").run();
    assert.throws(() => migrateDatabase(db), (err) => err?.code === 'MAIL_SCHEMA_VERSION_UNSUPPORTED');
  } finally {
    closeMailDatabase(db);
  }
});

test('Stage 1.x migration v1 -> v2 preserves existing rows and enforces attachment metadata CHECKs', () => {
  const db = openMailDatabase(':memory:');
  try {
    // Recreate a pure v1 schema database by dropping mail_message and re-running SCHEMA_V1_DDL.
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

    assert.equal(migrateDatabase(db), 2);
    const row = db.prepare(
      'SELECT subject, has_attachment, attachments_json FROM mail_message WHERE message_id = ?',
    ).get('m_v1');
    assert.equal(row.subject, 'Legacy row');
    assert.equal(row.has_attachment, 0);
    assert.equal(row.attachments_json, '[]');

    assert.throws(() => {
      db.prepare("UPDATE mail_message SET has_attachment = 2 WHERE message_id = 'm_v1'").run();
    });
    assert.throws(() => {
      db.prepare("UPDATE mail_message SET attachments_json = 'invalid-json' WHERE message_id = 'm_v1'").run();
    });
    assert.equal(migrateDatabase(db), 2);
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
  } finally {
    closeMailDatabase(db);
  }
});
