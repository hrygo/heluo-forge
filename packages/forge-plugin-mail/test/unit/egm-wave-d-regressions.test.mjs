import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  computeToolMetrics,
} from '../../../../scripts/lib/resident-context-meter.mjs';
import {
  getBriefingScheduleState,
  LEGACY_MAIL_BRIEFING_SCHEDULE_PROMPT,
  MAIL_BRIEFING_SCHEDULE_PROMPT,
  scheduleTagForAccount,
  upsertBriefingSchedule,
} from '../../src/domain/briefing-schedule.mjs';
import { createPriorityRule } from '../../src/domain/priority-rules.mjs';
import { createCustomTemplate } from '../../src/domain/templates.mjs';
import { createTodo } from '../../src/domain/todos.mjs';
import { describeResidentContext } from '../../src/resident-context.mjs';
import { ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { buildMailTools } from '../../src/tools.mjs';
import { formatByteSize } from '../../src/ui/format-utils.ts';
import { ToolArgsError, validateJsonSchemaValue } from '../../src/tool-schema-validator.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function hasUndefined(val) {
  if (val === undefined) return true;
  if (!val || typeof val !== 'object') return false;
  if (Array.isArray(val)) return val.some(hasUndefined);
  return Object.keys(val).some((k) => hasUndefined(val[k]));
}

test('EGM Wave D: consolidates mail read-only tools 7 -> 2 with zero param overlap and >=200 token savings', () => {
  const toolNamesJson = JSON.parse(readFileSync(resolve(PKG_ROOT, 'src/shared/tool-names.json'), 'utf8'));
  assert.deepEqual(toolNamesJson, ['forge_mail_query', 'forge_mail_read_context']);

  const manifest = describeResidentContext();
  const runtimeDefs = buildMailTools({});
  assert.equal(manifest.tools.length, 2);
  assert.equal(runtimeDefs.length, 2);
  assert.deepEqual(
    runtimeDefs.map((d) => d.name),
    ['forge_mail_query', 'forge_mail_read_context'],
  );

  // Param uniqueness ratio across all registered tools must be 1.0 (zero overlap).
  const allParams = [];
  for (const def of runtimeDefs) {
    allParams.push(...Object.keys(def.parameters?.properties ?? {}));
  }
  const uniqueParams = new Set(allParams);
  assert.equal(uniqueParams.size / allParams.length, 1, 'tools must have zero overlapping parameter names');

  const queryMetrics = computeToolMetrics({
    name: runtimeDefs[0].name,
    description: runtimeDefs[0].description,
    parameters: runtimeDefs[0].parameters,
    loadingTier: 'resident',
    registrationMode: 'static',
  });
  // Pre-Wave-D 6 separate query tools summed to 605 tokens; consolidated query tool must save >= 200 tokens.
  assert.ok(queryMetrics.tokens <= 400, `expected forge_mail_query <= 400 tokens, got ${queryMetrics.tokens}`);
  assert.ok(605 - queryMetrics.tokens >= 200, `expected >= 200 token savings vs 605 baseline, saved ${605 - queryMetrics.tokens}`);
});

