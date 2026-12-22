import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyTeamflowHeadlessBlock,
  createTeamflowHandler,
  createTeamflowService,
  hasTeamflowHeadlessBlock,
  PROFILE_PATCH_FILE,
  registerTeamflowRoute,
  TEAMFLOW_API_PREFIX,
  TEAMFLOW_AUTO_INSTALL_DELAY_MS,
  TEAMFLOW_INSTALL_STATE_FILE,
  TEAMFLOW_PACKAGE,
  TEAMFLOW_RANGE,
  TEAMFLOW_UI_ESCAPE_ENV,
  teamflowStatus,
  versionSatisfiesRange,
} from '../src/teamflow.mjs';
import { apply, name } from '../src/index.mjs';

const capture = (values) => (value) => values.push(value);
const tempProfile = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-teamflow-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const readStored = (dir) => JSON.parse(readFileSync(join(dir, TEAMFLOW_INSTALL_STATE_FILE), 'utf8'));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const versionParts = (value) => value.split('-')[0].split('.').map(Number);
const compare = (left, right) => {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return left === right ? 0 : (left < right ? -1 : 1);
};
const satisfiesConstraint = (version, constraint) => {
  const [range, upper] = constraint.trim().split(/\s+/u);
  if (!versionSatisfiesRange(version, range)) return false;
  if (upper?.startsWith('<')) return compare(version, upper.slice(1)) < 0;
  return upper === undefined;
};

/** 模拟宿主 PluginManager 的版本选择、拒绝、安装与回执，而不是复制服务循环。 */
const REGISTRY_WITH_CREDENTIALS = ['https://user:secret', 'registry.corp.example/npm/'].join('@');

function fakeHost({
  versions = ['0.3.5', '0.3.7', '0.4.0'],
  incompatible = [],
  installed = null,
  registry = REGISTRY_WITH_CREDENTIALS,
  inspectError = null,
  installError = null,
  metadata = {},
  application = 'applied',
  versionByRequest = {},
} = {}) {
  const calls = { inspect: [], install: [] };
  const state = { installed };
  const host = {
    calls,
    state,
    async listBundles() {
      return state.installed === null ? [] : [{ name: TEAMFLOW_PACKAGE, installed: true, enabled: true, ...state.installed }];
    },
    async inspect(spec) {
      calls.inspect.push(spec);
      const injected = typeof inspectError === 'function' ? inspectError(spec) : inspectError;
      if (injected !== null && injected !== undefined) throw injected;
      const at = spec.lastIndexOf('@');
      const name = spec.slice(0, at);
      const constraint = spec.slice(at + 1);
      const candidates = versions.filter((candidate) => satisfiesConstraint(candidate, constraint)).sort(compare);
      const version = candidates.at(-1);
      if (name !== TEAMFLOW_PACKAGE || version === undefined) {
        return { status: 'refused', problem: 'not-found', reason: 'No matching version found' };
      }
      return {
        status: 'accepted',
        name,
        version: versionByRequest[version] ?? version,
        bundle: true,
        registry,
        ...(metadata[version] ?? {}),
      };
    },
    async installBundle(spec, options) {
      calls.install.push({ spec, options });
      const injected = typeof installError === 'function' ? installError(spec) : installError;
      if (injected !== null && injected !== undefined) throw injected;
      const version = versionByRequest[spec.slice(spec.lastIndexOf('@') + 1)] ?? spec.slice(spec.lastIndexOf('@') + 1);
      if (incompatible.includes(version)) {
        return { application: 'failed', error: { code: 'incompatible-version', message: 'requires another host' } };
      }
      state.installed = { version };
      return { application };
    },
  };
  return host;
}

const fixedClock = (iso = '2026-12-16T08:00:00.000Z') => () => new Date(iso);

test('versionSatisfiesRange handles caret, comparator narrowing and prereleases', () => {
  assert.equal(versionSatisfiesRange('0.3.5', '^0.3.5'), true);
  assert.equal(versionSatisfiesRange('0.3.7', '^0.3.5'), true);
  assert.equal(versionSatisfiesRange('0.3.7', '^0.3.5 <0.3.7'), false);
  assert.equal(versionSatisfiesRange('0.3.5', '^0.3.5 <0.3.7'), true);
  assert.equal(versionSatisfiesRange('0.4.0', '^0.3.5'), false);
  assert.equal(versionSatisfiesRange('0.3.7', '^0.3.5 || ^0.4.0'), true);
  assert.equal(versionSatisfiesRange('0.4.0', '^0.3.5 || ^0.4.0'), true);
  assert.equal(versionSatisfiesRange('0.3.7-alpha.1', '^0.3.5'), false);
  assert.equal(versionSatisfiesRange('0.3.7', 'not-a-range'), false);
  assert.equal(versionSatisfiesRange('not-a-version', '^0.3.5'), false);
});

test('teamflowStatus reports only confirmed host state and never treats unknown as missing', async () => {
  const dir = tempProfile(test);
  assert.equal((await teamflowStatus({ profileDir: dir })).status, 'unknown');
  assert.equal((await teamflowStatus({ pluginManager: {}, profileDir: dir })).error.code, 'manager-unavailable');
  const broken = { listBundles: async () => { throw new Error('IPC disconnected'); } };
  assert.equal((await teamflowStatus({ pluginManager: broken, profileDir: dir })).status, 'unknown');

  const missing = await teamflowStatus({ pluginManager: { listBundles: async () => [] }, profileDir: dir });
  assert.equal(missing.status, 'not-installed');
  assert.equal(missing.ok, false);
  assert.equal(missing.package, TEAMFLOW_PACKAGE);
  assert.equal(missing.range, TEAMFLOW_RANGE);

  const manager = (info) => ({ listBundles: async () => [info] });
  assert.equal((await teamflowStatus({ pluginManager: manager({ name: TEAMFLOW_PACKAGE, installed: true, enabled: true, version: '0.3.7' }), profileDir: dir })).status, 'installed');
  assert.equal((await teamflowStatus({ pluginManager: manager({ name: TEAMFLOW_PACKAGE, installed: true, enabled: false, version: '0.3.7' }), profileDir: dir })).status, 'disabled');
  assert.equal((await teamflowStatus({ pluginManager: manager({ name: TEAMFLOW_PACKAGE, installed: true, enabled: true, version: '0.4.0' }), profileDir: dir })).status, 'incompatible');
  assert.equal((await teamflowStatus({ pluginManager: manager({ name: TEAMFLOW_PACKAGE, installed: false, enabled: false }), profileDir: dir })).status, 'not-installed');
});

