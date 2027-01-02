import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import test from 'node:test';

import { buildProfileTemplate, captureProfileTemplate, parseArguments, platformOfTarget } from '../scripts/build-profile-template.mjs';
import { extractOfficeEngineArchive } from '../services/forge-desktop/src/office-engine.mjs';

const put = (path, content) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
};

const code = (expected) => (error) => error?.code === expected;

/** An installed profile under the machine that made it, small: what the capture reads, nothing more. */
function installed(t, { extra = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'forge-template-build-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'build', 'home');
  const profileDir = join(home, '.dsh', 'profiles', 'heluo-desktop');
  const storeDir = join(root, 'build', 'data', 'pnpm', 'store', 'v11');
  put(join(profileDir, 'package.json'), `${JSON.stringify({ name: 'dsh-profile-heluo-desktop', dependencies: { base: `file:${join(home, '.dsh', 'x.tgz')}` } }, null, 2)}\n`);
  put(join(profileDir, 'node_modules', '.modules.yaml'), `${JSON.stringify({ storeDir, nodeLinker: 'hoisted' }, null, 2)}\n`);
  put(join(profileDir, 'node_modules', 'base', 'index.mjs'), 'export const base = true;\n');
  put(join(profileDir, '.heluo-network-zone.json'), '{"zone":"dev"}\n');
  if (extra !== null) extra(profileDir, home);
  const capture = () => captureProfileTemplate({
    profileDir,
    outputDir: join(root, 'resources', 'profile-template'),
    identity: { manifestDigest: 'a'.repeat(64), dshVersion: '0.3.0-rc.2', platform: `${process.platform}-${process.arch}` },
    roots: { home, dshHome: join(home, '.dsh'), storeDir, localAppData: join(root, 'build', 'local') },
  });
  return { root, home, profileDir, storeDir, capture };
}

test('a staging target names the one machine that can assemble its template', () => {
  assert.deepEqual(platformOfTarget('mac-arm64'), { platform: 'darwin', arch: 'arm64' });
  assert.deepEqual(platformOfTarget('win-x64'), { platform: 'win32', arch: 'x64' });
  assert.deepEqual(platformOfTarget('linux-arm64'), { platform: 'linux', arch: 'arm64' });
  assert.equal(platformOfTarget('solaris-x64'), null);
  assert.equal(platformOfTarget(undefined), null);
});

test('the builder is pointed at staged resources, and a target it cannot name is refused', () => {
  assert.deepEqual(parseArguments(['--resources', 'out/resources', '--target', 'win-x64', '--json']), { resources: 'out/resources', target: 'win-x64', json: true });
  assert.throws(() => parseArguments(['--target', 'win-x64']), code('BAD_ARGUMENT'));
  assert.throws(() => parseArguments(['--resources', 'out/resources', '--target', 'solaris-x64']), code('BAD_ARGUMENT'));
  assert.throws(() => parseArguments(['--resources', 'out/resources', '--assume-yes']), code('BAD_ARGUMENT'));
});

test('the capture keeps the machine’s own files out, and only the roots the profile names', (t) => {
  const { root, capture } = installed(t);
  const manifest = capture();
  assert.deepEqual(Object.keys(manifest.roots).sort(), ['dshHome', 'home', 'storeDir'], 'the unused local-app-data root is not recorded');
  assert.deepEqual(manifest.links, []);
  const unpacked = join(root, 'unpacked');
  extractOfficeEngineArchive(readFileSync(join(root, 'resources', 'profile-template', manifest.archive)), unpacked, { expectedSha256: manifest.sha256 });
  assert.equal(manifest.fileCount, 3);
  assert.equal(exists(unpacked, '.heluo-network-zone.json'), false, 'what the first run writes for its machine does not travel');
  assert.equal(JSON.parse(readFileSync(join(root, 'resources', 'profile-template', 'manifest.json'), 'utf8')).schema, manifest.schema);
});

test('a file that must never travel stops the build; so does a link that leaves the profile, while one that stays is kept', (t) => {
  const secret = installed(t, { extra: (profileDir) => put(join(profileDir, 'secrets', 'gateway.json'), '{}\n') });
  assert.throws(secret.capture, code('PROFILE_TEMPLATE_FORBIDDEN_CONTENT'));
  const config = installed(t, { extra: (profileDir) => put(join(profileDir, 'enterprise-config.json'), '{}\n') });
  assert.throws(config.capture, code('PROFILE_TEMPLATE_FORBIDDEN_CONTENT'));
  const absolute = installed(t, { extra: (profileDir, home) => {
    mkdirSync(join(profileDir, 'node_modules', '.bin'));
    symlinkSync(join(home, 'elsewhere', 'tool'), join(profileDir, 'node_modules', '.bin', 'tool'));
  } });
  assert.throws(absolute.capture, code('PROFILE_TEMPLATE_LINK_UNSAFE'));
  // Relative, and out of the profile all the same: refused here rather than at the first run.
  const outside = installed(t, { extra: (profileDir) => {
    mkdirSync(join(profileDir, 'node_modules', '.bin'));
    symlinkSync('../../../elsewhere/tool', join(profileDir, 'node_modules', '.bin', 'tool'));
  } });
  assert.throws(outside.capture, code('PROFILE_TEMPLATE_LINK_UNSAFE'));
  const inside = installed(t, { extra: (profileDir) => {
    mkdirSync(join(profileDir, 'node_modules', '.bin'));
    symlinkSync('../base/index.mjs', join(profileDir, 'node_modules', '.bin', 'tool'));
  } });
  assert.deepEqual(inside.capture().links, [{ path: 'node_modules/.bin/tool', target: '../base/index.mjs' }]);
});

test('a directory the profile names in another form than it is spelled is a root the manifest records', (t) => {
  // With forward separators where pnpm writes them, as a URI elsewhere: neither is the root's own spelling.
  const { root, profileDir } = installed(t);
  const runner = process.platform === 'win32' ? win32.join('C:', 'ci', 'runner') : join(root, '构建', 'runner');
  const other = process.platform === 'win32' ? runner.split('\\').join('/') : encodeURI(runner);
  put(join(profileDir, 'state.json'), `${JSON.stringify({ storeDir: `${other}/x` })}\n`);
  const manifest = captureProfileTemplate({
    profileDir, outputDir: join(root, 'resources', 'profile-template'),
    identity: { manifestDigest: 'a'.repeat(64), dshVersion: '0.3.0-rc.2', platform: `${process.platform}-${process.arch}` },
    roots: { home: join(root, 'build', 'home'), runner },
  });
  assert.deepEqual(Object.keys(manifest.roots).sort(), ['home', 'runner'], 'without the root the first run could neither rewrite it nor see it stay');
});

test('a profile without an installation is not captured', (t) => {
  const { root } = installed(t);
  rmSync(join(root, 'build', 'home', '.dsh', 'profiles', 'heluo-desktop', 'node_modules', '.modules.yaml'));
  assert.throws(() => captureProfileTemplate({
    profileDir: join(root, 'build', 'home', '.dsh', 'profiles', 'heluo-desktop'),
    outputDir: join(root, 'resources', 'profile-template'),
    identity: { manifestDigest: 'a'.repeat(64), dshVersion: '0.3.0-rc.2', platform: `${process.platform}-${process.arch}` },
    roots: { home: join(root, 'build', 'home') },
  }), code('PROFILE_TEMPLATE_INCOMPLETE'));
});

test('nothing is assembled for another machine, or from a payload without its runtime', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'forge-template-payload-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const elsewhere = Object.entries({ mac: 'darwin', win: 'win32', linux: 'linux' })
    .flatMap(([os, platform]) => ['x64', 'arm64'].map((arch) => `${os}-${arch}`))
    .find((target) => platformOfTarget(target).platform !== process.platform || platformOfTarget(target).arch !== process.arch);
  await assert.rejects(buildProfileTemplate({ resourcesDir: root, target: elsewhere }), code('PROFILE_TEMPLATE_CROSS_TARGET'));
  await assert.rejects(buildProfileTemplate({ resourcesDir: root }), code('PROFILE_TEMPLATE_PAYLOAD_MISSING'));
});

const exists = (root, rel) => {
  try {
    readFileSync(join(root, ...rel.split('/')));
    return true;
  } catch {
    return false;
  }
};
