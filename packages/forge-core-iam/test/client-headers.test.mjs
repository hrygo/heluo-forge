import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import manifest from '../package.json' with { type: 'json' };
import {
  applyEnterpriseHeaders,
  createEnterprisePrepareHeaders,
} from '../src/managed-models.mjs';

test('standalone managed requests carry the IAM package version', () => {
  assert.equal(applyEnterpriseHeaders(undefined, undefined, undefined).get('x-heluo-client'), manifest.version);
  assert.equal(applyEnterpriseHeaders({}, {}, 'person-a').get('x-heluo-client'), manifest.version);
});

async function createInstallation(t) {
  const directory = await mkdtemp(join(tmpdir(), 'forge-iam-client-version-'));
  t.after(() => rm(directory, { recursive: true }));
  return directory;
}

async function importInstalledIam(ownerDir) {
  const iamDir = join(ownerDir, 'node_modules', '@heluo', 'forge-core-iam');
  await mkdir(iamDir, { recursive: true });
  await writeFile(join(iamDir, 'package.json'), JSON.stringify({ ...manifest, version: '1.2.3' }));
  await cp(new URL('../src/', import.meta.url), join(iamDir, 'src'), { recursive: true });
  return import(pathToFileURL(join(iamDir, 'src', 'managed-models.mjs')).href);
}

test('bundled managed requests carry the exact private bundle version', async t => {
  const bundleDir = await createInstallation(t);
  const bundleVersion = '1.2.3-corp.4';
  await writeFile(join(bundleDir, 'package.json'), JSON.stringify({ name: '@heluo/forge-enterprise-bundle', version: bundleVersion }));
  const bundled = await importInstalledIam(bundleDir);
  const directoryHeaders = bundled.applyEnterpriseHeaders(new Headers(), undefined, undefined);
  const prepareInference = bundled.createEnterprisePrepareHeaders(undefined, () => 'person-a');
  const inferenceHeaders = prepareInference({ sessionId: 'session-1' }, new Headers());
  assert.equal(directoryHeaders.get('x-heluo-client'), bundleVersion);
  assert.equal(directoryHeaders.get('x-session-id'), null);
  assert.equal(directoryHeaders.get('x-deepseek-harness-session-id'), null);
  assert.equal(inferenceHeaders.get('x-heluo-client'), bundleVersion);
  assert.equal(inferenceHeaders.get('x-session-id'), 'session-1');
  assert.equal(inferenceHeaders.get('x-deepseek-harness-session-id'), 'session-1');
});

test('nested IAM uses the containing enterprise version through scoped dependencies', async t => {
  const bundleDir = join(await createInstallation(t), 'bundle #1');
  const bridgeDir = join(bundleDir, 'node_modules', '@example', 'bridge');
  await mkdir(bridgeDir, { recursive: true });
  await writeFile(join(bundleDir, 'package.json'), '\uFEFF' + JSON.stringify({ name: '@heluo/forge-enterprise-bundle', version: '1.2.3-corp.5' }));
  await writeFile(join(bridgeDir, 'package.json'), JSON.stringify({ name: '@example/bridge', version: '3.0.0' }));
  const installed = await importInstalledIam(bridgeDir);
  assert.equal(installed.applyEnterpriseHeaders().get('x-heluo-client'), '1.2.3-corp.5');
});

for (const [name, outerManifest] of [
  ['a BOM', '\uFEFF{"name":"standalone-host","version":"7.0.0"}'],
  ['invalid JSON', '{"name":"standalone-host"'],
]) {
  test(`standalone IAM uses its own version when the outer manifest has ${name}`, async t => {
    const ownerDir = await createInstallation(t);
    await writeFile(join(ownerDir, 'package.json'), outerManifest);
    const installed = await importInstalledIam(ownerDir);
    assert.equal(installed.applyEnterpriseHeaders().get('x-heluo-client'), '1.2.3');
  });
}

