import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import test from 'node:test';

import { captureProfileTemplate } from '../../../scripts/build-profile-template.mjs';
import { extractOfficeEngineArchive } from '../src/office-engine.mjs';
import {
  PROFILE_TEMPLATE_SCHEMA, linkProfileTemplate, profileTemplateApplies, readProfileTemplateManifest, relocateProfileTemplate, stageProfileTemplate,
} from '../src/profile-template.mjs';

const put = (path, content, mode = 0o644) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, { mode });
};

function* filesBelow(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* filesBelow(path);
    else if (entry.isFile()) yield path;
  }
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * The profile an installer leaves on the machine that made it: under that
 * machine's home, its pnpm store under its data directory, with the files the
 * first run writes for that machine and the link pnpm makes for a bundled bin.
 */
function buildMachine(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-profile-template-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'build', 'home');
  const dshHome = join(home, '.dsh');
  const xdgData = join(root, 'build', 'xdg', 'data');
  const storeDir = join(xdgData, 'pnpm', 'store', 'v11');
  const profileDir = join(dshHome, 'profiles', 'heluo-desktop');
  const base = join(profileDir, 'node_modules', '@heluo', 'forge-enterprise-bundle');
  const archive = join(dshHome, 'enterprise-archives', '158712402d5b', 'enterprise-plugin', 'heluo-forge-enterprise-bundle-0.1.0.tgz');
  put(join(profileDir, 'package.json'), json({
    name: 'dsh-profile-heluo-desktop', private: true,
    dependencies: { '@heluo/forge-enterprise-bundle': `file:${archive}` },
  }), 0o600);
  put(join(profileDir, 'pnpm-lock.yaml'), [
    "lockfileVersion: '9.0'", 'importers:', '  .:', '    dependencies:',
    "      '@heluo/forge-enterprise-bundle':", `        specifier: file:${archive}`,
    '        version: file:../../enterprise-archives/158712402d5b/enterprise-plugin/heluo-forge-enterprise-bundle-0.1.0.tgz', '',
  ].join('\n'));
  put(join(profileDir, 'node_modules', '.modules.yaml'), json({
    layoutVersion: 5, nodeLinker: 'hoisted', packageManager: 'pnpm@11.28.5', storeDir,
    hoistedLocations: { [`@heluo/forge-enterprise-bundle@file:../../../../../../../..${archive}`]: ['node_modules/@heluo/forge-enterprise-bundle'] },
  }));
  put(join(profileDir, 'node_modules', '.pnpm-workspace-state-v1.json'), json({
    projects: { [profileDir]: { name: 'dsh-profile-heluo-desktop', hasModulesDir: true } },
  }));
  put(join(profileDir, '.heluo-enterprise-install.json'), json({
    schema: 1, package: '@heluo/forge-enterprise-bundle', version: '0.1.0', tarballName: archive,
    tarballSha256: 'a'.repeat(64), installedTreeSha256: 'b'.repeat(64),
  }), 0o600);
  put(join(base, 'package.json'), '{"name":"@heluo/forge-enterprise-bundle","version":"0.1.0"}\n');
  put(join(base, 'lib', 'index.mjs'), 'export const started = true;\n');
  // A file that is not text: read past, never rewritten.
  put(join(base, 'lib', 'native.bin'), Buffer.from([0, 1, 2, 0, 3]));
  // A path under the home but outside the dsh home: only the home root can move it.
  put(join(profileDir, 'node_modules', '.pnpm', 'lock.yaml'), `lockfileVersion: '9.0'\nstore: ${join(home, 'Library', 'pnpm', 'store', 'v11')}\n`);
  put(join(base, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs'), '#!/usr/bin/env node\n');
  mkdirSync(join(base, 'node_modules', '.bin'));
  symlinkSync('../@heluo/forge-core-iam/bin/heluo-forge.mjs', join(base, 'node_modules', '.bin', 'heluo-forge'));
  // What the first run writes for the machine it runs on.
  put(join(profileDir, '.heluo-network-zone.json'), '{"zone":"dev"}\n');
  put(join(profileDir, '.npmrc'), 'registry=https://registry.corp.example\n');
  put(join(profileDir, '.plugin-manager', 'logs', 'operation-x', 'pnpm.log'), 'Command failed\n');
  return {
    root, home, dshHome, xdgData, storeDir, profileDir, base,
    identity: { manifestDigest: 'c'.repeat(64), dshVersion: '0.3.0-rc.2', platform: `${process.platform}-${process.arch}` },
  };
}

/** Capture the build machine's profile the way the build does; `touch` may alter what was written. */
function templateOf(machine, { identity = machine.identity, touch = null } = {}) {
  const resources = join(machine.root, 'resources');
  const manifest = captureProfileTemplate({
    profileDir: machine.profileDir,
    outputDir: join(resources, 'profile-template'),
    identity,
    roots: { home: machine.home, dshHome: machine.dshHome, xdgData: machine.xdgData, localAppData: join(machine.root, 'build', 'local'), storeDir: machine.storeDir },
  });
  if (touch !== null) touch(join(resources, 'profile-template'));
  return { resources, manifest };
}

/** The machine the template travels to: another home, another store. */
function targetMachine(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-profile-target-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'target', 'home');
  const xdgData = join(root, 'target', 'xdg', 'data');
  const storeDir = join(xdgData, 'pnpm', 'store', 'v11');
  return { root, home, xdgData, storeDir, dshHome: join(home, '.dsh') };
}

