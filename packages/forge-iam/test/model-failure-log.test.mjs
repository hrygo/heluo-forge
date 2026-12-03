import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModelFailureLogger } from '../src/model-failure-log.mjs';

test('writes structured diagnostics without unknown codes or request values', t => {
  const home = mkdtempSync(join(tmpdir(), 'forge-diagnostics-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = createModelFailureLogger({ home });
  log({ detailCode: 'secret-code-value', code: 'ENTERPRISE_GATEWAY_CALL_FAILED', message: 'fixed safe message', stage: 'unknown', request: { provider: 'secret-provider', model: 'secret-model', sessionId: 'secret-session', messages: ['secret-prompt'] }, transport: { phase: 'response', fault: 'secret-fault', status: 503, headers: { authorization: 'secret-token' }, retryAfterMs: 'secret-retry', output: 'secret-output' } });
  const path = join(home, 'logs', 'forge-iam-model-failures.jsonl');
  const text = readFileSync(path, 'utf8');
  assert.doesNotMatch(text, /secret-/);
  const event = JSON.parse(text);
  assert.equal(event.detailCode, null);
  assert.equal(event.stage, 'unknown');
  assert.equal(event.modelHash.length, 64);
  assert.deepEqual(event.transport, { phase: 'response', status: 503, output: false, retrying: false });
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o077, 0);
});

test('keeps the interruption evidence a gateway operator can join on, and nothing else', t => {
  const home = mkdtempSync(join(tmpdir(), 'forge-diagnostics-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = createModelFailureLogger({ home });
  log({ detailCode: 'TIMEOUT', code: 'ENTERPRISE_GATEWAY_STREAM_INTERRUPTED', message: 'fixed safe message', stage: 'unknown', request: { provider: 'p', model: 'm' }, transport: {
    phase: 'response', status: 200, output: true, retrying: false,
    lastEventAt: '2026-12-02T08:01:45.000Z', idleMs: 345_000,
    lastWireAt: '2026-12-02T08:07:20.000Z', wireIdleMs: 10_000,
    ended: false, requestId: 'req-8f3a2c', elapsedMs: 360_000, fault: 'UND_ERR_SOCKET', stepAttempt: 2,
  } });
  const event = JSON.parse(readFileSync(join(home, 'logs', 'forge-iam-model-failures.jsonl'), 'utf8'));
  assert.equal(event.code, 'ENTERPRISE_GATEWAY_STREAM_INTERRUPTED');
  assert.deepEqual(event.transport, {
    phase: 'response', status: 200, output: true, retrying: false,
    lastEventAt: '2026-12-02T08:01:45.000Z', idleMs: 345_000,
    lastWireAt: '2026-12-02T08:07:20.000Z', wireIdleMs: 10_000,
    ended: false, requestId: 'req-8f3a2c', elapsedMs: 360_000, fault: 'UND_ERR_SOCKET', stepAttempt: 2,
  });
  // Unusable values are dropped like any other unknown code, never rewritten.
  log({ detailCode: 'TIMEOUT', code: 'ENTERPRISE_GATEWAY_STREAM_INTERRUPTED', message: 'm', stage: 'unknown', request: {}, transport: {
    phase: 'response', lastEventAt: 'yesterday', idleMs: -1,
    lastWireAt: 'secret timestamp', wireIdleMs: -1, ended: 'yes', requestId: 'bad id\nAuthorization: secret',
  } });
  const second = readFileSync(join(home, 'logs', 'forge-iam-model-failures.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))[1];
  assert.deepEqual(second.transport, { phase: 'response', output: false, retrying: false });
  assert.doesNotMatch(JSON.stringify(second), /secret/);
});

test('writes known internal codes and reports an unwritable log without throwing', t => {
  const home = mkdtempSync(join(tmpdir(), 'forge-diagnostics-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const log = createModelFailureLogger({ home });
  log({ detailCode: 'IAM_UNREACHABLE', code: 'ENTERPRISE_IAM_UNAVAILABLE', message: 'safe', stage: 'local' });
  const event = JSON.parse(readFileSync(join(home, 'logs', 'forge-iam-model-failures.jsonl'), 'utf8'));
  assert.equal(event.detailCode, 'IAM_UNREACHABLE');
  assert.equal(event.stage, 'local');
  const blocked = join(home, 'blocked');
  writeFileSync(blocked, 'not a directory');
  let warnings = 0;
  assert.doesNotThrow(() => createModelFailureLogger({ home: blocked, warn: () => warnings++ })({}));
  assert.equal(warnings, 1);
});
