import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, fork, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { apply as applyCredentials, setIamClientSecret } from '@heluo/forge-core-credentials-keychain';
import { BRIDGE_REF, DESKTOP_BRIDGE_REF } from '../src/bridge.mjs';
import { SESSION_RECORD_KEY } from '../src/cli-session.mjs';
import { refreshBaseId } from '../src/service-helpers.mjs';
import { DESKTOP_GRANT_KEY } from '../src/store.mjs';

const run = promisify(execFile);
const bin = fileURLToPath(new URL('../bin/heluo-forge.mjs', import.meta.url));

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'forge-cli-reader-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const log = join(directory, 'calls');
  const stub = `import { appendFileSync } from 'node:fs';
const mark = value => appendFileSync(process.env.TEST_READER_LOG, JSON.stringify(value) + '\\n');
let reads = 0;
const error = code => Object.assign(new Error('sensitive-placeholder ' + process.env.TEST_READER_LOG), {code});
export async function openCredentialReader(options) {
  mark({open:options});
  if (process.env.TEST_OPEN_ERROR) throw error(process.env.TEST_OPEN_ERROR);
  return {
    async readRecord(key) { mark({read:key}); if (process.env.TEST_READ_ERROR) throw error(process.env.TEST_READ_ERROR); reads++; if (reads > 1 && process.env.TEST_RECHECK_ERROR) throw error(process.env.TEST_RECHECK_ERROR); return JSON.parse((reads > 1 && process.env.TEST_RECORD_AFTER !== undefined ? process.env.TEST_RECORD_AFTER : process.env.TEST_RECORD) || 'null'); },
    async readIamSession(selectBinding, {desktop} = {}) {
      const record = await this.readRecord(desktop ? ${JSON.stringify(DESKTOP_GRANT_KEY)} : ${JSON.stringify(SESSION_RECORD_KEY)});
      return { record, clientSecretCurrent: selectBinding(record) === undefined };
    },
    async resolve(key) { mark({resolve:key}); if (process.env.TEST_RESOLVE_ERROR) throw error(process.env.TEST_RESOLVE_ERROR); return {value:'placeholder-capability'}; },
    async close() { mark({close:true}); },
  };
}`;
  const loader = `import { registerHooks } from 'node:module';
const stub = ${JSON.stringify(`data:text/javascript,${encodeURIComponent(stub)}`)};
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === '@heluo/forge-core-credentials-keychain') return {url: stub, shortCircuit:true};
  return nextResolve(specifier, context);
}});`;
  const hook = join(directory, 'hook.mjs');
  await writeFile(hook, loader);
  const env = { ...process.env, TEST_READER_LOG: log, HELUO_FORGE_STORE_DIRECTORY: directory,
    HELUO_FORGE_KEYCHAIN_SERVICE: 'fixture-service', HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX: 'fixture-prefix' };
  delete env.HELUO_FORGE_IAM_URL;
  delete env.HELUO_IAM_DESKTOP;
  Object.assign(env, options);
  // `--import` takes a specifier, not a shell argument: an absolute Windows path
  // is read as a `c:` URL and the child dies with ERR_UNSUPPORTED_ESM_URL_SCHEME
  // before the CLI runs. A file URL is the portable spelling on every platform.
  const hookUrl = pathToFileURL(hook).href;
  const invoke = (...args) => run(process.execPath, ['--import', hookUrl, bin, ...args], { env });
  return { directory, env, log, invoke, cli: (...args) => invoke('auth', ...args) };
}

const grant = { kind: 'grant', payload: { version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'), clientId: 'fixture', scope: 'openid', obtainedAt: '2026-01-01T00:00:00.000Z', subject: 'E1001', issuer: 'https://iam.corp.example',
  refreshToken: 'placeholder-refresh', accessToken: 'placeholder-access', accessExpiresAt: '2099-01-01T00:00:00.000Z' } };

test('desktop delivery verification is silent, read-only and matches the current bound credential', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forge-cli-delivery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'store');
  const scope = { issuer: 'https://iam.corp.example', clientId: 'fixture', method: 'client_secret_post', ref: 'fixture-desktop' };
  const digest = (issuer) => createHash('sha256').update(JSON.stringify([issuer, scope.clientId, scope.method, scope.ref])).digest('hex');
  const verify = (expected) => run(process.execPath, [bin, '--verify-delivery-client-secret', scope.ref, expected], {
    env: { HELUO_FORGE_STORE_DIRECTORY: directory, NODE_NO_WARNINGS: '1' },
  });
  const denied = { code: 4, stdout: '', stderr: '' };
  await assert.rejects(verify(digest(scope.issuer)), { code: 4, stdout: '' });
  await assert.rejects(lstat(directory), { code: 'ENOENT' });
  await setIamClientSecret(scope, 'synthetic-first-value', { directory });
  const files = await readFile(join(directory, 'credentials.sqlite'));
  const verified = await verify(digest(scope.issuer));
  assert.deepEqual(verified, { stdout: '', stderr: '' });
  assert.deepEqual(await readFile(join(directory, 'credentials.sqlite')), files);
  await setIamClientSecret(scope, 'synthetic-rotated-value', { directory });
  assert.deepEqual(await verify(digest(scope.issuer)), { stdout: '', stderr: '' });
  await assert.rejects(verify(digest('https://other-iam.corp.example')), denied);
});

