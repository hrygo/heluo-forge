import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';

import { createAuthStateController } from '../../src/auth-controller.mjs';
import { resolveLiveIamAccount } from '../../src/identity.mjs';
import { createKnowledgeCard, transitionKnowledgeCardStatus } from '../../src/domain/knowledge.mjs';
import { parseMailReference, searchMailReferences, serializeMailReference } from '../../src/domain/references.mjs';
import { createTodo } from '../../src/domain/todos.mjs';
import { createMailApiHandler } from '../../src/routes.mjs';
import { ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';

const NOW = Date.parse('2026-12-31T02:00:00.000Z');
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;
const MAIL_CONFIG = { webmailUrl: 'https://mail.corp.example', allowedDomains: ['corp.example'] };
const IDENTITY = {
  ok: true,
  issuer: 'https://iam.corp.example',
  subject: 'emp-0421',
  employeeScope: 'emp-0421',
  canonicalEmail: addr('alice'),
  accountId: 'acc_alice',
  accountHash: 'hash_alice',
};

const RULE_SET_VER = `sha256:${'a'.repeat(64)}`;
const MAIL_CONFIG_FULL = {
  webmailUrl: 'https://mail.corp.example',
  emailDomain: 'corp.example',
  allowedDomains: ['corp.example'],
};

function makePolicy(mode = 'allow') {
  return {
    contentScanInfo() {
      if (mode === 'unavailable') return { state: 'unavailable', ruleSetVersion: null, maxPayloadBytes: null };
      return { state: 'verified', ruleSetVersion: RULE_SET_VER, maxPayloadBytes: 262_144 };
    },
    scanContent(entries) {
      if (mode === 'unavailable') return { state: 'unavailable' };
      const joined = (Array.isArray(entries) ? entries : []).map((e) => String(e?.text ?? '')).join('\n');
      if (mode === 'block' || joined.includes('BLOCK_ME')) {
        return {
          state: 'verified',
          ruleSetVersion: RULE_SET_VER,
          hard: [{ rule: 'SECRET_KEY', field: 'text' }],
          confirm: [],
          soft: [],
          skipped: [],
          truncated: false,
        };
      }
      if (mode === 'confirm' || joined.includes('CONFIRM_ME')) {
        return {
          state: 'verified',
          ruleSetVersion: RULE_SET_VER,
          hard: [],
          confirm: [{ rule: 'INTERNAL_FIN', field: 'text', excerpt: '[财务摘要]' }],
          soft: [],
          skipped: [],
          truncated: false,
        };
      }
      return {
        state: 'verified',
        ruleSetVersion: RULE_SET_VER,
        hard: [],
        confirm: [],
        soft: [],
        skipped: [],
        truncated: false,
      };
    },
  };
}

function seedFixture(db) {
  ensureAccountBinding(db, {
    accountId: 'acc_alice',
    employeeScope: 'emp-0421',
    mailboxEmail: addr('alice'),
    nowIso: '2026-12-31T00:00:00.000Z',
  });
  ensureAccountBinding(db, {
    accountId: 'acc_other',
    employeeScope: 'emp-9999',
    mailboxEmail: addr('other'),
    nowIso: '2026-12-31T00:00:00.000Z',
  });
  db.prepare(
    `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
     VALUES ('acc_alice', 'inbox', '收件箱', 'inbox', 1, '2026-12-31T01:00:00.000Z'),
            ('acc_other', 'inbox', '收件箱', 'inbox', 1, '2026-12-31T01:00:00.000Z')`,
  ).run();
  const insertMsg = db.prepare(
    `INSERT INTO mail_message (
       account_id, message_id, ingest_seq, folder_id, server_mid, spam_state, spam_source, spam_rule_version,
       direction, is_read, from_name, from_addr, to_json, cc_json, subject, snippet, body_text,
       raw_headers_whitelist_json, received_at, has_attachment, updated_at
     ) VALUES (?, ?, ?, 'inbox', ?, ?, 'folder_role', 'v1', 'inbound', 0, ?, ?, '[]', '[]', ?, ?, ?, '{}', ?, ?, '2026-12-31T01:00:00.000Z')`,
  );
  insertMsg.run('acc_alice', 'm_clean', 1, 's1', 'clean', '陈明远', addr('chen'), '生产网关 TLS 证书续签', '周四到期', '周四 18:00 到期，请确认回滚阈值。', '2026-12-31T01:30:00.000Z', 1);
  insertMsg.run('acc_alice', 'm_spam', 2, 's2', 'spam', '未知', addr('spam', 'vendor.example'), '垃圾广告网关优惠', '推广', '推广正文', '2026-12-31T01:20:00.000Z', 0);
  insertMsg.run('acc_alice', 'm_unk', 3, 's3', 'unknown', '未知', addr('unk', 'vendor.example'), '未判级网关通知', '未判级', '未判级正文', '2026-12-31T01:10:00.000Z', 0);
  insertMsg.run('acc_alice', 'm_block', 4, 's4', 'clean', '张伟', addr('zhang'), '机密密钥通知', '摘要', '包含 BLOCK_ME 敏感词。', '2026-12-31T01:05:00.000Z', 0);
  insertMsg.run('acc_alice', 'm_confirm', 5, 's5', 'clean', '王静', addr('wang'), '预算数据复核', '摘要', '包含 CONFIRM_ME 财务数据。', '2026-12-31T01:04:00.000Z', 0);
  insertMsg.run('acc_other', 'm_other', 1, 's6', 'clean', '他人', addr('other'), '他人的网关邮件', '摘要', '不可跨账号读取', '2026-12-31T01:03:00.000Z', 0);
  db.prepare(
    `INSERT INTO mail_triage (account_id, message_id, priority, priority_source, triage_state, updated_at)
     VALUES ('acc_alice', 'm_clean', 'P0', 'rule', 'open', '2026-12-31T01:30:00.000Z')`,
  ).run();

  const openTodo = createTodo(db, {
    accountId: 'acc_alice',
    title: '补交网关证书脱敏说明',
    messageId: 'm_clean',
    dueDate: '2026-12-30',
    clock: () => NOW,
  });
  const draftCard = createKnowledgeCard(db, {
    accountId: 'acc_alice',
    kind: 'process',
    title: '草稿网关变更指南',
    summary: '未确认草稿不可暴露',
    sourceMessageId: 'm_clean',
    clock: () => NOW,
  });
  const confirmedCard = createKnowledgeCard(db, {
    accountId: 'acc_alice',
    kind: 'process',
    title: '核心入口网关审批联系人',
    summary: '陈明远负责网关切换确认。',
    sourceMessageId: 'm_clean',
    clock: () => NOW,
  });
  transitionKnowledgeCardStatus(db, {
    accountId: 'acc_alice',
    cardId: confirmedCard.id,
    expectedVersion: confirmedCard.version,
    targetStatus: 'confirmed',
    clock: () => NOW,
  });

  return { openTodo, draftCard, confirmedCard };
}

function makeReq(method, url, { body, headers = {} } = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const stream = Readable.from(payload ? [payload] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = {
    host: '127.0.0.1',
    origin: 'http://127.0.0.1',
    ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-heluo-mail': '1' } : {}),
    ...headers,
  };
  return stream;
}

async function callHandler(handler, req) {
  let status = 200;
  const chunks = [];
  const res = {
    writeHead(s) { status = s; },
    setHeader() {},
    end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)); },
  };
  await handler(req, res);
  return { status, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') };
}

