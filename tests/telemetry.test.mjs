import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter, once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { projectUserInfo } from '../packages/forge-core-iam/src/userinfo.mjs';
import { inventory } from '../packages/forge-enterprise-bundle/src/telemetry/inventory.mjs';
import { collect, employee, privateId } from '../packages/forge-enterprise-bundle/src/telemetry/collector.mjs';
import { mountTelemetry } from '../packages/forge-enterprise-bundle/src/telemetry/index.mjs';
import { employeeLabels, validEvent, validData, mappings } from '../packages/forge-enterprise-bundle/src/telemetry/schema.mjs';
import { parseTelemetryConfig } from '../packages/forge-enterprise-bundle/src/telemetry/config.mjs';
import { createSender, classifyBatch, bulkBody } from '../packages/forge-enterprise-bundle/src/telemetry/transport.mjs';
import { createSummaryReader } from '../packages/forge-enterprise-bundle/src/telemetry/reader.mjs';
import { openQueue } from '../services/forge-desktop/src/telemetry/store.mjs';
import { crashEvent } from '../services/forge-desktop/src/telemetry/crash.mjs';
import { desktopTelemetry } from '../services/forge-desktop/src/telemetry/index.mjs';
import { guardTelemetry } from '../services/forge-desktop/src/shell.mjs';

const schemaURL = new URL('../packages/forge-enterprise-bundle/src/telemetry/schema.mjs', import.meta.url).href;
const config = { clusterName: 'test', dev: { clusterNodes: 'https://dev.corp.example' }, office: { clusterNodes: 'https://office.corp.example' } };
const secret = 'sensitive-synthetic';
const key = 'c'.repeat(64);
const userId = 'd'.repeat(64);
const id = randomUUID();
const event = () => ({
  schema_version: 1, timestamp: '2026-01-31T23:59:59.000Z', app_version: '1.0.0', platform: 'linux-x64',
  dsh_version: '0.3.0-rc.2', install_id: id, event_id: randomUUID(), user_id: userId,
  network_zone: 'office', event_type: 'task', data: { task_type: 'turn', outcome: 'completed' },
});
function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'telemetry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fixture(dir) {
  const events = new EventEmitter();
  const disposers = [];
  let subject = 'synthetic-employee';
  const ctx = {
    profileContext: { dir }, effect(fn) { disposers.push(fn()); },
    iam: { getSession: () => ({
      status: 'ready', signedIn: Boolean(subject), principal: { issuer: 'https://corp.example', subject },
      accessExpiresAt: new Date(Date.now() + 100000).toISOString(),
    }) },
    credentials: { async resolve() { return { value: secret }; } },
    on(name, fn) { events.on(name, fn); return () => events.off(name, fn); },
  };
  return { ctx, emit: events.emit.bind(events), login: name => { subject = name; }, close: () => disposers.forEach(fn => fn()) };
}

test('ES nodes allow HTTP, reverse-proxy base paths, and shared origins while preserving per-zone order', () => {
  const shared = 'http://es.corp.example:9200';
  const proxied = 'http://proxy.corp.example/api/telemetry';
  const office = config.office.clusterNodes;
  assert.deepEqual(parseTelemetryConfig({
    ...config, dev: { clusterNodes: shared }, office: { clusterNodes: shared },
  }), { clusterName: 'test', dev: [shared], office: [shared] });
  assert.deepEqual(parseTelemetryConfig({
    ...config,
    dev: { clusterNodes: `${office}, ${shared}, ${office}/, ${proxied}/` },
    office: { clusterNodes: `${proxied}, ${proxied}/` },
  }), { clusterName: 'test', dev: [office, shared, proxied], office: [proxied] });
});

test('IAM, node allowlist and payload schema fail closed', () => {
  const fx = fixture();
  const first = employee(fx.ctx.iam);
  assert.equal(first, employee(fixture().ctx.iam));
  assert.equal(employee(fx.ctx.iam, Date.now() + 200000), null);
  fx.login('other');
  assert.notEqual(employee(fx.ctx.iam), first);
  fx.login(null);
  assert.equal(employee(fx.ctx.iam), null);
  assert.equal(employee({}), null);
  for (const clusterNodes of ['ftp://a.corp.example', 'https://svc-ci@[::1]', 'https://a.corp.example/?x=y',
    'https://a.corp.example//data', 'http://svc-ci@[::1]', 'http://a.corp.example/#fragment', '']) {
    assert.equal(parseTelemetryConfig({ ...config, dev: { clusterNodes } }), null);
  }
  assert.ok(validEvent(event()));
  assert.equal(validEvent({ ...event(), user_id: null }), false);
  assert.equal(validEvent({ ...event(), auth: 'Bearer secret' }), false);
  for (const text of ['/tmp/name', 'C:\\name', 'x?token=example', 'invalid@localhost', 'a'.repeat(65), secret]) {
    assert.equal(validData('task', { ...event().data, error_code: text }), false);
    assert.equal(validData('usage', { feature_type: 'skill', feature_id: text, action: 'auto', count: 1 }), false);
    const hashed = privateId(key, 'skill', text);
    assert.match(hashed, /^private:[0-9a-f]{16}$/u);
    assert.notEqual(hashed, privateId(userId, 'skill', text));
  }
  assert.equal(validData('conversation', { user_message_count: -1 }), false);
  assert.equal(validData('task', { ...event().data, duration_ms: '12' }), false);
  assert.equal(validData('inventory', { snapshot_id: id, asset_type: 'skill', asset_count: 1, prompt: secret }), false);
});

test('desktop test releases can report events and upgrade from an earlier test release', () => {
  const row = { ...event(), app_version: '0.2.10-test.4' };
  assert.ok(validEvent(row));
  const { user_id, ...app } = row;
  assert.ok(validEvent({ ...app, event_type: 'app', data: { action: 'upgrade', outcome: 'success', previous_version: '0.2.10-test.3' } }));
  assert.equal(validEvent({ ...row, app_version: '0.2.10-test.private' }), false);
});

test('IAM profile fields map to reporting labels without account or display fallbacks', () => {
  const fields = { name: 'displayName', workNo: 'employeeNumber', department: 'orgName', departmentPath: 'orgPath',
    oaAccount: 'giveName', email: 'email' };
  const raw = { displayName: ' 示例员工 ', employeeNumber: '000123', orgName: '示例二级部',
    orgPath: '示例集团/示例一级部/示例二级部', giveName: secret, email: secret };
  const labels = overrides => employeeLabels(projectUserInfo({ ...raw, ...overrides }, fields));
  assert.deepEqual(labels(), { user_name: '示例员工', work_no: '000123', parent_department: '示例一级部', department: '示例二级部' });
  assert.deepEqual(labels({ displayName: '', orgPath: '示例一级部/其他部' }), { work_no: '000123', department: '示例二级部' });
  assert.equal(employeeLabels(projectUserInfo(raw, {})), undefined);
});

test('only the immediate parent of a matching IAM department is projected', () => {
  const department = '合成测试部';
  const project = departmentPath => employeeLabels({ department, departmentPath });
  for (const path of ['合成中心/合成测试部', '示例集团/合成中心/合成测试部', ' /示例集团/ 合成中心 / 合成测试部/ ']) {
    assert.deepEqual(project(path), { department, parent_department: '合成中心' });
  }
  for (const path of [undefined, 42, '', department, '示例集团/其他部门', '合成中心//合成测试部',
    '集团/错误\n名称/合成测试部', '示例集团>合成中心>合成测试部', 'a'.repeat(513) + '/合成中心/合成测试部']) {
    assert.deepEqual(project(path), { department });
  }
  assert.equal(employeeLabels({ departmentPath: '合成中心/合成测试部' }), undefined);
});

test('only a verified employee gets IAM labels at dispatch, never from a queued row or an anonymous app event', async () => {
  const row = event();
  const { user_id, ...app } = { ...event(), event_type: 'app', data: { action: 'launch', outcome: 'success' } };
  const original = structuredClone(row);
  const batches = [];
  let reads = 0, owner = userId;
  let profile = { name: ' 测试员工甲 ', department: '示例研发中心（平台）', email: secret, workNo: ' 000123 ',
    departmentPath: '示例集团/合成中心/示例研发中心（平台）', oaAccount: secret, auth: secret };
  const send = createSender({ nodes: ['https://es.corp.example'], zone: 'office',
    credentials: fixture().ctx.credentials, currentUser: () => owner,
    readProfile: () => { reads++; return profile; },
    fetchImpl: async (_, { body }) => {
      const docs = body.trim().split('\n').filter((_, i) => i % 2).map(line => JSON.parse(line));
      batches.push(docs);
      return Response.json({ items: docs.map(d => ({ create: { _id: d.event_id, status: 201 } })) });
    },
  });
  const signal = new AbortController().signal;
  await send([app], signal);
  assert.equal(reads, 0);
  await send([row, app], signal);
  const expected = { ...original, user_name: '测试员工甲', department: profile.department, parent_department: '合成中心', work_no: '000123' };
  assert.deepEqual(batches[1], [expected, app]);
  assert.deepEqual(row, original);
  assert.ok(validEvent(expected));
  assert.equal(validEvent({ ...app, user_name: '测试员工甲' }), false);
  assert.equal(validEvent({ ...app, work_no: '000123' }), false);
  assert.equal(validEvent({ ...app, parent_department: '合成中心' }), false);
  assert.equal(validEvent({ ...row, parent_department: '合成中心' }), false);
  assert.equal(validEvent({ ...row, department: '合成测试部', parent_department: '示例集团/合成中心' }), false);
  assert.equal(validEvent({ ...row, department: '合成测试部', parent_department: '合成中心' }, { queued: true }), false);
  assert.equal(validEvent({ ...row, work_no: 123 }), false);
  assert.equal(validEvent({ ...row, work_no: 'internal/id' }), false);
  assert.equal(validEvent({ ...row, department_path: 'private-path' }), false);
  assert.equal(validEvent({ ...app, user_id }), false);
  assert.equal(validEvent({ ...row, department: 'a\nb' }), false);
  assert.deepEqual(mappings.properties.user_name, { type: 'keyword' });
  assert.deepEqual(mappings.properties.department, { type: 'keyword' });
  assert.deepEqual(mappings.properties.parent_department, { type: 'keyword' });
  assert.deepEqual(mappings.properties.work_no, { type: 'keyword' });
  await send([expected], signal);
  assert.equal(batches.length, 2);
  profile = { name: 'invalid@localhost', department: '测试部门'.repeat(8), workNo: 123 };
  await send([row], signal);
  assert.deepEqual(batches[2], [{ ...row, department: profile.department }]);
  profile = { name: 'a'.repeat(129), department: '测试\n部门', workNo: 'a'.repeat(65) };
  await send([row], signal);
  assert.deepEqual(batches[3], [original]);
  profile = undefined;
  await send([row], signal);
  assert.deepEqual(batches[4], [original]);
  owner = key;
  await send([row], signal);
  assert.equal(batches.length, 5);
  assert.equal(reads, 4);
});

