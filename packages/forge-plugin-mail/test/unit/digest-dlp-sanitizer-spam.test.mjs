import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { appendAuditEvent } from '../../src/domain/audit.mjs';
import { canonicalizeJcs, computeDraftDigest } from '../../src/domain/digest.mjs';
import { evaluateDraftDlp } from '../../src/domain/dlp.mjs';
import {
  extractPlainTextFromHtml,
  needsSanitizedHtmlUpgrade,
  needsStrictEnforcement,
  SANDBOX_CSP,
  sanitizeEmailHtml,
  upgradeSanitizedEmailHtml,
} from '../../src/domain/html-sanitizer.mjs';
import { classifySpamState, SPAM_RULE_VERSION } from '../../src/domain/spam-authority.mjs';
import { closeMailDatabase, openMailDatabase } from '../../src/store/sqlite.mjs';

const FAKE_RULE_VERSION = `sha256:${createHash('sha256').update('v1').digest('hex')}`;

function mockPolicy({ state = 'verified', maxPayloadBytes = 262144, scanResult = null, throwOnScan = false } = {}) {
  return {
    contentScanInfo() {
      return {
        schema: 'heluo.policy.content-scan.v1',
        state,
        ruleSetVersion: state === 'verified' || state === 'absent' ? FAKE_RULE_VERSION : null,
        maxPayloadBytes,
      };
    },
    scanContent() {
      if (throwOnScan) throw new Error('internal boom');
      return scanResult ?? {
        schema: 'heluo.policy.content-scan.v1',
        state,
        ruleSetVersion: state === 'verified' || state === 'absent' ? FAKE_RULE_VERSION : null,
        maxPayloadBytes,
        findings: [],
        hard: [],
        confirm: [],
        soft: [],
        skipped: [],
        truncated: false,
      };
    },
    redactExcerpt(value) {
      const s = String(value ?? '');
      return s.length <= 8 ? '***' : `${s.slice(0, 4)}…${s.slice(-4)}`;
    },
  };
}

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

test('digest.mjs produces deterministic RFC 8785 JCS SHA-256 vectors with NFC and LF normalization', () => {
  assert.equal(canonicalizeJcs({ b: 1, a: 2, c: [true, -0, null] }), '{"a":2,"b":1,"c":[true,0,null]}');

  const d1 = computeDraftDigest({
    employeeScope: 'iss:emp1',
    accountId: 'acc_1',
    from: ` ${addr('Alice', 'Corp.Example')} `,
    to: [addr('Bob', 'Corp.Example')],
    cc: [],
    bcc: [],
    subject: 'cafe\u0301',
    text: 'line1\r\nline2\rline3',
    kind: 'new',
  });
  const d2 = computeDraftDigest({
    employeeScope: 'iss:emp1',
    accountId: 'acc_1',
    from: addr('alice'),
    to: [addr('bob')],
    cc: [],
    bcc: [],
    subject: 'caf\u00e9',
    text: 'line1\nline2\nline3',
    kind: 'new',
  });
  assert.match(d1, /^sha256:[0-9a-f]{64}$/u);
  assert.equal(d1, d2);
});

