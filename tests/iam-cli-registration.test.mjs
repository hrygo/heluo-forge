import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs, { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os, { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareCliBinding } from '../packages/forge-core-credentials-keychain/src/cli-binding.mjs';
import { beginCliUpdate, cliLayout, cliRegistrationCurrent, epochMsOfTicks, exposeCliRegistration, exposeStartupPath, prepareCliRegistration, registerCli, unregisterCli } from '../scripts/lib/cli-registration.mjs';
import { parseArgs, runInit } from '../scripts/init-enterprise-plugin.mjs';

const posix = ['darwin', 'linux'].includes(process.platform);
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (value) => JSON.stringify(value) + '\n';
const read = (file) => readFileSync(file, 'utf8');
const tgz = 'a'.repeat(64);

function fixture(t, version = '0.1.0', build = 'initial', cliVersion = 'heluo-forge cli/1', goBuildArgs = []) {
  const home = mkdtempSync(join(tmpdir(), 'forge-cli-registration-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const win = process.platform === 'win32';
  const env = win ? { LOCALAPPDATA: home, DSH_HOME: join(home, '.dsh') }
    : { PATH: '/usr/bin:/bin', SHELL: '/bin/bash', DSH_HOME: join(home, '.dsh'), XDG_DATA_HOME: join(home, 'data') };
  const target = `${process.platform}-${process.arch}`;
  const file = `installer/cli/${target}/heluo-forge${win ? '.exe' : ''}`;
  const entry = '// synthetic IAM CLI entry\n';
  const assetsRoot = join(home, 'employee assets');
  const binary = join(assetsRoot, file);
  mkdirSync(dirname(binary), { recursive: true });
  if (win) {
    const launcher = fileURLToPath(new URL('../services/forge-cli-launcher', import.meta.url));
    execFileSync('go', ['build', '-trimpath', ...goBuildArgs, '-o', binary, '.'], {
      cwd: launcher, env: { ...process.env, GOARCH: 'amd64', CGO_ENABLED: '0' }, timeout: 120_000,
    });
  } else {
    writeFileSync(binary, `#!/bin/sh\n# ${build}\nprintf '${cliVersion}\\n'\n`);
  }
  const cli = readFileSync(binary);
  const manifest = json({ schema: 'heluo-employee-package/1', version, packages: [{ role: 'enterprise', sha256: tgz }],
    cli: { protocol: 1, entrySha256: hash(entry), binaries: [{ target, file, sha256: hash(cli) }] } });
  writeFileSync(join(assetsRoot, 'employee-manifest.json'), manifest);
  writeFileSync(join(assetsRoot, 'SHA256SUMS'), `${hash(manifest)}  employee-manifest.json\n${hash(cli)}  ${file}\n`);
  function profile(session, root = env.DSH_HOME) {
    const profileDir = join(root, 'profiles', 'heluo-desktop');
    const installedEntry = join(profileDir, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
    mkdirSync(dirname(installedEntry), { recursive: true });
    writeFileSync(installedEntry, entry);
    writeFileSync(join(profileDir, '.heluo-enterprise-install.json'), json({ schema: 1, package: '@heluo/forge-enterprise-bundle', tarballSha256: tgz, installedTreeSha256: 'b'.repeat(64) }));
    return { session, profileDir, assetsRoot, node: process.execPath, expectedTarballSha256: tgz, home, env: { ...env, DSH_HOME: root } };
  }
  const registry = win ? join(home, 'HeluoForge', 'cli') : process.platform === 'darwin'
    ? join(home, 'Library', 'Application Support', 'HeluoForge', 'cli') : join(home, '.local', 'share', 'heluo-forge', 'cli');
  return { home, env, registry, cli, binary, profile, assetsRoot };
}

test('the managed command registers, repairs, withdraws and unregisters the desktop target', { skip: !posix }, async (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const rc = join(f.home, '.bashrc');
  writeFileSync(rc, '# user config\n');
  const command = registerCli(desktop);
  assert.equal(command.status, 'registered');
  assert.deepEqual(readFileSync(command.commandPath), f.cli);
  const record = join(f.registry, 'desktop.json');
  const initial = read(record);
  assert.equal(read(join(desktop.profileDir, '.heluo-iam-cli-target.json')), initial);
  assert.equal(registerCli(desktop).status, 'registered');
  assert.equal(read(record), initial);
  rmSync(command.commandPath);
  assert.equal(registerCli(desktop).status, 'registered');
  assert.equal(read(record), initial, 'repair of the launcher alone preserves matching registration evidence');
  assert.equal(read(rc).split('# >>> Heluo Forge CLI >>>').length, 2);

  const release = beginCliUpdate(desktop);
  try {
    assert.equal(existsSync(record), false);
    assert.throws(() => registerCli(desktop), { code: 'IAM_CLI_REGISTRATION_BUSY' });
    registerCli({ ...desktop, leaseHeld: true });
    assert.notEqual(read(record), initial);
  } finally {
    release();
  }

  const removed = await runInit({ argv: ['--unregister-cli', '--profile', 'heluo-desktop', '--json'], home: f.home, env: f.env });
  assert.equal(removed.code, 0, JSON.stringify(removed.result));
  assert.equal(removed.result.status, 'unregistered');
  assert.equal(removed.result.session, 'desktop');
  assert.equal(existsSync(record), false);
  assert.equal(existsSync(join(desktop.profileDir, '.heluo-iam-cli-target.json')), false);
  assert.equal(existsSync(command.commandPath), false, 'uninstalling the desktop app removes the launcher it owns');
  assert.equal(read(rc), '# user config\n');
});

test('registration can be published before PATH exposure without rewriting the target afterwards', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const rc = join(f.home, '.bashrc');
  writeFileSync(rc, '# user config\n');
  const prepared = prepareCliRegistration(desktop);
  assert.equal(prepared.status, 'prepared');
  assert.equal(read(rc), '# user config\n', 'publishing registration does not edit startup files');
  const recordPath = join(f.registry, 'desktop.json');
  const targetPath = join(desktop.profileDir, '.heluo-iam-cli-target.json');
  const published = read(recordPath);
  assert.equal(read(targetPath), published);
  assert.equal(cliRegistrationCurrent(desktop), true);

  const exposed = exposeCliRegistration(desktop);
  assert.equal(exposed.status, 'registered');
  assert.equal(read(recordPath), published, 'PATH exposure leaves the registration copy untouched');
  assert.equal(read(targetPath), published, 'PATH exposure leaves the local target untouched');
  assert.match(read(rc), /Heluo Forge CLI/u);
  assert.equal(cliRegistrationCurrent(desktop), true);

  rmSync(exposed.commandPath);
  assert.equal(cliRegistrationCurrent(desktop), false, 'a missing launcher binary is not current');
  registerCli(desktop);
  assert.equal(cliRegistrationCurrent(desktop), true);

  const ownerPath = join(f.registry, 'launcher.json');
  rmSync(ownerPath);
  assert.equal(cliRegistrationCurrent(desktop), false, 'a missing launcher ownership record is not current');
  registerCli(desktop);

  rmSync(targetPath);
  assert.equal(cliRegistrationCurrent(desktop), false, 'a missing local target is not current');
  registerCli(desktop);
  writeFileSync(recordPath, published.replace(/"installId":"[^"]+"/u, '"installId":"aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"'));
  assert.equal(cliRegistrationCurrent(desktop), false, 'different registration copies are not current');
  unregisterCli(desktop);
});

test('a login shell that already exports the command directory registers without editing startup files', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  // zsh whose .zshenv may redirect startup files: this installer manages no fragment there.
  writeFileSync(join(f.home, '.zshenv'), 'export ZDOTDIR="$HOME"\n');
  const env = { ...desktop.env, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' };
  assert.equal(registerCli({ ...desktop, env }).status, 'path-manual');
  assert.equal(existsSync(join(f.home, '.zshrc')), false, 'no startup file is written for a shell it cannot verify');
  const bin = join(f.home, '.local', 'bin');
  assert.equal(registerCli({ ...desktop, env, loginPath: `/usr/local/bin:${bin}` }).status, 'registered');
  assert.equal(registerCli({ ...desktop, env, loginPath: '/usr/local/bin:/opt/homebrew/bin' }).status, 'path-manual');
  // A login PATH is evidence only for the directory this layout owns, not for a lookalike.
  assert.equal(registerCli({ ...desktop, env, loginPath: `/usr/local/bin:${join(f.home, 'elsewhere')}` }).status, 'path-manual');
});

test('the environment the installer runs in counts only when the host verified it', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  // zsh + .zshenv: no startup file is managed, so only PATH evidence decides.
  writeFileSync(join(f.home, '.zshenv'), 'export ZDOTDIR="$HOME"\n');
  const bin = join(f.home, '.local', 'bin');
  // A desktop host hands over the resolved login environment; a terminal install is its own.
  const env = { ...desktop.env, SHELL: '/bin/zsh', PATH: `${bin}:/usr/bin:/bin` };
  assert.equal(registerCli({ ...desktop, env }).status, 'registered');
  // A host that could not verify the login shell leaves the GUI environment in place.
  assert.equal(registerCli({ ...desktop, env, loginPathVerified: false }).status, 'path-manual');
  // A named login PATH outranks whatever this process inherited.
  assert.equal(registerCli({ ...desktop, env, loginPath: '/usr/local/bin' }).status, 'path-manual');
});

test('registration repairs a missing or damaged owned entry and preserves a replacement file', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const { commandPath } = registerCli(desktop);
  rmSync(commandPath);
  registerCli(desktop);
  writeFileSync(commandPath, 'interrupted binary update');
  assert.equal(registerCli(desktop).status, 'registered');
  assert.deepEqual(readFileSync(commandPath), f.cli);
  const other = join(dirname(commandPath), 'unmanaged');
  writeFileSync(other, 'third party');
  renameSync(other, commandPath);
  assert.throws(() => registerCli(desktop), { code: 'IAM_CLI_TARGET_CONFLICT' });
  unregisterCli(desktop);
  assert.equal(read(commandPath), 'third party');
});

test('repair replaces a launcher with older binding, registration or management capabilities at the same package version', { skip: !posix }, async (t) => {
  for (const [capability, legacyValue] of [['bindingSchema', undefined], ['registrationSchema', 1], ['managedClientSecret', true]]) {
    await t.test(capability, (t) => {
      const f = fixture(t);
      const rebuilt = fixture(t, '0.1.0', 'current binding and managed writer');
      const desktop = f.profile('desktop');
      const { commandPath } = registerCli(desktop);
      const ownerPath = join(f.registry, 'launcher.json');
      const owner = JSON.parse(read(ownerPath));
      owner[capability] = legacyValue;
      writeFileSync(ownerPath, json(owner));

      assert.equal(registerCli({ ...desktop, assetsRoot: rebuilt.assetsRoot }).status, 'registered');
      assert.deepEqual(readFileSync(commandPath), rebuilt.cli);
      const repaired = JSON.parse(read(ownerPath));
      assert.equal(repaired.bindingSchema, 2);
      assert.equal(repaired.registrationSchema, 2);
      assert.equal(repaired.managedClientSecret, 1);
    });
  }
});

test('same-version repair upgrades the launcher account lookup and restores its ownership evidence', { skip: !posix }, (t) => {
  const initial = fixture(t);
  const rebuilt = fixture(t, '0.1.0', 'system account lookup');
  const desktop = initial.profile('desktop');
  const { commandPath } = registerCli(desktop);
  const ownerPath = join(initial.registry, 'launcher.json');
  const owner = JSON.parse(read(ownerPath));
  delete owner.accountHomeRevision;
  writeFileSync(ownerPath, json(owner));

  assert.equal(registerCli({ ...desktop, assetsRoot: rebuilt.assetsRoot }).status, 'registered');
  assert.deepEqual(readFileSync(commandPath), rebuilt.cli);
  assert.equal(JSON.parse(read(ownerPath)).accountHomeRevision, 1);

  // Releases before this field also rewrote the owner record on repair.
  const oldOwner = JSON.parse(read(ownerPath));
  delete oldOwner.accountHomeRevision;
  writeFileSync(ownerPath, json(oldOwner));
  assert.equal(registerCli({ ...desktop, assetsRoot: rebuilt.assetsRoot }).status, 'registered');
  assert.deepEqual(readFileSync(commandPath), rebuilt.cli);
});

test('same-version rebuilt launcher replaces the installed binary and resets current status', { skip: !posix }, (t) => {
  const initial = fixture(t, '0.1.0', 'initial launcher');
  const rebuilt = fixture(t, '0.1.0', 'rebuilt launcher');
  const desktop = initial.profile('desktop');
  const { commandPath } = registerCli(desktop);
  const ownerPath = join(initial.registry, 'launcher.json');
  assert.equal(cliRegistrationCurrent(desktop), true);
  assert.equal(cliRegistrationCurrent({ ...desktop, assetsRoot: rebuilt.assetsRoot }), false);
  assert.equal(registerCli({ ...desktop, assetsRoot: rebuilt.assetsRoot }).status, 'registered');
  assert.deepEqual(readFileSync(commandPath), rebuilt.cli);
  assert.equal(JSON.parse(read(ownerPath)).sha256, hash(rebuilt.cli));
  assert.equal(cliRegistrationCurrent({ ...desktop, assetsRoot: rebuilt.assetsRoot }), true);
});

test('unverified desktop login PATH still installs a working absolute command without claiming discovery', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const result = registerCli({ ...desktop, loginPathVerified: false });
  assert.equal(result.status, 'path-manual');
  assert.equal(execFileSync(result.commandPath, ['--version'], { encoding: 'utf8' }).trim(), 'heluo-forge cli/1');
  assert.match(read(join(f.home, '.bashrc')), /Heluo Forge CLI/u);
  assert.equal(registerCli(desktop).status, 'registered');
});

test('a platform without a shipped launcher is refused before anything is registered', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  // Windows ARM64 is such a platform: its native Node asks for win32-arm64.
  const other = 'win32-x64';
  const file = `installer/cli/${other}/heluo-forge.exe`;
  const manifest = json({ schema: 'heluo-employee-package/1', version: '0.1.0', packages: [{ role: 'enterprise', sha256: tgz }],
    cli: { protocol: 1, entrySha256: hash('// synthetic IAM CLI entry\n'), binaries: [{ target: other, file, sha256: 'c'.repeat(64) }] } });
  writeFileSync(join(f.assetsRoot, 'employee-manifest.json'), manifest);
  assert.throws(() => registerCli(desktop), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  assert.equal(existsSync(join(f.registry, 'desktop.json')), false);
});

test('a replacement failing the version check leaves the registered target and launcher usable', { skip: !posix }, (t) => {
  const f = fixture(t);
  const bad = fixture(t, '0.2.0', 'wrong protocol', 'incompatible cli/0');
  const desktop = f.profile('desktop');
  const { commandPath } = registerCli(desktop);
  const registration = read(join(f.registry, 'desktop.json'));
  assert.throws(() => registerCli({ ...desktop, assetsRoot: bad.assetsRoot }), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  assert.deepEqual(readFileSync(commandPath), f.cli);
  assert.equal(read(join(f.registry, 'desktop.json')), registration);
  assert.equal(registerCli(desktop).status, 'registered');
});

test('Linux launcher ownership does not follow the XDG data home of the calling installer', {
  skip: process.platform !== 'linux',
}, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const { commandPath } = registerCli(desktop);
  const otherDataHome = { ...desktop, env: { ...desktop.env, XDG_DATA_HOME: join(f.home, 'different-data') } };
  assert.equal(registerCli(otherDataHome).commandPath, commandPath);
  assert.equal(unregisterCli(otherDataHome), true);
  assert.equal(existsSync(commandPath), false);
});

test('the retired Web session is refused and its leftover registry file is neither used nor cleaned', { skip: !posix }, (t) => {
  const f = fixture(t);
  const retired = { ...f.profile('desktop'), session: 'web' };
  for (const action of [registerCli, beginCliUpdate, unregisterCli]) {
    assert.throws(() => action(retired), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' }, action.name);
  }
  assert.equal(existsSync(f.registry), false, 'a refused session writes nothing');

  // What the retired edition left behind stays as it is: uninstalling the desktop
  // app cleans its own registration and launcher, and now always does.
  const stale = json({ schema: 2, session: 'web', installId: 'retired-install', profileDir: join(f.home, 'retired', 'profiles', 'web'),
    profileRootIdentity: '0:0', node: process.execPath, entrySha256: tgz, installRecordSha256: tgz });
  mkdirSync(f.registry, { recursive: true });
  writeFileSync(join(f.registry, 'web.json'), stale);
  const desktop = f.profile('desktop');
  const { commandPath } = registerCli(desktop);
  assert.equal(registerCli(desktop).status, 'registered');
  assert.equal(unregisterCli(desktop), true);
  assert.equal(existsSync(commandPath), false, 'no other target keeps the launcher');
  assert.equal(existsSync(join(f.registry, 'desktop.json')), false);
  assert.equal(read(join(f.registry, 'web.json')), stale);
});

test('unregistering without a desktop registration leaves the shared launcher to the legacy install that owns it', { skip: !posix }, async (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const rc = join(f.home, '.bashrc');
  writeFileSync(rc, '# user config\n');
  // What a machine with only the retired Web edition looks like: its launcher, PATH
  // fragment and ownership record are in place, the registry holds a Web record alone.
  const { commandPath } = registerCli(desktop);
  const record = JSON.parse(read(join(f.registry, 'desktop.json')));
  rmSync(join(f.registry, 'desktop.json'));
  rmSync(join(desktop.profileDir, '.heluo-iam-cli-target.json'));
  const stale = json({ ...record, session: 'web', profileDir: join(f.home, 'retired', 'profiles', 'web') });
  writeFileSync(join(f.registry, 'web.json'), stale);
  const owner = read(join(f.registry, 'launcher.json'));

  assert.equal(unregisterCli(desktop), false, 'nothing is registered for the desktop app');
  const result = await runInit({ argv: ['--unregister-cli', '--profile', 'heluo-desktop', '--json'], home: f.home, env: f.env });
  assert.equal(result.code, 0, JSON.stringify(result.result));
  assert.equal(result.result.status, 'unregister-skipped');
  assert.equal(existsSync(commandPath), true, 'the launcher of the legacy registration stays');
  assert.equal(read(join(f.registry, 'launcher.json')), owner);
  assert.equal(read(join(f.registry, 'web.json')), stale);
  assert.equal(read(rc).split('# >>> Heluo Forge CLI >>>').length, 2, 'the PATH fragment stays');

  // Once the desktop app has registered, uninstalling it removes the launcher it owns.
  registerCli(desktop);
  assert.equal(unregisterCli(desktop), true);
  assert.equal(existsSync(commandPath), false);
  assert.equal(read(join(f.registry, 'web.json')), stale);
});

test('a blank or relative Unix home cannot register CLI files under the working directory', () => {
  for (const platform of ['darwin', 'linux']) {
    for (const home of ['', 'relative-home']) {
      assert.throws(() => cliLayout({}, home, platform), { code: 'IAM_CLI_TARGET_UNAVAILABLE' });
    }
  }
});

test('a process-only PATH entry is persisted for fresh bash and zsh terminals', { skip: !posix }, async (t) => {
  for (const [shell, startup] of [['bash', ['.profile', '.bashrc']], ['zsh', ['.zprofile', '.zshrc']]]) {
    const executable = `/bin/${shell}`;
    await t.test(shell, { skip: !existsSync(executable) }, (t) => {
      const f = fixture(t);
      const desktop = f.profile('desktop');
      const path = '/usr/bin:/bin';
      const env = { HOME: f.home, ZDOTDIR: f.home, SHELL: executable, PATH: path };
      const { status, commandPath } = registerCli({
        ...desktop, env: { ...env, PATH: `${path}:${join(f.home, '.local', 'bin')}` },
      });
      assert.equal(status, 'registered');
      for (const file of startup) {
        const shellArgs = shell === 'bash' ? ['--noprofile', '--norc'] : ['-f'];
        const found = execFileSync(executable, [...shellArgs, '-c', '. "$1"; command -v heluo-forge', 'fixture', join(f.home, file)], {
          env, encoding: 'utf8',
        });
        assert.equal(found.trim(), commandPath);
      }
      unregisterCli(desktop);
      for (const file of startup) assert.equal(read(join(f.home, file)), '');
    });
  }
});

test('desktop CLI registration uses the account shell when SHELL is missing', { skip: !posix }, async (t) => {
  for (const [shell, files] of [['bash', ['.profile', '.bashrc']], ['zsh', ['.zprofile', '.zshrc']]]) {
    const executable = `/bin/${shell}`;
    await t.test(shell, { skip: !existsSync(executable) }, (t) => {
      const f = fixture(t);
      const desktop = f.profile('desktop');
      const env = { HOME: f.home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', DSH_HOME: desktop.env.DSH_HOME };
      const info = t.mock.method(os, 'userInfo', () => ({ shell: executable }));
      syncBuiltinESMExports();
      let outcome;
      try {
        outcome = registerCli({ ...desktop, env });
      } finally {
        info.mock.restore();
        syncBuiltinESMExports();
      }

      assert.equal(outcome.status, 'registered');
      const startup = files.map((file) => join(f.home, file));
      const owner = JSON.parse(read(join(f.registry, 'launcher.json')));
      assert.deepEqual(owner.shellFiles, startup);
      const options = shell === 'bash' ? ['--noprofile', '--norc'] : ['-f'];
      for (const file of startup) {
        const found = execFileSync(executable, [...options, '-c', '. "$1"; command -v heluo-forge; heluo-forge --version', 'fixture', file], {
          env, encoding: 'utf8',
        });
        assert.equal(found.trim(), `${outcome.commandPath}\nheluo-forge cli/1`);
      }
      unregisterCli({ ...desktop, env });
      assert.equal(existsSync(outcome.commandPath), false);
      for (const file of startup) assert.equal(read(file), '');
    });
  }
});

test('empty startup PATH never searches the current directory and old managed fragments can be repaired and removed', { skip: !posix }, async (t) => {
  const previousFragment = '\n# >>> Heluo Forge CLI >>>\ncase ":$PATH:" in\n  *":$HOME/.local/bin:"*) ;;\n  *) export PATH="$PATH:$HOME/.local/bin" ;;\nesac\n# <<< Heluo Forge CLI <<<\n';
  for (const [shell, startup] of [['bash', '.bashrc'], ['zsh', '.zshrc']]) {
    const executable = `/bin/${shell}`;
    await t.test(shell, { skip: !existsSync(executable) }, (t) => {
      const f = fixture(t);
      const desktop = f.profile('desktop');
      const file = join(f.home, startup);
      const env = { ...desktop.env, HOME: f.home, ZDOTDIR: f.home, SHELL: executable };
      const shellArgs = shell === 'bash' ? ['--noprofile', '--norc'] : ['-f'];
      const before = '# personal settings\n';
      const cwd = join(f.home, 'working directory');
      mkdirSync(cwd);
      writeFileSync(join(cwd, 'heluo-forge'), '#!/bin/sh\nprintf "wrong tool\\n"\n', { mode: 0o755 });

      const { commandPath } = registerCli({ ...desktop, env });
      // Simulate an existing installation before it upgrades or repairs.
      writeFileSync(file, before + previousFragment);
      assert.equal(registerCli({ ...desktop, env }).status, 'registered');
      for (const init of ['PATH=', 'set -u; unset PATH']) {
        const found = execFileSync(executable, [...shellArgs, '-c', `${init}; . "$1"; command -v heluo-forge; heluo-forge --version`, 'fixture', file], {
          cwd, env, encoding: 'utf8',
        });
        assert.equal(found.trim(), `${commandPath}\nheluo-forge cli/1`);
      }
      assert.equal((read(file).match(/>>> Heluo Forge CLI >>>/gu) ?? []).length, 1);
      // Last uninstall must also recognize the old block without a preceding repair.
      writeFileSync(file, before + previousFragment);
      unregisterCli({ ...desktop, env });
      assert.equal(read(file), before);
      assert.equal(existsSync(commandPath), false);
    });
  }
});

test('a fresh zsh using a user startup directory needs manual PATH without executing its startup files', { skip: !posix || !existsSync('/bin/zsh') }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const ZDOTDIR = join(f.home, '.config', 'zsh');
  const started = join(f.home, 'shell-started');
  mkdirSync(ZDOTDIR, { recursive: true });
  writeFileSync(join(f.home, '.zshenv'), 'ZDOTDIR="$HOME/.config/zsh"\n: > "$HOME/shell-started"\n');
  const env = { ...desktop.env, HOME: f.home, SHELL: '/bin/zsh', TERM: 'dumb' };
  const { status, commandPath } = registerCli({ ...desktop, env });
  assert.equal(status, 'path-manual');
  assert.equal(existsSync(started), false, 'installer must not source the startup file itself');
  assert.equal(existsSync(commandPath), true, 'the absolute entry remains usable');
  assert.equal(existsSync(join(f.registry, 'desktop.json')), true);
  for (const root of [f.home, ZDOTDIR]) {
    assert.equal(existsSync(join(root, '.zprofile')), false);
    assert.equal(existsSync(join(root, '.zshrc')), false);
  }
  const shell = spawnSync('/bin/zsh', ['-ilc', 'command -v heluo-forge'], { env, timeout: 5000, encoding: 'utf8' });
  assert.ifError(shell.error);
  assert.equal(existsSync(started), true, 'only the separate test shell ran the isolated startup file');
  assert.notEqual(shell.stdout.trim(), commandPath, 'fresh shell did not discover the product command');
});

test('late zsh login configuration requires manual PATH without editing startup files', { skip: !posix || !existsSync('/bin/zsh') }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const login = join(f.home, '.zlogin');
  const settings = 'export PATH=/usr/bin:/bin\n';
  writeFileSync(login, settings);
  const env = { ...desktop.env, HOME: f.home, ZDOTDIR: f.home, SHELL: '/bin/zsh', TERM: 'dumb' };
  const { status, commandPath } = registerCli({ ...desktop, env });
  const shell = spawnSync('/bin/zsh', ['-ilc', 'command -v heluo-forge'], { env, timeout: 5000, encoding: 'utf8' });
  assert.ifError(shell.error);
  assert.equal(shell.status, 1);
  assert.equal(shell.stdout.trim(), '');
  assert.equal(status, 'path-manual');
  assert.equal(existsSync(commandPath), true);
  assert.equal(read(login), settings);
  assert.equal(existsSync(join(f.home, '.zprofile')), false);
  assert.equal(existsSync(join(f.home, '.zshrc')), false);
});

test('last unregister leaves user symlinks untouched and still removes owned state', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const { commandPath } = registerCli(desktop);
  const dotfile = join(f.home, '.bashrc');
  const userFile = join(f.home, 'user-bashrc');
  const userCommand = join(f.home, 'user-command');
  writeFileSync(userFile, '# user owns this configuration\n');
  writeFileSync(userCommand, f.cli);
  rmSync(dotfile);
  rmSync(commandPath);
  symlinkSync(userFile, dotfile);
  symlinkSync(userCommand, commandPath);
  unregisterCli(desktop);
  assert.equal(lstatSync(dotfile).isSymbolicLink(), true);
  assert.equal(lstatSync(commandPath).isSymbolicLink(), true);
  assert.equal(read(userFile), '# user owns this configuration\n');
  assert.deepEqual(readFileSync(userCommand), f.cli);
  assert.equal(read(join(f.home, '.profile')), '', 'product block in the other startup file was removed');
  assert.equal(existsSync(join(f.registry, 'launcher.json')), false);
  assert.equal(existsSync(join(f.registry, 'desktop.json')), false);
  assert.equal(existsSync(join(desktop.profileDir, '.heluo-iam-cli-target.json')), false);
});

