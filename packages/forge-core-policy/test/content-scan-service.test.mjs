import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import {
  CONTENT_RULES_SCHEMA,
  CONTENT_SCAN_SCHEMA,
  compileContentRules,
  computeRuleSetVersion,
  createContentScanService,
  installPolicy,
  redactExcerpt,
} from '../src/index.mjs';

function makeContext(logs = []) {
  const services = new Map();
  return {
    tools: {
      guard() {
        return () => {};
      },
    },
    logger: {
      warn(message) {
        logs.push(String(message));
      },
      info(message) {
        logs.push(String(message));
      },
      error(message) {
        logs.push(String(message));
      },
    },
    get(key) {
      return services.get(key);
    },
    provide(key, value) {
      services.set(key, value);
      return () => services.delete(key);
    },
    effect() {},
    on() {
      return () => {};
    },
    inject() {
      return () => {};
    },
    services,
  };
}

function mountPolicy({ orgPolicy, logs = [] }) {
  const ctx = makeContext(logs);
  const dispose = installPolicy(
    ctx,
    { audit: { sink: 'memory' }, env: { DSH_HOME: '/tmp/heluo-policy-test' } },
    {
      guard: () => () => {},
      pre: () => () => {},
    },
    undefined,
    { orgPolicy, log: (msg) => logs.push(String(msg)) },
  );
  return { service: ctx.services.get('policy'), dispose, logs };
}

test('contentScanInfo and ruleSetVersion match 040H formula for absent and verified org policies', () => {
  const absentRules = compileContentRules([]).rules;
  const absentMount = mountPolicy({ orgPolicy: { state: 'absent', reason: 'not-found' } });
  try {
    const info = absentMount.service.contentScanInfo();
    assert.equal(info.schema, CONTENT_SCAN_SCHEMA);
    assert.equal(info.state, 'absent');
    assert.equal(info.maxPayloadBytes, 262144);
    assert.match(info.ruleSetVersion, /^sha256:[0-9a-f]{64}$/u);
    assert.equal(info.ruleSetVersion, computeRuleSetVersion({ state: 'absent' }, absentRules));
  } finally {
    absentMount.dispose();
  }

  const orgRule = {
    id: 'ORG-CORP-CONFIDENTIAL',
    severity: 'confirm',
    pattern: 'CORP-SECRET-[0-9]{6}',
    paths: ['subject', 'text'],
  };
  const verifiedOrg = {
    state: 'verified',
    policyVersion: '2026.1',
    issuedBy: 'sec-ops',
    issuedAt: '2026-12-26T00:00:00.000Z',
    digest: createHash('sha256').update('org-v1').digest('hex'),
    keyId: 'k1',
    caps: {},
    contentRules: [orgRule],
    processRules: {},
  };
  const verifiedRules = compileContentRules([orgRule]).rules;
  const verifiedMount = mountPolicy({ orgPolicy: verifiedOrg });
  try {
    const info = verifiedMount.service.contentScanInfo();
    assert.equal(info.state, 'verified');
    assert.equal(info.maxPayloadBytes, 262144);
    assert.equal(info.ruleSetVersion, computeRuleSetVersion(verifiedOrg, verifiedRules));
    assert.notEqual(info.ruleSetVersion, computeRuleSetVersion({ state: 'absent' }, absentRules));
    assert.equal(CONTENT_RULES_SCHEMA, 'heluo.policy.content-rules.v1');
  } finally {
    verifiedMount.dispose();
  }
});

test('invalid and unavailable org policies fail closed without downgrading to builtin rules', () => {
  const privateKey = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
  for (const state of ['invalid', 'unavailable']) {
    const mount = mountPolicy({ orgPolicy: { state, reason: 'bad-envelope' } });
    try {
      const info = mount.service.contentScanInfo();
      assert.equal(info.state, state);
      assert.equal(info.ruleSetVersion, null);
      assert.equal(info.maxPayloadBytes, 262144);

      const scan = mount.service.scanContent([{ field: 'text', text: privateKey }]);
      assert.equal(scan.schema, CONTENT_SCAN_SCHEMA);
      assert.equal(scan.state, state);
      assert.equal(scan.ruleSetVersion, null);
      assert.deepEqual(scan.findings, []);
      assert.deepEqual(scan.hard, []);
      assert.deepEqual(scan.confirm, []);
      assert.deepEqual(scan.soft, []);
      assert.deepEqual(scan.skipped, []);
      assert.equal(scan.truncated, false);
    } finally {
      mount.dispose();
    }
  }
});