test('teamflow install resolves the highest compatible in-range version and records safe state', async (t) => {
  const dir = tempProfile(t);
  const host = fakeHost();
  const service = createTeamflowService({
    resolvePluginManager: () => host,
    resolveProfileDir: () => dir,
    now: fixedClock(),
  });
  assert.equal((await service.status()).status, 'not-installed');
  const result = await service.install();
  assert.equal(result.ok, true);
  assert.equal(result.status, 'installed');
  assert.equal(result.installedVersion, '0.3.7');
  assert.equal(result.resolvedVersion, '0.3.7');
  assert.equal(result.registry, 'https://registry.corp.example/npm/');
  assert.equal(result.restartRequired, true, 'fresh install writes Headless profile patch block and requests restart');
  assert.equal(result.restartReason, 'headless-patch-updated');
  assert.equal(hasTeamflowHeadlessBlock(readFileSync(join(dir, PROFILE_PATCH_FILE), 'utf8')), true);
  assert.deepEqual(host.calls.inspect, [`${TEAMFLOW_PACKAGE}@${TEAMFLOW_RANGE}`]);
  assert.equal(host.calls.install.length, 1);
  assert.equal(host.calls.install[0].spec, `${TEAMFLOW_PACKAGE}@0.3.7`);
  assert.equal(host.calls.install[0].options.saveExact, true);
  assert.deepEqual(host.calls.install[0].options.expected, { name: TEAMFLOW_PACKAGE, version: '0.3.7' });
  assert.equal(host.calls.install[0].options.registry, REGISTRY_WITH_CREDENTIALS);
  const stored = readStored(dir);
  assert.equal(stored.schema, 1);
  assert.equal(stored.package, TEAMFLOW_PACKAGE);
  assert.equal(stored.range, TEAMFLOW_RANGE);
  assert.equal(stored.source, 'npm');
  assert.equal(stored.status, 'installed');
  assert.equal(stored.installedVersion, '0.3.7');
  assert.equal(stored.resolvedVersion, '0.3.7');
  assert.equal(stored.registry, 'https://registry.corp.example/npm/');
  assert.equal(stored.error, null);
  assert.equal(stored.updatedAt, '2026-12-16T08:00:00.000Z');
  assert.doesNotMatch(readFileSync(join(dir, TEAMFLOW_INSTALL_STATE_FILE), 'utf8'), /secret|user/u);
  assert.equal((await service.status()).status, 'installed');

  const already = await service.install();
  assert.equal(already.status, 'installed');
  assert.equal(host.calls.install.length, 1, '已安装满足范围时不重新安装');
});

test('teamflow install lowers the ceiling after host-reported incompatibility', async (t) => {
  const dir = tempProfile(t);
  const host = fakeHost({ incompatible: ['0.3.7'] });
  const service = createTeamflowService({
    resolvePluginManager: () => host,
    resolveProfileDir: () => dir,
    now: fixedClock(),
  });
  const result = await service.install();
  assert.equal(result.ok, true);
  assert.equal(result.status, 'installed');
  assert.equal(result.installedVersion, '0.3.5');
  assert.deepEqual(host.calls.inspect, [
    `${TEAMFLOW_PACKAGE}@^0.3.5`,
    `${TEAMFLOW_PACKAGE}@^0.3.5 <0.3.7`,
  ]);
  assert.deepEqual(host.calls.install.map((call) => call.spec), [
    `${TEAMFLOW_PACKAGE}@0.3.7`,
    `${TEAMFLOW_PACKAGE}@0.3.5`,
  ]);
  assert.equal(readStored(dir).installedVersion, '0.3.5');
});

test('teamflow install never installs an out-of-range version or stacks candidates above it', async (t) => {
  const dir = tempProfile(t);
  const host = fakeHost({ versions: ['0.4.0', '0.4.1'] });
  const service = createTeamflowService({
    resolvePluginManager: () => host,
    resolveProfileDir: () => dir,
    now: fixedClock(),
  });
  const result = await service.install();
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'no-matching-version');
  assert.equal(host.calls.install.length, 0);
  assert.ok(host.calls.inspect.every((spec) => spec.startsWith(`${TEAMFLOW_PACKAGE}@^0.3.5`)));
  assert.equal(readStored(dir).status, 'failed');
  assert.equal((await service.status()).status, 'failed');

  const onlyNew = fakeHost({ versions: ['0.4.0'] });
  const nextDir = tempProfile(t);
  const second = createTeamflowService({
    resolvePluginManager: () => onlyNew,
    resolveProfileDir: () => nextDir,
    now: fixedClock(),
  });
  const failed = await second.install();
  assert.equal(failed.error.code, 'no-matching-version');
  assert.equal(onlyNew.calls.install.length, 0);
});