test('repair cannot reuse the installId after either registration copy is lost or altered', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const registry = join(f.registry, 'desktop.json');
  const target = join(desktop.profileDir, '.heluo-iam-cli-target.json');
  registerCli(desktop);
  for (const change of [() => rmSync(target), () => rmSync(registry), () => writeFileSync(target, `${read(target)}\n`)]) {
    const previousId = JSON.parse(read(registry)).installId;
    change();
    assert.equal(registerCli(desktop).status, 'registered');
    assert.equal(read(registry), read(target));
    assert.notEqual(JSON.parse(read(registry)).installId, previousId);
  }
});

test('another DSH home or a mismatched packaged binary cannot replace a working target', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  registerCli(desktop);
  const path = join(f.registry, 'desktop.json');
  const before = read(path);
  const other = f.profile('desktop', join(f.home, 'another'));
  assert.throws(() => beginCliUpdate(other), { code: 'IAM_CLI_TARGET_CONFLICT' });
  writeFileSync(f.binary, 'corrupt platform entry');
  assert.throws(() => registerCli(desktop), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  assert.equal(read(path), before);
});

test('repair and withdrawal accept aliases of the same physical DSH home', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const { commandPath } = registerCli(desktop);
  const registry = join(f.registry, 'desktop.json');
  const before = read(registry);
  const alias = join(f.home, 'dsh-home-alias');
  symlinkSync(desktop.env.DSH_HOME, alias, 'dir');
  const viaAlias = { ...desktop, profileDir: join(alias, 'profiles', 'heluo-desktop'), env: { ...desktop.env, DSH_HOME: alias } };
  assert.equal(registerCli(viaAlias).status, 'registered');
  assert.equal(read(registry), before, 'an equivalent spelling must not rotate a healthy registration');

  const marker = join(desktop.profileDir, '.heluo-iam-cli-target.json');
  const legacy = json({ ...JSON.parse(before), profileDir: viaAlias.profileDir });
  writeFileSync(registry, legacy);
  writeFileSync(marker, legacy);
  const physicalMarker = realpathSync(marker);
  const rename = fs.renameSync;
  const interrupted = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === physicalMarker) throw Object.assign(new Error('synthetic profile receipt publication failure'), { code: 'EACCES' });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => registerCli(viaAlias), { code: 'EACCES' });
    assert.equal(JSON.parse(read(registry)).profileDir, realpathSync(desktop.profileDir));
    assert.equal(read(marker), legacy);
  } finally {
    interrupted.mock.restore();
    syncBuiltinESMExports();
  }
  const interruptedRecord = read(registry);
  const other = f.profile('desktop', join(f.home, 'other-dsh'));
  rmSync(alias);
  symlinkSync(other.env.DSH_HOME, alias, 'dir');
  assert.throws(() => registerCli(viaAlias), { code: 'IAM_CLI_TARGET_CONFLICT' });
  assert.equal(registerCli(desktop).status, 'registered');
  assert.equal(JSON.parse(read(registry)).profileDir, realpathSync(desktop.profileDir));
  assert.equal(read(marker), read(registry));
  assert.notEqual(JSON.parse(read(registry)).installId, JSON.parse(legacy).installId);

  writeFileSync(registry, interruptedRecord);
  writeFileSync(marker, legacy);
  const release = beginCliUpdate(desktop);
  try {
    assert.equal(existsSync(registry), false);
    assert.equal(existsSync(marker), false);
  } finally { release(); }

  writeFileSync(registry, interruptedRecord);
  writeFileSync(marker, legacy);
  const remove = fs.rmSync;
  const denyRemoval = t.mock.method(fs, 'rmSync', (path, ...args) => {
    if (path === physicalMarker) throw Object.assign(new Error('synthetic profile receipt removal failure'), { code: 'EACCES' });
    return remove(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => unregisterCli(desktop), { code: 'EACCES' });
    assert.equal(read(registry), interruptedRecord);
    assert.equal(read(marker), legacy);
    assert.throws(() => registerCli(viaAlias), { code: 'IAM_CLI_TARGET_CONFLICT' });
  } finally {
    denyRemoval.mock.restore();
    syncBuiltinESMExports();
  }
  const rootPath = desktop.env.DSH_HOME;
  const recased = join(dirname(rootPath), '.DSH');
  if (existsSync(recased)) {
    const temporary = join(f.home, 'dsh-with-new-case');
    renameSync(rootPath, temporary);
    renameSync(temporary, recased);
    assert.throws(() => registerCli(viaAlias), { code: 'IAM_CLI_TARGET_CONFLICT' });
  }
  assert.equal(unregisterCli(desktop), true);
  assert.equal(existsSync(registry), false);
  assert.equal(existsSync(commandPath), false);
});

