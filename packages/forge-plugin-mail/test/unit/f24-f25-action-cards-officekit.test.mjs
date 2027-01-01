import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { crc32, deflateRawSync } from 'node:zlib';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import {
  createMailActionCardKind,
  MAIL_CREATE_TODO_ACTION,
  parseCreateTodoCardDetails,
} from '../../src/domain/action-cards.mjs';
import {
  classifyAttachmentPreview,
  DOC_MIME,
  DOCX_MIME,
  MAX_OFFICE_PREVIEW_BYTES,
  PPT_MIME,
  XLS_MIME,
} from '../../src/domain/attachment-preview.mjs';
import {
  OFFICE_KIT_EXTENSIONS,
  renderOfficeAttachmentToPdf,
} from '../../src/domain/office-kit-preview.mjs';
import { apply } from '../../src/index.mjs';
import { resolveLiveIamAccount } from '../../src/identity.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function loadClient(extraGlobals = {}) {
  let captured = null;
  const sandbox = {
    window: {
      innerHeight: 860,
      innerWidth: 1280,
      setTimeout: (fn) => setTimeout(fn, 0),
      clearTimeout: (id) => clearTimeout(id),
      setInterval: () => 1,
      clearInterval: () => {},
      addEventListener() {},
      removeEventListener() {},
      __ModuleLoader__: { load(def) { captured = def; } },
    },
    document: { hidden: false, addEventListener() {}, removeEventListener() {} },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    AbortController,
    Blob,
    URL,
    Date,
    setTimeout,
    clearTimeout,
    ...extraGlobals,
  };
  vm.runInNewContext(readFileSync(CLIENT_FILE, 'utf8'), sandbox, { filename: CLIENT_FILE });
  return captured.factory((name) => {
    if (name === 'react') return React;
    throw new Error(`unexpected import: ${name}`);
  });
}

function textOf(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return textOf(node.children);
}

function buildMinimalDocxBuffer(text = 'Q1 架构评审要点') {
  const entries = [
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' },
    { name: 'word/document.xml', data: `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>` },
  ];
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const item of entries) {
    const raw = Buffer.from(item.data, 'utf8');
    const nameBuf = Buffer.from(item.name, 'utf8');
    const payload = deflateRawSync(raw);
    const checksum = crc32(raw) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    localParts.push(local, nameBuf, payload);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + payload.length;
  }
  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cd, eocd]);
}

function makeFakeActionCardsService() {
  const kinds = new Map();
  const decisionsByCard = new Map();
  return {
    kinds,
    decisionsByCard,
    register(kind) {
      kinds.set(kind.action, kind);
      return () => {
        if (kinds.get(kind.action) === kind) kinds.delete(kind.action);
      };
    },
    view() {
      return { proposals: {}, decisions: Object.fromEntries(decisionsByCard.entries()) };
    },
    record(_agent, decision) {
      decisionsByCard.set(decision.cardId, decision);
    },
  };
}

function invokeRoute(handler, { method = 'GET', url, headers = {} }) {
  return new Promise((resolvePromise) => {
    const req = Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = { host: '127.0.0.1:4000', ...headers };
    const chunks = [];
    let statusCode = 0;
    let respHeaders = {};
    const res = new Writable({
      write(chunk, _enc, cb) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        cb();
      },
    });
    res.writeHead = (code, h = {}) => {
      statusCode = code;
      respHeaders = Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), String(v)]));
    };
    res.end = (chunk) => {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const bodyBuf = Buffer.concat(chunks);
      resolvePromise({ statusCode, headers: respHeaders, bodyBuf, bodyText: bodyBuf.toString('utf8') });
    };
    void handler(req, res);
  });
}

function makeLiveIam(email = addr('alice'), subject = 'emp-1') {
  return {
    getSession: () => ({
      status: 'ready',
      signedIn: true,
      principal: { issuer: 'https://iam.corp.example', subject },
    }),
    getIdentityProfile: () => ({ email }),
    watch: () => (async function* () {})(),
  };
}

function makeMailConfig() {
  return {
    webmailUrl: 'https://mail.corp.example',
    emailDomain: 'corp.example',
  };
}

