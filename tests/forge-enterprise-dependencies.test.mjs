import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildBundle } from '../scripts/build-enterprise-bundle.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { verifyBundle } from '../scripts/verify-enterprise-bundle.mjs';
import { auditTarball, checkBundleClosure } from '../scripts/lib/bundle-rules.mjs';
import { BUILD_TIME_UI_SDK, forgeDependencyErrors, forgePackageRole } from '../scripts/lib/forge-dependency-rules.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const base = '@heluo/forge-enterprise-bundle';
const internal = ['forge-core-brand', 'forge-core-credentials-keychain', 'forge-core-iam', 'forge-core-policy'];
const historical = 'forge-plugin-market';
const manifestOf = (name) => JSON.parse(readFileSync(join(root, 'packages', name, 'package.json'), 'utf8'));
const exact = '10.2.3';

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-dependency-contract-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('every active downstream bundle declares a required profile-supplied base and no copied policy', () => {
  const active = [];
  for (const dir of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const filename = join(root, 'packages', dir.name, 'package.json');
    let pkg;
    try { pkg = JSON.parse(readFileSync(filename, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (dir.name === historical || pkg.name === base || pkg.dsh?.bundle === undefined) continue;
    active.push(dir.name);
    assert.equal(pkg.peerDependencies?.[base], 'workspace:*', pkg.name);
    assert.notEqual(pkg.peerDependenciesMeta?.[base]?.optional, true, pkg.name);
    for (const key of ['dependencies', 'optionalDependencies', 'devDependencies']) {
      assert.equal(pkg[key]?.[base], undefined, `${pkg.name} ${key}`);
      for (const name of internal) assert.equal(pkg[key]?.[`@heluo/${name}`], undefined, `${pkg.name} copies ${name}`);
    }
  }
  assert.deepEqual(active.sort(), [
    'forge-engineering-bundle', 'forge-plugin-desktop-actions', 'forge-plugin-devops', 'forge-plugin-devops-workbench', 'forge-plugin-egm', 'forge-plugin-experts', 'forge-plugin-gitee',
    'forge-plugin-mail', 'forge-plugin-meeting', 'forge-plugin-ppt-report', 'forge-plugin-skills-manager', 'forge-plugin-wps', 'forge-plugin-xiaoyuan',
  ]);
  for (const name of internal) assert.equal(manifestOf(name).dsh?.bundle, undefined, name);
  assert.deepEqual(Object.keys(manifestOf('forge-enterprise-bundle').dependencies).sort(), internal.map((name) => `@heluo/${name}`).sort());
});

test('the released suite and its DOP/Gitee members bind the same base without bundling it or policy', (t) => {
  const built = buildBundle({ entry: '@heluo/forge-engineering-bundle', destination: temp(t), version: exact });
  const entries = readBundleEntries(built.tarball, { withContent: true });
  const fromArchive = (path) => JSON.parse(entries.find((entry) => entry.path === path).content.toString('utf8'));
  assert.equal(built.manifest.peerDependencies?.[base], exact);
  assert.deepEqual(Object.keys(built.members).sort(), ['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee']);
  for (const name of Object.keys(built.members)) {
    assert.equal(fromArchive(`node_modules/${name}/package.json`).peerDependencies[base], exact);
  }
  assert.ok(!entries.some(({ path }) => path.startsWith('node_modules/@heluo/forge-enterprise-bundle/')));
  assert.equal(verifyBundle(built.tarball).ok, true);
  const patch = entries.find(({ path }) => path === 'cordis.patch.yml').content.toString();
  const archivedCopy = (name, patchText, extras = []) => {
    const target = join(dirname(built.tarball), name);
    writeFileSync(target, writeBundleTarball([...entries.map(({ path, mode, content }) => ({
      path, mode: Number.parseInt(mode, 8), body: path === 'cordis.patch.yml' ? patchText : content,
    })), ...extras]));
    return verifyBundle(target).errors.join('\n');
  };
  assert.match(archivedCopy('wrong-suite-member.tgz', patch.replace("name: '@heluo/forge-plugin-devops'", "name: './node_modules/@heluo/forge-plugin-devops/src/index.mjs'")), /suite member rows must use the bare package name/u);
  assert.match(archivedCopy('missing-suite-member.tgz', patch.replace("name: '@heluo/forge-plugin-devops'", "name: '@heluo/forge-other'")), /missing suite member entry/u);
  assert.match(archivedCopy('extra-layer.tgz', patch, [{ path: 'cordis.patch.extra.yml', body: '- insert: []' }]), /must not ship extra patch layers/u);

});

test('archive verification requires actual nested v1 members and anchored targets, without sidecars', (t) => {
  const dir = temp(t);
  const enterprise = buildBundle({ destination: join(dir, 'base'), version: exact });
  const suite = buildBundle({ entry: '@heluo/forge-engineering-bundle', destination: join(dir, 'suite'), version: exact });
  const witness = (built, artifact, keep, transform = (_, content) => content) => {
    const target = join(dir, artifact);
    writeFileSync(target, writeBundleTarball(readBundleEntries(built.tarball, { withContent: true })
      .filter(({ path }) => keep(path)).map(({ path, mode, content }) => ({ path, mode: Number.parseInt(mode, 8), body: transform(path, content) }))));
    return verifyBundle(target).errors.join('\n');
  };
  assert.equal(verifyBundle(enterprise.tarball).ok, true);
  assert.equal(verifyBundle(suite.tarball).ok, true);
  const iam = 'node_modules/@heluo/forge-core-iam/package.json';
  assert.match(witness(enterprise, 'missing-iam.tgz', path => path !== iam), /missing bundled member @heluo\/forge-core-iam/u);
  assert.match(witness(enterprise, 'skewed-iam.tgz', () => true, (path, content) => {
    if (path !== iam) return content;
    return JSON.stringify({ ...JSON.parse(content.toString()), version: '10.2.2' });
  }), /bundled member identity or version mismatch for @heluo\/forge-core-iam/u);
  assert.match(witness(suite, 'missing-devops-target.tgz', path => path !== 'node_modules/@heluo/forge-plugin-devops/src/index.mjs'), /missing suite entry.*forge-plugin-devops/u);
});

test('raw archives cannot opt out or copy a second base, and internal packages cannot ship as release roots', (t) => {
  const label = 'fixture';
  const good = { name: '@heluo/forge-plugin-gitee', version: exact, peerDependencies: { [base]: exact } };
  const packed = ['package.json', 'README.md'].map((path) => ({ path }));
  assert.deepEqual(auditTarball({ label, manifest: good, packed }), []);
  for (const manifest of [
    { ...good, peerDependencies: {} },
    { ...good, peerDependencies: { [base]: '*' } },
    { ...good, peerDependencies: { [base]: 'workspace:*' } },
    { ...good, peerDependenciesMeta: { [base]: { optional: true } } },
    { ...good, dependencies: { [base]: exact }, bundledDependencies: [base] },
  ]) assert.match(auditTarball({ label, manifest, packed }).join('\n'), /enterprise base/u);
  assert.match(auditTarball({ label, manifest: good, packed: [...packed, { path: `node_modules/${base}/package.json` }] }).join('\n'), /enterprise base/u);
  assert.throws(() => buildBundle({ entry: '@heluo/forge-core-iam', destination: temp(t) }), /internal.*release root/u);
  assert.throws(() => buildBundle({ entry: '@heluo/forge-plugin-market', destination: temp(t) }), /historical.*release root/u);
  assert.throws(() => buildBundle({ entry: BUILD_TIME_UI_SDK, destination: temp(t) }), /build-only.*release root/u);
});

test('every active package without dsh still resolves as consumer when dsh is stripped', () => {
  for (const dir of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    let pkg;
    try { pkg = JSON.parse(readFileSync(join(root, 'packages', dir.name, 'package.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (pkg.name === base || pkg.name === BUILD_TIME_UI_SDK || dir.name === historical || internal.includes(dir.name)) continue;
    assert.equal(forgePackageRole({ name: pkg.name }), 'consumer', `${pkg.name} must remain classified as consumer without dsh`);
  }
});

test('@heluo/forge-ui stays build-time-only with zero runtime coupling', (t) => {
  const packed = ['package.json', 'README.md'].map((path) => ({ path }));
  const basePlugin = {
    name: '@heluo/forge-plugin-mail',
    version: exact,
    peerDependencies: { [base]: exact },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  };
  assert.deepEqual(auditTarball({ label: 'ok-tarball', manifest: basePlugin, packed }), []);
  assert.deepEqual(
    forgeDependencyErrors('ok-dev', { ...basePlugin, peerDependencies: { [base]: 'workspace:*' }, devDependencies: { [BUILD_TIME_UI_SDK]: 'workspace:*' } }, { source: true }),
    [],
  );
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    const mutated = { ...basePlugin, [field]: { ...(basePlugin[field] ?? {}), [BUILD_TIME_UI_SDK]: exact } };
    assert.match(auditTarball({ label: `bad-${field}`, manifest: mutated, packed }).join('\n'), /build-time-only SDK/u);
  }
  assert.match(
    auditTarball({ label: 'bad-alias-npm', manifest: { ...basePlugin, dependencies: { fui: `npm:${BUILD_TIME_UI_SDK}@0.1.0` } }, packed }).join('\n'),
    /build-time-only SDK/u,
  );
  assert.match(
    forgeDependencyErrors('bad-alias-file', { ...basePlugin, peerDependencies: { [base]: 'workspace:*' }, devDependencies: { fui: 'file:../forge-ui' } }, { source: true }).join('\n'),
    /must use "workspace:\*"/u,
  );
  assert.match(
    auditTarball({ label: 'bad-bundled', manifest: { ...basePlugin, bundledDependencies: [BUILD_TIME_UI_SDK] }, packed }).join('\n'),
    /must not be bundled or packed/u,
  );
  assert.match(
    auditTarball({ label: 'bad-bundle-singular', manifest: { ...basePlugin, bundleDependencies: [BUILD_TIME_UI_SDK] }, packed }).join('\n'),
    /must not be bundled or packed/u,
  );
  assert.match(
    auditTarball({ label: 'bad-bundle-true', manifest: { ...basePlugin, dependencies: { [BUILD_TIME_UI_SDK]: exact }, bundledDependencies: true }, packed }).join('\n'),
    /must not be bundled or packed/u,
  );
  assert.match(
    auditTarball({ label: 'bad-packed', manifest: basePlugin, packed: [...packed, { path: `node_modules/${BUILD_TIME_UI_SDK}/package.json` }] }).join('\n'),
    /must not be bundled or packed/u,
  );
  assert.match(
    forgeDependencyErrors('bad-dev-spec', { ...basePlugin, peerDependencies: { [base]: 'workspace:*' }, devDependencies: { [BUILD_TIME_UI_SDK]: '^0.1.0' } }, { source: true }).join('\n'),
    /must use "workspace:\*"/u,
  );
  assert.match(
    forgeDependencyErrors('bad-ui-dsh', { name: BUILD_TIME_UI_SDK, dsh: { client: { platform: 'web' } } }, { source: true }).join('\n'),
    /must not declare a dsh manifest/u,
  );
  assert.match(
    forgeDependencyErrors('bad-ui-deps', { name: BUILD_TIME_UI_SDK, dependencies: { react: '^19.0.0' } }, { source: true }).join('\n'),
    /must keep zero runtime dependencies/u,
  );
  assert.match(
    forgeDependencyErrors('bad-ui-peer', { name: BUILD_TIME_UI_SDK, peerDependencies: { react: '^19.0.0' } }, { source: true }).join('\n'),
    /must keep zero runtime peerDependencies/u,
  );
  assert.match(
    forgeDependencyErrors('bad-ui-optional', { name: BUILD_TIME_UI_SDK, optionalDependencies: { react: '^19.0.0' } }, { source: true }).join('\n'),
    /must keep zero runtime optionalDependencies/u,
  );
  assert.match(
    forgeDependencyErrors('bad-ui-bundled', { name: BUILD_TIME_UI_SDK, bundledDependencies: true }, { source: true }).join('\n'),
    /must not declare bundledDependencies/u,
  );
  assert.match(
    forgeDependencyErrors('bad-ui-dev-downstream', { name: BUILD_TIME_UI_SDK, devDependencies: { '@heluo/forge-plugin-mail': 'workspace:*' } }, { source: true }).join('\n'),
    /must not depend on downstream/u,
  );
  assert.deepEqual(
    forgeDependencyErrors('ok-base-dev-ui', {
      name: base,
      forgeEnterprise: { contractVersion: 1 },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      dependencies: Object.fromEntries(internal.map((name) => [`@heluo/${name}`, 'workspace:*'])),
      devDependencies: { [BUILD_TIME_UI_SDK]: 'workspace:*' },
    }, { source: true }),
    [],
  );

  // Runtime import guard in Host src/ and compiled lib/client.js
  const fixture = temp(t);
  const pkgDir = join(fixture, 'packages', 'forge-plugin-leak');
  mkdirSync(join(pkgDir, 'src'), { recursive: true });
  mkdirSync(join(pkgDir, 'lib'), { recursive: true });
  writeFileSync(join(pkgDir, 'README.md'), '# leak\n');
  writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({
    name: '@heluo/forge-plugin-leak',
    version: '0.1.0',
    engines: { dsh: '>=0.3.0-rc.2' },
    files: ['src', 'lib', 'README.md'],
    peerDependencies: { [base]: 'workspace:*' },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }));
  writeFileSync(join(pkgDir, 'src', 'index.mjs'), "import { x } from '@heluo/forge-ui/runtime';\nexport { x };\n");
  writeFileSync(join(pkgDir, 'lib', 'client.js'), "const y = require('@heluo/forge-ui/patterns');\n");
  const leakErrors = [];
  checkBundleClosure(fixture, leakErrors);
  assert.ok(leakErrors.some((e) => e.includes('src/index.mjs') && e.includes(BUILD_TIME_UI_SDK)), leakErrors.join('\n'));
  assert.ok(leakErrors.some((e) => e.includes('lib/client.js') && e.includes(BUILD_TIME_UI_SDK)), leakErrors.join('\n'));
});

test('the complete workspace satisfies the dependency contract', () => {
  const errors = [];
  checkBundleClosure(root, errors);
  assert.deepEqual(errors, []);
});

test('independent private pairing pins even the real archive and rejects a stale native gate', (t) => {
  const dir = temp(t);
  const version = '0.2.0-corp.3';
  const built = JSON.parse(execFileSync(process.execPath, [
    join(root, 'scripts/build-enterprise-bundle.mjs'), '--entry', '@heluo/forge-plugin-devops-workbench', '--version', version, join(dir, 'valid'),
  ], { encoding: 'utf8' }));
  assert.equal(verifyBundle(built.tarball).ok, true);
  const entries = readBundleEntries(built.tarball, { withContent: true });
  const patch = entries.find(({ path }) => path === 'cordis.patch.yml').content.toString();
  assert.ok(patch.includes(`forgeEnterpriseBase@${version}`));
  const changed = patch.replace(`forgeEnterpriseBase@${version}`, 'forgeEnterpriseBase@0.1.0');
  const stale = join(dir, 'stale.tgz');
  writeFileSync(stale, writeBundleTarball(entries.map(({ path, mode, content }) => ({
    path, mode: Number.parseInt(mode, 8), body: path === 'cordis.patch.yml' ? changed : content,
  }))));
  const result = verifyBundle(stale);
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /invalid enterprise base gate/u);
});