const naming = (root, text) => [...filesBelow(root)].filter((path) => readFileSync(path, 'utf8').includes(text)).map((path) => path.slice(root.length + 1));

test('without a template nothing is unpacked, no store is asked for and no directory is made', async (t) => {
  const target = targetMachine(t);
  let asked = 0;
  const outcome = await stageProfileTemplate({
    resourcesPath: join(target.root, 'resources'), manifestDigest: 'c'.repeat(64), dshVersion: '0.3.0-rc.2',
    profile: 'heluo-desktop', dshHome: target.dshHome, env: { HOME: target.home },
    resolveStoreDir: async () => { asked += 1; return target.storeDir; },
  });
  assert.deepEqual({ ...outcome, ms: 0 }, { status: 'absent', ms: 0 });
  assert.equal(asked, 0);
  assert.equal(existsSync(target.dshHome), false);
});

test('a template made for another package, host or platform is left alone', async (t) => {
  const machine = buildMachine(t);
  const target = targetMachine(t);
  let asked = 0;
  const stage = (identity, overrides = {}) => stageProfileTemplate({
    resourcesPath: templateOf(machine, { identity }).resources,
    manifestDigest: overrides.manifestDigest ?? machine.identity.manifestDigest,
    dshVersion: overrides.dshVersion ?? machine.identity.dshVersion,
    profile: 'heluo-desktop', dshHome: target.dshHome, env: { HOME: target.home },
    resolveStoreDir: async () => { asked += 1; return target.storeDir; },
    ...overrides,
  });
  const other = (field, value) => ({ ...machine.identity, [field]: value });
  assert.equal((await stage(other('manifestDigest', 'd'.repeat(64)))).reason, 'package');
  assert.equal((await stage(other('dshVersion', '0.4.0-rc.2'))).reason, 'host');
  assert.equal((await stage(other('platform', 'plan9-mips'))).reason, 'platform');
  assert.equal((await stage(machine.identity, { profile: 'web' })).reason, 'profile');
  assert.equal(asked, 0, 'the store is asked for only once the template is the one to use');
  assert.equal(existsSync(target.dshHome), false);
  const base = { schema: PROFILE_TEMPLATE_SCHEMA, profile: 'web', identity: { manifestDigest: 'a'.repeat(64), dshVersion: '1', platform: 'linux-x64' } };
  const expected = { manifestDigest: 'a'.repeat(64), dshVersion: '1', profile: 'web', platform: 'linux', arch: 'x64' };
  assert.equal(profileTemplateApplies(base, expected), null);
  assert.equal(profileTemplateApplies(null, expected), 'absent');
  assert.equal(profileTemplateApplies({ ...base, schema: 'other' }, expected), 'schema');
  assert.equal(profileTemplateApplies({ ...base, profile: 'other' }, expected), 'profile');
});