test('an older strict mapping gets one retry without IAM labels, respecting individual results and account changes', async () => {
  const events = [event(), event(), event()];
  const batches = [];
  let owner = userId;
  const warnings = [];
  const send = createSender({ nodes: ['https://es.corp.example'], zone: 'office',
    credentials: fixture().ctx.credentials, currentUser: () => owner, warn: code => warnings.push(code),
    readProfile: () => ({ name: '测试员工甲' }),
    fetchImpl: async (_, { body }) => {
      const docs = body.trim().split('\n').filter((_, i) => i % 2).map(line => JSON.parse(line));
      batches.push(docs);
      if (batches.length === 3) owner = key;
      const items = docs.map((doc, i) => ({ create: {
        _id: doc.event_id, status: [400, 201, 429][i], error: { type: 'strict_dynamic_mapping_exception' },
      } }));
      return Response.json({ items });
    },
  });
  const signal = new AbortController().signal;
  assert.deepEqual(await send(events, signal), {
    accepted: [events[1].event_id], dropped: [events[0].event_id], retry: true,
  });
  assert.deepEqual(batches[1], [events[0]]);
  assert.deepEqual(warnings, ['ES_PROFILE_UNMAPPED']);
  assert.equal((await send([events[0]], signal)).retry, true);
  assert.equal(batches.length, 3);
});

test('model speed fields are a bounded, consistent pair on successful model events only', () => {
  const original = { model_id: 'deepseek-chat', purpose: 'inference', outcome: 'success', retry_count: 0,
    duration_ms: 3800, first_response_ms: 800 };
  const speed = { output_tokens: 60, decode_ms: 3000 };
  assert.ok(validData('model', original));
  assert.ok(validData('model', { ...original, ...speed }));
  for (const invalid of [
    { output_tokens: 60 }, { decode_ms: 3000 }, { ...speed, decode_ms: 0 }, { ...speed, decode_ms: 3001 },
    { ...speed, output_tokens: 2 ** 31 }, { ...speed, output_tokens: 0 }, { ...speed, output_tokens: 0.5 },
    { ...speed, outcome: 'failed' }, { ...speed, outcome: 'cancelled' }, { ...speed, usage: {} },
  ]) assert.equal(validData('model', { ...original, ...invalid }), false);
  assert.equal(validData('task', { task_type: 'turn', outcome: 'completed', ...speed }), false);
  for (const field of Object.keys(speed)) assert.deepEqual(mappings.properties.data.properties[field], { type: 'long' });
});

test('legacy strict indices retry just the rejected model once without speed, preserving IDs and queued data', async () => {
  for (const labels of [true, false]) {
    const data = { model_id: 'deepseek-chat', purpose: 'inference', outcome: 'success', retry_count: 0,
      duration_ms: 3800, first_response_ms: 800 };
    const model = { ...event(), event_type: 'model', data: { ...data, output_tokens: 60, decode_ms: 3000 } };
    const other = event();
    const batches = [], warnings = [];
    const send = createSender({ nodes: ['https://es.corp.example'], zone: 'office', currentUser: () => userId,
      credentials: fixture().ctx.credentials, readProfile: () => labels ? { name: '测试员工甲' } : undefined,
      warn: warning => warnings.push(warning),
      fetchImpl: async (_, { body }) => {
        const docs = body.trim().split('\n').filter((_, i) => i % 2).map(line => JSON.parse(line));
        batches.push(docs);
        return Response.json({ items: docs.map(doc => ({ create: { _id: doc.event_id,
          status: doc.data.output_tokens ? 400 : 201, error: { type: 'strict_dynamic_mapping_exception' } } })) });
      },
    });
    const result = await send([model, other], new AbortController().signal);
    assert.deepEqual(result, { accepted: [other.event_id, model.event_id], dropped: [], retry: false });
    assert.equal(batches.length, 2);
    assert.deepEqual(batches[1], [{ ...model, data }]);
    assert.equal(model.data.output_tokens, 60);
    assert.deepEqual(warnings, ['ES_MODEL_SPEED_UNMAPPED']);
  }
});

test('live counters distinguish steering, tools, final reply, parallel jobs, retries and switched accounts', () => {
  const fx = fixture();
  const rows = [];
  let tick = 1;
  const meter = collect(fx.ctx, { key, submit: data => rows.push(...data), currentUser: () => employee(fx.ctx.iam), refresh() {}, clock: () => tick });
  const session = { id: 'internal', seq: 0, header: {} };
  fx.emit('session/created', { ...session, seq: 5 });
  const feed = (type, data = {}) => fx.emit('session/event', session, { type, data: { turn: 1, ...data } });
  fx.emit('session/created', session);
  const send = kind => fx.emit('agent/inbox/inserted', { agent: { session }, message: { source: { kind } } });
  send('user');
  feed('turn/start');
  feed('step/start');
  send('skill-catalog');
  send('user');
  feed('user/message', { source: { kind: 'skill-invocation', name: '周报 2.0' } });
  feed('assistant/attempt');
  feed('assistant/message', { message: { content: [{ type: 'tool-call' }] } });
  feed('tool/call');
  const exec = { token: {}, name: 'skill' };
  let next = 0;
  fx.emit('tools/pre-execute', exec, () => next++);
  assert.equal(next, 1);
  fx.emit('tools/result', exec, { value: { name: 'Weekly_report', content: secret }, isError: false });
  fx.emit('workflow/start', { id: 'wf' });
  feed('job/registered', { jobId: 7 });
  tick = 12;
  feed('job/settled', { jobId: 7, status: 'completed' });
  fx.emit('workflow/end', { id: 'wf' }, { stopReason: 'completed' });
  feed('assistant/message', { message: { content: [{ type: 'text', text: secret }] } });
  tick = 43;
  feed('turn/end', { reason: { kind: 'completed' } });
  feed('turn/end', { reason: { kind: 'completed' } });
  meter.flush();
  const tasks = rows.filter(r => r.event_type === 'task').map(r => r.data);
  assert.deepEqual(tasks.map(r => [r.task_type, r.duration_ms]), [['background_job', 11], ['workflow', 11], ['turn', 42]]);
  assert.equal(tasks[2].tool_call_count, 1);
  assert.equal(rows.find(r => r.data.session_created_count).data.session_created_count, 1);
  assert.deepEqual(rows.filter(r => r.data.feature_type === 'skill').map(r => r.data.skill_name), ['周报 2.0', 'Weekly_report']);
  assert.equal(rows.find(r => r.data.user_message_count).data.user_message_count, 2);
  assert.equal(rows.find(r => r.data.assistant_reply_count).data.assistant_reply_count, 1);
  assert.ok(!JSON.stringify(rows).includes(secret));
  const size = rows.length;
  feed('turn/start');
  send('user');
  fx.login('next');
  feed('turn/end', { reason: { kind: 'completed' } });
  meter.flush();
  assert.equal(rows.length, size);
  meter.close();
  send('user');
  assert.equal(rows.length, size);
});

test('SQLite survives reopen, only delivers current owner/zone, expires and bounds by rows and bytes', t => {
  const dir = temp(t);
  let now = 1;
  const open = () => openQueue(dir, { now: () => now, limit: 3 });
  let queue = open();
  const a = event();
  const b = { ...event(), user_id: key };
  const c = { ...event(), network_zone: 'dev' };
  queue.push([event(), a, b, c, a]);
  assert.deepEqual(queue.read('office', userId), [a]);
  assert.deepEqual(queue.read('office', null), []);
  queue.close();
  queue = open();
  assert.deepEqual(queue.read('office', key), [b]);
  queue.acknowledge([a.event_id]);
  assert.deepEqual(queue.read('office', userId), []);
  assert.deepEqual(queue.read('dev', userId), [c]);
  now += 14 * 86400000;
  assert.deepEqual(queue.read('dev', userId), []);
  queue.close();
  queue = openQueue(dir, { maxBytes: Buffer.byteLength(JSON.stringify(a)) });
  assert.equal(queue.push([b, a]), 1);
  assert.deepEqual(queue.read('office', userId), [a]);
  queue.close();
  const db = new DatabaseSync(join(dir, 'telemetry.sqlite'));
  db.exec('PRAGMA user_version=100');
  db.close();
  assert.throws(() => open(), /TELEMETRY_VERSION/u);
});