test('parseMailReference accepts valid prefixes and rejects malformed identifiers', () => {
  assert.deepEqual(parseMailReference('forge-mail:msg:m_1'), {
    ref: 'forge-mail:msg:m_1',
    kind: 'message',
    wireKind: 'msg',
    id: 'm_1',
  });
  assert.equal(parseMailReference('forge-mail:todo:todo_abc')?.kind, 'todo');
  assert.equal(parseMailReference('forge-mail:knowledge:card_1')?.kind, 'knowledge');
  assert.equal(parseMailReference('other:msg:1'), null);
  assert.equal(parseMailReference('forge-mail:msg:bad id with spaces'), null);
});

test('searchMailReferences enforces clean-only messages, open todos, confirmed knowledge, and plain-language badges', () => {
  const db = openMailDatabase(':memory:');
  try {
    const { openTodo, draftCard, confirmedCard } = seedFixture(db);
    const items = searchMailReferences(db, {
      accountId: 'acc_alice',
      q: '网关',
      limit: 12,
      clock: () => NOW,
    });
    const refs = items.map((i) => i.ref);
    assert.ok(refs.includes('forge-mail:msg:m_clean'));
    assert.ok(refs.includes(`forge-mail:todo:${openTodo.id}`));
    assert.ok(refs.includes(`forge-mail:knowledge:${confirmedCard.id}`));
    assert.equal(refs.includes('forge-mail:msg:m_spam'), false);
    assert.equal(refs.includes('forge-mail:msg:m_unk'), false);
    assert.equal(refs.includes('forge-mail:msg:m_other'), false);
    assert.equal(refs.includes(`forge-mail:knowledge:${draftCard.id}`), false);

    const msgItem = items.find((i) => i.id === 'm_clean');
    assert.equal(msgItem.badge, '紧急');
    const todoItem = items.find((i) => i.id === openTodo.id);
    assert.equal(todoItem.badge, '逾期');
    for (const item of items) {
      assert.equal(/\bP[012]\b/u.test(item.badge), false, `must not leak code badge: ${item.badge}`);
    }
  } finally {
    db.close();
  }
});

