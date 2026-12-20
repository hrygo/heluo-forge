import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { NETWORK_ZONE_RECORD_FILE } from '../packages/forge-enterprise-bundle/src/network.mjs';
import { createRuntime } from '../services/forge-desktop/src/runtime.mjs';

import {
  base, consumers, xiaoyuan, dsh, options, runtimePatch,
  profileEnterpriseConfig, fileIam, fileDesktop, unifiedFile, setup, namedRow,
} from './support/forge-enterprise-host-suite.mjs';

const pipelinePackages = consumers.map((name) => `@heluo/${name}`);
const childIds = ['heluo-engineering-ui', 'heluo-issue-delivery-skill', 'heluo-browser-automation-skill', 'forge-devops', 'heluo-gitee', 'heluo-devops-workbench', 'heluo-skills-manager', 'forge-experts'];

test('strict native Host verification fails rather than skipping a wrong DSH executable', () => {
  const env = { ...process.env, DSH_BIN: process.execPath };
  // Invoke an independent runner rather than inheriting the outer test worker.
  delete env.NODE_TEST_CONTEXT;
  const run = (required) => spawnSync(process.execPath, [
    '--test', '--test-reporter=tap', '--test-name-pattern=with no base package$', fileURLToPath(import.meta.url),
  ], { encoding: 'utf8', timeout: 15_000, env: { ...env, DSH_HOST_PROBE_REQUIRED: required } });
  const optional = run('0');
  assert.ifError(optional.error);
  assert.equal(optional.status, 0, optional.stdout);
  assert.match(optional.stdout, /# SKIP requires DSH_BIN/u);
  const required = run('1');
  assert.ifError(required.error);
  assert.equal(required.status, 1, required.stdout);
  assert.match(required.stdout, /required Forge Host probes must run with the locked DSH version/u);
});

test('enterprise images reach the mock gateway via the locked DSH adapter and attachment store', options, () => {
  const probe = fileURLToPath(new URL('../scripts/probe/run-iam-managed-models-probe.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [probe], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DSH_BIN: dsh, DSH_TELEMETRY_MODE: 'DISABLED' },
    encoding: 'utf8', timeout: 30_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).imagePosts, 3);
});

for (const [label, settings] of [
  ['no base package', { installedBase: false, selectedBase: false }],
  ['base installed but not selected', { selectedBase: false }],
  ['base assembled for a different peer version', { oldBase: true }],
  ['base selected but IAM disabled', { disabledIam: true }],
]) {
  test(`native Host suppresses downstream rows and Client paths with ${label}`, options, (t) => {
    const { before } = setup(t, settings).boot();
    assert.equal(before.policyRows, settings.installedBase === false || settings.selectedBase === false ? 0 : 1);
    assert.deepEqual(before.clients.filter((name) => pipelinePackages.includes(name)), []);
    assert.deepEqual(before.rows.filter(({ id }) => childIds.includes(id)), []);
    assert.equal(Boolean(before.base), settings.oldBase === true, 'a different healthy base still waits for matching downstream peers');
  });
}
test('native Host publishes the installer network zone record in the network field of the one base object', options, (t) => {
  const fx = setup(t);
  const entries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  const objectKeys = ['contractVersion', 'network', 'packageName', 'profile', 'version'];
  const absent = fx.boot().before;
  assert.equal(absent.base.contractVersion, 1);
  assert.deepEqual(Object.keys(absent.base).sort(), objectKeys, 'identity fields and the network zone, nothing else');
  assert.deepEqual(absent.base.network, { zone: null, source: 'none', entries: null, entry: null });
  // 安装器写出的记录原样公布，底座不改写、不补默认入口；entry 是记录的那个区域的入口。
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'office', entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const office = fx.boot().before;
  assert.deepEqual(office.base.network, { zone: 'office', source: 'install', entries, entry: entries.office });
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'lab', entries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  assert.deepEqual(fx.boot().before.base.network, { zone: null, source: 'invalid', entries: null, entry: null });
});

/** The paths a probe asks the Host about, and what each answered. */
const PROBE_PATHS = [fileIam.redirectPath, '/iam/callback', '/enterprise/callback', '/own/callback', '/probe-not-a-route'];
const control = '/probe-not-a-route';
function observe(fx, ...extra) {
  const { before, routes } = fx.boot({ probePaths: PROBE_PATHS }, ...extra);
  const status = Object.fromEntries(routes.map(({ path, status }) => [path, status]));
  // IAM's callback route answers a GET that carries no code with 400; a path nobody registered
  // gets the Host's own answer for it.
  const registered = (path) => status[path] === 400;
  assert.notEqual(status[control], 400, `the control path is not an IAM route (status ${status[control]})`);
  return { ...before, status, registered };
}
const identityKeys = ['contractVersion', 'network', 'packageName', 'profile', 'version'];

test('native Host: IAM runs with the unified file when its row names it, refuses without it, and a profile row that names it again overrides field by field', options, (t) => {
  const fx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  const file = join(fx.dir, profileEnterpriseConfig);
  const write = (text) => writeFileSync(file, text);
  // A row of the profile's own patch layer, above the base's.
  const profileRow = (config) => writeFileSync(join(fx.dir, 'cordis.patch.yml'), `${fx.patch}- id: heluo-iam\n  config:\n${config}`);

  // The row names the file, so the file is required. Without it IAM refuses to load, and the
  // base, which waits for IAM, publishes nothing: no silent fall-back to the public defaults.
  const missing = observe(fx);
  assert.equal(missing.base, null);
  assert.deepEqual(missing.clients, []);
  assert.deepEqual(missing.iamRow, { configFrom: 'unified-file' });
  // The Host reports the failure by the error's message alone; the message names the file and the repair.
  assert.match(fx.output.stderr, /heluo-iam \(@heluo\/forge-core-iam\): IamError: IAM configuration is invalid: config: this profile carries no \.heluo-enterprise-config\.json; rerun the employee installer/u);
  assert.match(fx.output.stderr, /heluo-enterprise-base \(@heluo\/forge-enterprise-bundle\): pending \(waiting for service: iam\)/u, 'the base waits for IAM and publishes nothing');

  // With the file, IAM runs with its section and the base publishes every namespace as written.
  write(unifiedFile({ iam: fileIam, desktop: fileDesktop }));
  const loaded = observe(fx);
  assert.equal(loaded.base?.contractVersion, 1);
  assert.deepEqual(Object.keys(loaded.base).sort(), [...identityKeys, 'desktop', 'iam'].sort());
  assert.deepEqual(loaded.base.iam, fileIam);
  assert.deepEqual(loaded.base.desktop, fileDesktop);
  assert.equal(loaded.registered(fileIam.redirectPath), true, 'the callback route sits where the file puts it');
  assert.equal(loaded.registered('/iam/callback'), false, "the schema's default does not reach it");

  // A profile row replaces the row's configuration wholesale on this Host. One that names the
  // file again overrides field by field, and what it spells out wins.
  profileRow('    configFrom: unified-file\n    redirectPath: /enterprise/callback\n');
  const overridden = observe(fx);
  assert.deepEqual(overridden.iamRow, { configFrom: 'unified-file', redirectPath: '/enterprise/callback' });
  assert.equal(overridden.registered('/enterprise/callback'), true);
  assert.equal(overridden.registered(fileIam.redirectPath), false);
  assert.deepEqual(overridden.base.iam, fileIam, 'the base publishes the file, not the row');
  // One that leaves the marker out turns the row back into the only source there is.
  profileRow('    redirectPath: /own/callback\n');
  const rowOnly = observe(fx);
  assert.deepEqual(rowOnly.iamRow, { redirectPath: '/own/callback' });
  assert.equal(rowOnly.registered('/own/callback'), true);
  assert.equal(rowOnly.registered(fileIam.redirectPath), false);
  assert.deepEqual(rowOnly.base.iam, fileIam, 'what the base publishes still follows the file');
  writeFileSync(join(fx.dir, 'cordis.patch.yml'), fx.patch);

  // A file IAM cannot run with refuses for the same reason as a missing one.
  for (const [text, of, reason] of [
    ['{not json', 'not well-formed', `config: this profile's ${profileEnterpriseConfig} cannot be trusted (invalid); rerun the employee installer`],
    [unifiedFile({ desktop: fileDesktop }), 'without an iam section', `config: ${profileEnterpriseConfig} carries no iam section; rerun the employee installer`],
    [unifiedFile({ iam: { ...fileIam, authMode: 'confidential' } }), 'whose iam section does not validate', 'authMode: confidential authentication requires an explicit method and reference'],
    [unifiedFile({ iam: { ...fileIam, scopes: ['profile'] } }), 'whose iam section does not validate', 'scopes: scopes must include openid'],
    [unifiedFile({ iam: { ...fileIam, redirectPath: 'callback' } }), 'whose iam section does not validate', 'redirectPath: redirectPath must start with /'],
  ]) {
    write(text);
    const refused = observe(fx);
    assert.equal(refused.base, null, `a file ${of}`);
    assert.deepEqual(refused.clients, [], `a file ${of}`);
    // The reason reaches the console, carried by the message the Host reports.
    assert.ok(fx.output.stderr.includes(`IamError: IAM configuration is invalid: ${reason}`), `a file ${of}: ${fx.output.stderr}`);
  }
});

test('native Host: a row that does not name the file leaves IAM on its row, and the base publishes the file as it is, or nothing from one it cannot trust', options, (t) => {
  const fx = setup(t);
  const file = join(fx.dir, profileEnterpriseConfig);
  const write = (text) => writeFileSync(file, text);

  // The public edition's row carries no marker: IAM never reads the file, however it is configured.
  write(unifiedFile({ iam: fileIam, desktop: fileDesktop }));
  const row = observe(fx);
  assert.equal(row.base?.contractVersion, 1);
  assert.deepEqual(Object.keys(row.base).sort(), [...identityKeys, 'desktop', 'iam'].sort());
  assert.deepEqual(row.base.iam, fileIam);
  assert.deepEqual(row.base.desktop, fileDesktop);
  assert.equal(row.registered('/iam/callback'), true, "IAM runs on its row's defaults");
  assert.equal(row.registered(fileIam.redirectPath), false);

  assert.doesNotMatch(fx.output.stderr, /ENTERPRISE_CONFIG_INVALID/u, 'a file the base can trust is not reported');

  // The installer's section is not a namespace and is never published.
  write(unifiedFile({ iam: fileIam }, { networkZones: { dev: 'http://devops.corp.example' } }));
  const withInstall = observe(fx);
  assert.deepEqual(Object.keys(withInstall.base).sort(), [...identityKeys, 'iam'].sort());

  // A file that cannot be trusted withholds every namespace; the identity fields and the
  // network zone stay, and the base says so on the console: the Host prints no plugin log
  // record while it starts.
  for (const [text, reason] of [
    ['{not json', 'invalid'],
    [JSON.stringify({ schema: 'heluo-enterprise-config/2', config: { iam: fileIam } }), 'schema'],
    [unifiedFile({ iam: 'not a namespace' }), 'invalid'],
    [unifiedFile({ Desktop: fileDesktop }), 'namespace'],
  ]) {
    write(text);
    const untrusted = observe(fx);
    assert.equal(untrusted.base?.contractVersion, 1, text.slice(0, 50));
    assert.deepEqual(Object.keys(untrusted.base).sort(), identityKeys, text.slice(0, 50));
    // (The bare callback the route probe sends is refused and reported by IAM on the same console.)
    assert.ok(fx.output.stderr.includes(`forge-enterprise-base: ENTERPRISE_CONFIG_INVALID: ${profileEnterpriseConfig} in the profile is not well-formed (${reason}); no namespace is published`), `${text.slice(0, 50)}: ${fx.output.stderr}`);
  }
  rmSync(file);
  assert.deepEqual(Object.keys(observe(fx).base).sort(), identityKeys);
  assert.doesNotMatch(fx.output.stderr, /ENTERPRISE_CONFIG_INVALID/u);
});

/** The `xiaoyuan` namespace of a unified file, as the employee build writes it from the nine keys. */
const fileXiaoyuan = Object.freeze({
  dev: { apiBaseUrl: 'https://bind-dev.corp.example', brokerUrl: 'pulsar://broker-dev.corp.example:6650', pulsarNamespace: 'aim/dev-ns' },
  office: { apiBaseUrl: 'https://bind-oa.corp.example', brokerUrl: 'pulsar+ssl://broker-oa.corp.example:6651', pulsarNamespace: 'aim/oa-ns' },
  botName: 'corp-helper',
});
const xiaoyuanApi = '/api/forge-xiaoyuan';

test('native Host: the Xiaoyuan plugin runs on a row that only says it is on, over the namespace the base publishes; a profile row replaces that row wholesale', options, (t) => {
  const fx = setup(t, { installed: [xiaoyuan], selected: [xiaoyuan], xiaoyuanOn: true });
  const file = join(fx.dir, profileEnterpriseConfig);
  const look = () => {
    const { before, routes } = fx.boot({ probePaths: [xiaoyuanApi, control, {
      path: xiaoyuanApi,
      label: 'intent-without-credentials',
      headers: { 'x-forge-xiaoyuan-request': '1' },
    }] });
    const status = Object.fromEntries(routes.filter(({ label }) => label === undefined).map(({ path, status }) => [path, status]));
    // The plugin's route refuses a bare GET with 403; a path nobody registered gets the Host's own answer.
    // 插件路由按 0.3.0 语义显式匿名注册，因此未授权请求仍到达处理器并得到它自己的 403。
    assert.notEqual(status[control], 403);
    return {
      ...before,
      registered: status[xiaoyuanApi] === 403,
      // 意图头之后才进入 connection.admit；真实宿主在 rc.2 上无凭据回答 401。
      intentStatus: routes.find(({ label }) => label === 'intent-without-credentials')?.status,
    };
  };
  // What the Host reports of the plugin's own activation, one line per failure.
  const failures = () => fx.output.stderr.split('\n').filter((line) => /^heluo-xiaoyuan \(/u.test(line)).join('\n');

  // The row the employee package ships says nothing but that the plugin is on. The Host
  // takes it through the plugin's schema as it is, and without the namespace there is no
  // configuration to run with: the plugin applies nothing and the Host says why.
  const missing = look();
  assert.deepEqual(Object.keys(missing.base).sort(), identityKeys, 'no file, no namespace');
  assert.deepEqual(missing.xiaoyuanRow, { enabled: true });
  assert.equal(missing.registered, false);
  // The Host prints the error by its constructor's name and its message, the plugin's own text for the code.
  assert.match(failures(), /^heluo-xiaoyuan \(@heluo\/forge-plugin-xiaoyuan\): Error: 通道配置缺失或格式不正确$/mu);

  // With the namespace in the file the base publishes it as written, and the plugin runs on it.
  writeFileSync(file, unifiedFile({ iam: fileIam, xiaoyuan: fileXiaoyuan }));
  const loaded = look();
  assert.deepEqual(Object.keys(loaded.base).sort(), [...identityKeys, 'iam', 'xiaoyuan'].sort());
  assert.deepEqual(loaded.base.xiaoyuan, fileXiaoyuan);
  assert.equal(loaded.base.network.zone, null);
  assert.deepEqual(loaded.xiaoyuanRow, { enabled: true });
  assert.equal(loaded.registered, true);
  assert.equal(loaded.intentStatus, 401, 'the intent header reaches connection.admit and is refused without credentials');
  assert.equal(failures(), '', 'no zone record yet is not a failure to activate: the plugin waits for it');
  // The installer's zone record rides on the same object as the namespace. The plugin has both
  // connections there and uses the one of the zone the installer determined.
  const zoneEntries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'dev', entries: zoneEntries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const zoned = look();
  assert.deepEqual(zoned.base.network, { zone: 'dev', source: 'install', entries: zoneEntries, entry: zoneEntries.dev });
  assert.deepEqual(zoned.base.xiaoyuan, fileXiaoyuan);
  assert.deepEqual(zoned.xiaoyuanRow, { enabled: true });
  assert.equal(zoned.registered, true);
  assert.equal(failures(), '');
  rmSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE));

  // A profile row replaces the plugin's row wholesale on this Host: one that spells out a
  // field has to say the plugin is on again. What it spells out is what the plugin merges
  // under the namespace; the base still publishes the file, not the row.
  const profileRow = (config) => writeFileSync(join(fx.dir, 'cordis.patch.yml'), `${fx.patch}- id: heluo-xiaoyuan\n  config:\n${config}`);
  profileRow('    enabled: true\n    botName: dev-bot\n');
  const overridden = look();
  assert.deepEqual(overridden.xiaoyuanRow, { enabled: true, botName: 'dev-bot' });
  assert.deepEqual(overridden.base.xiaoyuan, fileXiaoyuan);
  assert.equal(overridden.registered, true);
  assert.equal(failures(), '');
  // With `enabled` left out the replaced row turns the plugin off, and nothing fails.
  profileRow('    botName: dev-bot\n');
  const off = look();
  assert.deepEqual(off.xiaoyuanRow, { botName: 'dev-bot' });
  assert.equal(failures(), '');

  // A development profile has no namespace to read: its row states a connection itself, and
  // the plugin runs on that.
  rmSync(file);
  const developmentRow = '    enabled: true\n    botName: dev-bot\n'
    + '    dev:\n      apiBaseUrl: https://bind-dev.corp.example\n      brokerUrl: pulsar://broker-dev.corp.example:6650\n      pulsarNamespace: dev-ns\n';
  profileRow(developmentRow);
  const development = look();
  assert.deepEqual(Object.keys(development.base).sort(), identityKeys);
  // The row as written: the `aim/` tenant is the plugin's to add when it reads the namespace.
  assert.deepEqual(development.xiaoyuanRow, {
    enabled: true, botName: 'dev-bot', dev: { ...fileXiaoyuan.dev, pulsarNamespace: 'dev-ns' },
  });
  assert.equal(development.registered, true);
  assert.equal(failures(), '');
  // A row an older package wrote carries the default environment of that time. The Host takes
  // it through the schema as it is, the field is left unread, and the plugin runs just the same.
  profileRow(developmentRow.replace('    botName: dev-bot\n', '    botName: dev-bot\n    defaultEnvironment: DEV\n'));
  const older = look();
  assert.deepEqual(older.xiaoyuanRow, {
    enabled: true, botName: 'dev-bot', defaultEnvironment: 'DEV', dev: { ...fileXiaoyuan.dev, pulsarNamespace: 'dev-ns' },
  });
  assert.equal(older.registered, true);
  assert.equal(failures(), '');

  // The two tokens are references of the profile's credential service, named as the plugin
  // reads them. With the enterprise base installed they come from that store alone, where
  // the installer writes them: nothing is read from `$DSH_HOME/.env` here.
  const refs = ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token'];
  const none = Object.fromEntries(refs.map((ref) => [ref, false]));
  const devOnly = { xiaoyuan_dev_pulsar_token: true, xiaoyuan_office_pulsar_token: false };
  writeFileSync(join(fx.env.DSH_HOME, '.env'), 'xiaoyuan_dev_pulsar_token=replace-with-dev-token\n');
  assert.deepEqual(fx.boot({ waitForReady: true, resolveRefs: refs }).resolved, none);
  assert.deepEqual(fx.boot({ waitForReady: true, setCredentials: [['xiaoyuan_dev_pulsar_token', 'synthetic-dev-token']], resolveRefs: refs }).resolved, devOnly);
  assert.deepEqual(fx.boot({ waitForReady: true, resolveRefs: refs }).resolved, devOnly, 'what was written is there on the next start');
});