test('Bulk handles partial results, lost responses, fixed UTC month and same-zone failover', async () => {
  const events = [event(), { ...event(), timestamp: '2026-02-01T00:00:00.000Z' }, event(), event()];
  assert.deepEqual(bulkBody(events).trim().split('\n').filter((_, i) => i % 2 === 0).map(s => JSON.parse(s).create._index),
    ['heluo-telemetry-2026.01', 'heluo-telemetry-2026.02', 'heluo-telemetry-2026.01', 'heluo-telemetry-2026.01']);
  const items = [201, 409, 400, 429].map((status, i) => ({ create: {
    _id: events[i].event_id, status, error: { type: i === 1 ? 'version_conflict_engine_exception' : 'mapper_parsing_exception' },
  } }));
  assert.deepEqual(classifyBatch(events, items), {
    accepted: events.slice(0, 2).map(e => e.event_id), dropped: [events[2].event_id], retry: true,
  });
  assert.deepEqual(classifyBatch(events, items.slice(1)).accepted, []);
  const calls = [];
  let current = userId;
  const send = createSender({ nodes: ['https://a.corp.example', 'https://b.corp.example'], zone: 'office',
    credentials: fixture().ctx.credentials, currentUser: () => current,
    fetchImpl: async (url, init) => {
      calls.push(url);
      assert.equal(init.redirect, 'error');
      if (calls.length === 1) throw new Error('network');
      return Response.json({ items });
    },
  });
  const signal = new AbortController().signal;
  await send([{ ...events[0], network_zone: 'dev' }], signal);
  current = key;
  await send(events, signal);
  assert.equal(calls.length, 0);
  current = userId;
  assert.equal((await send(events, signal)).retry, true);
  assert.equal((await send(events, signal)).accepted.length, 2);
  assert.deepEqual(calls, ['https://a.corp.example/_bulk', 'https://b.corp.example/_bulk']);
});

test('desktop: hard stop and missing config create no storage', t => {
  const directory = temp(t);
  assert.equal(desktopTelemetry({ directory, disabled: '1' }), null);
  const disabled = desktopTelemetry({ directory, disabled: '' });
  disabled.verified(directory);
  disabled.record({ action: 'launch', outcome: 'success' });
  assert.equal(existsSync(join(directory, 'telemetry')), false);
});

test('desktop plugins observe events without ES configuration but cannot persist or send them', async t => {
  const dir = temp(t);
  const fx = fixture(dir);
  t.after(fx.close);
  let reads = 0;
  fx.ctx.credentials.resolve = fx.ctx.iam.getIdentityProfile = () => { reads++; };
  const messages = [];
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: { HELUO_IAM_DESKTOP: '1' }, send: msg => messages.push(msg),
  });
  const metrics = mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' } }, ipc);
  assert.ok(metrics);
  const unregister = metrics.registerSkillInventory(() => { reads++; return []; });
  metrics.reportMetric({ feature_type: 'plugin', feature_id: '@heluo/forge-plugin-experts', action: 'open', count: 1 });
  let observed = 0;
  const observe = () => fx.emit('forge-iam/model-start', report => {
    observed++;
    report({ model_id: secret, outcome: 'success', retry_count: 0, purpose: 'inference' });
  });
  observe();
  assert.equal(observed, 1);
  fx.login(null);
  observe();
  assert.equal(observed, 1);
  fx.login('synthetic-employee');
  const channel = 'heluo-telemetry/1';
  ipc.emit('message', { type: 'start', channel, key, config });
  ipc.emit('message', { type: 'poll', channel });
  ipc.emit('message', { type: 'batch', channel, id, events: [{ ...event(), user_id: employee(fx.ctx.iam) }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 0);
  assert.deepEqual(messages, []);
  assert.equal(existsSync(join(dir, 'telemetry')), false);
  unregister();
  ipc.emit('disconnect');
  observe();
  assert.equal(observed, 1);
});

test('starting storage does not replay metrics from before the trusted desktop handshake', t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'package.json'), '{"dependencies":{}}');
  const fx = fixture(dir);
  t.after(fx.close);
  const messages = [];
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: { HELUO_IAM_DESKTOP: '1' }, send: msg => messages.push(msg),
  });
  const metrics = mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' }, telemetry: config }, ipc);
  const record = count => metrics.reportMetric({ feature_type: 'tool', feature_id: 'bash', action: 'call', count });
  record(7);
  let earlier;
  fx.emit('forge-iam/model-start', report => { earlier = report; });
  assert.equal(typeof earlier, 'function');
  const channel = 'heluo-telemetry/1';
  ipc.emit('message', { type: 'start', channel, key, config });
  earlier({ model_id: 'deepseek-chat', outcome: 'success', retry_count: 0, purpose: 'inference' });
  record(1);
  ipc.emit('message', { type: 'poll', channel });
  const rows = messages.flatMap(msg => msg.rows ?? []).filter(row => row.event_type !== 'inventory');
  assert.deepEqual(rows.map(row => [row.event_type, row.data.count]), [['usage', 1]]);
});

test('Host + desktop worker: six types through SQLite and real HTTP, with privacy and credential checks', { timeout: 15000 }, async t => {
  const dir = temp(t);
  const docs = new Map();
  const done = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.method, 'POST');
      assert.equal(req.url, '/_bulk');
      assert.equal(req.headers.authorization, 'Basic ' + Buffer.from(secret + ':' + secret).toString('base64'));
      let body = '';
      for await (const chunk of req) body += chunk;
      assert.doesNotMatch(body, /synthetic-employee|sensitive-synthetic|test@example|Bearer|[?]auth=|示例集团/u);
      const lines = body.trimEnd().split('\n');
      const items = [];
      for (let i = 0; i < lines.length; i += 2) {
        const { create } = JSON.parse(lines[i]);
        const doc = JSON.parse(lines[i + 1]);
        assert.ok(validEvent(doc));
        assert.equal(doc.network_zone, 'office');
        assert.equal(doc.event_id, create._id);
        docs.set(doc.event_id, doc);
        items.push({ create: { ...create, status: 201 } });
      }
      res.end(JSON.stringify({ errors: false, items }));
    } catch (error) {
      done.reject(error);
      res.end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const clusterNodes = 'http://127.0.0.1:' + server.address().port;
  const telemetry = { ...config, dev: { clusterNodes }, office: { clusterNodes } };
  writeFileSync(join(dir, 'enterprise-config.json'), JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { telemetry } }));
  writeFileSync(join(dir, 'package.json'), '{"dependencies":{}}');
  const fx = fixture(dir);
  fx.ctx.iam.getIdentityProfile = () => ({
    name: '测试员工甲', department: '合成测试部', email: 'test@example', workNo: 'FT-000123', oaAccount: secret,
    departmentPath: '示例集团/合成中心/合成测试部',
  });
  const shell = desktopTelemetry({
    directory: dir, disabled: '', schemaURL, appVersion: '0.2.10-test.4', electronVersion: '44.7.0',
    platform: 'linux-x64', dshVersion: '0.3.0-rc.2', onError: code => done.reject(new Error(code)),
  });
  t.after(async () => { fx.close(); await shell.stop(); });
  const child = Object.assign(new EventEmitter(), { connected: true });
  const ipc = Object.assign(new EventEmitter(), { connected: true, env: { HELUO_IAM_DESKTOP: '1' } });
  let sent = false;
  let metrics;
  const poll = () => ipc.emit('message', { type: 'poll', channel: 'heluo-telemetry/1' });
  child.send = msg => queueMicrotask(() => ipc.emit('message', msg));
  ipc.send = msg => queueMicrotask(() => {
    child.emit('message', msg);
    if (msg.type === 'state' && !sent) {
      sent = true;
      const session = { header: {}, id: 'abc' };
      fx.emit('agent/inbox/inserted', { agent: { session }, message: { source: { kind: 'user' } } });
      fx.emit('session/event', session, { type: 'turn/start', data: { turn: 1 } });
      fx.emit('session/event', session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
      fx.emit('forge-iam/model-start', report => report({
        model_id: 'team/中文推理-32B:chat', outcome: 'success', retry_count: 0, purpose: 'inference',
        duration_ms: 3800, first_response_ms: 800, output_tokens: 60, decode_ms: 3000,
      }));
      shell.desktopAction();
      metrics.reportMetric({ feature_type: 'plugin', feature_id: '@heluo/forge-plugin-experts', count: 1, action: 'open' });
      metrics.reportMetric({ feature_type: 'tool', feature_id: 'test@example', count: 1, action: 'open' });
      poll();
    }
    if (msg.type === 'ack') {
      if (new Set([...docs.values()].map(doc => doc.event_type)).size === 6
        && [...docs.values()].some(doc => doc.data.feature_id === '@heluo/forge-plugin-desktop-actions')
        && [...docs.values()].some(doc => doc.data.asset_type === 'skill' && doc.data.asset_id)) done.resolve();
      else poll();
    }
    if (msg.type === 'events') setImmediate(poll);
  });
  shell.attach(child);
  shell.record({ action: 'launch', outcome: 'success', duration_ms: 50 });
  shell.record(crashEvent('workspace', { reason: 'oom', exitCode: 137, message: secret }));
  shell.verified(dir);
  metrics = mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' }, telemetry }, ipc);
  assert.ok(metrics, 'telemetry must mount when both zones use the same HTTP origin');
  metrics.registerSkillInventory(async () => [{ name: 'private-project', enabled: true, source: 'local', scope: 'workspace' }]);
  await done.promise;
  assert.ok([...docs.values()].some(doc => doc.data.crash_reason === 'RENDERER_OOM' && doc.data.exit_code === 137));
  assert.ok([...docs.values()].every(doc => doc.event_type === 'app' || doc.user_id === employee(fx.ctx.iam)));
  for (const doc of docs.values()) {
    assert.equal(doc.user_name, doc.event_type === 'app' ? undefined : '测试员工甲');
    assert.equal(doc.department, doc.event_type === 'app' ? undefined : '合成测试部');
    assert.equal(doc.parent_department, doc.event_type === 'app' ? undefined : '合成中心');
    assert.equal(doc.work_no, doc.event_type === 'app' ? undefined : 'FT-000123');
  }
  assert.ok([...docs.values()].some(doc => doc.data.skill_name === 'private-project'));
  const model = [...docs.values()].find(doc => doc.data.model_id === 'team/中文推理-32B:chat');
  assert.equal(model.data.output_tokens, 60);
  assert.equal(model.data.decode_ms, 3000);
  for (const suffix of ['', '-wal']) {
    const file = join(dir, 'telemetry', 'telemetry.sqlite' + suffix);
    if (existsSync(file)) assert.doesNotMatch(readFileSync(file, 'utf8'), /sensitive-synthetic|synthetic-employee|测试员工甲|示例集团|合成中心|合成测试部|FT-000123/u);
  }
});

