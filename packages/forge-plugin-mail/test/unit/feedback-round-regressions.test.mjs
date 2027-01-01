import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  createHandoffConfirmGrants,
  evaluateContextEgress,
  formatEgressTimestamp,
} from '../../src/domain/context-egress.mjs';
import { createDraft, formatReplyForwardSubject, getDraft } from '../../src/domain/drafts.mjs';
import { sanitizeComposeHtml } from '../../src/domain/html-sanitizer.mjs';
import { serializeMailReference } from '../../src/domain/references.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const CLIENT_FILE = join(PKG_ROOT, 'lib/client.js');
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

test('formatReplyForwardSubject strips stacked EN/CN reply and forward prefixes', () => {
  assert.equal(formatReplyForwardSubject('Re: 回复: 转发: 转发: Fw: 移动告警', 'reply'), 'Re: 移动告警');
  assert.equal(formatReplyForwardSubject('RE：答复：FW: 预算方案', 'forward'), 'Fwd: 预算方案');
  assert.equal(formatReplyForwardSubject('普通主题', 'reply'), 'Re: 普通主题');
  assert.equal(formatReplyForwardSubject('Re:   ', 'reply'), 'Re:');
  assert.equal(formatReplyForwardSubject('转发：', 'forward'), 'Fwd:');
});

test('createDraft normalizes stacked reply subject and formats rich ReferenceQuote without raw > markers', () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_fb',
      employeeScope: 'https://iam.corp.example:emp-1',
      mailboxEmail: addr('alice'),
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES ('acc_fb', 'inbox', '收件箱', 'inbox', 1, '2027-01-01T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state,
         spam_source, spam_rule_version, from_addr, to_json, cc_json, subject,
         body_text, received_at, raw_headers_whitelist_json, updated_at
       ) VALUES (
         'acc_fb', 'm_fb1', 1, 'srv_1', 'inbox', 'clean',
         'folder_role', 'v1', ?, '[]', '[]', '回复: 转发: 转发: Fw: 移动作业告警',
         ?, '2026-12-29T01:48:42.000Z', '{}', '2027-01-01T00:00:00.000Z'
       )`,
    ).run(addr('sender'), '彭总好：\n\n请安排人员接手。');

    const created = createDraft(db, {
      accountId: 'acc_fb',
      employeeScope: 'https://iam.corp.example:emp-1',
      fromEmail: addr('alice'),
      input: {
        kind: 'reply',
        sourceMessageId: 'm_fb1',
        text: 'test',
        html: '<p>test</p>',
      },
      nowIso: '2027-01-01T04:00:00.000Z',
    });
    const draft = getDraft(db, { accountId: 'acc_fb', draftId: created.draftId });
    assert.equal(draft.subject, 'Re: 移动作业告警');
    assert.ok(draft.html.includes('<blockquote class="ReferenceQuote"><p><strong>原始邮件</strong></p>'));
    assert.equal(draft.html.includes('&gt; 彭总好'), false);
    assert.equal(draft.html.includes('---------- 原始邮件 ----------'), false);
    assert.ok(draft.text.includes('---------- 原始邮件 ----------\n> 彭总好：'));
  } finally {
    closeMailDatabase(db);
  }
});

test('compose-helpers excludes quote/signature from word count and round-trips formatted ReferenceQuote cleanly', async () => {
  const src = readFileSync(join(PKG_ROOT, 'src/ui/compose-helpers.ts'), 'utf8');
  assert.match(src, /export function stripQuotedAndSignatureForStats/u);
  assert.match(src, /export function formatQuotedPlainBlockToHtml/u);

  const esbuild = (await import('esbuild')).default;
  const built = await esbuild.build({
    entryPoints: [join(PKG_ROOT, 'src/ui/compose-helpers.ts')],
    bundle: false,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  const mod = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`);

  const longQuote = `test\n\n---------- 原始邮件 ----------\n> ${'重要内容'.repeat(250)}`;
  assert.deepEqual(mod.calculateComposeStats(longQuote), { words: 1, readingMinutes: 1 });
  assert.deepEqual(mod.calculateComposeStats('你好世界\n\n-- \n张三\n技术部'), { words: 4, readingMinutes: 1 });

  const richHtml = mod.plainTextToComposeHtml('收到\n\n---------- 原始邮件 ----------\n> 第一段\n> \n> 第二段');
  assert.ok(richHtml.includes('<blockquote class="ReferenceQuote"><p><strong>原始邮件</strong></p><p>第一段</p><p>第二段</p></blockquote>'));
  const sanitized = sanitizeComposeHtml(richHtml).html;
  assert.ok(sanitized.includes('class="ReferenceQuote"'));
  assert.equal(sanitized.includes('&gt; 第一段'), false);

  const roundTripped = mod.composeHtmlToPlainText(sanitized);
  assert.ok(roundTripped.startsWith('收到\n\n---------- 原始邮件 ----------\n> 第一段'));
  assert.ok(roundTripped.includes('> 第二段'));
  assert.equal(roundTripped.includes('> > '), false);
});