test('a malformed enterprise manifest affects only header preparation and can be retried', async t => {
  const bundleDir = join(await createInstallation(t), 'node_modules', '@heluo', 'forge-enterprise-bundle');
  await mkdir(bundleDir, { recursive: true });
  const manifestPath = join(bundleDir, 'package.json');
  await writeFile(manifestPath, '{"name":"@heluo/forge-enterprise-bundle"');
  const installed = await importInstalledIam(bundleDir);
  assert.throws(() => installed.applyEnterpriseHeaders(), error =>
    error.message.includes(manifestPath) && error.cause instanceof SyntaxError);
  await writeFile(manifestPath, JSON.stringify({ name: '@heluo/forge-enterprise-bundle', version: '1.2.3-corp.6' }));
  assert.equal(installed.applyEnterpriseHeaders().get('x-heluo-client'), '1.2.3-corp.6');
});

test('header preparation requires a complete SemVer and preserves the original metadata', async t => {
  const bundleDir = await createInstallation(t);
  const manifestPath = join(bundleDir, 'package.json');
  const installed = await importInstalledIam(bundleDir);
  for (const version of ['latest', 'v1.2.3', '01.2.3', '1.2.3-01', '1.2.3+', '1.2.3\n']) {
    await writeFile(manifestPath, JSON.stringify({ name: '@heluo/forge-enterprise-bundle', version }));
    assert.throws(() => installed.applyEnterpriseHeaders(), /Invalid Heluo release version in /u);
  }
  const version = '1.2.3-corp.7+build.001';
  await writeFile(manifestPath, JSON.stringify({ name: '@heluo/forge-enterprise-bundle', version }));
  assert.equal(installed.applyEnterpriseHeaders().get('x-heluo-client'), version);
});

test('the session headers follow the host session id and stay identical', () => {
  const withString = new Headers(applyEnterpriseHeaders({}, { sessionId: 'session-1' }, undefined));
  assert.equal(withString.get('x-deepseek-harness-session-id'), 'session-1');
  assert.equal(withString.get('x-session-id'), 'session-1');
  const withPadded = new Headers(applyEnterpriseHeaders({}, { sessionId: '  session-1  ' }, undefined));
  assert.equal(withPadded.get('x-deepseek-harness-session-id'), 'session-1');
  assert.equal(withPadded.get('x-session-id'), 'session-1');
  const maxLen = 's'.repeat(4096);
  const withMaxLen = new Headers(applyEnterpriseHeaders({}, { sessionId: maxLen }, undefined));
  assert.equal(withMaxLen.get('x-deepseek-harness-session-id'), maxLen);
  assert.equal(withMaxLen.get('x-session-id'), maxLen);
  const withNumber = new Headers(applyEnterpriseHeaders({}, { sessionId: 42 }, undefined));
  assert.equal(withNumber.get('x-deepseek-harness-session-id'), '42');
  assert.equal(withNumber.get('x-session-id'), '42');
  for (const absent of [undefined, null, '', '   ']) {
    const headers = new Headers(applyEnterpriseHeaders({}, { sessionId: absent }, undefined));
    assert.equal(headers.get('x-deepseek-harness-session-id'), null);
    assert.equal(headers.get('x-session-id'), null);
  }
});

test('the compact header is set only for compaction requests', () => {
  assert.equal(new Headers(applyEnterpriseHeaders({}, { purpose: 'compaction' }, undefined)).get('x-deepseek-harness-compact'), '1');
  assert.equal(new Headers(applyEnterpriseHeaders({}, { purpose: 'chat' }, undefined)).get('x-deepseek-harness-compact'), null);
  assert.equal(new Headers(applyEnterpriseHeaders({}, {}, undefined)).get('x-deepseek-harness-compact'), null);
});

test('the user header carries the IAM subject that is available at request time', () => {
  assert.equal(new Headers(applyEnterpriseHeaders({}, {}, 'person-a')).get('x-deepseek-harness-user-id'), 'person-a');
  for (const absent of [undefined, null, '']) {
    const headers = new Headers(applyEnterpriseHeaders({}, {}, absent));
    assert.equal(headers.get('x-deepseek-harness-user-id'), null);
  }
});