test('confidential CLI rechecks the session after its SQLite read retries', async (t) => {
  const marker = Buffer.alloc(32, 5).toString('base64url');
  for (const [name, change, bridge, expected] of [
    ['pending sign-out', { signOutOperation: { id: marker, version: 1, state: 'pending' } }, false, 'IAM_INVALID_GRANT'],
    ['pending refresh', { refreshOperation: { id: marker, base: marker, version: 1, state: 'pending' } }, false, 'IAM_REAUTH_REQUIRED'],
    ['replaced bridge session', { sessionInstanceId: marker }, true, 'IAM_CREDENTIALS_UNAVAILABLE'],
  ]) await t.test(name, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'forge-cli-auth-read-'));
    let closeCredentials;
    t.after(async () => {
      try { await closeCredentials?.(); }
      finally { await rm(directory, { recursive: true, force: true }); }
    });
    const storeDirectory = join(directory, 'store');
    const services = new Map();
    closeCredentials = applyCredentials({
      get: (name) => services.get(name),
      provide(name, service) { services.set(name, service); return () => services.delete(name); },
      effect: (activate) => activate(),
    }, { storeDirectory });
    const credentials = services.get('credentials');
    const source = services.get('iam-client-secret-source');
    const { issuer, clientId } = grant.payload;
    const scope = { issuer, clientId, ref: 'cli-fixture', method: 'client_secret_post' };
    await setIamClientSecret(scope, 'synthetic-client-secret', { directory: storeDirectory });
    const { revision } = await source.read(scope);
    const payload = { ...grant.payload, version: 2,
      authContext: { mode: 'confidential', method: scope.method, secretRef: scope.ref, secretRevision: revision } };
    await credentials.modifyRecord(SESSION_RECORD_KEY, () => ({ kind: 'grant', payload }));

    const env = { HELUO_FORGE_STORE_DIRECTORY: storeDirectory, NODE_NO_WARNINGS: '1' };
    if (bridge) {
      await credentials.set(BRIDGE_REF, 'synthetic-bridge-capability');
      const server = createServer((_req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ token: payload.accessToken }));
      });
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      t.after(() => new Promise((resolve) => server.close(resolve)));
      env.HELUO_FORGE_IAM_URL = `http://127.0.0.1:${server.address().port}`;
      const active = await run(process.execPath, [bin, 'auth', 'token'], { env });
      assert.equal(active.stdout, `${payload.accessToken}\n`);
    }

    // Inject SQLite contention at the secret read. Keep it busy until the
    // writer has committed, so the reader must retry with the current grant.
    const hook = `import { StatementSync } from 'node:sqlite';
let paused = false;
let committed = false;
process.on('message', () => { committed = true; });
const get = StatementSync.prototype.get;
StatementSync.prototype.get = function (...args) {
  if (!committed && args[0]?.endsWith?.('/record/iam-client-secret/cli-fixture')) {
    if (!paused) { paused = true; process.send('secret-read-paused'); }
    throw Object.assign(new Error('synthetic database contention'), { errcode: 5 });
  }
  return get.apply(this, args);
};`;
    const child = fork(bin, ['auth', 'token', '--json'], {
      execArgv: ['--import', `data:text/javascript,${encodeURIComponent(hook)}`],
      env,
      silent: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const exited = once(child, 'close');
    try {
      const [message] = await once(child, 'message', { signal: AbortSignal.timeout(8000) });
      assert.equal(message, 'secret-read-paused');
      await credentials.modifyRecord(SESSION_RECORD_KEY, (current) => ({ ...current, payload: { ...current.payload, ...change } }));
      child.send('session-write-committed');
      const [code] = await exited;
      assert.equal(stdout, '');
      assert.equal(code, bridge ? 4 : 3);
      assert.equal(JSON.parse(stderr).error.code, expected);
    } finally {
      child.kill();
      await exited;
    }
    if (bridge) {
      await setIamClientSecret(scope, 'synthetic-client-secret', { directory: storeDirectory });
      await assert.rejects(run(process.execPath, [bin, 'auth', 'token', '--json'], { env }), (error) => {
        assert.equal(error.stdout, '');
        assert.equal(error.code, 4);
        assert.equal(JSON.parse(error.stderr).error.code, 'IAM_CREDENTIALS_UNAVAILABLE');
        return true;
      });
    }
  });
});

