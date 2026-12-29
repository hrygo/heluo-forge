import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { validateConfig } from '../src/config.mjs';
import { IamError } from '../src/errors.mjs';
import {
  ENTERPRISE_CONFIG_MAX_BYTES,
  ENTERPRISE_CONFIG_SCHEMA,
  mergeConfig,
  NAMESPACE_NAME,
  parseEnterpriseConfig,
  PROFILE_ENTERPRISE_CONFIG_FILE,
  readEnterpriseConfig,
  RESERVED_NAMESPACES,
  unifiedIamConfig,
} from '../src/enterprise-config-file.mjs';
import { apply, createIamService, inject } from '../src/index.mjs';
import { MemoryCredentials } from './support/memory-credentials.mjs';
import { isolateHostDiagnostics } from './support/isolated-host-diagnostics.mjs';

isolateHostDiagnostics();

// The `iam` section of a public-mode file: explicit endpoints, so loading needs no network.
const FILE_IAM = Object.freeze({
  issuer: 'https://iam.corp.example',
  authorizationEndpoint: 'https://iam.corp.example/authorize',
  tokenEndpoint: 'https://iam.corp.example/token',
  jwksUri: 'https://iam.corp.example/jwks',
  clientId: 'dsh-desktop',
  redirectPath: '/iam/callback',
});
/** A file of the build's schema with the namespaces given and, optionally, the installer's section. */
const fileOf = (config, install) => `${JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config, ...(install === undefined ? {} : { install }) }, null, 2)}\n`;
const NAMED = { configFrom: 'unified-file' };

function profile(t) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-iam-enterprise-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A minimal Host context. `profileContext` is reached the way the plugin reaches it on a
 * real Host: injected, as a property; `lookup` is the plain-embedding form through `get`.
 */
function host({ profileDir, lookup = false } = {}) {
  const provided = new Map();
  const effects = [];
  const routes = [];
  const services = new Map();
  if (profileDir !== undefined) services.set('profileContext', { name: 'web', dir: profileDir });
  const ctx = {
    provided,
    routes,
    get(name) {
      if (name === 'credentials') return new MemoryCredentials();
      if (name === 'connection') return { userId: 'local-operator' };
      return services.get(name);
    },
    provide(name, value) {
      provided.set(name, value);
      return () => provided.delete(name);
    },
    effect(callback) {
      const dispose = callback();
      effects.push(dispose);
      return dispose;
    },
    inject(deps, callback) {
      if (!deps.includes('webServer')) return undefined;
      const dispose = callback({
        webServer: {
          getOrigin: () => 'http://127.0.0.1:9',
          register(route) {
            routes.push(route);
            return () => routes.splice(routes.indexOf(route), 1);
          },
        },
      });
      effects.push(dispose);
      return dispose;
    },
  };
  if (!lookup) ctx.profileContext = services.get('profileContext');
  return {
    ctx,
    provided,
    routes,
    /** The callback routes the plugin registered: their paths are the `redirectPath` it runs with. */
    callbackPaths: () => routes.map((route) => route.path).filter((path) => typeof path === 'string' && path !== '/api/forge-iam'),
    /**
     * Mount the plugin the way the Host does, as verified on the locked DSH: the row is validated
     * with the plugin's schema, `apply` receives the normalized value with every default filled in,
     * and the row as written stays on the fiber.
     */
    mount(row) {
      const normalized = validateConfig(row);
      if ('issues' in normalized) throw new Error('the Host would not mount an invalid row');
      ctx.fiber = { rawConfig: row };
      return apply(ctx, normalized.value);
    },
    /** A plain embedding: no fiber, and the row itself is the argument. */
    mountPlain(row) {
      delete ctx.fiber;
      return apply(ctx, row);
    },
    async unload() {
      for (const dispose of effects.splice(0).reverse()) {
        if (typeof dispose === 'function') await dispose();
        else await dispose?.dispose?.();
      }
    },
  };
}

