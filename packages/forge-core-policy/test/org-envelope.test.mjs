import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalJson, loadOrgPolicy, verifyEnvelope } from '../src/org-policy.mjs';
import { evaluateProcessRules } from '../src/process-rules.mjs';
import { createFileSink } from '../src/audit.mjs';
import { installPolicy } from '../src/installer.mjs';

const ISSUE = { action: 'gitee.issue.write', target: 'issue', category: 'dev-write' };

function signedEnvelope(overrides = {}) {
  const envelope = {
    schema: 'heluo.policy.org.v1',
    policy_version: '2026.11.1',
    issued_by: 'iam-subject-example',
    issued_at: '2026-11-16T00:00:00Z',
    caps: { 'gitee.git.push': 'confirm', 'gitee.review.publish': 'allow' },
    content_rules: [{ id: 'ORG-AK-001', pattern: '<正则>', severity: 'hard', paths: ['.*'] }],
    process_rules: { pr_requires_acceptance_section: 'hard', require_durable_audit: false },
    ...overrides,
  };
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signature = sign(null, Buffer.from(canonicalJson(envelope)), privateKey).toString('base64');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
  return { envelope, signature, publicKeyPem };
}

function fakeHost() {
  const services = new Map();
  services.set('iam', { getView: () => ({ signedIn: true, principal: { subject: 'svc-managed-test' } }) });
  const ctx = {
    get: (key) => services.get(key),
    provide: (key, value) => (services.set(key, value), () => services.delete(key)),
    effect: (callback) => callback(),
    on: () => () => {},
    tools: { guard: () => () => {} },
  };
  const native = { guard: () => () => {}, pre: () => () => {} };
  return { ctx, services, native };
}

test('documented signed envelope sets PR acceptance severity', () => {
  const { envelope, signature, publicKeyPem } = signedEnvelope();
  const result = verifyEnvelope({ envelope, signature, publicKeyPem });
  assert.equal(result.state, 'verified');
  assert.equal(evaluateProcessRules({ rules: ['pr-acceptance-section'], facts: { prBody: 'no section' }, severities: result.processRules }).deny.length, 1);
});

test('verifyEnvelope rejects tampered payload, bad signature, missing/wrong key and widened caps', () => {
  const { envelope, signature, publicKeyPem } = signedEnvelope();

  // 篡改信封字段 → 验签失败
  const tampered = verifyEnvelope({
    envelope: { ...envelope, policy_version: '2026.11.2' },
    signature,
    publicKeyPem,
  });
  assert.equal(tampered.state, 'invalid');
  assert.equal(tampered.reason, 'signature-invalid');

  // 缺失公钥或使用非 ed25519 密钥 → missing-key
  const missingKey = verifyEnvelope({ envelope, signature, publicKeyPem: '' });
  assert.equal(missingKey.state, 'invalid');
  assert.equal(missingKey.reason, 'missing-key');

  // 试图放宽内置默认（gitee.git.push 默认 confirm，放宽为 allow）→ caps-widened
  const widened = signedEnvelope({ caps: { 'gitee.git.push': 'allow' } });
  const widenedResult = verifyEnvelope(widened);
  assert.equal(widenedResult.state, 'invalid');
  assert.equal(widenedResult.reason, 'caps-widened');
});

test('loadOrgPolicy reports absent when missing and invalid when signature or key file is missing', () => {
  const absent = loadOrgPolicy({
    policyDir: '/virtual/policy',
    keysDir: '/virtual/keys',
    readFile: () => {
      const error = new Error('ENOENT');
      error.code = 'ENOENT';
      throw error;
    },
  });
  assert.equal(absent.state, 'absent');

  const { envelope } = signedEnvelope();
  const missingSig = loadOrgPolicy({
    policyDir: '/virtual/policy',
    keysDir: '/virtual/keys',
    readFile: (path) => {
      if (path.endsWith('org-policy.json')) return JSON.stringify(envelope);
      const error = new Error('ENOENT');
      error.code = 'ENOENT';
      throw error;
    },
  });
  assert.equal(missingSig.state, 'invalid');
  assert.equal(missingSig.reason, 'signature-invalid');
});

test('managed deployment requiring durable audit enforces file sink and fails closed when file sink is unwritable', async () => {
  const { envelope, signature, publicKeyPem } = signedEnvelope({
    process_rules: { pr_requires_acceptance_section: 'hard', require_durable_audit: true },
  });
  const verifiedOrg = verifyEnvelope({ envelope, signature, publicKeyPem });
  assert.equal(verifiedOrg.state, 'verified');

  // 1. 要求持久审计时，配置 memory sink 直接拒绝装配
  const memHost = fakeHost();
  assert.throws(
    () => installPolicy(memHost.ctx, { catalog: [ISSUE], audit: { sink: 'memory' } }, memHost.native, undefined, { orgPolicy: verifiedOrg }),
    (error) => error.code === 'POLICY_AUDIT_NOT_DURABLE',
  );

  // 2. 配置 file sink 正常进入托管模式，写动作落盘 JSONL 且不留内存环
  const home = mkdtempSync(join(tmpdir(), 'forge-policy-managed-'));
  const fileHost = fakeHost();
  let dispose;
  try {
    dispose = installPolicy(
      fileHost.ctx,
      { catalog: [ISSUE], audit: { sink: 'file', keepDays: 7 }, env: { DSH_HOME: home } },
      fileHost.native,
      undefined,
      { orgPolicy: verifiedOrg },
    );
    const policy = fileHost.services.get('policy');
    assert.equal(policy.mode(), 'managed');
    assert.equal(policy.policyVersion(), '2026.11.1');
    assert.equal(policy.orgPolicy().state, 'verified');

    let runs = 0;
    const ok = await policy.executeAction(
      fileHost.ctx,
      ISSUE.action,
      { name: 'forge_gitee_issue_write', arguments: { target: 'acme/demo!1' }, callId: 'managed-1', agent: { kind: 'agent' } },
      async () => (++runs, { status: 'done' }),
    );
    assert.deepEqual(ok, { status: 'done' });
    assert.equal(runs, 1);
    assert.deepEqual(policy.auditRecords(), [], 'durable file sink keeps memory ring empty');
    const files = readdirSync(join(home, 'logs')).filter((name) => name.endsWith('.jsonl'));
    assert.equal(files.length, 1);
    const lines = readFileSync(join(home, 'logs', files[0]), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(lines.map((item) => item.phase), ['begin', 'settle']);
    assert.equal(lines[0].operationId, 'managed-1');

    // 3. 持久落点不可写（EACCES）时 fail-closed，零业务调用，且绝不回落 memory
    const unwritable = createFileSink({
      dir: '/forbidden-audit-dir',
      fs: {
        mkdir: async () => {
          const error = new Error('permission denied');
          error.code = 'EACCES';
          throw error;
        },
        readdir: async () => [],
        unlink: async () => {},
        appendFile: async () => {},
      },
    });
    policy.setAuditSink(unwritable);
    const refused = await policy.executeAction(
      fileHost.ctx,
      ISSUE.action,
      { name: 'forge_gitee_issue_write', arguments: { target: 'acme/demo!2' }, callId: 'managed-2', agent: { kind: 'agent' } },
      async () => (++runs, { status: 'done' }),
    );
    assert.equal(refused.kind, 'error');
    assert.match(refused.text, /记录|存储|权限/u);
    assert.equal(runs, 1, 'unwritable durable sink must refuse before executing the business port');
  } finally {
    dispose?.();
    rmSync(home, { recursive: true, force: true });
  }
});