test('teamflow failures are visible, retryable and recoverable through the same entry', async (t) => {
  const dir = tempProfile(t);
  let mode = 'offline';
  const host = fakeHost({
    inspectError: () => {
      if (mode === 'offline') return new Error('connect ECONNREFUSED registry.corp.example');
      return null;
    },
  });
  const service = createTeamflowService({
    resolvePluginManager: () => host,
    resolveProfileDir: () => dir,
    now: fixedClock(),
  });
  const failed = await service.install();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, 'registry-unavailable');
  assert.equal(failed.error.retryable, true);
  const stored = readStored(dir);
  assert.equal(stored.status, 'failed');
  assert.equal(stored.source, 'npm');
  assert.equal(stored.error.code, 'registry-unavailable');
  const status = await service.status();
  assert.equal(status.ok, false);
  assert.equal(status.status, 'failed');
  assert.equal(status.error.code, 'registry-unavailable');
  assert.equal(status.retryable, true);

  mode = 'online';
  const recovered = await service.install();
  assert.equal(recovered.status, 'installed');
  assert.equal(recovered.ok, true);
  assert.equal(readStored(dir).status, 'installed');
  assert.equal(readStored(dir).error, null);
});

test('teamflow install maps validation and compatibility refusals without calling install', async (t) => {
  const cases = [
    [{ problem: 'network', reason: 'request timed out' }, 'registry-unavailable'],
    [{ problem: 'not-found', reason: 'package absent' }, 'no-matching-version'],
    [{ problem: 'not-a-bundle', reason: 'no dsh bundle' }, 'invalid-package'],
  ];
  for (const [refusal, expected] of cases) {
    const dir = tempProfile(t);
    const service = createTeamflowService({
      resolveProfileDir: () => dir,
      resolvePluginManager: () => ({
        listBundles: async () => [],
        inspect: async () => ({ status: 'refused', ...refusal }),
        installBundle: async () => assert.fail('refused inspect must not install'),
      }),
      now: fixedClock(),
    });
    const result = await service.install();
    assert.equal(result.status, 'failed', JSON.stringify(refusal));
    assert.equal(result.error.code, expected);
    assert.equal(result.error.retryable, true);
    assert.equal(readStored(dir).error.code, expected);
  }
  const dir = tempProfile(t);
  let installs = 0;
  const service = createTeamflowService({
    resolveProfileDir: () => dir,
    resolvePluginManager: () => ({
      listBundles: async () => [],
      inspect: async () => ({ status: 'accepted', name: TEAMFLOW_PACKAGE, version: '0.3.7', bundle: false }),
      installBundle: async () => { installs += 1; },
    }),
    now: fixedClock(),
  });
  const notBundle = await service.install();
  assert.equal(notBundle.error.code, 'invalid-package');
  assert.equal(installs, 0);
});

test('teamflow install keeps a single in-flight attempt, reports 409, and verifies the receipt', async (t) => {
  const dir = tempProfile(t);
  const started = deferred();
  const release = deferred();
  const host = fakeHost();
  const installBundle = host.installBundle.bind(host);
  host.installBundle = async (spec, options) => {
    started.resolve();
    await release.promise;
    return installBundle(spec, options);
  };
  const service = createTeamflowService({
    resolvePluginManager: () => host,
    resolveProfileDir: () => dir,
    now: fixedClock(),
  });
  const first = service.install();
  await started.promise;
  assert.equal(service.isInstalling(), true);
  assert.equal((await service.status()).status, 'installing');
  const second = await service.install();
  assert.equal(second.ok, false);
  assert.equal(second.status, 'installing');
  const response = { headers: {}, statusCode: 0, body: '', setHeader(key, value) { this.headers[key] = value; }, end(body) { this.body = body; } };
  await createTeamflowHandler(service)({ method: 'POST' }, response);
  assert.equal(response.statusCode, 409);
  assert.equal(JSON.parse(response.body).status, 'installing');
  release.resolve();
  const result = await first;
  assert.equal(result.status, 'installed');
  assert.equal(service.isInstalling(), false);
  assert.equal(host.calls.install.length, 1);
});

test('teamflow install returns restart-required when the host could not apply live', async (t) => {
  const dir = tempProfile(t);
  const host = fakeHost({ application: 'restart-required' });
  host.installBundle = (install => async (spec, options) => ({
    ...(await install(spec, options)),
    restartReason: 'no-hmr',
  }))(host.installBundle.bind(host));
  const service = createTeamflowService({
    resolvePluginManager: () => host,
    resolveProfileDir: () => dir,
    now: fixedClock(),
  });
  const result = await service.install();
  assert.equal(result.status, 'installed');
  assert.equal(result.ok, true);
  assert.equal(result.restartRequired, true);
  assert.equal(result.restartReason, 'no-hmr');
});

test('teamflow install fails verification when the host does not observe the new bundle', async (t) => {
  const dir = tempProfile(t);
  const service = createTeamflowService({
    resolveProfileDir: () => dir,
    resolvePluginManager: () => ({
      listBundles: async () => [],
      inspect: async () => ({ status: 'accepted', name: TEAMFLOW_PACKAGE, version: '0.3.7', bundle: true }),
      installBundle: async () => ({ application: 'applied' }),
    }),
    now: fixedClock(),
  });
  const result = await service.install();
  assert.equal(result.status, 'failed');
  assert.equal(result.error.code, 'verification-failed');
  assert.equal(result.resolvedVersion, '0.3.7');
  assert.equal(readStored(dir).status, 'failed');
});