test('formatEgressTimestamp renders readable Beijing time and handoffConfirmGrants honors TTL & connectionSeq', async () => {
  assert.equal(formatEgressTimestamp('2026-12-29T01:48:42.000Z'), '2026-12-29 09:48');
  assert.equal(formatEgressTimestamp('invalid-date'), 'invalid-date');

  let now = 1_000_000;
  const grants = createHandoffConfirmGrants({ clock: () => now, ttlMs: 10_000 });
  grants.grant({ accountId: 'acc_1', messageId: 'm_1', connectionSeq: 3 });
  assert.equal(grants.isGranted({ accountId: 'acc_1', messageId: 'm_1', connectionSeq: 3 }), true);
  assert.equal(grants.isGranted({ accountId: 'acc_1', messageId: 'm_1', connectionSeq: 4 }), false);
  now += 10_001;
  assert.equal(grants.isGranted({ accountId: 'acc_1', messageId: 'm_1', connectionSeq: 3 }), false);

  const RULE_VERSION = `sha256:${'a'.repeat(64)}`;
  const allowPolicy = {
    contentScanInfo: () => ({ state: 'verified', ruleSetVersion: RULE_VERSION, maxPayloadBytes: 1_048_576 }),
    scanContent: () => ({ state: 'verified', ruleSetVersion: RULE_VERSION, hard: [], confirm: [], soft: [], skipped: [], truncated: false }),
  };
  const egress = evaluateContextEgress({
    policy: allowPolicy,
    entries: [{
      id: 'm_1',
      spamState: 'clean',
      subject: '测试时间格式',
      from: addr('alice'),
      receivedAt: '2026-12-29T01:48:42.000Z',
      text: '正文内容',
    }],
  });
  assert.equal(egress.allowed, true);
  assert.ok(egress.text.includes('时间：2026-12-29 09:48'));
  assert.equal(egress.text.includes('2026-12-29T01:48:42.000Z'), false);

  // Confirm grant lets serializeMailReference pass a confirm_required message without re-blocking.
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_g',
      employeeScope: 'https://iam.corp.example:emp-g',
      mailboxEmail: addr('alice'),
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES ('acc_g', 'inbox', '收件箱', 'inbox', 1, '2027-01-01T00:00:00.000Z')`,
    ).run();
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, spam_state,
         spam_source, spam_rule_version, from_addr, to_json, cc_json, subject,
         body_text, received_at, raw_headers_whitelist_json, updated_at
       ) VALUES (
         'acc_g', 'm_g1', 1, 'srv_g1', 'inbox', 'clean',
         'folder_role', 'v1', ?, '[]', '[]', '敏感确认邮件',
         '含需确认内容', '2026-12-29T01:48:42.000Z', '{}', '2027-01-01T00:00:00.000Z'
       )`,
    ).run(addr('sender'));
    const policy = {
      contentScanInfo: () => ({ state: 'verified', ruleSetVersion: RULE_VERSION, maxPayloadBytes: 1_048_576 }),
      scanContent: () => ({
        state: 'verified',
        ruleSetVersion: RULE_VERSION,
        hard: [],
        confirm: [{ rule: 'DEMO_WARN', field: 'text', excerpt: '***' }],
        soft: [],
        skipped: [],
        truncated: false,
      }),
    };
    await assert.rejects(() => serializeMailReference({
      db, accountId: 'acc_g', ref: 'forge-mail:msg:m_g1', getPolicy: () => policy, localOnly: true, connectionSeq: 1, clock: () => now,
    }));
    const activeGrants = createHandoffConfirmGrants({ clock: () => now, ttlMs: 60_000 });
    activeGrants.grant({ accountId: 'acc_g', messageId: 'm_g1', connectionSeq: 1 });
    const okRef = await serializeMailReference({
      db,
      accountId: 'acc_g',
      ref: 'forge-mail:msg:m_g1',
      getPolicy: () => policy,
      handoffConfirmGrants: activeGrants,
      localOnly: true,
      connectionSeq: 1,
      clock: () => now,
    });
    assert.ok(okRef.text.includes('时间：2026-12-29 09:48'));
  } finally {
    closeMailDatabase(db);
  }
});

