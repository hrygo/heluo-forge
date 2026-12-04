// Copied beside init-enterprise-plugin.mjs in the employee package. Node stdlib only.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync, chmodSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';

const TARGET_FILE = '.heluo-iam-cli-target.json';
const INSTALL_RECORD = '.heluo-enterprise-install.json';
const ENTRY = ['node_modules', '@heluo', 'forge-enterprise', 'node_modules', '@heluo', 'forge-iam', 'bin', 'heluo-forge.mjs'];
const PROFILE_NAMES = Object.freeze({ web: 'web', desktop: 'heluo-desktop' });
const SHA256 = /^[0-9a-f]{64}$/u;
const MARK_START = '# >>> Heluo Forge CLI >>>';
const MARK_END = '# <<< Heluo Forge CLI <<<';
const PATH_FRAGMENT = `${MARK_START}\ncase ":$PATH:" in\n  *":$HOME/.local/bin:"*) ;;\n  *) export PATH="$PATH:$HOME/.local/bin" ;;\nesac\n${MARK_END}\n`;
const PATH_FRAGMENT_BLOCK = `\n${PATH_FRAGMENT}`;

function fail(code) {
  throw Object.assign(new Error(code), { code });
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (record) => `${JSON.stringify(record)}\n`;
const equalPath = (a, b) => process.platform === 'win32'
  ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

function read(path) {
  try {
    if (!lstatSync(path).isFile()) fail('IAM_CLI_TARGET_INCOMPATIBLE');
    return readFileSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function objectOf(bytes) {
  try { return bytes === null ? null : JSON.parse(bytes); } catch { fail('IAM_CLI_TARGET_INCOMPATIBLE'); }
}

function publish(path, contents, mode = 0o600, expected = undefined) {
  const current = read(path);
  if (current?.equals(Buffer.from(contents))) return;
  if (expected !== undefined && !(current === null || expected === null ? current === expected : current.equals(expected))) {
    fail('IAM_CLI_TARGET_CONFLICT');
  }
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function layout(env, home) {
  let root;
  if (process.platform === 'darwin') root = join(home, 'Library', 'Application Support', 'HeluoForge', 'cli');
  else if (process.platform === 'win32' && isAbsolute(env.LOCALAPPDATA ?? '')) root = join(env.LOCALAPPDATA, 'HeluoForge', 'cli');
  else if (process.platform === 'linux') root = join(home, '.local', 'share', 'heluo-forge', 'cli');
  else fail('IAM_CLI_TARGET_UNAVAILABLE');
  const bin = process.platform === 'win32' ? join(root, 'bin') : join(home, '.local', 'bin');
  return { root, bin, commandPath: join(bin, process.platform === 'win32' ? 'heluo-forge.exe' : 'heluo-forge') };
}

function processExists(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code !== 'ESRCH'; }
}

// A stale owner can be reclaimed after an interruption. Unlinking that exact owner first
// means only one contender may remove its directory. Fresh or ambiguous locks stay in place.
function acquire(root, name) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lock = join(root, `.${name}.lock`);
  const stage = `${lock}.${randomUUID()}`;
  mkdirSync(stage, { mode: 0o700 });
  try {
    writeFileSync(join(stage, `${process.pid}-${randomUUID()}`), '', { flag: 'wx', mode: 0o600 });
    try {
      renameSync(stage, lock);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error?.code)) throw error;
      try {
        const entries = readdirSync(lock);
        const stale = entries.length === 1 ? /^(\d+)-[0-9a-f-]+$/u.exec(entries[0]) : null;
        if (stale === null || processExists(Number(stale[1]))) fail('IAM_CLI_REGISTRATION_BUSY');
        unlinkSync(join(lock, entries[0]));
        rmdirSync(lock);
        renameSync(stage, lock);
      } catch { fail('IAM_CLI_REGISTRATION_BUSY'); }
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return () => {
    renameSync(lock, stage);
    rmSync(stage, { recursive: true, force: true });
  };
}

function withRegistry(root, action) {
  const release = acquire(root, 'registry');
  try { return action(); } finally { release(); }
}

function assertSession({ session, profileDir }) {
  if (!Object.hasOwn(PROFILE_NAMES, session) || !isAbsolute(profileDir)
      || basename(profileDir) !== PROFILE_NAMES[session] || basename(dirname(profileDir)) !== 'profiles') {
    fail('IAM_CLI_TARGET_INCOMPATIBLE');
  }
}

function registrationPath(root, session) { return join(root, `${session}.json`); }

function assertSameProfile(current, profileDir, session) {
  if (current !== null && (current.schema !== 1 || current.session !== session || typeof current.profileDir !== 'string'
      || !equalPath(current.profileDir, profileDir))) fail('IAM_CLI_TARGET_CONFLICT');
}

function withdraw(root, session, profileDir) {
  const path = registrationPath(root, session);
  const target = join(profileDir, TARGET_FILE);
  const current = objectOf(read(path));
  assertSameProfile(current, profileDir, session);
  const local = objectOf(read(target));
  assertSameProfile(local, profileDir, session);
  if (current !== null) rmSync(path);
  if (local !== null) rmSync(target);
}

/** Withdraw only the selected target before profile writes. The returned lease spans the install. */
export function beginCliUpdate({ session, profileDir, env, home = homedir() }) {
  assertSession({ session, profileDir });
  const { root } = layout(env, home);
  const release = acquire(root, session);
  try {
    withRegistry(root, () => withdraw(root, session, profileDir));
    return release;
  } catch (error) {
    release();
    throw error;
  }
}

function cliAsset({ assetsRoot, expectedTarballSha256 }) {
  const manifestBytes = read(join(assetsRoot, 'employee-manifest.json'));
  const manifest = objectOf(manifestBytes);
  const sums = read(join(assetsRoot, 'SHA256SUMS'))?.toString('utf8').split(/\r?\n/u) ?? [];
  const target = `${process.platform}-${process.arch}`;
  const file = `installer/cli/${target}/${process.platform === 'win32' ? 'heluo-forge.exe' : 'heluo-forge'}`;
  const matches = Array.isArray(manifest?.cli?.binaries) ? manifest.cli.binaries.filter((binary) => binary?.target === target) : [];
  const [asset] = matches;
  if (manifest?.schema !== 'heluo-employee-package/1' || manifest.cli?.protocol !== 1 || !SHA256.test(manifest.cli.entrySha256)
      || !sums.includes(`${digest(manifestBytes)}  employee-manifest.json`)
      || !manifest.packages?.some((pkg) => pkg?.role === 'enterprise' && pkg.sha256 === expectedTarballSha256)
      || matches.length !== 1 || asset.file !== file || !SHA256.test(asset.sha256) || !sums.includes(`${asset.sha256}  ${file}`)) {
    fail('IAM_CLI_TARGET_INCOMPATIBLE');
  }
  const bytes = read(join(assetsRoot, ...file.split('/')));
  if (bytes === null || digest(bytes) !== asset.sha256) fail('IAM_CLI_TARGET_INCOMPATIBLE');
  return { bytes, sha256: asset.sha256, version: manifest.version, entrySha256: manifest.cli.entrySha256 };
}

function versionParts(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?$/u.exec(version ?? '');
  if (!match) fail('IAM_CLI_TARGET_INCOMPATIBLE');
  return { numbers: match.slice(1, 4).map(Number), pre: match[4]?.split('.') };
}

function compareVersion(incoming, current) {
  const a = versionParts(incoming);
  const b = versionParts(current);
  for (const [i, value] of a.numbers.entries()) if (value !== b.numbers[i]) return value - b.numbers[i];
  if (a.pre === undefined || b.pre === undefined) return Number(a.pre === undefined) - Number(b.pre === undefined);
  for (const [i, value] of a.pre.entries()) {
    const other = b.pre[i];
    if (other === undefined) return 1;
    if (value === other) continue;
    const numeric = /^\d+$/u.test(value);
    const otherNumeric = /^\d+$/u.test(other);
    if (numeric && otherNumeric) return Number(value) - Number(other);
    if (numeric !== otherNumeric) return numeric ? -1 : 1;
    return value < other ? -1 : 1;
  }
  return a.pre.length - b.pre.length;
}

function canExecute(path) {
  try { accessSync(path, constants.X_OK); return lstatSync(realpathSync(path)).isFile(); } catch { return false; }
}

function verifyLauncher(path) {
  if (process.platform !== 'win32' && !canExecute(path)) chmodSync(path, 0o755);
  try {
    const version = execFileSync(path, ['--version'], { windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
    if (version.equals(Buffer.from('heluo-forge cli/1\n'))) return;
  } catch {
    // A staged file that cannot run must stay out of the shared command path.
  }
  fail('IAM_CLI_TARGET_INCOMPATIBLE');
}

function replaceLauncher(path, bytes) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp${process.platform === 'win32' ? '.exe' : ''}`;
  try {
    writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o755 });
    verifyLauncher(temporary);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function fileID(path) {
  const { dev, ino } = lstatSync(path, { bigint: true });
  return ino === 0n ? null : `${dev}:${ino}`;
}

function pathState(env, bin, commandPath) {
  const path = Object.entries(env).find(([key]) => key.toUpperCase() === 'PATH')?.[1] ?? '';
  for (const directory of path.split(delimiter).filter(Boolean)) {
    if (equalPath(directory, bin)) return 'managed';
    const names = process.platform === 'win32'
      ? ['heluo-forge.exe', 'heluo-forge.com', 'heluo-forge.cmd', 'heluo-forge.bat'] : [basename(commandPath)];
    if (names.some((name) => canExecute(join(directory, name)))) return 'conflict';
  }
  return 'missing';
}

function shellFiles(env, home) {
  switch (basename(env.SHELL ?? '')) {
    case 'zsh': {
      const root = isAbsolute(env.ZDOTDIR ?? '') ? env.ZDOTDIR : home;
      return [join(root, '.zprofile'), join(root, '.zshrc')];
    }
    case 'bash': {
      const logon = ['.bash_profile', '.bash_login', '.profile'].map((name) => join(home, name));
      return [logon.find((path) => {
        try { lstatSync(path); return true; } catch (error) { if (error?.code === 'ENOENT') return false; throw error; }
      }) ?? logon[2], join(home, '.bashrc')];
    }
    default: return [];
  }
}

function editShellFile(path, remove) {
  const original = read(path);
  const contents = original?.toString('utf8') ?? '';
  // Leave symlinked, encoded, and edited fragments under their existing owner.
  if (original !== null && !original.equals(Buffer.from(contents))) return false;
  if (contents.includes(PATH_FRAGMENT_BLOCK)) {
    if (remove) publish(path, contents.replace(PATH_FRAGMENT_BLOCK, ''), lstatSync(path).mode & 0o777, original);
    return true;
  }
  if (remove || contents.includes(MARK_START) || contents.includes(MARK_END)) return false;
  publish(path, contents + PATH_FRAGMENT_BLOCK, original === null ? 0o600 : lstatSync(path).mode & 0o777, original);
  return true;
}

// Use the raw user registry value so existing expandable segments and their order survive.
// Broadcast the change so Explorer can pass the updated environment to new processes.
const WINDOWS_PATH = `
$ErrorActionPreference = 'Stop'
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  $raw = $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $present = $null -ne $raw
  $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
  if ($present) { $kind = $key.GetValueKind('Path') }
  if ($kind -notin @('String','ExpandString')) { throw 'Unexpected Path type' }
  $parts = @()
  if ($present) { $parts = @(([string]$raw).Split(';')) }
  $bin = $env:HELUO_CLI_PATH_BIN
  $exact = $parts -contains $bin
  $effective = @($parts | Where-Object { [Environment]::ExpandEnvironmentVariables($_.Trim('"')).TrimEnd('\\') -ieq $bin.TrimEnd('\\') }).Length -gt 0
  if ($env:HELUO_CLI_PATH_OPERATION -eq 'probe') {
    if ($exact) { Write-Output 'exact' }
    elseif ($effective) { Write-Output 'present' }
    else { Write-Output 'missing' }
    exit
  }
  if ($env:HELUO_CLI_PATH_OPERATION -eq 'add' -and $effective) { Write-Output 'present'; exit }
  if ($env:HELUO_CLI_PATH_OPERATION -eq 'remove' -and -not $exact) { Write-Output 'absent'; exit }
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HeluoCliEnvironment {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr w, string text, uint flags, uint timeout, out UIntPtr result);
}
'@
  if ($env:HELUO_CLI_PATH_OPERATION -eq 'add') { $parts += $bin }
  else {
    $index = $parts.Length - 1
    while ($index -ge 0 -and $parts[$index] -cne $bin) { $index-- }
    if ($index -lt 0) { Write-Output 'absent'; exit }
    $parts = @(for ($i = 0; $i -lt $parts.Length; $i++) { if ($i -ne $index) { $parts[$i] } })
  }
  $key.SetValue('Path', ($parts -join ';'), $kind)
  $result = [UIntPtr]::Zero
  [void][HeluoCliEnvironment]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 1000, [ref]$result)
  Write-Output 'changed'
} finally { $key.Dispose() }
`;

function editWindowsPath(bin, env, operation) {
  if (!isAbsolute(env.SystemRoot ?? '')) return null;
  const powershell = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return execFileSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_PATH, 'utf16le').toString('base64')], {
    env: { ...env, HELUO_CLI_PATH_BIN: bin, HELUO_CLI_PATH_OPERATION: operation },
    windowsHide: true, timeout: 15000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function exposeCommand({ env, home, bin, commandPath, owner, saveOwner }) {
  const current = pathState(env, bin, commandPath);
  if (current === 'conflict') return false;
  if (process.platform === 'win32') {
    try {
      const probe = editWindowsPath(bin, env, 'probe');
      if (probe === 'exact' || probe === 'present') {
        if (owner.windowsPathPending) owner.windowsPathOwned ||= probe === 'exact';
        owner.windowsPathPending = false;
        return true;
      }
      if (probe !== 'missing') return false;
      owner.windowsPathPending = true;
      saveOwner();
      const result = editWindowsPath(bin, env, 'add');
      if (result === 'changed') owner.windowsPathOwned = true;
      owner.windowsPathPending = false;
      return result === 'changed' || result === 'present';
    } catch { return false; } // Managed registry policy or a missing PowerShell.
  }
  // An inherited PATH can be local to the installer process.
  let files;
  try { files = shellFiles(env, home); } catch { return false; }
  const changed = files.map((path) => {
    try {
      if (!editShellFile(path, false)) return false;
      if (!owner.shellFiles.includes(path)) owner.shellFiles.push(path);
      return true;
    } catch { return false; } // Unwritable or managed startup files need manual PATH setup.
  });
  return changed.length > 0 && changed.every(Boolean);
}

function checkedNode(node) {
  if (typeof node !== 'string' || !isAbsolute(node) || !canExecute(node)) fail('IAM_CLI_TARGET_UNAVAILABLE');
  return realpathSync(node);
}

/** Publish a target only after the employee manifest and installed entry match the install record. */
export function registerCli({ assetsRoot, node, session, profileDir, expectedTarballSha256, env, home = homedir(), leaseHeld = false }) {
  assertSession({ session, profileDir });
  const { root, bin, commandPath } = layout(env, home);
  const release = leaseHeld ? () => {} : acquire(root, session);
  try {
    const asset = cliAsset({ assetsRoot, expectedTarballSha256 });
    const runtime = checkedNode(node);
    const entry = read(join(profileDir, ...ENTRY));
    const installed = read(join(profileDir, INSTALL_RECORD));
    const install = objectOf(installed);
    if (entry === null || digest(entry) !== asset.entrySha256 || install?.schema !== 1
        || install.package !== '@heluo/forge-enterprise' || install.tarballSha256 !== expectedTarballSha256
        || !SHA256.test(install.installedTreeSha256)) fail('IAM_CLI_TARGET_INCOMPATIBLE');
    return withRegistry(root, () => {
      const path = registrationPath(root, session);
      const targetFile = join(profileDir, TARGET_FILE);
      const current = objectOf(read(path));
      assertSameProfile(current, profileDir, session);
      const local = objectOf(read(targetFile));
      assertSameProfile(local, profileDir, session);
      const ownerPath = join(root, 'launcher.json');
      const previous = objectOf(read(ownerPath));
      if (previous !== null && (previous.schema !== 1 || !SHA256.test(previous.sha256) || !Array.isArray(previous.shellFiles))) {
        fail('IAM_CLI_TARGET_INCOMPATIBLE');
      }
      const bytes = read(commandPath);
      const installedHash = bytes === null ? null : digest(bytes);
      const order = previous === null ? 1 : compareVersion(asset.version, previous.version);
      const ownedFile = bytes !== null && typeof previous?.fileID === 'string' && fileID(commandPath) === previous.fileID;
      if (installedHash !== null && installedHash !== previous?.sha256 && installedHash !== asset.sha256 && !ownedFile) {
        fail('IAM_CLI_TARGET_CONFLICT');
      }
      if (order < 0 && installedHash !== null && installedHash !== previous.sha256) fail('IAM_CLI_TARGET_INCOMPATIBLE');
      const retained = installedHash === previous?.sha256 && order <= 0;
      if (!retained && installedHash !== asset.sha256) {
        replaceLauncher(commandPath, asset.bytes);
      } else verifyLauncher(commandPath);
      const owner = {
        schema: 1, sha256: retained ? installedHash : asset.sha256, version: retained ? previous.version : asset.version,
        fileID: fileID(commandPath), windowsPathOwned: previous?.windowsPathOwned === true,
        windowsPathPending: previous?.windowsPathPending === true, shellFiles: previous?.shellFiles ?? [],
      };
      const saveOwner = () => publish(ownerPath, json(owner));
      saveOwner();
      const onPath = exposeCommand({ env, home, bin, commandPath, owner, saveOwner });
      saveOwner();
      const registration = {
        schema: 1, session, profileDir, node: runtime, entrySha256: asset.entrySha256, installRecordSha256: digest(installed),
      };
      // Reuse an existing generation on idempotent repair, including when only the binary was missing.
      const previousTarget = current ?? local;
      const unchanged = previousTarget !== null && Object.entries(registration).every(([key, value]) => previousTarget[key] === value);
      registration.installId = unchanged && typeof previousTarget.installId === 'string' ? previousTarget.installId : randomUUID();
      const contents = json(registration);
      publish(targetFile, contents);
      publish(path, contents);
      return { status: onPath ? 'registered' : 'path-manual', session, commandPath };
    });
  } finally { release(); }
}

/** Remove only this installation's registration and clean shared owned files after the last target. */
export function unregisterCli({ session, profileDir, env, home = homedir(), expectedNode }) {
  assertSession({ session, profileDir });
  const { root, bin, commandPath } = layout(env, home);
  const release = acquire(root, session);
  try {
    return withRegistry(root, () => {
      if (expectedNode !== undefined) {
        const current = objectOf(read(registrationPath(root, session)));
        if (typeof current?.node !== 'string' || !equalPath(current.node, checkedNode(expectedNode))) return;
        profileDir = current.profileDir;
        assertSession({ session, profileDir });
      }
      withdraw(root, session, profileDir);
      if (Object.keys(PROFILE_NAMES).some((name) => read(registrationPath(root, name)) !== null)) return;
      const ownerPath = join(root, 'launcher.json');
      const owner = objectOf(read(ownerPath));
      if (owner?.schema !== 1 || !SHA256.test(owner.sha256) || !Array.isArray(owner.shellFiles)) return;
      const bytes = read(commandPath);
      if (bytes !== null && digest(bytes) === owner.sha256) rmSync(commandPath);
      if ((owner.windowsPathOwned || owner.windowsPathPending) && editWindowsPath(bin, env, 'remove') === null) fail('IAM_CLI_PATH_UPDATE_FAILED');
      for (const file of owner.shellFiles) {
        if (read(file) !== null) editShellFile(file, true);
      }
      rmSync(ownerPath);
    });
  } finally { release(); }
}