test('serializeMailReference enforces clean-only, cross-account 404, fail-closed DLP, and zero-body audit', async () => {
  const db = openMailDatabase(':memory:');
  try {
    const { draftCard, confirmedCard } = seedFixture(db);

    const ok = await serializeMailReference({
      db,
      accountId: 'acc_alice',
      ref: 'forge-mail:msg:m_clean',
      localOnly: true,
      getPolicy: () => makePolicy('allow'),
      clock: () => NOW,
    });
    assert.match(ok.text, /@\[生产网关 TLS 证书续签\]\(forge-mail:msg:m_clean\)/u);
    assert.match(ok.text, /\[引用邮件\]/u);
    assert.match(ok.text, /周四 18:00 到期/u);
    assert.ok(ok.text.endsWith('[/forge-mail]'));

    const okCard = await serializeMailReference({
      db,
      accountId: 'acc_alice',
      ref: `forge-mail:knowledge:${confirmedCard.id}`,
      localOnly: true,
      getPolicy: () => makePolicy('allow'),
      clock: () => NOW,
    });
    assert.match(okCard.text, /\[引用已确认邮件知识\]/u);
    assert.ok(okCard.text.endsWith('[/forge-mail]'));

    await assert.rejects(
      () => serializeMailReference({ db, accountId: 'acc_alice', ref: 'forge-mail:msg:m_spam', localOnly: true, getPolicy: () => makePolicy('allow'), clock: () => NOW }),
      (err) => err.code === 'INVALID_INPUT',
    );
    await assert.rejects(
      () => serializeMailReference({ db, accountId: 'acc_alice', ref: 'forge-mail:msg:m_other', localOnly: true, getPolicy: () => makePolicy('allow'), clock: () => NOW }),
      (err) => err.code === 'NOT_FOUND',
    );
    await assert.rejects(
      () => serializeMailReference({ db, accountId: 'acc_alice', ref: `forge-mail:knowledge:${draftCard.id}`, localOnly: true, getPolicy: () => makePolicy('allow'), clock: () => NOW }),
      (err) => err.code === 'NOT_FOUND',
    );
    await assert.rejects(
      () => serializeMailReference({ db, accountId: 'acc_alice', ref: 'forge-mail:msg:m_block', localOnly: true, getPolicy: () => makePolicy('allow'), clock: () => NOW }),
      (err) => err.code === 'DLP_BLOCKED',
    );
    await assert.rejects(
      () => serializeMailReference({ db, accountId: 'acc_alice', ref: 'forge-mail:msg:m_confirm', localOnly: true, getPolicy: () => makePolicy('allow'), clock: () => NOW }),
      (err) => err.code === 'DLP_CONFIRM_REQUIRED',
    );
    await assert.rejects(
      () => serializeMailReference({ db, accountId: 'acc_alice', ref: 'forge-mail:msg:m_clean', localOnly: true, getPolicy: () => makePolicy('unavailable'), clock: () => NOW }),
      (err) => err.code === 'SAFETY_UNAVAILABLE',
    );

    const audits = db.prepare("SELECT action, outcome, code FROM mail_audit_event WHERE action = 'reference.serialize'").all();
    assert.ok(audits.some((a) => a.outcome === 'ok'));
    assert.ok(audits.some((a) => a.outcome === 'blocked' && a.code === 'DLP_BLOCKED'));
    assert.ok(audits.some((a) => a.outcome === 'blocked' && a.code === 'DLP_CONFIRM_REQUIRED'));
    assert.ok(audits.some((a) => a.outcome === 'blocked' && a.code === 'SAFETY_UNAVAILABLE'));
  } finally {
    db.close();
  }
});

