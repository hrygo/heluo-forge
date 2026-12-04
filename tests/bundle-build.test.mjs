import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildBundle, buildEnterpriseBundle } from '../scripts/build-enterprise-bundle.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { auditReleaseClosure, auditTarball, execNpm } from '../scripts/lib/bundle-rules.mjs';

// These fixtures test packaging failures only; the real product tarball and
// real installed Loader are exercised by bundle-install-rehearsal.test.mjs.
function put(root, name, value) {
  const path = join(root, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
}
function fixture(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'forge-build-test-'));
  t.after(() => { assert.ok(root.startsWith(join(tmpdir(), 'forge-build-test-'))); rmSync(root, { recursive: true, force: true }); });
  const member = { name: '@heluo/forge-member', version: '0.1.0', type: 'module', main: './src/index.mjs', files: ['src', 'README.md'] };
  const enterprise = { ...member, name: '@heluo/forge-enterprise-bundle', dependencies: { [member.name]: 'workspace:*' }, bundledDependencies: [member.name], ...overrides };
  for (const pkg of [member, enterprise]) {
    const path = `packages/${pkg.name.slice('@heluo/'.length)}`;
    put(root, `${path}/package.json`, pkg);
    put(root, `${path}/README.md`, '# Local packaging fixture\n');
    put(root, `${path}/src/index.mjs`, 'export const fixture = true;\n');
  }
  return root;
}
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

test('build closes workspace dependencies, is reproducible, and installs offline without cache', (t) => {
  const root = fixture(t);
  const source = join(root, 'packages/forge-enterprise-bundle/package.json');
  const before = readFileSync(source, 'utf8');
  const first = buildEnterpriseBundle({ root, destination: join(root, 'one') });
  const second = buildEnterpriseBundle({ root, destination: join(root, 'two') });
  assert.equal(digest(first.tarball), digest(second.tarball));
  assert.equal(readFileSync(source, 'utf8'), before);
  assert.equal(first.manifest.dependencies['@heluo/forge-member'], '0.1.0');
  assert.deepEqual(first.members, { '@heluo/forge-member': '0.1.0' });
  assert.ok(first.packed.some((file) => file.path === 'node_modules/@heluo/forge-member/src/index.mjs'));
  assert.deepEqual(auditTarball({ label: 'fixture', manifest: first.manifest, packed: first.packed }), []);
  const project = join(root, 'clean-project');
  put(project, 'package.json', { name: 'clean-fixture', private: true });
  execNpm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--registry=http://127.0.0.1:9', `--cache=${join(root, 'empty-cache')}`, first.tarball], { cwd: project, stdio: 'pipe' });
  assert.deepEqual(auditReleaseClosure(join(project, 'node_modules/@heluo/forge-enterprise-bundle')), []);
  assert.throws(() => buildEnterpriseBundle({ root, destination: join(root, 'one') }), /refusing to replace existing artifact/u);
  assert.deepEqual(readdirSync(join(root, 'one')), ['heluo-forge-enterprise-bundle-0.1.0.tgz']);
  const upgrade = buildEnterpriseBundle({ root, destination: join(root, 'upgrade'), version: '0.1.1' });
  assert.equal(upgrade.manifest.version, '0.1.1');
  // Lockstep: the version applies to the bundled members too, and the pins the
  // entry declares name that version rather than the frozen source value.
  assert.deepEqual(upgrade.members, { '@heluo/forge-member': '0.1.1' });
  assert.equal(upgrade.manifest.dependencies['@heluo/forge-member'], '0.1.1');
  const memberManifest = JSON.parse(String(readBundleEntries(upgrade.tarball, { withContent: true }).find((entry) => entry.path === 'node_modules/@heluo/forge-member/package.json')?.content));
  assert.equal(memberManifest.version, '0.1.1');
});

