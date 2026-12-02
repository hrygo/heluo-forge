import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, sep } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { startMockOidc } from '../packages/forge-iam/test/support/mock-oidc.mjs';
import { buildEmployeePackage } from '../scripts/build-employee-package.mjs';
import { recordedStoreDirectory } from '../scripts/init-enterprise-plugin.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { parsePatchLayer } from '../scripts/lib/bundle-rules.mjs';
import { IAM_CLIENT_BOOTSTRAP_INSTALLER } from '../scripts/lib/iam-client-bootstrap-artifact.mjs';
import { buildConfig, verifyDiscovery } from '../scripts/lib/private-bundle.mjs';
import { enterpriseSourceRepo, temp } from './support/employee-package-fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'scripts', 'probe', 'run-bundle-install-rehearsal.mjs');
const dsh = process.env.DSH_BIN ?? 'dsh';
const dshReady = spawnSync(dsh, ['--version'], { encoding: 'utf8' }).status === 0;
const enabled = process.env.DSH_INSTALL_REHEARSAL !== '0';
const skip = dshReady && enabled ? false : `needs ${dsh} on PATH and npm (or DSH_INSTALL_REHEARSAL=0)`;
// Installation layout (desktop ASAR or Node CLI) and runtime profile are
// independent. Exercise both built-in profiles for whichever host was selected.
const profiles = process.env.DSH_HOST_PROBE_PROFILE ? [process.env.DSH_HOST_PROBE_PROFILE] : ['sdk', 'web'];
const compactionTargets = new Map([
  ['sdk', ['root']],
  ['web', ['standard', 'ptc', 'minimal', 'cordis'].map(id => `preset/${id}`)],
]);

test('rehearsal evidence does not claim production storage verification', () => {
  const source = readFileSync(script, 'utf8');
  assert.match(source, /storage: 'synthetic fixture; production storage not verified'/u);
});

test('rehearsal composition checks retain brand and skills and reject missing or duplicate members', () => {
  const source = readFileSync(script, 'utf8');
  const start = source.indexOf('    record(\n      `${label}-patch-mounts-base-and-overlay`');
  const end = source.indexOf('    const phases = [];', start);
  assert.ok(start >= 0 && end > start, 'the actual rehearsal composition checks must be located');
  const checks = source.slice(start, end);
  const base = parsePatchLayer(readFileSync(join(here, '..', 'packages', 'forge-enterprise', 'cordis.patch.yml'), 'utf8'));
  const engineering = parsePatchLayer(readFileSync(join(here, '..', 'packages', 'forge-engineering', 'cordis.patch.yml'), 'utf8'));
  const manager = parsePatchLayer(readFileSync(join(here, '..', 'packages', 'forge-skills-manager', 'cordis.patch.yml'), 'utf8'));
  const merged = [...new Map([...base.inserted, ...engineering.inserted, ...manager.inserted].map((row) => [row.id, row])).values()];
  const evaluate = (baseRows, rows) => {
    const results = [];
    runInNewContext(checks, {
      label: 'test', patch: { inserted: rows }, resolved: rows,
      enterprisePatch: { inserted: baseRows }, engineeringPatch: engineering, skillsManagerPatch: manager,
      record: (id, ok) => results.push(ok),
    });
    return results;
  };
  assert.deepEqual(evaluate(base.inserted, merged), [true, true]);
  assert.deepEqual(evaluate(base.inserted.filter((row) => row.id !== 'heluo-brand'), merged.filter((row) => row.id !== 'heluo-brand')), [false, false]);
  assert.deepEqual(evaluate(base.inserted.filter((row) => row.id !== 'heluo-compaction-defaults'), merged.filter((row) => row.id !== 'heluo-compaction-defaults')), [false, false]);
  assert.equal(evaluate(base.inserted, merged.filter((row) => row.id !== 'heluo-skills-manager'))[0], false);
  assert.equal(evaluate([...base.inserted, ...manager.inserted], merged)[1], false, 'manager must not re-enter enterprise patch');
  assert.equal(evaluate(base.inserted, [...merged.slice(0, -1), merged[0]])[0], false);
  assert.equal(evaluate([...base.inserted, engineering.inserted.find((row) => row.id === 'heluo-gitee')], merged)[1], false);
  assert.equal(evaluate(base.inserted, merged.slice(0, -1))[0], false);
});