test('Reader eliminates 暗纸 label, moves paper toggle into 更多 menu, and prevents toolbar wrapping at fmail-detail <= 640px', () => {
  const readerSrc = readFileSync(join(PKG_ROOT, 'src/ui/Reader.tsx'), 'utf8');
  const listReaderCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/list-reader.css'), 'utf8');
  const workbenchCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/workbench.css'), 'utf8');
  assert.equal(readerSrc.includes('暗纸'), false);
  assert.match(readerSrc, /深色纸面/u);
  assert.match(readerSrc, /浅色纸面/u);
  assert.match(listReaderCss, /\.fmail-root \.fmail-reader-actions\s*\{[^}]*flex-wrap:\s*nowrap/s);
  assert.match(listReaderCss, /@container fmail-detail \(max-width: 640px\)/u);
  assert.match(workbenchCss, /@container fmail-detail \(max-width: 640px\)/u);
});

test('client.ts inserts native ReferenceChipNode via addReferences + concise prompt and never calls submit()', async () => {
  const source = readFileSync(CLIENT_FILE, 'utf8');
  let captured = null;
  const react = new Proxy({
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: Symbol.for('react.fragment'),
    forwardRef: (r) => r,
    useState: (i) => [typeof i === 'function' ? i() : i, () => {}],
    useRef: (i) => ({ current: i }),
    useEffect: (fn) => { if (typeof fn === 'function') fn(); },
    useLayoutEffect: () => {},
    useCallback: (cb) => cb,
    useMemo: (f) => f(),
    useId: () => 'fb-id',
  }, { get: (t, k) => (k in t ? t[k] : () => {}) });

  const sandbox = {
    window: {
      __ModuleLoader__: { load(def) { captured = def; } },
      addEventListener() {},
      removeEventListener() {},
    },
    document: {
      hidden: false,
      head: { appendChild() {} },
      querySelector: () => null,
      createElement: () => ({ tagName: 'STYLE', dataset: {}, textContent: '', remove() {} }),
      addEventListener() {},
      removeEventListener() {},
    },
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    fetch: async (url) => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(String(url).includes('/availability') ? { visible: true, reachable: true, reason: 'ok' } : {}),
    }),
    URL,
    AbortController,
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(source, sandbox, { filename: CLIENT_FILE });
  const exported = captured.factory((name) => {
    if (name === 'react') return react;
    throw new Error(`unexpected import ${name}`);
  });

  const calls = [];
  const bindingCtx = { id: 'ctx-1' };
  const shell = {
    addReferences(refs) { calls.push({ op: 'addReferences', refs: JSON.parse(JSON.stringify(refs)) }); return true; },
    actions: {
      captureInsertion: () => ({ start: 1, end: 1, draftRev: 2 }),
      insertText(text, span) { calls.push({ op: 'insertText', text, span }); return true; },
      persistDraft() { calls.push({ op: 'persistDraft' }); },
      submit() { throw new Error('submit must never be called'); },
    },
    focus() { calls.push({ op: 'focus' }); },
  };
  const declared = new Map();
  const regs = [];
  const ctx = {
    slots: {
      inject(name, cb) { declared.set(name, cb); return () => {}; },
      register(opts, comp) {
        regs.push({ opts, comp });
        if (opts.children) for (const ch of Object.keys(opts.children)) declared.get(ch)?.();
        return () => {};
      },
    },
    inject(deps, cb) {
      if (deps.includes('conversation') && deps.includes('sessions')) {
        return cb({
          conversation: { input: { for: (target) => (target === bindingCtx ? shell : null) } },
          sessions: {
            getActiveSessionId: () => 'sid_1',
            binding: (sid) => (sid === 'sid_1' ? { ctx: bindingCtx } : null),
          },
        });
      }
      return undefined;
    },
    effect(fn) { fn(); },
  };
  exported.apply(ctx);
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
  for (const name of ['main', exported.MAIL_EMBEDDED_CONVERSATION_SLOT]) declared.get(name)?.();
  const mainReg = regs.find((r) => r.opts.name === 'main');
  const store = mainReg.comp({
    usePanelInfo: (s) => s({ activePanelId: exported.MAIN_PANEL_KEY }),
  }).children[0].props.store;

  const ref = { source: 'forge-mail', ref: 'forge-mail:msg:m_1', label: '季度总结', appearance: 'file', clipboardText: '邮件：季度总结' };
  const outcome = await store.handoffToChatDraft({
    prompt: '@[季度总结](forge-mail:msg:m_1) 请总结核心结论。',
    shortPrompt: '请总结核心结论。',
    reference: ref,
  });
  assert.equal(outcome, 'draft');
  assert.deepEqual(calls[0], { op: 'addReferences', refs: [ref] });
  assert.equal(calls[1].op, 'insertText');
  assert.equal(calls[1].text, '请总结核心结论。');
  assert.equal(calls.some((c) => c.op === 'persistDraft'), true);
});