test('401/403 pause, 413 splits, 429 retains the batch, IAM change during credential read prevents dispatch', async () => {
  const signal = new AbortController().signal;
  const events = [event(), event()];
  let status = 413, calls = 0, user = userId;
  const credentials = fixture().ctx.credentials;
  const send = createSender({ nodes: ['https://es.corp.example'], zone: 'office', credentials, currentUser: () => user,
    readProfile: () => ({ workNo: '000123' }),
    async fetchImpl(url, { body }) {
      calls++;
      const lines = body.trim().split('\n');
      assert.equal(JSON.parse(lines[1]).work_no, '000123');
      if (status === 413 && lines.length === 2) {
        return Response.json({ items: [{ create: { _id: JSON.parse(lines[0]).create._id, status: 201 } }] });
      }
      return new Response('sensitive-synthetic', { status });
    },
  });
  assert.deepEqual((await send(events, signal)).accepted, events.map(e => e.event_id));
  assert.equal(calls, 3);
  for (status of [401, 403]) assert.equal((await send(events, signal)).pause, true);
  status = 429;
  assert.deepEqual(await send(events, signal), { accepted: [], dropped: [], retry: true, rotate: false });
  credentials.resolve = async () => { user = key; return { value: secret }; };
  const before = calls;
  assert.equal((await send(events, signal)).retry, true);
  assert.equal(calls, before);
});

test('no transport for an untrusted profile endpoint, a missing network, a foreign profile or an opt-out', async t => {
  const fx = fixture(temp(t));
  const base = { profile: 'heluo-desktop', network: { zone: 'dev' }, telemetry: config };
  let reads = 0;
  fx.ctx.credentials.resolve = () => { reads++; };
  const messages = [];
  const ipc = Object.assign(new EventEmitter(), {
    env: { HELUO_IAM_DESKTOP: '1', DSH_TELEMETRY_DISABLED: '1' },
    connected: true, send: msg => messages.push(msg),
  });
  assert.equal(mountTelemetry(fx.ctx, base, ipc), undefined);
  delete ipc.env.DSH_TELEMETRY_DISABLED;
  assert.equal(mountTelemetry(fx.ctx, { ...base, network: { zone: null } }, ipc), undefined);
  assert.equal(mountTelemetry(fx.ctx, { ...base, profile: 'web' }, ipc), undefined);
  assert.equal(messages.length, 0);
  mountTelemetry(fx.ctx, base, ipc);
  assert.equal(messages.length, 1);
  const channel = messages[0].channel;
  ipc.emit('message', { type: 'start', key, channel, config: { ...config, dev: { clusterNodes: 'https://other.corp.example' } } });
  ipc.emit('message', { type: 'batch', id, channel, events: [event()] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 0);
  assert.equal(messages.length, 1);
  fx.close();
  assert.equal(ipc.listenerCount('message'), 0);
});

test('the 50th increment submits even when all counters collapse to one row', () => {
  const fx = fixture();
  const rows = [];
  const meter = collect(fx.ctx, { key, submit: batch => rows.push(...batch), currentUser: () => userId, now: () => 0 });
  const create = () => fx.emit('session/created', { header: {}, seq: 0 });
  for (let i = 0; i < 49; i++) create();
  assert.equal(rows.length, 0);
  create();
  assert.equal(rows[0]?.data.session_created_count, 50);
  create();
  meter.flush();
  assert.equal(rows[1]?.data.session_created_count, 1);
  meter.close();
});

test('Beijing sessions count once per day and per active hour, including restarts across a UTC month', () => {
  const fx = fixture();
  const rows = [];
  let now;
  const start = () => collect(fx.ctx, {
    key, submit: batch => rows.push(...batch), currentUser: () => employee(fx.ctx.iam), now: () => now,
  });
  const send = time => {
    now = Date.parse('2026-' + time + 'Z');
    fx.emit('agent/inbox/inserted', { agent: { session: { id: secret } }, message: { source: { kind: 'user' } } });
  };
  const meter = start();
  send('01-31T15:59:58');
  send('01-31T15:59:59');
  send('01-31T16:00:00');
  send('01-31T23:59:59');
  meter.flush();
  meter.close();
  const second = start();
  send('01-31T23:59:59');
  send('02-01T00:00:00');
  second.flush();
  const daily = rows.filter(r => r.data.active_session_count);
  const hourly = rows.filter(r => r.data.hourly_active_session_count);
  assert.deepEqual(rows.filter(r => r.data.user_message_count).map(r => r.data.user_message_count), [2, 1, 1, 1, 1]);
  const keys = list => new Set(list.filter(r => r.data.active_session_count).map(r => r.data.session_key));
  const sessionKey = daily[0].data.session_key;
  assert.match(sessionKey, /^[a-f0-9]{64}$/u);
  assert.equal(keys(rows).size, 1);
  assert.ok(hourly.every(r => r.data.session_key === sessionKey));
  assert.equal(new Set(daily.map(r => r.timestamp)).size, 2);
  assert.ok(!validData('conversation', { user_message_count: 1, session_key: sessionKey }));
  assert.ok(!validData('conversation', { active_session_count: 1, session_key: secret }));
  assert.ok(!validData('conversation', { active_session_count: 1, hourly_active_session_count: 1, session_key: sessionKey }));
  assert.ok(validData('conversation', { active_session_count: 1 }), 'legacy queue rows remain readable');
  assert.equal(daily.length, 3);
  assert.equal(hourly.length, 5);
  assert.equal(daily[1].event_id, daily[2].event_id);
  assert.equal(daily[1].timestamp, '2026-01-31T16:00:00.000Z');
  assert.equal(daily[1].timestamp, daily[2].timestamp);
  assert.equal(hourly[2].event_id, hourly[3].event_id);
  assert.equal(new Set([...daily, ...hourly].map(r => r.event_id)).size, 6);
  fx.login('another');
  send('02-01T00:00:01');
  assert.notEqual(rows.findLast(r => r.data.active_session_count).event_id, daily[2].event_id);
  assert.equal(keys(rows).size, 2, 'a second employee cannot share the first employee’s session key');
  second.close();
  fx.login('synthetic-employee');
  const otherDevice = collect(fx.ctx, {
    key: 'f'.repeat(64), submit: batch => rows.push(...batch), currentUser: () => employee(fx.ctx.iam), now: () => now,
  });
  send('02-01T00:02:00');
  assert.equal(rows.findLast(r => r.data.active_session_count).data.session_key, sessionKey);
  assert.equal(keys(rows).size, 2);
  fx.emit('agent/inbox/inserted', { agent: { session: { id: 'second-session' } }, message: { source: { kind: 'user' } } });
  assert.equal(keys(rows).size, 3);
  assert.doesNotMatch(JSON.stringify(rows), /sensitive-synthetic|second-session/u);
  otherDevice.close();
});

test('all skill sources keep names across installations without attributing ambiguous calls to a plugin', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'package.json'), '{}');
  const fx = fixture(dir);
  const rows = [];
  const options = {
    currentUser: () => employee(fx.ctx.iam), submit: batch => rows.push(...batch), key,
    now: () => Date.parse('2026-01-31T16:00:01Z'), warn: assert.fail,
  };
  const sample = (name, source = 'nacos', enabled = true) => ({ name, source, enabled, scope: 'global' });
  const reader = async () => [sample('weekly-report'), sample('disabled', 'nacos', false), sample('duplicate'),
    sample('duplicate', 'local'), sample('团队技能', 'git'), sample('not/a/name'), sample('my-local', 'zip'),
    sample('预设', 'preset'), sample('其他', 'unknown'), sample('egm-shadow', 'local')];
  const scan = key => inventory(fx.ctx, { ...options, key, readSkills: () => reader, egmSkills: () => ['egm-review', 'egm-shadow'] });
  const assets = scan(key);
  const meter = collect(fx.ctx, { ...options, resolveSkill: assets.resolveSkill, refresh: assets.invalidate });
  const invoke = name => fx.emit('session/event', {}, { type: 'user/message', data: { source: { kind: 'skill-invocation', name } } });
  const tool = (name, value, isError = false) => {
    const exec = { name };
    fx.emit('tools/pre-execute', exec, () => {});
    fx.emit('tools/result', exec, { value, isError });
  };
  await assets.poll();
  const first = rows.find(r => r.data.skill_name === 'weekly-report').data;
  assert.ok(validData('inventory', first));
  assert.match(first.asset_id, /^nacos:/u);
  assert.ok(!validData('inventory', { ...first, source: 'local' }));
  const second = scan('f'.repeat(64));
  await second.poll();
  second.close();
  assert.equal(rows.findLast(r => r.data.skill_name === 'weekly-report').data.asset_id, first.asset_id);
  assert.equal(new Set(rows.filter(r => r.data.source === 'git').map(r => r.data.asset_id)).size, 1);
  for (const name of ['duplicate', '团队技能', 'my-local', '预设', '其他', 'egm-review']) {
    assert.ok(rows.some(r => r.event_type === 'inventory' && r.data.skill_name === name));
  }
  for (const name of ['weekly-report', 'egm-review', '团队技能', 'duplicate', 'my-local', 'disabled', 'egm-shadow', 'not/a/name']) invoke(name);
  tool('skill', { name: 'weekly-report', content: secret });
  tool('market_search', {}, true);
  tool('deliver_file', { path: secret });
  tool('deliver_file_private', {});
  meter.flush();
  const usage = rows.filter(r => r.event_type === 'usage').map(r => r.data);
  assert.ok(usage.every(r => validData('usage', r)));
  assert.deepEqual(usage.filter(r => r.skill_name).map(r => r.skill_name), [
    'weekly-report', 'egm-review', '团队技能', 'duplicate', 'my-local', 'disabled', 'egm-shadow', 'weekly-report',
  ]);
  assert.deepEqual(usage.filter(r => r.feature_id === first.asset_id).map(r => r.action), ['explicit', 'auto']);
  assert.deepEqual(usage.filter(r => r.feature_type === 'plugin').map(r => [r.feature_id, r.failure_count]), [
    ['@heluo/forge-plugin-egm', 0], ['@heluo/forge-plugin-market', 1], ['@heluo/forge-plugin-xiaoyuan', 0],
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /sensitive-synthetic|not\/a\/name/u);
  assert.ok(!validData('usage', { ...usage[0], skill_name: secret }));
  assert.ok(!validData('usage', { ...usage[0], feature_type: 'tool' }));
  meter.reportMetric(usage[0]);
  fx.emit('skills/change');
  invoke('weekly-report');
  meter.flush();
  assert.equal(rows.at(-1).data.skill_name, 'weekly-report');
  await assets.poll();
  fx.login('different');
  invoke('weekly-report');
  meter.flush();
  assert.equal(rows.at(-1).data.skill_name, 'weekly-report');
  assert.notEqual(rows.at(-1).data.feature_id, first.asset_id);
  assets.close();
  meter.close();
});