test('the enterprise wrapper applies after the host hook and keeps a Headers result', () => {
  const host = (request, headers) => {
    headers.set('x-host-hook', 'one');
    return headers;
  };
  const prepare = createEnterprisePrepareHeaders(host, () => 'person-a');
  const headers = prepare({ sessionId: 'session-1' }, new Headers());
  assert.ok(headers instanceof Headers);
  assert.equal(headers.get('x-host-hook'), 'one');
  assert.equal(headers.get('x-heluo-client'), manifest.version);
  assert.equal(headers.get('x-deepseek-harness-session-id'), 'session-1');
  assert.equal(headers.get('x-session-id'), 'session-1');
  assert.equal(headers.get('x-deepseek-harness-user-id'), 'person-a');
});

test('a host hook that returns a plain record cannot drop the enterprise headers', () => {
  const prepare = createEnterprisePrepareHeaders(() => ({ 'x-host-hook': 'one' }), () => undefined);
  const headers = new Headers(prepare({ purpose: 'compaction' }, new Headers()));
  assert.equal(headers.get('x-host-hook'), 'one');
  assert.equal(headers.get('x-heluo-client'), manifest.version);
  assert.equal(headers.get('x-deepseek-harness-compact'), '1');
  assert.equal(headers.get('x-deepseek-harness-user-id'), null);
});
test('values the transport cannot send are omitted instead of failing the request', () => {
  const dirty = new Headers(applyEnterpriseHeaders({}, { sessionId: 'bad\nvalue' }, 'bad\nvalue'));
  assert.equal(dirty.get('x-deepseek-harness-session-id'), null);
  assert.equal(dirty.get('x-session-id'), null);
  assert.equal(dirty.get('x-deepseek-harness-user-id'), null);
  const nonAscii = new Headers(applyEnterpriseHeaders({}, { sessionId: '会话' }, '张三'));
  assert.equal(nonAscii.get('x-deepseek-harness-session-id'), null);
  assert.equal(nonAscii.get('x-session-id'), null);
  assert.equal(nonAscii.get('x-deepseek-harness-user-id'), null);
  const padded = new Headers(applyEnterpriseHeaders({}, {}, '  person-a  '));
  assert.equal(padded.get('x-deepseek-harness-user-id'), 'person-a');
});

test('only string or safe-integer session ids are accepted', () => {
  for (const value of [{}, [], true, Symbol('x'), 1n, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1, Number.POSITIVE_INFINITY]) {
    const headers = new Headers(applyEnterpriseHeaders({}, { sessionId: value }, undefined));
    assert.equal(headers.get('x-deepseek-harness-session-id'), null);
    assert.equal(headers.get('x-session-id'), null);
  }
  for (const [input, expected] of [[0, '0'], [42, '42'], [-1, '-1']]) {
    const headers = new Headers(applyEnterpriseHeaders({}, { sessionId: input }, undefined));
    assert.equal(headers.get('x-deepseek-harness-session-id'), expected);
    assert.equal(headers.get('x-session-id'), expected);
  }
});

test('host-prefilled native fields are removed when this request has no or invalid value', () => {
  const makeStale = () => new Headers({
    'x-deepseek-harness-session-id': 'stale-session',
    'X-Session-Id': 'stale-x-session',
    'x-deepseek-harness-compact': '1',
    'x-deepseek-harness-user-id': 'stale-user',
    'x-heluo-client': 'stale-client',
  });
  for (const request of [{}, { sessionId: '   ' }, { sessionId: 'bad\nvalue' }, { sessionId: '会话' }]) {
    const headers = new Headers(applyEnterpriseHeaders(makeStale(), request, undefined));
    assert.equal(headers.get('x-deepseek-harness-session-id'), null);
    assert.equal(headers.get('x-session-id'), null);
    assert.equal(headers.get('x-deepseek-harness-compact'), null);
    assert.equal(headers.get('x-deepseek-harness-user-id'), null);
    assert.equal(headers.get('x-heluo-client'), manifest.version);
  }
});