test('host peer（react）留在清单里但不进包，非宿主 peer 与未标 optional 仍被拒绝', (t) => {
  const root = fixture(t, { peerDependencies: { react: '>=18' }, peerDependenciesMeta: { react: { optional: true } } });
  const built = buildEnterpriseBundle({ root, destination: join(root, 'host-peer') });
  assert.deepEqual(built.manifest.peerDependencies, { react: '>=18' });
  assert.deepEqual(built.manifest.peerDependenciesMeta, { react: { optional: true } });
  assert.equal(built.packed.some((file) => file.path.startsWith('node_modules/react/')), false, '宿主 peer 不得进包');
  assert.equal(built.manifest.bundledDependencies.includes('react'), false, '宿主 peer 不得进 bundledDependencies');
  assert.deepEqual(auditTarball({ label: 'fixture', manifest: built.manifest, packed: built.packed }), []);
});

for (const [label, overrides, expected] of [
  ['host peer without optional meta', { peerDependencies: { react: '>=18' } }, /must be declared optional/u],
  ['host peer with workspace protocol', { peerDependencies: { react: 'workspace:*' }, peerDependenciesMeta: { react: { optional: true } } }, /must be a semver range/u],
  ['host peer with wildcard range', { peerDependencies: { react: '*' }, peerDependenciesMeta: { react: { optional: true } } }, /must be a semver range/u],
  ['non-host peer marked optional', { peerDependencies: { lodash: '^4.17.21' }, peerDependenciesMeta: { lodash: { optional: true } } }, /unclosed peerDependencies/u],
]) test(`build refuses ${label} without publishing a partial tarball`, (t) => {
  const root = fixture(t, overrides);
  const destination = join(root, 'release');
  assert.throws(() => buildEnterpriseBundle({ root, destination }), expected);
  assert.equal(existsSync(destination), false, '失败时不得留下产物目录');
});

for (const [label, overrides, expected] of [
  ['external runtime dependency', { dependencies: { external: '^1.0.0' } }, /unclosed runtime dependency/u],
  ['missing member', { dependencies: { '@heluo/forge-missing': 'workspace:*' } }, /missing workspace member/u],
  ['peer dependency', { peerDependencies: { external: '1.0.0' } }, /unclosed peerDependencies/u],
  ['optional dependency', { optionalDependencies: { external: '1.0.0' } }, /unclosed optionalDependencies/u],
  ['install hook', { scripts: { prepare: 'compile-me' } }, /install-time script prepare/u],
  ['glob resources', { files: ['src/*'] }, /unsafe release resource/u],
  ['escape resources', { files: ['../secret'] }, /unsafe release resource/u],
  ['empty resources', { files: [] }, /must declare release files/u],
]) test(`build refuses ${label} without publishing a partial tarball`, (t) => {
  const root = fixture(t, overrides);
  const destination = join(root, 'release');
  assert.throws(() => buildEnterpriseBundle({ root, destination }), expected);
  assert.equal(existsSync(destination), false);
});

test('buildBundle 以指定安装单元为根闭包构建，默认入口仍是企业组合包', (t) => {
  const root = fixture(t);
  const member = buildBundle({ root, entry: '@heluo/forge-member', destination: join(root, 'member') });
  assert.equal(member.manifest.name, '@heluo/forge-member');
  assert.equal(member.manifest.dependencies, undefined, '无依赖的安装单元不得带 workspace 引用');
  assert.deepEqual(member.members, {});
  assert.deepEqual(auditTarball({ label: 'member', manifest: member.manifest, packed: member.packed }), []);
  const umbrella = buildEnterpriseBundle({ root, destination: join(root, 'umbrella') });
  assert.equal(umbrella.manifest.name, '@heluo/forge-enterprise-bundle');
  assert.equal(umbrella.manifest.dependencies['@heluo/forge-member'], '0.1.0');
});

