import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { employee } from '../packages/forge-enterprise-bundle/src/telemetry/collector.mjs';
import { modelIds } from '../packages/forge-enterprise-bundle/src/telemetry/schema.mjs';
import { summaryRequest } from '../packages/forge-enterprise-bundle/src/telemetry/query.mjs';
import { summaryPath, summaryRoute } from '../packages/forge-enterprise-bundle/src/telemetry/routes.mjs';

function emptyResult() {
  const row = {
    doc_count: 0,
    conversation: { active: { days: { buckets: [] } }, sessions: { value: 0 }, messages: { value: 0 } },
    turns: { doc_count: 0, completed: { doc_count: 0, duration: { value: null } }, cancelled: { doc_count: 0 } },
    models: { doc_count: 0, names: { buckets: Object.fromEntries([...modelIds, 'other'].map(key => [key, {
      doc_count: 0, failed: { doc_count: 0 }, successful: { doc_count: 0, response: { value: null } },
    }])) } },
    tools: { calls: { value: 0 } }, skills: { calls: { value: 0 } }, experts: { calls: { value: 0 } },
  };
  return {
    timed_out: false, _shards: { successful: 1, failed: 0 },
    aggregations: { periods: { buckets: { today: row, last7Days: row, last30Days: row } } },
  };
}

function setup() {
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
    iam, signal: new AbortController().signal, getConnection: () => ({ admit: () => fixture.admission }),
    search(path, body, signal) { calls.push({ path, body, signal }); return fixture.read(); },
  });
  return Object.assign(fixture, {
    owner: employee(iam),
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
  assert.equal(path, '/heluo-telemetry-2026.12,heluo-telemetry-2027.01/_search?allow_partial_search_results=false');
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
  assert.equal(res.body.last7Days.tasks.durationMs, null);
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