test('F24 parseCreateTodoCardDetails validates strictly without external deps', () => {
  const ok = parseCreateTodoCardDetails({
    title: '  跟进预算审批  ',
    messageId: 'm_101',
    dueDate: '2027-01-05',
    plannedFor: '2027-01-04',
    priority: 'high',
    waitingOn: '王总',
  });
  assert.equal(ok.success, true);
  assert.deepEqual(ok.data, {
    title: '跟进预算审批',
    messageId: 'm_101',
    dueDate: '2027-01-05',
    priority: 'high',
    waitingOn: '王总',
    plannedFor: '2027-01-04',
  });

  assert.equal(parseCreateTodoCardDetails(null).success, false);
  assert.equal(parseCreateTodoCardDetails({ title: '   ' }).success, false);
  assert.equal(parseCreateTodoCardDetails({ title: 'a'.repeat(201) }).success, false);
  assert.equal(parseCreateTodoCardDetails({ title: 'ok', messageId: 'm'.repeat(129) }).success, false);
  assert.equal(parseCreateTodoCardDetails({ title: 'ok', dueDate: '2027-02-29' }).success, false);
  assert.equal(parseCreateTodoCardDetails({ title: 'ok', plannedFor: '2027-13-01' }).success, false);
  assert.equal(parseCreateTodoCardDetails({ title: 'ok', priority: 'urgent' }).success, false);
  assert.equal(parseCreateTodoCardDetails({ title: 'ok', waitingOn: 'w'.repeat(121) }).success, false);
});