test('dlp.mjs fails closed across missing, invalid, unavailable, skipped, truncated, budget, and exception states', () => {
  assert.equal(evaluateDraftDlp({ policy: null, subject: 'hi', text: 'ok' }).code, 'SAFETY_UNAVAILABLE');
  assert.equal(evaluateDraftDlp({ policy: mockPolicy({ state: 'invalid' }), subject: 'hi', text: 'ok' }).code, 'SAFETY_UNAVAILABLE');
  assert.equal(evaluateDraftDlp({ policy: mockPolicy({ state: 'unavailable' }), subject: 'hi', text: 'ok' }).code, 'SAFETY_UNAVAILABLE');
  assert.equal(evaluateDraftDlp({ policy: mockPolicy({ throwOnScan: true }), subject: 'hi', text: 'ok' }).code, 'SAFETY_UNAVAILABLE');
  assert.equal(evaluateDraftDlp({ policy: mockPolicy({ maxPayloadBytes: 10 }), subject: '123456', text: '78901' }).code, 'SAFETY_UNAVAILABLE');

  for (const reason of ['binary-skipped', 'truncated', 'redaction-unknown']) {
    const res = evaluateDraftDlp({
      policy: mockPolicy({
        scanResult: {
          state: 'verified',
          ruleSetVersion: FAKE_RULE_VERSION,
          hard: [],
          confirm: [],
          soft: [],
          skipped: [{ field: 'text', reason }],
          truncated: reason === 'truncated',
        },
      }),
      subject: 's',
      text: 't',
    });
    assert.equal(res.outcome, 'unavailable');
    assert.equal(res.code, 'SAFETY_UNAVAILABLE');
  }

  const hard = evaluateDraftDlp({
    policy: mockPolicy({
      scanResult: {
        state: 'verified',
        ruleSetVersion: FAKE_RULE_VERSION,
        hard: [{ rule: 'BUILTIN-PRIVATE-KEY', severity: 'hard', field: 'text', excerpt: '----…----' }],
        confirm: [],
        soft: [],
        skipped: [],
        truncated: false,
      },
    }),
    subject: 's',
    text: 't',
  });
  assert.equal(hard.outcome, 'block');
  assert.equal(hard.code, 'DLP_BLOCKED');

  const confirm = evaluateDraftDlp({
    policy: mockPolicy({
      scanResult: {
        state: 'absent',
        ruleSetVersion: FAKE_RULE_VERSION,
        hard: [],
        confirm: [{ rule: 'BUILTIN-TOKEN', severity: 'confirm', field: 'text', excerpt: 'sk-1…WXYZ' }],
        soft: [{ rule: 'BUILTIN-ENV-FILE', severity: 'soft', field: 'text', excerpt: '***' }],
        skipped: [],
        truncated: false,
      },
    }),
    subject: 's',
    text: 't',
  });
  assert.equal(confirm.outcome, 'confirm_required');
  assert.equal(confirm.code, 'DLP_CONFIRM_REQUIRED');
  assert.equal(confirm.softCounts['BUILTIN-ENV-FILE'], 1);
  assert.equal(confirm.confirmFindings[0].excerpt, 'sk-1…WXYZ');
});

