/**
 * First-run tests of the desktop shell: what counts as an intact employee
 * package, when the profile is initialized again, and how the installer is
 * invoked.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

import { writeBundleTarball } from '../../../scripts/lib/bundle-write.mjs';

import { ENTERPRISE_CONFIG_FILE, ENTERPRISE_CONFIG_SCHEMA } from '../src/enterprise-config-file.mjs';
import { ShellError } from '../src/errors.mjs';
import {
  archiveIncompatibleProfile,
  CLIENT_SECRET_PATH,
  discardRestoredDeliverySecret,
  EMPLOYEE_PACKAGE_SCHEMA,
  firstRunNeeded,
  hasRetiredEnterpriseProfile,
  identifyEmployeePackage,
  identifyEmployeePackageAsync,
  initializeProfile,
  inspectEmployeePackage,
  inspectEmployeePackageAsync,
  installerMatchesBundled,
  INSTALLER_PATH,
  isManagedDebSecretSource,
  locateEnterpriseAssets,
  locateEnterpriseAssetsAsync,
  profileExistsForReset,
  pruneManagedBackups,
  readEmbeddedDshVersion,
  readDesktopIamPolicy,
  readDesktopPresentation,
  readTrustedOpenPolicy,
  readFirstRunMarker,
  reconcileProfileToolchain,
  SECRETS_DELIVERY_FILE,
  SECRETS_DELIVERY_SCHEMA,
  SECRETS_DIRECTORY,
  verifyCoremailPayload,
  verifyProfileForWorkspace,
  writeFirstRunMarker,
} from '../src/first-run.mjs';

const TARBALL = 'enterprise-plugin/heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz';
const ENGINEERING_TARBALL = 'engineering-plugin/heluo-forge-engineering-bundle-1.2.3.tgz';
const SECRET = CLIENT_SECRET_PATH;
const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('only the embedded, system-owned Linux delivery retains its secret source', () => {
  const resourcesPath = resolve('opt', 'Heluo Forge Enterprise', 'resources');
  const source = join(resourcesPath, 'enterprise-assets', 'enterprise-plugin');
  const secret = join(resourcesPath, 'enterprise-assets', CLIENT_SECRET_PATH);
  const stat = (path) => ({
    uid: 0, mode: path === secret ? 0o644 : 0o755,
    isFile: () => path === secret, isDirectory: () => path !== secret,
  });
  const options = { platform: 'linux', resourcesPath, stat };
  assert.equal(isManagedDebSecretSource(source, options), true);
  // A package without any secret file left says nothing: a writable delivery
  // whose secrets were consumed is not a system package.
  const consumed = (path) => (path === secret ? undefined : stat(path));
  assert.equal(isManagedDebSecretSource(source, { ...options, stat: consumed }), false);
  assert.equal(isManagedDebSecretSource(resolve('opt', 'sidecar', 'enterprise-plugin'), options), false);
  assert.equal(isManagedDebSecretSource(source, { ...options, platform: 'darwin' }), false);
  for (const overrides of [{ uid: 1000 }, { mode: 0o775 }, { isDirectory: () => false }]) {
    assert.equal(isManagedDebSecretSource(source, {
      ...options,
      stat: (path) => path === resourcesPath ? { ...stat(path), ...overrides } : stat(path),
    }), false);
  }
  assert.equal(isManagedDebSecretSource(source, {
    ...options, stat: (path) => path === secret ? { ...stat(path), mode: 0o664 } : stat(path),
  }), false);
});

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-desktop-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * The secrets manifest of a current package: one encrypted-looking file per
 * secret under `secrets/` and the manifest that names them. `iam` is the IAM
 * client secret's entry, which carries a binding; `xiaoyuan` is another
 * extension's. What is in the files does not matter to the shell.
 */
const DELIVERED = Object.freeze({
  iam: {
    plugin: '@heluo/forge-core-iam', namespace: 'iam', ref: 'enterprise-oidc', file: 'iam-client-secret.txt',
    binding: { discoveryUrl: 'https://iam.corp.example/.well-known/openid-configuration', clientId: 'DSH', clientAuthMethod: 'client_secret_post' },
  },
  xiaoyuan: { plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', ref: 'xiaoyuan_dev_pulsar_token', file: 'xiaoyuan-dev-pulsar-token.txt' },
});
const deliveredSecretPath = (name) => `${SECRETS_DIRECTORY}/${DELIVERED[name].file}`;

/** An employee package in the shape the unified build writes. */
function employeePackage(t, { beforeSums, secret = false, secrets = [], engineering = false } = {}) {
  const dir = temp(t);
  const put = (relative, content) => {
    mkdirSync(dirname(join(dir, relative)), { recursive: true });
    writeFileSync(join(dir, relative), content);
  };
  put('installer/init-enterprise-plugin.mjs', 'export async function runInit() {}\n');
  put('enterprise-plugin/private-release.json', '{"schema":"heluo-private-release/1"}\n');
  put(TARBALL, 'tarball bytes');
  put('INSTALL.md', '# guide\n');
  if (secret) put(SECRET, 'synthetic client secret');
  for (const name of secrets) put(deliveredSecretPath(name), `ciphertext of ${name}`);
  if (secrets.length > 0) {
    put(`${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`, `${JSON.stringify({
      schema: SECRETS_DELIVERY_SCHEMA,
      secrets: secrets.map((name) => ({ ...DELIVERED[name], cipher: 'aes-256-gcm', sha256: sha256Of(`ciphertext of ${name}`), bytes: Buffer.byteLength(`ciphertext of ${name}`) })),
    }, null, 2)}\n`);
  }
  const packages = [{ role: 'enterprise', name: '@heluo/forge-enterprise-bundle', version: '1.2.3-corp.1', file: TARBALL, sha256: sha256Of('tarball bytes') }];
  if (engineering) {
    put('engineering-plugin/bundle-manifest.json', '{"formatVersion":1}\n');
    put(ENGINEERING_TARBALL, 'engineering tarball bytes');
    packages.push({ role: 'engineering', name: '@heluo/forge-engineering-bundle', version: '1.2.3', file: ENGINEERING_TARBALL, sha256: sha256Of('engineering tarball bytes') });
  }
  put('employee-manifest.json', `${JSON.stringify({
    schema: EMPLOYEE_PACKAGE_SCHEMA,
    tag: 'v1.2.3',
    version: '1.2.3',
    source: { commit: 'c'.repeat(40), dirty: false },
    host: { dshVersion: '0.0.0-fixture' },
    packages,
    configKeys: ['iam.clientId'],
    clientSecretEmbedded: secret || secrets.includes('iam'),
    ...(secret || secrets.length > 0 ? { secretEmbedded: true, deliveredSecrets: secrets.map((name) => `${DELIVERED[name].namespace}.${name === 'iam' ? 'clientSecret' : 'dev.pulsarToken'}`) } : {}),
    discovery: { checked: false, reason: 'not-run' },
  }, null, 2)}\n`);
  const sums = join(dir, 'SHA256SUMS');
  const writeSums = (entries) => writeFileSync(sums, `${entries.map(([digest, file]) => `${digest}  ${file}`).join('\n')}\n`);
  const filesOf = (root, prefix = '') => readdirSync(root).flatMap((name) => {
    const path = join(root, name);
    return statSync(path).isDirectory() ? filesOf(path, `${prefix}${name}/`) : [[sha256Of(readFileSync(path)), `${prefix}${name}`]];
  });
  const entries = () => filesOf(dir).filter(([, file]) => file !== 'SHA256SUMS').sort((a, b) => (a[1] < b[1] ? -1 : 1));
  writeSums(entries());
  if (beforeSums !== undefined) beforeSums({ dir, put, writeSums, entries, sums });
  return dir;
}

/** Runs `fn`, requires a ShellError with `code`, and returns it. */
function refusedCode(fn, code, pattern) {
  let caught;
  assert.throws(fn, (error) => {
    caught = error;
    return true;
  });
  assert.ok(caught instanceof ShellError, `expected ShellError, got ${caught}`);
  assert.equal(caught.code, code, caught.message);
  if (pattern !== undefined) assert.match(caught.message, pattern);
  return caught;
}

function refused(fn, code, pattern) {
  refusedCode(fn, code, pattern);
}

test('an intact employee package is accepted and named by its parts', (t) => {
  const dir = employeePackage(t);
  const inspected = inspectEmployeePackage(dir);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.manifestDigest, sha256Of(readFileSync(join(dir, 'employee-manifest.json'))));
  assert.equal(inspected.installerPath, join(dir, 'installer', 'init-enterprise-plugin.mjs'));
  assert.equal(inspected.pluginDirectory, join(dir, 'enterprise-plugin'));
  assert.equal(inspected.manifest.version, '1.2.3');
});

test('anything the shell relies on that is missing, altered or unlisted refuses the package', (t) => {
  const problemOf = (options, mutate) => {
    const dir = employeePackage(t, options);
    if (mutate !== undefined) mutate(dir);
    const inspected = inspectEmployeePackage(dir);
    assert.equal(inspected.ok, false, 'the package was accepted');
    return inspected.problems.join('\n');
  };
  assert.match(problemOf({}, (dir) => rmSync(join(dir, 'installer/init-enterprise-plugin.mjs'))), /installer\/init-enterprise-plugin\.mjs is missing/);
  assert.match(problemOf({}, (dir) => rmSync(join(dir, 'SHA256SUMS'))), /SHA256SUMS is missing/);
  assert.match(problemOf({}, (dir) => rmSync(join(dir, TARBALL))), /is missing/);
  // One byte changed in the plugin the shell is about to install.
  assert.match(problemOf({}, (dir) => writeFileSync(join(dir, TARBALL), 'tarball bytes!')), /does not match its digest/);
  // The installer is not covered by the digest list.
  assert.match(problemOf({ beforeSums: ({ entries, writeSums }) => writeSums(entries().filter(([, file]) => !file.startsWith('installer/'))) }), /init-enterprise-plugin\.mjs is not covered by SHA256SUMS/);
  // A listed path that leaves the package.
  assert.match(problemOf({ beforeSums: ({ entries, writeSums }) => writeSums([...entries(), ['a'.repeat(64), '../outside']]) }), /outside the package/);
  assert.match(problemOf({ beforeSums: ({ entries, writeSums }) => writeSums([...entries(), ['a'.repeat(64), '/etc/passwd']]) }), /outside the package/);
  // A manifest that is not what the shell expects.
  assert.match(problemOf({ beforeSums: ({ put }) => put('employee-manifest.json', '{"schema":"something-else"}\n') }), /not an employee package manifest/);
  assert.match(problemOf({ beforeSums: ({ put }) => put('employee-manifest.json', '{not json') }), /not valid JSON/);
  assert.match(problemOf({ beforeSums: ({ put }) => put('employee-manifest.json', JSON.stringify({ schema: EMPLOYEE_PACKAGE_SCHEMA, packages: [] })) }), /names no enterprise plugin/);
});

test('the first candidate that carries a manifest is the package; a broken one is reported, never swapped for another', (t) => {
  const intact = employeePackage(t);
  const found = locateEnterpriseAssets({ candidates: ['', undefined, join(temp(t), 'absent'), intact] });
  assert.equal(found.directory, intact);
  assert.equal(found.ok, true);
  assert.equal(found.manifestDigest, sha256Of(readFileSync(join(intact, 'employee-manifest.json'))));
  assert.deepEqual(identifyEmployeePackage({ candidates: [intact] }), { directory: intact, manifestDigest: found.manifestDigest });
  assert.equal(identifyEmployeePackage({ candidates: ['', join(temp(t), 'absent')] }), null);

  // The identified package is the one that is verified and installed. When it
  // is broken the shell says so: taking a later candidate instead would leave
  // the record of the first run pointing at a package other than the first.
  const broken = employeePackage(t);
  writeFileSync(join(broken, TARBALL), 'tampered');
  const problem = refusedCode(() => locateEnterpriseAssets({ candidates: [broken, intact] }), 'ASSETS_INVALID');
  assert.match(problem.message, /not intact/);
  assert.deepEqual(problem.details.problems, [`${TARBALL} does not match its digest`]);
  refusedCode(() => locateEnterpriseAssets({ candidates: [broken, join(temp(t), 'absent')] }), 'ASSETS_INVALID');
  refusedCode(() => locateEnterpriseAssets({ candidates: [join(temp(t), 'absent')] }), 'ASSETS_NOT_FOUND');
  refusedCode(() => locateEnterpriseAssets({ candidates: [] }), 'ASSETS_NOT_FOUND');
});