test('managed secret write verifies current binding and installation after reading input', { timeout: 10_000 }, async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'forge-cli-management-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const directory = join(home, 'credentials');
  const registry = join(home, 'registry');
  const profileDir = join(home, 'profiles', 'web');
  await Promise.all([registry, profileDir, directory, directory + '.keys'].map((path) =>
    mkdir(path, { recursive: true, mode: 0o700 })));
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const bindingId = '9f678daa-fcf7-48f9-9990-acd13dcb12ae';
  const installId = 'fixture-install';
  const installRecordPath = join(profileDir, '.heluo-enterprise-install.json');
  const entryPath = join(profileDir, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  const installRecord = '{}\n';
  const entry = await readFile(bin);
  await mkdir(dirname(entryPath), { recursive: true });
  const proof = async (placeholder) => {
    const path = await realpath(placeholder);
    const { dev, ino } = await lstat(path, { bigint: true });
    return { path, identity: BigInt.asUintN(64, dev) + ':' + BigInt.asUintN(64, ino) };
  };
  const registration = JSON.stringify({
    schema: 2, profileDir, profileRootIdentity: (await proof(home)).identity, session: 'web', installId,
    installRecordSha256: digest(installRecord), entrySha256: digest(entry),
  });
  const configPath = join(profileDir, 'cordis.patch.yml');
  const config = '{}\n';
  const binding = JSON.stringify({
    schema: 2, installId, bindingId, directory, service: 'heluo-forge', accountPrefix: 'iam',
    dataDirectory: await proof(directory), keyDirectory: await proof(directory + '.keys'),
    inputs: { [configPath]: digest(config) },
  });
  const activation = join(profileDir, '.heluo-iam-cli-binding.json');
  const activate = (id) => writeFile(activation, JSON.stringify({ bindingId: id }));
  await Promise.all([
    writeFile(join(registry, 'web.json'), registration),
    writeFile(join(profileDir, '.heluo-iam-cli-target.json'), registration),
    writeFile(join(profileDir, `.heluo-iam-cli-binding-${bindingId}.json`), binding),
    writeFile(configPath, config),
    writeFile(installRecordPath, installRecord),
    writeFile(entryPath, entry),
    activate(bindingId),
  ]);
  const scope = { issuer: 'https://iam.corp.example', clientId: 'fixture', method: 'client_secret_post', ref: 'fixture-managed-secret' };
  const input = 'synthetic-management-fixture';
  const management = JSON.stringify({
    registry, session: 'web', bindingId, registrationSha256: digest(registration), bindingSha256: digest(binding),
  });
  const legacySelected = join(home, 'legacy-selected');
  const legacyCalled = join(home, 'legacy-called');
  const legacy = `import { writeFileSync } from 'node:fs';
    // The old interface accepts an options object without recognizing the managed proof.
    export async function setIamClientSecret() { writeFileSync(${JSON.stringify(legacyCalled)}, 'called'); }`;
  const signalInput = `import { existsSync } from 'node:fs';
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === '@heluo/forge-core-credentials-keychain' && existsSync(${JSON.stringify(legacySelected)})) {
        return { url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(legacy))}, shortCircuit: true };
      }
      return next(specifier, context);
    } });
    const stdin = process.stdin;
    const iterate = stdin[Symbol.asyncIterator].bind(stdin);
    stdin[Symbol.asyncIterator] = () => { process.send('reading'); return iterate(); };`;
  async function submit(beforeInput, { marked = false, includeProof = true, invalid = false } = {}) {
    const child = fork(bin, [
      ...(marked ? ['--managed-client-secret'] : []),
      'client-secret', 'set', '--issuer', scope.issuer, '--client-id', scope.clientId,
      '--method', scope.method, '--ref', scope.ref,
      ...(invalid ? ['--unknown-option'] : []),
    ], { execArgv: ['--import', 'data:text/javascript,' + encodeURIComponent(signalInput)], env: {
      SystemRoot: process.env.SystemRoot, HELUO_FORGE_STORE_DIRECTORY: directory,
      HELUO_FORGE_KEYCHAIN_SERVICE: 'heluo-forge', HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX: 'iam',
      HELUO_FORGE_CLI_MANAGEMENT: includeProof ? management : undefined,
    }, silent: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const closed = once(child, 'close');
    try {
      if (beforeInput !== undefined) {
        await Promise.race([once(child, 'message'), closed.then(() => assert.fail('CLI exited before reading stdin'))]);
        await beforeInput();
      }
    } finally {
      child.stdin.end(input);
    }
    const [code] = await closed;
    return { code, stdout, stderr };
  }
  const assertRefused = async (beforeInput, options) => {
    const { code, stdout, stderr } = await submit(beforeInput, options);
    assert.equal(code, 4);
    assert.equal(stdout, '');
    assert.match(stderr, /IAM_CLI_BINDING_MISMATCH/u);
    await assert.rejects(readFile(join(directory, 'credentials.sqlite')), { code: 'ENOENT' });
  };
  await assertRefused(() => activate('c70b075f-3ea1-4967-bc34-88637ad91368'));
  await activate(bindingId);
  await assertRefused(() => rm(installRecordPath));
  await writeFile(installRecordPath, installRecord);
  await assertRefused(() => writeFile(entryPath, '// updated IAM entry\n'));
  await writeFile(entryPath, entry);
  const installationLease = join(registry, '.web.lock');
  await assertRefused(async () => {
    await mkdir(installationLease);
    await writeFile(join(installationLease, `${process.pid}-abcdef`), '');
  });
  await rm(installationLease, { recursive: true });
  await assertRefused(async () => {
    await writeFile(legacySelected, '');
    await rm(join(registry, 'web.json'));
    await rm(join(profileDir, '.heluo-iam-cli-target.json'));
  });
  await assertRefused();
  await assert.rejects(readFile(legacyCalled), { code: 'ENOENT' });
  // An in-flight older CLI can resolve the upgraded keychain after withdrawal.
  await assert.rejects(setIamClientSecret(scope, input, {
    directory, service: 'heluo-forge', accountPrefix: 'iam', cliManagement: management,
  }), { code: 'IAM_CLI_BINDING_MISMATCH' });
  await assert.rejects(readFile(join(directory, 'credentials.sqlite')), { code: 'ENOENT' });
  await rm(legacySelected);
  await writeFile(join(registry, 'web.json'), registration);
  await writeFile(join(profileDir, '.heluo-iam-cli-target.json'), registration);
  await assertRefused(undefined, { marked: true, includeProof: false });
  const invalid = await submit(undefined, { marked: true, invalid: true });
  assert.equal(invalid.code, 65, invalid.stderr);
  assert.equal(invalid.stdout, '');
  const provisioned = await submit(undefined, { marked: true });
  assert.equal(provisioned.code, 0, provisioned.stderr);
  assert.match(provisioned.stdout, /已预置/u);
  assert.doesNotMatch(provisioned.stdout + provisioned.stderr, /synthetic-management-fixture/u);
  const services = new Map();
  const close = applyCredentials({
    get: (name) => services.get(name),
    provide(name, service) { services.set(name, service); return () => services.delete(name); },
    effect: (activate) => activate(),
  }, { storeDirectory: directory });
  try {
    assert.equal((await services.get('iam-client-secret-source').read(scope)).value, input);
  } finally {
    await close();
  }
});

test('CLI opens the shared reader with its namespace, preserves output and closes it', async (t) => {
  const f = await fixture(t, { TEST_RECORD: JSON.stringify(grant) });
  const whoami = await f.cli('whoami', '--json');
  assert.equal(JSON.parse(whoami.stdout).principal.subject, 'E1001');
  assert.doesNotMatch(whoami.stdout, /placeholder-access|placeholder-refresh/);
  assert.equal((await f.cli('token')).stdout, 'placeholder-access\n');
  const calls = (await readFile(f.log, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls[0], { open: { directory: f.directory, service: 'fixture-service', accountPrefix: 'fixture-prefix' } });
  assert.equal(calls.filter((x) => x.close).length, 2);
});

test('the product CLI reads only the IAM grant for the selected presentation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'forge-cli-presentation-'));
  const services = new Map();
  const close = applyCredentials({
    get: (name) => services.get(name),
    provide(name, service) { services.set(name, service); return () => services.delete(name); },
    effect: (activate) => activate(),
  }, { storeDirectory: directory });
  t.after(async () => {
    try { await close(); }
    finally { await rm(directory, { recursive: true, force: true }); }
  });
  const credentials = services.get('credentials');
  await credentials.modifyRecord(SESSION_RECORD_KEY, () => grant);
  const invoke = (desktopEnv, ...args) => {
    const env = { HELUO_FORGE_STORE_DIRECTORY: directory, NODE_NO_WARNINGS: '1' };
    if (desktopEnv !== undefined) env.HELUO_IAM_DESKTOP = desktopEnv;
    return run(process.execPath, [bin, ...args], { env });
  };
  const whoami = async (desktopEnv, ...selector) =>
    JSON.parse((await invoke(desktopEnv, ...selector, 'auth', 'whoami', '--json')).stdout);

  assert.equal((await whoami('1')).signedIn, false);
  assert.equal((await whoami(undefined, '--session', 'desktop')).status, 'signed-out');
  await assert.rejects(invoke(undefined, '--session', 'desktop', 'auth', 'token', '--json'), (error) => {
    assert.equal(error.code, 2);
    assert.equal(error.stdout, '');
    assert.equal(JSON.parse(error.stderr).error.code, 'IAM_NOT_SIGNED_IN');
    return true;
  });
  await credentials.modifyRecord(DESKTOP_GRANT_KEY, () => ({
    kind: 'grant', payload: { ...grant.payload, subject: 'desktop-fixture', accessToken: 'synthetic-desktop-access' },
  }));
  assert.equal((await whoami('1')).principal.subject, 'desktop-fixture');
  assert.equal((await whoami(undefined)).principal.subject, grant.payload.subject);
  assert.equal((await whoami('0')).principal.subject, grant.payload.subject);
  assert.equal((await whoami('0', '--session', 'desktop')).principal.subject, 'desktop-fixture');
  assert.equal((await whoami('1', '--session', 'web')).principal.subject, grant.payload.subject);
  assert.equal((await invoke('0', '--session', 'desktop', 'auth', 'token', '--json')).stdout, 'synthetic-desktop-access\n');
  assert.equal((await invoke('1', '--session', 'web', 'auth', 'token')).stdout, 'placeholder-access\n');
});

test('invalid auth syntax fails with usage before opening the credential reader', async (t) => {
  for (const args of [
    ['--session'],
    ['--session', 'auth', 'whoami'],
    ['--session', 'mobile', 'auth', 'whoami'],
    ['--session=desktop', 'auth', 'whoami'],
    ['--session', 'web', '--session', 'desktop', 'auth', 'token'],
    ['--session', 'web', 'auth', 'token', '--session', 'desktop'],
    ['auth', '--session', 'desktop', 'whoami'],
    ['auth', 'whoami', '--session', 'desktop'],
    ['auth', 'whoami', '--json', '--json'],
    ['auth', '--json', 'token'],
    ['auth', 'token', '--unknown'],
    ['auth', 'token', 'unexpected'],
    ['--session', 'desktop', 'client-secret', 'set'],
  ]) await t.test(args.join(' '), async (t) => {
    const f = await fixture(t, { TEST_OPEN_ERROR: 'CRED_KEY_UNAVAILABLE' });
    await assert.rejects(f.invoke(...args), (error) => {
      assert.equal(error.code, 64);
      assert.equal(error.stdout, '');
      assert.match(error.stderr, /用法/u);
      return true;
    });
    await assert.rejects(readFile(f.log), { code: 'ENOENT' });
  });
});

test('offline key and decrypt errors preserve codes without exposing exception text', async (t) => {
  for (const [field, code] of [['TEST_OPEN_ERROR', 'CRED_KEY_UNAVAILABLE'], ['TEST_READ_ERROR', 'CRED_DECRYPT_FAILED'], ['TEST_READ_ERROR', 'SECRET_UNTRUSTED_CODE']]) {
    const f = await fixture(t, { [field]: code });
    await assert.rejects(f.cli('whoami', '--json'), (error) => {
      assert.equal(error.code, 4);
      assert.equal(JSON.parse(error.stderr).error.code, code.startsWith('CRED_') ? code : 'IAM_CREDENTIALS_UNAVAILABLE');
      assert.doesNotMatch(error.stderr, /sensitive-placeholder|SECRET_UNTRUSTED_CODE/);
      return true;
    });
    if (field === 'TEST_READ_ERROR') assert.match(await readFile(f.log, 'utf8'), /"close":true/);
  }
});

test('CLI identifies a store directory conflict without exposing paths or unknown errors', async (t) => {
  for (const [input, code, message] of [
    ['CRED_STORE_PATH_CONFLICT', 'CRED_STORE_PATH_CONFLICT', '凭据存储目录不可用或存在冲突，请核对 Host 和 CLI 的存储目录设置。'],
    ['SECRET_UNTRUSTED_CODE', 'IAM_CREDENTIALS_UNAVAILABLE', '凭据存储不可用或读取失败'],
  ]) {
    const f = await fixture(t, { TEST_OPEN_ERROR: input });
    await assert.rejects(f.cli('whoami', '--json'), (error) => {
      assert.equal(error.code, 4);
      assert.equal(error.stdout, '');
      assert.deepEqual(JSON.parse(error.stderr), { error: { code, message } });
      assert.doesNotMatch(error.stderr, /sensitive-placeholder|SECRET_UNTRUSTED_CODE/);
      assert.equal(error.stderr.includes(f.directory), false);
      return true;
    });
  }
});

test('real CLI reports a conflicting key directory without exposing its path', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forge-cli-path-conflict-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'store');
  await mkdir(`${directory}.keys`, { mode: 0o700 });
  await writeFile(join(`${directory}.keys`, 'credentials.sqlite'), 'synthetic', { mode: 0o600 });
  const env = { ...process.env, NODE_NO_WARNINGS: '1', HELUO_FORGE_STORE_DIRECTORY: directory,
    HELUO_FORGE_KEYCHAIN_SERVICE: 'heluo-forge', HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX: 'iam' };
  await assert.rejects(run(process.execPath, [bin, 'auth', 'whoami', '--json'], { env }), (error) => {
    assert.equal(error.code, 4);
    assert.equal(error.stdout, '');
    const result = JSON.parse(error.stderr).error;
    assert.equal(result.code, 'CRED_STORE_PATH_CONFLICT');
    assert.match(result.message, /存储目录.*存在冲突/);
    assert.equal(error.stderr.includes(root), false);
    return true;
  });
});