test('teamflow HTTP handler is same-origin GET/POST only and ignores caller-supplied package fields', async () => {
  const calls = [];
  const service = {
    status: async () => ({ ok: false, status: 'not-installed', package: TEAMFLOW_PACKAGE }),
    install: async () => {
      calls.push('install');
      return { ok: true, status: 'installed', package: TEAMFLOW_PACKAGE, installedVersion: '0.3.7' };
    },
  };
  const handler = createTeamflowHandler(service);
  const response = () => ({
    headers: {},
    statusCode: 0,
    body: '',
    setHeader(key, value) { this.headers[key] = value; },
    end(body) { this.body = body; },
  });
  const get = response();
  await handler({ method: 'GET' }, get);
  assert.equal(get.statusCode, 200);
  assert.equal(get.headers['cache-control'], 'no-store');
  assert.equal(JSON.parse(get.body).status, 'not-installed');

  const post = response();
  await handler({ method: 'POST', body: { package: 'evil-package', version: '9.9.9' } }, post);
  assert.equal(post.statusCode, 200);
  assert.deepEqual(calls, ['install']);
  assert.equal(JSON.parse(post.body).installedVersion, '0.3.7');

  const put = response();
  await handler({ method: 'PUT' }, put);
  assert.equal(put.statusCode, 405);
  assert.equal(put.headers.allow, 'GET, POST');
  assert.equal(JSON.parse(put.body).status, 'method-not-allowed');

  const broken = createTeamflowHandler({ status: async () => { throw new Error('state corrupt'); }, install: async () => ({}) });
  const internal = response();
  await broken({ method: 'GET' }, internal);
  assert.equal(internal.statusCode, 500);
  assert.equal(JSON.parse(internal.body).status, 'unknown');
});

test('registerTeamflowRoute mounts a prefix once and disposes it with the context', () => {
  const registrations = [];
  const disposed = [];
  let releaseHeader;
  const host = {
    get(service) {
      if (service === 'pluginManager') return { listBundles: async () => [] };
      if (service === 'profileContext') return { dir: '/nonexistent-profile' };
      if (service === 'webServer') return {
        register(options) {
          registrations.push(options);
          return () => disposed.push(options);
        },
      };
      return undefined;
    },
    inject: (deps, callback) => { releaseHeader = { deps, callback }; },
  };
  const handle = registerTeamflowRoute(host);
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0].kind, 'prefix');
  assert.equal(registrations[0].path, TEAMFLOW_API_PREFIX);
  assert.equal(typeof registrations[0].handler, 'function');
  releaseHeader.callback(host);
  assert.equal(registrations.length, 1, '服务重复就绪时不能重复挂载');
  handle.dispose();
  handle.dispose();
  assert.deepEqual(disposed, [registrations[0]]);

  assert.doesNotThrow(() => {
    const late = { get: (service) => (service === 'webServer' ? host.get('webServer') : undefined) };
    const mounted = registerTeamflowRoute(late);
    assert.equal(registrations.length, 2);
    mounted.dispose();
  });
  assert.equal(name, 'forge-engineering');
  const noop = apply({ get: () => undefined });
  assert.equal(typeof noop.dispose, 'function');
  noop.dispose();
  const silent = registerTeamflowRoute({});
  assert.equal(typeof silent.service.install, 'function');
  silent.dispose();

  // 复现真实 Cordis 宿主行为：未声明 inject 时直接读取 ctx.pluginManager / ctx.profileContext 会抛错
  const strictCordis = {
    get: () => undefined,
    inject: () => {},
    effect: () => {},
    get pluginManager() { throw new Error('cannot get property "pluginManager" without inject'); },
    get profileContext() { throw new Error('cannot get property "profileContext" without inject'); },
    get webServer() { throw new Error('cannot get property "webServer" without inject'); },
  };
  assert.doesNotThrow(() => {
    const guarded = registerTeamflowRoute(strictCordis);
    guarded.dispose();
  });
});

test('teamflow status keeps restart-required until a new process started the bundle or HMR applied it', async (t) => {
  const installed = { name: TEAMFLOW_PACKAGE, installed: true, enabled: true, version: '0.3.7' };
  const manager = { listBundles: async () => [installed] };
  const fresh = tempProfile(t);
  assert.equal((await teamflowStatus({
    pluginManager: manager, profileDir: fresh, startedBundles: ['other-bundle'],
  })).restartRequired, true, 'installed on disk but not started by this process');
  assert.equal((await teamflowStatus({
    pluginManager: manager, profileDir: fresh, startedBundles: [TEAMFLOW_PACKAGE],
  })).restartRequired, false, 'the restarted process started the bundle');

  const coldDir = tempProfile(t);
  const coldHost = fakeHost({ application: 'restart-required' });
  const cold = createTeamflowService({
    resolvePluginManager: () => coldHost,
    resolveProfileDir: () => coldDir,
    resolveStartedBundles: () => ['other-bundle'],
    now: fixedClock(),
  });
  const coldResult = await cold.install();
  assert.equal(coldResult.restartRequired, true);
  assert.equal((await cold.status()).restartRequired, true, 'polling after install still asks for the restart');
  assert.equal(readStored(coldDir).restartRequired, true);
  const restarted = await teamflowStatus({
    pluginManager: coldHost, profileDir: coldDir, startedBundles: [TEAMFLOW_PACKAGE],
  });
  assert.equal(restarted.status, 'installed');
  assert.equal(restarted.restartRequired, false);

  const hotDir = tempProfile(t);
  writeFileSync(join(hotDir, PROFILE_PATCH_FILE), applyTeamflowHeadlessBlock('').text, 'utf8');
  const hotHost = fakeHost({ application: 'applied' });
  const hot = createTeamflowService({
    resolvePluginManager: () => hotHost,
    resolveProfileDir: () => hotDir,
    resolveStartedBundles: () => ['other-bundle'],
    now: fixedClock(),
  });
  const hotResult = await hot.install();
  assert.equal(hotResult.restartRequired, false);
  assert.equal(readStored(hotDir).restartRequired, false);
  assert.equal((await hot.status()).restartRequired, false, 'HMR-applied install with existing Headless patch remains active without a restart');
});