test('the asynchronous inspection reaches the same verdict and problems as the synchronous one', async (t) => {
  const same = async (dir, options) => {
    assert.deepEqual(await inspectEmployeePackageAsync(dir, options), inspectEmployeePackage(dir, options));
  };
  const xiaoyuanPackage = (bytes) => {
    const file = 'xiaoyuan-plugin/xiaoyuan.tgz';
    return employeePackage(t, {
      beforeSums: ({ dir: root, put, writeSums, entries }) => {
        const manifest = JSON.parse(readFileSync(join(root, 'employee-manifest.json'), 'utf8'));
        manifest.packages.push({ role: 'xiaoyuan', name: '@heluo/forge-plugin-xiaoyuan', file, version: '1.2.3-corp.1', sha256: sha256Of(bytes) });
        put(file, bytes);
        put('employee-manifest.json', JSON.stringify(manifest));
        writeSums(entries());
      },
    });
  };

  await same(employeePackage(t));
  const missing = employeePackage(t);
  rmSync(join(missing, 'installer', 'init-enterprise-plugin.mjs'));
  await same(missing);
  const altered = employeePackage(t);
  writeFileSync(join(altered, TARBALL), 'tampered bytes');
  await same(altered);
  const consumed = employeePackage(t, { secret: true });
  rmSync(join(consumed, SECRET));
  await same(consumed);
  const xiaoyuan = xiaoyuanPackage('xiaoyuan bytes');
  await same(xiaoyuan);
  await same(xiaoyuan, { allowUnavailableXiaoyuan: true });
  const damagedXiaoyuan = xiaoyuanPackage('xiaoyuan bytes');
  writeFileSync(join(damagedXiaoyuan, 'xiaoyuan-plugin/xiaoyuan.tgz'), 'bad bytes');
  await same(damagedXiaoyuan);
  await same(damagedXiaoyuan, { allowUnavailableXiaoyuan: true });

  const linked = employeePackage(t);
  const outside = join(temp(t), 'outside.tgz');
  writeFileSync(outside, 'tarball bytes');
  rmSync(join(linked, TARBALL));
  try {
    symlinkSync(outside, join(linked, TARBALL));
    await same(linked);
  } catch {
    // Symbolic links are not available on this filesystem; the synchronous test covers the rule there.
  }

  assert.deepEqual(
    await identifyEmployeePackageAsync({ candidates: ['', join(temp(t), 'absent'), xiaoyuan] }),
    identifyEmployeePackage({ candidates: ['', join(temp(t), 'absent'), xiaoyuan] }),
  );
  assert.equal(await identifyEmployeePackageAsync({ candidates: ['', join(temp(t), 'absent')] }), null);

  const broken = employeePackage(t);
  writeFileSync(join(broken, TARBALL), 'tampered');
  const syncProblem = refusedCode(() => locateEnterpriseAssets({ candidates: [broken], platform: 'darwin' }), 'ASSETS_INVALID');
  await assert.rejects(locateEnterpriseAssetsAsync({ candidates: [broken], platform: 'darwin' }), (error) => {
    assert.equal(error.code, 'ASSETS_INVALID');
    assert.deepEqual(error.details.problems, syncProblem.details.problems);
    return true;
  });
  await assert.rejects(locateEnterpriseAssetsAsync({ candidates: [] }), { code: 'ASSETS_NOT_FOUND' });
});

test('deferring Coremail still validates the digest list and files outside the reserved root', (t) => {
  const options = (directory) => ({ candidates: [directory], deferCoremail: true });
  const path = 'components/coremail/runtime.bin';
  const aliased = 'Components/Coremail/browser.bin';
  const sibling = 'components/coremail-help/runtime.bin';
  const dir = employeePackage(t, { beforeSums: ({ put, writeSums, entries }) => {
    put(path, 'synthetic payload');
    put(aliased, 'another synthetic payload');
    put(sibling, 'other bytes');
    writeSums(entries().map(([digest, relative]) => [
      digest, relative.toLowerCase() === aliased.toLowerCase() ? aliased : relative,
    ]));
  } });
  rmSync(join(dir, path));
  rmSync(join(dir, aliased));
  assert.equal(locateEnterpriseAssets(options(dir)).ok, true);
  writeFileSync(join(dir, sibling), 'tampered bytes');
  const rejected = refusedCode(() => locateEnterpriseAssets(options(dir)), 'ASSETS_INVALID');
  assert.deepEqual(rejected.details.problems, [`${sibling} does not match its digest`]);

  for (const relative of ['components/coremail/../runtime.bin', 'components/coremail/./runtime.bin', 'components/coremail/runtime\\browser.bin']) {
    const malformed = employeePackage(t, { beforeSums: ({ entries, writeSums }) => writeSums([...entries(), ['a'.repeat(64), relative]]) });
    const problem = refusedCode(() => locateEnterpriseAssets(options(malformed)), 'ASSETS_INVALID');
    assert.match(problem.details.problems.join('\n'), /names a path outside the package/u);
  }

  const duplicate = employeePackage(t, { beforeSums: ({ entries, writeSums }) => writeSums([
    ...entries(), ['a'.repeat(64), path], ['b'.repeat(64), path],
  ]) });
  const problem = refusedCode(() => locateEnterpriseAssets(options(duplicate)), 'ASSETS_INVALID');
  assert.deepEqual(problem.details.problems, [`${path} is listed twice in SHA256SUMS`]);
});

test('the employee manifest must name the enterprise plugin outside the Coremail payload', (t) => {
  const content = 'synthetic tarball';
  for (const file of ['components/coremail/enterprise.tgz', 'Components/Coremail/enterprise.tgz']) {
    const dir = employeePackage(t, { beforeSums: ({ put, writeSums, entries }) => {
      put(file, content);
      put('employee-manifest.json', JSON.stringify({
        schema: EMPLOYEE_PACKAGE_SCHEMA,
        packages: [{ role: 'enterprise', file, sha256: sha256Of(content) }],
      }));
      writeSums(entries());
    } });
    const error = refusedCode(() => locateEnterpriseAssets({ candidates: [dir], deferCoremail: true }), 'ASSETS_INVALID');
    assert.deepEqual(error.details.problems, [
      'employee-manifest.json places the enterprise plugin in the reserved Coremail subtree',
    ]);
  }
});

const COREMAIL_MANIFEST = 'components/coremail/manifest.json';
const COREMAIL_PAYLOAD = 'components/coremail/runtime/浏览器 文件.bin';
const VERIFIED_BYTES = Buffer.alloc(160 * 1024, 0x6c);

function coremailPackage(t) {
  return employeePackage(t, { beforeSums: ({ put, writeSums, entries }) => {
    put(COREMAIL_MANIFEST, 'synthetic component marker\n');
    put(COREMAIL_PAYLOAD, VERIFIED_BYTES);
    writeSums(entries());
  } });
}

test('Coremail background verification checks all listed bytes and reports tampering separately', async (t) => {
  const dir = coremailPackage(t);
  assert.deepEqual(await verifyCoremailPayload(dir), { status: 'passed' });

  const changed = Buffer.from(VERIFIED_BYTES);
  changed[changed.length - 1] ^= 1;
  writeFileSync(join(dir, COREMAIL_PAYLOAD), changed);
  assert.deepEqual(await verifyCoremailPayload(dir), { status: 'failed', reason: 'COMPONENT_DIGEST_MISMATCH' });
  assert.equal(inspectEmployeePackage(dir, { deferCoremail: true }).ok, true);
});

test('Coremail background verification distinguishes legacy packages from undeclared components', async (t) => {
  const old = employeePackage(t);
  assert.deepEqual(await verifyCoremailPayload(old), { status: 'absent' });

  const undeclared = employeePackage(t, { beforeSums: ({ put }) => put(COREMAIL_MANIFEST, '{}') });
  assert.deepEqual(await verifyCoremailPayload(undeclared), { status: 'failed', reason: 'COMPONENT_CHECKSUM_INVALID' });
});

test('Coremail background verification covers the installer it will import', async (t) => {
  const dir = coremailPackage(t);
  const installer = join(dir, INSTALLER_PATH);
  const original = readFileSync(installer);
  writeFileSync(installer, 'export async function runInit() { return null; }\n');
  assert.deepEqual(await verifyCoremailPayload(dir), { status: 'failed', reason: 'COMPONENT_DIGEST_MISMATCH' });
  writeFileSync(installer, original);

  const sums = join(dir, 'SHA256SUMS');
  const rows = readFileSync(sums, 'utf8').split('\n');
  writeFileSync(sums, rows.filter((row) => !row.endsWith(`  ${INSTALLER_PATH}`)).join('\n'));
  assert.deepEqual(await verifyCoremailPayload(dir), { status: 'failed', reason: 'COMPONENT_CHECKSUM_INVALID' });
});

test('Coremail background verification rejects wrong file types and missing component files', async (t) => {
  const failure = { status: 'failed', reason: 'COMPONENT_LAYOUT_INVALID' };
  const dir = coremailPackage(t);
  rmSync(join(dir, COREMAIL_PAYLOAD));
  assert.deepEqual(await verifyCoremailPayload(dir), failure);
  mkdirSync(join(dir, COREMAIL_PAYLOAD));
  assert.deepEqual(await verifyCoremailPayload(dir), failure);
  rmSync(join(dir, 'components'), { recursive: true });
  assert.deepEqual(await verifyCoremailPayload(dir), failure);
  assert.equal(inspectEmployeePackage(dir, { deferCoremail: true }).ok, true);
});

test('Coremail background verification reports unreadable files separately from an invalid layout', async (t) => {
  const dir = coremailPackage(t);
  const { open } = fs;
  for (const relative of ['SHA256SUMS', COREMAIL_PAYLOAD]) {
    const blocked = join(dir, relative);
    const failOpen = t.mock.method(fs, 'open', async (path, ...args) => {
      if (path === blocked) throw Object.assign(new Error('synthetic filesystem error'), { code: 'EACCES' });
      return open(path, ...args);
    });
    syncBuiltinESMExports();
    try {
      assert.deepEqual(await verifyCoremailPayload(dir), { status: 'failed', reason: 'COMPONENT_READ_FAILED' });
    } finally {
      failOpen.mock.restore();
      syncBuiltinESMExports();
    }
  }
});

test('Coremail background verification rejects linked parents even when the payload digest matches', async (t) => {
  const dir = coremailPackage(t);
  const outside = temp(t);
  writeFileSync(join(outside, '浏览器 文件.bin'), VERIFIED_BYTES);
  const runtime = dirname(join(dir, COREMAIL_PAYLOAD));
  rmSync(runtime, { recursive: true });
  symlinkSync(outside, runtime, process.platform === 'win32' ? 'junction' : 'dir');

  assert.deepEqual(await verifyCoremailPayload(dir), { status: 'failed', reason: 'COMPONENT_LAYOUT_INVALID' });
});

test('Coremail background verification rejects malformed or duplicate checksum declarations', async (t) => {
  const failure = { status: 'failed', reason: 'COMPONENT_CHECKSUM_INVALID' };
  const dir = coremailPackage(t);
  const sums = join(dir, 'SHA256SUMS');
  const original = readFileSync(sums, 'utf8');
  for (const member of [COREMAIL_PAYLOAD, 'components/coremail/../runtime.bin']) {
    writeFileSync(sums, `${original}${'a'.repeat(64)}  ${member}\n`);
    assert.deepEqual(await verifyCoremailPayload(dir), failure);
  }
  writeFileSync(sums, original.split('\n').filter((line) => !line.endsWith(`  ${COREMAIL_MANIFEST}`)).join('\n'));
  assert.deepEqual(await verifyCoremailPayload(dir), failure);
});

test('Coremail background verification classifies noncanonical component paths as invalid layout', async (t) => {
  const dir = coremailPackage(t);
  const sums = join(dir, 'SHA256SUMS');
  const original = readFileSync(sums, 'utf8');
  writeFileSync(sums, `${original}${'a'.repeat(64)}  components/Coremail/runtime.bin\n`);
  assert.deepEqual(await verifyCoremailPayload(dir), { status: 'failed', reason: 'COMPONENT_LAYOUT_INVALID' });
});

test('Coremail background verification closes an opened checksum file whose identity differs', async (t) => {
  const dir = coremailPackage(t);
  const sums = join(dir, 'SHA256SUMS');
  const info = lstatSync(sums, { bigint: true });
  const original = readFileSync(sums, 'utf8');
  const open = fs.open;
  let reads = 0;
  let closes = 0;
  const mockedOpen = t.mock.method(fs, 'open', async (path, ...args) => {
    if (path !== sums) return open(path, ...args);
    return {
      stat: async () => ({ isFile: () => true, dev: info.dev, ino: info.ino + 1n }),
      readFile: async () => {
        reads += 1;
        return original;
      },
      close: async () => { closes += 1; },
    };
  });
  syncBuiltinESMExports();
  try {
    assert.deepEqual(await verifyCoremailPayload(dir), { status: 'failed', reason: 'COMPONENT_CHECKSUM_INVALID' });
    assert.deepEqual({ reads, closes }, { reads: 0, closes: 1 });
  } finally {
    mockedOpen.mock.restore();
    syncBuiltinESMExports();
  }
});

test('Coremail background verification stops when cancelled before or during filesystem work', async (t) => {
  const dir = coremailPackage(t);
  const controller = new AbortController();
  const result = verifyCoremailPayload(dir, { signal: controller.signal });
  controller.abort();
  assert.equal(await result, null);
  assert.equal(await verifyCoremailPayload(join(dir, 'missing'), { signal: controller.signal }), null);
});

for (const [label, file, changedEntry, reason] of [
  ['the package root during checksum opening', 'SHA256SUMS', '.', 'COMPONENT_CHECKSUM_INVALID'],
  ['a payload ancestor during payload opening', COREMAIL_PAYLOAD, dirname(COREMAIL_PAYLOAD), 'COMPONENT_LAYOUT_INVALID'],
  ['the payload entry during payload opening', COREMAIL_PAYLOAD, COREMAIL_PAYLOAD, 'COMPONENT_LAYOUT_INVALID'],
]) {
  test(`Coremail background verification closes without reading when ${label} changes identity`, async (t) => {
    const dir = coremailPackage(t);
    const target = join(dir, file);
    const changedPath = join(dir, changedEntry);
    const { lstat, open } = fs;
    let opened = false;
    let reads = 0;
    let closes = 0;
    const mockedLstat = t.mock.method(fs, 'lstat', async (path, options) => {
      const info = await lstat(path, options);
      if (!opened || path !== changedPath) return info;
      return {
        isDirectory: () => info.isDirectory(),
        isFile: () => info.isFile(),
        dev: info.dev,
        ino: typeof info.ino === 'bigint' ? info.ino + 1n : info.ino + 1,
      };
    });
    const mockedOpen = t.mock.method(fs, 'open', async (path, ...args) => {
      const handle = await open(path, ...args);
      if (path !== target) return handle;
      opened = true;
      return {
        stat: (...args) => handle.stat(...args),
        readFile: (...args) => {
          reads += 1;
          return handle.readFile(...args);
        },
        createReadStream: (...args) => {
          reads += 1;
          return handle.createReadStream(...args);
        },
        close: async () => {
          closes += 1;
          await handle.close();
        },
      };
    });
    syncBuiltinESMExports();
    try {
      assert.deepEqual(await verifyCoremailPayload(dir), { status: 'failed', reason });
      assert.deepEqual({ reads, closes }, { reads: 0, closes: 1 });
    } finally {
      mockedOpen.mock.restore();
      mockedLstat.mock.restore();
      syncBuiltinESMExports();
    }
  });
}