test('bridge retains Host access, uses the selected capability and closes reader', async (t) => {
  const f = await fixture(t, { TEST_RECORD: JSON.stringify(grant), HELUO_IAM_DESKTOP: '0' });
  let received;
  const server = createServer((req, res) => { received = req.headers.authorization; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ token: 'placeholder-access' })); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  f.env.HELUO_FORGE_IAM_URL = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await f.cli('token')).stdout, 'placeholder-access\n');
  assert.equal((await f.invoke('--session', 'desktop', 'auth', 'token', '--json')).stdout, 'placeholder-access\n');
  assert.equal(received, 'Bearer placeholder-capability');
  const calls = (await readFile(f.log, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls.filter((entry) => entry.read).map((entry) => entry.read),
    [SESSION_RECORD_KEY, SESSION_RECORD_KEY, DESKTOP_GRANT_KEY, DESKTOP_GRANT_KEY]);
  assert.deepEqual(calls.filter((entry) => entry.resolve).map((entry) => entry.resolve), [BRIDGE_REF, DESKTOP_BRIDGE_REF]);
  assert.equal(calls.filter((entry) => entry.close).length, 2);
});

test('offline signed-out and expired sessions retain CLI status and exit codes', async (t) => {
  const signedOut = await fixture(t);
  assert.equal(JSON.parse((await signedOut.cli('whoami', '--json')).stdout).status, 'signed-out');
  await assert.rejects(signedOut.cli('token'), (error) => error.code === 2 && /IAM_NOT_SIGNED_IN/.test(error.stderr));
  const expired = await fixture(t, { TEST_RECORD: JSON.stringify({ ...grant, payload: { ...grant.payload, accessExpiresAt: '2000-01-01T00:00:00.000Z' } }) });
  await assert.rejects(expired.cli('token'), (error) => error.code === 3 && /IAM_REAUTH_REQUIRED/.test(error.stderr) && error.stdout === '');
});