const refused = (fn, pattern) => assert.throws(fn, (error) => {
  assert.ok(error instanceof IamError, `expected IamError, got ${error?.name}`);
  assert.equal(error.code, 'IAM_CONFIG_INVALID', error.message);
  // The reason names the file and what is wrong with it, never a value from it. It is in the
  // message as well as in the issues: the Host reports a failed activation by the message alone.
  const messages = `${error.message} ${JSON.stringify(error.details)}`;
  assert.match(messages, pattern);
  assert.match(error.message, /^IAM configuration is invalid: /u);
  assert.doesNotMatch(messages, /iam\.corp\.example/u);
  return true;
});

test('enterprise config: the reader accepts a well-formed file and refuses everything else, with a reason and no value', (t) => {
  const parsed = parseEnterpriseConfig(fileOf({ iam: FILE_IAM, desktop: { update: { feedUrl: 'https://update.corp.example/feed' } } }, { networkZones: { dev: 'http://devops.corp.example' } }));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.value, {
    config: { iam: FILE_IAM, desktop: { update: { feedUrl: 'https://update.corp.example/feed' } } },
    install: { networkZones: { dev: 'http://devops.corp.example' } },
  });
  assert.ok(Object.isFrozen(parsed.value) && Object.isFrozen(parsed.value.config) && Object.isFrozen(parsed.value.install));
  assert.deepEqual(parseEnterpriseConfig(fileOf()).value, { config: {}, install: {} });
  for (const [text, reason] of [
    ['', 'empty'],
    [undefined, 'empty'],
    ['{not json', 'invalid'],
    ['[]', 'invalid'],
    [JSON.stringify({ schema: 'heluo-enterprise-config/2', config: {} }), 'schema'],
    [fileOf([]), 'invalid'],
    [fileOf('confidential'), 'invalid'],
    [fileOf({ iam: 'confidential' }), 'invalid'],
    [fileOf({ iam: FILE_IAM }, []), 'invalid'],
    [fileOf({ iam: FILE_IAM }, 'x'), 'invalid'],
    [fileOf({ Desktop: {} }), 'namespace'],
    [fileOf({ '2fa': {} }), 'namespace'],
    ...RESERVED_NAMESPACES.map((name) => [fileOf({ [name]: {} }), 'namespace']),
    [fileOf({ iam: FILE_IAM }).padEnd(ENTERPRISE_CONFIG_MAX_BYTES + 1, ' '), 'too-large'],
  ]) {
    const result = parseEnterpriseConfig(text);
    assert.deepEqual(result, { ok: false, reason }, String(text).slice(0, 60));
  }
  assert.equal(parseEnterpriseConfig(fileOf({ iam: FILE_IAM }).padEnd(ENTERPRISE_CONFIG_MAX_BYTES, ' ')).ok, true, 'a file of exactly the limit is read');
  // The three names the employee build writes today.
  for (const name of ['iam', 'desktop', 'xiaoyuan']) assert.equal(NAMESPACE_NAME.test(name), true, name);

  const dir = profile(t);
  assert.deepEqual(readEnterpriseConfig(dir), { status: 'absent' });
  assert.deepEqual(readEnterpriseConfig(undefined), { status: 'absent' });
  assert.deepEqual(readEnterpriseConfig(''), { status: 'absent' });
  mkdirSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE));
  assert.deepEqual(readEnterpriseConfig(dir), { status: 'invalid', reason: 'not-regular-file' });
  rmSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), { recursive: true });
  writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), '{not json');
  assert.deepEqual(readEnterpriseConfig(dir), { status: 'invalid', reason: 'invalid' });
  writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), fileOf({ iam: FILE_IAM }));
  assert.equal(readEnterpriseConfig(dir).status, 'ok');
});

test('profile encoding: IAM uses the edited gateway without rewriting a BOM-marked file', async (t) => {
  const dir = profile(t);
  const path = join(dir, PROFILE_ENTERPRISE_CONFIG_FILE);
  const baseURL = 'https://new-gateway.corp.example/v1';
  const config = {
    iam: { ...FILE_IAM, defaultProvider: 'enterprise', managedModels: { baseURL } },
    desktop: { presentation: { iamDisplayName: '集团\uFEFF认证' } },
  };
  const text = fileOf(config).replaceAll('\n', '\r\n');
  for (const bytes of [
    Buffer.from(text),
    Buffer.from('\uFEFF' + text),
    Buffer.from('\uFEFF' + text, 'utf16le'),
    Buffer.from('\uFEFF' + text, 'utf16le').swap16(),
  ]) {
    writeFileSync(path, bytes);
    const fx = host({ profileDir: dir });
    fx.mount(NAMED);
    assert.equal(fx.provided.get('iam').getView().modelAccess.baseURL, baseURL);
    assert.deepEqual(readEnterpriseConfig(dir).value.config, config);
    assert.deepEqual(readFileSync(path), bytes);
    await fx.unload();
  }
});