test('the template is put in place under its name, names this machine and nothing else, and keeps its link', async (t) => {
  const machine = buildMachine(t);
  const target = targetMachine(t);
  const { resources, manifest } = templateOf(machine);
  assert.equal(manifest.schema, PROFILE_TEMPLATE_SCHEMA);
  assert.deepEqual(manifest.links, [{ path: 'node_modules/@heluo/forge-enterprise-bundle/node_modules/.bin/heluo-forge', target: '../@heluo/forge-core-iam/bin/heluo-forge.mjs' }]);
  assert.deepEqual(Object.keys(manifest.roots).sort(), ['dshHome', 'home', 'storeDir', 'xdgData']);
  assert.deepEqual(readProfileTemplateManifest(resources), manifest);

  const asked = [];
  const outcome = await stageProfileTemplate({
    resourcesPath: resources, manifestDigest: machine.identity.manifestDigest, dshVersion: machine.identity.dshVersion, profile: 'heluo-desktop',
    dshHome: target.dshHome, env: { HOME: target.home, XDG_DATA_HOME: target.xdgData },
    resolveStoreDir: async ({ cwd }) => { asked.push(cwd); return target.storeDir; },
  });
  assert.equal(outcome.status, 'staged', outcome.code);
  assert.equal(outcome.links, 1);
  assert.equal(outcome.storeDir, target.storeDir);
  const profileDir = join(target.dshHome, 'profiles', 'heluo-desktop');
  assert.equal(existsSync(profileDir), true, 'the profile is where a first run looks for it');
  assert.deepEqual(readdirSync(join(target.dshHome, 'profiles')), ['heluo-desktop'], 'nothing is left beside it');

  const dependency = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8')).dependencies['@heluo/forge-enterprise-bundle'];
  assert.equal(dependency, `file:${join(target.dshHome, 'enterprise-archives', '158712402d5b', 'enterprise-plugin', 'heluo-forge-enterprise-bundle-0.1.0.tgz')}`);
  assert.equal(JSON.parse(readFileSync(join(profileDir, 'node_modules', '.modules.yaml'), 'utf8')).storeDir, target.storeDir);
  assert.deepEqual(JSON.parse(readFileSync(join(profileDir, 'node_modules', '.pnpm-workspace-state-v1.json'), 'utf8')).projects, { [profileDir]: { name: 'dsh-profile-heluo-desktop', hasModulesDir: true } });
  assert.equal(readlinkSync(join(profileDir, ...manifest.links[0].path.split('/'))), manifest.links[0].target);
  assert.deepEqual(naming(profileDir, machine.root), [], 'no file still names the build machine');
  for (const leftOut of ['.heluo-network-zone.json', '.npmrc', '.plugin-manager']) {
    assert.equal(existsSync(join(profileDir, leftOut)), false, `${leftOut} does not travel`);
  }
  assert.deepEqual([...filesBelow(profileDir)].map((path) => path.slice(profileDir.length + 1)).sort(), [
    '.heluo-enterprise-install.json', 'node_modules/.modules.yaml', 'node_modules/.pnpm-workspace-state-v1.json', 'node_modules/.pnpm/lock.yaml',
    'node_modules/@heluo/forge-enterprise-bundle/lib/index.mjs', 'node_modules/@heluo/forge-enterprise-bundle/lib/native.bin',
    'node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs',
    'node_modules/@heluo/forge-enterprise-bundle/package.json', 'package.json', 'pnpm-lock.yaml',
  ]);
  assert.equal(asked.length, 1, 'the store is asked for once');
  assert.ok(asked[0].startsWith(join(target.dshHome, 'profiles', '.heluo-desktop.template-')), 'asked with the unpacked profile as the working directory');
});

test('an existing profile is never replaced', async (t) => {
  const machine = buildMachine(t);
  const target = targetMachine(t);
  const { resources } = templateOf(machine);
  const profileDir = join(target.dshHome, 'profiles', 'heluo-desktop');
  put(join(profileDir, 'user-notes.txt'), 'kept\n');
  const outcome = await stageProfileTemplate({
    resourcesPath: resources, manifestDigest: machine.identity.manifestDigest, dshVersion: machine.identity.dshVersion, profile: 'heluo-desktop', dshHome: target.dshHome, env: { HOME: target.home },
    resolveStoreDir: async () => target.storeDir,
  });
  assert.equal(outcome.reason, 'profile-exists');
  assert.equal(readFileSync(join(profileDir, 'user-notes.txt'), 'utf8'), 'kept\n');
});

