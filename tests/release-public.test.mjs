/**
 * Public release builder tests (issue #222 item ③).
 *
 * The fixture is a tagged v1 enterprise base with its four internal members
 * and synthetic native addons. It runs the real public builder and verifier.
 * What it cannot prove: the published artifact was produced by GitHub Actions
 * from the public repository. That stays a CI-only claim.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { baseNameOf, sha256 } from '../scripts/lib/release-support.mjs';
import { buildPublicRelease, createReleaseSource } from '../scripts/build-public-release.mjs';
import { createReleaseTree, ENTRY, MEMBER, put } from './fixtures/release-tree.mjs';

test('the artifact name survives a runner that joins with backslashes', () => {
  // buildPublicRelease renames the built tarball out of its artifact directory
  // by name. On a Windows runner join() emits backslashes, and extracting the
  // name with `lastIndexOf('/')` returns the whole absolute path as the "name",
  // which then joins into a nonsense destination and fails the rename. The
  // extraction must split on whichever separator the runner used.
  assert.equal(baseNameOf('D:\\a\\_temp\\artifact\\heluo-forge-enterprise-0.1.0.tgz'), 'heluo-forge-enterprise-0.1.0.tgz', 'backslash-joined path yields the file name');
  assert.equal(baseNameOf('/tmp/forge-bundle-artifact-1/heluo-forge-enterprise-0.1.0.tgz'), 'heluo-forge-enterprise-0.1.0.tgz', 'slash-joined path yields the file name');
  assert.equal(baseNameOf('plain.tgz'), 'plain.tgz');
  assert.throws(() => baseNameOf(''), /must be a non-empty string/u);
});

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = '0.1.0';
const DSH_VERSION = readFileSync(join(REPO, '.dsh-version'), 'utf8').trim();
const PNPM = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')).packageManager;
const BASE_DIR = 'packages/forge-enterprise-bundle';
const BASE_LAYER = 'cordis.patch.yml';
const IDENTITY_LAYER = 'cordis.patch.identity.yml';
const INTERNAL = ['@heluo/forge-core-brand', MEMBER, '@heluo/forge-core-iam', '@heluo/forge-core-policy'];
const BASE_ROWS = [
  ['heluo-credentials-keychain', MEMBER],
  ['heluo-policy', '@heluo/forge-core-policy'],
  ['heluo-brand', '@heluo/forge-core-brand'],
];
const IAM_ROW = ['heluo-iam', '@heluo/forge-core-iam'];
const IDENTITY_ROWS = [IAM_ROW, ['heluo-enterprise-base', ENTRY]];

function putLayer(root, path, rows) {
  put(root, `${BASE_DIR}/${path}`, ['- insert:', ...rows.flatMap(([id, name, config]) => [
    `    - id: ${id}`,
    `      name: '${name}'`,
    ...(config ?? []),
  ]), ''].join('\n'));
}

function temp(t, prefix = 'forge-public-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    assert.ok(root.startsWith(join(tmpdir(), prefix)));
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function commitAll(root, message) {
  git(root, ['add', '-A']);
  git(root, ['-c', 'user.name=Forge Test', '-c', 'user.email=forge-test', 'commit', '-q', '-m', message]);
}

function licensedTree(t, { license = 'Apache-2.0', splitLayers = false, dropRow } = {}) {
  const tree = createReleaseTree(t);
  put(tree.root, '.dsh-version', `${DSH_VERSION}\n`);
  put(tree.root, 'package.json', { name: 'heluo-forge-fixture', version: VERSION, private: true, license, packageManager: PNPM });
  put(tree.root, 'packages/forge-core-credentials-keychain/package.json', { ...tree.member, license });
  for (const name of INTERNAL.filter((name) => name !== MEMBER)) {
    const path = `packages/${name.slice('@heluo/'.length)}`;
    put(tree.root, `${path}/package.json`, {
      name, version: VERSION, type: 'module', main: './src/index.mjs', files: ['src', 'README.md'], license,
      ...(name === IAM_ROW[1] ? { dependencies: { [MEMBER]: 'workspace:*' } } : {}),
    });
    put(tree.root, `${path}/README.md`, `# ${name} fixture\n`);
    put(tree.root, `${path}/src/index.mjs`, 'export const fixture = true;\n');
  }
  for (const name of ['config.mjs', 'model-options.mjs', 'http-url.mjs', 'errors.mjs', 'header-contract.mjs']) {
    put(tree.root, `packages/forge-core-iam/src/${name}`, readFileSync(new URL(`../packages/forge-core-iam/src/${name}`, import.meta.url)));
  }
  // Split the internal rows, not the optional R&D suite. Placing the only IAM
  // row in the second declared layer makes the neutrality check span both.
  const baseRows = BASE_ROWS.filter(([id]) => id !== dropRow);
  const identityRows = IDENTITY_ROWS.filter(([id]) => id !== dropRow);
  const layers = splitLayers ? [BASE_LAYER, IDENTITY_LAYER] : [BASE_LAYER];
  putLayer(tree.root, BASE_LAYER, splitLayers ? baseRows : [...baseRows, ...identityRows]);
  if (splitLayers) putLayer(tree.root, IDENTITY_LAYER, identityRows);
  put(tree.root, `${BASE_DIR}/package.json`, {
    ...tree.entry, license, files: [...tree.entry.files, ...layers],
    dsh: { bundle: { patch: splitLayers ? layers.map((name) => `./${name}`) : `./${BASE_LAYER}` } },
    forgeEnterprise: { contractVersion: 1 },
    dependencies: Object.fromEntries(INTERNAL.map((name) => [name, 'workspace:*'])),
    bundledDependencies: INTERNAL,
  });
  return tree;
}

function taggedTree(t, options = {}, tag = `v${VERSION}`) {
  const tree = licensedTree(t, options);
  git(tree.root, ['init', '-q']);
  commitAll(tree.root, 'fixture release tree');
  git(tree.root, ['tag', tag]);
  return tree;
}

function output(t) {
  return join(temp(t, 'forge-public-out-'), 'release');
}

function expectCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    return true;
  });
}

test('the full public wrapper directs isolated extensions to the paired archive builder', (t) => {
  const tree = taggedTree(t);
  const destination = output(t);
  assert.throws(() => buildPublicRelease({ root: tree.root, output: destination, entry: '@heluo/forge-plugin-gitee' }),
    { code: 'ENTRY_UNSUPPORTED', message: /build-enterprise-bundle\.mjs/u });
  assert.equal(existsSync(destination), false);
});

test('a tag that npm could not publish is refused', (t) => {
  // Leading zeros and empty prerelease identifiers are not SemVer 2.0.0, and the
  // version now reaches every package.json in the artifact.
  // `v1.2.3-rc..1` cannot be a git tag at all, so it is covered where the rule
  // lives (tests/release-support.test.mjs).
  for (const tag of ['v01.2.3', 'v1.02.3', 'v1.2.03', 'v1.2.3-01', 'v1.2.3-']) {
    const tree = taggedTree(t, {}, tag);
    expectCode(
      () => buildPublicRelease({ root: tree.root, output: output(t), tag, license: 'Apache-2.0', includeSource: false }),
      'TAG_INVALID',
    );
  }
  // The valid shapes still pass, including a numeric identifier that is just 0.
  for (const tag of ['v0.0.1', 'v1.2.3-rc.1', 'v1.2.3-0', 'v1.2.3-rc.0.1']) {
    const tree = taggedTree(t, {}, tag);
    const release = buildPublicRelease({ root: tree.root, output: join(temp(t, 'forge-tag-'), 'release'), tag, license: 'Apache-2.0', includeSource: false });
    assert.equal(release.version, tag.slice(1));
  }
});

test('a tag carrying the private build suffix is refused', (t) => {
  // `1.2.3-corp.1` is the private build of the neutral version 1.2.3. A public
  // release tagged that way would put the private name on neutral bytes, and the
  // two artifacts would then share a name@version.
  const tree = taggedTree(t, {}, 'v1.2.3-corp.1');
  expectCode(
    () => buildPublicRelease({ root: tree.root, output: output(t), tag: 'v1.2.3-corp.1', license: 'Apache-2.0', includeSource: false }),
    'TAG_INVALID',
  );
});

test('every package in the artifact carries the version the tag names', (t) => {
  // The source packages say 0.1.0 and the tag says 2.5.0: the artifact must say
  // 2.5.0 everywhere, so name@version identifies one release and not a frozen
  // placeholder that later tags reuse for different bytes.
  const tree = taggedTree(t, {}, 'v2.5.0');
  const release = buildPublicRelease({ root: tree.root, output: output(t), tag: 'v2.5.0', license: 'Apache-2.0', includeSource: false });

  assert.equal(release.version, '2.5.0');
  const manifest = JSON.parse(readFileSync(release.manifest, 'utf8'));
  assert.equal(manifest.entry.version, '2.5.0');

  const shipped = new Map();
  for (const entry of readBundleEntries(release.tarball, { withContent: true })) {
    const match = /^(?:node_modules\/((?:@[^/]+\/)?[^/]+))?\/?package\.json$/u.exec(entry.path);
    if (match === null) continue;
    shipped.set(match[1] ?? manifest.entry.name, JSON.parse(String(entry.content)).version);
  }
  assert.deepEqual([...shipped.keys()].sort(), [ENTRY, ...INTERNAL].sort(), 'only the base and its four internal members ship');
  for (const [name, version] of shipped) assert.equal(version, '2.5.0', `${name} kept ${version}`);

  // The sidecar records the same version for the entry and every member, or the
  // artifact would fail its own verifier.
  const sidecar = JSON.parse(readFileSync(join(release.output, 'bundle-manifest.json'), 'utf8'));
  assert.equal(sidecar.entry.version, '2.5.0');
  for (const [name, version] of Object.entries(sidecar.members ?? {})) assert.equal(version, '2.5.0', `${name} kept ${version}`);
  assert.deepEqual(Object.keys(sidecar.members).sort(), [...shipped.keys()].sort());
});

test('builds a configuration-neutral public release from a tagged checkout', (t) => {
  const tree = taggedTree(t);
  const release = buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0' });
  assert.equal(release.neutral, true);
  assert.equal(release.version, VERSION);
  assert.equal(release.license, 'Apache-2.0');
  for (const name of ['release-manifest.json', 'SHA256SUMS', 'LICENSES.json', 'README.md', `heluo-forge-${VERSION}-source.tar.gz`]) {
    assert.equal(existsSync(join(release.output, name)), true, `${name} is missing`);
  }
  const manifest = JSON.parse(readFileSync(release.manifest, 'utf8'));
  assert.equal(manifest.schema, 'heluo-public-release/1');
  assert.equal(manifest.configNeutral, true);
  assert.equal(manifest.entry.name, ENTRY);
  assert.equal(manifest.entry.version, VERSION);
  assert.equal(manifest.license.declared, 'Apache-2.0');
  assert.equal(manifest.artifact.sha256, sha256(readFileSync(release.tarball)));
  assert.equal(manifest.source.sha256, sha256(readFileSync(release.source)));
  assert.equal(manifest.source.commit, git(tree.root, ['rev-parse', 'HEAD']));
  for (const line of readFileSync(release.sums, 'utf8').split('\n').filter(Boolean)) {
    const match = /^([0-9a-f]{64})  (.+)$/u.exec(line);
    assert.ok(match !== null, `malformed checksum line: ${line}`);
    assert.equal(sha256(readFileSync(join(release.output, match[2]))), match[1], `${match[2]} digest mismatch`);
  }
  // The directory is the verified input of the unified employee build, not a kit for a second-stage maker.
  const published = readdirSync(release.output).sort();
  assert.deepEqual(published.filter((name) => name.endsWith('.tgz')), [basename(release.tarball)], 'the plugin tarball is the only archive: no maker toolchain ships');
  assert.equal('tools' in manifest, false);
  assert.equal(release.tools, undefined);
  const readme = readFileSync(join(release.output, 'README.md'), 'utf8');
  assert.match(readme, /不包含企业配置、密钥、个人数据或制作工具/u);
  assert.match(readme, /不从本目录二次制作/u);
});

test('an ignored in-repository .env is absent from public release archives', (t) => {
  const tree = licensedTree(t);
  writeFileSync(join(tree.root, '.gitignore'), readFileSync(join(REPO, '.gitignore')));
  git(tree.root, ['init', '-q']);
  commitAll(tree.root, 'fixture release tree with ignore rules');
  git(tree.root, ['tag', `v${VERSION}`]);
  const marker = 'synthetic-private-configuration-marker';
  writeFileSync(join(tree.root, '.env'), `plugin.iam.clientId=${marker}\n`, { mode: 0o600 });
  git(tree.root, ['check-ignore', '-q', '--', '.env']);
  const release = buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0' });
  for (const [path, prefix] of [
    [release.source, `heluo-forge-${VERSION}/`],
    [release.tarball, 'package/'],
  ]) {
    const files = readBundleEntries(readFileSync(path), { withContent: true, prefix });
    assert.equal(files.some((file) => file.path.split('/').includes('.env')), false);
    assert.equal(files.some((file) => file.content.includes(marker)), false);
  }
});

test('refuses a dirty checkout', (t) => {
  const tree = taggedTree(t);
  writeFileSync(join(tree.root, 'uncommitted.txt'), 'dirty\n');
  expectCode(() => buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0' }), 'WORKTREE_DIRTY');
});

test('refuses to publish an artifact whose IAM runtime validator differs from the build checkout', (t) => {
  const tree = taggedTree(t);
  writeFileSync(join(tree.root, 'packages/forge-core-iam/src/config.mjs'), 'export const different = true;\n');
  commitAll(tree.root, 'change the fixture validator');
  git(tree.root, ['tag', '-f', `v${VERSION}`]);
  const destination = output(t);
  expectCode(() => buildPublicRelease({ root: tree.root, output: destination, tag: `v${VERSION}`, license: 'Apache-2.0' }), 'IAM_VALIDATOR_MISMATCH');
  assert.equal(existsSync(destination), false);
});

test('refuses a missing or mismatched tag', (t) => {
  const tree = taggedTree(t);
  expectCode(() => buildPublicRelease({ root: tree.root, output: output(t), tag: 'v9.9.9', license: 'Apache-2.0' }), 'TAG_MISSING');
  writeFileSync(join(tree.root, 'next.txt'), 'next\n');
  commitAll(tree.root, 'move past the tag');
  expectCode(() => buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0' }), 'TAG_MISMATCH');
});

test('requires an explicit license', (t) => {
  const tree = licensedTree(t, { license: 'UNLICENSED' });
  git(tree.root, ['init', '-q']);
  commitAll(tree.root, 'fixture without a public license');
  expectCode(
    () => buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}` }),
    'LICENSE_MISSING',
  );
});

test('refuses an artifact that carries enterprise configuration', (t) => {
  const tree = taggedTree(t);
  putLayer(tree.root, BASE_LAYER, [...BASE_ROWS, ...IDENTITY_ROWS.map((row) => row === IAM_ROW
    ? [...row, ['      config:', '        issuer: https://iam.corp.example']]
    : row)]);
  commitAll(tree.root, 'add a non-neutral patch');
  git(tree.root, ['tag', '-f', `v${VERSION}`]);
  expectCode(
    () => buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0' }),
    'ARTIFACT_NOT_NEUTRAL',
  );
});

test('a split-layer public release ships both layers and is still judged as one set', (t) => {
  const tree = taggedTree(t, { splitLayers: true });
  const release = buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0' });
  assert.equal(release.neutral, true);
  const entries = readBundleEntries(readFileSync(release.tarball), { withContent: true });
  const layers = entries.map((entry) => entry.path).filter((path) => /^cordis\.patch(?:\.[A-Za-z0-9-]+)?\.yml$/u.test(path)).sort();
  assert.deepEqual(layers, [IDENTITY_LAYER, BASE_LAYER], '两层都必须进产物');
  const manifest = JSON.parse(String(entries.find((entry) => entry.path === 'package.json').content));
  assert.deepEqual(manifest.dsh.bundle.patch, [`./${BASE_LAYER}`, `./${IDENTITY_LAYER}`]);
  const base = String(entries.find((entry) => entry.path === BASE_LAYER).content);
  const identity = String(entries.find((entry) => entry.path === IDENTITY_LAYER).content);
  assert.match(base, /id: heluo-policy/u);
  assert.doesNotMatch(base, /id: heluo-iam/u);
  assert.match(identity, /id: heluo-iam/u);
  assert.match(identity, /id: heluo-enterprise-base/u);
});

test('refuses a split bundle whose required row lives in no layer at all', (t) => {
  const tree = taggedTree(t, { splitLayers: true, dropRow: 'heluo-iam' });
  expectCode(
    () => buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0' }),
    'ARTIFACT_NOT_NEUTRAL',
  );
});

test('the public enterprise base carries pinned toolchain evidence and no R&D dependency or row', (t) => {
  const tree = taggedTree(t);
  const release = buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0', includeSource: false });
  assert.equal(release.neutral, true);
  const entries = readBundleEntries(release.tarball, { withContent: true });
  const manifest = JSON.parse(String(entries.find((entry) => entry.path === 'package.json').content));
  assert.deepEqual(manifest.forgeEnterprise, {
    contractVersion: 1,
    verifiedDsh: DSH_VERSION,
    verifiedPnpm: PNPM.slice('pnpm@'.length).split('+')[0],
  });
  assert.deepEqual(manifest.dependencies, Object.fromEntries(INTERNAL.map((name) => [name, VERSION])));
  assert.deepEqual(manifest.bundledDependencies.slice().sort(), INTERNAL.slice().sort());
  assert.equal(manifest.peerDependencies, undefined);
  const base = String(entries.find((entry) => entry.path === BASE_LAYER).content);
  for (const [id, name] of [...BASE_ROWS, ...IDENTITY_ROWS]) assert.ok(base.includes(`- id: ${id}\n      name: '${name}'`), id);
  assert.doesNotMatch(base, /forge-(devops|gitee|engineering)/u);
});

test('the public build cannot republish a pre-v1 enterprise source or add an R&D dependency', (t) => {
  const cases = [
    [manifest => { delete manifest.forgeEnterprise; }, /enterprise base is missing the verified Host contract/u],
    [manifest => { manifest.dependencies['@heluo/forge-plugin-devops'] = 'workspace:*'; }, /enterprise base may carry only its four internal members/u],
  ];
  for (const [mutate, expected] of cases) {
    const tree = taggedTree(t);
    const path = `${BASE_DIR}/package.json`;
    const manifest = JSON.parse(readFileSync(join(tree.root, path), 'utf8'));
    mutate(manifest);
    put(tree.root, path, manifest);
    commitAll(tree.root, 'invalidate the source enterprise contract');
    git(tree.root, ['tag', '-f', `v${VERSION}`]);
    const destination = output(t);
    assert.throws(() => buildPublicRelease({ root: tree.root, output: destination, tag: `v${VERSION}`, license: 'Apache-2.0' }), expected);
    assert.equal(existsSync(destination), false);
  }
});

test('refuses a split bundle whose non-default layer carries enterprise configuration', (t) => {
  const tree = taggedTree(t, { splitLayers: true });
  // 默认层干净、叠加层带企业配置：只判第一层就会放过。
  putLayer(tree.root, IDENTITY_LAYER, IDENTITY_ROWS.map((row) => row === IAM_ROW
    ? [...row, ['      config:', '        issuer: https://iam.corp.example']]
    : row));
  commitAll(tree.root, 'dirty overlay layer');
  git(tree.root, ['tag', '-f', `v${VERSION}`]);
  expectCode(
    () => buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0' }),
    'ARTIFACT_NOT_NEUTRAL',
  );
});

test('refuses a bundle that does not ship its declared patch layer', (t) => {
  const tree = taggedTree(t);
  const manifestPath = join(tree.root, 'packages/forge-enterprise-bundle/package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  // 声明指向不存在的层：装上也加载不到企业能力。
  manifest.dsh = { bundle: { patch: './cordis.patch.missing.yml' } };
  put(tree.root, 'packages/forge-enterprise-bundle/package.json', manifest);
  commitAll(tree.root, 'declare a layer that is not shipped');
  git(tree.root, ['tag', '-f', `v${VERSION}`]);
  expectCode(
    () => buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0' }),
    'ARTIFACT_INVALID',
  );
});

test('reads a source archive that exceeds the package archive budget', (t) => {
  const root = temp(t);
  const contents = randomBytes(33 * 1024 * 1024);
  git(root, ['init', '-q']);
  writeFileSync(join(root, 'artwork.bin'), contents);
  commitAll(root, 'add source artwork fixture');

  const archive = createReleaseSource({ root, version: VERSION, destination: temp(t) });
  assert.equal(archive.entries.length, 1);
  assert.equal(archive.entries[0].path, 'artwork.bin');
  assert.equal(archive.entries[0].sha256, sha256(contents));
  assert.throws(
    () => readBundleEntries(archive.path, { prefix: archive.prefix }),
    { code: 'BUNDLE_ARCHIVE_TOO_LARGE', message: /compressed input/u },
  );
});

test('refuses credential-like files in the published source archive', (t) => {
  const tree = taggedTree(t);
  writeFileSync(join(tree.root, '.env'), 'plugin.iam.secrets.clientSecret=redacted\n');
  commitAll(tree.root, 'add a credential file');
  git(tree.root, ['tag', '-f', `v${VERSION}`]);
  expectCode(
    () => buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0' }),
    'SOURCE_UNSAFE',
  );
});

test('refuses an existing non-empty output', (t) => {
  const tree = taggedTree(t);
  const destination = output(t);
  execFileSync('mkdir', ['-p', destination]);
  writeFileSync(join(destination, 'keep.txt'), 'keep\n');
  expectCode(
    () => buildPublicRelease({ root: tree.root, output: destination, tag: `v${VERSION}`, license: 'Apache-2.0' }),
    'OUTPUT_EXISTS',
  );
  assert.equal(readFileSync(join(destination, 'keep.txt'), 'utf8'), 'keep\n');
});

test('license inventory records declared licenses and the root entry', (t) => {
  const tree = taggedTree(t);
  const release = buildPublicRelease({ root: tree.root, output: output(t), tag: `v${VERSION}`, license: 'Apache-2.0', includeSource: false });
  const inventory = JSON.parse(readFileSync(join(release.output, 'LICENSES.json'), 'utf8'));
  assert.equal(inventory.schema, 'heluo-license-inventory/1');
  assert.equal(inventory.declared, 'Apache-2.0');
  assert.equal(inventory.packages.some((item) => item.entry === true && item.name === ENTRY), true);
  assert.equal(inventory.packages.some((item) => item.name === MEMBER), true);
  assert.equal(release.source, null);
});

test('refuses a tracked source file that carries a credential pattern', (t) => {
  const tree = taggedTree(t);
  const token = ['ghp', 'syntheticsourcefixturetoken12345'].join('_');
  put(tree.root, 'docs/notes.md', `# 运维说明\n\n${token}\n`);
  commitAll(tree.root, 'add a synthetic credential pattern to the source tree');
  git(tree.root, ['tag', '-f', `v${VERSION}`]);
  const destination = output(t);
  assert.throws(
    () => buildPublicRelease({ root: tree.root, output: destination, tag: `v${VERSION}`, license: 'Apache-2.0' }),
    (error) => {
      assert.equal(error.code, 'SOURCE_UNSAFE', error.message);
      assert.ok(error.message.includes('docs/notes.md'), error.message);
      assert.ok(error.message.includes('GitHub token'), error.message);
      assert.equal(error.message.includes(token), false, 'the finding must not print the secret value');
      return true;
    },
  );
  assert.equal(existsSync(destination), false);
});