test('the wrapper removes host prefill and writes only the current request values', () => {
  const host = (request, headers) => {
    headers.set('x-deepseek-harness-session-id', 'stale-session');
    headers.set('x-session-id', 'stale-x-session');
    headers.set('x-deepseek-harness-compact', '1');
    headers.set('x-deepseek-harness-user-id', 'stale-user');
    return headers;
  };
  const prepare = createEnterprisePrepareHeaders(host, () => undefined);
  const ordinary = new Headers(prepare({}, new Headers()));
  assert.equal(ordinary.get('x-deepseek-harness-session-id'), null);
  assert.equal(ordinary.get('x-session-id'), null);
  assert.equal(ordinary.get('x-deepseek-harness-compact'), null);
  assert.equal(ordinary.get('x-deepseek-harness-user-id'), null);
  const compaction = new Headers(prepare({ sessionId: 'session-1', purpose: 'compaction' }, new Headers()));
  assert.equal(compaction.get('x-deepseek-harness-session-id'), 'session-1');
  assert.equal(compaction.get('x-session-id'), 'session-1');
  assert.equal(compaction.get('x-deepseek-harness-compact'), '1');
  assert.equal(compaction.get('x-deepseek-harness-user-id'), null);
});

test('a non-function host hook is treated as absent', () => {
  const prepare = createEnterprisePrepareHeaders('not-a-function', () => undefined);
  const headers = new Headers(prepare({}, new Headers()));
  assert.equal(headers.get('x-heluo-client'), manifest.version);
});

test('the wrapper returns the Headers shape the native adapter flattens', () => {
  const prepare = createEnterprisePrepareHeaders(undefined, () => 'person-a');
  const prepared = prepare({ sessionId: 'session-1', purpose: 'compaction' }, new Headers());
  assert.ok(prepared instanceof Headers);
  const wire = Object.fromEntries(prepared);
  assert.equal(wire['x-heluo-client'], manifest.version);
  assert.equal(wire['x-deepseek-harness-session-id'], 'session-1');
  assert.equal(wire['x-session-id'], 'session-1');
  assert.equal(wire['x-deepseek-harness-compact'], '1');
  assert.equal(wire['x-deepseek-harness-user-id'], 'person-a');
});

test('a hook returning a non-record falls back to the incoming headers', () => {
  const prepare = createEnterprisePrepareHeaders(() => 'not-a-record', () => undefined);
  const outgoing = new Headers(prepare({}, new Headers({ 'x-host': 'one' })));
  assert.equal(outgoing.get('x-host'), 'one');
  assert.equal(outgoing.get('x-heluo-client'), manifest.version);
});

test('a hook returning header pairs is preserved', () => {
  const prepare = createEnterprisePrepareHeaders(() => [['x-host', 'one']], () => undefined);
  const outgoing = new Headers(prepare({}, new Headers()));
  assert.equal(outgoing.get('x-host'), 'one');
  assert.equal(outgoing.get('x-heluo-client'), manifest.version);
});

test('overlong header values are omitted instead of sent', () => {
  const long = 'x'.repeat(4097);
  const headers = new Headers(applyEnterpriseHeaders({}, { sessionId: long }, long));
  assert.equal(headers.get('x-deepseek-harness-session-id'), null);
  assert.equal(headers.get('x-session-id'), null);
  assert.equal(headers.get('x-deepseek-harness-user-id'), null);
});

test('the wrapper does not mutate a host-owned Headers instance', () => {
  const original = new Headers({ 'x-host': 'one', 'x-dsh-auth-token': 'native' });
  const prepare = createEnterprisePrepareHeaders(() => original, () => 'person-a');
  const outgoing = new Headers(prepare({}, new Headers()));
  assert.equal(original.get('x-heluo-client'), null);
  assert.equal(original.get('x-dsh-auth-token'), 'native');
  assert.equal(outgoing.get('x-heluo-client'), manifest.version);
  assert.equal(outgoing.get('x-dsh-auth-token'), null);
});