test('HTTP routes /references/search & /references/serialize enforce IAM, CSRF, strict body keys, and DLP', async () => {
  const db = openMailDatabase(':memory:');
  try {
    const liveAccount = resolveLiveIamAccount({
      iam: {
        getSession: () => ({ status: 'ready', signedIn: true, principal: { issuer: IDENTITY.issuer, subject: IDENTITY.subject } }),
        getIdentityProfile: () => ({ email: IDENTITY.canonicalEmail }),
      },
      mailConfig: MAIL_CONFIG_FULL,
      clock: () => NOW,
    });
    assert.ok(liveAccount);
    ensureAccountBinding(db, {
      accountId: liveAccount.accountId,
      employeeScope: liveAccount.employeeScope,
      mailboxEmail: liveAccount.canonicalEmail,
      nowIso: '2026-12-31T00:00:00.000Z',
    });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 1, '2026-12-31T01:00:00.000Z')`,
    ).run(liveAccount.accountId);
    const insertMsg = db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, folder_id, server_mid, spam_state, spam_source, spam_rule_version,
         direction, is_read, from_name, from_addr, to_json, cc_json, subject, snippet, body_text,
         raw_headers_whitelist_json, received_at, has_attachment, updated_at
       ) VALUES (?, ?, ?, 'inbox', ?, 'clean', 'folder_role', 'v1', 'inbound', 0, '陈明远', ?, '[]', '[]', ?, '周四到期', ?, '{}', '2026-12-31T01:30:00.000Z', 1, '2026-12-31T01:00:00.000Z')`,
    );
    insertMsg.run(liveAccount.accountId, 'm_clean', 1, 's1', addr('chen'), '生产网关 TLS 证书续签', '周四 18:00 到期，请确认回滚阈值。');
    insertMsg.run(liveAccount.accountId, 'm_block', 2, 's2', addr('chen'), '机密密钥通知', '包含 BLOCK_ME 敏感词。');

    let iamOk = true;
    const handlerCtrl = {
      getAuthSnapshot: () => ({ state: 'connected', email: liveAccount.canonicalEmail, lastVerifiedAt: '2026-12-31T01:00:00.000Z' }),
      getConnectionSeq: () => 1,
      markSessionExpired() {},
      markAccountMismatch() {},
      isMismatchBlocked: () => false,
    };
    const transport = {
      capabilities: { available: true, supportsFolderRole: true },
    };
    const handler = createMailApiHandler({
      db,
      getIam: () => (iamOk
        ? {
          getSession: () => ({
            status: 'ready',
            signedIn: true,
            principal: { issuer: IDENTITY.issuer, subject: IDENTITY.subject },
          }),
          getIdentityProfile: () => ({ email: liveAccount.canonicalEmail }),
          resolveIdentityProfile: async () => ({ email: liveAccount.canonicalEmail }),
        }
        : null),
      getPolicy: () => makePolicy('allow'),
      getMailConfig: () => MAIL_CONFIG_FULL,
      getTransport: () => transport,
      getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
      authController: handlerCtrl,
      coordinator: {},
      clock: () => NOW,
    });

    const searchRes = await callHandler(handler, makeReq('GET', '/mail/v1/references/search?q=网关&limit=10'));
    assert.equal(searchRes.status, 200);
    assert.ok(searchRes.body.items.some((i) => i.ref === 'forge-mail:msg:m_clean'));

    const badKey = await callHandler(handler, makeReq('POST', '/mail/v1/references/serialize', {
      body: { ref: 'forge-mail:msg:m_clean', confirmDlp: true },
    }));
    assert.equal(badKey.status, 400);

    const noCsrf = await callHandler(handler, makeReq('POST', '/mail/v1/references/serialize', {
      body: { ref: 'forge-mail:msg:m_clean' },
      headers: { 'x-heluo-mail': '' },
    }));
    assert.equal(noCsrf.status, 403);

    const okRes = await callHandler(handler, makeReq('POST', '/mail/v1/references/serialize', {
      body: { ref: 'forge-mail:msg:m_clean' },
    }));
    assert.equal(okRes.status, 200);
    assert.match(okRes.body.text, /生产网关 TLS 证书续签/u);

    const blockedRes = await callHandler(handler, makeReq('POST', '/mail/v1/references/serialize', {
      body: { ref: 'forge-mail:msg:m_block' },
    }));
    assert.equal(blockedRes.status, 422);
    assert.equal(blockedRes.body.error.code, 'DLP_BLOCKED');

    iamOk = false;
    const deniedRes = await callHandler(handler, makeReq('GET', '/mail/v1/references/search?q=网关'));
    assert.equal(deniedRes.status, 401);
  } finally {
    db.close();
  }
});