test('EGM Wave D: forge_mail_query validates view strictly and emits exact presentationMeta.kind across all 6 views', async () => {
  const db = openMailDatabase(':memory:');
  try {
    const email = addr('alice');
    const accountId = 'acct_wave_d';
    ensureAccountBinding(db, {
      accountId,
      employeeScope: 'https://iam.corp.example:emp-wave-d-1',
      mailboxEmail: email,
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    const tools = buildMailTools({
      db,
      resolveIdentity: () => ({
        ok: true,
        iamIssuer: 'https://iam.corp.example',
        iamSubject: 'emp-wave-d-1',
        canonicalEmail: email,
        accountId,
      }),
      authController: { getAuthSnapshot: () => ({ state: 'connected', email }) },
      getPolicy: () => ({
        scanContent: () => ({ hard: [], confirm: [], soft: [] }),
        evaluate: () => ({ action: 'allow', ruleIds: [] }),
        evaluateText: () => ({ action: 'allow', ruleIds: [] }),
      }),
      getMailConfig: () => ({ webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' }),
      ensureBinding: () => accountId,
      clock: () => Date.parse('2027-01-01T08:00:00.000Z'),
    });
    const queryTool = tools.find((t) => t.name === 'forge_mail_query');
    assert.ok(queryTool);

    await assert.rejects(() => queryTool.execute({}), (err) => err instanceof ToolArgsError);
    await assert.rejects(() => queryTool.execute({ view: 'unknown' }), (err) => err instanceof ToolArgsError);
    await assert.rejects(() => queryTool.execute({ view: 'status', extraField: true }), (err) => err instanceof ToolArgsError);

    const expectedKinds = [
      ['status', { view: 'status' }, 'mail-status'],
      ['today', { view: 'today' }, 'mail-today'],
      ['search', { view: 'search', q: 'hello' }, 'mail-search'],
      ['briefing', { view: 'briefing' }, 'mail-briefing'],
      ['todos', { view: 'todos' }, 'mail-todos'],
      ['knowledge', { view: 'knowledge' }, 'mail-knowledge'],
    ];
    for (const [view, args, expectedKind] of expectedKinds) {
      const out = await queryTool.execute(args);
      assert.equal(out.ok, true, `view=${view} must succeed`);
      assert.equal(out.view, view, `view=${view} must echo view`);
      assert.deepEqual(validateJsonSchemaValue(queryTool.output.schema, out, ''), [], `view=${view} schema`);
      assert.equal(hasUndefined(out), false, `view=${view} must contain zero undefined values`);
      const meta = queryTool.output.presentationMeta(args, out);
      assert.equal(meta.kind, expectedKind, `view=${view} presentationMeta.kind`);
    }
  } finally {
    db.close();
  }
});

test('EGM Wave D: briefing schedule writes forge_mail_query prompt and recognizes legacy forge_mail_briefing tasks', async () => {
  const db = openMailDatabase(':memory:');
  try {
    const email = addr('owner');
    const accountId = 'acct_sched_wd';
    ensureAccountBinding(db, {
      accountId,
      employeeScope: 'https://iam.corp.example:emp-sched-wd',
      mailboxEmail: email,
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    assert.ok(MAIL_BRIEFING_SCHEDULE_PROMPT.includes('forge_mail_query'));
    assert.ok(LEGACY_MAIL_BRIEFING_SCHEDULE_PROMPT.includes('forge_mail_briefing'));

    const rows = new Map();
    const fakeSchedule = {
      async list() {
        return { items: [...rows.values()], total: rows.size, nextOffset: null };
      },
      async view({ id }) {
        return rows.get(id) ?? null;
      },
      async create({ title, prompt, timing, target }) {
        const id = `sched_${rows.size + 1}`;
        const row = { id, title, prompt, ...timing, status: 'active', target, updatedAt: 'v1' };
        rows.set(id, row);
        return row;
      },
      async edit({ id, action, patch = {} }) {
        if (action === 'delete') {
          rows.delete(id);
          return { deleted: true };
        }
        const prev = rows.get(id);
        const row = {
          ...prev,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.prompt !== undefined ? { prompt: patch.prompt } : {}),
          ...(patch.timing ? patch.timing : {}),
          ...(patch.active !== undefined ? { status: patch.active ? 'active' : 'paused' } : {}),
          updatedAt: 'v2',
        };
        rows.set(id, row);
        return row;
      },
      async run() {
        return { ok: true };
      },
      async history() {
        return { records: [] };
      },
    };

    // Legacy task recognition.
    rows.set('sched_legacy', {
      id: 'sched_legacy',
      title: scheduleTagForAccount(accountId),
      prompt: LEGACY_MAIL_BRIEFING_SCHEDULE_PROMPT,
      kind: 'daily',
      time: '08:30:00',
      timeZone: 'Asia/Shanghai',
      weekdays: [],
      status: 'active',
      target: { kind: 'new_once', sessionId: 'sess_legacy' },
      updatedAt: 'v1',
    });
    const legacyState = await getBriefingScheduleState({ schedule: fakeSchedule, db, accountId });
    assert.equal(legacyState.supported, true);
    assert.equal(legacyState.task?.id, 'sched_legacy');

    // Fresh account creates schedule using the new consolidated forge_mail_query prompt.
    const freshAccountId = 'acct_sched_new';
    ensureAccountBinding(db, {
      accountId: freshAccountId,
      employeeScope: 'https://iam.corp.example:emp-sched-new',
      mailboxEmail: addr('fresh'),
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    const created = await upsertBriefingSchedule({
      schedule: fakeSchedule,
      db,
      accountId: freshAccountId,
      input: { enabled: true, time: '09:00', frequency: 'daily', timeZone: 'Asia/Shanghai' },
    });
    assert.equal(created.supported, true);
    assert.equal(rows.get(created.task.id).prompt, MAIL_BRIEFING_SCHEDULE_PROMPT);
  } finally {
    db.close();
  }
});

test('EGM Wave D: formatByteSize handles all options and duplicate local formatters are removed from src/ui', () => {
  assert.equal(formatByteSize(0), '');
  assert.equal(formatByteSize(-10), '');
  assert.equal(formatByteSize(NaN), '');
  assert.equal(formatByteSize(0, { zeroLabel: '0 B' }), '0 B');
  assert.equal(formatByteSize(512), '512 B');
  assert.equal(formatByteSize(1536), '1.5 KB');
  assert.equal(formatByteSize(12 * 1024), '12 KB');
  assert.equal(formatByteSize(12 * 1024, { alwaysOneDecimalKb: true }), '12.0 KB');
  assert.equal(formatByteSize(2.5 * 1024 * 1024), '2.5 MB');
  assert.equal(formatByteSize(2 * 1024 * 1024 * 1024), '2048.0 MB');
  assert.equal(formatByteSize(2 * 1024 * 1024 * 1024, { includeGb: true }), '2.00 GB');

  for (const file of [
    'src/ui/Reader.tsx',
    'src/ui/MailRightPane.tsx',
    'src/ui/TodosPanel.tsx',
    'src/ui/GlobalSearchModal.tsx',
    'src/ui/MailChatCards.tsx',
    'src/ui/AttachmentLightbox.tsx',
    'src/ui/Settings.tsx',
    'src/ui/compose-helpers.ts',
  ]) {
    const text = readFileSync(resolve(PKG_ROOT, file), 'utf8');
    assert.ok(text.includes("from './format-utils.ts'"), `${file} must import shared formatByteSize`);
    assert.equal(/function format(?:ByteSize|ByteSizeCompact|SearchByteSize|CardByteSize|PreviewByteSize)\(/u.test(text), false, `${file} must not redefine byte formatter`);
  }

  for (const file of [
    'src/ui/GlobalToast.tsx',
    'src/ui/MailRightPane.tsx',
    'src/ui/MailSendLifecycleCard.tsx',
    'src/ui/SendJobStatus.tsx',
    'src/ui/MailInputDock.tsx',
  ]) {
    const text = readFileSync(resolve(PKG_ROOT, file), 'utf8');
    assert.ok(text.includes("from './use-undo-countdown.ts'"), `${file} must reuse useUndoCountdown`);
  }
});

test('EGM Wave D: useUndoCountdown ticks, fires onExpire once, and clears interval on unmount', async () => {
  const React = await import('react');
  const TestRenderer = (await import('react-test-renderer')).default;
  const { useUndoCountdown } = await import('../../src/ui/use-undo-countdown.ts');

  const prevWindow = globalThis.window;
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT;
  const origDateNow = Date.now;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const intervals = new Map();
  let nextTimerId = 1;
  let nowTick = 1_000_000;
  let expireCount = 0;
  let latestState = null;

  Date.now = () => nowTick;
  globalThis.window = {
    setInterval(fn, ms) {
      const id = nextTimerId++;
      intervals.set(id, { fn, ms, cleared: false });
      return id;
    },
    clearInterval(id) {
      const entry = intervals.get(id);
      if (entry) entry.cleared = true;
    },
  };

  function Harness({ cancelBeforeIso, active }) {
    latestState = useUndoCountdown(cancelBeforeIso, active, {
      intervalMs: 100,
      onExpire: () => { expireCount += 1; },
    });
    return null;
  }

  let renderer = null;
  try {
    const deadlineIso = new Date(1_000_500).toISOString();
    await TestRenderer.act(async () => {
      renderer = TestRenderer.create(React.createElement(Harness, { cancelBeforeIso: deadlineIso, active: true }));
    });
    assert.equal(intervals.size, 1);
    assert.equal(latestState.isActive, true);
    assert.equal(latestState.remainingMs, 500);
    assert.equal(expireCount, 0);

    const [[timerId, timerEntry]] = [...intervals.entries()];
    await TestRenderer.act(async () => {
      nowTick = 1_000_250;
      timerEntry.fn();
    });
    assert.equal(latestState.remainingMs, 250);
    assert.equal(expireCount, 0);

    await TestRenderer.act(async () => {
      nowTick = 1_000_600;
      timerEntry.fn();
    });
    assert.equal(latestState.remainingMs, 0);
    assert.equal(latestState.isExpired, true);
    assert.equal(expireCount, 1);
    assert.equal(intervals.get(timerId).cleared, true);

    // Re-render after expiry must not fire onExpire a second time for the same deadline.
    await TestRenderer.act(async () => {
      renderer.update(React.createElement(Harness, { cancelBeforeIso: deadlineIso, active: true }));
    });
    assert.equal(expireCount, 1);

    // Start a fresh countdown and verify unmount clears its interval.
    const deadlineIso2 = new Date(1_002_000).toISOString();
    await TestRenderer.act(async () => {
      renderer.update(React.createElement(Harness, { cancelBeforeIso: deadlineIso2, active: true }));
    });
    assert.equal(intervals.size, 2);
    const timer2 = intervals.get(2);
    assert.equal(timer2.cleared, false);
    await TestRenderer.act(async () => {
      renderer.unmount();
    });
    assert.equal(timer2.cleared, true);
  } finally {
    Date.now = origDateNow;
    globalThis.window = prevWindow;
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  }
});

test('Live-host regression: forge_mail_query(today/briefing/knowledge) filters DLP hard markers from ALL nested fields and briefingSummary counts', async () => {
  const db = openMailDatabase(':memory:');
  try {
    const email = addr('alice');
    const accountId = 'acct_dlp_full';
    const nowIso = '2027-01-02T01:30:00.000Z';
    const nowMs = Date.parse('2027-01-02T02:30:00.000Z');
    ensureAccountBinding(db, {
      accountId,
      employeeScope: 'https://iam.corp.example:emp-dlp-full',
      mailboxEmail: email,
      nowIso,
    });
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, '1', '收件箱', 'inbox', 2, ?)`,
    ).run(accountId, nowIso);
    const insertMsg = db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, direction, is_read,
         spam_state, spam_source, spam_rule_version, from_name, from_addr, to_json, cc_json,
         subject, sent_at, received_at, snippet, body_text, raw_headers_whitelist_json, updated_at
       ) VALUES (?, ?, ?, ?, '1', 'inbound', 0, 'clean', 'folder_role', 'v1', '发送人', ?, ?, '[]', ?, ?, ?, ?, ?, '{}', ?)`,
    );
    const toJson = JSON.stringify([{ name: 'Alice', email }]);
    insertMsg.run(accountId, 'msg_clean_1', 1, 'sm_1', addr('lin'), toJson, '季度预算评审', nowIso, nowIso, '请于周五前评审。', '请于周五前评审。', nowIso);
    insertMsg.run(accountId, 'msg_dlp_1', 2, 'sm_2', addr('risk'), toJson, '涉密测试 PROBE_DLP_HARD_MARKER', nowIso, nowIso, '包含 PROBE_DLP_HARD_MARKER 摘要', '包含 PROBE_DLP_HARD_MARKER 正文', nowIso);
    db.prepare(
      `INSERT INTO mail_triage (account_id, message_id, priority, priority_source, triage_state, updated_at)
       VALUES (?, 'msg_clean_1', 'P0', 'system_direct', 'open', ?),
              (?, 'msg_dlp_1', 'P0', 'system_direct', 'open', ?)`,
    ).run(accountId, nowIso, accountId, nowIso);

    createTodo(db, {
      accountId,
      title: '清理 PROBE_DLP_HARD_MARKER 待办',
      priority: 'high',
      dueDate: '2027-01-02',
      clock: () => nowMs,
    });
    createTodo(db, {
      accountId,
      title: '核对预算测算报告',
      priority: 'normal',
      dueDate: '2027-01-02',
      clock: () => nowMs,
    });
    createPriorityRule(db, {
      accountId,
      mode: 'watch',
      targetPriority: 'P1',
      label: '规则 PROBE_DLP_HARD_MARKER',
      match: { fromDomains: ['corp.example'] },
      clock: () => nowMs,
    });
    createCustomTemplate(db, {
      accountId,
      name: '普通回复模板',
      bodyTemplate: '含 PROBE_DLP_HARD_MARKER 的模板正文',
      clock: () => nowMs,
    });

    const tools = buildMailTools({
      db,
      resolveIdentity: () => ({
        ok: true,
        iamIssuer: 'https://iam.corp.example',
        iamSubject: 'emp-dlp-full',
        canonicalEmail: email,
        accountId,
      }),
      authController: { getAuthSnapshot: () => ({ state: 'connected', email }) },
      getPolicy: () => ({
        contentScanInfo: () => ({
          schema: 'heluo.policy.content-scan.v1',
          state: 'verified',
          ruleSetVersion: 'sha256:' + 'c'.repeat(64),
          maxPayloadBytes: 262144,
        }),
        scanContent: (req) => {
          const text = JSON.stringify(req ?? '');
          return {
            schema: 'heluo.policy.content-scan.v1',
            state: 'verified',
            ruleSetVersion: 'sha256:' + 'c'.repeat(64),
            maxPayloadBytes: 262144,
            findings: [],
            hard: text.includes('PROBE_DLP_HARD_MARKER') ? [{ ruleId: 'R-HARD' }] : [],
            confirm: [],
            soft: [],
            skipped: [],
            truncated: false,
          };
        },
      }),
      getMailConfig: () => ({ webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' }),
      ensureBinding: () => accountId,
      clock: () => nowMs,
    });
    const queryTool = tools.find((t) => t.name === 'forge_mail_query');

    const todayOut = await queryTool.execute({ view: 'today' });
    assert.equal(todayOut.ok, true);
    assert.equal(hasUndefined(todayOut), false);
    assert.equal(JSON.stringify(todayOut).includes('PROBE_DLP_HARD_MARKER'), false, 'today view must not leak DLP hard marker in any nested field');
    assert.equal(todayOut.focusMessages.length, 1);
    assert.equal(todayOut.views.today.focusMessages.length, 1);
    assert.equal(todayOut.briefingSummary.counts.total, 1, 'today briefingSummary must exclude DLP-blocked message from counts');
    assert.equal(todayOut.dueTodos.length, 1);

    const briefingOut = await queryTool.execute({ view: 'briefing', sinceHours: 24 });
    assert.equal(briefingOut.ok, true);
    assert.equal(hasUndefined(briefingOut), false);
    assert.equal(JSON.stringify(briefingOut).includes('PROBE_DLP_HARD_MARKER'), false, 'briefing view must not leak DLP hard marker');
    assert.equal(briefingOut.counts.total, 1);

    const knowledgeOut = await queryTool.execute({ view: 'knowledge', includeTemplates: true });
    assert.equal(knowledgeOut.ok, true);
    assert.equal(hasUndefined(knowledgeOut), false);
    assert.equal(JSON.stringify(knowledgeOut).includes('PROBE_DLP_HARD_MARKER'), false, 'knowledge view must not leak DLP hard marker in rules or templates');
  } finally {
    db.close();
  }
});

test('Live-host regression: embeddedChatBridge.retainSession requests conversation facet so live chat stream projects in MailEmbeddedChatPane', async () => {
  const clientFile = resolve(PKG_ROOT, 'lib/client.js');
  const source = readFileSync(clientFile, 'utf8');
  let captured = null;
  const noop = () => {};
  const sandbox = {
    window: {
      addEventListener: noop,
      removeEventListener: noop,
      __ModuleLoader__: { load(def) { captured = def; } },
    },
    document: {
      hidden: false,
      head: { appendChild: noop },
      querySelector: () => null,
      createElement: () => ({ dataset: {}, textContent: '', remove: noop }),
      addEventListener: noop,
      removeEventListener: noop,
    },
    console: { log: noop, warn: noop, error: noop, info: noop, debug: noop },
    setTimeout: () => 1,
    clearTimeout: noop,
    fetch: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ visible: true, reachable: true, reason: 'ok' }),
    }),
  };
  sandbox.window.window = sandbox.window;
  vm.runInNewContext(source, sandbox, { filename: clientFile });
  assert.ok(captured);

  const reactStub = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    Fragment: 'Fragment',
    Component: class Component {},
    memo: (c) => c,
    forwardRef: (c) => c,
    useState: (init) => [typeof init === 'function' ? init() : init, noop],
    useEffect: noop,
    useRef: (init) => ({ current: init }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    useId: () => 'id',
  };
  const exported = captured.factory((name) => {
    if (name === 'react') return reactStub;
    throw new Error(`unexpected require: ${name}`);
  });

  const retainCalls = [];
  let mainComponent = null;
  const slots = {
    inject(_name, factory) { return factory(); },
    register(opts, comp) {
      if (opts?.name === 'main') mainComponent = comp;
      return noop;
    },
  };
  const sessions = {
    retain(sid, opts) {
      retainCalls.push({ sid, opts });
      return { sessionId: sid, release: noop };
    },
  };
  const scope = { slots, sessions, conversation: {} };
  const ctx = {
    slots,
    get: (name) => scope[name],
    inject(deps, cb) {
      if (deps.every((d) => scope[d])) cb(scope);
    },
    effect: noop,
  };
  exported.apply(ctx);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(mainComponent, 'main slot component must be registered');
  const tree = mainComponent({ active: true });
  const appEl = tree.children[0];
  const bridge = appEl?.props?.embeddedChatBridge;
  assert.ok(bridge && typeof bridge.retainSession === 'function', 'embeddedChatBridge.retainSession must be provided to App');

  bridge.retainSession('sess_embedded_1');
  assert.deepEqual(JSON.parse(JSON.stringify(retainCalls)), [
    { sid: 'sess_embedded_1', opts: { source: 'forgeMail', facets: { conversation: true } } },
  ]);
});

test('alpha-3 macOS live UI regressions: IAM banner clearance, attachment chip wrapping, and officeKit FitH PDF view', () => {
  const layoutCss = readFileSync(resolve(PKG_ROOT, 'src/ui/styles/layout.css'), 'utf8');
  assert.match(
    layoutCss,
    /body:has\(\.fiam-banner\)\s+\.fmail-root\s*\{\s*padding-top:\s*56px;\s*\}/,
    'IAM 顶部悬浮横幅存在时必须为小原邮件顶栏预留空间，防止遮挡待办/知识/检索标签',
  );

  const listReaderCss = readFileSync(resolve(PKG_ROOT, 'src/ui/styles/list-reader.css'), 'utf8');
  assert.match(
    listReaderCss,
    /\.fmail-root\s+\.fmail-attachment-chip\s*\{[^}]*flex-wrap:\s*wrap;/,
    '窄三栏下附件芯片必须允许换行，防止操作按钮贴出卡片右缘',
  );
  assert.match(
    listReaderCss,
    /\.fmail-root\s+\.fmail-attachment-name\s*\{[^}]*min-width:\s*min\(140px,\s*100%\);/,
    '附件文件名必须保留最小可读宽度，防止被压缩为单字',
  );

  const lightboxSrc = readFileSync(resolve(PKG_ROOT, 'src/ui/AttachmentLightbox.tsx'), 'utf8');
  assert.match(
    lightboxSrc,
    /showingOfficeKitPdf \? `\$\{blobUrl\}#navpanes=0&view=FitH` : `\$\{blobUrl\}#view=FitH`/,
    'officeKit 高保真 PDF 预览默认应隐藏缩略图导航并按页宽适应渲染',
  );
});