test('a listed path that is, or goes through, a symbolic link is refused even when its bytes match', (t) => {
  const link = (target, path, type) => {
    try {
      symlinkSync(target, path, type);
      return true;
    } catch {
      return false;
    }
  };
  const tryLink = (t, build) => {
    const dir = employeePackage(t);
    if (!build(dir)) {
      t.skip('symbolic links cannot be created here');
      return;
    }
    const inspected = inspectEmployeePackage(dir);
    assert.equal(inspected.ok, false, 'a package with a link was accepted');
    assert.match(inspected.problems.join('\n'), /symbolic link|not a regular file/);
  };
  // A file of the package replaced by a link to an identical file outside it.
  tryLink(t, (dir) => {
    const outside = join(temp(t), 'outside.tgz');
    writeFileSync(outside, 'tarball bytes');
    rmSync(join(dir, TARBALL));
    return link(outside, join(dir, TARBALL));
  });
  // A directory of the package replaced by a link: every file under it now lives elsewhere.
  tryLink(t, (dir) => {
    const elsewhere = temp(t);
    // The same bytes the digest list expects, but outside the package.
    writeFileSync(join(elsewhere, 'init-enterprise-plugin.mjs'), 'export async function runInit() {}\n');
    rmSync(join(dir, 'installer'), { recursive: true });
    return link(elsewhere, join(dir, 'installer'), 'dir');
  });
  // The manifest itself.
  tryLink(t, (dir) => {
    const outside = join(temp(t), 'manifest.json');
    writeFileSync(outside, readFileSync(join(dir, 'employee-manifest.json')));
    rmSync(join(dir, 'employee-manifest.json'));
    return link(outside, join(dir, 'employee-manifest.json'));
  });

  // Reaching the package through a link is ordinary (a symlinked parent directory); what matters is what is inside.
  const real = employeePackage(t);
  const alias = join(temp(t), 'alias');
  if (link(real, alias, 'dir')) {
    assert.equal(inspectEmployeePackage(alias).ok, true);
  }
});

test('the client secret may be gone, because the installer removes it; anything else about it is refused', (t) => {
  const withSecret = () => employeePackage(t, { secret: true });
  assert.equal(inspectEmployeePackage(withSecret()).ok, true);
  const consumed = withSecret();
  rmSync(join(consumed, SECRET));
  assert.equal(inspectEmployeePackage(consumed).ok, true, 'a consumed secret file is not a broken package');
  const altered = withSecret();
  writeFileSync(join(altered, SECRET), 'another secret');
  assert.match(inspectEmployeePackage(altered).problems.join('\n'), /iam-client-secret\.txt does not match its digest/);
  const linked = withSecret();
  const outside = join(temp(t), 'secret');
  writeFileSync(outside, 'synthetic client secret');
  rmSync(join(linked, SECRET));
  try {
    symlinkSync(outside, join(linked, SECRET));
    assert.match(inspectEmployeePackage(linked).problems.join('\n'), /iam-client-secret\.txt is missing, or reached through a symbolic link/);
  } catch {
    t.skip('symbolic links cannot be created here');
  }
});

test('the secrets manifest names the files the shell lets go; anything else about the secrets directory is refused', (t) => {
  const problemsOf = (options, mutate) => {
    const dir = employeePackage(t, options);
    if (mutate !== undefined) mutate(dir);
    const inspected = inspectEmployeePackage(dir);
    return inspected.ok ? [] : inspected.problems.join('\n');
  };
  // Intact, with both kinds of secret: the manifest and its files are verified, and the delivery has an identity.
  const intact = employeePackage(t, { secrets: ['iam', 'xiaoyuan'] });
  const inspected = inspectEmployeePackage(intact);
  assert.equal(inspected.ok, true, inspected.problems?.join('\n'));
  assert.deepEqual(inspected.secretFiles, [deliveredSecretPath('iam'), deliveredSecretPath('xiaoyuan')]);
  const deliveryDigest = sha256Of([
    sha256Of(readFileSync(join(intact, `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`))),
    ...['iam', 'xiaoyuan'].map((name) => sha256Of(`ciphertext of ${name}`)),
  ].join('\n'));
  assert.equal(inspected.secretDeliveryDigest, deliveryDigest);
  // The installer removed one or both secret files: not a broken package, and the same delivery.
  for (const gone of [['xiaoyuan'], ['iam', 'xiaoyuan']]) {
    const dir = employeePackage(t, { secrets: ['iam', 'xiaoyuan'] });
    for (const name of gone) rmSync(join(dir, deliveredSecretPath(name)));
    const after = inspectEmployeePackage(dir);
    assert.equal(after.ok, true, after.problems?.join('\n'));
    assert.equal(after.secretDeliveryDigest, deliveryDigest);
    assert.deepEqual(after.secretFiles, inspected.secretFiles, 'the names outlive the files');
  }
  // The manifest itself gone: a file the digest list covers is missing.
  assert.match(problemsOf({ secrets: ['iam'] }, (dir) => rmSync(join(dir, SECRETS_DIRECTORY, SECRETS_DELIVERY_FILE))), /secrets\/secrets-delivery\.json is missing, or reached through a symbolic link/u);
  // Changed after the digest list was made.
  assert.match(problemsOf({ secrets: ['iam'] }, (dir) => writeFileSync(join(dir, deliveredSecretPath('iam')), 'another ciphertext')), /secrets\/iam-client-secret\.txt does not match its digest/u);
  assert.match(problemsOf({ secrets: ['iam'] }, (dir) => writeFileSync(join(dir, SECRETS_DIRECTORY, SECRETS_DELIVERY_FILE), '{}\n')), /secrets\/secrets-delivery\.json does not match its digest/u);
  // A file under `secrets/` that the manifest does not name, listed or not.
  assert.match(problemsOf({ secrets: ['iam'] }, (dir) => writeFileSync(join(dir, SECRETS_DIRECTORY, 'extra.txt'), 'smuggled')), /secrets\/extra\.txt is not named by secrets\/secrets-delivery\.json/u);
  // A manifest that is not one, with the digest list made after it was written.
  for (const text of ['{not json', JSON.stringify({ schema: SECRETS_DELIVERY_SCHEMA, secrets: [] }), JSON.stringify({ schema: 'heluo-secrets-delivery/2', secrets: [] })]) {
    assert.match(problemsOf({ secrets: ['iam'], beforeSums: ({ put, writeSums, entries }) => {
      put(`${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`, text);
      writeSums(entries());
    } }), /secrets\/secrets-delivery\.json is not a secrets manifest/u, text);
  }
  // Not covered by the digest list, or naming a file the list does not cover.
  assert.match(problemsOf({ secrets: ['iam'], beforeSums: ({ writeSums, entries }) => writeSums(entries().filter(([, file]) => file !== `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`)) }), /secrets\/secrets-delivery\.json is not covered by SHA256SUMS/u);
  assert.match(problemsOf({ secrets: ['iam'], beforeSums: ({ writeSums, entries }) => writeSums(entries().filter(([, file]) => file !== deliveredSecretPath('iam')))}), /secrets\/iam-client-secret\.txt is not covered by SHA256SUMS/u);
  // A package of a version without a manifest is not asked for one.
  assert.deepEqual(problemsOf({}), []);
});

test('a re-extracted copy of a consumed delivery is removed once the store still holds the IAM client secret; its other secrets go with it', async (t) => {
  const dir = employeePackage(t, { secrets: ['iam', 'xiaoyuan'] });
  const originals = Object.fromEntries(['iam', 'xiaoyuan'].map((name) => [name, readFileSync(join(dir, deliveredSecretPath(name)))]));
  const assets = locateEnterpriseAssets({ candidates: [dir] });
  const markerPath = join(temp(t), 'state', 'first-run.json');
  const scopeDigest = 'b'.repeat(64);
  writeFirstRunMarker(markerPath, {
    manifestDigest: assets.manifestDigest, profile: 'heluo-desktop', secretDeliveryDigest: assets.secretDeliveryDigest, clientSecretScopeDigest: scopeDigest,
  });
  const calls = [];
  let confirms = true;
  const discard = () => discardRestoredDeliverySecret({
    candidates: [dir], markerPath, profile: 'heluo-desktop', profileDir: temp(t), credentialStoreUsesDefaults: true, signal: new AbortController().signal,
    scriptExec: async (args, options) => {
      calls.push({ args: args.slice(1), store: options.env.HELUO_FORGE_STORE_DIRECTORY, service: options.env.HELUO_FORGE_KEYCHAIN_SERVICE, prefix: options.env.HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX });
      return { code: confirms ? 0 : 4 };
    },
  });
  const restore = () => {
    for (const [name, bytes] of Object.entries(originals)) writeFileSync(join(dir, deliveredSecretPath(name)), bytes);
  };

  // Consumed: nothing to do, and nothing is asked of the store.
  for (const name of Object.keys(originals)) rmSync(join(dir, deliveredSecretPath(name)));
  assert.equal(await discard(), undefined);
  assert.deepEqual(calls, []);

  // The store cannot confirm the IAM client secret: the copy stays for the administrator to look at.
  restore();
  confirms = false;
  assert.equal(await discard(), false);
  assert.equal(existsSync(join(dir, deliveredSecretPath('iam'))), true);
  assert.equal(existsSync(join(dir, deliveredSecretPath('xiaoyuan'))), true);

  // It can: the copy of the whole delivery goes. The reference comes from the manifest.
  confirms = true;
  assert.equal(await discard(), true);
  assert.deepEqual(calls.splice(0).map(({ args }) => args), [
    ['--verify-delivery-client-secret', 'enterprise-oidc', scopeDigest],
    ['--verify-delivery-client-secret', 'enterprise-oidc', scopeDigest],
  ]);
  assert.equal(existsSync(join(dir, deliveredSecretPath('iam'))), false);
  assert.equal(existsSync(join(dir, deliveredSecretPath('xiaoyuan'))), false);
  assert.equal(existsSync(join(dir, SECRETS_DIRECTORY, SECRETS_DELIVERY_FILE)), true, 'the manifest stays: it is what names the delivery');
  assert.equal(inspectEmployeePackage(dir).ok, true);

  // A copy that differs from the delivery the record names is refused, not removed:
  // here the IAM file was replaced, and the digest list was made to agree with it.
  restore();
  const sums = join(dir, 'SHA256SUMS');
  const file = deliveredSecretPath('iam');
  writeFileSync(join(dir, file), 'another ciphertext');
  writeFileSync(sums, `${readFileSync(sums, 'utf8').split('\n').map((line) => (line.endsWith(`  ${file}`) ? `${sha256Of('another ciphertext')}  ${file}` : line)).join('\n')}`);
  await assert.rejects(discard(), (error) => error.code === 'IAM_SECRET_DELIVERY_CHANGED');
  assert.equal(existsSync(join(dir, file)), true);
});

test('the system-owned Linux source of a secrets manifest delivery is retained', (t) => {
  const resourcesPath = temp(t);
  const assets = join(resourcesPath, 'enterprise-assets');
  const source = join(assets, 'enterprise-plugin');
  mkdirSync(source, { recursive: true });
  // The manifest names two secrets; the IAM client secret's file was consumed already.
  const token = join(assets, deliveredSecretPath('xiaoyuan'));
  mkdirSync(dirname(token), { recursive: true });
  writeFileSync(token, 'ciphertext of xiaoyuan');
  writeFileSync(join(assets, SECRETS_DIRECTORY, SECRETS_DELIVERY_FILE), JSON.stringify({ schema: SECRETS_DELIVERY_SCHEMA, secrets: [DELIVERED.iam, DELIVERED.xiaoyuan] }));
  // What is on disk decides whether a path exists; what it says about it is the
  // system's ownership. (An ancestor reached through a link on this test machine
  // counts as the directory it leads to, as it would be on the installed system.)
  const of = (uidOf) => (path, options) => {
    const info = lstatSync(path, options);
    return info === undefined ? undefined : { uid: uidOf(path), mode: 0o755, isFile: () => info.isFile(), isDirectory: () => !info.isFile() };
  };
  assert.equal(isManagedDebSecretSource(source, { platform: 'linux', resourcesPath, stat: of(() => 0) }), true);
  // The file that is left is an ordinary user's: the package is not the system's to manage.
  assert.equal(isManagedDebSecretSource(source, { platform: 'linux', resourcesPath, stat: of(() => 1000) }), false);
  // Every secret consumed: nothing is left to say this is a system package.
  rmSync(token);
  assert.equal(isManagedDebSecretSource(source, { platform: 'linux', resourcesPath, stat: of(() => 0) }), false);
});

