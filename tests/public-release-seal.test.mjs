import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildEmployeePackage } from '../scripts/build-employee-package.mjs';
import { buildBundle, writeBundleArtifacts } from '../scripts/build-enterprise-bundle.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { createBundleManifest, parseBundleManifest, serializeBundleManifest } from '../scripts/lib/bundle-manifest.mjs';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { sha256, zipDirectory } from '../scripts/lib/release-support.mjs';
import { readZipEntries } from '../scripts/lib/zip-archive.mjs';
import { inspectDesktopContainer } from '../scripts/seal-public-release.mjs';
import { writeAsar } from './support/asar-fixture.mjs';
import { sourceRepo, TOOL_ROOT, VALUES } from './support/employee-package-fixture.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/seal-public-release.mjs', import.meta.url));
const ASSET = 'heluo-forge-employee-assets';
const TAG = 'v1.2.3';
const COMMIT = 'a'.repeat(40);

function runSeal({ directory, receipt, output, expectedCommit, lane = 'employee', mode = 'rehearsal' }) {
  return spawnSync(process.execPath, [SCRIPT, '--directory', directory, '--receipt', receipt], {
    encoding: 'utf8',
    env: {
      ...process.env, HELUO_COREMAIL_BUILD_MODE: mode, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: 'corp-example/heluo-forge',
      GITHUB_REF_NAME: TAG, GITHUB_SHA: expectedCommit, GITHUB_RUN_ID: '101', GITHUB_RUN_ATTEMPT: '1', GITHUB_JOB: lane,
    },
  });
}

function writeTree(root, files) {
  for (const [file, content] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
  }
}

