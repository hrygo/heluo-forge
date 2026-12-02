import assert from 'node:assert/strict';
import fs, { chmodSync, existsSync, linkSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { DEFAULT_HOST_VERSION, runPrivateEnterpriseTgz } from '../scripts/install-private-enterprise-tgz.mjs';
import { temp } from './support/employee-package-fixture.mjs';

const skip = !['darwin', 'linux'].includes(process.platform);

test('an accessible home or redirected package store stops before invoking DSH', { skip }, (t) => {
  const home = temp(t, 'forge-tgz-guard-');
  const outside = temp(t, 'forge-tgz-outside-');
  const archive = join(home, 'example.tgz');
  writeFileSync(archive, 'fixture', { mode: 0o600 });
  const options = { run: () => assert.fail('DSH was called before the permission check') };
  chmodSync(home, 0o755);
  assert.throws(() => runPrivateEnterpriseTgz(['install', home, archive], options), /0700/u);
  assert.equal(existsSync(join(home, 'dsh')), false);
  chmodSync(home, 0o700);
  symlinkSync(outside, join(home, 'pnpm-store'), 'dir');
  assert.throws(() => runPrivateEnterpriseTgz(['install', home, archive], options), /受限目录内/u);
});

test('an external link in an existing private store stops install and Web before invoking DSH', { skip }, (t) => {
  const home = temp(t, 'forge-tgz-guard-');
  const outside = temp(t, 'forge-tgz-outside-');
  const archive = join(home, 'example.tgz');
  writeFileSync(archive, 'fixture', { mode: 0o600 });
  const store = join(home, 'pnpm-store', 'v11');
  mkdirSync(store, { recursive: true });
  symlinkSync(outside, join(store, 'files'), 'dir');
  const options = { run: () => assert.fail('DSH was called with a redirected content directory') };
  assert.throws(() => runPrivateEnterpriseTgz(['install', home, archive], options), /符号链接必须留在受限目录内/u);
  assert.throws(() => runPrivateEnterpriseTgz(['web', home], options), /符号链接必须留在受限目录内/u);
  assert.equal(existsSync(join(home, 'dsh')), false);
});

test('a shared hard link or publicly readable TGZ stops before invoking DSH', { skip }, (t) => {
  const home = temp(t, 'forge-tgz-guard-');
  const outside = temp(t, 'forge-tgz-outside-');
  const archive = join(home, 'example.tgz');
  writeFileSync(archive, 'fixture', { mode: 0o600 });
  linkSync(archive, join(outside, 'linked.tgz'));
  const options = { run: () => assert.fail('DSH was called before checking the TGZ') };
  assert.throws(() => runPrivateEnterpriseTgz(['install', home, archive], options), /硬链接/u);
  const accessible = join(home, 'accessible.tgz');
  writeFileSync(accessible, 'fixture', { mode: 0o644 });
  chmodSync(accessible, 0o644);
  assert.throws(() => runPrivateEnterpriseTgz(['install', home, accessible], options), /0600/u);
  assert.equal(existsSync(join(home, 'dsh')), false);
});

test('a different resolved installation root stops before invoking DSH', { skip }, (t) => {
  const supplied = temp(t, 'forge-tgz-guard-');
  const resolved = realpathSync(temp(t, 'forge-tgz-resolved-'));
  chmodSync(resolved, 0o755);
  const archive = join(resolved, 'example.tgz');
  writeFileSync(archive, 'fixture', { mode: 0o600 });
  const original = fs.realpathSync;
  const mocked = t.mock.method(fs, 'realpathSync', (path, ...args) => path === supplied ? resolved : original(path, ...args));
  syncBuiltinESMExports();
  try {
    const options = { run: () => assert.fail('DSH was called for a different installation root') };
    assert.throws(() => runPrivateEnterpriseTgz(['install', supplied, archive], options), /0700/u);
    chmodSync(resolved, 0o700);
    assert.throws(() => runPrivateEnterpriseTgz(['install', supplied, archive], options), /同一目录/u);
    assert.equal(existsSync(join(resolved, 'dsh')), false);
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
});

test('guarded install and Web startup select the same private home and package-manager paths', { skip }, (t) => {
  const home = realpathSync(temp(t, 'forge-tgz-guard-'));
  const archive = join(home, 'example.tgz');
  writeFileSync(archive, 'fixture', { mode: 0o600 });
  const commands = [];
  const env = { PATH: process.env.PATH, HOME: '/another-home', DSH_HOME: '/another-profile',
    PNPM_CONFIG_STORE_DIR: '/another-store', npm_config_cache: '/another-cache' };
  const run = (command, args, options) => {
    assert.equal(command, 'dsh');
    assert.equal(options.cwd, home);
    assert.equal(options.env.HOME, home);
    assert.equal(options.env.DSH_HOME, join(home, 'dsh'));
    assert.equal(options.env.PNPM_CONFIG_STORE_DIR, join(home, 'pnpm-store'));
    assert.equal(options.env.PNPM_CONFIG_CACHE_DIR, join(home, 'pnpm-cache'));
    assert.equal(options.env.PNPM_CONFIG_VIRTUAL_STORE_TYPE, 'project');
    assert.equal(options.env.TMPDIR, join(home, 'tmp'));
    assert.equal(options.env.npm_config_cache, undefined);
    assert.equal(process.umask(), 0o077);
    commands.push(args);
    return { status: 0, stdout: `${DEFAULT_HOST_VERSION}\n` };
  };
  runPrivateEnterpriseTgz(['install', home, archive], { env, run });
  const virtualStore = join(home, 'dsh', 'profiles', 'web', 'node_modules', '.pnpm');
  mkdirSync(join(virtualStore, 'dependency'));
  symlinkSync('dependency', join(virtualStore, 'internal-link'), 'dir');
  runPrivateEnterpriseTgz(['web', home], { env, run });
  assert.deepEqual(commands, [
    ['--version'], ['--profile', 'web', '--dump-config'],
    ['plugin', '--profile', 'web', 'add', archive], ['--version'],
    ['--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'],
  ]);
});