test('an archive that is not the one the manifest names is refused and leaves nothing behind', async (t) => {
  const machine = buildMachine(t);
  const target = targetMachine(t);
  const flipped = templateOf(machine, { touch: (dir) => {
    const path = join(dir, 'profile.tar.zst');
    const bytes = readFileSync(path);
    bytes[bytes.length - 1] ^= 0xff;
    writeFileSync(path, bytes);
  } });
  let asked = 0;
  const outcome = await stageProfileTemplate({
    resourcesPath: flipped.resources, manifestDigest: machine.identity.manifestDigest, dshVersion: machine.identity.dshVersion, profile: 'heluo-desktop', dshHome: target.dshHome, env: { HOME: target.home },
    resolveStoreDir: async () => { asked += 1; return target.storeDir; },
  });
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.code, 'PROFILE_TEMPLATE_ARCHIVE_REJECTED');
  assert.equal(asked, 0);
  assert.equal(existsSync(target.dshHome), false);
});

test('a manifest that cannot be read is a failed template, not a first run that stops', async (t) => {
  const machine = buildMachine(t);
  const target = targetMachine(t);
  const { resources } = templateOf(machine, { touch: (dir) => writeFileSync(join(dir, 'manifest.json'), '{ not json') });
  const outcome = await stageProfileTemplate({ resourcesPath: resources, manifestDigest: machine.identity.manifestDigest, dshVersion: machine.identity.dshVersion, profile: 'heluo-desktop', dshHome: target.dshHome, env: {}, resolveStoreDir: async () => null });
  assert.equal(outcome.code, 'PROFILE_TEMPLATE_MANIFEST_INVALID');
  assert.equal(existsSync(target.dshHome), false);
});

test('a machine whose pnpm names no store cannot take the template: it is unpacked, then removed', async (t) => {
  const machine = buildMachine(t);
  const target = targetMachine(t);
  const { resources } = templateOf(machine);
  const outcome = await stageProfileTemplate({
    resourcesPath: resources, manifestDigest: machine.identity.manifestDigest, dshVersion: machine.identity.dshVersion, profile: 'heluo-desktop', dshHome: target.dshHome, env: { HOME: target.home },
    resolveStoreDir: async () => null,
  });
  assert.equal(outcome.code, 'PROFILE_TEMPLATE_STORE_UNKNOWN');
  assert.equal(existsSync(join(target.dshHome, 'profiles', 'heluo-desktop')), false);
  assert.deepEqual(readdirSync(join(target.dshHome, 'profiles')), []);
});

test('a file that would still name the build machine keeps the template from being put in place', async (t) => {
  const machine = buildMachine(t);
  const target = targetMachine(t);
  const { resources } = templateOf(machine);
  // No home of its own: the path under the build machine's home has nothing to become.
  const outcome = await stageProfileTemplate({
    resourcesPath: resources, manifestDigest: machine.identity.manifestDigest, dshVersion: machine.identity.dshVersion, profile: 'heluo-desktop', dshHome: target.dshHome, env: {},
    resolveStoreDir: async () => target.storeDir,
  });
  assert.equal(outcome.code, 'PROFILE_TEMPLATE_PATHS_REMAIN');
  assert.deepEqual(readdirSync(join(target.dshHome, 'profiles')), []);
});