function candidate(t, files = {}, commit = COMMIT, expectedCommit = COMMIT) {
  const root = mkdtempSync(join(tmpdir(), 'forge-seal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'upload');
  mkdirSync(directory);
  const archive = join(directory, `${ASSET}.zip`);
  const receipt = join(root, 'receipt.json');
  const output = join(root, 'outputs.txt');
  writeTree(join(root, ASSET), {
    'employee-manifest.json': JSON.stringify({ schema: 'heluo-employee-package/1', tag: TAG, source: { commit, dirty: false } }),
    'SHA256SUMS': 'synthetic',
    ...files,
  });
  zipDirectory({ staging: root, name: ASSET, archive });
  const run = (mode) => runSeal({ directory, receipt, output, expectedCommit, mode });
  return { archive, receipt, output, run };
}

function builtEmployee(t) {
  const { root, commit } = sourceRepo(t);
  const scratch = mkdtempSync(join(tmpdir(), 'forge-seal-build-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const result = buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    license: 'Apache-2.0',
    output: join(scratch, ASSET),
    env: VALUES,
    withEngineering: true,
    buildPublicReleaseImpl(input) {
      const built = buildBundle({ root: TOOL_ROOT, entry: input.entry, destination: input.output, version: input.tag.slice(1) });
      const body = readFileSync(built.tarball);
      const entry = { name: built.manifest.name, version: built.manifest.version };
      writeBundleArtifacts({ destination: input.output, tarballPath: built.tarball, entry, members: built.members, entries: readBundleEntries(body) });
      const manifest = join(input.output, 'release-manifest.json');
      writeFileSync(manifest, JSON.stringify({ tag: input.tag, commit, entry, artifact: {
        name: basename(built.tarball), sha256: sha256(body), bytes: body.length,
      } }));
      return { output: input.output, tarball: built.tarball, manifest };
    },
  });
  const prefix = `${ASSET}/`;
  const files = Object.fromEntries(readZipEntries(result.archive, { withContent: true })
    .filter(({ directory }) => !directory)
    .map(({ path, content }) => [path.slice(prefix.length), content]));
  return { files, commit };
}

function withSums(files) {
  const paths = Object.keys(files).filter((path) => path !== 'SHA256SUMS').sort();
  return { ...files, SHA256SUMS: `${paths.map((path) => `${sha256(files[path])}  ${path}`).join('\n')}\n` };
}

test('the producer seals the inspected archive and supplies its digest separately', (t) => {
  const { files, commit } = builtEmployee(t);
  const c = candidate(t, files, commit, commit);
  const result = c.run();
  assert.equal(result.status, 0, result.stderr);
  const bytes = readFileSync(c.receipt);
  const receipt = JSON.parse(bytes);
  assert.equal(receipt.build.channel, 'public-rehearsal');
  assert.equal(receipt.assets[0].sha256, sha256(readFileSync(c.archive)));
  assert.equal(receipt.assets[0].target, 'employee');
  assert.match(readFileSync(c.output, 'utf8'), new RegExp(`^sha256=${sha256(bytes)}$`, 'mu'));
});

test('a tagged employee archive fails before a receipt for undeclared, tampered or mixed content', async (t) => {
  const { files, commit } = builtEmployee(t);
  const manifest = JSON.parse(files['employee-manifest.json']);
  const enterprise = manifest.packages.find(({ role }) => role === 'enterprise');
  const alteredTarball = writeBundleTarball([
    ...readBundleEntries(files[enterprise.file], { withContent: true }).map(({ path, content, mode }) => ({ path, body: content, mode: Number.parseInt(mode, 8) })),
    { path: 'src/neutral-looking.mjs', body: '// unexpected synthetic payload' },
  ]);
  const originalSidecar = parseBundleManifest(files['enterprise-plugin/bundle-manifest.json'].toString('utf8'));
  const alteredSidecar = createBundleManifest({
    ...originalSidecar,
    tarball: { ...originalSidecar.tarball, sha256: sha256(alteredTarball), bytes: alteredTarball.length },
    entries: readBundleEntries(alteredTarball),
  });
  const cases = [
    ['unexpected allowed-root member with new checksums', withSums({ ...files, 'installer/unexpected.payload': 'synthetic' })],
    ['expected file with changed bytes and the original checksums', { ...files, 'INSTALL.md': 'substituted' }],
    ['an extra inner package member even with regenerated inner and outer manifests', withSums({
      ...files,
      [enterprise.file]: alteredTarball,
      'enterprise-plugin/bundle-manifest.json': serializeBundleManifest(alteredSidecar),
      'employee-manifest.json': JSON.stringify({ ...manifest, packages: manifest.packages.map((pkg) => pkg === enterprise ? { ...pkg, sha256: sha256(alteredTarball) } : pkg) }),
    })],
  ];
  for (const [label, changed] of cases) {
    await t.test(label, (subtest) => {
      const c = candidate(subtest, changed, commit, commit);
      const result = c.run();
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /^PUBLIC_ASSET_AUDIT_FAILED:/u);
      assert.equal(existsSync(c.receipt), false);
      assert.equal(existsSync(c.output), false);
    });
  }
});

test('desktop zip artifacts use the built resource root and inspect the packaged ASAR', (t) => {
  // A desktop ZIP shares a lane with a native NSIS installer; the production
  // runner tests both together. This fixture reaches the same ZIP reader on
  // hosts with 7-Zip by importing the audit function, without inventing an EXE.
  const executable = process.platform === 'win32' && process.env.ProgramFiles
    ? join(process.env.ProgramFiles, '7-Zip', '7z.exe') : '7z';
  const available = spawnSync(executable, ['i'], { stdio: 'ignore' });
  if (available.status !== 0) return t.skip('7-Zip is unavailable');
  const fixture = mkdtempSync(join(tmpdir(), 'forge-seal-desktop-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const { files, commit } = builtEmployee(t);
  const resources = join(fixture, 'heluo-forge-enterprise', 'resources');
  writeTree(join(resources, 'enterprise-assets'), files);
  writeAsar(join(resources, 'app.asar'), [{ path: 'src/main.mjs', content: 'export {};' }]);
  const name = 'heluo-forge-enterprise-1.2.3-win-x64.zip';
  const archivePath = join(fixture, name);
  const inspect = () => {
    zipDirectory({ staging: fixture, name: 'heluo-forge-enterprise', archive: archivePath });
    inspectDesktopContainer({ name, body: readFileSync(archivePath) }, { format: 'zip', target: 'win-x64' }, { tag: TAG, commit });
  };
  assert.doesNotThrow(inspect);
  rmSync(archivePath);
  writeAsar(join(resources, 'app.asar'), [{ path: 'dsh/node_modules/dsh-mail/readme', content: 'synthetic' }]);
  assert.throws(inspect, { code: 'PUBLIC_ASSET_AUDIT_FAILED', message: 'a restricted component is present' });
});

test('Debian desktop packages must carry the lane architecture and the packaged employee tree', { skip: process.platform !== 'linux' }, (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'forge-seal-deb-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const { files, commit } = builtEmployee(t);
  const staging = join(fixture, 'package');
  const resources = join(staging, 'opt', 'Heluo Forge Enterprise', 'resources');
  writeTree(join(resources, 'enterprise-assets'), files);
  writeAsar(join(resources, 'app.asar'), [{ path: 'src/main.mjs', content: 'export {};' }]);
  for (const [architecture, target, otherTarget] of [['amd64', 'linux-x64', 'linux-arm64'], ['arm64', 'linux-arm64', 'linux-x64']]) {
    writeTree(staging, { 'DEBIAN/control': [
      'Package: heluo-forge-enterprise', 'Version: 1.2.3', `Architecture: ${architecture}`,
      'Maintainer: Forge Fixture', 'Description: Synthetic release fixture', '',
    ].join('\n') });
    const name = `heluo-forge-enterprise-1.2.3-${architecture}.deb`;
    const path = join(fixture, name);
    const result = spawnSync('dpkg-deb', ['--root-owner-group', '--build', staging, path], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    const asset = { name, body: readFileSync(path) };
    assert.doesNotThrow(() => inspectDesktopContainer(asset, { format: 'deb', target }, { tag: TAG, commit }));
    assert.throws(() => inspectDesktopContainer(asset, { format: 'deb', target: otherTarget }, { tag: TAG, commit }), {
      code: 'PUBLIC_ASSET_AUDIT_FAILED', message: 'the Debian architecture differs from the lane',
    });
  }
});

test('restricted component, unknown root, foreign commit and controlled mode cannot be sealed', (t) => {
  const cases = [
    [candidate(t, { 'components/coremail/manifest.json': '{}' }), 'rehearsal'],
    [candidate(t, { 'installer/coremail/offline.tgz': 'synthetic' }), 'rehearsal'],
    [candidate(t, { 'external/file.tgz': 'synthetic' }), 'rehearsal'],
    [candidate(t, {}, 'b'.repeat(40)), 'rehearsal'],
    [candidate(t), 'controlled'],
  ];
  for (const [c, mode] of cases) {
    const result = c.run(mode);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^PUBLIC_(?:ASSETS_INVALID|RECEIPT_REQUIRED|ASSET_AUDIT_FAILED):/u);
    assert.equal(existsSync(c.receipt), false);
    assert.equal(existsSync(c.output), false);
  }
});