test('F24 Host action-card enforces IAM, spam check, idempotency, reconcile, and strict statusFields', async () => {
  const db = openMailDatabase(':memory:');
  const mailConfig = makeMailConfig();
  let currentIam = makeLiveIam(addr('alice'), 'emp-1');
  const actionCards = makeFakeActionCardsService();
  const resolveIdentity = () => resolveLiveIamAccount({ iam: currentIam, mailConfig, clock: () => Date.parse('2027-01-01T00:00:00.000Z') });
  const ensureBinding = (id) => {
    ensureAccountBinding(db, {
      accountId: id.accountId,
      employeeScope: id.employeeScope,
      mailboxEmail: id.canonicalEmail,
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    return id.accountId;
  };
  try {
    const live = resolveIdentity();
    ensureBinding(live);
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 1, '2027-01-01T00:00:00.000Z')`,
    ).run(live.accountId);
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state,
         spam_source, spam_rule_version, from_addr, to_json, cc_json, subject,
         body_text, received_at, raw_headers_whitelist_json, updated_at
       ) VALUES (?, 'm_clean', 1, 'srv_1', 'inbox', 'clean', 'folder_role', 'v1', ?, '[]', '[]', '预算审批', 'body', '2027-01-01T00:00:00.000Z', '{}', '2027-01-01T00:00:00.000Z'),
                (?, 'm_spam', 2, 'srv_2', 'inbox', 'spam', 'folder_role', 'v1', ?, '[]', '[]', '广告', 'spam', '2027-01-01T00:00:00.000Z', '{}', '2027-01-01T00:00:00.000Z')`,
    ).run(live.accountId, addr('wang'), live.accountId, addr('ads', 'spam.example'));

    const kind = createMailActionCardKind({
      db,
      resolveIdentity,
      ensureBinding,
      getActionCards: () => actionCards,
      clock: () => Date.parse('2027-01-01T02:00:00.000Z'),
    });
    actionCards.register(kind);

    assert.equal(kind.action, MAIL_CREATE_TODO_ACTION);
    assert.deepEqual(kind.statusFields, ['todoId', 'todoStatus']);
    assert.deepEqual(kind.openPhases, ['failed']);

    const agent = { session: {} };

    // Unknown verb refused.
    assert.deepEqual(
      await kind.act(agent, { cardId: 'c1', details: { title: 'x' } }, 'send'),
      { status: 'refused', reason: 'unavailable' },
    );

    // Spam mail fails cleanly with recorded decision.
    const spamRes = await kind.act(agent, { cardId: 'c_spam', details: { title: '跟进广告', messageId: 'm_spam' } }, 'create');
    assert.equal(spamRes.status, 'settled');
    assert.equal(spamRes.decision.phase, 'failed');
    assert.equal(spamRes.decision.data.errorCode, 'INVALID_INPUT');

    // Missing mail fails cleanly.
    const missRes = await kind.act(agent, { cardId: 'c_miss', details: { title: '不存在邮件', messageId: 'm_404' } }, 'create');
    assert.equal(missRes.status, 'settled');
    assert.equal(missRes.decision.phase, 'failed');
    assert.equal(missRes.decision.data.errorCode, 'NOT_FOUND');

    // IAM missing refuses fail-closed.
    currentIam = null;
    assert.deepEqual(
      await kind.act(agent, { cardId: 'c_noiam', details: { title: '无身份' } }, 'create'),
      { status: 'refused', reason: 'access-denied' },
    );
    currentIam = makeLiveIam(addr('alice'), 'emp-1');

    // Valid creation persists todo with provenance='ai_assisted' and records created.
    const okRes = await kind.act(agent, {
      cardId: 'c_ok',
      details: { title: '跟进一季度预算', messageId: 'm_clean', dueDate: '2027-01-05', priority: 'high' },
    }, 'create');
    assert.equal(okRes.status, 'settled');
    assert.equal(okRes.decision.phase, 'created');
    const todoId = okRes.decision.data.todoId;
    assert.ok(todoId.startsWith('todo_'));
    const row = db.prepare('SELECT status, provenance FROM mail_todo WHERE account_id = ? AND todo_id = ?').get(live.accountId, todoId);
    assert.equal(row.status, 'open');
    assert.equal(row.provenance, 'ai_assisted');

    // Duplicate create is strictly idempotent.
    const dupRes = await kind.act(agent, {
      cardId: 'c_ok',
      details: { title: '跟进一季度预算', messageId: 'm_clean' },
    }, 'create');
    assert.equal(dupRes.decision.data.todoId, todoId);
    const totalTodos = db.prepare('SELECT COUNT(*) AS n FROM mail_todo WHERE account_id = ?').get(live.accountId).n;
    assert.equal(totalTodos, 1);

    // Cross-account reconcile is ignored.
    currentIam = makeLiveIam(addr('bob'), 'emp-2');
    kind.reconcile(agent, { cardId: 'c_ok' });
    assert.equal(actionCards.decisionsByCard.get('c_ok').phase, 'created');
    currentIam = makeLiveIam(addr('alice'), 'emp-1');

    // Decision missing accountHash is ignored by reconcile.
    actionCards.decisionsByCard.set('c_no_hash', {
      cardId: 'c_no_hash',
      action: MAIL_CREATE_TODO_ACTION,
      phase: 'created',
      data: { todoId, todoStatus: 'open' },
    });
    kind.reconcile(agent, { cardId: 'c_no_hash' });
    assert.equal(actionCards.decisionsByCard.get('c_no_hash').phase, 'created');

    // External update to 'done' triggers reconcile -> 'reconciled'.
    db.prepare('UPDATE mail_todo SET status = ? WHERE account_id = ? AND todo_id = ?').run('done', live.accountId, todoId);
    kind.reconcile(agent, { cardId: 'c_ok' });
    assert.equal(actionCards.decisionsByCard.get('c_ok').phase, 'reconciled');
    assert.equal(actionCards.decisionsByCard.get('c_ok').data.todoStatus, 'done');

    // External delete triggers reconcile -> 'deleted'.
    db.prepare('DELETE FROM mail_todo WHERE account_id = ? AND todo_id = ?').run(live.accountId, todoId);
    kind.reconcile(agent, { cardId: 'c_ok' });
    assert.equal(actionCards.decisionsByCard.get('c_ok').phase, 'reconciled');
    assert.equal(actionCards.decisionsByCard.get('c_ok').data.todoStatus, 'deleted');
  } finally {
    closeMailDatabase(db);
  }
});

test('F24 apply() unregisters actionCards kind on zymail conflict and re-registers on clearance', () => {
  const actionCards = makeFakeActionCardsService();
  let zymailClear = null;
  const ctx = {
    effect() {},
    inject(deps, cb) {
      if (deps.length === 1 && deps[0] === 'actionCards') {
        const d = cb({ actionCards });
        return d;
      }
      if (deps.length === 1 && deps[0] === 'zymail') {
        zymailClear = cb({ zymail: { pluginId: 'dsh-mail' } });
        return zymailClear;
      }
      return () => {};
    },
  };
  const instance = apply(ctx, { dbPath: ':memory:', mail: makeMailConfig() });
  try {
    assert.equal(actionCards.kinds.has(MAIL_CREATE_TODO_ACTION), false);
    zymailClear?.();
    assert.equal(actionCards.kinds.has(MAIL_CREATE_TODO_ACTION), true);
  } finally {
    instance.teardown();
  }
  assert.equal(actionCards.kinds.has(MAIL_CREATE_TODO_ACTION), false);
});