test('a link that leaves the profile, or one this platform cannot make, is refused', async (t) => {
  const machine = buildMachine(t);
  const target = targetMachine(t);
  const unsafe = templateOf(machine, { touch: (dir) => {
    const path = join(dir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    manifest.links = [{ path: 'node_modules/escape', target: '../../../../etc' }];
    writeFileSync(path, json(manifest));
  } });
  const stage = (resources, platform = process.platform) => stageProfileTemplate({
    resourcesPath: resources, manifestDigest: machine.identity.manifestDigest, dshVersion: machine.identity.dshVersion, profile: 'heluo-desktop', dshHome: target.dshHome, env: { HOME: target.home },
    resolveStoreDir: async () => target.storeDir, platform,
  });
  assert.equal((await stage(unsafe.resources)).code, 'PROFILE_TEMPLATE_LINK_UNSAFE');
  assert.equal(existsSync(join(target.dshHome, 'profiles', 'heluo-desktop')), false);
  // Each link's target is inside the profile as far as the path says; beneath the first, the second would point out of it.
  const chained = templateOf(machine, { touch: (dir) => {
    const path = join(dir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    manifest.links = [{ path: 'a/b/sub', target: '../..' }, { path: 'a/b/sub/out', target: '../../outside' }];
    writeFileSync(path, json(manifest));
  } });
  assert.equal((await stage(chained.resources)).code, 'PROFILE_TEMPLATE_LINK_UNSAFE');
  assert.deepEqual(readdirSync(join(target.dshHome, 'profiles')), [], 'nothing is put in place, nothing is left, nothing lands outside the profile');
  if (process.platform !== 'win32') {
    const windows = templateOf(machine, { identity: { ...machine.identity, platform: `win32-${process.arch}` } });
    assert.equal((await stage(windows.resources, 'win32')).code, 'PROFILE_TEMPLATE_LINK_UNSUPPORTED');
  }
});

test('a link beneath a link or a file, and a link where a link already is, are refused before they are made', (t) => {
  const tree = mkdtempSync(join(tmpdir(), 'forge-profile-links-'));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  mkdirSync(join(tree, 'a', 'b'), { recursive: true });
  put(join(tree, 'package.json'), '{}');
  const refused = (links) => assert.throws(
    () => linkProfileTemplate(tree, links),
    (error) => error?.code === 'PROFILE_TEMPLATE_LINK_UNSAFE' && /beneath a link or a file|where something is/u.test(error.message),
  );
  refused([{ path: 'a/b/sub', target: '../..' }, { path: 'a/b/sub/out', target: '../../outside' }]);
  assert.equal(existsSync(join(tree, 'out')), false, 'the second link would have landed at the profile root, pointing beside the profile');
  refused([{ path: 'package.json/tool', target: '.' }]);
  refused([{ path: 'dangling', target: 'not-there' }, { path: 'dangling', target: 'package.json' }]);
  assert.equal(readlinkSync(join(tree, 'dangling')), 'not-there', 'the refusal says why, and leaves what was made as it was');
  assert.equal(linkProfileTemplate(tree, [{ path: 'a/bin', target: '../package.json' }, { path: 'b/sub/bin', target: '../../package.json' }]), 2);
  assert.equal(readlinkSync(join(tree, 'a', 'bin')), '../package.json');
});

test('a manifest without its archive is a refused archive, not a template that merely failed', async (t) => {
  const machine = buildMachine(t);
  const target = targetMachine(t);
  const { resources } = templateOf(machine, { touch: (dir) => rmSync(join(dir, 'profile.tar.zst')) });
  const outcome = await stageProfileTemplate({
    resourcesPath: resources, manifestDigest: machine.identity.manifestDigest, dshVersion: machine.identity.dshVersion, profile: 'heluo-desktop', dshHome: target.dshHome, env: { HOME: target.home },
    resolveStoreDir: async () => target.storeDir,
  });
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.code, 'PROFILE_TEMPLATE_ARCHIVE_REJECTED');
  assert.equal(existsSync(target.dshHome), false);
});

test('staging directories a killed first run left behind are removed before a new one is made', async (t) => {
  const machine = buildMachine(t);
  const target = targetMachine(t);
  const { resources } = templateOf(machine);
  const profiles = join(target.dshHome, 'profiles');
  put(join(profiles, '.heluo-desktop.template-4242-abcdefghij', 'package.json'), '{}');
  put(join(profiles, '.heluo-desktop.template-7-zzzzzzzzzz', 'node_modules', 'base', 'index.mjs'), 'left by a power loss\n');
  // Neither is a staging directory of this profile: another profile's, and a file with the name of one.
  put(join(profiles, '.heluo-desktop.other-1', 'keep.txt'), 'kept\n');
  put(join(profiles, '.heluo-desktop.template-9-x'), 'a file, not a directory\n');
  const outcome = await stageProfileTemplate({
    resourcesPath: resources, manifestDigest: machine.identity.manifestDigest, dshVersion: machine.identity.dshVersion, profile: 'heluo-desktop', dshHome: target.dshHome, env: { HOME: target.home },
    resolveStoreDir: async () => target.storeDir,
  });
  assert.equal(outcome.status, 'staged', outcome.code);
  assert.equal(outcome.reclaimed, 2);
  assert.deepEqual(readdirSync(profiles).sort(), ['.heluo-desktop.other-1', '.heluo-desktop.template-9-x', 'heluo-desktop']);
});

test('a Windows directory is rewritten in its forward-separator form as well, and is reported when it has nothing to become', (t) => {
  const tree = join(tmpdir(), `forge-profile-relocate-forward-${process.pid}`);
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  const forward = (path) => path.split('\\').join('/');
  const runner = win32.join('C:', 'ci', 'runner');
  const here = win32.join('D:', 'target');
  // The same directory as pnpm writes it with its own separators, as a JSON string, and with forward separators.
  put(join(tree, 'state.json'), json({ own: runner, storeDir: forward(win32.join(runner, 'x')) }));
  assert.deepEqual(relocateProfileTemplate(tree, { roots: { runner }, targets: { runner: here } }), { rewritten: ['state.json'], remaining: [] });
  assert.deepEqual(JSON.parse(readFileSync(join(tree, 'state.json'), 'utf8')), { own: here, storeDir: forward(win32.join(here, 'x')) });
  put(join(tree, 'stayed.txt'), `path: ${forward(win32.join(runner, 'x'))}\n`);
  assert.deepEqual(relocateProfileTemplate(tree, { roots: { runner }, targets: {} }), { rewritten: [], remaining: ['stayed.txt'] });
});

test('relocation writes each path in the form it was written in, most specific root first', (t) => {
  const tree = join(tmpdir(), `forge-profile-relocate-${process.pid}`);
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  const build = { home: '/ci/build/构建/base', dshHome: '/ci/build/构建/base/.dsh' };
  const here = { home: '/target/base', dshHome: '/target/base/.dsh' };
  put(join(tree, 'state.json'), json({ projects: { [build.dshHome]: true }, escaped: `seen ${build.home} end`, uri: encodeURI(build.home) }));
  const runner = win32.join('C:', 'ci', 'runner');
  put(join(tree, 'windows.json'), json({ storeDir: runner, note: win32.join(runner, 'x') }));
  put(join(tree, 'untouched.txt'), 'nothing to change\n');
  const moved = relocateProfileTemplate(tree, {
    roots: { ...build, runner },
    targets: { ...here, runner: win32.join('D:', 'Users', 'someone') },
    storeDir: '/target/base/.pnpm/store',
  });
  assert.deepEqual(moved, { rewritten: ['state.json', 'windows.json'], remaining: [] });
  const state = readFileSync(join(tree, 'state.json'), 'utf8');
  assert.ok(state.includes(`"/target/base/.dsh": true`), 'the longer root is replaced before the shorter one contains it');
  assert.ok(state.includes('seen /target/base end') && state.includes(encodeURI(here.home)));
  const windows = readFileSync(join(tree, 'windows.json'), 'utf8');
  assert.ok(windows.includes(JSON.stringify(win32.join('D:', 'Users', 'someone', 'x')).slice(1, -1)), 'a JSON-escaped path stays JSON-escaped');
  assert.equal(readFileSync(join(tree, 'untouched.txt'), 'utf8'), 'nothing to change\n');
});

test('the archive the build writes carries the files alone and unpacks to exactly them', async (t) => {
  const machine = buildMachine(t);
  const { resources, manifest } = templateOf(machine);
  const unpacked = join(machine.root, 'unpacked');
  const result = extractOfficeEngineArchive(readFileSync(join(resources, 'profile-template', manifest.archive)), unpacked, { expectedSha256: manifest.sha256 });
  assert.equal(result.fileCount, manifest.fileCount);
  assert.equal(existsSync(join(unpacked, 'node_modules', '.modules.yaml')), true);
  assert.equal(existsSync(join(unpacked, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', '.bin', 'heluo-forge')), false, 'links travel in the manifest');
});