test('profile encoding: malformed bytes, extra markers and oversized files fail closed', (t) => {
  const dir = profile(t);
  const path = join(dir, PROFILE_ENTERPRISE_CONFIG_FILE);
  const text = fileOf({ iam: FILE_IAM });
  const damaged = Buffer.from(text);
  damaged[damaged.indexOf(FILE_IAM.clientId)] = 0xff;
  for (const [bytes, reason] of [
    [damaged, 'encoding'],
    [Buffer.from('\uFEFF' + text, 'utf16le').subarray(0, -1), 'encoding'],
    [Buffer.from(text, 'utf16le'), 'invalid'],
    ['\uFEFF\uFEFF' + text, 'invalid'],
    ['\uFEFF{', 'invalid'],
    ['\uFEFF' + fileOf({ iam: [] }), 'invalid'],
    ['\uFEFF' + text.padEnd(ENTERPRISE_CONFIG_MAX_BYTES - 2), 'too-large'],
    [Buffer.from('\uFEFF' + text.padEnd(ENTERPRISE_CONFIG_MAX_BYTES / 2), 'utf16le'), 'too-large'],
  ]) {
    writeFileSync(path, bytes);
    assert.deepEqual(readEnterpriseConfig(dir), { status: 'invalid', reason });
    const fx = host({ profileDir: dir });
    refused(() => fx.mount(NAMED), /cannot be trusted/u);
    assert.equal(fx.provided.size, 0);
  }
  writeFileSync(path, '\uFEFF' + text.padEnd(ENTERPRISE_CONFIG_MAX_BYTES - 3));
  assert.equal(readEnterpriseConfig(dir).status, 'ok');
});

test('enterprise config: objects merge key by key, arrays and scalars replace, the override wins, and neither input changes', () => {
  const base = { scopes: ['openid'], nested: { a: 1, b: { c: 2 } }, keep: 'base', list: [{ id: 1 }], array: [1, 2] };
  const override = { scopes: ['openid', 'profile'], nested: { b: { d: 3 }, e: 4 }, array: 9, added: null };
  assert.deepEqual(mergeConfig(base, override), {
    scopes: ['openid', 'profile'], nested: { a: 1, b: { c: 2, d: 3 }, e: 4 }, keep: 'base', list: [{ id: 1 }], array: 9, added: null,
  });
  assert.deepEqual(base, { scopes: ['openid'], nested: { a: 1, b: { c: 2 } }, keep: 'base', list: [{ id: 1 }], array: [1, 2] }, 'the section is not changed');
  assert.deepEqual(override.scopes, ['openid', 'profile']);
  assert.deepEqual(mergeConfig(FILE_IAM, {}), FILE_IAM);
  assert.deepEqual(mergeConfig(undefined, { a: 1 }), { a: 1 });
  // A key that would reach the prototype through assignment stays an own property.
  const hostile = JSON.parse('{"__proto__": {"polluted": true}, "constructor": "x"}');
  const merged = mergeConfig({}, hostile);
  assert.equal(Object.hasOwn(merged, '__proto__'), true);
  assert.equal(Object.hasOwn(merged, 'constructor'), true);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(merged), Object.prototype);
  const frozen = Object.freeze({ nested: Object.freeze({ a: 1 }) });
  assert.deepEqual(mergeConfig(frozen, { nested: { b: 2 } }), { nested: { a: 1, b: 2 } }, 'a frozen section is merged, not edited');
});