test('native Host: the default local credential service resolves the Xiaoyuan token references from $DSH_HOME/.env', options, (t) => {
  // A profile without the enterprise base keeps the Host's own credential service: a
  // development terminal supplies a reference from `$DSH_HOME/.env`, one line per reference.
  const fx = setup(t, { installedBase: false, selectedBase: false, installed: [], selected: [] });
  const refs = ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token'];
  const resolved = () => fx.boot({ waitForReady: true, resolveRefs: refs }).resolved;
  assert.deepEqual(resolved(), { xiaoyuan_dev_pulsar_token: false, xiaoyuan_office_pulsar_token: false });
  writeFileSync(join(fx.env.DSH_HOME, '.env'), 'xiaoyuan_dev_pulsar_token=replace-with-dev-token\n');
  assert.deepEqual(resolved(), { xiaoyuan_dev_pulsar_token: true, xiaoyuan_office_pulsar_token: false });
});

for (const disabledIam of [false, true]) {
  test(`managed desktop startup ${disabledIam ? 'withholds URL without a mounted base' : 'announces URL without requiring IAM login'}`, options, async (t) => {
    const fixture = setup(t, { installed: [], disabledIam, hostProbe: false });
    const runtime = createRuntime({
      beforeStart: async () => ({ foundation: true }),
      spawn: (foundation) => {
        const child = spawn(dsh, ['--profile', fixture.profile, ...(foundation ? ['--patch', runtimePatch] : []), '--host', '127.0.0.1', '--port', '0', '--no-open'], {
          env: fixture.env, cwd: fixture.root, stdio: ['ignore', 'pipe', 'pipe'],
        });
        return {
          kill: (signal) => child.kill(signal),
          exited: new Promise(resolve => child.once('exit', (code, signal) => resolve({ code, signal }))),
          output: child.stdout, errors: child.stderr,
        };
      },
    });
    try {
      if (disabledIam) {
        await assert.rejects(runtime.start(), { code: 'WORKSPACE_FOUNDATION_UNVERIFIED' });
        assert.equal(runtime.snapshot().origin, null);
      } else {
        assert.match((await runtime.start()).origin, /^http:\/\/127\.0\.0\.1:\d+$/u);
      }
    } finally {
      await runtime.stop();
    }
  });
}