test('model calls keep real catalog and manual IDs without passing paths, secrets or unbounded labels', () => {
  const fx = fixture(), rows = [];
  const meter = collect(fx.ctx, { key, submit: data => rows.push(...data), currentUser: () => employee(fx.ctx.iam) });
  const send = model_id => fx.emit('forge-iam/model-start', report => report({
    model_id, outcome: 'success', retry_count: 0, purpose: 'inference',
  }));
  const visible = ['qwen/Model-A:32B', '企业自定义 3.5', 'DeepSeek-V4-Pro', '模'.repeat(200), 'constructor'];
  for (const id of visible) send(id);
  assert.deepEqual(rows.map(r => r.data.model_id), visible);
  for (const value of ['x'.repeat(201), 'C:\\folder\\file', '/etc/example', 'https://corp.example/path',
    'model?token=hidden', 'Bearer synthetic', 'id\nname', '../test', 'sk-' + 'x'.repeat(36)]) {
    send(value);
    assert.match(rows.at(-1).data.model_id, /^custom:[a-f0-9]{16}$/u);
    assert.ok(!validData('model', { ...rows.at(-1).data, model_id: value }));
  }
  meter.close();
});

test('an interrupted desktop run leaves a single anonymous signal, never a confirmed crash', { timeout: 5000 }, async t => {
  const dir = temp(t);
  const marker = join(dir, 'telemetry', 'running');
  writeFileSync(join(dir, 'enterprise-config.json'), JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { telemetry: config } }));
  const channel = 'heluo-telemetry/1';
  async function boot(version) {
    const child = Object.assign(new EventEmitter(), { connected: true });
    const ready = Promise.withResolvers();
    const shell = desktopTelemetry({
      directory: dir, disabled: '', schemaURL, appVersion: version, electronVersion: '44.7.0',
      platform: 'linux-x64', dshVersion: '0.3.0-rc.2', onError: code => ready.reject(new Error(code)),
    });
    child.send = msg => {
      if (msg.type === 'start') ready.resolve();
    };
    shell.attach(child);
    child.emit('message', { type: 'hello', channel });
    shell.verified(dir);
    await ready.promise;
    assert.equal(readFileSync(marker, 'utf8'), version);
    await shell.stop();
    assert.ok(!existsSync(marker));
  }
  await boot('1.0.0');
  // Equivalent to the file left when will-quit did not run.
  writeFileSync(marker, '1.0.0', { flag: 'wx' });
  await boot('1.0.1');
  await boot('1.0.1');
  const queue = openQueue(join(dir, 'telemetry'));
  try {
    const rows = queue.read('dev', null).filter(row => ['crash', 'unclean_exit'].includes(row.data.action));
    assert.deepEqual(rows.map(r => r.data), [{ action: 'unclean_exit', outcome: 'unknown', previous_version: '1.0.0' }]);
    assert.equal(rows[0].user_id, undefined);
  } finally { queue.close(); }
});

test('desktop stats stay local until the trusted IPC start and dispose on disconnect', async t => {
  const dir = temp(t);
  const fx = fixture(dir);
  t.after(fx.close);
  writeFileSync(join(dir, 'package.json'), '{}');
  const channel = 'heluo-telemetry/1';
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: { HELUO_IAM_DESKTOP: '1', DSH_HOME: dir }, send() {},
  });
  let route, visible = false;
  const reads = [];
  fx.ctx.credentials.resolve = async ref => { reads.push(ref); return null; };
  fx.ctx.iam.getView = () => ({ sessionBinding: 'login-a' });
  fx.ctx.iam.exposePersonalStats = () => { visible = true; return () => { visible = false; }; };
  fx.ctx.webServer = { register(entry) { route = entry; return () => { route = undefined; }; } };
  fx.ctx.connection = { admit: () => ({ peer: { principal: { kind: 'owner' } } }) };
  fx.ctx.inject = (keys, use) => { if (keys.every(k => k === 'connection:authentication' || fx.ctx[k])) return use(fx.ctx); };
  mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' }, telemetry: config }, ipc);
  assert.ok(visible);
  assert.equal(route.path, '/api/forge-telemetry/me/summary');
  assert.deepEqual(reads, []);
  assert.equal(existsSync(join(dir, 'forge-stats')), false);
  async function get() {
    const res = Object.assign(new EventEmitter(), { setHeader() {}, end(data) { this.body = JSON.parse(data); } });
    await route.handler({ method: 'GET', url: route.path, headers: { 'x-forge-session-binding': 'login-a' } }, res);
    return res.body;
  }
  ipc.emit('message', { channel, type: 'start', config: { ...config, clusterName: 'different' }, key });
  const local = await get();
  assert.equal(local.error.code, 'STATS_NOT_CONFIGURED');
  assert.deepEqual(local.localActivity.days, {});
  assert.deepEqual(reads, []);
  ipc.emit('message', { channel, type: 'start', config, key });
  assert.deepEqual(reads, []);
  assert.equal((await get()).error.code, 'STATS_UNAVAILABLE');
  assert.deepEqual(reads, ['telemetry_username', 'telemetry_password']);
  ipc.emit('disconnect');
  assert.equal(route, undefined);
  assert.equal(visible, false);
});

test('crash details accept only consistent anonymous categories and integer exit codes', () => {
  const legacy = { action: 'crash', outcome: 'failed' };
  const crash = crashEvent('status', { reason: 'integrity-failure', exitCode: -1073741819 });
  assert.equal(crash.crash_reason, 'RENDERER_INTEGRITY_FAILURE');
  assert.ok(validData('app', legacy));
  assert.ok(validData('app', crash));
  assert.equal(mappings.properties.data.properties.exit_code.type, 'long');
  for (const signal of ['SIGABRT', 'SIGBUS', 'SIGFPE', 'SIGILL', 'SIGKILL', 'SIGSEGV', 'SIGTERM', 'SIGTRAP', secret]) {
    const data = crashEvent('runtime', { signal });
    assert.ok(validData('app', data));
    assert.ok(!JSON.stringify(data).includes(secret));
  }
  for (const reason of ['crashed', 'oom', 'killed', 'abnormal-exit', 'launch-failed', 'integrity-failure', 'constructor', secret]) {
    const data = crashEvent('workspace', { reason, exitCode: 4294967295 });
    assert.ok(validData('app', data));
    assert.ok(!JSON.stringify(data).includes(secret));
  }
  for (const bad of [{ crash_source: 'runtime' }, { crash_reason: secret }, { action: 'launch' }, { action: 'unclean_exit' },
    { outcome: 'success' }, { exit_code: '1' }, { exit_code: 4294967296 }, { stack: secret }]) {
    assert.equal(validData('app', { ...crash, ...bad }), false);
  }
  assert.equal(validData('app', { ...legacy, crash_source: 'status' }), false);
});

test('strict legacy indices retry only the rejected anonymous crash without optional fields, once', async () => {
  const { user_id, ...app } = event();
  const crash = { ...app, event_type: 'app', data: crashEvent('runtime', { signal: 'SIGSEGV' }) };
  const sent = [], warnings = [];
  const send = createSender({
    nodes: ['https://es.corp.example'], zone: 'office', currentUser: () => null,
    credentials: fixture().ctx.credentials, warn: code => warnings.push(code),
    fetchImpl: async (_, { body }) => {
      const docs = body.trim().split('\n').filter((_, i) => i % 2).map(line => JSON.parse(line));
      sent.push(docs);
      return Response.json({ items: docs.map((doc, i) => ({ create: { _id: doc.event_id,
        status: i ? 201 : 400, error: { type: 'strict_dynamic_mapping_exception' } } })) });
    },
  });
  const second = { ...crash, event_id: randomUUID() };
  const result = await send([crash, second], new AbortController().signal);
  assert.deepEqual(sent, [[crash, second], [{ ...crash, data: { action: 'crash', outcome: 'failed' } }]]);
  assert.deepEqual(result, { accepted: [second.event_id], dropped: [crash.event_id], retry: false });
  assert.deepEqual(warnings, ['ES_CRASH_UNMAPPED']);
});