test('enterprise config: a row that names the file makes it required', () => {
  const section = { authMode: 'public', ...FILE_IAM };
  const read = { status: 'ok', value: { config: { iam: section }, install: {} } };
  assert.deepEqual(unifiedIamConfig(read, NAMED), { config: { ...section, ...NAMED } });
  assert.deepEqual(unifiedIamConfig(read, { ...NAMED, redirectPath: '/enterprise/callback' }), { config: { ...section, configFrom: 'unified-file', redirectPath: '/enterprise/callback' } });
  for (const [missing, pattern] of [
    [{ status: 'absent' }, /carries no \.heluo-enterprise-config\.json; rerun the employee installer$/u],
    [{ status: 'invalid', reason: 'digest' }, /\.heluo-enterprise-config\.json cannot be trusted \(digest\); rerun the employee installer$/u],
    [{ status: 'ok', value: { config: { desktop: {} }, install: {} } }, /carries no iam section/u],
  ]) {
    const result = unifiedIamConfig(missing, NAMED);
    assert.ok(Array.isArray(result.issues), JSON.stringify(missing));
    assert.equal(result.issues[0].path.length, 0);
    assert.match(result.issues[0].message, pattern);
  }
});

test("IAM reads its configuration from the profile file when its row names the file; the defaults the Host fills into the row do not reach it", async (t) => {
  const dir = profile(t);
  // A callback path unlike the schema's default: were the normalized row merged over the file,
  // the default would win and the route would sit at /iam/callback.
  const section = { ...FILE_IAM, redirectPath: '/from-file/callback' };
  writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), fileOf({ iam: section }));
  // What the Host hands the plugin for a row that names the file: the schema's value, defaults included.
  const normalized = validateConfig(NAMED).value;
  assert.equal(normalized.authMode, 'public');
  assert.equal(normalized.redirectPath, '/iam/callback');
  assert.equal(normalized.configFrom, 'unified-file');
  for (const lookup of [false, true]) {
    const fx = host({ profileDir: dir, lookup });
    fx.mount(NAMED);
    assert.equal(typeof fx.provided.get('iam')?.getSession, 'function', 'the service is provided');
    assert.deepEqual(fx.callbackPaths(), ['/from-file/callback'], 'the callback route follows the file, not the defaults');
    await fx.unload();

    // The row as the patch layers wrote it is the override layer.
    const overridden = host({ profileDir: dir, lookup });
    overridden.mount({ ...NAMED, redirectPath: '/enterprise/callback' });
    assert.deepEqual(overridden.callbackPaths(), ['/enterprise/callback']);
    await overridden.unload();
  }
  // A plain embedding has no fiber and passes the row itself.
  const plain = host({ profileDir: dir });
  plain.mountPlain(NAMED);
  assert.deepEqual(plain.callbackPaths(), ['/from-file/callback']);
  await plain.unload();
  const plainOverridden = host({ profileDir: dir });
  plainOverridden.mountPlain({ ...NAMED, redirectPath: '/enterprise/callback' });
  assert.deepEqual(plainOverridden.callbackPaths(), ['/enterprise/callback']);
  await plainOverridden.unload();
});

const entries = { dev: 'https://dev-dop.corp.example', office: 'https://office-dop.corp.example' };
const zoned = {
  ...FILE_IAM,
  defaultProvider: 'route-1',
  gatewayCredentialGuideUrl: 'https://docs.corp.example/key',
  dev: { managedModels: { baseURL: 'https://dev.corp.example/v1' }, gatewayConsoleUrl: 'https://dev.corp.example/keys?new#key' },
  office: { managedModels: { baseURL: 'https://office.corp.example/api/v1' }, gatewayConsoleUrl: 'https://office.corp.example/console' },
};
const zoneRecord = (zone, origins = entries) => JSON.stringify({ schema: 1, zone, entries: origins, detectedAt: '2026-12-24T00:00:00Z' });

