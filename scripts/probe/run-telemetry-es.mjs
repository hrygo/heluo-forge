#!/usr/bin/env node
// Only connects to a disposable loopback cluster started by this process.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { readDshVersion } from '../lib/dsh-version.mjs';
import { mappings, validEvent } from '../../packages/forge-enterprise-bundle/src/telemetry/schema.mjs';
import { createSender } from '../../packages/forge-enterprise-bundle/src/telemetry/transport.mjs';

const template = { index_patterns: ['heluo-telemetry-*'], settings: { number_of_shards: 1 }, mappings };
if (process.argv.includes('--template')) {
  console.log(JSON.stringify(template, null, 2));
  process.exit(0);
}
const password = randomUUID();
const writer = randomUUID();
const project = 'forge949-' + randomUUID();
const file = fileURLToPath(new URL('../../deploy/clients/telemetry-test.compose.yml', import.meta.url));
const compose = (...args) => execFileSync('docker', ['compose', '-p', project, '-f', file, ...args], {
  env: { ...process.env, ELASTIC_PASSWORD: password }, stdio: 'inherit',
});
const dev = 'http://127.0.0.1:19200';
const office = 'http://127.0.0.1:19201';
async function request(path, data, auth = 'elastic:' + password, method = data ? 'PUT' : 'GET') {
  const res = await fetch(dev + path, { method, redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { authorization: 'Basic ' + Buffer.from(auth).toString('base64'), 'content-type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined });
  if (!res.ok) throw new Error('ES status ' + res.status);
  return res.json();
}

try {
  compose('up', '-d', '--pull', 'missing');
  let info;
  for (let i = 0; i < 90 && !info; i++) {
    try { info = await request('/'); } catch { await delay(1000); }
  }
  assert.equal(info?.cluster_name, 'heluo-telemetry-test');
  assert.equal(info.version.number, '7.17.29');
  await request('/_security/role/metrics', { indices: [{ names: template.index_patterns, privileges: ['create_doc'] }] });
  await request('/_security/user/svc-ci', { password: writer, roles: ['metrics'] });
  template.settings.number_of_replicas = 0;
  await request('/_template/heluo-telemetry', template);
  const index = '/heluo-telemetry-2026.02';
  await request(index, {});
  const user = 'a'.repeat(64);
  const install = randomUUID();
  const sender = (zone, address, secret = writer) => createSender({
    nodes: [address], zone, currentUser: () => user,
    credentials: { resolve: ref => ({ value: ref === 'telemetry_username' ? 'svc-ci' : secret }) },
  });
  const signal = AbortSignal.timeout(30000);
  for (const [zone, address] of [['dev', dev], ['office', office]]) {
    const events = Object.entries({
      app: { action: 'launch', outcome: 'success', duration_ms: 301 },
      task: { task_type: 'turn', duration_ms: 200, outcome: 'completed' },
      conversation: { user_message_count: 2, assistant_reply_count: 1 },
      model: { model_id: 'deepseek-chat', purpose: 'inference', retry_count: 1, outcome: 'success' },
      inventory: { snapshot_id: randomUUID(), asset_type: 'skill', asset_count: 0 },
      usage: { feature_type: 'tool', feature_id: 'skill', action: 'call', count: 2 },
    }).map(([event_type, data]) => ({
      schema_version: 1, event_id: randomUUID(), network_zone: zone, install_id: install, platform: 'linux-arm64',
      ...(event_type !== 'app' && { user_id: user }), timestamp: '2026-02-28T23:59:59.000Z',
      event_type, data, app_version: '1.0.0',
      dsh_version: readDshVersion(),
    }));
    assert.ok(events.every(validEvent));
    const send = sender(zone, address);
    for (let i = 0; i < 2; i++) {
      const result = await send(events, signal);
      assert.deepEqual(result.accepted, events.map(e => e.event_id));
    }
    assert.equal((await sender(zone, address, randomUUID())(events, signal)).pause, true);
  }
  await request(index + '/_refresh', null, undefined, 'POST');
  const result = await request(index + '/_search?size=20');
  assert.equal(result.hits.total.value, 12);
  assert.ok(result.hits.hits.every(hit => validEvent(hit._source)));
  await assert.rejects(request(index + '/_search', null, 'svc-ci:' + writer), /ES status 403/u);
  console.log('ES 7.17.29: six types × two endpoints, replay, 401 and read denial passed');
} finally {
  compose('down', '-v');
}