test('case variants share registration only if they name the same physical DSH home', { skip: !posix }, (t) => {
  const f = fixture(t);
  const original = f.profile('desktop', join(f.home, 'CapitalizedRoot'));
  const alternate = join(f.home, 'capitalizedroot');
  registerCli(original);
  const registry = join(f.registry, 'desktop.json');
  const before = read(registry);
  const sameRoot = existsSync(alternate);
  const request = f.profile('desktop', alternate);
  if (sameRoot) {
    const temporary = join(original.env.DSH_HOME, 'profiles-with-new-case');
    renameSync(join(original.env.DSH_HOME, 'profiles'), temporary);
    renameSync(temporary, join(original.env.DSH_HOME, 'Profiles'));
    assert.equal(registerCli(request).status, 'registered');
    assert.equal(read(registry), before);
    const release = beginCliUpdate(request);
    release();
    assert.equal(existsSync(registry), false);
    assert.equal(registerCli(original).status, 'registered');
    assert.equal(unregisterCli(request), true);
    assert.equal(existsSync(registry), false);
  } else {
    for (const action of [registerCli, beginCliUpdate, unregisterCli]) {
      assert.throws(() => action(request), { code: 'IAM_CLI_TARGET_CONFLICT' });
      assert.equal(read(registry), before);
    }
  }
});