test('the enterprise configuration file is optional; when it is there it is a regular file of the package, covered by the sums', (t) => {
  // A package of a version without the file is intact, and leaves the shell unconfigured.
  const bare = employeePackage(t);
  assert.equal(inspectEmployeePackage(bare).ok, true);
  assert.deepEqual(readDesktopPresentation(bare), { iamDisplayName: null });
  const file = `${JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop: { presentation: { iamDisplayName: '集团统一认证' } } } })}\n`;
  const covered = employeePackage(t, { beforeSums: ({ put, writeSums, entries }) => {
    put(ENTERPRISE_CONFIG_FILE, file);
    writeSums(entries());
  } });
  assert.equal(inspectEmployeePackage(covered).ok, true);
  assert.deepEqual(readDesktopPresentation(covered), { iamDisplayName: '集团统一认证' });
  // There but not in the sums: the shell would read a value nobody vouched for.
  const uncovered = employeePackage(t);
  writeFileSync(join(uncovered, ENTERPRISE_CONFIG_FILE), file);
  const uncoveredProblems = inspectEmployeePackage(uncovered).problems.join('\n');
  assert.match(uncoveredProblems, /enterprise-config\.json is not covered by SHA256SUMS/u);
  // There, in the sums, but altered after the sums were made.
  const altered = employeePackage(t, { beforeSums: ({ put, writeSums, entries }) => {
    put(ENTERPRISE_CONFIG_FILE, file);
    writeSums(entries());
  } });
  writeFileSync(join(altered, ENTERPRISE_CONFIG_FILE), file.replace('集团统一认证', '别的名字'));
  assert.match(inspectEmployeePackage(altered).problems.join('\n'), /enterprise-config\.json does not match its digest/u);
  // Reached through a symbolic link: refused like every other file the shell relies on.
  const linked = employeePackage(t);
  const outside = join(temp(t), 'config.json');
  writeFileSync(outside, file);
  let linkedOk = true;
  try {
    symlinkSync(outside, join(linked, ENTERPRISE_CONFIG_FILE));
  } catch {
    linkedOk = false;
  }
  if (!linkedOk) t.skip('symbolic links cannot be created here');
  else {
    const sums = join(linked, 'SHA256SUMS');
    writeFileSync(sums, `${readFileSync(sums, 'utf8')}${sha256Of(file)}  ${ENTERPRISE_CONFIG_FILE}\n`);
    assert.match(inspectEmployeePackage(linked).problems.join('\n'), /enterprise-config\.json is not a regular file of the package/u);
  }
});

test('the profile is initialized again only when it never was, or the package changed', (t) => {
  const markerPath = join(temp(t), 'state', 'first-run.json');
  const digest = 'd'.repeat(64);
  assert.equal(firstRunNeeded({ markerPath, manifestDigest: digest, profile: 'web' }), true);
  assert.equal(readFirstRunMarker(markerPath), null);
  assert.deepEqual(writeFirstRunMarker(markerPath, { manifestDigest: digest, profile: 'web' }), { schema: 'heluo-first-run/2', manifestDigest: digest, profile: 'web' });
  assert.equal(statSync(markerPath).mode & 0o777, 0o600);
  assert.equal(firstRunNeeded({ markerPath, manifestDigest: digest, profile: 'web' }), false);
  assert.equal(firstRunNeeded({ markerPath, manifestDigest: 'e'.repeat(64), profile: 'web' }), true);
  assert.equal(firstRunNeeded({ markerPath, manifestDigest: digest, profile: 'desktop' }), true);
  writeFileSync(markerPath, JSON.stringify({ schema: 'heluo-first-run/1', manifestDigest: digest, profile: 'web' }));
  assert.equal(firstRunNeeded({ markerPath, manifestDigest: digest, profile: 'web' }), false);
  writeFileSync(markerPath, '{truncated');
  assert.equal(readFirstRunMarker(markerPath), null);
  assert.equal(firstRunNeeded({ markerPath, manifestDigest: digest, profile: 'web' }), true);
});

/** An installer module in the current form: an entry and the capabilities it lists. */
const capableInstaller = (runInit) => ({ runInit, CAPABILITIES: ['pnpm-from-host', 'reinstall-on-store-mismatch', 'pnpm-store'] });

for (const platform of ['win32', 'darwin', 'linux']) {
  test(`${platform} first run passes Xiaoyuan to the optional installer and still installs other extensions offline`, async (t) => {
    const xiaoyuanFile = 'xiaoyuan-plugin/xiaoyuan.tgz';
    const skillsFile = 'skills-manager-plugin/skills-manager.tgz';
    const dir = employeePackage(t, {
      beforeSums: ({ dir: root, put, writeSums, entries }) => {
        const manifest = JSON.parse(readFileSync(join(root, 'employee-manifest.json'), 'utf8'));
        // 桌面壳核对并传递归档，安装器根据清单里的网络区域决定是否安装。
        manifest.packages.push(
          { role: 'xiaoyuan', name: '@heluo/forge-plugin-xiaoyuan', file: xiaoyuanFile, version: '1.2.3-corp.1', sha256: sha256Of('xiaoyuan bytes'), networkZones: ['office'] },
          { role: 'skills-manager', name: '@heluo/forge-plugin-skills-manager', file: skillsFile, sha256: sha256Of('skills bytes') },
        );
        put(xiaoyuanFile, 'xiaoyuan bytes');
        put(skillsFile, 'skills bytes');
        put('employee-manifest.json', JSON.stringify(manifest));
        writeSums(entries());
      },
    });
    const assets = inspectEmployeePackage(dir);
    assert.equal(assets.ok, true);
    assert.deepEqual(assets.manifest.packages.find(({ role }) => role === 'xiaoyuan').networkZones, ['office']);
    const calls = [];
    const result = { code: 0, result: { ok: true, xiaoyuan: { status: 'failed', code: 'XIAOYUAN_INSTALL_FAILED' } }, lines: ['installed enterprise'], warnings: [] };
    const input = {
      assets,
      installer: {
        ...capableInstaller(async ({ desktopXiaoyuan }) => { calls.push(desktopXiaoyuan); return result; }),
        CAPABILITIES: ['pnpm-from-host', 'maintenance', 'desktop-xiaoyuan'],
      },
      platform,
      dsh: '/apps/electron',
      profile: 'heluo-desktop',
      env: {},
    };
    const done = await initializeProfile({
      ...input,
      exec: async (bin, args) => { calls.push([bin, ...args]); return { code: 0 }; },
    });
    assert.deepEqual(calls, [
      { tarballPath: join(dir, xiaoyuanFile), version: '1.2.3-corp.1', sha256: sha256Of('xiaoyuan bytes') },
      ['/apps/electron', 'plugin', '--profile', 'heluo-desktop', 'add', join(dir, skillsFile), '--offline'],
    ]);
    assert.equal(done.result.xiaoyuan.status, 'failed');
    assert.match(done.lines.at(-1), /1 个/u);
    await assert.rejects(initializeProfile({ ...input, exec: async () => ({ code: 1 }) }), {
      code: 'FIRST_RUN_FAILED', details: { code: 'DESKTOP_PLUGIN_INSTALL_FAILED', reason: '附带插件安装失败。', lines: result.lines, warnings: [] },
    });
    writeFileSync(join(dir, xiaoyuanFile), 'bad bytes');
    assert.equal(inspectEmployeePackage(dir).ok, false, 'release verification refuses a damaged archive');
    assert.deepEqual(locateEnterpriseAssets({ candidates: [dir], platform }).xiaoyuan, { invalid: true });
    rmSync(join(dir, xiaoyuanFile));
    assert.equal(inspectEmployeePackage(dir).ok, false, 'release verification requires a valid optional archive');
    assert.deepEqual(locateEnterpriseAssets({ candidates: [dir], platform }).xiaoyuan, { invalid: true });
    assert.deepEqual((await locateEnterpriseAssetsAsync({ candidates: [dir], platform })).xiaoyuan, { invalid: true });
    rmSync(join(dir, skillsFile));
    assert.throws(() => locateEnterpriseAssets({ candidates: [dir], platform }), { code: 'ASSETS_INVALID' });
  });
}

test('managed Xiaoyuan requires the desktop profile, a supported platform and installer capabilities', async () => {
  const capabilities = ['pnpm-from-host', 'maintenance', 'desktop-xiaoyuan'];
  const assets = { pluginDirectory: '/employee/enterprise-plugin', manifestDigest: 'a'.repeat(64), xiaoyuan: { invalid: true } };
  for (const [platform, profile, declared] of [
    ['freebsd', 'heluo-desktop', capabilities],
    ['linux', 'web', capabilities],
    ['darwin', 'heluo-desktop', ['pnpm-from-host', 'maintenance']],
    ['win32', 'web', capabilities],
    ['win32', 'heluo-desktop', ['pnpm-from-host', 'desktop-xiaoyuan']],
    ['win32', 'heluo-desktop', ['pnpm-from-host', 'maintenance']],
  ]) {
    const installer = {
      CAPABILITIES: declared,
      async runInit(input) {
        assert.equal(Object.hasOwn(input, 'desktopXiaoyuan'), false);
        return { code: 0, lines: [], warnings: [], result: { ok: true } };
      },
    };
    await initializeProfile({ assets, installer, platform, profile, env: {}, dsh: '/apps/electron', exec: () => {} });
  }
});

test('the installer is handed the package, the profile and the embedded runtime, and its verdict is final', async (t) => {
  const assets = inspectEmployeePackage(employeePackage(t));
  const calls = [];
  const exec = () => {};
  const env = { PATH: '/usr/bin' };
  const runInit = async (input) => {
    calls.push(input);
    return calls.length === 1
      ? { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }
      : { code: 1, lines: ['init: 调用 dsh 失败（/some/host/path）'], warnings: [], result: { ok: false, error: { code: 'IAM_CLIENT_SECRET_PROVISION_FAILED', message: 'init: 调用 dsh 失败（/some/host/path）' } } };
  };
  const done = await initializeProfile({ assets, installer: capableInstaller(runInit), env, exec, profile: 'web', dsh: '/apps/electron' });
  // A success returns the installer's whole outcome: the conclusion, and what it printed.
  assert.deepEqual(done, { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } });
  // The shell's dsh carries its own pnpm, so the installer is told not to look for one; and the
  // shell owns the profile, so the installer may clear its node_modules when another pnpm linked it.
  assert.deepEqual(calls[0], {
    argv: ['--release', assets.pluginDirectory, '--profile', 'web', '--dsh', '/apps/electron', '--pnpm-from-host', '--reinstall-on-store-mismatch', '--json'],
    env,
    exec,
    desktopArchiveDigest: assets.manifestDigest,
  });
  // A failed verdict stops the first run, by the installer's code only; its text travels in the details,
  // for the status page and the log to say which cause stopped the run.
  const lines = ['企业插件初始化', 'profile：web'];
  const warnings = ['warn: 一条警告'];
  const stopped = await initializeProfile({
    assets,
    installer: capableInstaller(async () => ({ code: 1, lines, warnings, result: { ok: false, error: { code: 'IAM_CLIENT_SECRET_PROVISION_FAILED', message: 'init: 调用 dsh 失败（/some/host/path）', next: '修复凭据存储后重跑。' } } })),
    env,
    exec,
    profile: 'web',
    dsh: '/apps/electron',
  }).catch((error) => error);
  assert.ok(stopped instanceof ShellError);
  assert.deepEqual(stopped.details, { code: 'IAM_CLIENT_SECRET_PROVISION_FAILED', reason: 'init: 调用 dsh 失败（/some/host/path）', next: '修复凭据存储后重跑。', lines, warnings });
  assert.equal(stopped.message.includes('/some/host/path'), false, 'the message itself still repeats only the code');
  // No verdict at all is not success, and nothing is invented in its place.
  const blank = await initializeProfile({ assets, installer: capableInstaller(async () => undefined), env, exec, profile: 'web', dsh: '/apps/electron' }).catch((error) => error);
  assert.ok(blank instanceof ShellError && blank.code === 'FIRST_RUN_FAILED');
  assert.match(blank.message, /UNKNOWN/);
  assert.deepEqual(blank.details, { code: 'UNKNOWN', reason: '', next: '', lines: [], warnings: [] });
  // Without the installer or the runtime there is nothing to run.
  for (const missing of [{ installer: { CAPABILITIES: [] } }, { installer: {} }, { dsh: '' }, { dsh: undefined }]) {
    await assert.rejects(
      initializeProfile({ assets, installer: capableInstaller(runInit), env, exec, profile: 'web', dsh: '/apps/electron', ...missing }),
      (error) => error instanceof ShellError && error.code === 'BAD_ARGUMENT',
    );
  }
});