test('bridge rejection does not fall back to stored access token', async (t) => {
  const f = await fixture(t, { TEST_RECORD: JSON.stringify(grant) });
  const server = createServer((req, res) => { res.writeHead(401); res.end(); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  f.env.HELUO_FORGE_IAM_URL = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(f.cli('token'), (error) => error.code === 4 && /IAM_BRIDGE_UNAUTHORIZED/.test(error.stderr) && error.stdout === '');
});

test('bridge preserves documented IAM errors without exposing an untrusted response body', async (t) => {
  const f = await fixture(t, { TEST_RECORD: JSON.stringify(grant) });
  let response;
  const server = createServer((_req, res) => {
    res.writeHead(response.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: response.code, message: 'sensitive-placeholder' } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  f.env.HELUO_FORGE_IAM_URL = `http://127.0.0.1:${server.address().port}`;
  for (const [status, code, exitCode, expected] of [
    [401, 'IAM_REAUTH_REQUIRED', 3, 'IAM_REAUTH_REQUIRED'],
    [401, 'IAM_INVALID_GRANT', 3, 'IAM_INVALID_GRANT'],
    [401, 'IAM_NOT_SIGNED_IN', 2, 'IAM_NOT_SIGNED_IN'],
    [503, 'IAM_CREDENTIALS_UNAVAILABLE', 4, 'IAM_CREDENTIALS_UNAVAILABLE'],
    [503, 'SENSITIVE_UNTRUSTED', 4, 'IAM_HOST_REJECTED'],
    [503, 'IAM_REAUTH_REQUIRED', 4, 'IAM_HOST_REJECTED'],
  ]) {
    response = { status, code };
    await assert.rejects(f.cli('token', '--json'), (error) => {
      assert.equal(error.code, exitCode);
      assert.equal(error.stdout, '');
      assert.equal(JSON.parse(error.stderr).error.code, expected);
      assert.doesNotMatch(error.stderr, /sensitive-placeholder|SENSITIVE_UNTRUSTED/);
      return true;
    });
  }
});

test('reader defaults are delegated to the package without legacy backend options', async (t) => {
  const f = await fixture(t);
  delete f.env.HELUO_FORGE_STORE_DIRECTORY;
  delete f.env.HELUO_FORGE_KEYCHAIN_SERVICE;
  delete f.env.HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX;
  f.env.HELUO_FORGE_CREDENTIALS_FILE = '/unused';
  f.env.HELUO_FORGE_ALLOW_UNVETTED = '1';
  await f.cli('whoami');
  const [first] = (await readFile(f.log, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(first, { open: { service: 'heluo-forge', accountPrefix: 'iam' } });
});

test('bridge capability read preserves safe storage error and closes reader', async (t) => {
  const f = await fixture(t, { TEST_RECORD: JSON.stringify(grant), TEST_RESOLVE_ERROR: 'CRED_DECRYPT_FAILED' });
  f.env.HELUO_FORGE_IAM_URL = 'http://127.0.0.1:1';
  await assert.rejects(f.cli('token', '--json'), (error) => {
    assert.equal(error.code, 4);
    assert.equal(JSON.parse(error.stderr).error.code, 'CRED_DECRYPT_FAILED');
    assert.doesNotMatch(error.stderr, /sensitive-placeholder/);
    return true;
  });
  assert.match(await readFile(f.log, 'utf8'), /"close":true/);
});


test('bridge refuses a pending sign-out before contacting Host', async (t) => {
  const pending = { ...grant, payload: { ...grant.payload,
    signOutOperation: { version: 1, state: 'pending', id: Buffer.alloc(32, 2).toString('base64url') } } };
  const f = await fixture(t, { TEST_RECORD: JSON.stringify(pending) });
  let calls = 0;
  const server = createServer((_req, res) => { calls++; res.end(JSON.stringify({ token: 'synthetic-stale' })); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  f.env.HELUO_FORGE_IAM_URL = `http://127.0.0.1:${server.address().port}`;
  await assert.rejects(f.cli('token'), (error) => error.stdout === '' && error.code !== 0);
  assert.equal(calls, 0);
});

test('bridge may observe a pending refresh, but only returns its completed current session', async (t) => {
  const marker = { version: 1, state: 'pending', id: Buffer.alloc(32, 3).toString('base64url'), base: Buffer.alloc(32, 4).toString('base64url') };
  const before = { kind: 'grant', payload: { ...grant.payload, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'),
    accessToken: 'synthetic-old', refreshToken: 'synthetic-old-refresh', refreshOperation: marker } };
  const completed = { kind: 'grant', payload: { ...before.payload, accessToken: 'synthetic-new', refreshToken: 'synthetic-new-refresh',
    refreshOperation: { ...marker, state: 'complete' } } };
  let requests = 0;
  let hostToken = 'synthetic-new';
  const server = createServer((_req, res) => {
    requests++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ token: hostToken }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const offline = await fixture(t, { TEST_RECORD: JSON.stringify(before) });
  await assert.rejects(offline.cli('token'), (error) => error.code === 3 && error.stdout === '');
  assert.equal(requests, 0);

  const success = await fixture(t, { TEST_RECORD: JSON.stringify(before), TEST_RECORD_AFTER: JSON.stringify(completed) });
  success.env.HELUO_FORGE_IAM_URL = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await success.cli('token')).stdout, 'synthetic-new\n');
  assert.equal(requests, 1);

  for (const [name, latest] of [
    ['still pending', before],
    ['different refresh', { ...completed, payload: { ...completed.payload, refreshOperation: { ...completed.payload.refreshOperation, id: Buffer.alloc(32, 8).toString('base64url') } } }],
    ['different refresh base', { ...completed, payload: { ...completed.payload, refreshOperation: { ...completed.payload.refreshOperation, base: Buffer.alloc(32, 6).toString('base64url') } } }],
    ['unchanged refresh token', { ...completed, payload: { ...completed.payload, refreshToken: before.payload.refreshToken } }],
    ['changed session', { ...completed, payload: { ...completed.payload, sessionInstanceId: Buffer.alloc(32, 9).toString('base64url') } }],
    ['pending sign-out', { ...completed, payload: { ...completed.payload, signOutOperation: { version: 1, state: 'pending', id: Buffer.alloc(32, 2).toString('base64url') } } }],
  ]) await t.test(name, async (t) => {
    const f = await fixture(t, { TEST_RECORD: JSON.stringify(before), TEST_RECORD_AFTER: JSON.stringify(latest) });
    f.env.HELUO_FORGE_IAM_URL = success.env.HELUO_FORGE_IAM_URL;
    await assert.rejects(f.cli('token'), (error) => error.code !== 0 && error.stdout === '');
  });

  hostToken = 'synthetic-old';
  const stale = await fixture(t, { TEST_RECORD: JSON.stringify(before), TEST_RECORD_AFTER: JSON.stringify(completed) });
  stale.env.HELUO_FORGE_IAM_URL = success.env.HELUO_FORGE_IAM_URL;
  await assert.rejects(stale.cli('token'), (error) => error.code !== 0 && error.stdout === '');
});

test('bridge rechecks stored session before returning Host token', async (t) => {
  const cases = [
    ['pending', JSON.stringify({ ...grant, payload: { ...grant.payload, signOutOperation: { state: 'pending' } } })],
    ['deleted', 'null'],
    ['replaced', JSON.stringify({ ...grant, payload: { ...grant.payload, subject: 'new-subject' } })],
    ['unavailable', undefined],
  ];
  for (const [name, after] of cases) await t.test(name, async (t) => {
    const f = await fixture(t, { TEST_RECORD: JSON.stringify(grant), ...(after === undefined ? { TEST_RECHECK_ERROR: 'CRED_DECRYPT_FAILED' } : { TEST_RECORD_AFTER: after }) });
    let calls = 0;
    const server = createServer((_req, res) => { calls++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ token: 'synthetic-stale' })); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    f.env.HELUO_FORGE_IAM_URL = `http://127.0.0.1:${server.address().port}`;
    await assert.rejects(f.cli('token'), (error) => error.stdout === '' && error.code !== 0);
    assert.equal(calls, 1);
  });
});

test('bridge rejects unsafe URL and redirects without disclosing capability', async (t) => {
  const f = await fixture(t, { TEST_RECORD: JSON.stringify(grant) });
  let requests = 0;
  const sink = createServer((_req, res) => { requests++; res.end(); });
  await new Promise((resolve) => sink.listen(0, '0.0.0.0', resolve));
  t.after(() => new Promise((resolve) => sink.close(resolve)));
  const port = sink.address().port;
  const withUserinfo = new URL(`http://127.0.0.1:${port}`);
  withUserinfo.username = 'user';
  withUserinfo.password = 'pass';
  for (const url of [`http://0.0.0.0:${port}`, withUserinfo.href, `file:///tmp/no-bridge`]) {
    f.env.HELUO_FORGE_IAM_URL = url;
    await assert.rejects(f.cli('token'), (error) => error.stdout === '' && error.code !== 0);
  }
  assert.equal(requests, 0);
  const redirect = createServer((_req, res) => { res.writeHead(307, { location: `http://127.0.0.1:${port}/target` }); res.end(); });
  await new Promise((resolve) => redirect.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => redirect.close(resolve)));
  f.env.HELUO_FORGE_IAM_URL = `http://127.0.0.1:${redirect.address().port}`;
  await assert.rejects(f.cli('token'), (error) => error.stdout === '' && error.code !== 0);
  assert.equal(requests, 0);
});

test('bridge accepts a verified refresh of the same session only when Host returns its current token', async (t) => {
  const identity = { version: 1, issuer: 'https://iam.corp.example', subject: 'E1001', clientId: 'fixture',
    scope: 'openid', obtainedAt: '2026-01-01T00:00:00.000Z', sessionInstanceId: Buffer.alloc(32, 7).toString('base64url') };
  const before = { kind: 'grant', payload: { ...identity, accessToken: 'synthetic-old', refreshToken: 'synthetic-old-refresh', accessExpiresAt: '2020-01-01T00:00:00.000Z' } };
  const operationId = Buffer.alloc(32, 3).toString('base64url');
  const after = { kind: 'grant', payload: { ...before.payload, accessToken: 'synthetic-new', refreshToken: 'synthetic-new-refresh', accessExpiresAt: '2099-01-01T00:00:00.000Z',
    refreshOperation: { version: 1, state: 'complete', id: operationId, base: refreshBaseId(before.payload, operationId) } } };
  let token = 'synthetic-new';
  const server = createServer((_req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ token })); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  const valid = await fixture(t, { TEST_RECORD: JSON.stringify(before), TEST_RECORD_AFTER: JSON.stringify(after) });
  valid.env.HELUO_FORGE_IAM_URL = url;
  assert.equal((await valid.cli('token')).stdout, 'synthetic-new\n');
  for (const [name, changed, returned] of [
    ['stale host token', after, 'synthetic-old'],
    ['session replaced', { ...after, payload: { ...after.payload, sessionInstanceId: Buffer.alloc(32, 8).toString('base64url') } }, 'synthetic-new'],
    ['identity changed', { ...after, payload: { ...after.payload, issuer: 'https://other.corp.example' } }, 'synthetic-new'],
    ['refresh pending', { ...after, payload: { ...after.payload, refreshOperation: { state: 'pending' } } }, 'synthetic-new'],
    ['sign-out pending', { ...after, payload: { ...after.payload, signOutOperation: { state: 'pending' } } }, 'synthetic-new'],
    ['malformed completed refresh', { ...after, payload: { ...after.payload, refreshOperation: { state: 'complete' } } }, 'synthetic-new'],
    ['expired latest', { ...after, payload: { ...after.payload, accessExpiresAt: '2020-01-01T00:00:00.000Z' } }, 'synthetic-new'],
    ['no identity proof', { ...after, payload: { ...after.payload, sessionInstanceId: undefined } }, 'synthetic-new'],
  ]) await t.test(name, async (t) => {
    token = returned;
    const f = await fixture(t, { TEST_RECORD: JSON.stringify(before), TEST_RECORD_AFTER: JSON.stringify(changed) });
    f.env.HELUO_FORGE_IAM_URL = url;
    await assert.rejects(f.cli('token'), (error) => error.stdout === '' && error.code !== 0);
  });
});

test('invalid grant and malformed refresh marker are refused before contacting bridge', async (t) => {
  let calls = 0;
  const server = createServer((_req, res) => { calls++; res.end(JSON.stringify({ token: 'placeholder-access' })); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const valid = { ...grant.payload, version: 1, clientId: 'fixture', scope: 'openid', obtainedAt: '2026-01-01T00:00:00.000Z' };
  for (const payload of [{ ...valid, clientId: undefined }, { ...valid, refreshOperation: { state: 'broken' } }]) {
    const f = await fixture(t, { TEST_RECORD: JSON.stringify({ kind: 'grant', payload }) });
    f.env.HELUO_FORGE_IAM_URL = `http://127.0.0.1:${server.address().port}`;
    await assert.rejects(f.cli('token'), (error) => error.code !== 0 && error.stdout === '');
    assert.notEqual(JSON.parse((await f.cli('whoami', '--json')).stdout).status, 'ready');
  }
  assert.equal(calls, 0);
});


test('identified V1 refresh bridge checks pending rotation and the session identity', async (t) => {
  const previous = { version: 1, state: 'complete', id: Buffer.alloc(32, 10).toString('base64url'), base: Buffer.alloc(32, 11).toString('base64url') };
  const original = { ...grant.payload, accessToken: 'synthetic-old', refreshToken: 'synthetic-old-refresh', refreshOperation: previous };
  const id = Buffer.alloc(32, 12).toString('base64url');
  const operation = { version: 1, state: 'pending', id, base: refreshBaseId(original, id) };
  const active = { kind: 'grant', payload: original };
  const pending = { kind: 'grant', payload: { ...original, refreshOperation: operation } };
  const completed = { kind: 'grant', payload: { ...original, accessToken: 'synthetic-new', refreshToken: 'synthetic-new-refresh', refreshOperation: { ...operation, state: 'complete' } } };
  let token = 'synthetic-new';
  let requests = 0;
  const server = createServer((_req, res) => { requests++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ token })); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  for (const [name, before] of [['pending to complete', pending], ['active to complete', active]]) {
    await t.test(name, async (t) => {
      const f = await fixture(t, { TEST_RECORD: JSON.stringify(before), TEST_RECORD_AFTER: JSON.stringify(completed) });
      f.env.HELUO_FORGE_IAM_URL = url;
      assert.equal((await f.cli('token')).stdout, `${completed.payload.accessToken}\n`);
    });
  }
  const differentId = Buffer.alloc(32, 13).toString('base64url');
  const differentBase = Buffer.alloc(32, 14).toString('base64url');
  const instance = Buffer.alloc(32, 15).toString('base64url');
  const changed = (fields) => ({ ...completed, payload: { ...completed.payload, ...fields } });
  for (const [name, before, latest, returned] of [
    ['pending operation id changed', pending, changed({ refreshOperation: { ...completed.payload.refreshOperation, id: differentId } }), 'synthetic-new'],
    ['pending operation base changed', pending, changed({ refreshOperation: { ...completed.payload.refreshOperation, base: differentBase } }), 'synthetic-new'],
    ['active operation id changed', active, changed({ refreshOperation: { ...completed.payload.refreshOperation, id: differentId } }), 'synthetic-new'],
    ['active operation base changed', active, changed({ refreshOperation: { ...completed.payload.refreshOperation, base: differentBase } }), 'synthetic-new'],
    ['base belongs to another original grant', { ...active, payload: { ...original, refreshToken: 'another-original-refresh' } }, completed, 'synthetic-new'],
    ['identity changed', pending, changed({ subject: 'another-subject' }), 'synthetic-new'],
    ['instance changed', pending, changed({ sessionInstanceId: instance }), 'synthetic-new'],
    ['instance replaced', { ...pending, payload: { ...pending.payload, sessionInstanceId: instance } }, changed({ sessionInstanceId: differentId }), 'synthetic-new'],
    ['old Host token', pending, completed, 'synthetic-old'],
    ['old refresh token', pending, changed({ refreshToken: original.refreshToken }), 'synthetic-new'],
    ['still pending', pending, pending, 'synthetic-new'],
    ['pending sign-out', pending, changed({ signOutOperation: { version: 1, state: 'pending', id: differentId } }), 'synthetic-new'],
  ]) await t.test(name, async (t) => {
    token = returned;
    const f = await fixture(t, { TEST_RECORD: JSON.stringify(before), TEST_RECORD_AFTER: JSON.stringify(latest) });
    f.env.HELUO_FORGE_IAM_URL = url;
    await assert.rejects(f.cli('token'), (error) => error.code !== 0 && error.stdout === '');
  });
  await t.test('offline pending cannot return the old token', async (t) => {
    const beforeRequests = requests;
    const f = await fixture(t, { TEST_RECORD: JSON.stringify(pending) });
    await assert.rejects(f.cli('token'), (error) => error.code !== 0 && error.stdout === '');
    assert.equal(requests, beforeRequests);
  });
});

test('client-secret set surfaces sanitized underlying error code without leaking paths', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'heluo-iam-provision-err-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repoDir = join(root, 'repo');
  await mkdir(join(repoDir, '.git'), { recursive: true });
  const storeDir = join(repoDir, 'store');
  const cli = fileURLToPath(new URL('../bin/heluo-forge.mjs', import.meta.url));
  const result = await new Promise((resolveRun) => {
    const child = spawn(process.execPath, [
      cli, 'client-secret', 'set',
      '--issuer', 'https://iam.corp.example',
      '--client-id', 'probe-client',
      '--method', 'client_secret_post',
      '--ref', 'probe-ref',
    ], {
      env: { ...process.env, HELUO_FORGE_STORE_DIRECTORY: storeDir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolveRun({ code, stderr }));
    child.stdin.end('synthetic-secret');
  });
  assert.equal(result.code, 4);
  assert.match(result.stderr, /IAM_CLIENT_SECRET_PROVISION_FAILED: .*KEYCHAIN_FILE_INSIDE_REPOSITORY/u);
  assert.doesNotMatch(result.stderr, /heluo-iam-provision-err/u);
});

test('client-secret set surfaces SQLITE_<errcode> instead of ERR_SQLITE_ERROR for node:sqlite failures', async (t) => {
  const storeDir = await mkdtemp(join(tmpdir(), 'heluo-iam-sqlite-err-'));
  const services = new Map();
  const close = applyCredentials({
    get: (name) => services.get(name),
    provide(name, service) { services.set(name, service); return () => services.delete(name); },
    effect: (activate) => activate(),
  }, { storeDirectory: storeDir });
  t.after(async () => {
    try { await close(); }
    finally { await rm(storeDir, { recursive: true, force: true }); }
  });
  await services.get('credentials').modifyRecord(SESSION_RECORD_KEY, () => grant);
  await close();
  await writeFile(join(storeDir, 'credentials.sqlite'), 'not-a-sqlite-db');

  const cli = fileURLToPath(new URL('../bin/heluo-forge.mjs', import.meta.url));
  const result = await new Promise((resolveRun) => {
    const child = spawn(process.execPath, [
      cli, 'client-secret', 'set',
      '--issuer', 'https://iam.corp.example',
      '--client-id', 'probe-client',
      '--method', 'client_secret_post',
      '--ref', 'probe-ref',
    ], {
      env: { ...process.env, HELUO_FORGE_STORE_DIRECTORY: storeDir },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolveRun({ code, stderr }));
    child.stdin.end('synthetic-secret');
  });
  assert.equal(result.code, 4);
  assert.match(result.stderr, /IAM_CLIENT_SECRET_PROVISION_FAILED: .*SQLITE_26/u);
  assert.doesNotMatch(result.stderr, /ERR_SQLITE_ERROR/u);
});