for (const profile of profiles) {
  test(`the bundle install/upgrade/uninstall/rollback rehearsal passes (${profile})`, { skip, timeout: 300_000 }, () => {
    const output = execFileSync(process.execPath, [script], {
      encoding: 'utf8', timeout: 240_000, env: { ...process.env, DSH_HOST_PROBE_PROFILE: profile },
    });
    assert.match(output, /install-v1-with-patch-and-workspace-intact/);
    assert.match(output, /installed-patch-disables-official-rows/);
    assert.match(output, /installed-final-tarball-closure/);
    assert.match(output, /installed-iam-client-secret-provision/);
    for (const target of compactionTargets.get(profile) ?? ['\\S+']) {
      assert.match(output, new RegExp(`^ok +installed-compaction-defaults-can-be-disabled/${target}$`, 'mu'));
      assert.match(output, new RegExp(`^ok +installed-invalid-compaction-defaults-leave-the-host-budget/${target}$`, 'mu'));
    }
    // 底座五行 + 研发独占四行 + 独立管理器一行。
    assert.match(output, /install-patch-mounts-base-and-overlay/);
    assert.match(output, /install-real-loader-instantiates-members/);
    assert.match(output, /installed-skill-candidate-shape/);
    assert.match(output, /installed-skill-get-by-candidate/);
    assert.match(output, /installed-patch-independent-manager-and-policy-union/);
    assert.match(output, /install-independent-skills-manager-shares-iam-host/);
    assert.match(output, /install-loader-unload-clears-skill-providers/);
    assert.match(output, /legacy-sdd-member-retired/);
    assert.match(output, /upgrade-real-loader-instantiates-members/);
    assert.match(output, /rollback-real-loader-instantiates-members/);
    assert.match(output, /rollback-loader-unload-clears-registrations/);
    assert.match(output, /install-services-queryable/);
    assert.match(output, /rollback-services-queryable/);
    assert.match(output, /rollback-to-0\.1\.0-keeps-composition-and-workspace/);
    assert.match(output, /uninstall-removes-packages-and-keeps-workspace/);
    assert.match(output, /repository-working-tree-untouched/);
    assert.match(output, /\d+\/\d+ steps ok/);
    assert.doesNotMatch(output, /^FAIL /mu);
  });
}

async function waitForValue(read, label, timeout = 15_000) {
  const deadline = performance.now() + timeout;
  do {
    const value = read();
    if (value) return value;
    await delay(50);
  } while (performance.now() < deadline);
  assert.fail(label);
}