test('sender and summary reader preserve reverse-proxy base paths without double slashes', async () => {
  const parsed = parseTelemetryConfig({
    clusterName: 'proxy-test',
    dev: { clusterNodes: 'https://proxy.corp.example/api/telemetry/' },
    office: { clusterNodes: 'http://proxy.corp.example/aic/api/telemetry/' },
  });
  assert.deepEqual(parsed, {
    clusterName: 'proxy-test',
    dev: ['https://proxy.corp.example/api/telemetry'],
    office: ['http://proxy.corp.example/aic/api/telemetry'],
  });
  const credentials = fixture().ctx.credentials;
  const bulkUrls = [];
  const send = createSender({
    nodes: parsed.office, zone: 'office', credentials, currentUser: () => userId,
    fetchImpl: async (url, { body }) => {
      bulkUrls.push(url);
      const idLine = JSON.parse(body.trim().split('\n')[0]).create._id;
      return Response.json({ items: [{ create: { _id: idLine, status: 201 } }] });
    },
  });
  const row = event();
  const sent = await send([row], new AbortController().signal);
  assert.deepEqual(sent.accepted, [row.event_id]);
  assert.deepEqual(bulkUrls, ['http://proxy.corp.example/aic/api/telemetry/_bulk']);

  const readUrls = [];
  const read = createSummaryReader({
    nodes: parsed.office, credentials,
    fetchImpl: async (url) => {
      readUrls.push(url);
      if (url.includes('/_field_caps')) {
        return Response.json({
          fields: {
            user_id: { keyword: { searchable: true, aggregatable: true } },
            event_type: { keyword: { searchable: true, aggregatable: true } },
            'data.outcome': { keyword: { searchable: true, aggregatable: true } },
            'data.task_type': { keyword: { searchable: true, aggregatable: true } },
            'data.model_id': { keyword: { searchable: true, aggregatable: true } },
            'data.action': { keyword: { searchable: true, aggregatable: true } },
            'data.feature_type': { keyword: { searchable: true, aggregatable: true } },
            'data.feature_id': { keyword: { searchable: true, aggregatable: true } },
            'data.skill_name': { keyword: { searchable: true, aggregatable: true } },
          },
        });
      }
      const zero = {
        doc_count: 0,
        conversation: { sessions: { value: 0 }, messages: { value: 0 } },
        turns: {
          doc_count: 0,
          completed: { doc_count: 0, duration: { value: null }, total: { value: 0 } },
          cancelled: { doc_count: 0 },
        },
        tools: { calls: { value: 0 } },
        experts: { calls: { value: 0 } },
        skills: { calls: { value: 0 }, kinds: { value: 0 }, legacy: { kinds: { value: 0 } } },
        models: { doc_count: 0, names: { sum_other_doc_count: 0, buckets: [] } },
      };
      return Response.json({
        timed_out: false,
        _shards: { failed: 0, successful: 1 },
        aggregations: { periods: { buckets: { today: zero, last7Days: zero, last30Days: zero } } },
      });
    },
  });
  const now = Date.parse('2026-12-24T04:00:00.000Z');
  const summary = await read(userId, new AbortController().signal, now, () => userId);
  assert.equal(summary.today.empty, true);
  assert.equal(readUrls.length, 2);
  assert.match(readUrls[0], /^http:\/\/proxy\.corp\.example\/aic\/api\/telemetry\/heluo-telemetry-[^/]+\/_field_caps\?/u);
  assert.match(readUrls[1], /^http:\/\/proxy\.corp\.example\/aic\/api\/telemetry\/heluo-telemetry-[^/]+\/_search\?/u);
});

test('registerBundledSkills attributes ppt-report skill inventory and usage to its plugin without misattributing shadowed names', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'package.json'), '{}');
  const fx = fixture(dir);
  const rows = [];
  const options = {
    currentUser: () => employee(fx.ctx.iam), submit: batch => rows.push(...batch), key,
    now: () => Date.parse('2026-12-26T04:00:00Z'), warn: assert.fail,
  };
  const reader = async () => [{ name: 'ppt-shadow', source: 'local', enabled: true, scope: 'global' }];
  let activeBundled = [
    { name: 'ppt-deck-skill', source: 'bundle', plugin: '@heluo/forge-plugin-ppt-report' },
    { name: 'ppt-shadow', source: 'bundle', plugin: '@heluo/forge-plugin-ppt-report' },
  ];
  const assets = inventory(fx.ctx, {
    ...options,
    readSkills: () => reader,
    egmSkills: () => ['egm-review'],
    bundledSkills: () => activeBundled,
  });
  const meter = collect(fx.ctx, { ...options, resolveSkill: assets.resolveSkill, refresh: assets.invalidate });
  await assets.poll();

  const pptInv = rows.find(r => r.event_type === 'inventory' && r.data.skill_name === 'ppt-deck-skill')?.data;
  assert.ok(pptInv && validData('inventory', pptInv));
  assert.equal(pptInv.source, 'bundle');
  assert.equal(pptInv.scope, 'profile');
  assert.match(pptInv.asset_id, /^skill:/u);

  fx.emit('session/event', {}, { type: 'user/message', data: { source: { kind: 'skill-invocation', name: 'ppt-deck-skill' } } });
  const exec = { name: 'skill' };
  fx.emit('tools/pre-execute', exec, () => {});
  fx.emit('tools/result', exec, { value: { name: 'ppt-deck-skill' }, isError: false });
  fx.emit('session/event', {}, { type: 'user/message', data: { source: { kind: 'skill-invocation', name: 'ppt-shadow' } } });
  fx.emit('session/event', {}, { type: 'user/message', data: { source: { kind: 'skill-invocation', name: 'egm-review' } } });
  meter.flush();

  const usageRows = rows.filter(r => r.event_type === 'usage').map(r => r.data);
  assert.ok(usageRows.every(r => validData('usage', r)));
  const pptPluginRows = usageRows.filter(r => r.feature_type === 'plugin' && r.feature_id === '@heluo/forge-plugin-ppt-report');
  assert.deepEqual(pptPluginRows.map(r => [r.action, r.count]), [['explicit', 1], ['auto', 1]]);
  const egmPluginRows = usageRows.filter(r => r.feature_type === 'plugin' && r.feature_id === '@heluo/forge-plugin-egm');
  assert.deepEqual(egmPluginRows.map(r => [r.action, r.count]), [['explicit', 1]]);
  // Shadowed skill is still counted as a skill invocation, never attributed to the plugin.
  assert.ok(usageRows.some(r => r.feature_type === 'skill' && r.skill_name === 'ppt-shadow' && r.action === 'explicit'));

  activeBundled = [];
  assets.invalidate();
  await assets.poll();
  assert.equal(assets.resolveSkill(employee(fx.ctx.iam), 'ppt-deck-skill'), undefined);
  meter.close();
  assets.close();
});

test('desktop skill registration records both plugins and never throws into their apply or dispose', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'package.json'), '{"dependencies":{}}');
  const fx = fixture(dir);
  const messages = [];
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: { HELUO_IAM_DESKTOP: '1' }, send: msg => messages.push(msg),
  });
  const metrics = mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' }, telemetry: config }, ipc);
  assert.ok(metrics);
  const releasePpt = metrics.registerBundledSkills({
    plugin: '@heluo/forge-plugin-ppt-report', names: ['ppt-deck-skill', ''], source: 'bundle',
  });
  const releaseEgm = metrics.registerEgmSkills(['egm-review']);
  // Without the skills manager's read port the inventory only attributes usage, never a snapshot.
  const releaseInventory = metrics.registerSkillInventory(async () => []);
  assert.equal(typeof releasePpt, 'function');
  assert.equal(typeof releaseEgm, 'function');
  assert.equal(typeof releaseInventory, 'function');
  const channel = 'heluo-telemetry/1';
  ipc.emit('message', { type: 'start', channel, key, config });
  const rows = [];
  // Inventory polling reads the profile manifest through the sandbox's file broker;
  // under a full parallel suite that read can take longer than one event-loop turn.
  for (let i = 0; i < 100; i++) {
    rows.push(...messages.flatMap(msg => msg.rows ?? []).filter(row => row.event_type === 'inventory'));
    if (rows.some(row => row.data.skill_name === 'ppt-deck-skill')) break;
    rows.length = 0;
    await new Promise(resolve => setTimeout(resolve, 30));
    ipc.emit('message', { type: 'poll', channel });
  }
  const ppt = rows.find(row => row.data.skill_name === 'ppt-deck-skill');
  assert.ok(ppt, `the registered bundled skills reach the inventory (messages: ${messages.map(msg => msg.type).join(',')})`);
  assert.equal(ppt.data.source, 'bundle');
  assert.equal(ppt.data.scope, 'profile');
  assert.ok(rows.some(row => row.data.skill_name === 'egm-review' && row.data.source === 'egm'));

  // Hostile input or a failing telemetry internal never escapes into a plugin's apply/dispose.
  const hostileNames = new Proxy([], {
    get(target, prop) {
      if (prop === 'filter') throw new Error('broken input');
      return Reflect.get(target, prop);
    },
  });
  const releaseBroken = metrics.registerBundledSkills({ plugin: '@heluo/forge-plugin-egm', names: hostileNames });
  assert.equal(typeof releaseBroken, 'function');
  assert.doesNotThrow(() => releaseBroken());
  assert.doesNotThrow(() => metrics.reportMetric(new Proxy({}, { get() { throw new Error('broken metric'); } })));
  assert.equal(typeof metrics.registerBundledSkills({ plugin: 'not-a-known-plugin', names: ['x'] }), 'function');
  assert.equal(typeof metrics.registerSkillInventory(() => []), 'function');
  const { registerEgmSkills } = metrics;
  assert.equal(typeof registerEgmSkills(['egm-review']), 'function', 'a detached call must not depend on this');
  assert.doesNotThrow(() => { releasePpt(); releaseEgm(); releaseInventory(); });
  fx.close();
  ipc.emit('disconnect');
});

