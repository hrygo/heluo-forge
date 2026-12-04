import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beginCliUpdate, registerCli, unregisterCli } from '../scripts/lib/cli-registration.mjs';
import { parseArgs, runInit } from '../scripts/init-enterprise-plugin.mjs';

const posix = ['darwin', 'linux'].includes(process.platform);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (value) => JSON.stringify(value) + '\n';
const read = (file) => readFileSync(file, 'utf8');
const tgz = 'a'.repeat(64);

function fixture(t, version = '0.1.0', build = 'initial', cliVersion = 'heluo-forge cli/1') {
  const home = mkdtempSync(join(tmpdir(), 'forge-cli-registration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const win = process.platform === 'win32';
  const env = win ? { ...process.env, LOCALAPPDATA: home, DSH_HOME: join(home, '.dsh') }
    : { PATH: '/usr/bin:/bin', SHELL: '/bin/bash', DSH_HOME: join(home, '.dsh'), XDG_DATA_HOME: join(home, 'data') };
  const target = `${process.platform}-${process.arch}`;
  const file = `installer/cli/${target}/heluo-forge${win ? '.exe' : ''}`;
  const entry = '// synthetic IAM CLI entry\n';
  const assetsRoot = join(home, 'employee assets');
  const binary = join(assetsRoot, file);
  mkdirSync(dirname(binary), { recursive: true });
  if (win) {
    const launcher = fileURLToPath(new URL('../services/forge-cli-launcher', import.meta.url));
    execFileSync('go', ['build', '-trimpath', '-o', binary, '.'], { cwd: launcher, timeout: 120_000 });
  } else {
    writeFileSync(binary, `#!/bin/sh\n# ${build}\nprintf '${cliVersion}\\n'\n`);
  }
  const cli = readFileSync(binary);
  const manifest = json({ schema: 'heluo-employee-package/1', version, packages: [{ role: 'enterprise', sha256: tgz }],
    cli: { protocol: 1, entrySha256: hash(entry), binaries: [{ target, file, sha256: hash(cli) }] } });
  writeFileSync(join(assetsRoot, 'employee-manifest.json'), manifest);
  writeFileSync(join(assetsRoot, 'SHA256SUMS'), `${hash(manifest)}  employee-manifest.json\n${hash(cli)}  ${file}\n`);
  function profile(session, root = env.DSH_HOME) {
    const profileDir = join(root, 'profiles', session === 'desktop' ? 'heluo-desktop' : 'web');
    const installedEntry = join(profileDir, 'node_modules', '@heluo', 'forge-enterprise', 'node_modules', '@heluo', 'forge-iam', 'bin', 'heluo-forge.mjs');
    mkdirSync(dirname(installedEntry), { recursive: true });
    writeFileSync(installedEntry, entry);
    writeFileSync(join(profileDir, '.heluo-enterprise-install.json'), json({ schema: 1, package: '@heluo/forge-enterprise', tarballSha256: tgz, installedTreeSha256: 'b'.repeat(64) }));
    return { session, profileDir, assetsRoot, node: process.execPath, expectedTarballSha256: tgz, home, env: { ...env, DSH_HOME: root } };
  }
  const registry = win ? join(home, 'HeluoForge', 'cli') : process.platform === 'darwin'
    ? join(home, 'Library', 'Application Support', 'HeluoForge', 'cli') : join(home, '.local', 'share', 'heluo-forge', 'cli');
  return { home, env, registry, cli, binary, profile, assetsRoot };
}

test('the managed command supports both installation orders and unregisters one target at a time', { skip: !posix }, async (t) => {
  for (const first of ['web', 'desktop']) await t.test(first, async (t) => {
    const f = fixture(t);
    const other = first === 'web' ? 'desktop' : 'web';
    const firstProfile = f.profile(first);
    const secondProfile = f.profile(other);
    const rc = join(f.home, '.bashrc');
    writeFileSync(rc, '# user config\n');
    const command = registerCli(firstProfile);
    assert.equal(command.status, 'registered');
    assert.deepEqual(readFileSync(command.commandPath), f.cli);
    assert.equal(registerCli(secondProfile).commandPath, command.commandPath);
    const record = join(f.registry, `${first}.json`);
    const initial = read(record);
    assert.equal(read(join(firstProfile.profileDir, '.heluo-iam-cli-target.json')), initial);
    assert.equal(registerCli(firstProfile).status, 'registered');
    assert.equal(read(record), initial);
    rmSync(record);
    assert.equal(registerCli(firstProfile).status, 'registered');
    assert.equal(read(record), initial, 'repair preserves the profile generation and its valid Host receipt');
    assert.equal(read(rc).split('# >>> Heluo Forge CLI >>>').length, 2);

    const release = beginCliUpdate(firstProfile);
    try {
      assert.equal(existsSync(record), false);
      assert.equal(existsSync(join(f.registry, `${other}.json`)), true);
      assert.throws(() => registerCli(firstProfile), { code: 'IAM_CLI_REGISTRATION_BUSY' });
      registerCli({ ...firstProfile, leaseHeld: true });
      assert.notEqual(read(record), initial);
    } finally {
      release();
    }

    const removed = await runInit({ argv: ['--unregister-cli', '--profile', first === 'web' ? 'web' : 'heluo-desktop', '--json'], home: f.home, env: f.env });
    assert.equal(removed.result.status, 'unregistered');
    assert.equal(existsSync(record), false);
    assert.equal(existsSync(command.commandPath), true);
    unregisterCli(secondProfile);
    assert.equal(existsSync(command.commandPath), false);
    assert.equal(read(rc), '# user config\n');
  });
});

test('registration repairs a missing or damaged owned entry and preserves a replacement file', { skip: !posix }, (t) => {
  const f = fixture(t);
  const web = f.profile('web');
  const { commandPath } = registerCli(web);
  rmSync(commandPath);
  registerCli(web);
  writeFileSync(commandPath, 'interrupted binary update');
  assert.equal(registerCli(web).status, 'registered');
  assert.deepEqual(readFileSync(commandPath), f.cli);
  const other = join(dirname(commandPath), 'unmanaged');
  writeFileSync(other, 'third party');
  renameSync(other, commandPath);
  assert.throws(() => registerCli(web), { code: 'IAM_CLI_TARGET_CONFLICT' });
  unregisterCli(web);
  assert.equal(read(commandPath), 'third party');
});

test('the older remaining installation restores a missing compatible launcher', { skip: !posix }, (t) => {
  const first = fixture(t);
  const newer = fixture(t, '0.2.0', 'new build');
  const desktop = first.profile('desktop');
  const web = { ...first.profile('web'), assetsRoot: newer.assetsRoot };
  const { commandPath } = registerCli(desktop);
  registerCli(web);
  unregisterCli(web);
  registerCli(desktop);
  assert.deepEqual(readFileSync(commandPath), newer.cli, 'preserves the installed newer launcher');
  rmSync(commandPath);
  registerCli(desktop);
  assert.deepEqual(readFileSync(commandPath), first.cli, 'restores the surviving installation');
});

test('a replacement failing the version check leaves the other target and launcher usable', { skip: !posix }, (t) => {
  const first = fixture(t);
  const bad = fixture(t, '0.2.0', 'wrong protocol', 'incompatible cli/0');
  const desktop = first.profile('desktop');
  const web = { ...first.profile('web'), assetsRoot: bad.assetsRoot };
  const { commandPath } = registerCli(desktop);
  const desktopRegistration = read(join(first.registry, 'desktop.json'));
  assert.throws(() => registerCli(web), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  assert.deepEqual(readFileSync(commandPath), first.cli);
  assert.equal(read(join(first.registry, 'desktop.json')), desktopRegistration);
  assert.equal(registerCli(desktop).status, 'registered');
});

test('Linux launcher ownership does not split when the two installers have different XDG data homes', {
  skip: process.platform !== 'linux',
}, (t) => {
  const f = fixture(t);
  const web = f.profile('web');
  const desktop = { ...f.profile('desktop'), env: { ...f.env, XDG_DATA_HOME: join(f.home, 'different-data') } };
  const { commandPath } = registerCli(web);
  assert.equal(registerCli(desktop).commandPath, commandPath);
  unregisterCli(web);
  assert.deepEqual(readFileSync(commandPath), f.cli, 'the other target still owns the launcher');
  unregisterCli(desktop);
  assert.equal(existsSync(commandPath), false);
});

test('a process-only PATH entry is persisted for fresh bash and zsh terminals', { skip: !posix }, async (t) => {
  for (const [shell, startup] of [['bash', ['.profile', '.bashrc']], ['zsh', ['.zprofile', '.zshrc']]]) {
    const executable = `/bin/${shell}`;
    await t.test(shell, { skip: !existsSync(executable) }, (t) => {
      const f = fixture(t);
      const web = f.profile('web');
      const path = '/usr/bin:/bin';
      const env = { HOME: f.home, ZDOTDIR: f.home, SHELL: executable, PATH: path };
      const { status, commandPath } = registerCli({
        ...web, env: { ...env, PATH: `${path}:${join(f.home, '.local', 'bin')}` },
      });
      assert.equal(status, 'registered');
      for (const file of startup) {
        const shellArgs = shell === 'bash' ? ['--noprofile', '--norc'] : ['-f'];
        const found = execFileSync(executable, [...shellArgs, '-c', '. "$1"; command -v heluo-forge', 'fixture', join(f.home, file)], {
          env, encoding: 'utf8',
        });
        assert.equal(found.trim(), commandPath);
      }
      unregisterCli(web);
      for (const file of startup) assert.equal(read(join(f.home, file)), '');
    });
  }
});

test('another DSH home or a mismatched packaged binary cannot replace a working target', { skip: !posix }, (t) => {
  const f = fixture(t);
  const web = f.profile('web');
  registerCli(web);
  const path = join(f.registry, 'web.json');
  const before = read(path);
  const other = f.profile('web', join(f.home, 'another'));
  assert.throws(() => beginCliUpdate(other), { code: 'IAM_CLI_TARGET_CONFLICT' });
  writeFileSync(f.binary, 'corrupt platform entry');
  assert.throws(() => registerCli(web), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  assert.equal(read(path), before);
});

test('unregister rejects custom profiles and options belonging to installation', () => {
  for (const argv of [
    ['--unregister-cli', '--profile', 'uat'],
    ['--unregister-cli', '--profile', 'web', '--release', 'assets'],
    ['--unregister-cli', '--profile', 'heluo-desktop', '--registration-node', './node'],
  ]) assert.throws(() => parseArgs(argv), { code: 'BAD_ARGUMENT' });
});

test('Windows runner records the user Path entry, recovers interrupted ownership, and removes it on final uninstall', {
  skip: process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true',
}, (t) => {
  const f = fixture(t);
  const web = f.profile('web');
  const shell = join(f.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const userPath = () => execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command',
    "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment'); if ($null -ne $key) { $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames') }"],
  { encoding: 'utf8', windowsHide: true, timeout: 15000 }).replace(/\r?\n$/u, '');
  const before = userPath();
  try {
    const result = registerCli(web);
    assert.equal(result.status, 'registered');
    const after = userPath();
    assert.equal(after.split(';').at(-1) === dirname(result.commandPath), true, 'product directory was appended');
    assert.equal(after.split(';').slice(0, -1).join(';') === before, true, 'retains all previous entries');
    const ownerFile = join(f.registry, 'launcher.json');
    const owner = JSON.parse(read(ownerFile));
    assert.equal(owner.windowsPathOwned, true);
    writeFileSync(ownerFile, json({ ...owner, windowsPathOwned: false, windowsPathPending: true }));
    assert.equal(registerCli(web).status, 'registered');
    assert.equal(JSON.parse(read(ownerFile)).windowsPathOwned, true);
    assert.equal(userPath() === after, true, 'repair is idempotent');
  } finally {
    unregisterCli(web);
  }
  assert.equal(userPath() === before, true, 'final unregister restores the previous entries');
});
