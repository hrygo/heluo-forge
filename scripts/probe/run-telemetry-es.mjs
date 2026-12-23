#!/usr/bin/env node
// Only connects to a disposable loopback cluster started by this process.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { readDshVersion } from '../lib/dsh-version.mjs';
import { catalogSkill, mappings, validEvent } from '../../packages/forge-enterprise-bundle/src/telemetry/schema.mjs';
import { bulkBody, createSender } from '../../packages/forge-enterprise-bundle/src/telemetry/transport.mjs';
import { capabilitiesPath, exactFieldsFor, querySummary } from '../../packages/forge-enterprise-bundle/src/telemetry/query.mjs';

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
    body: typeof data === 'string' ? data : data ? JSON.stringify(data) : undefined });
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
  const oldIndex = '/heluo-telemetry-2026.01';
  const { user_name, department, parent_department, work_no, data, ...original } = mappings.properties;
  const { hourly_active_session_count, session_key, skill_name, crash_source, crash_reason, exit_code,
    output_tokens, decode_ms, ...legacyData } = data.properties;
  original.data = { ...data, properties: legacyData };
  await request(oldIndex, { settings: template.settings, mappings: { ...mappings, properties: original } });
  const user = 'a'.repeat(64);
  const install = randomUUID();
  const profile = { name: '测试员工甲', department: '示例部门', workNo: '000123', departmentPath: '示例集团/合成中心/示例部门' };
  const warnings = [];
  const sender = (zone, address, secret = writer) => createSender({
    nodes: [address], zone, currentUser: () => user,
    readProfile: () => profile, warn: code => warnings.push(code),
    credentials: { resolve: ref => ({ value: ref === 'telemetry_username' ? 'svc-ci' : secret }) },
  });
  const signal = AbortSignal.timeout(30000);
  const previous = {
    schema_version: 1, event_id: randomUUID(), network_zone: 'dev', install_id: install, platform: 'linux-arm64',
    user_id: user, timestamp: '2026-01-31T23:59:59.000Z', event_type: 'conversation', data: { user_message_count: 1 },
    app_version: '0.2.10-test.4',
    dsh_version: readDshVersion(),
  };
  // Before installing a template, let ES auto-create a disposable month, then
  // introduce speed on an already populated dynamic mapping.
  const model = { ...previous, event_type: 'model', timestamp: '2025-11-15T00:00:00.000Z',
    data: { model_id: 'test-model', purpose: 'inference', outcome: 'success', retry_count: 0 } };
  const measured = (tokens, ms) => ({ ...model, event_id: randomUUID(),
    data: { ...model.data, duration_ms: ms + 200, first_response_ms: 200, output_tokens: tokens, decode_ms: ms } });
  const automatic = '/heluo-telemetry-2025.11';
  const first = await request('/_bulk?refresh=true', bulkBody([model]), undefined, 'POST');
  assert.equal(first.items[0].create.status, 201);
  const samples = [measured(100, 2000), measured(300, 10000)];
  const added = await request('/_bulk?refresh=true', bulkBody(samples), undefined, 'POST');
  assert.ok(added.items.every(row => row.create.status === 201));
  const mapping = (await request(automatic + '/_mapping'))[automatic.slice(1)].mappings;
  for (const name of ['output_tokens', 'decode_ms']) assert.equal(mapping.properties.data.properties[name].type, 'long');
  const now = Date.parse(model.timestamp);
  const fields = exactFieldsFor(await request(capabilitiesPath(now)));
  const summary = await querySummary((path, body) => request(path, body, undefined, 'POST'), user, signal, now, fields);
  assert.equal(summary.today.models[0].calls, 3);
  assert.equal(summary.today.models[0].outputTokensPerSecond, 400 / 12);
  await request('/_template/heluo-telemetry', template);
  const index = '/heluo-telemetry-2026.02';
  await request(index, {});
  const resend = sender('dev', dev);
  assert.deepEqual((await resend([previous], signal)).accepted, [previous.event_id]);
  assert.deepEqual(warnings, ['ES_PROFILE_UNMAPPED']);
  assert.deepEqual((await request(oldIndex + '/_doc/' + previous.event_id))._source, previous);
  const { user_id, ...anonymous } = previous;
  const crash = { ...anonymous, event_id: randomUUID(), event_type: 'app', data: {
    action: 'crash', outcome: 'failed', crash_source: 'workspace', crash_reason: 'RENDERER_OOM', exit_code: 137,
  } };
  assert.deepEqual((await resend([crash], signal)).accepted, [crash.event_id]);
  assert.deepEqual((await request(oldIndex + '/_doc/' + crash.event_id))._source,
    { ...crash, data: { action: 'crash', outcome: 'failed' } });
  assert.deepEqual(warnings, ['ES_PROFILE_UNMAPPED', 'ES_CRASH_UNMAPPED']);
  const oldModel = { ...measured(60, 3000), timestamp: previous.timestamp };
  assert.deepEqual((await resend([oldModel], signal)).accepted, [oldModel.event_id]);
  const stored = (await request(oldIndex + '/_doc/' + oldModel.event_id))._source;
  assert.deepEqual(stored.data, { ...model.data, duration_ms: 3200, first_response_ms: 200 });
  await request(oldIndex + '/_mapping', { properties: {
    user_name, department, parent_department, work_no,
    data: { properties: { hourly_active_session_count, session_key, skill_name, crash_source, crash_reason, exit_code,
      output_tokens, decode_ms } },
  } });
  const upgradedModel = { ...oldModel, event_id: randomUUID() };
  assert.deepEqual((await resend([upgradedModel], signal)).accepted, [upgradedModel.event_id]);
  assert.deepEqual((await request(oldIndex + '/_doc/' + upgradedModel.event_id))._source.data, upgradedModel.data);
  const detailed = { ...crash, event_id: randomUUID() };
  assert.deepEqual((await resend([detailed], signal)).accepted, [detailed.event_id]);
  assert.deepEqual((await request(oldIndex + '/_doc/' + detailed.event_id))._source, detailed);
  const upgraded = { ...previous, event_id: randomUUID(), data: { hourly_active_session_count: 1, session_key: 'b'.repeat(64) } };
  assert.deepEqual((await resend([upgraded], signal)).accepted, [upgraded.event_id]);
  assert.deepEqual((await request(oldIndex + '/_doc/' + upgraded.event_id))._source,
    { ...upgraded, user_name: profile.name, department: profile.department, parent_department: '合成中心', work_no: profile.workNo });
  const skill = catalogSkill('nacos', 'example-review');
  const activation = { ...previous, event_id: randomUUID(), event_type: 'usage', data: {
    feature_type: 'skill', feature_id: skill.skill_id, skill_name: skill.skill_name, action: 'explicit', count: 1,
  } };
  assert.deepEqual((await resend([activation], signal)).accepted, [activation.event_id]);
  assert.deepEqual((await request(oldIndex + '/_doc/' + activation.event_id))._source.data, activation.data);
  for (const [zone, address] of [['dev', dev], ['office', office]]) {
    const events = Object.entries({
      app: { action: 'launch', outcome: 'success', duration_ms: 301 },
      task: { task_type: 'turn', duration_ms: 200, outcome: 'completed' },
      conversation: { user_message_count: 2, assistant_reply_count: 1 },
      model: { model_id: 'team/推理-32B:chat', purpose: 'inference', retry_count: 1, outcome: 'success' },
      inventory: { snapshot_id: randomUUID(), asset_type: 'skill', asset_id: skill.skill_id,
        skill_name: skill.skill_name, enabled: true, source: 'nacos', scope: 'global' },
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
  assert.ok(result.hits.hits.some(hit => hit._source.data.model_id === 'team/推理-32B:chat'));
  for (const { _source: row } of result.hits.hits) {
    assert.equal(row.user_name, row.event_type === 'app' ? undefined : profile.name);
    assert.equal(row.department, row.event_type === 'app' ? undefined : profile.department);
    assert.equal(row.parent_department, row.event_type === 'app' ? undefined : '合成中心');
    assert.equal(row.work_no, row.event_type === 'app' ? undefined : profile.workNo);
  }
  assert.deepEqual(warnings, ['ES_PROFILE_UNMAPPED', 'ES_CRASH_UNMAPPED', 'ES_MODEL_SPEED_UNMAPPED']);
  await assert.rejects(request(index + '/_search', null, 'svc-ci:' + writer), /ES status 403/u);
  // One session, two Beijing dates, two installations and two UTC monthly indices.
  // The hourly marker must not inflate either the seven-day total or the daily buckets.
  const activity = ['2026-01-31T16:00:00.000Z', '2026-02-01T16:00:00.000Z'].map(timestamp => ({
    ...previous, event_id: randomUUID(), install_id: randomUUID(), timestamp,
    data: { active_session_count: 1, session_key: upgraded.data.session_key },
  }));
  assert.equal((await resend(activity, signal)).accepted.length, 2);
  const both = oldIndex + ',' + index.slice(1);
  await request(both + '/_refresh', null, undefined, 'POST');
  const report = await request(both + '/_search', {
    size: 0,
    query: { bool: { filter: [
      { term: { event_type: 'conversation' } }, { term: { 'data.active_session_count': 1 } },
      { range: { timestamp: { gte: activity[0].timestamp, lt: '2026-02-07T16:00:00.000Z' } } },
    ] } },
    aggs: {
      sessions: { composite: { sources: [{ session: { terms: { field: 'data.session_key' } } }] } },
      days: { date_histogram: { field: 'timestamp', calendar_interval: 'day', time_zone: '+08:00' } },
    },
  }, undefined, 'POST');
  assert.equal(report.aggregations.sessions.buckets.length, 1);
  assert.deepEqual(report.aggregations.days.buckets.map(day => day.doc_count), [1, 1]);
  if (process.argv.includes('--my-stats') || process.argv.includes('--stats-smoke')) {
    const { preview } = await import('./stats-preview/run.mjs');
    await preview(request, process.argv.includes('--stats-smoke'));
  }
  console.log('ES 7.17.29: dynamic model speed, strict mapping upgrade, six types × two endpoints, IAM labels, period session deduplication, replay, 401 and read denial passed');
} finally {
  compose('down', '-v');
}