test('teamflow install preserves registry-unavailable on network error after incompatibility and fails fast on out-of-range', async (t) => {
  const netDir = tempProfile(t);
  let inspectCount = 0;
  const netHost = fakeHost();
  const netService = createTeamflowService({
    resolvePluginManager: () => netHost,
    resolveProfileDir: () => netDir,
    now: fixedClock(),
    inspect: async () => {
      inspectCount += 1;
      if (inspectCount === 1) return { status: 'accepted', bundle: true, name: TEAMFLOW_PACKAGE, version: '0.3.7' };
      return { status: 'refused', problem: 'network', reason: 'ECONNRESET' };
    },
    installBundle: async () => ({ application: 'failed', error: { code: 'incompatible-version', message: 'requires newer dsh' } }),
  });
  const netResult = await netService.install();
  assert.equal(netResult.status, 'failed');
  assert.equal(netResult.error.code, 'registry-unavailable', '降级过程中断网不得被误报为 no-compatible-version');

  const outDir = tempProfile(t);
  let outInspects = 0;
  const outHost = fakeHost();
  const outService = createTeamflowService({
    resolvePluginManager: () => outHost,
    resolveProfileDir: () => outDir,
    now: fixedClock(),
    inspect: async () => {
      outInspects += 1;
      return { status: 'accepted', bundle: true, name: TEAMFLOW_PACKAGE, version: '0.4.0' };
    },
  });
  const outResult = await outService.install();
  assert.equal(outResult.status, 'failed');
  assert.equal(outResult.error.code, 'invalid-package');
  assert.equal(outInspects, 1, '源返回范围外版本时应直接快速失败，不得拼出更宽松的上界重试');
});

test('teamflow maybeAutoInstall runs once asynchronously only when pending state is recorded', async (t) => {
  const idleDir = tempProfile(t);
  const idleHost = fakeHost();
  const idleService = createTeamflowService({
    resolvePluginManager: () => idleHost,
    resolveProfileDir: () => idleDir,
    now: fixedClock(),
  });
  assert.deepEqual(await idleService.maybeAutoInstall(), { triggered: false, reason: 'not-pending' });
  assert.equal(idleHost.calls.inspect.length, 0, '无 pending 状态时启动阶段零网络开销');

  const pendingDir = tempProfile(t);
  writeFileSync(
    join(pendingDir, TEAMFLOW_INSTALL_STATE_FILE),
    `${JSON.stringify({ schema: 1, package: TEAMFLOW_PACKAGE, range: '^0.3.5', source: 'npm', status: 'pending', error: null, retryable: true }, null, 2)}\n`,
  );
  assert.equal(TEAMFLOW_AUTO_INSTALL_DELAY_MS, 4000, '默认延后 4s 避开首启渲染与 IAM 握手高峰');
  const pendingHost = fakeHost({ application: 'applied' });
  const mounted = registerTeamflowRoute({
    get: (key) => {
      if (key === 'pluginManager') return pendingHost;
      if (key === 'profileContext') return { dir: pendingDir, startedBundles: [] };
      return undefined;
    },
  }, { autoInstallDelayMs: 40 });
  // 延迟窗口内不得立即触发，避免与首启初始化抢占资源
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pendingHost.calls.inspect.length, 0);
  // 超过延迟窗口后自动完成一次安装
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(pendingHost.calls.inspect.length, 1);
  assert.equal(pendingHost.calls.install.length, 1);
  assert.equal(readStored(pendingDir).status, 'installed');
  assert.deepEqual(await mounted.service.maybeAutoInstall(), { triggered: false, reason: 'not-pending' });
  mounted.dispose();

  // 延迟窗口内 dispose 必须取消后台安装
  const cancelDir = tempProfile(t);
  writeFileSync(
    join(cancelDir, TEAMFLOW_INSTALL_STATE_FILE),
    `${JSON.stringify({ schema: 1, package: TEAMFLOW_PACKAGE, range: '^0.3.5', source: 'npm', status: 'pending', error: null, retryable: true }, null, 2)}\n`,
  );
  const cancelHost = fakeHost({ application: 'applied' });
  const cancelled = registerTeamflowRoute({
    get: (key) => {
      if (key === 'pluginManager') return cancelHost;
      if (key === 'profileContext') return { dir: cancelDir, startedBundles: [] };
      return undefined;
    },
  }, { autoInstallDelayMs: 30 });
  cancelled.dispose();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(cancelHost.calls.inspect.length, 0);
  assert.equal(readStored(cancelDir).status, 'pending');
});

