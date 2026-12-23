import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { localActivity } from '../packages/forge-enterprise-bundle/src/telemetry/activity.mjs';
import { employee } from '../packages/forge-enterprise-bundle/src/telemetry/collector.mjs';
import { createSummaryReader } from '../packages/forge-enterprise-bundle/src/telemetry/reader.mjs';
import { querySummary, summaryRequest } from '../packages/forge-enterprise-bundle/src/telemetry/query.mjs';
import { summaryPath, summaryRoute } from '../packages/forge-enterprise-bundle/src/telemetry/routes.mjs';

function emptyResult() {
  const row = {
    doc_count: 0,
    conversation: { sessions: { value: 0 }, messages: { value: 0 } },
    turns: { doc_count: 0, completed: { doc_count: 0, duration: { value: null }, total: { value: 0 } }, cancelled: { doc_count: 0 } },
    models: { doc_count: 0, names: { buckets: [], sum_other_doc_count: 0 } },
    tools: { calls: { value: 0 } }, skills: { calls: { value: 0 }, kinds: { value: 0 }, legacy: { kinds: { value: 0 } } }, experts: { calls: { value: 0 } },
  };
  return {
    timed_out: false, _shards: { successful: 1, failed: 0 },
    aggregations: { periods: { buckets: { today: row, last7Days: row, last30Days: row } } },
  };
}

function setup(activity, reader) {
  const calls = [];
  const session = {
    signedIn: true, status: 'ready', accessExpiresAt: Date.now() + 60000,
    principal: { issuer: 'https://iam.corp.example', subject: 'example-a' },
  };
  const fixture = {
    admission: { peer: { principal: { kind: 'owner' } } },
    binding: 'login-a', session, calls, read: emptyResult,
  };
  const iam = { getSession: () => session, getView: () => ({ sessionBinding: fixture.binding }) };
  const handler = summaryRoute({
    iam, activity, signal: new AbortController().signal, getConnection: () => ({ admit: () => fixture.admission }),
    readSummary: reader ?? ((owner, signal, now) => querySummary((path, body) => {
      calls.push({ path, body, signal });
      return fixture.read();
    }, owner, signal, now)),
  });
  return Object.assign(fixture, {
    iam, owner: employee(iam),
    async send(overrides) {
      const res = Object.assign(new EventEmitter(), {
        headers: {},
        setHeader(name, value) { this.headers[name] = value; },
        end(raw) { this.body = JSON.parse(raw); },
      });
      fixture.close = () => { res.destroyed = true; res.emit('close'); };
      await handler({ method: 'GET', url: summaryPath, headers: { 'x-forge-session-binding': 'login-a' }, ...overrides }, res);
      return res;
    },
  });
}

test('Beijing date boundaries include the proper UTC indices, including leaps and year rollover', () => {
  const owner = 'a'.repeat(64);
  const instant = Date.parse('2027-01-01T00:00:00Z');
  const { path, body } = summaryRequest(owner, instant);
  assert.equal(path, '/heluo-telemetry-2026.12,heluo-telemetry-2027.01/_search?allow_partial_search_results=false&ignore_unavailable=true&allow_no_indices=false');
  const ranges = body.aggs.periods.filters.filters;
  assert.equal(ranges.today.range.timestamp.gte, Date.parse('2026-12-31T16:00:00Z'));
  assert.equal(ranges.last7Days.range.timestamp.gte, Date.parse('2026-12-25T16:00:00Z'));
  assert.equal(ranges.last30Days.range.timestamp.gte, Date.parse('2026-12-02T16:00:00Z'));
  assert.match(summaryRequest(owner, Date.parse('2024-03-01T01:00:00Z')).path, /2024\.01,.*2024\.02,.*2024\.03/);
  assert.throws(() => summaryRequest(null, instant));
});

test('one owner-bound query, no event hits, no metadata in the projection', async () => {
  const f = setup();
  f.read = () => ({ ...emptyResult(), hits: { hits: [{ work_no: '10002' }] } });
  const res = await f.send();
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].body.size, 0);
  assert.deepEqual(f.calls[0].body.query.bool.filter[0], { term: { user_id: f.owner } });
  assert.doesNotMatch(JSON.stringify(res.body), /work_no|user_id|login-a|example-a/);
  assert.equal(res.body.today.empty, true);
  assert.deepEqual(res.body.today.overview, { sessions: 0, messages: 0, processingMs: 0, skillKinds: 0 });
  assert.equal(res.body.last7Days.tasks.durationMs, null);
});