test('F24 MailActionCardBody renders all phases, dispatches create/dismiss, navigates, and falls back', async () => {
  const mod = loadClient();
  assert.equal(mod.MAIL_CREATE_TODO_ACTION, MAIL_CREATE_TODO_ACTION);
  assert.equal(typeof mod.MailActionCardBody, 'function');

  const navCalls = [];
  let panelOpens = 0;
  const store = {
    requestNavigation: (nav) => navCalls.push(nav),
    openMailPanel: () => { panelOpens += 1; return true; },
  };
  const acted = [];
  const baseProposal = {
    cardId: 'card_1',
    action: MAIL_CREATE_TODO_ACTION,
    title: '跟进一季度预算',
    brief: '登记至本机待办',
    details: { title: '跟进一季度预算', dueDate: '2027-01-05', priority: 'high' },
  };

  // Invalid details fall back cleanly.
  let renderer;
  act(() => {
    renderer = TestRenderer.create(React.createElement(mod.MailActionCardBody, {
      proposal: { ...baseProposal, details: { title: '' } },
      fallback: React.createElement('span', { 'data-testid': 'fallback' }, 'fallback-only'),
      act: async () => undefined,
      store,
    }));
  });
  assert.equal(textOf(renderer.toJSON()), 'fallback-only');

  // Unstarted card renders actions and dispatches create / dismiss.
  act(() => {
    renderer.update(React.createElement(mod.MailActionCardBody, {
      proposal: baseProposal,
      act: async (verb) => {
        acted.push(verb);
        return { status: 'refused', reason: 'access-denied' };
      },
      store,
    }));
  });
  assert.ok(textOf(renderer.toJSON()).includes('转为邮件待办'));
  assert.ok(textOf(renderer.toJSON()).includes('暂不需要'));
  await act(async () => {
    await renderer.root.findByProps({ 'data-testid': 'fmail-action-card-create-btn' }).props.onClick();
  });
  assert.deepEqual(acted, ['create']);
  assert.ok(textOf(renderer.toJSON()).includes('企业身份'));

  await act(async () => {
    await renderer.root.findByProps({ 'data-testid': 'fmail-action-card-dismiss-btn' }).props.onClick();
  });
  assert.deepEqual(acted, ['create', 'dismiss']);

  // Created/reconciled receipt + 查看待办 navigation.
  act(() => {
    renderer.update(React.createElement(mod.MailActionCardBody, {
      proposal: baseProposal,
      decision: {
        cardId: 'card_1',
        action: MAIL_CREATE_TODO_ACTION,
        phase: 'reconciled',
        data: { todoId: 'todo_abc', todoStatus: 'done' },
      },
      act: async () => undefined,
      store,
    }));
  });
  const receiptText = textOf(renderer.toJSON());
  assert.ok(receiptText.includes('#todo_abc'));
  assert.ok(receiptText.includes('已完成'));
  assert.ok(receiptText.includes('正文不回流模型'));
  act(() => {
    renderer.root.findByProps({ 'data-testid': 'fmail-action-card-view-todos' }).props.onClick();
  });
  assert.deepEqual(JSON.parse(JSON.stringify(navCalls)), [{ view: 'todos', todoId: 'todo_abc' }]);
  assert.equal(panelOpens, 1);
  act(() => renderer.unmount());
});

test('F24 cold-layer Skill reference exists, preserves SKILL.md frontmatter, and states 040G-Q2 boundary', () => {
  const skillMd = readFileSync(join(PKG_ROOT, 'skills/xiaoyuan-mail/SKILL.md'), 'utf8');
  assert.ok(skillMd.startsWith('---\nname: xiaoyuan-mail\ndescription: '));
  assert.ok(skillMd.includes('references/clarification-and-action-cards.md'));
  const refMd = readFileSync(join(PKG_ROOT, 'skills/xiaoyuan-mail/references/clarification-and-action-cards.md'), 'utf8');
  assert.ok(refMd.includes('ask_user_question'));
  assert.ok(refMd.includes('040G-Q2'));
  assert.ok(refMd.includes('forge-mail.create-todo'));
  assert.ok(refMd.includes('(Recommended)'));
});