test('the installer is asked only for what it says it understands, whichever form it declares that in', async (t) => {
  const assets = inspectEmployeePackage(employeePackage(t));
  const exec = () => {};
  const env = { PATH: '/usr/bin' };
  const handed = (installer, extra = {}) => {
    const calls = [];
    return {
      calls,
      run: initializeProfile({
        assets,
        installer: { ...installer, runInit: async (input) => { calls.push(input); return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } }; } },
        env,
        exec,
        profile: 'web',
        dsh: '/apps/electron',
        ...extra,
      }),
    };
  };
  const argvOf = (result) => result.calls[0].argv;

  // The released form that already knew both flags exports their echo lines.
  const legacy = handed({ PNPM_FROM_HOST_LINE: '工具：…', REINSTALL_LINE: '修复：…' });
  await legacy.run;
  assert.deepEqual(argvOf(legacy), ['--release', assets.pluginDirectory, '--profile', 'web', '--dsh', '/apps/electron', '--pnpm-from-host', '--reinstall-on-store-mismatch', '--json']);
  // The form between the two flags: it knows the host pnpm, not the repair grant.
  const middle = handed({ PNPM_FROM_HOST_LINE: '工具：…' });
  await middle.run;
  assert.deepEqual(argvOf(middle), ['--release', assets.pluginDirectory, '--profile', 'web', '--dsh', '/apps/electron', '--pnpm-from-host', '--json']);

  // A capability list rules over everything; entries that are not strings are not capabilities.
  const filtered = handed({ CAPABILITIES: ['pnpm-from-host', 'reinstall-on-store-mismatch', 42, null] });
  await filtered.run;
  assert.deepEqual(argvOf(filtered), ['--release', assets.pluginDirectory, '--profile', 'web', '--dsh', '/apps/electron', '--pnpm-from-host', '--reinstall-on-store-mismatch', '--json']);

  // The store is handed over only when the installer understands it and one was named.
  const withStore = handed(capableInstaller(() => {}), { pnpmStore: '/store/v10' });
  await withStore.run;
  assert.deepEqual(argvOf(withStore), ['--release', assets.pluginDirectory, '--profile', 'web', '--dsh', '/apps/electron', '--pnpm-from-host', '--reinstall-on-store-mismatch', '--pnpm-store', '/store/v10', '--json']);
  // An installer that never heard of the argument is not given it, store or not.
  const legacyStore = handed({ PNPM_FROM_HOST_LINE: '工具：…' }, { pnpmStore: '/store/v10' });
  await legacyStore.run;
  assert.equal(argvOf(legacyStore).includes('--pnpm-store'), false);
  // A probe that named no store hands nothing over.
  const unnamed = handed(capableInstaller(() => {}), { pnpmStore: null });
  await unnamed.run;
  assert.equal(argvOf(unnamed).includes('--pnpm-store'), false);
});

test('an installer older than the shell is refused with the reason, not "unknown argument"', async (t) => {
  const assets = inspectEmployeePackage(employeePackage(t));
  const exec = () => {};
  const env = { PATH: '/usr/bin' };
  // The form before the flags: an entry, and nothing the probe can read —
  // whether the list is absent or empty makes no difference.
  for (const older of [{ runInit: async () => ({ code: 0, lines: [], warnings: [], result: { ok: true } }) }, { runInit: async () => ({ code: 0, lines: [], warnings: [], result: { ok: true } }), CAPABILITIES: [] }]) {
    await assert.rejects(
      initializeProfile({ assets, installer: older, env, exec, profile: 'web', dsh: '/apps/electron' }),
      (error) => error instanceof ShellError
        && error.code === 'INSTALLER_CAPABILITY_MISSING'
        && /--pnpm-from-host/.test(error.message)
        && /employee package built with this application/.test(error.message),
    );
  }
});

test('dshVersion mismatch triggers first run and archiveIncompatibleProfile only moves the managed profile', (t) => {
  const root = temp(t);
  const markerPath = join(root, 'userData', 'first-run.json');
  const dshHome = join(root, '.dsh');
  const profileDir = join(dshHome, 'profiles', 'heluo-desktop');
  const webProfileDir = join(dshHome, 'profiles', 'web');
  const manualBackupDir = join(dshHome, 'profiles', 'heluo-desktop.bak-manual');
  const credentials = join(dshHome, 'credentials.sqlite');

  // Legacy marker without dshVersion is not misclassified as cross-version.
  writeFirstRunMarker(markerPath, { manifestDigest: 'digest-1', profile: 'heluo-desktop' });
  assert.equal(firstRunNeeded({ markerPath, manifestDigest: 'digest-1', profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5' }), false);

  writeFirstRunMarker(markerPath, { manifestDigest: 'digest-1', profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5' });
  assert.equal(firstRunNeeded({ markerPath, manifestDigest: 'digest-1', profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5' }), false);
  assert.equal(firstRunNeeded({ markerPath, manifestDigest: 'digest-1', profile: 'heluo-desktop', dshVersion: '0.2.3' }), true);

  mkdirSync(profileDir, { recursive: true });
  mkdirSync(join(dshHome, 'profiles', 'heluo-desktop.bak-1700000000100'), { recursive: true });
  mkdirSync(manualBackupDir, { recursive: true });
  mkdirSync(webProfileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), '{"name":"old"}');
  writeFileSync(join(manualBackupDir, 'package.json'), '{"name":"manual"}');
  writeFileSync(join(webProfileDir, 'package.json'), '{"name":"web"}');
  writeFileSync(credentials, 'keep');

  // Failed rename keeps original profile, older auto backup, manual backup, and marker intact.
  assert.throws(
    () => archiveIncompatibleProfile({
      profileDir,
      markerPath,
      now: () => new Date(1700000002000),
      rename: () => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); },
    }),
    (error) => error instanceof ShellError && error.code === 'FIRST_RUN_MARKER',
  );
  assert.equal(readFileSync(join(profileDir, 'package.json'), 'utf8'), '{"name":"old"}');
  assert.equal(readdirSync(join(dshHome, 'profiles')).includes('heluo-desktop.bak-1700000000100'), true);
  assert.notEqual(readFirstRunMarker(markerPath), null);

  // Failed marker removal rolls back profile rename and leaves marker intact.
  assert.throws(
    () => archiveIncompatibleProfile({
      profileDir,
      markerPath,
      now: () => new Date(1700000002000),
      remove: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); },
    }),
    (error) => error instanceof ShellError && error.code === 'FIRST_RUN_MARKER',
  );
  assert.equal(readFileSync(join(profileDir, 'package.json'), 'utf8'), '{"name":"old"}');
  assert.notEqual(readFirstRunMarker(markerPath), null);

  // Successful archive keeps older backups until pruneManagedBackups runs after a clean startup.
  const res = archiveIncompatibleProfile({ profileDir, markerPath, now: () => new Date(1700000002000) });
  assert.equal(res.markerRemoved, true);
  assert.equal(res.archivedTo, join(dshHome, 'profiles', 'heluo-desktop.bak-1700000002000'));
  assert.equal(statSync(res.archivedTo).isDirectory(), true);
  assert.equal(readdirSync(join(dshHome, 'profiles')).includes('heluo-desktop'), false);
  assert.equal(readdirSync(join(dshHome, 'profiles')).includes('heluo-desktop.bak-1700000000100'), true);
  pruneManagedBackups({ profileDir });
  assert.equal(readdirSync(join(dshHome, 'profiles')).includes('heluo-desktop.bak-1700000000100'), false);
  assert.equal(readdirSync(join(dshHome, 'profiles')).includes('heluo-desktop.bak-1700000002000'), true);
  // If clock rolled back so the newly archived profile has a smaller timestamp than an older backup, keepPath still wins.
  const olderLarger = join(dshHome, 'profiles', 'heluo-desktop.bak-1800000000000');
  mkdirSync(olderLarger, { recursive: true });
  pruneManagedBackups({ profileDir, keepPath: res.archivedTo });
  assert.equal(readdirSync(join(dshHome, 'profiles')).includes('heluo-desktop.bak-1800000000000'), false);
  assert.equal(readdirSync(join(dshHome, 'profiles')).includes('heluo-desktop.bak-1700000002000'), true);
  assert.equal(readFileSync(join(manualBackupDir, 'package.json'), 'utf8'), '{"name":"manual"}');
  assert.equal(readFileSync(join(webProfileDir, 'package.json'), 'utf8'), '{"name":"web"}');
  assert.equal(readFileSync(credentials, 'utf8'), 'keep');
  assert.equal(readFirstRunMarker(markerPath), null);

  // If marker removal and rollback rename both fail, firstRunNeeded still requires initialization because profileDir is gone.
  const brokenProfileDir = join(dshHome, 'profiles', 'broken-reset');
  const brokenMarker = join(root, 'userData', 'broken-first-run.json');
  mkdirSync(brokenProfileDir, { recursive: true });
  writeFirstRunMarker(brokenMarker, { manifestDigest: 'digest-1', profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5' });
  let renameCalls = 0;
  assert.throws(
    () => archiveIncompatibleProfile({
      profileDir: brokenProfileDir,
      markerPath: brokenMarker,
      now: () => new Date(1700000003000),
      rename: (from, to) => {
        renameCalls += 1;
        if (renameCalls === 1) return renameSync(from, to);
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      },
      remove: () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); },
    }),
    (error) => error instanceof ShellError && error.code === 'FIRST_RUN_MARKER',
  );
  assert.equal(firstRunNeeded({ markerPath: brokenMarker, manifestDigest: 'digest-1', profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5', profileDir: brokenProfileDir }), true);

  const lockPath = join(root, 'runtime-lock.json');
  writeFileSync(lockPath, JSON.stringify({ dsh: { version: '0.2.2-rc.5' } }));
  assert.equal(readEmbeddedDshVersion(lockPath), '0.2.2-rc.5');
  assert.equal(readEmbeddedDshVersion(join(root, 'missing.json')), null);
});

test('an employee package with engineering-plugin is verified and handed to an installer that supports --engineering', async (t) => {
  const without = inspectEmployeePackage(employeePackage(t));
  assert.equal(without.ok, true);
  assert.equal(without.engineeringDirectory, null);

  const dir = employeePackage(t, { engineering: true });
  const inspected = inspectEmployeePackage(dir);
  assert.equal(inspected.ok, true);
  assert.equal(inspected.engineeringDirectory, join(dir, 'engineering-plugin'));

  const missingManifest = employeePackage(t, { engineering: true });
  rmSync(join(missingManifest, 'engineering-plugin/bundle-manifest.json'));
  assert.equal(inspectEmployeePackage(missingManifest).ok, false);

  const calls = [];
  await initializeProfile({
    assets: inspected,
    installer: {
      CAPABILITIES: ['pnpm-from-host', 'reinstall-on-store-mismatch', 'pnpm-store', 'engineering'],
      runInit: async (input) => {
        calls.push(input.argv);
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    },
    env: {},
    exec: async () => ({ code: 0 }),
    profile: 'heluo-desktop',
    dsh: '/apps/electron',
  });
  assert.deepEqual(calls[0], [
    '--release', inspected.pluginDirectory,
    '--profile', 'heluo-desktop',
    '--dsh', '/apps/electron',
    '--pnpm-from-host',
    '--reinstall-on-store-mismatch',
    '--engineering', inspected.engineeringDirectory,
    '--json',
  ]);
});

/** Put the desktop sections into a packaged enterprise configuration file. */
function writeDesktopSections(dir, desktop) {
  writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop } }));
}

test('readDesktopIamPolicy accepts only an explicit http origin and rejects paths, https and a section of another shape', (t) => {
  const dir = temp(t);
  assert.deepEqual(readDesktopIamPolicy(dir), { allowedHttpOrigin: null });
  // The file without the section, and a section without the value: unconfigured.
  writeDesktopSections(dir, { update: { feedUrl: 'https://update.corp.example/feed' } });
  assert.deepEqual(readDesktopIamPolicy(dir), { allowedHttpOrigin: null });
  writeDesktopSections(dir, { iam: {} });
  assert.deepEqual(readDesktopIamPolicy(dir), { allowedHttpOrigin: null });

  writeDesktopSections(dir, { iam: { allowedHttpOrigin: 'http://iam.corp.example:8080' } });
  assert.deepEqual(readDesktopIamPolicy(dir), { allowedHttpOrigin: 'http://iam.corp.example:8080' });

  const withCredentials = new URL('http://iam.corp.example');
  withCredentials.username = 'user';
  withCredentials.password = 'synthetic';
  for (const bad of [
    { allowedHttpOrigin: 'https://iam.corp.example' },
    { allowedHttpOrigin: 'http://iam.corp.example/path' },
    { allowedHttpOrigin: withCredentials.href },
    { allowedHttpOrigin: 42 },
    'http://iam.corp.example:8080',
  ]) {
    writeDesktopSections(dir, { iam: bad });
    assert.deepEqual(readDesktopIamPolicy(dir), { allowedHttpOrigin: null }, JSON.stringify(bad));
  }
  // A file that is not a well-formed enterprise configuration file leaves the policy unconfigured as well.
  for (const text of ['{not json', JSON.stringify({ schema: 'wrong/1', config: { desktop: { iam: { allowedHttpOrigin: 'http://iam.corp.example:8080' } } } })]) {
    writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), text);
    assert.deepEqual(readDesktopIamPolicy(dir), { allowedHttpOrigin: null }, text);
  }
});

test('readTrustedOpenPolicy keeps the session only on the literal true and reads both trusted open sections as one registration', (t) => {
  const dir = temp(t);
  const unconfigured = { sessionReuse: false, trustedOpen: null };
  assert.deepEqual(readTrustedOpenPolicy(dir), unconfigured);
  // The file without the section, and a section without the values: unconfigured.
  writeDesktopSections(dir, { update: { feedUrl: 'https://update.corp.example/feed' } });
  assert.deepEqual(readTrustedOpenPolicy(dir), unconfigured);
  writeDesktopSections(dir, { iam: {} });
  assert.deepEqual(readTrustedOpenPolicy(dir), unconfigured);
  for (const bad of [undefined, 'true', 1, 'TRUE', null]) {
    writeDesktopSections(dir, { iam: { sessionReuse: bad } });
    assert.deepEqual(readTrustedOpenPolicy(dir), unconfigured, JSON.stringify(bad));
  }

  writeDesktopSections(dir, { iam: { sessionReuse: true } });
  assert.deepEqual(readTrustedOpenPolicy(dir), { sessionReuse: true, trustedOpen: null });

  const registered = {
    '@heluo/forge-docs': {
      origins: ['https://docs.corp.example', 'http://docs-intranet.corp.example:8080'],
      callbacks: ['http://127.0.0.1:53682/callback', 'http://[::1]:53682/callback'],
    },
    'forge-partner': { origins: ['https://partner.corp.example'], callbacks: [] },
  };
  writeDesktopSections(dir, {
    iam: {
      sessionReuse: true,
      trustedOpenOrigins: { '@heluo/forge-docs': registered['@heluo/forge-docs'].origins, 'forge-partner': ['https://partner.corp.example'] },
      trustedOpenCallbacks: { '@heluo/forge-docs': registered['@heluo/forge-docs'].callbacks },
    },
  });
  const policy = readTrustedOpenPolicy(dir);
  assert.deepEqual(policy, { sessionReuse: true, trustedOpen: registered });
  // The registration is handed out frozen: a caller cannot add an origin to it.
  assert.ok(Object.isFrozen(policy.trustedOpen) && Object.isFrozen(policy.trustedOpen['@heluo/forge-docs'].origins));

  // One wrong plugin name, address or shape leaves the whole registration unconfigured. The
  // switch and the HTTP policy beside it are judged on their own and stay as written.
  const withCredentials = new URL('https://docs.corp.example');
  withCredentials.username = 'user';
  for (const bad of [
    { trustedOpenOrigins: 'https://docs.corp.example' },
    { trustedOpenOrigins: [] },
    { trustedOpenOrigins: { Docs: ['https://docs.corp.example'] } },
    { trustedOpenOrigins: { '@docs': ['https://docs.corp.example'] } },
    { trustedOpenOrigins: { '@heluo/forge-docs': 'https://docs.corp.example' } },
    { trustedOpenOrigins: { '@heluo/forge-docs': [] } },
    { trustedOpenOrigins: { '@heluo/forge-docs': [42] } },
    { trustedOpenOrigins: { '@heluo/forge-docs': ['https://docs.corp.example/path'] } },
    { trustedOpenOrigins: { '@heluo/forge-docs': ['https://docs.corp.example?'] } },
    { trustedOpenOrigins: { '@heluo/forge-docs': ['https://docs.corp.example:443'] } },
    { trustedOpenOrigins: { '@heluo/forge-docs': ['https://*.corp.example'] } },
    { trustedOpenOrigins: { '@heluo/forge-docs': [withCredentials.href] } },
    { trustedOpenOrigins: { '@heluo/forge-docs': ['https://docs.corp.example', 'https://docs.corp.example'] } },
    { trustedOpenOrigins: { '@heluo/forge-docs': ['https://docs.corp.example'], 'forge-partner': ['not a url'] } },
    { trustedOpenCallbacks: { '@heluo/forge-docs': ['http://127.0.0.1:53682/callback'] } },
    { trustedOpenCallbacks: { '@heluo/forge-docs': ['https://127.0.0.1:53682/callback'] } },
    { trustedOpenCallbacks: { '@heluo/forge-docs': ['http://localhost:53682/callback'] } },
    { trustedOpenCallbacks: { '@heluo/forge-docs': ['http://127.0.0.1/callback'] } },
    { trustedOpenCallbacks: { '@heluo/forge-docs': ['http://127.0.0.1:80/callback'] } },
    { trustedOpenCallbacks: { '@heluo/forge-docs': ['http://127.0.0.1:53682/'] } },
    { trustedOpenCallbacks: { '@heluo/forge-docs': ['http://127.0.0.1:53682/callback?code=x'] } },
    { trustedOpenCallbacks: { '@heluo/forge-docs': ['http://127.0.0.1:53682/callback#x'] } },
    { trustedOpenCallbacks: 'http://127.0.0.1:53682/callback' },
  ]) {
    writeDesktopSections(dir, { iam: { sessionReuse: true, allowedHttpOrigin: 'http://iam.corp.example:8080', ...bad } });
    assert.deepEqual(readTrustedOpenPolicy(dir), { sessionReuse: true, trustedOpen: null }, JSON.stringify(bad));
    assert.deepEqual(readDesktopIamPolicy(dir), { allowedHttpOrigin: 'http://iam.corp.example:8080' }, JSON.stringify(bad));
  }
  // A file that is not a well-formed enterprise configuration file leaves the policy unconfigured as a whole.
  for (const text of ['{not json', JSON.stringify({ schema: 'wrong/1', config: { desktop: { iam: { sessionReuse: true } } } })]) {
    writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), text);
    assert.deepEqual(readTrustedOpenPolicy(dir), unconfigured, text);
  }
});