test('overview sums completed main turns and counts skill kinds separately from triggers', async () => {
  const f = setup();
  const result = emptyResult();
  const row = result.aggregations.periods.buckets.today;
  row.doc_count = 8;
  row.turns.doc_count = 3;
  row.turns.completed = { doc_count: 2, total: { value: 92000 }, duration: { value: 46000 } };
  row.skills = { calls: { value: 9 }, kinds: { value: 1 }, legacy: { kinds: { value: 1 } } };
  f.read = () => result;
  const { body } = await f.send();
  const { turns, skills } = f.calls[0].body.aggs.periods.aggs;
  assert.ok(turns.filter.bool.filter.some(item => item.term?.['data.task_type'] === 'turn'));
  assert.ok(turns.aggs.completed.filter.bool.filter.some(item => item.term?.['data.outcome'] === 'completed'));
  assert.equal(turns.aggs.completed.aggs.total.sum.field, 'data.duration_ms');
  assert.equal(skills.aggs.kinds.cardinality.field, 'data.skill_name');
  assert.equal(skills.aggs.legacy.aggs.kinds.cardinality.field, 'data.feature_id');
  assert.equal(body.today.overview.processingMs, 92000);
  assert.equal(body.today.tasks.durationMs, 46000);
  assert.equal(body.today.overview.skillKinds, 2);
  assert.equal(body.today.usage.skills, 9);
  row.skills.kinds.value = -1;
  assert.equal((await f.send()).statusCode, 503);
});

test('personal statistics preserve model IDs and merge anonymous history without exposing hashes', async () => {
  const f = setup();
  const result = emptyResult();
  const row = result.aggregations.periods.buckets.today;
  const bucket = (key, calls, samples, sum, tokens = 0, ms = 0) => ({ key, doc_count: calls,
    successful: { doc_count: calls, response: { count: samples, sum },
      speed: { tokens: { value: tokens }, ms: { value: ms } } }, failed: { doc_count: 0 } });
  row.doc_count = 8;
  row.models = { doc_count: 8, names: { sum_other_doc_count: 0, buckets: [
    bucket('team/推理-A:32B', 5, 4, 1200), bucket('custom:1234567890abcdef', 2, 1, 999, 100, 2000),
    bucket('custom:abcdef1234567890', 1, 0, 0, 300, 10000),
  ] } };
  f.read = () => result;
  const { body } = await f.send();
  assert.deepEqual(body.today.models.map(({ id, calls, firstResponseMs }) => [id, calls, firstResponseMs]), [
    ['team/推理-A:32B', 5, 300], [null, 3, 999],
  ]);
  assert.doesNotMatch(JSON.stringify(body), /custom:/);
  const { successful } = f.calls[0].body.aggs.periods.aggs.models.aggs.names.aggs;
  assert.deepEqual(successful.filter.bool.filter, [{ term: { 'data.outcome': 'success' } }]);
  assert.deepEqual(successful.aggs.speed.filter.bool.filter, [
    { range: { 'data.output_tokens': { gt: 0 } } }, { range: { 'data.decode_ms': { gt: 0 } } },
  ]);
  assert.equal(successful.aggs.speed.aggs.tokens.sum.field, 'data.output_tokens');
  assert.equal(successful.aggs.speed.aggs.ms.sum.field, 'data.decode_ms');
  assert.equal(body.today.models[0].outputTokensPerSecond, null);
  assert.equal(body.today.models[1].outputTokensPerSecond, 400 / 12);
  row.models.names.sum_other_doc_count = 1;
  assert.equal((await f.send()).statusCode, 503);
});

test('only the current owner can request the fixed summary', async () => {
  const f = setup();
  assert.equal((await f.send({ method: 'POST' })).statusCode, 405);
  assert.equal((await f.send({ url: summaryPath + '?user_id=abc' })).statusCode, 400);
  assert.equal((await f.send({ headers: {} })).statusCode, 401);
  f.admission.peer.principal.kind = 'guest';
  assert.equal((await f.send()).statusCode, 403);
  f.admission = { peer: { principal: { kind: 'owner' } } };
  f.session.signedIn = false;
  assert.equal((await f.send()).statusCode, 401);
  f.session.signedIn = true;
  f.session.accessExpiresAt = Date.now() - 1;
  assert.equal((await f.send()).statusCode, 401);
  assert.equal(f.calls.length, 0);
});

