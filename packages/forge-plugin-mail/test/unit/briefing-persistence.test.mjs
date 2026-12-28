import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractDeadlines,
  extractDeadlineSources,
  getBriefingByRunId,
  getMessageBriefingInsight,
  listBriefings,
  runAndPersistBriefing,
} from '../../src/domain/briefing-prep.mjs';
import { createCommitment } from '../../src/domain/commitments.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase, purgeAccountData } from '../../src/store/sqlite.mjs';

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function seed(db, accountId = 'acc_b') {
  ensureAccountBinding(db, {
    accountId,
    employeeScope: `iss:${accountId}`,
    mailboxEmail: addr('me'),
    nowIso: '2026-12-28T00:00:00.000Z',
  });
  db.prepare(
    `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
     VALUES (?, 'inbox', '收件箱', 'inbox', 0, NULL, '2026-12-28T00:00:00.000Z')`,
  ).run(accountId);
  db.prepare(
    `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
     VALUES (?, 'sent', '已发送', 'sent', 0, NULL, '2026-12-28T00:00:00.000Z')`,
  ).run(accountId);
}

test('extractDeadlines parses short Chinese dates, relative tokens, and detects department vs original conflicts', () => {
  // 2026-12-29 09:00 CST (Tuesday)
  const anchorMs = Date.parse('2026-12-29T01:00:00.000Z');
  const dates = extractDeadlines('请于12月30号前反馈，最晚明天或本周五提交，月底汇总；忽略2026年2月30日。', anchorMs);
  assert.ok(dates.includes('2026-12-30'));
  assert.ok(dates.includes('2027-01-01')); // Friday of that week
  assert.ok(dates.includes('2026-12-31')); // end of Dec
  assert.equal(dates.includes('2026-02-30'), false);

  const conflictSources = extractDeadlineSources('原文截止2027-01-15，部门要求提前至2027-01-05完成报送。', anchorMs);
  assert.equal(conflictSources.length, 2);
  assert.equal(conflictSources[0].role, 'deadline');
  assert.equal(conflictSources[1].role, 'deadline');
});

test('runAndPersistBriefing supports multi-batch incremental cursors, empty windows, commitments, and read-only message insight', () => {
  const db = openMailDatabase(':memory:');
  try {
    seed(db, 'acc_b');
    seed(db, 'acc_other');
    const t0 = Date.parse('2026-12-29T01:00:00.000Z');

    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, direction,
         spam_state, spam_source, spam_rule_version, from_addr, from_name, to_json, cc_json,
         subject, snippet, body_text, received_at, is_read, raw_headers_whitelist_json, updated_at
       ) VALUES
         ('acc_b', 'm1', 1, 'sm1', 'inbox', 'inbound', 'clean', 'folder_role', 'v1', ?, '王总', '[]', '[]', '请提交风险排查表', '存在逾期风险', '部门要求提前至2026-12-30报送', '2026-12-29T00:10:00.000Z', 0, '{}', '2026-12-29T00:10:00.000Z'),
         ('acc_b', 'm_spam', 2, 'sm2', 'inbox', 'inbound', 'spam', 'folder_role', 'v1', ?, 'Spam', '[]', '[]', '促销广告', 'spam', 'spam', '2026-12-29T00:20:00.000Z', 0, '{}', '2026-12-29T00:20:00.000Z'),
         ('acc_b', 'out_1', 3, 'sm3', 'sent', 'outbound', 'clean', 'folder_role', 'v1', ?, 'Me', ?, '[]', '专题通知', '请回执', '请回执', '2026-12-28T01:00:00.000Z', 1, '{}', '2026-12-28T01:00:00.000Z')`,
    ).run(addr('boss'), addr('spam'), addr('me'), JSON.stringify([addr('lead')]));

    createCommitment(db, {
      accountId: 'acc_b',
      sourceMessageId: 'out_1',
      title: '专题通知回执',
      deadlineDate: '2026-12-30',
      clock: () => t0,
    });

    const batch1 = runAndPersistBriefing(db, { accountId: 'acc_b', mode: 'incremental', clock: () => t0 });
    assert.equal(batch1.batchSeq, 1);
    assert.equal(batch1.status, 'ready');
    assert.equal(batch1.counts.total, 1); // excludes spam & outbound
    assert.equal(batch1.outstandingCommitments.length, 1);
    assert.ok(batch1.reportHash.startsWith('sha256:'));

    // Second incremental run with no new clean messages yields empty snapshot (batchSeq=2)
    // yet STILL carries outstandingCommitments!
    const batch2 = runAndPersistBriefing(db, { accountId: 'acc_b', mode: 'incremental', clock: () => t0 + 60_000 });
    assert.equal(batch2.batchSeq, 2);
    assert.equal(batch2.status, 'empty');
    assert.equal(batch2.emptyWindow, true);
    assert.equal(batch2.outstandingCommitments.length, 1);

    const history = listBriefings(db, { accountId: 'acc_b' });
    assert.equal(history.length, 2);
    assert.equal(history[0].runId, batch2.runId);
    assert.equal(history[1].runId, batch1.runId);
    assert.equal(getBriefingByRunId(db, { accountId: 'acc_b', runId: batch1.runId }).counts.total, 1);

    // Cross-account isolation
    assert.throws(() => getBriefingByRunId(db, { accountId: 'acc_other', runId: batch1.runId }));

    // Read-only insight for clean message exists, spam returns unavailable.
    const insight = getMessageBriefingInsight(db, { accountId: 'acc_b', messageId: 'm1' });
    assert.equal(insight.available, true);
    assert.equal(insight.hasRisk, true);
    assert.equal(insight.batchSeq, 1);
    assert.deepEqual(getMessageBriefingInsight(db, { accountId: 'acc_b', messageId: 'm_spam' }), { available: false });

    const purged = purgeAccountData(db, 'acc_b');
    assert.equal(purged.mail_daily_report_email, 1);
    assert.equal(purged.mail_daily_report, 2);
  } finally {
    closeMailDatabase(db);
  }
});