test('readDesktopPresentation keeps only a short, plain platform name and falls back otherwise', (t) => {
  const dir = temp(t);
  assert.deepEqual(readDesktopPresentation(dir), { iamDisplayName: null });

  writeDesktopSections(dir, { presentation: { iamDisplayName: '  集团统一认证  ' } });
  assert.deepEqual(readDesktopPresentation(dir), { iamDisplayName: '集团统一认证' });

  const tooLong = '一'.repeat(41);
  for (const bad of [{}, { iamDisplayName: '   ' }, { iamDisplayName: tooLong }, { iamDisplayName: '企业\u0007认证' }, { iamDisplayName: 7 }, '集团统一认证']) {
    writeDesktopSections(dir, { presentation: bad });
    assert.deepEqual(readDesktopPresentation(dir), { iamDisplayName: null }, JSON.stringify(bad));
  }
  // A file that is not a well-formed enterprise configuration file: the built-in name, never a guess.
  for (const text of [
    '{not json',
    JSON.stringify({ schema: 'wrong/1', config: { desktop: { presentation: { iamDisplayName: '集团统一认证' } } } }),
    JSON.stringify({ schema: ENTERPRISE_CONFIG_SCHEMA, config: { desktop: '集团统一认证' } }),
  ]) {
    writeFileSync(join(dir, ENTERPRISE_CONFIG_FILE), text);
    assert.deepEqual(readDesktopPresentation(dir), { iamDisplayName: null }, text);
  }
  assert.deepEqual(readDesktopPresentation(''), { iamDisplayName: null });
});

test('a managed installer cannot complete desktop first run without structural Foundation evidence', async (t) => {
  const assets = inspectEmployeePackage(employeePackage(t));
  const verification = { exitCode: 0, dumpConfig: true, profileAligned: true };
  const run = (result) => initializeProfile({
    assets,
    installer: {
      CAPABILITIES: ['pnpm-from-host', 'maintenance'],
      FOUNDATION_CONTRACT_VERSION: 1,
      DEFAULT_HOST_VERSION: '0.2.2-rc.5',
      runInit: async () => ({ code: 0, result: { ok: true, status: 'installed', mounted: 'unknown', ...result } }),
    },
    env: {},
    exec: async () => ({ code: 0 }),
    profile: 'heluo-desktop',
    dsh: '/apps/electron',
  });
  await assert.rejects(run({ verified: verification }), { code: 'FIRST_RUN_FOUNDATION_UNVERIFIED' });
  await assert.rejects(run({ verified: verification, forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.3-alpha.1' } }), { code: 'FIRST_RUN_FOUNDATION_UNVERIFIED' });
  const accepted = await run({
    verified: { ...verification, foundation: true },
    forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' },
    artifact: { identity: 'confirmed' },
    profile: 'heluo-desktop',
  });
  assert.equal(accepted.result.mounted, 'unknown');
});

test('workspace boot rechecks managed configuration without employee assets', async (t) => {
  const profileDir = temp(t);
  const entry = '@heluo/forge-enterprise-bundle';
  const packageDir = join(profileDir, 'node_modules', ...entry.split('/'));
  mkdirSync(packageDir, { recursive: true });
  const manifestPath = join(packageDir, 'package.json');
  writeFileSync(manifestPath, JSON.stringify({ name: entry, forgeEnterprise: { contractVersion: 1 } }));
  const selection = (bundles) => writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: { [entry]: 'file:archive.tgz' }, dsh: { profile: { bundles } } }));
  selection([entry]);
  const observed = [];
  let refuse = false;
  const check = () => verifyProfileForWorkspace({
    profileDir, profile: 'heluo-desktop', dsh: '/apps/electron', env: {}, runtimePatch: '/apps/guard.yml',
    verifyInstalled: async ({ profile, allowLegacy, runtimePatch }) => {
      observed.push([profile, allowLegacy, runtimePatch]);
      if (refuse) throw new Error('effective config drift');
    },
  });
  assert.deepEqual(await check(), { foundation: true });
  refuse = true;
  await assert.rejects(check(), { code: 'WORKSPACE_FOUNDATION_UNVERIFIED' });
  // A managed receipt is still managed if the package no longer declares the contract.
  writeFileSync(manifestPath, JSON.stringify({ name: entry }));
  writeFileSync(join(profileDir, '.heluo-enterprise-install.json'), JSON.stringify({ forgeEnterprise: { contractVersion: 1 } }));
  await assert.rejects(check(), { code: 'WORKSPACE_FOUNDATION_UNVERIFIED' });
  selection([]);
  await assert.rejects(check(), { code: 'WORKSPACE_FOUNDATION_UNVERIFIED' });
  assert.deepEqual(observed, Array.from({ length: 3 }, () => ['heluo-desktop', false, '/apps/guard.yml']));
});

 test('workspace boot passes only the inactive standalone names from verification to the shell', async (t) => {
   const profileDir = temp(t);
   const entry = '@heluo/forge-enterprise-bundle';
   const packageDir = join(profileDir, 'node_modules', ...entry.split('/'));
   mkdirSync(packageDir, { recursive: true });
   writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: entry, forgeEnterprise: { contractVersion: 1 } }));
   writeFileSync(join(profileDir, 'package.json'), JSON.stringify({
     dependencies: { [entry]: 'file:archive.tgz' }, dsh: { profile: { bundles: [entry] } },
   }));
   const checked = await verifyProfileForWorkspace({
     profileDir, profile: 'heluo-desktop', dsh: '/apps/electron', env: {}, runtimePatch: '/apps/guard.yml',
     verifyInstalled: async () => ({ foundation: true, inactiveStandalone: ['@heluo/forge-plugin-doc', 42, 'other'] }),
   });
   assert.deepEqual(checked, { foundation: true, inactiveStandalone: ['@heluo/forge-plugin-doc'] });
 });

test('desktop accepts preserved Engineering states only with a matching managed outcome and negotiated capability', async (t) => {
  const assets = inspectEmployeePackage(employeePackage(t, { engineering: true }));
  const run = (engineering, { supported = true, withEngineering = true, legacy = false, status = 'already-installed' } = {}) => {
    const calls = [];
    const outcome = initializeProfile({
      assets: withEngineering ? assets : { pluginDirectory: assets.pluginDirectory },
      installer: {
        CAPABILITIES: ['pnpm-from-host', 'engineering', ...(supported ? ['preserve-engineering-state'] : [])],
        FOUNDATION_CONTRACT_VERSION: 1,
        DEFAULT_HOST_VERSION: '0.2.2-rc.5',
        runInit: async ({ argv }) => {
          calls.push(...argv);
          return { code: 0, result: {
            ok: true, status, profile: 'heluo-desktop',
            ...(legacy ? { foundationStatus: 'legacy-release' } : {}),
            artifact: { identity: 'confirmed' }, verified: { foundation: true, dumpConfig: true, profileAligned: true },
            forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' }, engineering,
          } };
        },
      },
      env: {}, exec: () => assert.fail('the fixture does not run a process'), profile: 'heluo-desktop', dsh: '/apps/electron',
    });
    return { calls, outcome };
  };
  const flag = '--preserve-engineering-state';
  const preserved = { status: 'preserved-uninstalled', selected: false };
  const requested = run(preserved);
  assert.equal((await requested.outcome).result.engineering, preserved);
  assert.ok(requested.calls.includes(flag));
  const unsupported = run(preserved, { supported: false });
  await assert.rejects(unsupported.outcome, { code: 'FIRST_RUN_FOUNDATION_UNVERIFIED' });
  assert.ok(!unsupported.calls.includes(flag));
  const withoutAssets = run(undefined, { withEngineering: false });
  await withoutAssets.outcome;
  assert.ok(!withoutAssets.calls.includes(flag));
  await assert.rejects(run(preserved, { withEngineering: false }).outcome, { code: 'FIRST_RUN_FOUNDATION_UNVERIFIED' });
  await assert.rejects(run(preserved, { legacy: true }).outcome, { code: 'FIRST_RUN_FOUNDATION_UNVERIFIED' });
  await assert.rejects(run({ ...preserved, selected: true, artifact: { identity: 'confirmed' } }).outcome, { code: 'FIRST_RUN_FOUNDATION_UNVERIFIED' });
  const native = { status: 'preserved-native', selected: true };
  await run(native).outcome;
  await run({ ...native, selected: false }).outcome;
  await assert.rejects(run(native, { supported: false }).outcome, { code: 'FIRST_RUN_FOUNDATION_UNVERIFIED' });
  await assert.rejects(run(native, { status: 'installed' }).outcome, { code: 'FIRST_RUN_FOUNDATION_UNVERIFIED' });
  await assert.rejects(run({ ...native, selected: 'true' }).outcome, { code: 'FIRST_RUN_FOUNDATION_UNVERIFIED' });
  await assert.rejects(run({ status: 'installed', selected: true }).outcome, { code: 'FIRST_RUN_FOUNDATION_UNVERIFIED' });
  await run({ status: 'installed', selected: true, artifact: { identity: 'confirmed' } }).outcome;
});