test('repair and withdrawal cannot take over registration through a retargeted DSH home alias', { skip: !posix }, (t) => {
  const f = fixture(t);
  const original = f.profile('desktop');
  const replacement = f.profile('desktop', join(f.home, 'some-other-dsh'));
  const alias = join(f.home, 'active-dsh');
  symlinkSync(original.env.DSH_HOME, alias, 'dir');
  const viaAlias = { ...original, profileDir: join(alias, 'profiles', 'heluo-desktop'), env: { ...original.env, DSH_HOME: alias } };
  const { commandPath } = registerCli(viaAlias);
  const registry = join(f.registry, 'desktop.json');
  const marker = '.heluo-iam-cli-target.json';
  const before = read(registry);
  assert.equal(JSON.parse(before).profileDir, realpathSync(original.profileDir));
  assert.equal(read(join(original.profileDir, marker)), before);
  rmSync(alias);
  symlinkSync(replacement.env.DSH_HOME, alias, 'dir');
  for (const action of [registerCli, beginCliUpdate, unregisterCli]) {
    assert.throws(() => action(viaAlias), { code: 'IAM_CLI_TARGET_CONFLICT' }, action.name);
    assert.equal(read(registry), before);
    assert.equal(read(join(original.profileDir, marker)), before);
    assert.equal(existsSync(join(replacement.profileDir, marker)), false);
    assert.deepEqual(readFileSync(commandPath), f.cli);
  }
  const physicalRoot = original.env.DSH_HOME;
  const savedRoot = join(f.home, 'saved-original-root');
  renameSync(physicalRoot, savedRoot);
  cpSync(savedRoot, replacement.env.DSH_HOME, { recursive: true });
  symlinkSync(replacement.env.DSH_HOME, physicalRoot, 'dir');
  for (const action of [registerCli, beginCliUpdate, unregisterCli]) {
    assert.throws(() => action(replacement), { code: 'IAM_CLI_TARGET_CONFLICT' });
    assert.equal(read(registry), before);
  }
  rmSync(physicalRoot);
  renameSync(savedRoot, physicalRoot);
  assert.equal(unregisterCli(original), true);
  rmSync(join(replacement.profileDir, marker));
  assert.equal(registerCli(viaAlias).status, 'registered');
  assert.equal(read(join(replacement.profileDir, marker)), read(registry));
});