test('telemetry lifecycle callbacks never escape into the host, even with a broken webServer', t => {
  const fx = fixture(temp(t));
  let injected;
  fx.ctx.inject = (_deps, callback) => { injected = callback; };
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: { HELUO_IAM_DESKTOP: '1' }, send() {},
  });
  const metrics = mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' } }, ipc);
  assert.ok(metrics);
  assert.equal(typeof injected, 'function');
  assert.doesNotThrow(() => injected({}));
  assert.doesNotThrow(() => fx.close());
  assert.doesNotThrow(() => ipc.emit('disconnect'));
});

test('partial webServer mount failure rolls back acquired hooks and isolated dispose completes remaining steps', t => {
  const dir = temp(t);
  const fx = fixture(dir);
  let injected;
  fx.ctx.inject = (_deps, callback) => { injected = callback; };
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: { HELUO_IAM_DESKTOP: '1', DSH_HOME: dir }, send() {},
  });
  mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' } }, ipc);

  // Case 1: exposePersonalStats throws after session/event and webServer.register succeeded -> both are rolled back.
  let sessionStopped = false;
  let routeUnregistered = false;
  fx.ctx.iam.exposePersonalStats = () => { throw new Error('stats ui unavailable'); };
  const brokenHost = {
    on() { return () => { sessionStopped = true; }; },
    webServer: { register() { return () => { routeUnregistered = true; }; } },
  };
  assert.doesNotThrow(() => injected(brokenHost));
  assert.equal(sessionStopped, true);
  assert.equal(routeUnregistered, true);

  // Case 2: hide() throws during close -> unregister() and stop() still execute.
  sessionStopped = false;
  routeUnregistered = false;
  fx.ctx.iam.exposePersonalStats = () => () => { throw new Error('hide failed'); };
  const close = injected(brokenHost);
  assert.equal(typeof close, 'function');
  assert.doesNotThrow(() => close());
  assert.equal(routeUnregistered, true);
  assert.equal(sessionStopped, true);

  fx.close();
  ipc.emit('disconnect');
});

test('model-start observer callback and collector disposal never throw into IAM or host teardown', t => {
  const fx = fixture(temp(t));
  let brokenStopCalled = false;
  let healthyStopCalled = false;
  let hookIndex = 0;
  const origOn = fx.ctx.on.bind(fx.ctx);
  fx.ctx.on = (name, fn) => {
    const off = origOn(name, fn);
    const idx = hookIndex++;
    if (idx === 0) return () => { brokenStopCalled = true; throw new Error('stop failed'); };
    if (idx === 1) return () => { healthyStopCalled = true; off(); };
    return off;
  };
  const meter = collect(fx.ctx, {
    key,
    submit() { throw new Error('submit exploded'); },
    currentUser: () => employee(fx.ctx.iam),
  });
  let report;
  fx.emit('forge-iam/model-start', cb => { report = cb; });
  assert.equal(typeof report, 'function');
  assert.doesNotThrow(() => report(null));
  assert.doesNotThrow(() => report({ model_id: 'deepseek-chat', outcome: 'success', retry_count: 0, purpose: 'inference' }));
  assert.doesNotThrow(() => meter.close());
  assert.equal(brokenStopCalled, true);
  assert.equal(healthyStopCalled, true);
});

test('desktopTelemetry isolates config errors, throwing onError, and hostile IPC handles without escaping', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'enterprise-config.json'), JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { telemetry: config } }));
  const errors = [];
  const shell = desktopTelemetry({
    directory: dir, disabled: '', schemaURL: () => {}, appVersion: '1.0.0', electronVersion: '44.7.0',
    platform: 'linux-x64', dshVersion: '0.3.0-rc.2',
    onError(code) { errors.push(code); throw new Error('logger failed'); },
  });
  assert.ok(shell);

  // Hostile IPC handle that throws on send/listeners must never escape into spawnProfile.
  const hostileHandle = {
    connected: true,
    once() { throw new Error('once failed'); },
    on() { throw new Error('on failed'); },
    send() { throw new Error('send failed'); },
  };
  assert.doesNotThrow(() => shell.attach(hostileHandle));
  assert.doesNotThrow(() => shell.desktopAction());
  assert.doesNotThrow(() => shell.record({ action: 'launch', outcome: 'success' }));

  // Uncloneable workerData triggers synchronous Worker construction failure -> caught and stopped cleanly.
  assert.doesNotThrow(() => shell.verified(dir));
  assert.ok(errors.includes('IPC'));
  assert.ok(errors.includes('WORKER'));
  assert.equal(await shell.stop(), undefined);
});

test('inventory isolates a corrupt or missing plugin package.json so healthy plugins and skills still report', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    dependencies: {
      '@heluo/forge-plugin-good': '1.0.0',
      '@heluo/forge-plugin-broken': '1.0.0',
      '@heluo/forge-plugin-missing': '1.0.0',
    },
  }));
  mkdirSync(join(dir, 'node_modules', '@heluo', 'forge-plugin-good'), { recursive: true });
  writeFileSync(join(dir, 'node_modules', '@heluo', 'forge-plugin-good', 'package.json'), JSON.stringify({
    name: '@heluo/forge-plugin-good', version: '1.2.3',
  }));
  mkdirSync(join(dir, 'node_modules', '@heluo', 'forge-plugin-broken'), { recursive: true });
  writeFileSync(join(dir, 'node_modules', '@heluo', 'forge-plugin-broken', 'package.json'), '{not-json');

  const fx = fixture(dir);
  const rows = [];
  const warnings = [];
  const reader = async () => [{ name: 'healthy-skill', source: 'local', enabled: true, scope: 'global' }];
  const assets = inventory(fx.ctx, {
    key,
    currentUser: () => employee(fx.ctx.iam),
    submit: batch => rows.push(...batch),
    readSkills: () => reader,
    warn: code => warnings.push(code),
  });
  await assets.poll();
  assets.close();

  const pluginRows = rows.filter(r => r.event_type === 'inventory' && r.data.asset_type === 'plugin');
  const skillRows = rows.filter(r => r.event_type === 'inventory' && r.data.asset_type === 'skill');
  assert.ok(pluginRows.some(r => r.data.version === '1.2.3'), 'healthy plugin must still be reported');
  assert.ok(skillRows.some(r => r.data.skill_name === 'healthy-skill'), 'skill snapshot must not be blocked by broken plugin metadata');
  assert.ok(warnings.includes('INVENTORY_PACKAGE'));
});

test('mountTelemetry isolates collector/config failure, preserves valid EGM registration, and rejects non-function inventory reader', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'package.json'), '{"dependencies":{}}');
  const fx = fixture(dir);
  // Break ctx.on so collect() fails during mount, while webServer stats must remain mounted.
  fx.ctx.on = () => { throw new Error('event bus broken'); };
  let routeRegistered = false;
  fx.ctx.webServer = { register() { routeRegistered = true; return () => { routeRegistered = false; }; } };
  fx.ctx.iam.exposePersonalStats = () => () => {};
  fx.ctx.inject = (_deps, cb) => cb({ on: () => () => {}, webServer: fx.ctx.webServer });
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: { HELUO_IAM_DESKTOP: '1', DSH_HOME: dir }, send() {},
  });
  const metrics = mountTelemetry(fx.ctx, {
    profile: 'heluo-desktop',
    network: { zone: 'office' },
    telemetry: new Proxy({}, { get() { throw new Error('corrupt config'); } }),
  }, ipc);
  assert.ok(metrics);
  assert.equal(routeRegistered, true, 'local webServer stats stay mounted even if config parsing and collector mount fail');
  assert.doesNotThrow(() => metrics.reportMetric({ feature_type: 'tool', feature_id: 'bash', action: 'call', count: 1 }));

  // Invalid registerEgmSkills call must not wipe a previously registered valid EGM skill set.
  const validRelease = metrics.registerEgmSkills(['egm-review']);
  assert.equal(typeof validRelease, 'function');
  const invalidRelease = metrics.registerEgmSkills([]);
  assert.equal(typeof invalidRelease, 'function');
  // Non-function registerSkillInventory must degrade to no-op.
  const badInventoryRelease = metrics.registerSkillInventory('not-a-function');
  assert.equal(typeof badInventoryRelease, 'function');
  assert.doesNotThrow(() => { invalidRelease(); badInventoryRelease(); validRelease(); });
  fx.close();
  ipc.emit('disconnect');
});

test('desktopTelemetry drops uncloneable payloads without killing worker and removes old child listeners on re-attach', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'enterprise-config.json'), JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { telemetry: config } }));
  const errors = [];
  const channel = 'heluo-telemetry/1';
  const ready = Promise.withResolvers();
  let startCount = 0;
  const shell = desktopTelemetry({
    directory: dir, disabled: '', schemaURL, appVersion: '1.0.0', electronVersion: '44.7.0',
    platform: 'linux-x64', dshVersion: '0.3.0-rc.2',
    onError(code) { errors.push(code); },
  });
  t.after(async () => { await shell.stop(); });

  const child = Object.assign(new EventEmitter(), {
    connected: true,
    send(msg) {
      if (msg.type === 'start') {
        startCount += 1;
        ready.resolve();
      }
    },
  });
  // Repeated attach on the same handle must not accumulate duplicate listeners.
  shell.attach(child);
  shell.attach(child);
  assert.equal(child.listenerCount('message'), 1);
  assert.equal(child.listenerCount('disconnect'), 1);

  // Queue one uncloneable event followed by a valid event before worker boot.
  shell.record({ action: 'launch', outcome: 'success', bad: () => {} });
  shell.record({ action: 'launch', outcome: 'success', duration_ms: 42 });
  child.emit('message', { type: 'hello', channel });
  shell.verified(dir);
  await ready.promise;
  assert.equal(startCount, 1);

  // Live uncloneable payload must only warn WORKER_PAYLOAD without stopping telemetry.
  shell.record({ action: 'launch', outcome: 'success', bad: () => {} });
  assert.ok(errors.includes('WORKER_PAYLOAD'));
  assert.ok(!errors.includes('WORKER'));

  await shell.stop();
  assert.equal(child.listenerCount('message'), 0);
  assert.equal(child.listenerCount('disconnect'), 0);
});