test('F25 attachment-preview and office-kit-preview handle legacy Office, PDF sniff, missingFonts, and errors', async () => {
  assert.deepEqual(classifyAttachmentPreview({ fileName: 'report.doc', mimeType: DOC_MIME, byteSize: 1024 }), {
    previewable: true, kind: 'doc', mime: DOC_MIME, reason: null, supportsHighFidelity: true, requiresOfficeKit: true,
  });
  assert.deepEqual(classifyAttachmentPreview({ fileName: 'sheet.xls', mimeType: XLS_MIME, byteSize: 1024 }), {
    previewable: true, kind: 'xls', mime: XLS_MIME, reason: null, supportsHighFidelity: true, requiresOfficeKit: true,
  });
  assert.deepEqual(classifyAttachmentPreview({ fileName: 'deck.ppt', mimeType: PPT_MIME, byteSize: 1024 }), {
    previewable: true, kind: 'ppt', mime: PPT_MIME, reason: null, supportsHighFidelity: true, requiresOfficeKit: true,
  });
  assert.equal(classifyAttachmentPreview({ fileName: 'huge.doc', mimeType: DOC_MIME, byteSize: MAX_OFFICE_PREVIEW_BYTES + 1 }).reason, 'too_large_for_preview');
  assert.equal(classifyAttachmentPreview({ fileName: 'evil.svg', mimeType: 'image/svg+xml', byteSize: 100 }).previewable, false);
  assert.equal(OFFICE_KIT_EXTENSIONS.has('doc'), true);
  assert.equal(OFFICE_KIT_EXTENSIONS.has('svg'), false);

  const samplePdf = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\n%%EOF\n', 'utf8');
  let capturedInput = null;
  const converted = await renderOfficeAttachmentToPdf({
    officeKit: {
      async convert(input, signal) {
        capturedInput = { input, signal };
        const src = await input.source.read(signal, 1024);
        assert.equal(src.version, 'v1');
        assert.equal(src.bytes.byteLength, 5);
        return {
          pdf: samplePdf,
          missingFonts: ['方正仿宋', '  方正仿宋  ', 'Noto\u0007Sans', 'x'.repeat(120)],
          generation: 2,
          cacheKey: 'ck_1',
        };
      },
    },
    accountId: 'acc_1',
    messageId: 'm_1',
    attachmentId: 'a_1',
    extension: 'doc',
    buffer: Buffer.from('hello'),
    version: 'v1',
  });
  assert.equal(capturedInput.input.extension, 'doc');
  assert.equal(capturedInput.input.priority, 'foreground');
  assert.deepEqual(converted.missingFonts, ['方正仿宋', 'NotoSans', 'x'.repeat(80)]);
  assert.ok(converted.pdf.subarray(0, 4).toString('utf8') === '%PDF');

  // Non-PDF output rejected.
  await assert.rejects(
    () => renderOfficeAttachmentToPdf({
      officeKit: { async convert() { return { pdf: Buffer.from('<html>bad</html>'), missingFonts: [] }; } },
      accountId: 'acc_1', messageId: 'm_1', attachmentId: 'a_1', extension: 'doc', buffer: Buffer.from('x'), version: 'v1',
    }),
    (err) => err.details?.reason === 'corrupt-document',
  );

  // Missing officeKit maps to office-kit-unavailable.
  await assert.rejects(
    () => renderOfficeAttachmentToPdf({
      officeKit: null,
      accountId: 'acc_1', messageId: 'm_1', attachmentId: 'a_1', extension: 'doc', buffer: Buffer.from('x'), version: 'v1',
    }),
    (err) => err.details?.reason === 'office-kit-unavailable',
  );

  // Cancellation with non-AbortError reason (matching dsh-office-kit contract) and output-too-large/invalid-output mapping.
  const preAborted = new AbortController();
  preAborted.abort(new Error('caller-cancelled'));
  await assert.rejects(
    () => renderOfficeAttachmentToPdf({
      officeKit: { async convert() { throw new Error('must not run'); } },
      accountId: 'acc_1', messageId: 'm_1', attachmentId: 'a_1', extension: 'docx', buffer: Buffer.from('x'), version: 'v1', signal: preAborted.signal,
    }),
    (err) => err.name === 'AbortError' && err.code === 'ABORT_ERR',
  );
  const midAbort = new AbortController();
  const customReason = new Error('mid-flight-cancelled');
  await assert.rejects(
    () => renderOfficeAttachmentToPdf({
      officeKit: {
        async convert(_req, signal) {
          midAbort.abort(customReason);
          throw signal.reason;
        },
      },
      accountId: 'acc_1', messageId: 'm_1', attachmentId: 'a_1', extension: 'docx', buffer: Buffer.from('x'), version: 'v1', signal: midAbort.signal,
    }),
    (err) => err.name === 'AbortError' && err.code === 'ABORT_ERR',
  );
  await assert.rejects(
    () => renderOfficeAttachmentToPdf({
      officeKit: { async convert() { throw Object.assign(new Error('too big'), { code: 'output-too-large' }); } },
      accountId: 'acc_1', messageId: 'm_1', attachmentId: 'a_1', extension: 'docx', buffer: Buffer.from('x'), version: 'v1',
    }),
    (err) => err.code === 'INVALID_INPUT' && err.details?.reason === 'too-large-for-preview',
  );
  await assert.rejects(
    () => renderOfficeAttachmentToPdf({
      officeKit: { async convert() { throw Object.assign(new Error('bad pdf'), { code: 'invalid-output' }); } },
      accountId: 'acc_1', messageId: 'm_1', attachmentId: 'a_1', extension: 'docx', buffer: Buffer.from('x'), version: 'v1',
    }),
    (err) => err.code === 'INVALID_INPUT' && err.details?.reason === 'corrupt-document',
  );
});