test('teamflow checkUpdate, update, setAutoUpdate and maybeAutoUpdate manage upgrades safely', async (t) => {
  const dir = tempProfile(t);
  const host = fakeHost({
    versions: ['0.3.5', '0.3.7'],
    installed: { version: '0.3.5' },
  });
  const service = createTeamflowService({
    resolvePluginManager: () => host,
    resolveProfileDir: () => dir,
    now: fixedClock('2026-12-18T10:00:00.000Z'),
  });

  // 默认自动更新开启
  const initial = await service.status();
  assert.equal(initial.status, 'installed');
  assert.equal(initial.autoUpdate, true);
  assert.equal(initial.updateAvailable, false);

  // 检查更新发现新版本 0.3.7
  const checked = await service.checkUpdate();
  assert.equal(checked.ok, true);
  assert.equal(checked.checkStatus, 'update-available');
  assert.equal(checked.latestVersion, '0.3.7');
  assert.equal(checked.updateAvailable, true);
  assert.equal(checked.lastCheckedAt, '2026-12-18T10:00:00.000Z');
  assert.equal((await service.status()).updateAvailable, true);

  // 关闭自动更新后，maybeAutoUpdate 跳过
  const off = await service.setAutoUpdate(false);
  assert.equal(off.ok, true);
  assert.equal(off.autoUpdate, false);
  assert.equal(readStored(dir).autoUpdate, false);
  assert.deepEqual(await service.maybeAutoUpdate(), { triggered: false, reason: 'auto-update-disabled' });

  // 手动立即更新到 0.3.7，且保留 autoUpdate: false 偏好
  const updated = await service.update();
  assert.equal(updated.ok, true);
  assert.equal(updated.updateStatus, 'updated');
  assert.equal(updated.updatedFrom, '0.3.5');
  assert.equal(updated.installedVersion, '0.3.7');
  assert.equal(updated.updateAvailable, false);
  assert.equal(readStored(dir).autoUpdate, false, '更新后保留用户的自动更新开关状态');

  // 已是最新时再次检查返回 up-to-date
  const upToDate = await service.checkUpdate();
  assert.equal(upToDate.ok, true);
  assert.equal(upToDate.checkStatus, 'up-to-date');
  assert.equal(upToDate.updateAvailable, false);

  // 重新开启自动更新并模拟新版本 0.3.8
  await service.setAutoUpdate(true);
  const autoHost = fakeHost({
    versions: ['0.3.5', '0.3.7', '0.3.8'],
    installed: { version: '0.3.7' },
  });
  const autoService = createTeamflowService({
    resolvePluginManager: () => autoHost,
    resolveProfileDir: () => dir,
    now: fixedClock('2026-12-18T11:00:00.000Z'),
  });
  const autoRun = await autoService.maybeAutoUpdate();
  assert.equal(autoRun.triggered, true);
  assert.equal(autoRun.result.installedVersion, '0.3.8');
});

test('teamflow HTTP handler exposes check-update, update, and auto-update subroutes', async () => {
  const calls = [];
  const service = {
    status: async () => ({ ok: true, status: 'installed', autoUpdate: true }),
    install: async () => ({ ok: true, status: 'installed' }),
    checkUpdate: async () => {
      calls.push('check-update');
      return { ok: true, status: 'installed', checkStatus: 'update-available', latestVersion: '0.3.8', updateAvailable: true };
    },
    update: async () => {
      calls.push('update');
      return { ok: true, status: 'installed', installedVersion: '0.3.8', updateAvailable: false };
    },
    setAutoUpdate: async (enabled) => {
      calls.push(`auto-update:${enabled}`);
      return { ok: true, status: 'installed', autoUpdate: enabled };
    },
  };
  const handler = createTeamflowHandler(service);
  const response = () => ({
    headers: {},
    statusCode: 0,
    body: '',
    setHeader(key, value) { this.headers[key] = value; },
    end(body) { this.body = body; },
  });

  const checkRes = response();
  await handler({ method: 'POST', url: `${TEAMFLOW_API_PREFIX}/check-update` }, checkRes);
  assert.equal(checkRes.statusCode, 200);
  assert.equal(JSON.parse(checkRes.body).latestVersion, '0.3.8');

  const updateRes = response();
  await handler({ method: 'POST', url: `${TEAMFLOW_API_PREFIX}/update` }, updateRes);
  assert.equal(updateRes.statusCode, 200);
  assert.equal(JSON.parse(updateRes.body).installedVersion, '0.3.8');

  const autoRes = response();
  await handler({ method: 'POST', url: `${TEAMFLOW_API_PREFIX}/auto-update`, body: { enabled: false } }, autoRes);
  assert.equal(autoRes.statusCode, 200);
  assert.equal(JSON.parse(autoRes.body).autoUpdate, false);

  const badAutoRes = response();
  await handler({ method: 'POST', url: `${TEAMFLOW_API_PREFIX}/auto-update`, body: { enabled: 'yes' } }, badAutoRes);
  assert.equal(badAutoRes.statusCode, 400);

  assert.deepEqual(calls, ['check-update', 'update', 'auto-update:false']);
});

test('UAT Bug #1: checkUpdate and update use listVersions + updateBundle when inspect refuses already-installed', async (t) => {
  const dir = tempProfile(t);
  const calls = { inspect: [], listVersions: [], updateBundle: [], installBundle: [] };
  const state = { installed: { version: '0.3.5' } };
  const realisticHost = {
    async listBundles() {
      return state.installed ? [{ name: TEAMFLOW_PACKAGE, installed: true, enabled: true, ...state.installed }] : [];
    },
    async inspect(spec) {
      calls.inspect.push(spec);
      if (state.installed) {
        return { status: 'refused', problem: 'already-installed', reason: `${TEAMFLOW_PACKAGE} is already installed` };
      }
      return { status: 'refused', problem: 'not-found', reason: 'not found' };
    },
    async listVersions(pkg) {
      calls.listVersions.push(pkg);
      return {
        status: 'listed',
        installed: state.installed?.version ?? null,
        registry: REGISTRY_WITH_CREDENTIALS,
        attempts: [],
        omitted: 0,
        versions: [
          { version: '0.3.5', bundle: true },
          { version: '0.3.6', bundle: true, deprecated: 'old' },
          { version: '0.3.7', bundle: true },
          { version: '0.3.8', bundle: false },
          { version: '0.3.9', bundle: true, incompatible: { reason: 'engine' } },
          { version: '0.4.0', bundle: true },
        ],
      };
    },
    async updateBundle(pkg, version, options) {
      calls.updateBundle.push({ pkg, version, options });
      const from = state.installed?.version ?? null;
      state.installed = { version };
      return { from, to: version, step: 'install', result: { application: 'applied' } };
    },
    async installBundle(spec) {
      calls.installBundle.push(spec);
      return { application: 'applied' };
    },
  };

  const service = createTeamflowService({
    resolvePluginManager: () => realisticHost,
    resolveProfileDir: () => dir,
    now: fixedClock('2026-12-19T02:00:00.000Z'),
  });

  const checked = await service.checkUpdate();
  assert.equal(checked.ok, true);
  assert.equal(checked.checkStatus, 'update-available');
  assert.equal(checked.latestVersion, '0.3.7', '应过滤 deprecated、非 bundle、incompatible 与越界 0.4.0');
  assert.equal(checked.updateAvailable, true);
  assert.equal(calls.inspect.length, 0, '已安装时应走 listVersions，不调用 inspect');
  assert.equal(calls.listVersions.length, 1);

  const updated = await service.update();
  assert.equal(updated.ok, true);
  assert.equal(updated.updateStatus, 'updated');
  assert.equal(updated.updatedFrom, '0.3.5');
  assert.equal(updated.installedVersion, '0.3.7');
  assert.equal(updated.updateAvailable, false);
  assert.equal(calls.updateBundle.length, 1);
  assert.equal(calls.updateBundle[0].pkg, TEAMFLOW_PACKAGE);
  assert.equal(calls.updateBundle[0].version, '0.3.7');
  assert.equal(calls.installBundle.length, 0, '已安装升级应调用 updateBundle 而非 installBundle');

  const upToDate = await service.checkUpdate();
  assert.equal(upToDate.ok, true);
  assert.equal(upToDate.checkStatus, 'up-to-date');
  assert.equal(upToDate.updateAvailable, false);
});