test('inspectFoundationLock classifies unconfirmed recovery and stale owner locks for safe reset', async (t) => {
  const { inspectFoundationLock, archiveIncompatibleProfile } = await import('../src/first-run.mjs');
  const root = mkdtempSync(join(tmpdir(), 'heluo-desktop-lock-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profileDir = join(root, 'heluo-desktop');
  const lockDir = join(root, '.heluo-desktop.heluo-foundation-lock');
  const markerPath = join(root, 'first-run.json');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(markerPath, '{}');

  assert.deepEqual(inspectFoundationLock(profileDir), { locked: false, recoverable: false, lockDir });

  // Empty/external lock is not recoverable while fresh, but stale empty or released leftover is recoverable.
  mkdirSync(lockDir, { recursive: true });
  assert.equal(inspectFoundationLock(profileDir).recoverable, false);
  archiveIncompatibleProfile({ profileDir, markerPath, clearRecoveryLock: true });
  assert.equal(existsSync(lockDir), true);

  assert.deepEqual(inspectFoundationLock(profileDir, { nowMs: Date.now() + 60_000 }), {
    locked: true, recoverable: true, reason: 'stale-empty', lockDir,
  });

  writeFileSync(join(lockDir, 'released.json'), JSON.stringify({ released: true }));
  assert.deepEqual(inspectFoundationLock(profileDir), {
    locked: true, recoverable: true, reason: 'released-leftover', lockDir,
  });
  const clearedReleased = archiveIncompatibleProfile({ profileDir, markerPath, clearRecoveryLock: true });
  assert.equal(clearedReleased.lockCleared, true);
  assert.equal(existsSync(lockDir), false);

  // Recreate profile + recovery.json lock and verify clearRecoveryLock removes it.
  mkdirSync(profileDir, { recursive: true });
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'recovery.json'), JSON.stringify({ status: 'unconfirmed', code: 'IAM_CLIENT_SECRET_PROVISION_FAILED' }));
  assert.deepEqual(inspectFoundationLock(profileDir), { locked: true, recoverable: true, reason: 'unconfirmed-rollback', lockDir });
  const cleared = archiveIncompatibleProfile({ profileDir, markerPath, clearRecoveryLock: true });
  assert.equal(cleared.lockCleared, true);
  assert.equal(existsSync(lockDir), false);
});

test('archiveIncompatibleProfile fails closed and rolls back if clearing a recoverable lock fails', { skip: process.platform === 'win32' }, async (t) => {
  const { chmodSync } = await import('node:fs');
  const { archiveIncompatibleProfile } = await import('../src/first-run.mjs');
  const root = mkdtempSync(join(tmpdir(), 'heluo-desktop-lock-fail-'));
  t.after(() => {
    try { chmodSync(join(root, '.heluo-desktop.heluo-foundation-lock'), 0o700); } catch {}
    rmSync(root, { recursive: true, force: true });
  });
  const profileDir = join(root, 'heluo-desktop');
  const lockDir = join(root, '.heluo-desktop.heluo-foundation-lock');
  const markerPath = join(root, 'first-run.json');
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'keep.txt'), 'original');
  mkdirSync(lockDir, { recursive: true });
  writeFileSync(join(lockDir, 'recovery.json'), JSON.stringify({ status: 'unconfirmed' }));
  chmodSync(lockDir, 0o500);

  assert.throws(() => archiveIncompatibleProfile({ profileDir, markerPath, clearRecoveryLock: true }), { code: 'FIRST_RUN_MARKER' });
  assert.equal(existsSync(join(profileDir, 'keep.txt')), true);
});

test('initializeProfile forwards deferCli and timings only when advertised, and preserves failure timings', async (t) => {
  const assets = inspectEmployeePackage(employeePackage(t));
  const received = [];
  const call = (capabilities, outcome) => initializeProfile({
    assets,
    installer: {
      CAPABILITIES: capabilities,
      runInit: async (input) => {
        received.push({ deferCli: input.deferCli, timings: input.timings });
        return outcome;
      },
    },
    env: {},
    exec: () => assert.fail('fixture does not exec'),
    profile: 'heluo-desktop',
    dsh: '/apps/electron',
  });
  await call(['pnpm-from-host'], { code: 0, result: { ok: true, status: 'installed' } });
  await call(['pnpm-from-host', 'defer-cli', 'timings'], { code: 0, result: { ok: true, status: 'installed' } });
  assert.deepEqual(received, [
    { deferCli: undefined, timings: undefined },
    { deferCli: true, timings: true },
  ]);
  await assert.rejects(
    call(['pnpm-from-host', 'timings'], {
      code: 1,
      result: { ok: false, error: { code: 'INSTALL_FAILED', message: 'boom' }, timings: { host: 4, install: 99 } },
    }),
    (error) => error instanceof ShellError && error.code === 'FIRST_RUN_FAILED'
      && error.details.timings?.host === 4 && error.details.timings?.install === 99,
  );
});