test('scanContent classifies hard, confirm, soft, binary-skipped, truncated and redacts excerpts with zero raw logs', () => {
  const logs = [];
  const mount = mountPolicy({ orgPolicy: { state: 'absent', reason: 'not-found' }, logs });
  const fakePrivKey = '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----\nFAKE_KEY_BODY';
  const fakeToken = 'sk-' + 'ABCDEFGHIJKLMNOPQRSTUVWX';
  const fakeIp = `http://${[10, 20, 30, 40].join('.')}:8080/api`;
  try {
    const hardRes = mount.service.scanContent([{ field: 'text', text: fakePrivKey }]);
    assert.equal(hardRes.state, 'absent');
    assert.equal(hardRes.hard.length, 1);
    assert.equal(hardRes.hard[0].rule, 'BUILTIN-PRIVATE-KEY');
    assert.equal(hardRes.hard[0].severity, 'hard');
    assert.equal(hardRes.hard[0].field, 'text');
    assert.equal(hardRes.hard[0].excerpt, redactExcerpt('-----BEGIN ' + 'OPENSSH PRIVATE KEY-----'));

    const confirmRes = mount.service.scanContent([{ field: 'subject', text: `ref ${fakeToken}` }]);
    assert.equal(confirmRes.confirm.length, 1);
    assert.equal(confirmRes.confirm[0].rule, 'BUILTIN-TOKEN');
    assert.ok(!confirmRes.confirm[0].excerpt.includes(fakeToken));

    const softRes = mount.service.scanContent([{ field: 'text', text: `endpoint ${fakeIp}` }]);
    assert.equal(softRes.soft.length, 1);
    assert.equal(softRes.soft[0].rule, 'BUILTIN-INTERNAL-ADDRESS');

    const binRes = mount.service.scanContent([{ field: 'text', text: 'abc\u0000def' }]);
    assert.equal(binRes.skipped.length, 1);
    assert.equal(binRes.skipped[0].reason, 'binary-skipped');

    const hugeRes = mount.service.scanContent([{ field: 'text', text: 'a'.repeat(262144 + 64) }]);
    assert.equal(hugeRes.truncated, true);
    assert.ok(hugeRes.skipped.some((item) => item.reason === 'truncated'));

    assert.equal(mount.service.redactExcerpt(['alice', 'corp.example'].join('@')), 'alic…mple');

    const joinedLogs = logs.join('\n');
    assert.ok(!joinedLogs.includes(fakeToken));
    assert.ok(!joinedLogs.includes(fakePrivKey));
    assert.ok(!joinedLogs.includes(fakeIp));
  } finally {
    mount.dispose();
  }
});

test('scanContent converts invalid payload inputs and internal errors into unavailable without throwing', () => {
  const brokenRule = {
    id: 'BROKEN',
    severity: 'hard',
    source: 'org',
    regex: {
      source: 'x',
      flags: 'u',
      exec() {
        throw new Error('boom');
      },
    },
    pathRegexes: [/.*/u],
  };
  const svc = createContentScanService({ org: { state: 'absent' }, contentRules: [brokenRule] });
  const badInput = svc.scanContent('not-an-array');
  assert.equal(badInput.state, 'unavailable');
  assert.equal(badInput.ruleSetVersion, null);
  assert.deepEqual(badInput.findings, []);

  const thrown = svc.scanContent([{ field: 'text', text: 'hello' }]);
  assert.equal(thrown.state, 'unavailable');
  assert.equal(thrown.ruleSetVersion, null);
  assert.deepEqual(thrown.findings, []);
});

test('EGM regression: verified org policy with missing digest fails closed', () => {
  const svc = createContentScanService({
    getOrgPolicy: () => ({ state: 'verified', digest: '', rules: [] }),
    getCompiledRules: () => [],
  });
  const info = svc.contentScanInfo();
  assert.equal(info.state, 'unavailable');
  assert.equal(info.ruleSetVersion, null);
});