test('html-sanitizer.mjs uses parse5 AST to strip XSS/meta, inject single CSP, disable links, and block remote images', () => {
  const malicious = `
    <html><head>
      <meta http-equiv="Content-Security-Policy" content="default-src *">
      <meta http-equiv="refresh" content="0;url=https://evil.example">
      <style>body { background: url(https://evil.example/track.png); }</style>
    </head><body>
      <script>alert(1)</script>
      <svg><script>alert(2)</script></svg>
      <p onclick="alert(3)" style="color:#111;background-image:url(https://evil.example/x);font-size:14px">Hello</p>
      <a href="https://evil.example" target="_blank">Click me</a>
      <img src="https://evil.example/pixel.png" alt="Logo" onerror="alert(4)" />
    </body></html>
  `;
  const clean = sanitizeEmailHtml(malicious);
  assert.equal((clean.match(/http-equiv="Content-Security-Policy"/giu) ?? []).length, 1);
  assert.ok(clean.includes(SANDBOX_CSP));
  assert.ok(!clean.includes('<script'));
  assert.ok(!clean.includes('<svg'));
  assert.ok(!clean.includes('onclick'));
  assert.ok(!clean.includes('onerror'));
  assert.ok(!clean.includes('href='));
  assert.ok(!clean.includes('src='));
  assert.ok(!clean.includes('url('));
  assert.ok(!clean.includes('refresh'));
  assert.ok(clean.includes('data-fmail-blocked-link="1"'));
  assert.ok(clean.includes('<span data-fmail-blocked-img="1" title="Logo">[外部图片已拦截：Logo]</span>'));
  assert.ok(!clean.includes('<img'), 'blocked remote images must become non-replaced placeholder spans');
  assert.ok(clean.includes('color: #111'));
  assert.ok(clean.includes('font-size: 14px'));
  assert.ok(clean.includes('name="color-scheme"'));
  assert.match(clean, /color-scheme:\s*light dark/u);
  assert.ok(clean.includes('@media (prefers-color-scheme: dark)'));
  assert.ok(clean.includes(':root[data-fmail-paper="light"]'));
  assert.ok(clean.includes(':root[data-fmail-paper="dark"]'));
  assert.ok(clean.includes('--fmail-paper-v3:1'));
  assert.ok(clean.includes('data-fmail-spam-locked="1"'));
  assert.ok(clean.includes('#232324'), 'dark paper palette must match DSH bg-layer-1 #232324');
  assert.ok(clean.includes(':root[data-fmail-paper="dark"] [data-fmail-dark-ink="1"]{color:var(--fmail-paper-text) !important;}'), 'dark inline color correction must use data-fmail-dark-ink');
  assert.ok(clean.includes(':root[data-fmail-paper="dark"] [data-fmail-light-bg="1"]{background-color:transparent !important;}'), 'dark light background correction must use data-fmail-light-bg');
  assert.ok(clean.includes('data-fmail-dark-ink="1"'), 'dark inline text #111 must receive data-fmail-dark-ink');
  const coloredCallout = sanitizeEmailHtml(
    '<div style="background-color:#fef3c7;color:#92400e">重要提醒</div><p style="background-color:#f5f5f5;color:#222">灰底正文</p>',
  );
  assert.ok(
    /<div[^>]*>重要提醒<\/div>/u.test(coloredCallout)
    && !/<div[^>]*data-fmail-(?:dark-ink|light-bg)="1"[^>]*>重要提醒/u.test(coloredCallout),
    'colored callout (#fef3c7/#92400e) must keep its own background and text contrast',
  );
  assert.match(
    coloredCallout,
    /<p[^>]*data-fmail-dark-ink="1"[^>]*data-fmail-light-bg="1"[^>]*>灰底正文/u,
    'neutral light background with dark ink must receive dark-mode remap markers',
  );
  assert.ok(!clean.includes('#111827'), 'must not hardcode cold navy #111827');
  assert.ok(clean.includes('background:var(--fmail-paper-bg)'));
  assert.ok(!clean.includes('background: #ffffff'));
  assert.ok(clean.includes('mark{background:var(--fmail-paper-mark)'));

  const bareImgClean = sanitizeEmailHtml('<p>Before <img src="cid:chart1" /> After</p>');
  assert.ok(bareImgClean.includes('<span data-fmail-blocked-img="1">[外部图片已拦截]</span>'));
  assert.ok(!bareImgClean.includes('<img'));

  // Rich mode for clean messages: safe links, Coremail _href/_src promotion, CID & remote placeholders, no SVG data URI or JS.
  const helpAddr = `${'help'}@corp.example`;
  const rich = sanitizeEmailHtml(
    '<p><a _href="https://docs.corp.example/guide">手册</a> '
    + `<a href="mailto:${helpAddr}">联系</a> `
    + '<a href="javascript:alert(1)">坏链接</a></p>'
    + '<img _src="cid:logo@corp" alt="台标" />'
    + '<img src="https://cdn.example.org/banner.png" alt="横幅" />'
    + '<img src="data:image/png;base64,iVBORw0KGgo=" alt="小图" />'
    + '<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="危险SVG" />',
    {
      mode: 'rich',
      attachments: [{ id: 'p2', contentId: '<logo@corp>', fileName: 'logo.png', kind: 'inline' }],
    },
  );
  assert.ok(rich.includes('href="https://docs.corp.example/guide"'));
  assert.ok(rich.includes('target="_blank"'));
  assert.ok(rich.includes('rel="noopener noreferrer"'));
  assert.ok(rich.includes(`href="mailto:${helpAddr}"`));
  assert.ok(!rich.includes('javascript:'));
  assert.ok(rich.includes('data-fmail-inline-att="p2"'));
  assert.ok(rich.includes('data-fmail-remote-img="https://cdn.example.org/banner.png"'));
  assert.ok(rich.includes('src="data:image/png;base64,iVBORw0KGgo="'));
  assert.ok(!rich.includes('image/svg+xml'));
  assert.ok(!/<body[^>]*data-fmail-spam-locked="1"/iu.test(rich));

  // extractPlainTextFromHtml drops dangerous subtrees, formats blocks/tables, collapses blank lines, and caps maxChars.
  const html = '<html><head><title>Ignored</title><style>.x{color:red}</style></head><body><script>evil()</script><h1>Title</h1><p>Line 1<br>Line 2</p><table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table><p></p><p></p><p></p><p>Tail</p></body></html>';
  assert.equal(extractPlainTextFromHtml(html), 'Title\nLine 1\nLine 2\nA\tB\nC\tD\nTail');
  assert.equal(extractPlainTextFromHtml('<p>abcdef</p>', { maxChars: 3 }), 'abc');
  assert.equal(extractPlainTextFromHtml(''), '');

  // Legacy cached HTML upgrade continuity without locking non-spam mail or enabling spoofing.
  const legacyCached = '<!doctype html><html lang="zh-CN"><head><style>:root{--fmail-paper-bg:#111827;}</style></head><body><img alt="报表" data-fmail-blocked-img="1"><a data-fmail-blocked-link="1">链接</a></body></html>';
  assert.equal(needsSanitizedHtmlUpgrade(legacyCached), true);
  assert.equal(needsSanitizedHtmlUpgrade(clean), false);
  const upgradedCompat = upgradeSanitizedEmailHtml(legacyCached, { spamLocked: false });
  assert.ok(upgradedCompat.includes('<span data-fmail-blocked-img="1" title="报表">[外部图片已拦截：报表]</span>'));
  assert.ok(!upgradedCompat.includes('<img'));
  assert.ok(upgradedCompat.includes('data-fmail-blocked-link="1"'));
  assert.ok(upgradedCompat.includes('#232324'));
  assert.ok(!upgradedCompat.includes('#111827'));
  assert.ok(upgradedCompat.includes(':root[data-fmail-paper="light"]'));
  assert.ok(upgradedCompat.includes('--fmail-paper-v2-compat:1'));
  assert.ok(!/<body[^>]*data-fmail-spam-locked="1"/iu.test(upgradedCompat));
  assert.equal(needsSanitizedHtmlUpgrade(upgradedCompat), true, 'offline clean compat html must remain eligible for online rich upgrade');

  const v1Cached = '<!doctype html><html lang="zh-CN"><head><style>:root[data-fmail-paper="light"]{--fmail-paper-bg:#ffffff;}:root[data-fmail-paper="dark"]{--fmail-paper-bg:#1c1c1e;}</style></head><body><span data-fmail-blocked-img="1">[外部图片已拦截]</span></body></html>';
  assert.equal(needsSanitizedHtmlUpgrade(v1Cached), true);
  const upgradedSpam = upgradeSanitizedEmailHtml(v1Cached, { spamLocked: true });
  assert.ok(upgradedSpam.includes('#232324'));
  assert.ok(upgradedSpam.includes('--fmail-paper-v3:1'));
  assert.ok(/<body[^>]*data-fmail-spam-locked="1"/iu.test(upgradedSpam));
  assert.ok(upgradedSpam.includes('<span data-fmail-blocked-img="1">[外部图片已拦截]</span>'));
  assert.equal(needsSanitizedHtmlUpgrade(upgradedSpam), false);

  const spoofedRaw = sanitizeEmailHtml('<span data-fmail-blocked-img="1">spoof</span>');
  assert.ok(!spoofedRaw.includes('data-fmail-blocked-img="1"'), 'raw HTML must never spoof internal blocked markers');
  assert.ok(spoofedRaw.includes('<span>spoof</span>'));

  // Parameterized raster data URI allowed; parameterized SVG data URI still rejected.
  const paramRich = sanitizeEmailHtml(
    '<img src="data:image/png;charset=utf-8;base64,iVBORw0KGgo=" alt="带参数图" />'
    + '<img src="data:image/svg+xml;charset=utf-8;base64,PHN2Zz4=" alt="危险SVG" />',
    { mode: 'rich' },
  );
  assert.ok(paramRich.includes('src="data:image/png;charset=utf-8;base64,iVBORw0KGgo="'));
  assert.ok(!paramRich.includes('image/svg+xml'));

  // Strict mode with spamLocked: false (unknown messages) keeps body selectable while stripping links/images.
  const strictUnlocked = sanitizeEmailHtml('<p><a href="https://evil.example">Bad</a><img src="https://evil.example/a.png"></p>', {
    mode: 'strict',
    spamLocked: false,
  });
  assert.ok(!strictUnlocked.includes('href='));
  assert.ok(!strictUnlocked.includes('<img'));
  assert.ok(!/<body[^>]*data-fmail-spam-locked="1"/iu.test(strictUnlocked));

  // needsStrictEnforcement flags rich HTML, unlocked spam, and locked unknown caches.
  assert.equal(needsStrictEnforcement(rich, { spamLocked: true }), true);
  assert.equal(needsStrictEnforcement(strictUnlocked, { spamLocked: true }), true);
  assert.equal(needsStrictEnforcement(clean, { spamLocked: false }), true);
  assert.equal(needsStrictEnforcement(strictUnlocked, { spamLocked: false }), false);
  assert.equal(needsStrictEnforcement(clean, { spamLocked: true }), false);

  // Downgrading rich cached HTML to strict converts inline/remote placeholder spans to blocked markers.
  const downgraded = upgradeSanitizedEmailHtml(rich, { spamLocked: true, markV3: true });
  assert.ok(!downgraded.includes('href='));
  assert.ok(!downgraded.includes('data-fmail-inline-att='));
  assert.ok(!downgraded.includes('data-fmail-remote-img='));
  assert.ok(downgraded.includes('data-fmail-blocked-img="1"'));
  assert.ok(/<body[^>]*data-fmail-spam-locked="1"/iu.test(downgraded));
  assert.ok(downgraded.includes('--fmail-paper-v3:1'));
});