test('a replacement root cannot claim the registration retained after last withdrawal fails', { skip: !posix }, (t) => {
  const f = fixture(t);
  const rootPath = join(f.home, 'OriginalRoot');
  const original = f.profile('desktop', rootPath);
  const { commandPath } = registerCli(original);
  const registry = join(f.registry, 'desktop.json');
  const marker = join(original.profileDir, '.heluo-iam-cli-target.json');
  const before = read(registry);
  const remove = fs.rmSync;
  const interrupt = t.mock.method(fs, 'rmSync', (path, ...args) => {
    if (path === commandPath) throw Object.assign(new Error('synthetic launcher removal failure'), { code: 'EACCES' });
    return remove(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => unregisterCli(original), { code: 'EACCES' });
  } finally {
    interrupt.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(existsSync(marker), false);
  assert.equal(read(registry), before);

  const recased = join(f.home, 'originalroot');
  const replacementRoot = existsSync(recased) ? recased : rootPath;
  const savedRoot = join(f.home, 'saved-original-root');
  renameSync(rootPath, savedRoot);
  const replacement = f.profile('desktop', replacementRoot);
  for (const action of [registerCli, beginCliUpdate, unregisterCli]) {
    assert.throws(() => action(replacement), { code: 'IAM_CLI_TARGET_CONFLICT' });
    assert.equal(read(registry), before);
  }
  renameSync(replacementRoot, join(f.home, 'saved-replacement-root'));
  renameSync(savedRoot, replacementRoot);
  assert.equal(unregisterCli(original), true);
  assert.equal(existsSync(registry), false);
  assert.equal(existsSync(commandPath), false);
});

test('registration refuses a redirected profiles subdirectory under the registered home', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const profiles = dirname(desktop.profileDir);
  const moved = join(f.home, 'moved-profiles');
  renameSync(profiles, moved);
  symlinkSync(moved, profiles, 'dir');
  assert.throws(() => registerCli(desktop), { code: 'IAM_CLI_TARGET_CONFLICT' });
  assert.equal(existsSync(join(f.registry, 'desktop.json')), false);
  assert.equal(existsSync(join(desktop.profileDir, '.heluo-iam-cli-target.json')), false);
});

test('repair verifies both copies and recovers an interrupted legacy registration migration', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  registerCli(desktop);
  const registry = join(f.registry, 'desktop.json');
  const marker = join(desktop.profileDir, '.heluo-iam-cli-target.json');
  const issued = JSON.parse(read(registry));
  const legacy = json({ ...issued, schema: 1, profileRootIdentity: undefined });
  writeFileSync(registry, legacy);
  rmSync(marker);
  assert.throws(() => registerCli(desktop), { code: 'IAM_CLI_TARGET_CONFLICT' });
  assert.equal(read(registry), legacy);

  const alias = join(f.home, 'legacy-alias');
  symlinkSync(desktop.env.DSH_HOME, alias, 'dir');
  const ambiguous = json({ ...JSON.parse(legacy), profileDir: join(alias, 'profiles', 'heluo-desktop') });
  writeFileSync(registry, ambiguous);
  writeFileSync(marker, ambiguous);
  assert.throws(() => registerCli(desktop), { code: 'IAM_CLI_TARGET_CONFLICT' });
  assert.equal(read(registry), ambiguous);

  writeFileSync(registry, legacy);
  writeFileSync(marker, legacy);
  const physicalMarker = realpathSync.native(marker);
  const rename = fs.renameSync;
  const interrupt = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === physicalMarker) throw Object.assign(new Error('synthetic profile receipt publication failure'), { code: 'EACCES' });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => registerCli(desktop), { code: 'EACCES' });
    const pinned = JSON.parse(read(registry));
    assert.equal(pinned.profileRootIdentity, issued.profileRootIdentity);
    assert.equal(pinned.installId, issued.installId);
    assert.equal(read(marker), legacy);
  } finally {
    interrupt.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(registerCli(desktop).status, 'registered');
  const migrated = JSON.parse(read(registry));
  assert.equal(migrated.schema, 2);
  assert.equal(migrated.profileRootIdentity, issued.profileRootIdentity);
  assert.notEqual(migrated.installId, issued.installId);
  assert.equal(read(marker), read(registry));
});

for (const repair of [false, true]) {
  test(`legacy CLI ${repair ? 'repair' : 'uninstall'} remains available after a failed Host activation`, { skip: !posix }, async (t) => {
    const f = fixture(t);
    const desktop = f.profile('desktop');
    const { commandPath } = registerCli(desktop);
    const registry = join(f.registry, 'desktop.json');
    const issued = JSON.parse(read(registry));
    const marker = join(issued.profileDir, '.heluo-iam-cli-target.json');
    const activation = join(issued.profileDir, '.heluo-iam-cli-binding.json');
    const legacy = json({ ...issued, schema: 1, profileRootIdentity: undefined });
    writeFileSync(registry, legacy);
    writeFileSync(marker, legacy);
    writeFileSync(activation, json({ bindingId: 'e31a066c-7494-4103-8783-d59725b52320' }));

    const rename = fs.renameSync;
    const interrupt = t.mock.method(fs, 'renameSync', (from, to) => {
      if (to === activation) throw Object.assign(new Error('synthetic activation publication failure'), { code: 'EACCES' });
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      assert.equal(prepareCliBinding({ name: 'heluo-desktop', dir: issued.profileDir, overlayPaths: [] }, { desktop: true }), null);
    } finally {
      interrupt.mock.restore();
      syncBuiltinESMExports();
    }
    const legacyMarker = existsSync(marker) ? read(marker) : null;
    const retainedActivation = existsSync(activation);

    if (repair) {
      assert.equal(registerCli(desktop).status, 'registered');
      assert.equal(JSON.parse(read(registry)).schema, 2);
      assert.equal(read(marker), read(registry));
    } else {
      const outcome = await runInit({ argv: ['--unregister-cli', '--profile', 'heluo-desktop', '--json'], env: desktop.env, home: f.home });
      assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
      assert.equal(outcome.result.status, 'unregistered');
      for (const path of [registry, marker, commandPath]) assert.equal(existsSync(path), false);
    }
    assert.equal(legacyMarker, legacy);
    assert.equal(retainedActivation, false);
  });
}

test('unchanged desktop repair does not contend with an auth result commit', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  registerCli(desktop);
  const desktopRecord = join(f.registry, 'desktop.json');
  const before = read(desktopRecord);
  const lock = join(f.registry, '.registry.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, `${process.pid}-abcdef`), '');

  assert.equal(registerCli(desktop).status, 'registered');
  assert.equal(read(desktopRecord), before);
});

test('unchanged repair reclaims a registry lock left by an exited launcher', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  registerCli(desktop);
  const registration = join(f.registry, 'desktop.json');
  const before = read(registration);
  const exited = spawnSync(process.execPath, ['-e', '']);
  assert.equal(exited.status, 0);
  assert.throws(() => process.kill(exited.pid, 0), { code: 'ESRCH' });
  const lock = join(f.registry, '.registry.lock');
  mkdirSync(lock);
  writeFileSync(join(lock, `${exited.pid}-0123456789abcdef`), '');

  assert.equal(registerCli(desktop).status, 'registered');
  assert.equal(existsSync(lock), false);
  assert.equal(read(registration), before);
});