test('F24 client.apply() registers MAIL_CREATE_TODO_ACTION even when actionCards injects before /availability resolves', async () => {
  const registered = [];
  let disposed = 0;
  const cleanups = [];
  const mod = loadClient({
    fetch: async (url) => {
      if (String(url).includes('/availability')) {
        return new Response(JSON.stringify({ visible: true, reachable: true, reason: 'ok' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ visible: true, bound: false, auth: { state: 'needs-login', reason: 'initial' }, capabilities: {} }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const actionCards = {
    register(entry) {
      registered.push(entry);
      return () => { disposed += 1; };
    },
  };
  const ctx = {
    slots: {
      register() { return () => {}; },
      inject(_name, fn) { fn(); return () => {}; },
    },
    locale: { register() { return () => {}; } },
    inject(deps, cb) {
      if (deps.length === 1 && deps[0] === 'actionCards') return cb({ actionCards });
      return () => {};
    },
    effect(fn) {
      const d = fn?.();
      if (typeof d === 'function') cleanups.push(d);
    },
  };
  try {
    mod.apply(ctx);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(registered.length, 1);
    assert.equal(registered[0].action, MAIL_CREATE_TODO_ACTION);
  } finally {
    for (const c of cleanups) c();
  }
  assert.equal(disposed, 1);
});

test('F25 preview route serves officeKit PDF with missingFonts, reports highFidelityAvailable, cancels on res close, and skips startup calls', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fmail-f25-'));
  let convertCalls = 0;
  let lastSignalAbortedOnClose = false;
  let holdConvert = null;
  const pdfBytes = Buffer.from('%PDF-1.4\n%%EOF\n', 'utf8');
  const docxBuf = buildMinimalDocxBuffer('测试正文');
  const docBuf = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x01]);
  const transport = createFakeTransport();
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2027-01-01T00:00:00.000Z' });
  let officeKit = {
    async convert(input, signal) {
      convertCalls += 1;
      await input.source.read(signal, MAX_OFFICE_PREVIEW_BYTES);
      if (holdConvert) {
        await holdConvert(signal);
        lastSignalAbortedOnClose = Boolean(signal?.aborted);
      }
      return { pdf: pdfBytes, missingFonts: ['方正仿宋'] };
    },
  };
  const iam = {
    getSession: () => ({
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-1' },
    }),
    getIdentityProfile: () => ({ email: addr('alice') }),
    resolveIdentityProfile: async () => ({ email: addr('alice') }),
    watch: () => (async function* () {})(),
  };
  let connectionInjected = false;
  const connection = {
    admit() {
      if (!connectionInjected) throw new Error('missing inject');
      return { peer: { principal: { kind: 'owner' } } };
    },
  };
  const scope = { iam, officeKit, connection, 'connection:authentication': {} };
  const ctx = {
    get: (n) => (n === 'iam' ? iam : n === 'officeKit' ? officeKit : n === 'connection' ? connection : null),
    effect() {},
    inject(deps, cb) {
      if (!deps.every((d) => Object.prototype.hasOwnProperty.call(scope, d))) return () => {};
      if (deps.includes('connection') && deps.includes('connection:authentication')) connectionInjected = true;
      return cb(scope);
    },
    on() { return () => {}; },
  };
  const inst = apply(ctx, {
    dbPath: join(dir, 'mail.sqlite'),
    attachmentRootDir: join(dir, 'attachments'),
    mail: makeMailConfig(),
    transport,
    officeKit,
  });
  try {
    // P12: zero officeKit work on startup.
    assert.equal(convertCalls, 0);
    const live = resolveLiveIamAccount({ iam, mailConfig: makeMailConfig(), clock: () => Date.now() });
    ensureAccountBinding(inst.db, {
      accountId: live.accountId,
      employeeScope: live.employeeScope,
      mailboxEmail: live.canonicalEmail,
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    await inst.authController.startLogin(live);
    await new Promise((r) => setTimeout(r, 20));
    transport.seedAttachmentBytes(live.accountId, 'srv_a', 'att_doc', { buffer: docBuf, contentType: DOC_MIME, fileName: '预算.doc' });
    transport.seedAttachmentBytes(live.accountId, 'srv_a', 'att_docx', { buffer: docxBuf, contentType: DOCX_MIME, fileName: '说明.docx' });
    inst.db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 1, '2027-01-01T00:00:00.000Z')`,
    ).run(live.accountId);
    inst.db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state,
         spam_source, spam_rule_version, from_addr, to_json, cc_json, subject,
         body_text, received_at, raw_headers_whitelist_json, attachments_json, updated_at
       ) VALUES (?, 'm_att', 1, 'srv_a', 'inbox', 'clean', 'folder_role', 'v1', ?, '[]', '[]', '附件测试', 'body', '2027-01-01T00:00:00.000Z', '{}', ?, '2027-01-01T00:00:00.000Z')`,
    ).run(
      live.accountId,
      addr('sender'),
      JSON.stringify([
        { id: 'att_doc', fileName: '预算.doc', mimeType: DOC_MIME, byteSize: docBuf.byteLength, isInline: false, kind: 'attachment' },
        { id: 'att_docx', fileName: '说明.docx', mimeType: DOCX_MIME, byteSize: docxBuf.byteLength, isInline: false, kind: 'attachment' },
      ]),
    );

    // Fast OOXML preview reports highFidelityAvailable=true.
    const fastDocx = await invokeRoute(inst.handler, { url: '/mail/v1/messages/m_att/attachments/att_docx/preview' });
    assert.equal(fastDocx.statusCode, 200);
    assert.equal(JSON.parse(fastDocx.bodyText).highFidelityAvailable, true);
    assert.equal(convertCalls, 0);

    // Legacy .doc preview invokes officeKit and sets headers.
    const docResp = await invokeRoute(inst.handler, { url: '/mail/v1/messages/m_att/attachments/att_doc/preview' });
    assert.equal(docResp.statusCode, 200);
    assert.equal(docResp.headers['content-type'], 'application/pdf');
    assert.equal(docResp.headers['x-fmail-preview-engine'], 'office-kit');
    assert.deepEqual(JSON.parse(decodeURIComponent(docResp.headers['x-fmail-missing-fonts'])), ['方正仿宋']);
    assert.equal(convertCalls, 1);

    // OOXML explicit high-fidelity mode also invokes officeKit.
    const hiDocx = await invokeRoute(inst.handler, { url: '/mail/v1/messages/m_att/attachments/att_docx/preview?mode=high-fidelity' });
    assert.equal(hiDocx.statusCode, 200);
    assert.equal(hiDocx.headers['x-fmail-preview-engine'], 'office-kit');
    assert.equal(convertCalls, 2);

    // Response close before writableEnded aborts officeKit signal without writing headers.
    let headWrites = 0;
    let ended = false;
    holdConvert = (sig) => new Promise((resolveHold) => {
      sig.addEventListener('abort', () => resolveHold(), { once: true });
      setTimeout(() => { resClose.emit('close'); }, 5);
    });
    const reqClose = Readable.from([]);
    reqClose.method = 'GET';
    reqClose.url = '/mail/v1/messages/m_att/attachments/att_doc/preview';
    reqClose.headers = { host: '127.0.0.1:4000' };
    const resClose = new Writable({ write(_c, _e, cb) { cb(); } });
    resClose.writeHead = () => { headWrites += 1; };
    resClose.end = () => { ended = true; };
    await inst.handler(reqClose, resClose);
    holdConvert = null;
    assert.equal(lastSignalAbortedOnClose, true);
    assert.equal(headWrites, 0);
    assert.equal(ended, false);

    // Unavailable engine returns honest 503 office-kit-unavailable.
    officeKit.convert = undefined;
    const unavail = await invokeRoute(inst.handler, { url: '/mail/v1/messages/m_att/attachments/att_doc/preview' });
    assert.equal(unavail.statusCode, 503);
    assert.equal(JSON.parse(unavail.bodyText).error.details.reason, 'office-kit-unavailable');
  } finally {
    inst.teardown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F25 AttachmentLightbox supports high-fidelity toggle, missingFonts banner, OOXML fallback, and legacy error', async () => {
  const createdUrls = [];
  const revokedUrls = [];
  const fakeUrl = {
    createObjectURL: () => {
      const u = `blob:mock/${createdUrls.length + 1}`;
      createdUrls.push(u);
      return u;
    },
    revokeObjectURL: (u) => { revokedUrls.push(u); },
  };
  let fetchImpl = async () => { throw new Error('unexpected fetch'); };
  const mod = loadClient({
    URL: fakeUrl,
    fetch: (url, init) => fetchImpl(url, init),
  });

  const store = {
    getSnapshot: () => ({ bootstrap: { capabilities: { supportsNativeFileActions: true } } }),
    subscribe: () => () => {},
  };

  // 1. OOXML fast -> toggle to high-fidelity -> engine unavailable -> auto fallback to fast with notice.
  fetchImpl = async (url) => {
    if (String(url).includes('mode=high-fidelity')) {
      return new Response(JSON.stringify({ error: { code: 'TRANSPORT_UNAVAILABLE', details: { reason: 'office-kit-unavailable' } } }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({
      preview: { kind: 'docx', truncated: false, stats: { paragraphCount: 1, tableCount: 0, charCount: 4 }, blocks: [{ type: 'paragraph', runs: [{ text: '正文示例' }] }] },
      highFidelityAvailable: true,
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(React.createElement(mod.AttachmentLightbox, {
      store,
      messageId: 'm_1',
      attachment: { id: 'a_docx', fileName: '方案.docx', mimeType: DOCX_MIME, byteSize: 2048, isInline: false, kind: 'attachment' },
      attachments: [],
      onClose: () => {},
    }));
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  assert.ok(renderer.root.findByProps({ 'data-testid': 'fmail-lightbox-mode-toggle' }));
  await act(async () => {
    renderer.root.findByProps({ 'data-testid': 'fmail-lightbox-mode-hifi' }).props.onClick();
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  assert.ok(textOf(renderer.toJSON()).includes('高保真版式引擎暂不可用，已切换为极速结构预览'));

  // 2. Legacy .doc renders PDF with missingFonts banner and revokes blob URL on unmount.
  fetchImpl = async () => new Response(new TextEncoder().encode('%PDF-1.4\n%%EOF'), {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'x-fmail-preview-engine': 'office-kit',
      'x-fmail-missing-fonts': encodeURIComponent(JSON.stringify(['方正仿宋'])),
    },
  });
  await act(async () => {
    renderer.update(React.createElement(mod.AttachmentLightbox, {
      store,
      messageId: 'm_1',
      attachment: { id: 'a_doc', fileName: '预算.doc', mimeType: DOC_MIME, byteSize: 4096, isInline: false, kind: 'attachment' },
      attachments: [],
      onClose: () => {},
    }));
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const docText = textOf(renderer.toJSON());
  assert.ok(docText.includes('高保真只读预览 · 宏已禁用'));
  assert.ok(docText.includes('本机缺少字体（方正仿宋），已自动代渲染 · 原文件未修改'));
  assert.equal(createdUrls.length, 1);

  // 3. Legacy .doc when officeKit unavailable shows honest open/save-as guidance.
  fetchImpl = async () => new Response(JSON.stringify({ error: { code: 'TRANSPORT_UNAVAILABLE', details: { reason: 'office-kit-unavailable' } } }), {
    status: 503,
    headers: { 'content-type': 'application/json' },
  });
  await act(async () => {
    renderer.update(React.createElement(mod.AttachmentLightbox, {
      store,
      messageId: 'm_1',
      attachment: { id: 'a_doc2', fileName: '旧版.doc', mimeType: DOC_MIME, byteSize: 4096, isInline: false, kind: 'attachment' },
      attachments: [],
      onClose: () => {},
    }));
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  assert.ok(textOf(renderer.toJSON()).includes('当前环境暂不支持旧版 Office 高保真预览'));
  assert.ok(revokedUrls.includes(createdUrls[0]));
  act(() => renderer.unmount());
});
