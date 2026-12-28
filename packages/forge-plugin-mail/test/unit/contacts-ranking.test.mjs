import assert from 'node:assert/strict';
import test from 'node:test';

import { deleteContactBinding, listContactBindings, upsertContactBinding } from '../../src/domain/contact-bindings.mjs';
import { clearAllContactsCaches, suggestRecipients } from '../../src/domain/contacts-ranking.mjs';
import { syncOabContacts } from '../../src/domain/oab-sync.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';

const NOW_MS = Date.parse('2026-12-26T08:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

test('OAB sync drops mobile/raw_oab_json and contacts ranking satisfies 14-level tie-break, pinyin, ambiguity, spam isolation, and cache clear', async () => {
  const db = openMailDatabase(':memory:');
  clearAllContactsCaches();
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:e1',
      mailboxEmail: addr('me'),
      nowIso: NOW_ISO,
    });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
       VALUES ('acc_1', 'sent', '已发送', 'sent', 0, NULL, ?), ('acc_1', 'spam', '垃圾邮件', 'spam', 0, NULL, ?)`,
    ).run(NOW_ISO, NOW_ISO);

    const transport = createFakeTransport();
    transport.seedOab('acc_1', [
      { email: addr('me'), name: '本人', dept: '研发/平台/架构', duty: '负责人', orgOrder: 1, mobile: 'synthetic-mobile-01', raw_oab_json: '{"secret":1}' },
      { email: addr('zw1'), name: '张伟', dept: '研发/平台/架构', duty: '高级工程师', orgOrder: 2, mobile: 'synthetic-mobile-02', raw_oab_json: '{"x":2}' },
      { email: addr('zw2'), name: '张伟', dept: '财务/结算', duty: '会计', orgOrder: 1, mobile: 'synthetic-mobile-03' },
      { email: addr('li.min'), name: '李敏', dept: '研发/平台/数据', duty: '工程师', orgOrder: 3 },
      { email: addr('z_tie'), name: '陈明', dept: '行政', duty: '专员', orgOrder: 2 },
      { email: addr('a_tie'), name: '陈明', dept: '行政', duty: '专员', orgOrder: 2 },
    ]);

    const synced = await syncOabContacts({ db, accountId: 'acc_1', transport, nowIso: NOW_ISO });
    assert.equal(synced.started, true);
    assert.equal(synced.syncedCount, 6);

    // Ensure mobile & raw_oab_json columns do not exist in minimized mail_oab_contact.
    const cols = db.prepare('PRAGMA table_info(mail_oab_contact)').all().map((c) => c.name);
    assert.ok(!cols.includes('mobile'));
    assert.ok(!cols.includes('raw_oab_json'));

    // Spam message must NEVER pollute recipient suggestions.
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, direction, spam_state,
         spam_source, spam_rule_version, from_name, from_addr, to_json, cc_json, subject,
         received_at, raw_headers_whitelist_json, updated_at
       ) VALUES (
         'acc_1', 'm_spam', 1, 'sm_spam', 'spam', 'outbound', 'spam',
         'folder_role', 'v1', '本人', ?, ?, '[]', 'spam',
         ?, '{}', ?
       )`,
    ).run(addr('me'), JSON.stringify([addr('spammer', 'evil.example')]), NOW_ISO, NOW_ISO);

    // Recent clean outbound email boosts zw2 slightly on co-occurrence with li.min when queried cleanly.
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, direction, spam_state,
         spam_source, spam_rule_version, from_name, from_addr, to_json, cc_json, subject,
         sent_at, received_at, raw_headers_whitelist_json, updated_at
       ) VALUES (
         'acc_1', 'm_clean', 2, 'sm_clean', 'sent', 'outbound', 'clean',
         'folder_role', 'v1', '本人', ?, ?, '[]', 'sync',
         ?, ?, '{}', ?
       )`,
    ).run(addr('me'), JSON.stringify([addr('li.min'), addr('zw2')]), NOW_ISO, NOW_ISO, NOW_ISO);

    // Explicit binding CRUD with NFKC normalization.
    const bound = upsertContactBinding(db, {
      accountId: 'acc_1',
      displayName: ' 张伟 ',
      email: addr('zw1'),
      nowIso: NOW_ISO,
    });
    assert.equal(bound.normalizedName, '张伟');
    assert.equal(bound.replaced, false);
    assert.equal(listContactBindings(db, 'acc_1').length, 1);

    // Query with Chinese name -> bound zw1 beats zw2, and BOTH flagged ambiguousName even when limit=1!
    const res = suggestRecipients(db, {
      accountId: 'acc_1',
      selfEmail: addr('me'),
      query: '张伟',
      limit: 1,
      nowMs: NOW_MS,
    });
    assert.equal(res.total, 2);
    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0].email, addr('zw1'));
    assert.equal(res.candidates[0].ambiguousName, true);
    assert.ok(res.candidates[0].disambiguationLabel);
    assert.ok(res.candidates[0].badges.includes('bound'));

    // Pinyin matching + highlightRanges.
    const pyRes = suggestRecipients(db, {
      accountId: 'acc_1',
      selfEmail: addr('me'),
      query: 'limin',
      limit: 10,
      nowMs: NOW_MS,
    });
    assert.equal(pyRes.candidates[0].email, addr('li.min'));
    assert.deepEqual(pyRes.candidates[0].highlightRanges.name, [[0, 2]]);

    // Level 14 tie-breaker: ASCII email ascending.
    const tieRes = suggestRecipients(db, {
      accountId: 'acc_1',
      selfEmail: addr('me'),
      query: '陈明',
      limit: 10,
      nowMs: NOW_MS,
    });
    assert.deepEqual(tieRes.candidates.map((c) => c.email), [addr('a_tie'), addr('z_tie')]);

    // Zero-input recommendation includes co-occurring & frequent clean contacts, never spammer.
    const zeroRes = suggestRecipients(db, {
      accountId: 'acc_1',
      selfEmail: addr('me'),
      query: '',
      context: [addr('li.min')],
      limit: 10,
      nowMs: NOW_MS,
    });
    assert.ok(zeroRes.candidates.some((c) => c.email === addr('zw2')));
    assert.ok(!zeroRes.candidates.some((c) => c.email === addr('spammer', 'evil.example')));
    assert.ok(!zeroRes.candidates.some((c) => c.email === addr('me')));

    // Delete binding & clear cache.
    assert.deepEqual(deleteContactBinding(db, { accountId: 'acc_1', normalizedName: '张伟', nowIso: NOW_ISO }), { deleted: true });
    clearAllContactsCaches();

    // Graceful degradation when OAB port is unavailable.
    transport.setCapabilities({ supportsOab: false });
    const unavailable = await syncOabContacts({ db, accountId: 'acc_1', transport, nowIso: NOW_ISO });
    assert.deepEqual(unavailable, { started: false, code: 'TRANSPORT_UNAVAILABLE' });
  } finally {
    closeMailDatabase(db);
  }
});

test('EGM regression: Level 10 orgOrder comparator maintains strict weak ordering across mixed explicit/implicit rows', () => {
  const db = openMailDatabase(':memory:');
  const nowIso = '2026-12-26T08:00:00.000Z';
  const selfAddr = ['self', 'corp.test'].join('@');
  const aAddr = ['a', 'corp.test'].join('@');
  const bAddr = ['b', 'corp.test'].join('@');
  const cAddr = ['c', 'corp.test'].join('@');
  ensureAccountBinding(db, {
    accountId: 'acc_egm_rank',
    employeeScope: 'emp_rank',
    mailboxEmail: selfAddr,
    nowIso,
  });
  const insert = db.prepare(
    'INSERT INTO mail_oab_contact (account_id, email, name, duty, dept, org_order, oab_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  insert.run('acc_egm_rank', aAddr, '张明', '开发', '研发/C', 1, 'o1', nowIso);
  insert.run('acc_egm_rank', bAddr, '张明', '开发', '研发/B', 0, 'o2', nowIso);
  insert.run('acc_egm_rank', cAddr, '张明', '开发', '研发/A', 2, 'o3', nowIso);
  const res = suggestRecipients(db, {
    accountId: 'acc_egm_rank',
    selfEmail: selfAddr,
    query: '张明',
    limit: 10,
  });
  assert.deepEqual(res.candidates.map((c) => c.email), [aAddr, cAddr, bAddr]);
  closeMailDatabase(db);
});

test('multi-address selfEmails excludes all own addresses, matches selfDept on secondary address, parses display-name rows, and invalidates cache', () => {
  const db = openMailDatabase(':memory:');
  clearAllContactsCaches();
  const nowIso = '2026-12-28T08:00:00.000Z';
  const workNoAddr = addr('100001');
  const primaryAddr = addr('alice');
  const peerAddr = addr('bob');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_multi',
      employeeScope: 'iss:m1',
      mailboxEmail: workNoAddr,
      nowIso,
    });
    const insertOab = db.prepare(
      'INSERT INTO mail_oab_contact (account_id, email, name, duty, dept, org_order, oab_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertOab.run('acc_multi', primaryAddr, 'Alice', '研发', '研发/平台组', 1, 'o1', nowIso);
    insertOab.run('acc_multi', peerAddr, 'Bob', '研发', '研发/平台组', 2, 'o2', nowIso);

    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
       VALUES ('acc_multi', 'sent', '已发送', 'sent', 0, NULL, ?)`,
    ).run(nowIso);
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, direction, spam_state,
         spam_source, spam_rule_version, from_name, from_addr, to_json, cc_json, subject,
         sent_at, received_at, raw_headers_whitelist_json, updated_at
       ) VALUES (
         'acc_multi', 'm1', 1, 'sm1', 'sent', 'outbound', 'clean',
         'folder_role', 'v1', 'Alice', ?, ?, '[]', 'hi',
         ?, ?, '{}', ?
       )`,
    ).run(workNoAddr, JSON.stringify([`Alice <${primaryAddr}>`, `Bob <${peerAddr}>`]), nowIso, nowIso, nowIso);

    // Single selfEmail leaves primaryAddr visible and misses selfDept.
    const single = suggestRecipients(db, {
      accountId: 'acc_multi',
      selfEmail: workNoAddr,
      query: '',
      nowMs: Date.parse(nowIso),
    });
    assert.equal(single.selfDept, '');
    assert.ok(single.candidates.some((c) => c.email === primaryAddr));

    // Passing selfEmails invalidates cache, excludes primaryAddr, and resolves selfDept.
    const multi = suggestRecipients(db, {
      accountId: 'acc_multi',
      selfEmail: workNoAddr,
      selfEmails: [workNoAddr, primaryAddr],
      query: '',
      nowMs: Date.parse(nowIso),
    });
    assert.equal(multi.selfDept, '研发/平台组');
    assert.ok(!multi.candidates.some((c) => c.email === primaryAddr));
    assert.ok(!multi.candidates.some((c) => c.email === workNoAddr));
    assert.ok(multi.candidates.some((c) => c.email === peerAddr));
  } finally {
    closeMailDatabase(db);
  }
});