test('failed ownership publication never exposes an unowned launcher', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const { commandPath } = cliLayout(f.env, f.home);
  const ownerPath = join(f.registry, 'launcher.json');
  const original = fs.writeFileSync;
  const restore = t.mock.method(fs, 'writeFileSync', (path, ...args) => {
    if (typeof path === 'string' && path.startsWith(ownerPath + '.')) {
      throw Object.assign(new Error('synthetic launcher ownership write failure'), { code: 'EACCES' });
    }
    return original(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => registerCli(desktop), { code: 'EACCES' });
  } finally {
    restore.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(unregisterCli({ ...desktop, expectedNode: desktop.node }), true);
  assert.equal(existsSync(commandPath), false);
  assert.equal(existsSync(join(f.registry, 'desktop.json')), false);
  assert.equal(registerCli(desktop).status, 'registered');
  assert.deepEqual(readFileSync(commandPath), f.cli);
});

test('replacement ownership survives interruption on either side of promotion', { skip: !posix }, async (t) => {
  for (const promoted of [false, true]) await t.test(promoted ? 'after promotion' : 'before promotion', (t) => {
    const f = fixture(t);
    const upgraded = fixture(t, '0.2.0', 'replacement');
    const desktop = f.profile('desktop');
    const { commandPath } = registerCli(desktop);
    const ownerPath = join(f.registry, 'launcher.json');
    const rename = fs.renameSync;
    const restore = t.mock.method(fs, 'renameSync', (from, to) => {
      if (promoted ? to === ownerPath && readFileSync(commandPath).equals(upgraded.cli) : to === commandPath) {
        throw Object.assign(new Error('synthetic launcher promotion interruption'), { code: 'EACCES' });
      }
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      assert.throws(() => registerCli({ ...desktop, assetsRoot: upgraded.assetsRoot }), { code: 'EACCES' });
    } finally {
      restore.mock.restore();
      syncBuiltinESMExports();
    }
    assert.deepEqual(readFileSync(commandPath), promoted ? upgraded.cli : f.cli);
    const recorded = JSON.parse(read(ownerPath));
    assert.equal(recorded.sha256, hash(f.cli));
    assert.equal(recorded.pending.sha256, hash(upgraded.cli));
    if (promoted) {
      assert.equal(registerCli(desktop).status, 'registered');
      assert.deepEqual(readFileSync(commandPath), upgraded.cli);
    }
    assert.equal(unregisterCli(desktop), true);
    assert.equal(existsSync(commandPath), false);
    assert.equal(existsSync(ownerPath), false);
  });
});

test('last unregister restores POSIX startup files after a failure saving PATH ownership', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const ownerPath = join(f.registry, 'launcher.json');
  const [login, interactive] = ['.profile', '.bashrc'].map((file) => join(f.home, file));
  const existing = '# existing configuration\n';
  for (const path of [login, interactive]) writeFileSync(path, existing);
  const write = fs.writeFileSync;
  let failures = 0;
  const restore = t.mock.method(fs, 'writeFileSync', (path, content, options) => {
    if (typeof path === 'string' && path.startsWith(ownerPath + '.')
        && JSON.parse(content).shellFiles.includes(interactive)) {
      failures += 1;
      throw Object.assign(new Error('synthetic failure recording interactive-shell ownership'), { code: 'EACCES' });
    }
    return write(path, content, options);
  });
  syncBuiltinESMExports();
  let status;
  try {
    try { status = registerCli(desktop).status; } catch (error) { assert.equal(error.code, 'EACCES'); }
  } finally {
    restore.mock.restore();
    syncBuiltinESMExports();
  }
  const configuredLogin = read(login);
  const configuredInteractive = read(interactive);
  assert.equal(unregisterCli(desktop), true);
  for (const path of [login, interactive]) assert.equal(read(path), existing);
  assert.equal(failures, 1);
  assert.equal(status, 'path-manual');
  assert.match(configuredLogin, /# >>> Heluo Forge CLI >>>/u);
  assert.equal(configuredInteractive, existing);
});

test('guarded last unregister can retry cleanup after removing the profile marker', { skip: !posix }, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  const startup = join(f.home, '.bashrc');
  writeFileSync(startup, '# existing configuration\n');
  registerCli(desktop);
  const request = { ...desktop, expectedNode: desktop.node };
  const write = fs.writeFileSync;
  const restore = t.mock.method(fs, 'writeFileSync', (path, ...args) => {
    if (typeof path === 'string' && path.startsWith(startup + '.')) {
      throw Object.assign(new Error('synthetic failure cleaning the startup file'), { code: 'EACCES' });
    }
    return write(path, ...args);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => unregisterCli(request), { code: 'EACCES' });
  } finally {
    restore.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(existsSync(join(desktop.profileDir, '.heluo-iam-cli-target.json')), false);
  assert.equal(unregisterCli(request), true);
  assert.equal(read(startup), '# existing configuration\n');
  assert.equal(existsSync(join(f.registry, 'launcher.json')), false);
  assert.equal(existsSync(join(f.registry, 'desktop.json')), false);
});

test('guarded uninstall does not claim a different desktop runtime was unregistered', { skip: !posix }, async (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop');
  registerCli(desktop);
  const path = join(f.registry, 'desktop.json');
  const before = read(path);
  const anotherNode = join(f.home, 'other Node');
  writeFileSync(anotherNode, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const result = await runInit({
    argv: ['--unregister-cli', '--profile', 'heluo-desktop', '--registration-node', anotherNode],
    env: f.env, home: f.home,
  });
  assert.equal(result.code, 0);
  assert.equal(result.result.status, 'unregister-skipped');
  assert.equal(read(path), before);
});

test('unregister rejects custom profiles and options belonging to installation', () => {
  for (const argv of [
    ['--unregister-cli', '--profile', 'uat'],
    ['--unregister-cli', '--profile', 'web'],
    ['--unregister-cli', '--profile', 'desktop'],
    ['--unregister-cli', '--profile', 'web', '--release', 'assets'],
    ['--unregister-cli', '--profile', 'heluo-desktop', '--registration-node', './node'],
  ]) assert.throws(() => parseArgs(argv), { code: 'BAD_ARGUMENT' });
});

test('Windows launcher and Path use a sibling of the default credential root', () => {
  const localAppData = 'C:\\Fixture Home\\AppData\\Local';
  const expected = {
    root: `${localAppData}\\HeluoForge\\cli`,
    bin: `${localAppData}\\HeluoForge-CLI\\bin`,
    commandPath: `${localAppData}\\HeluoForge-CLI\\bin\\heluo-forge.exe`,
  };
  for (const key of ['LOCALAPPDATA', 'LocalAppData', 'localappdata']) {
    assert.deepEqual(cliLayout({ [key]: localAppData }, '', 'win32'), expected);
  }
  assert.deepEqual(cliLayout({ localappdata: 'D:\\other', LOCALAPPDATA: localAppData }, '', 'win32'), expected);
  assert.throws(() => cliLayout({ localappdata: '\\not-fully-qualified' }, '', 'win32'), { code: 'IAM_CLI_TARGET_UNAVAILABLE' });
});

test('Windows CI registers and restores the actual user Path', {
  skip: process.platform !== 'win32' || process.env.GITHUB_ACTIONS !== 'true',
}, async (t) => {
  const f = fixture(t);
  // Use the runner's PowerShell 7 for the fixture's registry snapshots and cleanup.
  // Registration exercises the Windows adapter, including Add-Type.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !['LOCALAPPDATA', 'SYSTEMROOT'].includes(name.toUpperCase())));
  const desktop = { ...f.profile('desktop'), env: { ...env, localappdata: f.home, systemroot: process.env.SystemRoot } };
  const runRegistryScript = (script, extraEnv) => {
    const prelude = "$ErrorActionPreference = 'Stop'\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\n";
    const encoded = Buffer.from(prelude + script, 'utf16le').toString('base64');
    return execFileSync('pwsh.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      env: { ...process.env, ...extraEnv },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 60_000,
    }).trim();
  };
  const readUserEnvironment = (name) => JSON.parse(runRegistryScript(`
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
    if ($null -eq $key) { Write-Output '{}'; exit }
    try {
      $name = $env:FORGE_CLI_TEST_ENV_NAME
      $value = $key.GetValue($name, $null, 'DoNotExpandEnvironmentNames')
      if ($null -eq $value) { Write-Output '{}'; exit }
      @{ value = $value; kind = $key.GetValueKind($name).ToString() } | ConvertTo-Json -Compress
    } finally { $key.Dispose() }
  `, { FORGE_CLI_TEST_ENV_NAME: name }));
  const writeUserEnvironment = (name, { value, kind }) => runRegistryScript(`
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try {
      $name = $env:FORGE_CLI_TEST_ENV_NAME
      if ($env:FORGE_CLI_TEST_ENV_KIND) { $key.SetValue($name, [string]$env:FORGE_CLI_TEST_ENV_VALUE, $env:FORGE_CLI_TEST_ENV_KIND) }
      else { $key.DeleteValue($name, $false) }
    } finally { $key.Dispose() }
  `, {
    FORGE_CLI_TEST_ENV_NAME: name,
    FORGE_CLI_TEST_ENV_VALUE: value ?? '',
    FORGE_CLI_TEST_ENV_KIND: kind ?? '',
  });
  const userPath = () => readUserEnvironment('Path');
  const setUserPath = (entry) => writeUserEnvironment('Path', entry);
  const freshEnv = () => {
    const Path = runRegistryScript(`
      $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
      $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
      try { "$machine;$($key.GetValue('Path', ''))" } finally { $key.Dispose() }
    `);
    return { ...Object.fromEntries(Object.entries(desktop.env).filter(([name]) => name.toUpperCase() !== 'PATH')), Path };
  };
  const original = userPath();
  const before = original.value ?? '';
  const variable = 'HELUO_CLI_TEST_TOOLS_DIRECTORY';
  const oldVariable = readUserEnvironment(variable);
  try {
    const prepared = prepareCliRegistration(desktop);
    assert.equal(prepared.status, 'prepared');
    assert.equal(userPath().value ?? '', before);
    const publishing = exposeStartupPath(desktop);
    assert.equal(existsSync(join(f.registry, '.desktop.lock')), true);
    assert.equal(existsSync(join(f.registry, '.launcher.lock')), true);
    const result = await publishing;
    assert.equal(existsSync(join(f.registry, '.desktop.lock')), false);
    assert.equal(existsSync(join(f.registry, '.launcher.lock')), false);
    assert.equal(result.status, 'registered');
    const after = userPath().value;
    assert.equal(after.split(';').at(-1), join(f.home, 'HeluoForge-CLI', 'bin'));
    assert.equal(after.split(';').slice(0, -1).join(';'), before, 'existing user entries and order are preserved');
    assert.equal(execFileSync('heluo-forge', ['--version'], { env: freshEnv(), encoding: 'utf8' }).trim(), 'heluo-forge cli/2 (schema=1..2)');
    registerCli(desktop);
    assert.equal((await exposeStartupPath(desktop)).status, 'registered');
    assert.equal(userPath().value, after, 'retry does not duplicate the new directory');
    unregisterCli(desktop);
    assert.equal(userPath().value ?? '', before);
    assert.equal(spawnSync('heluo-forge', ['--version'], { env: freshEnv() }).error?.code, 'ENOENT');

    // The installer may inherit PATH from an older process, but a fresh terminal
    // will see a conflicting command in the persisted user Path.
    const other = join(f.home, 'third-party tools');
    mkdirSync(other);
    writeFileSync(join(other, 'heluo-forge.cmd'), '@echo other tool\r\n');
    const shadowedPath = [before, other].filter(Boolean).join(';');
    setUserPath({ value: shadowedPath, kind: original.kind ?? 'ExpandString' });
    assert.equal(execFileSync(process.env.ComSpec, ['/d', '/c', 'heluo-forge'], { cwd: f.home, env: freshEnv(), encoding: 'utf8' }).trim(), 'other tool');
    assert.equal(registerCli(desktop).status, 'path-manual');
    assert.equal((await exposeStartupPath(desktop)).status, 'path-manual');
    assert.equal(userPath().value, shadowedPath, 'a conflicting path must be preserved byte for byte');
    assert.equal(execFileSync(result.commandPath, ['--version'], { encoding: 'utf8' }).trim(), 'heluo-forge cli/2 (schema=1..2)');
    writeUserEnvironment(variable, { value: other, kind: 'String' });
    const expandedConflict = [before, `%${variable}%`].filter(Boolean).join(';');
    setUserPath({ value: expandedConflict, kind: 'ExpandString' });
    const staleEnv = { ...desktop.env, [variable]: join(f.home, 'old location') };
    assert.equal(registerCli({ ...desktop, env: staleEnv }).status, 'path-manual');
    assert.equal(userPath().value, expandedConflict, 'the current registry variable must take priority over the old process value');
    const oldEnv = freshEnv();
    setUserPath(original);
    assert.equal(registerCli({ ...desktop, env: oldEnv }).status, 'registered', 'the removed conflict can only affect older terminals');
    unregisterCli(desktop);
    assert.equal(userPath().value ?? '', before);

    const fallbackEnv = { ...desktop.env, HELUO_CLI_PATH_TEST_FALLBACK: '1' };
    const fallbackDesktop = { ...desktop, env: fallbackEnv };
    assert.equal(registerCli(fallbackDesktop).status, 'registered', 'registration falls back when native compilation is unavailable');
    assert.equal((await exposeStartupPath(fallbackDesktop)).status, 'registered');
    assert.equal(userPath().value.split(';').at(-1), join(f.home, 'HeluoForge-CLI', 'bin'));
    assert.equal(unregisterCli(fallbackDesktop), true);
    assert.equal(userPath().value ?? '', before);

    const conflictPath = [before, `%${variable}%`].filter(Boolean).join(';');
    setUserPath({ value: conflictPath, kind: 'ExpandString' });
    const staleFallback = { ...fallbackEnv, [variable]: join(f.home, 'old location') };
    assert.equal(registerCli({ ...desktop, env: staleFallback }).status, 'path-manual');
    assert.equal(userPath().value, conflictPath, 'the fallback resolves variables from the persisted registry');
    setUserPath(original);
  } finally {
    try { unregisterCli(desktop); } finally {
      try { setUserPath(original); } finally {
        writeUserEnvironment(variable, oldVariable);
      }
    }
  }
  assert.deepEqual(userPath(), original, 'cleanup restores the raw user Path value and registry kind');
  assert.deepEqual(readUserEnvironment(variable), oldVariable, 'cleanup restores the fixture variable');
});

test('Windows guarded uninstall cleans a Desktop registration interrupted during Path publication', {
  skip: process.platform !== 'win32',
}, (t) => {
  const f = fixture(t);
  const desktop = f.profile('desktop', join(f.home, 'custom DSH home'));
  const fakePath = join(f.home, 'user-Path.fixture');
  const helper = new URL('../scripts/lib/cli-registration.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { writeFileSync, readFileSync } from 'node:fs';
    const { helper, desktop, fakePath } = JSON.parse(readFileSync(0, 'utf8'));
    const { registerCli } = await import(helper);
    registerCli({ ...desktop, editPath: (bin, _env, action) => {
      if (action === 'probe') return 'missing';
      if (action !== 'add') throw new Error('unexpected Path operation');
      writeFileSync(fakePath, bin);
      process.exit(70);
    } });
  `], { input: JSON.stringify({ helper, desktop, fakePath }), encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 70, child.stderr);
  const { bin, commandPath } = cliLayout(f.env, f.home);
  assert.equal(existsSync(commandPath), true);
  assert.equal(read(fakePath), bin);
  const guardedRequest = {
    ...desktop, profileDir: join(f.env.DSH_HOME, 'profiles', 'heluo-desktop'), env: f.env, expectedNode: desktop.node,
  };
  assert.throws(() => unregisterCli({ ...guardedRequest, editPath: () => null }), { code: 'IAM_CLI_PATH_UPDATE_FAILED' });
  assert.equal(existsSync(join(desktop.profileDir, '.heluo-iam-cli-target.json')), false);
  assert.equal(read(fakePath), bin);
  const removed = unregisterCli({
    ...guardedRequest,
    editPath: (directory, _env, action) => {
      assert.equal(directory, read(fakePath));
      assert.equal(action, 'remove');
      writeFileSync(fakePath, '');
      return 'changed';
    },
  });
  assert.equal(removed, true);
  assert.equal(read(fakePath), '');
  assert.equal(existsSync(commandPath), false);
  assert.equal(existsSync(join(f.registry, 'launcher.json')), false);
  assert.equal(existsSync(join(f.registry, 'desktop.json')), false);
  assert.equal(existsSync(join(desktop.profileDir, '.heluo-iam-cli-target.json')), false);
});

test('Windows last uninstall retries a temporary file lock on its launcher', {
  skip: process.platform !== 'win32',
}, async (t) => {
  for (const operation of ['readFileSync', 'rmSync']) await t.test(operation, (t) => {
    const f = fixture(t);
    const desktop = { ...f.profile('desktop'), editPath: () => 'present' };
    const { commandPath } = registerCli(desktop);
    const original = fs[operation];
    let attempts = 0;
    const transientLock = t.mock.method(fs, operation, (file, ...args) => {
      if (file === commandPath && ++attempts === 1) {
        throw Object.assign(new Error('temporary sharing violation'), { code: 'EPERM' });
      }
      return original(file, ...args);
    });
    syncBuiltinESMExports();
    try {
      assert.equal(unregisterCli(desktop), true);
      assert.ok(attempts >= 2);
      assert.equal(existsSync(commandPath), false);
      assert.equal(existsSync(join(f.registry, 'desktop.json')), false);
    } finally {
      transientLock.mock.restore();
      syncBuiltinESMExports();
    }
  });
});

test('Windows launcher promotion retries a temporary file lock', {
  skip: process.platform !== 'win32',
}, (t) => {
  const f = fixture(t);
  // The Windows fixture builds the same launcher source; differing linker flags yield new bytes without changing --version.
  const upgraded = fixture(t, '0.2.0', 'replacement', 'heluo-forge cli/1', ['-ldflags=-s -w']);
  const desktop = { ...f.profile('desktop'), editPath: () => 'present' };
  const { commandPath } = registerCli(desktop);
  const rename = fs.renameSync;
  let attempts = 0;
  const lock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === commandPath && ++attempts <= 2) {
      throw Object.assign(new Error('temporary sharing violation'), { code: 'EPERM' });
    }
    return rename(from, to);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(registerCli({ ...desktop, assetsRoot: upgraded.assetsRoot }).status, 'registered');
    assert.equal(attempts, 3);
    assert.deepEqual(readFileSync(commandPath), upgraded.cli);
  } finally {
    lock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(unregisterCli(desktop), true);
});

test('Windows launcher owns only its recorded Path segment and recovers an interrupted update', {
  skip: process.platform !== 'win32',
}, (t) => {
  const f = fixture(t);
  const bin = join(f.home, 'HeluoForge-CLI', 'bin');
  const legacyBin = join(f.registry, 'bin');
  const ownerFile = join(f.registry, 'launcher.json');
  // In-memory CurrentUser Path adapter: no access to the real registry.
  const path = ['%SystemRoot%\\System32'];
  const updates = [];
  const editPath = (directory, _env, action) => {
    assert.equal(directory, bin);
    const found = path.lastIndexOf(directory);
    updates.push(action);
    if (action === 'probe') return found < 0 ? 'missing' : 'exact';
    if (action === 'add') { path.push(directory); return 'changed'; }
    if (found < 0) return 'absent';
    path.splice(found, 1);
    return 'changed';
  };
  const desktop = { ...f.profile('desktop'), editPath };
  const result = registerCli(desktop);
  assert.equal(result.status, 'registered');
  assert.equal(result.commandPath, join(bin, 'heluo-forge.exe'));
  assert.deepEqual(path, ['%SystemRoot%\\System32', bin]);
  const owner = JSON.parse(read(ownerFile));
  assert.equal(owner.windowsPathOwned, true);
  writeFileSync(ownerFile, json({ ...owner, windowsPathOwned: false, windowsPathPending: true }));
  assert.equal(registerCli(desktop).status, 'registered');
  assert.equal(JSON.parse(read(ownerFile)).windowsPathOwned, true);
  assert.deepEqual(updates, ['probe', 'add', 'probe'], 'repair must not add a duplicate segment');
  unregisterCli(desktop);
  assert.deepEqual(path, ['%SystemRoot%\\System32']);
  assert.equal(existsSync(result.commandPath), false);

  path.push(bin);
  writeFileSync(ownerFile, json({ ...owner, windowsPathBin: legacyBin }));
  assert.equal(registerCli(desktop).status, 'registered');
  assert.equal(JSON.parse(read(ownerFile)).windowsPathOwned, false);
  unregisterCli(desktop);
  assert.deepEqual(path, ['%SystemRoot%\\System32', bin], 'old ownership does not authorize removing a pre-existing new Path segment');

  const redirected = join(f.home, 'redirected-appdata');
  const credentialRoot = join(redirected, 'HeluoForge');
  mkdirSync(credentialRoot, { recursive: true });
  symlinkSync(credentialRoot, join(redirected, 'HeluoForge-CLI'), 'junction');
  assert.throws(() => registerCli({ ...desktop, env: { ...desktop.env, LOCALAPPDATA: redirected } }), { code: 'IAM_CLI_TARGET_CONFLICT' });
  assert.equal(existsSync(join(credentialRoot, 'bin')), false, 'the private bin cannot be redirected into the credential root');
});

// A published lock names a process number, and whoever holds that number now.
// These run on every platform: the real lookup once, the decisions through an injected one.
function leaseWorld(t) {
  const home = mkdtempSync(join(tmpdir(), 'forge-cli-lease-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = process.platform === 'win32' ? { LOCALAPPDATA: home } : {};
  const profileDir = join(home, '.dsh', 'profiles', 'heluo-desktop');
  mkdirSync(profileDir, { recursive: true });
  const lock = join(cliLayout(env, home).root, '.desktop.lock');
  return {
    lock,
    lease: (options = {}) => beginCliUpdate({ session: 'desktop', profileDir, env, home, ...options }),
    /** Publish the session lock naming `pid`, as if it had been taken `ageMs` ago; answers when. */
    publish: (pid, ageMs = 0) => {
      mkdirSync(lock, { recursive: true });
      const entry = join(lock, `${pid}-${randomUUID()}`);
      writeFileSync(entry, '');
      const at = new Date(Date.now() - ageMs);
      utimesSync(entry, at, at);
      return statSync(entry).mtimeMs;
    },
  };
}

test('Windows start times keep their instant on the way from .NET ticks to the epoch', () => {
  // The same instants, as .NET counts them from the year 1 and as Unix time counts from 1970.
  assert.equal(epochMsOfTicks('621355968000000000'), Date.UTC(1970, 0, 1));
  assert.equal(epochMsOfTicks('630822816000000000'), Date.UTC(2000, 0, 1));
  assert.equal(epochMsOfTicks('639324576000000000'), Date.UTC(2026, 11, 10));
  assert.equal(epochMsOfTicks('621355968000009999'), Date.UTC(1970, 0, 1), 'ticks under a millisecond are dropped');
});

test('a registration lock stays with its live owner and says who holds it', (t) => {
  const w = leaseWorld(t);
  const release = w.lease();
  try {
    assert.throws(() => w.lease(), (error) => {
      assert.equal(error.code, 'IAM_CLI_REGISTRATION_BUSY');
      // The record names the lock and its owner by number and time, never a path.
      assert.deepEqual(Object.keys(error.details).sort(), ['createdAt', 'lock', 'note', 'pid', 'startedAt', 'state']);
      assert.equal(error.details.lock, '.desktop.lock');
      assert.equal(error.details.state, 'held');
      assert.equal(error.details.pid, process.pid);
      assert.equal(Number.isFinite(error.details.startedAt), true, 'the start time comes from the operating system');
      assert.ok(error.details.startedAt <= error.details.createdAt);
      assert.match(error.details.note, /\.desktop\.lock/u);
      assert.ok(error.details.note.includes(String(process.pid)));
      return true;
    });
  } finally {
    release();
  }
  assert.equal(existsSync(w.lock), false);
});

test('a registration lock is reclaimed when its process number now belongs to a process that started after the lock', async (t) => {
  const w = leaseWorld(t);
  // Windows hands process numbers out again at once: the lock names a number
  // whose process is long gone, and an unrelated process answers to it now.
  const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => bystander.kill());
  await once(bystander, 'spawn');
  w.publish(bystander.pid, 3_600_000);
  const release = w.lease();
  assert.deepEqual(readdirSync(w.lock).map((entry) => entry.split('-')[0]), [String(process.pid)], 'the lock is this process\'s now');
  release();
  assert.equal(existsSync(w.lock), false);
  assert.doesNotThrow(() => process.kill(bystander.pid, 0), 'the process that inherited the number is left alone');
});

test('a registration lock is kept unless the start time proves the process number was handed out again', (t) => {
  const w = leaseWorld(t);
  const createdAt = w.publish(process.pid, 60_000);
  // Unreadable, older than the lock, too close to call, or later than now: no process started
  // in the future, so that is no reading at all. Whoever holds the number keeps the lock.
  for (const [startedAt, why] of [[null, 'unreadable'], [createdAt - 60_000, 'older'],
    [createdAt + 1_500, 'within two seconds of the lock'], [Date.now() + 60_000, 'later than now']]) {
    assert.throws(() => w.lease({ startedAt: () => startedAt }), { code: 'IAM_CLI_REGISTRATION_BUSY' }, why);
  }
  const release = w.lease({ startedAt: () => createdAt + 2_001 });
  release();
  assert.equal(existsSync(w.lock), false);
});

test('verifyLauncher accepts both legacy cli/1 and generation-2 cli/2 version outputs while rejecting invalid ones', { skip: !posix }, (t) => {
  for (const versionOutput of [
    'heluo-forge cli/1',
    'heluo-forge cli/2 (schema=1..2)',
    'heluo-forge cli/2 (0.3.2-alpha-9.5, schema=1..2)',
  ]) {
    const f = fixture(t, '0.3.2-alpha-9.5', versionOutput, versionOutput);
    const desktop = f.profile('desktop');
    const result = registerCli(desktop);
    assert.equal(result.status, 'registered', versionOutput);
    assert.equal(execFileSync(result.commandPath, ['--version'], { encoding: 'utf8' }).trim(), versionOutput);
    assert.equal(unregisterCli(desktop), true);
  }
  for (const badOutput of ['heluo-forge cli/3 (schema=1..3)', 'heluo-forge cli/2\nextra-line', 'wrong-binary 1.0.0']) {
    const f = fixture(t, '0.3.2-alpha-9.5', badOutput, badOutput);
    const desktop = f.profile('desktop');
    assert.throws(() => registerCli(desktop), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' }, badOutput);
  }
});