test('unified enterprise TGZ signs in and renews by itself in an empty DSH web profile', {
  skip: !['darwin', 'linux'].includes(process.platform) || skip,
  timeout: 60_000,
}, async (t) => {
  const work = temp(t, 'forge-employee-web-rehearsal-');
  const tag = 'v0.1.0';
  const root = enterpriseSourceRepo(t, tag);
  const secret = 'synthetic-standalone-client-credential';
  const method = 'client_secret_post';
  const mock = await startMockOidc({ clientAuthMethod: method, clientSecret: secret, accessTtl: 12 });
  let child;
  try {
    const config = buildConfig(Object.entries({
      HELUO_IAM_AUTH_MODE: 'confidential',
      HELUO_IAM_DISCOVERY_URL: `${mock.issuer}/.well-known/openid-configuration`,
      HELUO_IAM_BOOTSTRAP_ISSUER: mock.issuer,
      HELUO_IAM_BOOTSTRAP_TOKEN_ENDPOINT: `${mock.issuer}/token`,
      HELUO_IAM_CLIENT_ID: mock.clientId,
      HELUO_IAM_CLIENT_AUTH_METHOD: method,
      HELUO_IAM_CLIENT_SECRET_REF: 'fixture-web',
      HELUO_IAM_CLIENT_SECRET: secret,
      HELUO_IAM_ALLOW_INSECURE_HTTP: 'true',
      HELUO_IAM_CALLBACK_ADDRESS: '127.0.0.1',
    }).map(([key, value]) => ({ key, value })));
    const result = buildEmployeePackage({
      tag, config, repoRoot: root, output: join(work, 'employee'), license: 'UNLICENSED', allowDirty: true,
      embedClientSecretInPlugin: true, discovery: await verifyDiscovery(config.iam),
    });
    const tarball = join(result.output, result.packages.find((entry) => entry.role === 'enterprise').file);
    const home = join(work, 'private-home');
    mkdirSync(home, { mode: 0o700 });
    const privateTarball = join(home, 'enterprise.tgz');
    copyFileSync(tarball, privateTarball);
    const installer = readBundleEntries(tarball, { withContent: true }).find(entry => entry.path === IAM_CLIENT_BOOTSTRAP_INSTALLER);
    const dshHome = join(home, 'dsh');
    const env = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP'].flatMap((key) =>
      process.env[key] === undefined ? [] : [[key, process.env[key]]]));
    Object.assign(env, { HOME: home, USERPROFILE: home, DSH_HOME: dshHome, DSH_TELEMETRY_MODE: 'DISABLED', CI: 'true',
      XDG_CACHE_HOME: join(home, 'cache'), XDG_DATA_HOME: join(home, 'data'), XDG_CONFIG_HOME: join(home, 'config'),
      PNPM_CONFIG_STORE_DIR: join(home, 'pnpm-store'), PNPM_CONFIG_CACHE_DIR: join(home, 'pnpm-cache'),
      PNPM_CONFIG_VIRTUAL_STORE_TYPE: 'project', TMPDIR: join(home, 'tmp') });
    const options = { cwd: work, env };
    assert.ok(installer, 'the single TGZ must carry its guarded install entry');
    execFileSync(process.execPath, ['--input-type=module', '-', 'install', home, privateTarball], {
      ...options, input: installer.content, timeout: 30_000, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const profile = join(dshHome, 'profiles', 'web');
    const store = recordedStoreDirectory(profile);
    assert.ok(store?.startsWith(`${realpathSync(join(home, 'pnpm-store'))}${sep}`), 'pnpm used the protected content store');

    const reservation = createServer().listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const { port } = reservation.address();
    await new Promise((resolve) => reservation.close(resolve));
    const origin = `http://127.0.0.1:${port}`;
    child = spawn(dsh, ['--profile', 'web', '--host', '127.0.0.1', '--port', String(port), '--no-open'],
      { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (data) => { output = (output + data).slice(-32_000); });
    }
    const [, session] = await waitForValue(() => {
      assert.equal(child.exitCode, null, 'DSH web profile exited before boot');
      return output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=([a-zA-Z0-9_%-]+)/u);
    }, 'DSH web did not start');
    const launch = await fetch(`${origin}/?token=${session}`, { redirect: 'manual', signal: AbortSignal.timeout(4_000) });
    const headers = { Authorization: `Bearer ${session}`, Cookie: launch.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ') };
    const api = async (path, post = false) => {
      const response = await fetch(`${origin}/api/forge-iam/${path}`, {
        method: post ? 'POST' : 'GET',
        headers: post ? { ...headers, 'content-type': 'application/json', 'x-forge-iam-request': '1' } : headers,
        body: post ? '{}' : undefined, signal: AbortSignal.timeout(4_000),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    assert.equal((await api('session')).signedIn, false);
    const authorization = new URL((await api('sign-in', true)).authorizationUrl);
    assert.equal(authorization.origin, mock.issuer);
    assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(authorization.searchParams.has('client_secret'), false);
    const redirect = await fetch(authorization, { redirect: 'manual', signal: AbortSignal.timeout(4_000) });
    assert.equal(redirect.status, 302);
    const callback = new URL(redirect.headers.get('location'));
    assert.equal(callback.hostname, '127.0.0.1');
    await fetch(callback, { redirect: 'manual', signal: AbortSignal.timeout(4_000) });
    assert.equal((await api('session')).signedIn, true);
    const diagnostics = join(dshHome, 'logs', 'forge-iam-session-renewal.jsonl');
    const log = await waitForValue(() => {
      const content = readFileSync(diagnostics, 'utf8');
      return content.includes('"refresh-committed"') && content;
    }, 'DSH did not commit the first scheduled renewal');
    assert.ok(mock.counts.refresh > 0);
    assert.equal((await api('session')).signedIn, true);
    assert.equal(log.includes(secret) || output.includes(secret), false);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'exit');
      child.kill('SIGTERM');
      if (!(await Promise.race([closed.then(() => true), delay(2_000, false)]))) {
        child.kill('SIGKILL');
        await closed;
      }
    }
    await mock.close();
  }
});