test('account switch, same employee re-login, interrupted reads, partial results and timeouts fail closed', async () => {
  for (const change of [f => { f.session.principal.subject = 'example-b'; }, f => { f.binding = 'login-b'; }]) {
    const f = setup();
    const wait = Promise.withResolvers();
    f.read = () => wait.promise;
    const result = f.send();
    change(f);
    wait.resolve(emptyResult());
    assert.equal((await result).statusCode, 401);
  }
  const f = setup();
  for (const partial of [{ timed_out: true }, { _shards: { failed: 1, successful: 1 } }, { aggregations: {} }]) {
    f.read = () => ({ ...emptyResult(), ...partial });
    assert.equal((await f.send()).statusCode, 503);
  }
  f.read = () => { throw new Error('raw-es-response'); };
  assert.deepEqual((await f.send()).body, { error: { code: 'STATS_UNAVAILABLE' } });
  f.read = () => { f.close(); return emptyResult(); };
  assert.equal((await f.send()).body, undefined);
  assert.equal(f.calls.at(-1).signal.aborted, true);
});

function activityFixture(t) {
  const f = setup();
  const home = mkdtempSync(join(tmpdir(), 'stats-activity-'));
  const file = join(home, 'forge-stats', 'activity.sqlite');
  const warnings = [];
  let time = Date.parse('2026-12-31T15:59:59Z');
  const open = () => localActivity({ home, iam: f.iam, now: () => time, warn: code => warnings.push(code) });
  let activity = open();
  t.after(() => { activity.close(); rmSync(home, { recursive: true, force: true }); });
  const session = {};
  let seq = 0;
  function emit(type, data = {}) {
    const event = { type, data: { turn: 1, step: 1, ...data }, seq: seq++ };
    activity.observe(session, event);
    return event;
  }
  return Object.assign(f, {
    file, warnings, emit, setTime(value) { time = Date.parse(value); },
    read: (owner = employee(f.iam)) => activity.read(owner),
    replay: event => activity.observe(session, event),
    close: () => activity.close(), reopen() { activity.close(); activity = open(); },
  });
}

test('local activity counts only the final usage of each live attempt, cache included once, across Beijing midnight', t => {
  const f = activityFixture(t);
  const usage = { inputTokens: 800, outputTokens: 300, cacheReadTokens: 150, cacheWriteTokens: 50,
    reasoningTokens: 75, totalTokens: 1300 };
  const stream = [1, 7].map(n => ({ type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: n, outputTokens: 3 } } }));
  f.emit('assistant/message', { usage });
  assert.equal(existsSync(f.file), false);
  f.emit('turn/start');
  const event = f.emit('assistant/message', { usage, stream, message: { content: 'private-example-text' } });
  f.replay(event);
  f.emit('assistant/message', { usage });
  f.emit('assistant/attempt', { step: 2, stream });
  f.emit('llm/retry-started', { step: 2 });
  f.emit('assistant/message', { step: 2, usage: { inputTokens: 2, outputTokens: 5 } });
  f.emit('assistant/message', { step: 3, usage: { inputTokens: -1, outputTokens: 9 } });
  f.emit('assistant/message', { step: 4 });
  const firstDay = { input: 1009, output: 308, cacheRead: 150 };
  const single = { input: 1000, output: 300, cacheRead: 150 };
  assert.deepEqual(f.read(), { today: '2026-12-31', days: { '2026-12-31': firstDay } });
  assert.equal(firstDay.input + firstDay.output, 1317);
  f.setTime('2026-12-31T16:00:00Z');
  f.emit('assistant/message', { step: 5, usage });
  f.emit('turn/end');
  f.emit('assistant/message', { step: 6, usage });
  f.close();
  assert.equal(f.read(), null);
  assert.doesNotMatch(readFileSync(f.file).toString(), /private-example-text|example-a|iam\.corp\.example/);
  const copy = f.file + '.backup';
  copyFileSync(f.file, copy);
  f.reopen();
  assert.deepEqual(f.read().days, { '2026-12-31': firstDay, '2027-01-01': single });
  f.setTime('2027-02-28T16:00:00Z');
  f.emit('turn/start');
  f.emit('assistant/message', { usage });
  assert.deepEqual(f.read().days, { '2027-01-01': single, '2027-03-01': single });
  f.close();
  const db = new DatabaseSync(f.file, { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) n FROM daily_tokens').get().n, 2); } finally { db.close(); }
  copyFileSync(copy, f.file);
  f.reopen();
  f.setTime('2027-01-20T16:00:00Z');
  assert.deepEqual(f.read().days, { '2026-12-31': firstDay, '2027-01-01': single });
  assert.deepEqual(f.warnings, []);
});