test('UAT Bug #2: registerTeamflowRoute runs startup maybeAutoUpdate and setAutoUpdate(true) triggers background check', async (t) => {
  // 1. 启动时已安装且 autoUpdate 默认开启 -> 延迟窗口后自动升级
  const startupDir = tempProfile(t);
  const startupState = { installed: { version: '0.3.5' } };
  const startupUpdates = [];
  const startupHost = {
    async listBundles() {
      return [{ name: TEAMFLOW_PACKAGE, installed: true, enabled: true, ...startupState.installed }];
    },
    async listVersions() {
      return {
        status: 'listed',
        installed: startupState.installed.version,
        registry: REGISTRY_WITH_CREDENTIALS,
        versions: [{ version: '0.3.5', bundle: true }, { version: '0.3.7', bundle: true }],
      };
    },
    async updateBundle(pkg, version) {
      startupUpdates.push({ pkg, version });
      startupState.installed = { version };
      return { from: '0.3.5', to: version, step: 'install', result: { application: 'applied' } };
    },
  };
  const mounted = registerTeamflowRoute({
    get: (key) => {
      if (key === 'pluginManager') return startupHost;
      if (key === 'profileContext') return { dir: startupDir, startedBundles: [TEAMFLOW_PACKAGE] };
      return undefined;
    },
  }, { autoInstallDelayMs: 25, autoUpdateIntervalMs: 60000 });
  t.after(() => mounted.dispose());
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(startupUpdates.length, 1, '启动后应自动执行一次 maybeAutoUpdate');
  assert.equal(startupUpdates[0].version, '0.3.7');
  assert.equal(readStored(startupDir).installedVersion, '0.3.7');

  // 2. 开启自动更新开关 setAutoUpdate(true) 时后台触发自动更新
  const toggleDir = tempProfile(t);
  const toggleState = { installed: { version: '0.3.5' } };
  let toggleUpdated = false;
  const toggleHost = {
    async listBundles() {
      return [{ name: TEAMFLOW_PACKAGE, installed: true, enabled: true, ...toggleState.installed }];
    },
    async listVersions() {
      return {
        status: 'listed',
        installed: toggleState.installed.version,
        registry: REGISTRY_WITH_CREDENTIALS,
        versions: [{ version: '0.3.5', bundle: true }, { version: '0.3.8', bundle: true }],
      };
    },
    async updateBundle(_pkg, version) {
      toggleUpdated = true;
      toggleState.installed = { version };
      return { from: '0.3.5', to: version, step: 'install', result: { application: 'applied' } };
    },
  };
  const service = createTeamflowService({
    resolvePluginManager: () => toggleHost,
    resolveProfileDir: () => toggleDir,
    now: fixedClock('2026-12-19T03:00:00.000Z'),
  });
  await service.setAutoUpdate(false);
  const turnedOn = await service.setAutoUpdate(true);
  assert.equal(turnedOn.ok, true);
  assert.equal(turnedOn.autoUpdate, true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(toggleUpdated, true, '开启自动更新开关后应在后台触发自动更新');
  assert.equal(toggleState.installed.version, '0.3.8');
});

test('issue #1231: reconcileHeadless writes block for installed Teamflow, cleans up on disable/uninstall, and skips unknown', async (t) => {
  const dir = tempProfile(t);
  const patchPath = join(dir, PROFILE_PATCH_FILE);
  writeFileSync(patchPath, '# user custom comment\n- id: forge-devops\n  config:\n    timeoutMs: 12000\n', 'utf8');

  let bundleState = [{ name: TEAMFLOW_PACKAGE, installed: true, enabled: true, version: '0.3.5' }];
  let failList = false;
  const host = {
    async listBundles() {
      if (failList) throw new Error('host disconnected');
      return bundleState;
    },
  };
  const service = createTeamflowService({
    resolvePluginManager: () => host,
    resolveProfileDir: () => dir,
    resolveStartedBundles: () => [TEAMFLOW_PACKAGE],
    now: fixedClock('2026-12-22T01:00:00.000Z'),
    env: {},
  });

  // 1. Existing installed Teamflow gets Headless block written and status surfaces restartRequired for this process
  const applied = await service.reconcileHeadless();
  assert.equal(applied.ok, true);
  assert.equal(applied.changed, true);
  assert.equal(applied.active, true);
  assert.equal(hasTeamflowHeadlessBlock(readFileSync(patchPath, 'utf8')), true);
  assert.match(readFileSync(patchPath, 'utf8'), /# user custom comment/u);
  const afterApply = await service.status();
  assert.equal(afterApply.restartRequired, true);
  assert.equal(afterApply.restartReason, 'headless-patch-updated');

  // 2. Unknown status never deletes the existing Headless block
  failList = true;
  const unknownOutcome = await service.reconcileHeadless();
  assert.equal(unknownOutcome.skipped, true);
  assert.equal(unknownOutcome.reason, 'unknown');
  assert.equal(hasTeamflowHeadlessBlock(readFileSync(patchPath, 'utf8')), true);

  // 3. Disabled Teamflow removes the Headless block while preserving user entries
  failList = false;
  bundleState = [{ name: TEAMFLOW_PACKAGE, installed: true, enabled: false, version: '0.3.5' }];
  const onDisable = await service.reconcileHeadless();
  assert.equal(onDisable.ok, true);
  assert.equal(onDisable.changed, true);
  assert.equal(onDisable.active, false);
  assert.equal(hasTeamflowHeadlessBlock(readFileSync(patchPath, 'utf8')), false);
  assert.equal(readFileSync(patchPath, 'utf8'), '# user custom comment\n- id: forge-devops\n  config:\n    timeoutMs: 12000\n');

  // 4. Re-enabled then uninstalled cleans up again
  bundleState = [{ name: TEAMFLOW_PACKAGE, installed: true, enabled: true, version: '0.3.5' }];
  await service.reconcileHeadless();
  assert.equal(hasTeamflowHeadlessBlock(readFileSync(patchPath, 'utf8')), true);
  bundleState = [];
  const onUninstall = await service.reconcileHeadless();
  assert.equal(onUninstall.ok, true);
  assert.equal(onUninstall.changed, true);
  assert.equal(onUninstall.active, false);
  assert.equal(hasTeamflowHeadlessBlock(readFileSync(patchPath, 'utf8')), false);
});

test('issue #1231: HELUO_TEAMFLOW_UI=1 escape hatch skips Headless block on install and removes existing block on startup', async (t) => {
  // 1. Fresh install with HELUO_TEAMFLOW_UI=1 does not write Headless patch and honors HMR applied without restart
  const installDir = tempProfile(t);
  const host = fakeHost({ application: 'applied' });
  const escapeService = createTeamflowService({
    resolvePluginManager: () => host,
    resolveProfileDir: () => installDir,
    now: fixedClock(),
    env: { [TEAMFLOW_UI_ESCAPE_ENV]: '1' },
  });
  const installed = await escapeService.install();
  assert.equal(installed.ok, true);
  assert.equal(installed.restartRequired, false);
  assert.equal(existsSync(join(installDir, PROFILE_PATCH_FILE)), false);

  // 2. Startup deferred hook cleans up an existing Headless block when HELUO_TEAMFLOW_UI=1 is set (zero sync I/O on apply)
  const startupDir = tempProfile(t);
  const patchPath = join(startupDir, PROFILE_PATCH_FILE);
  writeFileSync(patchPath, applyTeamflowHeadlessBlock('').text, 'utf8');
  const startupHost = {
    async listBundles() {
      return [{ name: TEAMFLOW_PACKAGE, installed: true, enabled: true, version: '0.3.5' }];
    },
  };
  const mounted = registerTeamflowRoute({
    get: (key) => {
      if (key === 'pluginManager') return startupHost;
      if (key === 'profileContext') return { dir: startupDir, startedBundles: [TEAMFLOW_PACKAGE] };
      return undefined;
    },
  }, { autoInstallDelayMs: 25, autoUpdateIntervalMs: 0, env: { [TEAMFLOW_UI_ESCAPE_ENV]: '1' } });
  t.after(() => mounted.dispose());
  // Synchronous startup path must not touch the patch file (P12)
  assert.equal(hasTeamflowHeadlessBlock(readFileSync(patchPath, 'utf8')), true);
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(hasTeamflowHeadlessBlock(readFileSync(patchPath, 'utf8')), false);
  assert.equal(readFileSync(patchPath, 'utf8'), '[]\n');
  const escapeStatus = await mounted.service.status();
  assert.equal(escapeStatus.restartRequired, false, 'HELUO_TEAMFLOW_UI=1 already took effect at cold start via !!js');

  // 3. Default startup (without HELUO_TEAMFLOW_UI=1) asynchronously writes Headless block onto an existing Teamflow install
  const defaultDir = tempProfile(t);
  const defaultPatchPath = join(defaultDir, PROFILE_PATCH_FILE);
  const defaultMounted = registerTeamflowRoute({
    get: (key) => {
      if (key === 'pluginManager') return startupHost;
      if (key === 'profileContext') return { dir: defaultDir, startedBundles: [TEAMFLOW_PACKAGE] };
      return undefined;
    },
  }, { autoInstallDelayMs: 25, autoUpdateIntervalMs: 0, env: {} });
  t.after(() => defaultMounted.dispose());
  assert.equal(existsSync(defaultPatchPath), false, 'sync startup path must stay I/O-free (P12)');
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(hasTeamflowHeadlessBlock(readFileSync(defaultPatchPath, 'utf8')), true);
  const defaultStatus = await defaultMounted.service.status();
  assert.equal(defaultStatus.restartRequired, true);
  assert.equal(defaultStatus.restartReason, 'headless-patch-updated');
});