test('all DSH native AI entry points unify label to AI star + 小原 with Scheme C macOS short-verb tooltips', () => {
  const uiChecks = [
    ['src/ui/App.tsx', ["aria-label={snap.embeddedChat?.open ? '收起小原对话' : '展开小原对话'}", "title={!isConnected ? '重新验证邮箱后可使用小原对话' : (snap.embeddedChat?.open ? '收起小原对话' : '展开小原对话')}"]],
    ['src/ui/Reader.tsx', ["title={hasLinkedSession ? '问小原 · 继续讨论' : '问小原 · 总结或拟稿'}", "aria-label={hasLinkedSession ? '问小原 · 继续讨论' : '问小原 · 总结或拟稿'}", "<span>{handoffBusy ? '检查中…' : '小原'}</span>"]],
    ['src/ui/QuickOverlay.tsx', ['title="问小原 · 总结或拟稿"', 'aria-label="问小原 · 总结或拟稿"', '<span>小原</span>']],
    ['src/ui/BriefingDrawer.tsx', ['title="问小原 · 解读晨报"', 'aria-label="问小原 · 解读晨报"', '<span>小原</span>']],
    ['src/ui/TodosPanel.tsx', ['title="问小原 · 协助推进"', 'aria-label="问小原 · 协助推进"', '<span>小原</span>']],
    ['src/ui/TodayWorkbench.tsx', ['title="问小原 · 总结或拟稿"', 'title="问小原 · 协助推进"']],
    ['src/ui/GlobalSearchModal.tsx', ['title="问小原 · 总结或拟稿"', "<span>{handoffBusy ? '检查中…' : '小原'}</span>"]],
    ['src/ui/KnowledgeWorkbench.tsx', ['title="问小原 · 延伸问答"', 'title="问小原 · 总结或拟稿"']],
    ['src/ui/native-context-menu.ts', ["label: '小原'", "label: '在新对话中问小原'"]],
    ['src/ui/MailEmbeddedChatPane.tsx', ['点击任意邮件上的「小原」或右上角「+」']],
    ['src/ui/Settings.tsx', ['点击「小原」时在当前页面展开对话栏']],
  ];
  for (const [rel, patterns] of uiChecks) {
    const src = readFileSync(join(PKG_ROOT, rel), 'utf8');
    for (const pat of patterns) {
      assert.equal(src.includes(pat), true, `${rel} must include ${pat}`);
    }
    assert.equal(src.includes('<span>交给小原</span>'), false, `${rel} must not use 交给小原 button`);
    assert.equal(src.includes('<span>研判</span>'), false, `${rel} must not use 研判 button`);
    assert.equal(src.includes('fmail-reader-ai-'), false, `${rel} must not keep dual AI label spans`);
  }
  const listReaderCss = readFileSync(join(PKG_ROOT, 'src/ui/styles/list-reader.css'), 'utf8');
  assert.equal(listReaderCss.includes('fmail-reader-ai-'), false);
});