test('one IAM file selects the API and console together on each profile load, keeping shared settings', async (t) => {
  const dir = profile(t);
  const file = join(dir, PROFILE_ENTERPRISE_CONFIG_FILE);
  const record = join(dir, '.heluo-network-zone.json');
  writeFileSync(file, fileOf({ iam: zoned }, { networkZones: entries }));
  for (const zone of ['dev', 'office', 'dev']) {
    writeFileSync(record, zoneRecord(zone));
    const fx = host({ profileDir: dir });
    fx.mount({ ...NAMED, redirectPath: '/custom/callback' });
    const view = fx.provided.get('iam').getView();
    assert.equal(view.modelAccess.baseURL, zoned[zone].managedModels.baseURL);
    assert.equal(view.gatewayConsoleUrl, zoned[zone].gatewayConsoleUrl);
    assert.equal(view.gatewayCredentialGuideUrl, zoned.gatewayCredentialGuideUrl);
    assert.deepEqual(fx.callbackPaths(), ['/custom/callback']);
    await fx.unload();
  }
  const mock = host({ profileDir: dir });
  mock.mount({ ...NAMED, managedModels: { baseURL: 'http://127.0.0.1:8317/v1' } });
  assert.equal(mock.provided.get('iam').getView().modelAccess.baseURL, 'http://127.0.0.1:8317/v1');
  assert.equal(mock.provided.get('iam').getView().gatewayConsoleUrl, zoned.dev.gatewayConsoleUrl);
  await mock.unload();
  // The same profile can still load a single-address package without a zone record.
  rmSync(record);
  writeFileSync(file, fileOf({ iam: { ...FILE_IAM, ...zoned.dev } }));
  const single = host({ profileDir: dir });
  single.mount(NAMED);
  assert.equal(single.provided.get('iam').getView().modelAccess.baseURL, zoned.dev.managedModels.baseURL);
  assert.equal(single.provided.get('iam').getView().gatewayConsoleUrl, zoned.dev.gatewayConsoleUrl);
  await single.unload();
});

test('the standalone service refuses unresolved network groups without a selected gateway', () => {
  assert.throws(() => createIamService(zoned), { code: 'IAM_CONFIG_INVALID' });
});

test('zoned IAM never publishes a partial or guessed gateway on missing, invalid or stale input', (t) => {
  const dir = profile(t);
  const file = join(dir, PROFILE_ENTERPRISE_CONFIG_FILE);
  const record = join(dir, '.heluo-network-zone.json');
  const check = (pattern, row = NAMED) => {
    const fx = host({ profileDir: dir });
    refused(() => fx.mount(row), pattern);
    assert.equal(fx.provided.size, 0);
    assert.deepEqual(fx.routes, []);
  };
  writeFileSync(file, fileOf({ iam: zoned }, { networkZones: entries }));
  check(/network zone/u);
  for (const text of ['{', zoneRecord('lab'), zoneRecord('dev', { ...entries, office: 'https://stale.corp.example' })]) {
    writeFileSync(record, text);
    check(/network zone/u);
  }
  writeFileSync(record, zoneRecord('office'));
  writeFileSync(file, fileOf({ iam: { ...zoned, gatewayConsoleUrl: 'https://wrong.corp.example' } }, { networkZones: entries }));
  check(/gatewayConsoleUrl/u);
  for (const dev of [{}, { ...zoned.dev, gatewayConsoleUrl: 'not a URL' }, { ...zoned.dev, clientId: 'other' }]) {
    writeFileSync(file, fileOf({ iam: { ...zoned, dev } }, { networkZones: entries }));
    check(/dev/u);
  }
});

test('IAM ignores a file whose iam section still names a retired RP sign-out key, with a warning', async (t) => {
  const dir = profile(t);
  const warnings = [];
  t.mock.method(console, 'warn', (message) => warnings.push(String(message)));
  for (const key of ['logoutMode', 'endSessionEndpoint', 'postLogoutRedirectUri']) {
    warnings.length = 0;
    writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), fileOf({ iam: { ...FILE_IAM, [key]: 'https://iam.corp.example/retired-sentinel' } }));
    const fx = host({ profileDir: dir });
    fx.mount(NAMED);
    assert.equal(typeof fx.provided.get('iam')?.getSession, 'function', key);
    assert.equal(warnings.length, 1, key);
    assert.ok(warnings[0].includes(key), key);
    await fx.unload();
  }
});