test('cache reads are a subset of input, distinct from cache writes and unaffected by replay', t => {
  const f = activityFixture(t);
  f.emit('turn/start');
  for (const step of [1, 2]) {
    const usage = { inputTokens: 12, outputTokens: 4, cacheReadTokens: 8, cacheWriteTokens: 5 };
    f.replay(f.emit('assistant/message', { step, usage }));
  }
  f.emit('assistant/message', { step: 3, usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: -1 } });
  f.reopen();
  assert.deepEqual(f.read().days['2026-12-31'], { input: 50, output: 8, cacheRead: 16 });
});

test('local usage cannot follow a login change or be read by another subject', t => {
  const f = activityFixture(t);
  const record = () => f.emit('assistant/message', { usage: { inputTokens: 12, outputTokens: 4 } });
  f.session.signedIn = false;
  f.emit('turn/start');
  record();
  assert.equal(f.read(), null);
  assert.equal(existsSync(f.file), false);
  f.session.signedIn = true;
  f.emit('turn/start');
  f.binding = 'new-login';
  record();
  assert.deepEqual(f.read().days, {});
  f.emit('turn/start');
  record();
  f.emit('turn/start');
  f.session.principal.subject = 'other-example';
  record();
  assert.equal(f.read(f.owner), null);
  assert.deepEqual(f.read().days, {});
  f.session.principal.subject = 'example-a';
  assert.deepEqual(f.read().days, { '2026-12-31': { input: 12, output: 4, cacheRead: 0 } });
});

test('local SQLite busy, failed commit and unsupported version leave the original totals intact', t => {
  const f = activityFixture(t);
  const record = () => f.emit('assistant/message', { usage: { inputTokens: 1, outputTokens: 4 } });
  f.emit('turn/start');
  record();
  const db = new DatabaseSync(f.file);
  try {
    db.exec('BEGIN EXCLUSIVE');
    f.emit('turn/start');
    record();
    assert.equal(f.read(), null);
    db.exec('ROLLBACK');
    assert.deepEqual(f.read().days['2026-12-31'], { input: 1, output: 4, cacheRead: 0 });
    db.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON daily_tokens BEGIN SELECT RAISE(ABORT, 'fail'); END");
    f.emit('turn/start');
    record();
    assert.deepEqual(f.read().days['2026-12-31'], { input: 1, output: 4, cacheRead: 0 });
    db.exec('DROP TRIGGER fail_update');
    f.emit('turn/start');
    record();
    assert.deepEqual(f.read().days['2026-12-31'], { input: 2, output: 8, cacheRead: 0 });
    f.close();
    db.exec('PRAGMA user_version=3');
  } finally { db.close(); }
  assert.deepEqual(f.warnings, ['ACTIVITY_WRITE', 'ACTIVITY_READ', 'ACTIVITY_WRITE']);
  const bytes = readFileSync(f.file);
  f.reopen();
  assert.equal(f.read(), null);
  f.emit('turn/start');
  record();
  assert.deepEqual(readFileSync(f.file), bytes);
});

test('the local projection shares the admission and login gate but is independent of ES availability', async () => {
  const owners = [];
  const local = { today: '2026-12-17', days: { '2026-12-17': { input: 1000, output: 300, cacheRead: 200 } } };
  const f = setup({ read(owner) { owners.push(owner); return local; } });
  assert.equal((await f.send({ headers: {} })).statusCode, 401);
  assert.equal(owners.length, 0);
  assert.deepEqual((await f.send()).body.localActivity, local);
  assert.deepEqual(owners, [f.owner]);
  assert.doesNotMatch(JSON.stringify(f.calls), /cacheRead|localActivity|daily_tokens/);
  f.read = () => { throw new Error('unavailable'); };
  assert.deepEqual((await f.send()).body.localActivity, local);
  f.read = () => { f.binding = 'new-login'; throw new Error('unavailable'); };
  assert.deepEqual((await f.send()).body, { error: { code: 'STATS_SESSION' } });
});