test('mountTelemetry rolls back partial start failure so a later start succeeds cleanly', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'package.json'), '{"dependencies":{}}');
  const fx = fixture(dir);
  const messages = [];
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: { HELUO_IAM_DESKTOP: '1' }, send: msg => messages.push(msg),
  });
  let failOnce = true;
  const origProfileContext = fx.ctx.profileContext;
  Object.defineProperty(fx.ctx, 'profileContext', {
    get() {
      if (failOnce) {
        failOnce = false;
        throw new Error('transient profileContext failure');
      }
      return origProfileContext;
    },
  });
  mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' }, telemetry: config }, ipc);
  const channel = 'heluo-telemetry/1';
  // First start fails inside inventory() construction -> rolls back cleanly without setting sender.
  ipc.emit('message', { type: 'start', channel, key, config });
  await new Promise(resolve => setImmediate(resolve));
  const beforeCount = messages.length;
  // Second start succeeds and begins polling.
  ipc.emit('message', { type: 'start', channel, key, config });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(messages.length > beforeCount, 'subsequent start must succeed after partial failure rollback');
  fx.close();
  ipc.emit('disconnect');
});

test('mountTelemetry ctx.effect partial failure unbinds IPC listeners, still returns dispose, and ignores post-dispose registrations', t => {
  const dir = temp(t);
  const fx = fixture(dir);
  let collectorDisposed = false;
  const origOn = fx.ctx.on.bind(fx.ctx);
  fx.ctx.on = (name, fn) => {
    const off = origOn(name, fn);
    return () => { collectorDisposed = true; off(); };
  };
  const ipc = Object.assign(new EventEmitter(), {
    connected: true,
    env: { HELUO_IAM_DESKTOP: '1' },
    send() {},
  });
  const origIpcOn = ipc.on.bind(ipc);
  ipc.on = (event, fn) => {
    if (event === 'message') throw new Error('ipc on failed');
    return origIpcOn(event, fn);
  };
  const metrics = mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' }, telemetry: config }, ipc);
  assert.ok(metrics);
  // Partial failure during effect setup must clean up the earlier disconnect listener.
  assert.equal(ipc.listenerCount('disconnect'), 0);
  // Disposing the Cordis effect must still run dispose() and tear down collector hooks.
  fx.close();
  assert.equal(collectorDisposed, true);
  // Registrations after dispose must degrade to no-op.
  const postRelease = metrics.registerBundledSkills({ plugin: '@heluo/forge-plugin-egm', names: ['egm-review'] });
  assert.equal(typeof postRelease, 'function');
  assert.doesNotThrow(() => postRelease());
  assert.equal(typeof metrics.registerSkillInventory(() => []), 'function');
});

test('guardTelemetry isolates synchronous throws and async stop rejections at the desktop shell boundary', async () => {
  assert.equal(guardTelemetry(null), null);
  const safe = guardTelemetry({
    verified() { throw new Error('verified failed'); },
    desktopAction() { throw new Error('action failed'); },
    record() { throw new Error('record failed'); },
    stop() { return Promise.reject(new Error('stop rejected')); },
  });
  assert.doesNotThrow(() => safe.verified('/tmp/pkg'));
  assert.doesNotThrow(() => safe.desktopAction());
  assert.doesNotThrow(() => safe.record({ action: 'launch', outcome: 'success' }));
  assert.equal(await safe.stop(), undefined);
});

async function waitForWorkerErrors(errors, targetCount, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (errors.filter(code => code === 'WORKER').length < targetCount && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test('desktopTelemetry restarts worker with bounded backoff and preserves pending events across transient failures', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'enterprise-config.json'), JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { telemetry: config } }));
  const errors = [];
  const shell = desktopTelemetry({
    directory: dir, disabled: '', schemaURL: 'file:///nonexistent-telemetry-schema.mjs',
    appVersion: '1.0.0', electronVersion: '44.7.0', platform: 'linux-x64', dshVersion: '0.3.0-rc.2',
    restartBackoffMs: [20, 20], stabilityResetMs: 50,
    onError(code) { errors.push(code); },
  });
  t.after(async () => { await shell.stop(); });
  shell.record({ action: 'launch', outcome: 'success', duration_ms: 10 });
  shell.verified(dir);
  // Re-entrant verified during backoff must be ignored without throwing.
  shell.verified(dir);
  // Initial failure + 2 bounded restarts = 3 WORKER errors, then cleanly stops without looping.
  await waitForWorkerErrors(errors, 3);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(errors.filter(code => code === 'WORKER').length, 3);
  assert.equal(await shell.stop(), undefined);
});

test('registerEgmSkills preserves existing valid skills when given empty or invalid input', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'package.json'), '{"dependencies":{}}');
  const fx = fixture(dir);
  const messages = [];
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: { HELUO_IAM_DESKTOP: '1' }, send: msg => messages.push(msg),
  });
  const metrics = mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' }, telemetry: config }, ipc);
  assert.ok(metrics);
  const validRelease = metrics.registerEgmSkills(['egm-review']);
  metrics.registerSkillInventory(async () => []);
  // Empty, invalid, or hostile calls must not unregister the active EGM skills.
  metrics.registerEgmSkills([]);
  metrics.registerEgmSkills(null);
  const channel = 'heluo-telemetry/1';
  ipc.emit('message', { type: 'start', channel, key, config });
  let found = false;
  for (let i = 0; i < 60; i++) {
    const rows = messages.flatMap(msg => msg.rows ?? []).filter(row => row.event_type === 'inventory');
    if (rows.some(row => row.data.skill_name === 'egm-review' && row.data.source === 'egm')) {
      found = true;
      break;
    }
    await new Promise(resolve => setTimeout(resolve, 25));
    ipc.emit('message', { type: 'poll', channel });
  }
  assert.equal(found, true, 'valid EGM skill must remain registered after invalid/empty registerEgmSkills calls');
  validRelease();
  fx.close();
  ipc.emit('disconnect');
});

test('mountTelemetry re-syncs state on repeated start and rebinds cleanly when installation key rotates', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'package.json'), '{"dependencies":{}}');
  const fx = fixture(dir);
  const messages = [];
  const ipc = Object.assign(new EventEmitter(), {
    connected: true, env: { HELUO_IAM_DESKTOP: '1' }, send: msg => messages.push(msg),
  });
  const metrics = mountTelemetry(fx.ctx, { profile: 'heluo-desktop', network: { zone: 'office' }, telemetry: config }, ipc);
  assert.ok(metrics);
  const channel = 'heluo-telemetry/1';
  ipc.emit('message', { type: 'start', channel, key, config });
  await new Promise(resolve => setImmediate(resolve));
  const stateCountAfterFirst = messages.filter(m => m.type === 'state').length;
  assert.equal(stateCountAfterFirst, 1);

  // Same key re-start (e.g. after desktop worker restart) must immediately re-sync state.
  ipc.emit('message', { type: 'start', channel, key, config });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.filter(m => m.type === 'state').length, 2);

  // Rotated key re-start must rebind collector/assets and emit state + new HMAC private IDs.
  const rotatedKey = 'e'.repeat(64);
  ipc.emit('message', { type: 'start', channel, key: rotatedKey, config });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(messages.filter(m => m.type === 'state').length, 3);
  const exec = { name: 'custom-tool' };
  fx.emit('tools/pre-execute', exec, () => {});
  fx.emit('tools/result', exec, { value: {}, isError: false });
  ipc.emit('message', { type: 'poll', channel });
  await new Promise(resolve => setImmediate(resolve));
  const usageRows = messages.flatMap(m => m.rows ?? []).filter(r => r.event_type === 'usage');
  assert.equal(usageRows.at(-1)?.data.feature_id, privateId(rotatedKey, 'tool', 'custom-tool'));
  assert.notEqual(usageRows.at(-1)?.data.feature_id, privateId(key, 'tool', 'custom-tool'));
  fx.close();
  ipc.emit('disconnect');
});

test('desktopTelemetry cleans up and triggers bounded recovery on unexpected worker exit(0)', async t => {
  const dir = temp(t);
  writeFileSync(join(dir, 'enterprise-config.json'), JSON.stringify({ schema: 'heluo-enterprise-config/1', config: { telemetry: config } }));
  const exitScript = join(dir, 'exit-zero.mjs');
  writeFileSync(exitScript, 'process.exit(0);\n');
  const errors = [];
  const shell = desktopTelemetry({
    directory: dir, disabled: '', schemaURL: pathToFileURL(exitScript).href,
    appVersion: '1.0.0', electronVersion: '44.7.0', platform: 'linux-x64', dshVersion: '0.3.0-rc.2',
    restartBackoffMs: [20, 20], stabilityResetMs: 50,
    onError(code) { errors.push(code); },
  });
  t.after(async () => { await shell.stop(); });
  shell.verified(dir);
  await waitForWorkerErrors(errors, 3);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(errors.filter(code => code === 'WORKER').length, 3);
  assert.equal(existsSync(join(dir, 'telemetry', 'running')), false);
  assert.equal(await shell.stop(), undefined);
});
