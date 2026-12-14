// 发现页的性能与计数：列表有界并发核对、肯定式元数据缓存、不计数详情与安装包摘要一致。
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import { createNacosClient } from '../lib/nacos.js';
import { fakeNacos, nacosConfig, skillDocument, useNacosEnvironment } from '../spec/fixtures/nacos.mjs';

beforeEach(context => useNacosEnvironment(context));
const selected = { skillName: 'example-skill', version: '1.0.0' };
const rejects = (promise, expected) => assert.rejects(promise, error => error.code === `error.nacos.${expected}` && !error.message.includes('synthetic'));
const METADATA = '/nacos/v3/admin/ai/skills', PREVIEW = '/nacos/v3/admin/ai/skills/version', DOWNLOAD = '/nacos/v3/client/ai/skills';

/** 一页技能的合成企业库：列表不带版本信息，每条都要补查元数据；元数据可注入延迟、失败或挂起。 */
const onlineMeta = url => ({ code: 0, data: { name: url.searchParams.get('skillName'), enable: true, labels: { latest: '1.0.0' }, versions: [{ version: '1.0.0', status: 'online' }] } });
function library(count, respond = url => Response.json(onlineMeta(url))) {
  const state = { inflight: 0, peak: 0, metadataCalls: 0 };
  const items = Array.from({ length: count }, (_, index) => ({ name: `skill-${String(index).padStart(3, '0')}`, description: 'Example', enable: true, labels: { latest: '1.0.0' } }));
  const fetcher = async (url, options = {}) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/auth/user/login')) return Response.json({ accessToken: 'synthetic-read-token', tokenTtl: 18000 });
    if (u.pathname.endsWith('/skills/list')) return Response.json({ code: 0, data: { totalCount: items.length, pageItems: items } });
    if (u.pathname === METADATA) {
      state.metadataCalls += 1; state.inflight += 1; state.peak = Math.max(state.peak, state.inflight);
      try { return await respond(u, options); } finally { state.inflight -= 1; }
    }
    throw new Error('Unexpected Nacos API ' + u.pathname);
  };
  return { fetcher, state, items };
}

const versionDetailOf = (change = {}) => {
  const data = { namespaceId: 'public', name: 'example-skill', description: 'Example', skillMd: skillDocument('example-skill'), resource: {
    'res-1': { name: 'run.sh', type: 'scripts', content: 'echo ok' },
    'res-2': { name: 'logo.png', type: 'assets', content: Buffer.from([137, 80, 78, 71]).toString('base64'), metadata: { encoding: 'base64' } },
  } };
  return { code: 0, data: typeof change === 'function' ? change(structuredClone(data)) : { ...data, ...change } };
};

test('list verifies a page with at most six concurrent metadata requests and keeps the server order', async () => {
  const { fetcher, state, items } = library(20, async url => { await new Promise(resolve => setTimeout(resolve, 5)); return Response.json(onlineMeta(url)); });
  const page = await createNacosClient(nacosConfig, fetcher).list();
  assert.equal(state.metadataCalls, 20, 'every published skill is still verified once');
  assert.equal(state.peak, 6, 'six requests at a time: neither one by one nor unbounded');
  assert.deepEqual(page.items.map(item => item.name), items.map(item => item.name), 'the server order survives concurrent verification');
});

test('a failing verification fails the page with its own code and stops scheduling the rest', async () => {
  const { fetcher, state } = library(20, url => url.searchParams.get('skillName') === 'skill-007'
    ? new Response('synthetic-server-secret', { status: 403 })
    : new Promise(resolve => setTimeout(() => resolve(Response.json(onlineMeta(url))), 2)));
  const client = createNacosClient(nacosConfig, fetcher);
  await rejects(client.list(), 'auth');
  assert.ok(state.metadataCalls < 20, 'skills after the failure are not requested');
  assert.equal(state.inflight, 0, 'requests already in flight settle before the page fails');
});