test('initializeProfile passes --reinstall-without-rollback only for heluo-desktop with maintenance', async () => {
  const seen = [];
  const call = (profile, extra = []) => initializeProfile({
    assets: { pluginDirectory: '/assets/plugin', extensions: [] },
    installer: {
      runInit: async (input) => {
        seen.push(input.argv);
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
      CAPABILITIES: ['pnpm-from-host', 'reinstall-on-store-mismatch', 'maintenance', 'reinstall-without-rollback', ...extra],
    },
    env: {},
    exec: () => assert.fail('fixture does not exec'),
    profile,
    dsh: '/apps/electron',
  });
  await call('heluo-desktop');
  await call('web');
  assert.ok(seen[0].includes('--reinstall-without-rollback'));
  assert.ok(!seen[1].includes('--reinstall-without-rollback'));
});

test('initializeProfile forwards extensions and retireUnmatchedExtensions when installer advertises extensions capability', async (t) => {
  const dir = employeePackage(t);
  const skillsFile = 'skills-manager-plugin/heluo-forge-plugin-skills-manager-1.2.3.tgz';
  mkdirSync(join(dir, 'skills-manager-plugin'), { recursive: true });
  writeFileSync(join(dir, skillsFile), 'skills bytes');
  const manifest = JSON.parse(readFileSync(join(dir, 'employee-manifest.json'), 'utf8'));
  manifest.packages.push({
    role: 'skills-manager',
    name: '@heluo/forge-plugin-skills-manager',
    version: '1.2.3',
    file: skillsFile,
    sha256: sha256Of('skills bytes'),
  });
  writeFileSync(join(dir, 'employee-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const sums = readFileSync(join(dir, 'SHA256SUMS'), 'utf8')
    .split('\n')
    .filter((line) => line && !line.endsWith('  employee-manifest.json'));
  sums.push(`${sha256Of(readFileSync(join(dir, 'employee-manifest.json')))}  employee-manifest.json`);
  sums.push(`${sha256Of('skills bytes')}  ${skillsFile}`);
  writeFileSync(join(dir, 'SHA256SUMS'), `${sums.join('\n')}\n`);
  const assets = inspectEmployeePackage(dir);

  let seenRunInit;
  let execCalled = false;
  await initializeProfile({
    assets,
    installer: {
      CAPABILITIES: ['pnpm-from-host', 'extensions'],
      runInit: async (input) => {
        seenRunInit = input;
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
      },
    },
    env: {},
    exec: async () => { execCalled = true; return { code: 0 }; },
    profile: 'heluo-desktop',
    dsh: '/apps/electron',
  });
  assert.deepEqual(seenRunInit.extensions, [join(dir, skillsFile)]);
  assert.equal(seenRunInit.retireUnmatchedExtensions, true);
  assert.equal(execCalled, false, '支持 extensions 能力时不应在 runInit 外二次调用 dsh plugin add');
});

test('installerMatchesBundled compares file contents and handles missing or invalid paths', (t) => {
  const dir = temp(t);
  const a = join(dir, 'a.mjs');
  const b = join(dir, 'b.mjs');
  const c = join(dir, 'c.mjs');
  writeFileSync(a, 'same installer bytes\n');
  writeFileSync(b, 'same installer bytes\n');
  writeFileSync(c, 'different installer bytes\n');
  assert.equal(installerMatchesBundled(a, b), true);
  assert.equal(installerMatchesBundled(a, c), false);
  assert.equal(installerMatchesBundled(a, join(dir, 'missing.mjs')), false);
  assert.equal(installerMatchesBundled('', b), false);
});

test('reconcileProfileToolchain forwards signal to installer.reconcileCliToolchain and skips when absent', async () => {
  assert.deepEqual(await reconcileProfileToolchain({ installer: {} }), { skipped: true });
  const controller = new AbortController();
  let seen = null;
  const exec = async () => ({ code: 0 });
  const outcome = await reconcileProfileToolchain({
    installer: {
      reconcileCliToolchain: async (input) => {
        seen = input;
        return { code: 0, result: { ok: true, toolchain: { status: 'unchanged' } } };
      },
    },
    env: { PATH: '/usr/bin' },
    exec,
    profile: 'heluo-desktop',
    dsh: '/apps/electron',
    signal: controller.signal,
  });
  assert.equal(outcome.result.toolchain.status, 'unchanged');
  assert.deepEqual(seen, {
    profile: 'heluo-desktop',
    dsh: '/apps/electron',
    env: { PATH: '/usr/bin' },
    exec,
    signal: controller.signal,
  });
});

test('initializeProfile forwards deferToolchain and runtimePatch for heluo-desktop and fails closed when webGate is unverified', async (t) => {
  const assets = inspectEmployeePackage(employeePackage(t));
  const patchPath = resolve(join(temp(t), 'foundation-web.patch.yml'));
  const seen = [];
  const baseResult = {
    ok: true,
    profile: 'heluo-desktop',
    status: 'installed',
    artifact: { identity: 'confirmed' },
    verified: { foundation: true, dumpConfig: true, profileAligned: true, webGate: true },
    forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5' },
  };
  const call = ({ profile = 'heluo-desktop', capabilities = [], runtimePatch = patchPath, result = { ...baseResult, profile } }) => initializeProfile({
    assets,
    installer: {
      CAPABILITIES: ['pnpm-from-host', ...capabilities],
      FOUNDATION_CONTRACT_VERSION: 1,
      DEFAULT_HOST_VERSION: '0.2.2-rc.5',
      runInit: async (input) => {
        seen.push({ profile, deferToolchain: input.deferToolchain, runtimePatch: input.runtimePatch });
        return { code: 0, lines: [], warnings: [], result };
      },
    },
    env: {},
    exec: () => assert.fail('fixture does not exec'),
    profile,
    dsh: '/apps/electron',
    runtimePatch,
  });

  await call({ capabilities: ['defer-toolchain', 'runtime-patch'] });
  await call({ profile: 'web', capabilities: ['defer-toolchain', 'runtime-patch'] });
  await call({ capabilities: ['defer-toolchain', 'runtime-patch'], runtimePatch: 'relative.yml' });
  assert.deepEqual(seen, [
    { profile: 'heluo-desktop', deferToolchain: true, runtimePatch: patchPath },
    { profile: 'web', deferToolchain: undefined, runtimePatch: undefined },
    { profile: 'heluo-desktop', deferToolchain: true, runtimePatch: undefined },
  ]);

  await assert.rejects(
    call({
      capabilities: ['runtime-patch'],
      result: { ...baseResult, verified: { foundation: true, dumpConfig: true, profileAligned: true } },
    }),
    (error) => error instanceof ShellError && error.code === 'FIRST_RUN_FOUNDATION_UNVERIFIED',
  );
});

test('initializeProfile forwards onProgress only when installer advertises progress capability', async (t) => {
  const assets = inspectEmployeePackage(employeePackage(t));
  const seen = [];
  const cb = () => {};
  const invoke = (capabilities, onProgress) => initializeProfile({
    assets,
    installer: {
      CAPABILITIES: ['pnpm-from-host', ...capabilities],
      runInit: async (input) => {
        seen.push(Object.hasOwn(input, 'onProgress') ? input.onProgress : 'OMITTED');
        return { code: 0, lines: [], warnings: [], result: { ok: true } };
      },
    },
    env: {},
    exec: () => {},
    profile: 'heluo-desktop',
    dsh: '/apps/electron',
    ...(onProgress === undefined ? {} : { onProgress }),
  });

  await invoke(['progress'], cb);
  await invoke([], cb);
  await invoke(['progress'], undefined);
  assert.deepEqual(seen, [cb, 'OMITTED', 'OMITTED']);
});

test('writeFirstRunMarker persists toolchainReconcilePending only when pending and forwards toolExec by capability', async (t) => {
  const dir = temp(t);
  const pendingPath = join(dir, 'pending.json');
  const settledPath = join(dir, 'settled.json');
  const digest = 'b'.repeat(64);
  writeFirstRunMarker(pendingPath, { manifestDigest: digest, profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5', toolchainReconcilePending: true });
  writeFirstRunMarker(settledPath, { manifestDigest: digest, profile: 'heluo-desktop', dshVersion: '0.2.2-rc.5', toolchainReconcilePending: false });
  assert.equal(readFirstRunMarker(pendingPath).toolchainReconcilePending, true);
  assert.equal(Object.hasOwn(readFirstRunMarker(settledPath), 'toolchainReconcilePending'), false);

  const assets = inspectEmployeePackage(employeePackage(t));
  const seenInit = [];
  const seenReconcile = [];
  const toolExec = () => {};
  await initializeProfile({
    assets,
    installer: {
      CAPABILITIES: ['pnpm-from-host', 'toolchain-exec'],
      runInit: async (input) => {
        seenInit.push(input.toolExec);
        return { code: 0, lines: [], warnings: [], result: { ok: true } };
      },
    },
    env: {},
    exec: () => {},
    toolExec,
    profile: 'heluo-desktop',
    dsh: '/apps/electron',
  });
  await initializeProfile({
    assets,
    installer: {
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async (input) => {
        seenInit.push(Object.hasOwn(input, 'toolExec') ? input.toolExec : 'OMITTED');
        return { code: 0, lines: [], warnings: [], result: { ok: true } };
      },
    },
    env: {},
    exec: () => {},
    toolExec,
    profile: 'heluo-desktop',
    dsh: '/apps/electron',
  });
  await reconcileProfileToolchain({
    installer: { reconcileCliToolchain: async (input) => { seenReconcile.push(input.toolExec); return { code: 0 }; } },
    env: {},
    exec: () => {},
    toolExec,
    profile: 'heluo-desktop',
    dsh: '/apps/electron',
  });
  assert.deepEqual(seenInit, [toolExec, 'OMITTED']);
  assert.deepEqual(seenReconcile, [toolExec]);
});

test('hasRetiredEnterpriseProfile detects pre-Foundation profiles only when the current bundle is absent', (t) => {
  const root = temp(t);
  assert.equal(hasRetiredEnterpriseProfile(undefined), false);
  assert.equal(hasRetiredEnterpriseProfile(join(root, 'missing')), false);

  const emptyProfile = join(root, 'empty');
  mkdirSync(emptyProfile, { recursive: true });
  assert.equal(hasRetiredEnterpriseProfile(emptyProfile), false);
  assert.equal(profileExistsForReset(emptyProfile), true);
  assert.equal(profileExistsForReset(join(root, 'missing')), false);

  const corruptProfile = join(root, 'corrupt');
  mkdirSync(corruptProfile, { recursive: true });
  writeFileSync(join(corruptProfile, 'package.json'), '{bad json');
  assert.equal(hasRetiredEnterpriseProfile(corruptProfile), false);

  const retiredDep = join(root, 'retired-dep');
  mkdirSync(retiredDep, { recursive: true });
  writeFileSync(join(retiredDep, 'package.json'), JSON.stringify({
    dependencies: { '@heluo/forge-enterprise': 'file:old.tgz' },
  }));
  assert.equal(hasRetiredEnterpriseProfile(retiredDep), true);

  const retiredBundle = join(root, 'retired-bundle');
  mkdirSync(retiredBundle, { recursive: true });
  writeFileSync(join(retiredBundle, 'package.json'), JSON.stringify({
    dependencies: {},
    dsh: { profile: { bundles: ['@heluo/forge-enterprise'] } },
  }));
  assert.equal(hasRetiredEnterpriseProfile(retiredBundle), true);

  const currentProfile = join(root, 'current');
  mkdirSync(currentProfile, { recursive: true });
  writeFileSync(join(currentProfile, 'package.json'), JSON.stringify({
    dependencies: { '@heluo/forge-enterprise-bundle': 'file:new.tgz' },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle'] } },
  }));
  assert.equal(hasRetiredEnterpriseProfile(currentProfile), false);

  const mixedProfile = join(root, 'mixed');
  mkdirSync(mixedProfile, { recursive: true });
  writeFileSync(join(mixedProfile, 'package.json'), JSON.stringify({
    dependencies: { '@heluo/forge-enterprise': 'file:old.tgz' },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle'] } },
  }));
  assert.equal(hasRetiredEnterpriseProfile(mixedProfile), false);
});

test('initializeProfile refuses historical employee packages before writing when profile already has Foundation v1', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'heluo-first-run-v1-guard-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { DSH_HOME: join(root, '.dsh') };
  const profileDir = join(env.DSH_HOME, 'profiles', 'heluo-desktop');
  const pkgDir = join(profileDir, 'node_modules', '@heluo', 'forge-enterprise-bundle');
  mkdirSync(pkgDir, { recursive: true });
  const originalManifest = JSON.stringify({
    name: '@heluo/forge-enterprise-bundle',
    version: '0.2.0',
    forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5', verifiedPnpm: '11.28.5' },
  });
  const originalReceipt = JSON.stringify({
    schema: 1,
    package: '@heluo/forge-enterprise-bundle',
    version: '0.2.0',
    tarballSha256: 'a'.repeat(64),
    installedTreeSha256: 'b'.repeat(64),
    forgeEnterprise: { contractVersion: 1, verifiedDsh: '0.2.2-rc.5', verifiedPnpm: '11.28.5' },
  });
  writeFileSync(join(profileDir, 'package.json'), JSON.stringify({ dependencies: {}, dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle'] } } }));
  writeFileSync(join(pkgDir, 'package.json'), originalManifest);
  writeFileSync(join(profileDir, '.heluo-enterprise-install.json'), originalReceipt);

  const assets = inspectEmployeePackage(employeePackage(t));
  let called = false;
  await assert.rejects(
    initializeProfile({
      assets,
      installer: {
        CAPABILITIES: ['pnpm-from-host'],
        runInit: async () => {
          called = true;
          return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
        },
      },
      env,
      exec: async () => ({ code: 0 }),
      profile: 'heluo-desktop',
      profileDir,
      dsh: '/apps/electron',
    }),
    (error) => error.code === 'FIRST_RUN_FAILED' && error.details?.code === 'FOUNDATION_CONTRACT_UNVERIFIED',
  );
  assert.equal(called, false, 'legacy installer must not run against an existing Foundation v1 profile');

  // Even a v1-capable installer is refused before runInit when the incoming bundle tarball lacks forgeEnterprise.
  const legacyTgzBytes = writeBundleTarball([
    { path: 'package.json', body: JSON.stringify({ name: '@heluo/forge-enterprise-bundle', version: '0.1.0' }) },
  ]);
  const legacyArchiveName = 'heluo-forge-enterprise-bundle-1.2.3-corp.1.tgz';
  writeFileSync(
    join(assets.pluginDirectory, 'private-release.json'),
    JSON.stringify({ schema: 'heluo-private-release/1', tarball: { name: legacyArchiveName } }),
  );
  writeFileSync(join(assets.pluginDirectory, legacyArchiveName), legacyTgzBytes);
  await assert.rejects(
    initializeProfile({
      assets,
      installer: {
        CAPABILITIES: ['pnpm-from-host', 'maintenance'],
        FOUNDATION_CONTRACT_VERSION: 1,
        DEFAULT_HOST_VERSION: '0.2.2-rc.5',
        runInit: async () => {
          called = true;
          return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed' } };
        },
      },
      env,
      exec: async () => ({ code: 0 }),
      profile: 'heluo-desktop',
      profileDir,
      dsh: '/apps/electron',
    }),
    (error) => error.code === 'FIRST_RUN_FAILED' && error.details?.code === 'FOUNDATION_CONTRACT_UNVERIFIED',
  );
  assert.equal(called, false, 'legacy bundle archive must be refused before invoking runInit');
  assert.equal(readFileSync(join(pkgDir, 'package.json'), 'utf8'), originalManifest);
  assert.equal(readFileSync(join(profileDir, '.heluo-enterprise-install.json'), 'utf8'), originalReceipt);

  // Legitimate historical profile (no forgeEnterprise anywhere) still succeeds with legacy installer.
  const legacyEnv = { DSH_HOME: join(root, '.dsh-legacy') };
  const legacyProfileDir = join(legacyEnv.DSH_HOME, 'profiles', 'heluo-desktop');
  const legacyPkgDir = join(legacyProfileDir, 'node_modules', '@heluo', 'forge-enterprise-bundle');
  mkdirSync(legacyPkgDir, { recursive: true });
  writeFileSync(join(legacyProfileDir, 'package.json'), JSON.stringify({ dependencies: {}, dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle'] } } }));
  writeFileSync(join(legacyPkgDir, 'package.json'), JSON.stringify({ name: '@heluo/forge-enterprise-bundle', version: '0.1.0' }));
  let legacyRan = false;
  const legacyDone = await initializeProfile({
    assets,
    installer: {
      CAPABILITIES: ['pnpm-from-host'],
      runInit: async () => {
        legacyRan = true;
        return { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed', foundationStatus: 'legacy-release' } };
      },
    },
    env: legacyEnv,
    exec: async () => ({ code: 0 }),
    profile: 'heluo-desktop',
    profileDir: legacyProfileDir,
    dsh: '/apps/electron',
  });
  assert.equal(legacyRan, true);
  assert.equal(legacyDone.result.status, 'installed');
});

test('inspectEmployeePackage and inspectEmployeePackageAsync accept 4-target and 1-target CLI packages and fail closed on invalid CLI metadata', async (t) => {
  const allTargets = ['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'];
  const cliFileOf = (target) => `installer/cli/${target}/heluo-forge${target === 'win32-x64' ? '.exe' : ''}`;
  const buildCliPackage = ({ targets = allTargets, mutateManifest, mutateAfterSums } = {}) => {
    const dir = employeePackage(t, {
      beforeSums: ({ dir: root, put, writeSums, entries }) => {
        put('installer/cli-registration.mjs', 'export {}\n');
        const binaries = targets.map((target) => {
          const file = cliFileOf(target);
          const body = `cli-${target}`;
          put(file, body);
          return { target, file, sha256: sha256Of(body) };
        });
        const manifest = JSON.parse(readFileSync(join(root, 'employee-manifest.json'), 'utf8'));
        manifest.cli = { protocol: 1, entrySha256: sha256Of('IAM entry'), binaries };
        if (mutateManifest !== undefined) mutateManifest(manifest, { put, binaries });
        put('employee-manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
        writeSums(entries());
      },
    });
    if (mutateAfterSums !== undefined) mutateAfterSums(dir);
    return dir;
  };
  const assertSameVerdict = async (dir, expectedOk, pattern) => {
    const sync = inspectEmployeePackage(dir);
    const asyncRes = await inspectEmployeePackageAsync(dir);
    assert.deepEqual(asyncRes, sync);
    assert.equal(sync.ok, expectedOk, sync.ok ? 'expected refusal' : sync.problems.join('\n'));
    if (pattern !== undefined) assert.match(sync.problems.join('\n'), pattern);
    return sync;
  };

  // Full 4-target multi-platform employee package passes.
  const full = await assertSameVerdict(buildCliPackage({ targets: allTargets }), true);
  assert.equal(full.manifest.cli.binaries.length, 4);
  assert.equal(typeof full.cliRegistrationPath, 'string');

  // Single-target desktop-staged package passes for each of the 4 valid targets.
  for (const target of allTargets) {
    const single = await assertSameVerdict(buildCliPackage({ targets: [target] }), true);
    assert.deepEqual(single.manifest.cli.binaries.map((b) => b.target), [target]);
    assert.equal(typeof single.cliRegistrationPath, 'string');
  }

  // Invalid binary counts (0, 2, 3, or duplicate entries) are refused.
  for (const badTargets of [[], ['darwin-arm64', 'win32-x64'], ['darwin-arm64', 'win32-x64', 'linux-x64']]) {
    await assertSameVerdict(buildCliPackage({ targets: badTargets }), false, /invalid CLI launcher metadata/u);
  }
  await assertSameVerdict(buildCliPackage({
    targets: ['darwin-arm64'],
    mutateManifest: (manifest) => {
      manifest.cli.binaries = Array.from({ length: 4 }, () => ({ ...manifest.cli.binaries[0] }));
    },
  }), false, /invalid CLI launcher metadata/u);

  // Unknown target or wrong binary path is refused.
  await assertSameVerdict(buildCliPackage({
    targets: ['darwin-arm64'],
    mutateManifest: (manifest) => {
      manifest.cli.binaries[0].target = 'darwin-x64';
      manifest.cli.binaries[0].file = 'installer/cli/darwin-x64/heluo-forge';
    },
  }), false, /invalid CLI launcher metadata/u);
  await assertSameVerdict(buildCliPackage({
    targets: ['darwin-arm64'],
    mutateManifest: (manifest) => {
      manifest.cli.binaries[0].file = 'installer/cli/darwin-arm64/wrong';
    },
  }), false, /invalid CLI launcher metadata/u);

  // Missing binary file or tampered bytes on disk is refused.
  await assertSameVerdict(buildCliPackage({
    targets: ['linux-x64'],
    mutateAfterSums: (dir) => rmSync(join(dir, cliFileOf('linux-x64'))),
  }), false, /is missing, or reached through a symbolic link/u);
  await assertSameVerdict(buildCliPackage({
    targets: ['win32-x64'],
    mutateAfterSums: (dir) => writeFileSync(join(dir, cliFileOf('win32-x64')), 'tampered'),
  }), false, /does not match its digest/u);

  // Manifest digest mismatch against SHA256SUMS is refused.
  await assertSameVerdict(buildCliPackage({
    targets: ['linux-arm64'],
    mutateManifest: (manifest) => {
      manifest.cli.binaries[0].sha256 = '0'.repeat(64);
    },
  }), false, /does not match its manifest digest/u);

  // Symlink escape on the kept CLI binary is refused even when bytes match.
  const linkedDir = buildCliPackage({ targets: ['darwin-arm64'] });
  const outside = join(temp(t), 'outside-cli');
  writeFileSync(outside, 'cli-darwin-arm64');
  rmSync(join(linkedDir, cliFileOf('darwin-arm64')));
  try {
    symlinkSync(outside, join(linkedDir, cliFileOf('darwin-arm64')));
    await assertSameVerdict(linkedDir, false, /symbolic link/u);
  } catch {
    // Symbolic links unavailable on this filesystem.
  }
});