test('packed bins keep the executable bit through the deterministic rewrite', (t) => {
  const root = fixture(t);
  const pkgPath = join(root, 'packages/forge-member/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.bin = { 'forge-member': './src/cli.mjs' };
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  put(root, 'packages/forge-member/src/cli.mjs', '#!/usr/bin/env node\n');
  chmodSync(join(root, 'packages/forge-member/src/cli.mjs'), 0o755);
  const built = buildEnterpriseBundle({ root, destination: join(root, 'bin-release') });
  const entries = readBundleEntries(built.tarball);
  const cli = entries.find((entry) => entry.path === 'node_modules/@heluo/forge-member/src/cli.mjs');
  assert.equal(cli.mode, '0755', 'the shipped bin carries the executable bit');
  assert.deepEqual(auditTarball({ label: 'fixture', manifest: built.manifest, packed: built.packed }), [], 'the audit reads the final bytes');
  const again = buildEnterpriseBundle({ root, destination: join(root, 'bin-release-2') });
  assert.equal(digest(again.tarball), digest(built.tarball), 'the rewrite is reproducible');
});

test('build refuses source symlinks and accidentally declared test/cache resources', (t) => {
  const root = fixture(t);
  const source = join(root, 'packages/forge-member/src');
  symlinkSync(join(source, 'index.mjs'), join(source, 'linked.mjs'));
  assert.throws(() => buildEnterpriseBundle({ root, destination: join(root, 'release') }), /symlink is not a release resource/u);
  rmSync(join(source, 'linked.mjs'));
  put(source, 'nested/test/fixture.mjs', 'test fixture\n');
  assert.throws(() => buildEnterpriseBundle({ root, destination: join(root, 'release') }), /non-release resource: test/u);
});

test('release audits reject missing/wrong member, workspace references, undeclared inserts, and source links', (t) => {
  const root = fixture(t);
  const released = join(root, 'release');
  const member = { name: '@heluo/forge-member', version: '0.2.0', main: './src/missing.mjs', files: ['src'] };
  put(released, 'package.json', { name: '@heluo/forge-enterprise-bundle', dependencies: { '@heluo/forge-member': '0.1.0', external: 'workspace:*' }, dsh: { bundle: { patch: './cordis.patch.yml' } }, scripts: { install: 'no' }, peerDependencies: { external: '1' } });
  put(released, 'cordis.patch.yml', '- insert:\n    - id: undeclared\n      name: "@heluo/forge-other"\n');
  let errors = auditReleaseClosure(released);
  assert.ok(errors.some((message) => message.includes('missing member @heluo/forge-member')), errors.join('\n'));
  put(released, 'node_modules/@heluo/forge-member/package.json', member);
  symlinkSync(join(released, 'package.json'), join(released, 'source-link'));
  errors = auditReleaseClosure(released);
  for (const expected of ['install-time script', 'unclosed peerDependencies', 'identity/version mismatch', 'not declared bundled', 'unclosed runtime dependency', 'undeclared member', 'symlink', 'does not exist']) assert.ok(errors.some((message) => message.includes(expected)), `${expected}: ${errors.join('\n')}`);
  put(released, 'node_modules/@heluo/forge-member/package.json', 'not-json');
  assert.ok(auditReleaseClosure(released).some((message) => message.includes('invalid manifest')));
});

test('tarball checker consumes a built umbrella rather than its unresolved source manifest', (t) => {
  const root = fixture(t);
  const checker = fileURLToPath(new URL('../scripts/check-bundle-tarballs.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [checker, root], { encoding: 'utf8' });
  assert.match(output, /bundles: 2 packed/u);
  assert.match(output, /bundles: ok/u);
  put(root, 'packages/forge-member/package.json', 'not-json');
  assert.throws(() => execFileSync(process.execPath, [checker, root], { encoding: 'utf8', stdio: 'pipe' }), (error) => {
    assert.match(error.stderr, /not valid JSON/u);
    assert.match(error.stderr, /package\/build audit failed/u);
    return error.status === 1;
  });
});

test('build CLI emits the final artifact and refuses replacing it', (t) => {
  const root = fixture(t);
  const builder = fileURLToPath(new URL('../scripts/build-enterprise-bundle.mjs', import.meta.url));
  const output = execFileSync(process.execPath, [builder, '--root', root, join(root, 'cli-release')], { encoding: 'utf8' });
  const result = JSON.parse(output);
  assert.ok(existsSync(result.tarball));
  assert.ok(!Object.hasOwn(result.members, '@heluo/forge-sdd'));
  assert.throws(() => execFileSync(process.execPath, [builder, '--root', root, join(root, 'cli-release')], { stdio: 'pipe' }), (error) => error.status === 1 && /refusing to replace/u.test(error.stderr));

  const memberOut = execFileSync(process.execPath, [builder, '--root', root, '--entry', '@heluo/forge-member', join(root, 'member-release')], { encoding: 'utf8' });
  const memberResult = JSON.parse(memberOut);
  assert.ok(existsSync(memberResult.tarball));
  assert.match(memberResult.tarball, /heluo-forge-member-0\.1\.0\.tgz$/u);
  assert.deepEqual(memberResult.members, {});
});

for (const flag of ['--help', '-h']) test(`build CLI ${flag} prints help without creating artifacts`, (t) => {
  const root = fixture(t);
  const builder = fileURLToPath(new URL('../scripts/build-enterprise-bundle.mjs', import.meta.url));
  const cwd = join(root, 'cwd');
  const scratch = join(root, 'scratch');
  mkdirSync(cwd);
  mkdirSync(scratch);
  const cases = [
    ['--root', root, flag],
    [flag],
    ['--root', root, flag, 'release'],
    ['release', '--root', root, flag],
  ];
  for (const args of cases) {
    const result = spawnSync(process.execPath, [builder, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: scratch, npm_config_cache: join(scratch, 'npm-cache') },
    });
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr}`);
    assert.deepEqual(readdirSync(cwd), [], `${args.join(' ')} must not create output`);
    assert.deepEqual(readdirSync(scratch), [], `${args.join(' ')} must not create temporary artifacts`);
    assert.match(result.stdout, /Usage:.*build-enterprise-bundle\.mjs.*\[--root <dir>\].*\[destination\]/u);
    assert.match(result.stdout, /--help/u);
    assert.match(result.stdout, /-h/u);
    assert.equal(result.stderr, '');
  }
});

test('build CLI preserves option-like root values and unknown destination arguments', (t) => {
  const root = fixture(t);
  const builder = fileURLToPath(new URL('../scripts/build-enterprise-bundle.mjs', import.meta.url));
  const cwd = join(root, 'cwd');
  mkdirSync(cwd);
  const missingRoot = spawnSync(process.execPath, [builder, '--root', '-h', 'release'], { cwd, encoding: 'utf8' });
  assert.equal(missingRoot.status, 1);
  assert.match(missingRoot.stderr, /ENOENT/u);
  assert.equal(missingRoot.stdout, '');
  assert.deepEqual(readdirSync(cwd), []);

  const output = execFileSync(process.execPath, [builder, '--root', root, '--unknown'], { cwd, encoding: 'utf8' });
  assert.ok(existsSync(JSON.parse(output).tarball));
  assert.deepEqual(readdirSync(cwd), ['--unknown']);
  assert.throws(() => execFileSync(process.execPath, [builder, '--root', root, '--unknown', 'extra'], { cwd, stdio: 'pipe' }), (error) => error.status === 1 && /unexpected argument extra/u.test(error.stderr));
});

test('packed closure rejects omitted payloads and unclosed dependencies including peers/kernel', () => {
  const errors = auditTarball({ label: 'broken', manifest: { dependencies: { '@heluo/forge-member': 'workspace:*', '@deepseek-ai/dsh': '1.0.0' }, bundledDependencies: ['@heluo/forge-member', '@deepseek-ai/dsh'], peerDependencies: { unknown: '*' } }, packed: [{ path: 'node_modules/@deepseek-ai/dsh/lib/index.js' }, { path: 'node_modules/@heluo/forge-member/test/index.test.mjs' }] });
  for (const expected of ['unclosed runtime dependency', 'missing bundled member', 'external/kernel package', 'unclosed peerDependencies', 'must not ship']) assert.ok(errors.some((message) => message.includes(expected)), errors.join('\n'));
});