const keyword = { keyword: { searchable: true, aggregatable: true } };
function readerFixture(fetchImpl, onResolve = () => {}) {
  const refs = [];
  const credentials = { async resolve(ref) {
    refs.push(ref);
    await onResolve();
    return { value: ref === 'telemetry_username' ? 'fixture-writer' : 'fixture-secret' };
  } };
  const read = createSummaryReader({ credentials, nodes: ['https://office.corp.example', 'https://other.corp.example'], fetchImpl });
  return { read, refs };
}

test('personal stats uses upload references with exact text subfields, no alternate identity or query parameters', async () => {
  const fields = {};
  for (const field of ['user_id', 'event_type', 'data.feature_id', 'data.skill_name', 'data.action', 'data.feature_type', 'data.outcome', 'data.task_type', 'data.model_id']) {
    fields[field] = { text: { searchable: true, aggregatable: false } };
    fields[field + '.keyword'] = keyword;
  }
  const requests = [];
  const { read, refs } = readerFixture(async (url, options) => {
    requests.push({ url, ...options });
    return Response.json(options.method === 'GET' ? { fields } : emptyResult());
  });
  const f = setup(undefined, read);
  assert.equal((await f.send({ headers: {} })).statusCode, 401);
  assert.deepEqual(refs, []);
  assert.equal((await f.send()).statusCode, 200);
  assert.deepEqual(refs, ['telemetry_username', 'telemetry_password']);
  assert.deepEqual(requests.map(r => r.method), ['GET', 'POST']);
  for (const request of requests) {
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.authorization, 'Basic ' + Buffer.from('fixture-writer:fixture-secret').toString('base64'));
    assert.match(request.url, /^https:\/\/office\.corp\.example\/heluo-telemetry-/u);
  }
  assert.match(requests[0].url, /\/_field_caps\?/u);
  assert.match(requests[1].url, /\/_search\?/u);
  const query = JSON.parse(requests[1].body);
  assert.equal(query.size, 0);
  assert.deepEqual(query.query.bool.filter[0], { term: { 'user_id.keyword': f.owner } });
  for (const field of Object.keys(fields).filter(k => k.endsWith('.keyword'))) {
    assert.ok(requests[1].body.includes(JSON.stringify(field)), field);
  }
  assert.ok(!requests[1].body.includes('duration_ms.keyword'));
});

for (const [status, code] of [[401, 'STATS_READ_DENIED'], [403, 'STATS_READ_DENIED'], [404, 'STATS_INDEX_UNAVAILABLE']]) {
  test(`ES ${status} on either endpoint preserves local activity and allows the next manual read`, async () => {
    const local = { today: '2026-12-18', days: {} };
    for (const denied of ['GET', 'POST']) {
      let reject = true;
      const { read } = readerFixture(async (_, { method }) => {
        if (method === denied && reject) return new Response('private-ES-error', { status });
        return Response.json(method === 'GET' ? { fields: { user_id: keyword } } : emptyResult());
      });
      const f = setup({ read: () => local }, read);
      const res = await f.send();
      assert.equal(res.statusCode, 503);
      assert.deepEqual(res.body, { error: { code }, localActivity: local });
      reject = false;
      assert.equal((await f.send()).statusCode, 200);
    }
  });
}

test('incompatible ES account mappings never fall back to an analyzed field or an unfiltered search', async () => {
  for (const fields of [{}, { user_id: { text: {} } }, { user_id: { text: {}, ...keyword }, 'user_id.keyword': keyword }]) {
    const methods = [];
    const { read } = readerFixture(async (_, { method }) => {
      methods.push(method);
      return Response.json({ fields });
    });
    assert.equal((await setup(undefined, read).send()).statusCode, 503);
    assert.deepEqual(methods, ['GET']);
  }
});

test('a sign-out or re-login while resolving credentials or capabilities prevents search and suppresses local results', async () => {
  for (const during of ['credential', 'mapping']) {
    let f;
    const methods = [];
    const { read } = readerFixture(async (_, { method }) => {
      methods.push(method);
      f.session.signedIn = false;
      return Response.json({ fields: { user_id: keyword } });
    }, () => { if (during === 'credential') f.binding = 'replacement'; });
    f = setup({ read: () => ({ days: {} }) }, read);
    const response = await f.send();
    assert.equal(response.statusCode, 401);
    assert.deepEqual(response.body, { error: { code: 'STATS_SESSION' } });
    assert.deepEqual(methods, during === 'credential' ? [] : ['GET']);
  }
});