test('IAM refuses to load when its row names the file and the profile has none, or one that cannot be trusted', async (t) => {
  const dir = profile(t);
  for (const [text, pattern] of [
    [undefined, /carries no \.heluo-enterprise-config\.json/u],
    ['{not json', /cannot be trusted \(invalid\)/u],
    [fileOf({ desktop: {} }), /no iam section/u],
    [JSON.stringify({ schema: 'heluo-enterprise-config/2', config: { iam: FILE_IAM } }), /schema/u],
  ]) {
    if (text === undefined) rmSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), { force: true });
    else writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), text);
    const fx = host({ profileDir: dir });
    refused(() => fx.mount(NAMED), pattern);
    assert.equal(fx.provided.size, 0, 'nothing is provided');
    assert.deepEqual(fx.routes, [], 'no route is registered');
  }
  // The Host reports a failed activation by the error's message alone, on the console and,
  // without the stack, in the diagnostics the Web UI shows: the message names the file and
  // the repair. (The Host validates a row itself and never mounts an invalid one, so it is the
  // file's section that reaches IAM with a fault.)
  const faulted = host({ profileDir: dir });
  writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), fileOf({ iam: { ...FILE_IAM, scopes: ['profile'] } }));
  assert.throws(() => faulted.mount(NAMED), (error) => {
    assert.equal(error.message, 'IAM configuration is invalid: scopes: scopes must include openid');
    return true;
  });
  const gone = host({ profileDir: profile(t) });
  rmSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE));
  assert.throws(() => gone.mount(NAMED), (error) => {
    assert.equal(error.message, `IAM configuration is invalid: config: this profile carries no ${PROFILE_ENTERPRISE_CONFIG_FILE}; rerun the employee installer`);
    return true;
  });
  // A Host that names no profile at all cannot have the file either.
  const nowhere = host();
  refused(() => nowhere.mount(NAMED), /carries no \.heluo-enterprise-config\.json/u);
  assert.equal(nowhere.provided.size, 0);
  // The same through the plain-embedding lookup.
  writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), fileOf({ desktop: {} }));
  refused(() => host({ profileDir: dir, lookup: true }).mount(NAMED), /no iam section/u);
});

test('IAM still validates what the file and the row add up to', (t) => {
  const dir = profile(t);
  // Confidential without a method and a reference: refused exactly as the same row would be.
  writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), fileOf({ iam: { ...FILE_IAM, authMode: 'confidential' } }));
  const fx = host({ profileDir: dir });
  assert.throws(() => fx.mount(NAMED), (error) => {
    assert.ok(error instanceof IamError);
    assert.equal(error.code, 'IAM_CONFIG_INVALID');
    assert.ok(error.details?.issues?.some((issue) => issue.path[0] === 'authMode'), JSON.stringify(error.details));
    return true;
  });
  assert.equal(fx.provided.size, 0);
  // The marker itself is a validated field, and the Host would not mount a row with a bad one.
  assert.equal('issues' in validateConfig({ configFrom: 'file' }), true);
  assert.equal(validateConfig({ configFrom: 'patch' }).value.configFrom, 'patch');
  assert.equal(validateConfig({}).value.configFrom, 'patch');
  assert.throws(() => fx.mount({ configFrom: 'file' }), /the Host would not mount an invalid row/u);
});

test('a row that does not name the file never reads it', async (t) => {
  const dir = profile(t);
  // A file whose section differs from the row. On the Host a later patch layer replaces the
  // row's configuration wholesale, so a row without the marker is all there is.
  writeFileSync(join(dir, PROFILE_ENTERPRISE_CONFIG_FILE), fileOf({ iam: { ...FILE_IAM, redirectPath: '/from-file/callback' } }));
  const row = host({ profileDir: dir });
  row.mount({ ...FILE_IAM, redirectPath: '/from-row/callback' });
  assert.deepEqual(row.callbackPaths(), ['/from-row/callback']);
  await row.unload();
  // And the public edition, a row without any configuration, loads on its defaults beside the file.
  const neutral = host({ profileDir: dir });
  neutral.mount({});
  assert.equal(typeof neutral.provided.get('iam')?.getSession, 'function');
  assert.deepEqual(neutral.callbackPaths(), ['/iam/callback']);
  const withoutFile = host({ profileDir: profile(t) });
  withoutFile.mount({});
  assert.deepEqual(neutral.callbackPaths(), withoutFile.callbackPaths());
  await neutral.unload();
  await withoutFile.unload();
});

test('the plugin injects profileContext, the one service it reads at activation', () => {
  assert.deepEqual(inject, ['profileContext']);
});