test('cancelling during concurrent verification reports cancellation', async () => {
  const { fetcher } = library(20, (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
  const controller = new AbortController();
  const pending = createNacosClient(nacosConfig, fetcher).list('', 1, controller.signal);
  controller.abort();
  await rejects(pending, 'cancelled');
});

test('list reuses affirmative online metadata for 60 seconds and a manual refresh bypasses it', async t => {
  const fixture = fakeNacos();
  const client = createNacosClient(nacosConfig, fixture.fetcher);
  const metadata = () => fixture.calls.filter(call => call.url.pathname === METADATA).length;
  await client.list();
  assert.equal(metadata(), 1);
  await client.list();
  assert.equal(metadata(), 1, 'the same page is served from the affirmative cache');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(59_000);
  await client.list();
  assert.equal(metadata(), 1, 'still inside the TTL');
  t.mock.timers.tick(2_000);
  await client.list();
  assert.equal(metadata(), 2, 'expired metadata is verified again');
  await client.list('', 1, undefined, { refresh: true });
  assert.equal(metadata(), 3, 'a manual refresh re-verifies immediately');
});

test('enable flags and latest labels always come from the page, and only affirmative answers are cached', async () => {
  const fixture = fakeNacos(); const { state } = fixture;
  const client = createNacosClient(nacosConfig, fixture.fetcher);
  const metadata = () => fixture.calls.filter(call => call.url.pathname === METADATA).length;
  assert.equal((await client.list()).items.length, 1);
  state.enable = false;
  assert.deepEqual((await client.list()).items, [], 'a skill disabled on the server disappears at once');
  state.enable = true;
  assert.equal((await client.list()).items.length, 1);
  assert.equal(metadata(), 1, 're-enabling is covered by the affirmative answer');
  state.version = '2.0.0';
  assert.deepEqual((await client.list()).items.map(item => item.version), ['2.0.0'], 'a new latest label is verified, not affirmed from cache');
  assert.equal(metadata(), 2);
  state.versionStatus = 'offline';
  const fresh = createNacosClient(nacosConfig, fixture.fetcher);
  assert.deepEqual((await fresh.list()).items, [], 'an offline version is not listed');
  const offline = metadata();
  assert.deepEqual((await fresh.list()).items, []);
  assert.equal(metadata(), offline + 1, 'a negative answer is requested again');
  state.versionStatus = 'online';
  assert.equal((await fresh.list()).items.length, 1, 'a version coming back online is visible without waiting for a TTL');
});

test('the affirmative cache holds 200 skills, stays separate per namespace and is dropped when the session resets', async () => {
  const fixture = fakeNacos(); const { state } = fixture;
  const page = index => ({ code: 0, data: { totalCount: 20, pageItems: Array.from({ length: 20 }, (_, item) => ({ name: `skill-${index}-${item}`, description: 'Example', enable: true, labels: { latest: '1.0.0' } })) } });
  const client = createNacosClient(nacosConfig, fixture.fetcher);
  const metadata = (from = 0) => fixture.calls.slice(from).filter(call => call.url.pathname === METADATA).length;
  for (let index = 0; index < 11; index += 1) { state.listData = page(index); await client.list(); }
  assert.equal(metadata(), 220);
  let start = fixture.calls.length;
  state.listData = page(10); await client.list();
  assert.equal(metadata(start), 0, 'the newest 200 skills stay cached');
  state.listData = page(0); await client.list();
  assert.equal(metadata(start), 20, 'the oldest page was evicted by the 200-entry limit');
  start = fixture.calls.length;
  await createNacosClient({ ...nacosConfig, namespaceId: 'another' }, fixture.fetcher).list();
  assert.equal(metadata(start), 20, 'another namespace never reuses cached answers');
  start = fixture.calls.length;
  await client.list();
  assert.equal(metadata(start), 0, 'the first namespace keeps its own cache');
  state.status = 403;
  await rejects(client.list(), 'auth');
  state.status = 200;
  start = fixture.calls.length;
  await client.list();
  assert.equal(metadata(start), 20, 'a reset session drops cached answers');
});

test('detail reads the no-count version endpoint, never the counted download, and matches the installed digest', async () => {
  const fixture = fakeNacos();
  const client = createNacosClient(nacosConfig, fixture.fetcher);
  const detail = await client.detail(selected);
  const request = fixture.calls.find(call => call.url.pathname === PREVIEW);
  assert.ok(request, 'detail uses the version endpoint');
  assert.equal(request.url.searchParams.get('skillName'), 'example-skill');
  assert.equal(request.url.searchParams.get('version'), '1.0.0');
  assert.equal(request.url.searchParams.get('namespaceId'), 'public');
  assert.equal(fixture.calls.filter(call => call.url.pathname === DOWNLOAD).length, 0, 'viewing a skill no longer counts as a download');
  assert.equal(detail.name, 'example-skill'); assert.equal(detail.version, '1.0.0'); assert.equal(detail.namespaceId, 'public');
  assert.match(detail.body, /Test instructions\./);
  assert.deepEqual([...detail.files].sort(), ['SKILL.md', 'assets/binary.dat', 'scripts/example.txt']);
  const pack = await client.load(selected);
  assert.equal(fixture.calls.filter(call => call.url.pathname === DOWNLOAD).length, 1, 'detail followed by install downloads exactly once');
  assert.equal(detail.digest, pack.detail.digest, 'the preview digest equals the installed digest, so confirmation checks keep working');
  assert.deepEqual(detail.files, pack.detail.files);
  assert.equal(detail.description, pack.detail.description); assert.equal(detail.body, pack.detail.body);
  assert.equal(fixture.calls.filter(call => call.url.pathname === PREVIEW).length, 1, 'installing does not read the version endpoint again');
});

test('preview reconstructs nested text and base64 resources exactly as the download does', async () => {
  const fixture = fakeNacos();
  fixture.state.versionDetail = versionDetailOf();
  fixture.state.bytes = zipSync({ 'example-skill/SKILL.md': strToU8(skillDocument('example-skill')),
    'example-skill/scripts/run.sh': strToU8('echo ok'), 'example-skill/assets/logo.png': new Uint8Array([137, 80, 78, 71]) });
  const client = createNacosClient(nacosConfig, fixture.fetcher);
  const detail = await client.detail(selected);
  const pack = await client.load(selected);
  assert.deepEqual(detail.files, ['SKILL.md', 'assets/logo.png', 'scripts/run.sh']);
  assert.equal(detail.digest, pack.detail.digest);
});

test('detail falls back to the counted download only when the instance lacks the version endpoint or its detail is too large', async () => {
  const expected = await createNacosClient(nacosConfig, fakeNacos().fetcher).load(selected);
  for (const arrange of [
    fixture => { fixture.state.preview = false; },
    fixture => { fixture.state.versionDetail = 'oversize'; },
  ]) {
    const fixture = fakeNacos();
    const inner = fixture.fetcher;
    const fetcher = async (url, options) => new URL(url).pathname === PREVIEW && fixture.state.versionDetail === 'oversize'
      ? new Response(new Uint8Array((16 << 20) + 1)) : inner(url, options);
    arrange(fixture);
    const client = createNacosClient(nacosConfig, fetcher);
    const detail = await client.detail(selected);
    assert.equal(detail.digest, expected.detail.digest, 'the fallback path returns the same content');
    assert.equal(fixture.calls.filter(call => call.url.pathname === DOWNLOAD).length, 1, 'and downloads once');
  }
});

test('a broken version detail is an explicit error, not a silent fallback to the download', async () => {
  const fixture = fakeNacos();
  fixture.state.versionDetail = { code: 500, message: 'synthetic-server-secret' };
  const client = createNacosClient(nacosConfig, fixture.fetcher);
  await rejects(client.detail(selected), 'response');
  assert.equal(fixture.calls.filter(call => call.url.pathname === DOWNLOAD).length, 0);
});

test('detail and install re-verify the online state and never trust the list cache', async () => {
  const fixture = fakeNacos();
  const client = createNacosClient(nacosConfig, fixture.fetcher);
  assert.equal((await client.list()).items.length, 1);
  fixture.state.enable = false;
  await rejects(client.detail(selected), 'notFound');
  await rejects(client.load(selected), 'notFound');
  assert.equal(fixture.calls.filter(call => call.url.pathname === PREVIEW || call.url.pathname === DOWNLOAD).length, 0);
});

test('an unsafe or inconsistent version detail is refused with the package error', async () => {
  const cases = {
    'document is not a string': { skillMd: 7 },
    'document names another skill': { skillMd: skillDocument('other-skill') },
    'document has no instructions': { skillMd: '---\nname: example-skill\ndescription: Example\n---\n' },
    'document is too large': { skillMd: `${skillDocument('example-skill')}${'x'.repeat(256 << 10)}` },
    'resource table is a list': { resource: [] },
    'resource without a file name': { resource: { r: { type: 'scripts', content: 'x' } } },
    'resource content is not a string': { resource: { r: { name: 'a.txt', type: '', content: 5 } } },
    'resource path traversal': { resource: { r: { name: 'passwd', type: '../../etc', content: 'x' } } },
    'resource path is not portable': { resource: { r: { name: 'CON', type: 'docs', content: 'x' } } },
    'resource path is too long': { resource: { r: { name: `${'x'.repeat(513)}.txt`, type: '', content: 'x' } } },
    'resource paths collide': { resource: { a: { name: 'A.txt', type: '', content: 'a' }, b: { name: 'a.txt', type: '', content: 'b' } } },
    'resource base64 is invalid': { resource: { r: { name: 'a.png', type: '', content: 'not base64!', metadata: { encoding: 'base64' } } } },
    'too many resources': data => ({ ...data, resource: Object.fromEntries(Array.from({ length: 1000 }, (_, index) => [`r-${index}`, { name: `${index}.txt`, type: '', content: 'x' }])) }),
  };
  for (const [label, change] of Object.entries(cases)) {
    const fixture = fakeNacos();
    fixture.state.versionDetail = versionDetailOf(change);
    await rejects(createNacosClient(nacosConfig, fixture.fetcher).detail(selected), 'package');
    assert.equal(fixture.calls.filter(call => call.url.pathname === DOWNLOAD).length, 0, label);
  }
  for (const data of [{ namespaceId: 'other-namespace' }, { name: 'other-skill' }]) {
    const fixture = fakeNacos();
    fixture.state.versionDetail = versionDetailOf(data);
    await rejects(createNacosClient(nacosConfig, fixture.fetcher).detail(selected), 'response');
  }
});

test('list reports counts to the diagnostic log without addresses, tokens or search terms', async () => {
  const events = [];
  const fixture = fakeNacos();
  const client = createNacosClient(nacosConfig, fixture.fetcher, (event, detail) => { events.push({ event, detail }); });
  await client.list('secret-query');
  await client.list('secret-query');
  await client.list('secret-query', 1, undefined, { refresh: true });
  const metrics = events.filter(entry => entry.event === 'nacos.list.metrics');
  assert.equal(metrics.length, 3);
  assert.deepEqual(Object.keys(metrics[0].detail).sort(), ['cacheHits', 'durationMs', 'itemCount', 'listed', 'page', 'refresh', 'upstreamCalls']);
  assert.deepEqual(metrics.map(entry => entry.detail.upstreamCalls), [1, 0, 1]);
  assert.deepEqual(metrics.map(entry => entry.detail.cacheHits), [0, 1, 0]);
  assert.deepEqual(metrics.map(entry => entry.detail.refresh), [false, false, true]);
  assert.ok(metrics.every(entry => Number.isFinite(entry.detail.durationMs)));
  assert.doesNotMatch(JSON.stringify(events), /corp\.example|synthetic|secret-query/);
});