test('SpamAuthority enforces deterministic role/classifier rules with zero Bayes', () => {
  assert.deepEqual(classifySpamState({ folderRole: 'spam', supportsFolderRole: true }), {
    spamState: 'spam',
    spamSource: 'folder_role',
    spamRuleVersion: SPAM_RULE_VERSION,
  });
  assert.deepEqual(classifySpamState({ folderRole: 'inbox', supportsFolderRole: true }), {
    spamState: 'clean',
    spamSource: 'folder_role',
    spamRuleVersion: SPAM_RULE_VERSION,
  });
  assert.deepEqual(classifySpamState({ folderRole: 'inbox', supportsFolderRole: false }), {
    spamState: 'unknown',
    spamSource: 'none',
    spamRuleVersion: SPAM_RULE_VERSION,
  });
  assert.deepEqual(classifySpamState({ folderRole: 'inbox', serverSpamState: 'spam', supportsFolderRole: true }), {
    spamState: 'spam',
    spamSource: 'server_classifier',
    spamRuleVersion: SPAM_RULE_VERSION,
  });
});

test('audit.mjs rejects disallowed fields and email addresses inside metadata tokens', () => {
  const db = openMailDatabase(':memory:');
  try {
    assert.throws(() => appendAuditEvent(db, {
      accountId: 'acc_1',
      actorEvent: 'user',
      action: 'draft.create',
      outcome: 'ok',
      subject: 'secret subject',
    }));
    assert.throws(() => appendAuditEvent(db, {
      accountId: 'acc_1',
      actorEvent: 'user',
      action: 'draft.create',
      outcome: 'ok',
      code: addr('bob'),
    }));
    appendAuditEvent(db, {
      accountId: 'acc_1',
      actorEvent: 'user',
      action: 'draft.create',
      outcome: 'ok',
      count: 2,
    });
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM mail_audit_event').get().c, 1);
  } finally {
    closeMailDatabase(db);
  }
});
