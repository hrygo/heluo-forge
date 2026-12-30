// Copied beside init-enterprise-plugin.mjs in the employee package. Node stdlib only.
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync, chmodSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmdirSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve, win32 } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const TARGET_FILE = '.heluo-iam-cli-target.json';
const INSTALL_RECORD = '.heluo-enterprise-install.json';
const ENTRY = ['node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs'];
// 本机 Web 版已退役（issue #826）：命令行登记只服务桌面会话，登记文件固定为 desktop.json。
const SESSION = 'desktop';
const PROFILE_NAME = 'heluo-desktop';
const REGISTRATION_SCHEMA = 2;
const MANAGED_CLIENT_SECRET_PROTOCOL = 1;
const ACCOUNT_HOME_REVISION = 1;
const SHA256 = /^[0-9a-f]{64}$/u;
const DIRECTORY_ID = /^\d+:\d+$/u;
const MARK_START = '# >>> Heluo Forge CLI >>>';
const MARK_END = '# <<< Heluo Forge CLI <<<';
const PATH_FRAGMENT_BLOCK = `\n${MARK_START}\ncase ":\${PATH-}:" in\n  *":$HOME/.local/bin:"*) ;;\n  *) export PATH="\${PATH:+$PATH:}$HOME/.local/bin" ;;\nesac\n${MARK_END}\n`;
const LEGACY_PATH_FRAGMENT_BLOCK = `\n${MARK_START}\ncase ":$PATH:" in\n  *":$HOME/.local/bin:"*) ;;\n  *) export PATH="$PATH:$HOME/.local/bin" ;;\nesac\n${MARK_END}\n`;
const ZSH_STARTUP = ['.zprofile', '.zshrc'];
const BASH_LOGIN = ['.bash_profile', '.bash_login', '.profile'];
const STARTUP_FILES = new Set([...ZSH_STARTUP, ...BASH_LOGIN, '.bashrc']);
const START_TOLERANCE_MS = 2_000;
// .NET counts 100 ns from the year 1: 1970-01-01 is 621355968000000000 of them.
const TICKS_PER_MS = 10_000n;
const TICKS_BEFORE_EPOCH = 621_355_968_000_000_000n;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// A count, so that no locale can reshape what the system answers. The system's
// own process table answers first; it refuses processes it may not open, and the
// CIM table speaks for those.
const STARTED_AT = `
$started = $null
try { $started = (Get-Process -Id $env:HELUO_CLI_PID -ErrorAction Stop).StartTime.ToUniversalTime().Ticks } catch {}
if (-not $started) {
  $process = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $env:HELUO_CLI_PID)
  if ($process) { $started = $process.CreationDate.ToUniversalTime().Ticks }
}
if ($started) { $started }
`;

function fail(code, details) {
  throw Object.assign(new Error(code), { code, ...(details === undefined ? {} : { details }) });
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (record) => `${JSON.stringify(record)}\n`;
const equalPath = (a, b) => process.platform === 'win32'
  ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

function statIfPresent(path, options) {
  try { return lstatSync(path, options); } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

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

function windowsEnv(env, name) {
  // Match Node's ordering when passing a plain object to a Windows child process.
  const key = Object.keys(env).sort().find((key) => key.toUpperCase() === name);
  return key === undefined ? '' : env[key] ?? '';
}

const isFullyQualifiedWindowsPath = (path) => win32.isAbsolute(path) && win32.parse(path).root.length > 1;

/** .NET ticks, 100 ns counted from the year 1, as milliseconds since the epoch. */
export function epochMsOfTicks(ticks) {
  return Number((BigInt(ticks) - TICKS_BEFORE_EPOCH) / TICKS_PER_MS);
}

export function cliLayout(env, home, platform = process.platform) {
  if (platform === 'win32') {
    const localAppData = windowsEnv(env, 'LOCALAPPDATA');
    if (!isFullyQualifiedWindowsPath(localAppData)) fail('IAM_CLI_TARGET_UNAVAILABLE');
    const root = win32.join(localAppData, 'HeluoForge', 'cli');
    // Keep the executable outside the policy-protected default credential root.
    const bin = win32.join(localAppData, 'HeluoForge-CLI', 'bin');
    return { root, bin, commandPath: win32.join(bin, 'heluo-forge.exe') };
  }
  if (!isAbsolute(home)) fail('IAM_CLI_TARGET_UNAVAILABLE');
  let root;
  if (platform === 'darwin') root = join(home, 'Library', 'Application Support', 'HeluoForge', 'cli');
  else if (platform === 'linux') root = join(home, '.local', 'share', 'heluo-forge', 'cli');
  else fail('IAM_CLI_TARGET_UNAVAILABLE');
  const bin = join(home, '.local', 'bin');
  return { root, bin, commandPath: join(bin, 'heluo-forge') };
}

function processExists(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error?.code !== 'ESRCH'; }
}

/**
 * When the process holding a process number started, in milliseconds since the
 * epoch; null when the operating system cannot be asked. A number alone names
 * whoever holds it now, and Windows hands numbers out again at once.
 */
function processStartedAt(pid) {
  const id = String(pid);
  try {
    if (process.platform === 'win32') {
      const systemRoot = windowsEnv(process.env, 'SYSTEMROOT');
      if (!/^\d{1,10}$/u.test(id) || !isFullyQualifiedWindowsPath(systemRoot)) return null;
      const ticks = execFileSync(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(STARTED_AT, 'utf16le').toString('base64')], {
          env: { ...process.env, HELUO_CLI_PID: id }, windowsHide: true, timeout: 15_000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
      return /^\d{1,19}$/u.test(ticks) ? epochMsOfTicks(ticks) : null;
    }
    const started = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', id], {
      encoding: 'utf8', env: { LC_ALL: 'C', ...(process.env.TZ === undefined ? {} : { TZ: process.env.TZ }) },
      timeout: 5_000, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const match = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/u.exec(started);
    const month = match === null ? -1 : MONTHS.indexOf(match[1]);
    if (month < 0) return null;
    return new Date(Number(match[6]), month, Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5])).getTime();
  } catch {
    return null;
  }
}

/**
 * What the single entry of a published lock says about its owner. The owner is
 * live only while the process holding its number started no later than the
 * lock: a later process was given the number after the owner was gone. An
 * unreadable start time keeps the lock where it is, and so does one later than
 * now: no process started in the future, so that is no reading at all.
 */
function lockOwner(lock, entry, startedAt) {
  const owner = /^(\d+)-[0-9a-f-]+$/u.exec(entry);
  if (owner === null) return { state: 'unrecognized' };
  const pid = Number(owner[1]);
  if (!processExists(pid)) return { state: 'exited', pid };
  const started = startedAt(pid);
  const createdAt = lstatSync(join(lock, entry)).mtimeMs;
  const read = typeof started === 'number' && started <= Date.now() + START_TOLERANCE_MS;
  return {
    state: read && started > createdAt + START_TOLERANCE_MS ? 'reused' : 'held',
    pid, startedAt: read ? started : null, createdAt,
  };
}

/** The lock and its owner for a log: a name, a process number and times, never a path. */
function lockRecord(name, owner) {
  const when = (label, ms) => (Number.isFinite(ms) ? `，${label} ${new Date(ms).toISOString()}` : '');
  const { state, pid, startedAt, createdAt } = owner;
  return {
    lock: name,
    ...owner,
    note: `命令行登记锁 ${name}（${[state, pid === undefined ? '' : `属主进程 ${pid}`,
      when('启动于', startedAt), when('锁创建于', createdAt)].filter(Boolean).join('，')}）`,
  };
}

/** The published lock as it is now, for whoever could not take it. */
function lockStatus(lock, startedAt) {
  const name = basename(lock);
  let owner;
  try {
    const entries = readdirSync(lock);
    owner = entries.length === 1 ? lockOwner(lock, entries[0], startedAt) : { state: entries.length === 0 ? 'empty' : 'ambiguous' };
  } catch (error) {
    owner = { state: error?.code === 'ENOENT' ? 'absent' : 'unreadable' };
  }
  return lockRecord(name, owner);
}

// Unlinking the dead owner's exact entry lets only one contender remove the
// directory. A live owner or an ambiguous lock must stay in place.
function recoverAbandonedLock(lock, startedAt) {
  try {
    const entries = readdirSync(lock);
    const owner = entries.length === 1 ? lockOwner(lock, entries[0], startedAt) : null;
    if (owner?.state !== 'exited' && owner?.state !== 'reused') return false;
    unlinkSync(join(lock, entries[0]));
    rmdirSync(lock);
    return true;
  } catch (error) {
    if (['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error?.code)) return false;
    throw error;
  }
}

function acquire(root, name, startedAt = processStartedAt) {
  // Asking costs a system call on Windows, so each process number is asked once.
  const asked = new Map();
  const whenStarted = (pid) => {
    if (!asked.has(pid)) asked.set(pid, startedAt(pid));
    return asked.get(pid);
  };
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
      const busy = () => fail('IAM_CLI_REGISTRATION_BUSY', lockStatus(lock, whenStarted));
      try {
        if (!recoverAbandonedLock(lock, whenStarted)) busy();
        renameSync(stage, lock);
      } catch { busy(); }
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return () => {
    renameSync(lock, stage);
    rmSync(stage, { recursive: true, force: true });
  };
}

// The maintenance API is synchronous. The desktop's background PATH operation
// holds the same leases until the asynchronous registry command has finished.
function withRelease(release, action) {
  let result;
  try { result = action(); } finally {
    if (!(result instanceof Promise)) release();
  }
  return result instanceof Promise ? result.finally(release) : result;
}

function withLock(root, name, action, startedAt = processStartedAt) {
  return withRelease(acquire(root, name, startedAt), action);
}

function assertSession({ session, profileDir }) {
  if (session !== SESSION || !isAbsolute(profileDir)
      || basename(profileDir) !== PROFILE_NAME || basename(dirname(profileDir)) !== 'profiles') {
    fail('IAM_CLI_TARGET_INCOMPATIBLE');
  }
}

function registrationPath(root, session) { return join(root, `${session}.json`); }

function physicalProfilePath(profileDir) {
  const root = dirname(dirname(profileDir));
  if (statIfPresent(root) === null) return profileDir;
  const profiles = join(realpathSync.native(root), 'profiles');
  const physical = join(profiles, basename(profileDir));
  for (const path of [profiles, physical]) {
    const stat = statIfPresent(path);
    if (stat !== null && !stat.isDirectory()) fail('IAM_CLI_TARGET_CONFLICT');
  }
  return physical;
}

function registrationProfile(session, requestedDir) {
  const profileDir = physicalProfilePath(requestedDir);
  const root = statIfPresent(dirname(dirname(profileDir)), { bigint: true });
  if (root !== null && (!root.isDirectory() || root.ino === 0n)) fail('IAM_CLI_TARGET_CONFLICT');
  const profileRootIdentity = root === null ? undefined
    : `${BigInt.asUintN(64, root.dev)}:${BigInt.asUintN(64, root.ino)}`;
  return { schema: REGISTRATION_SCHEMA, session, profileDir, profileRootIdentity };
}

function sameInodeAfterRemount(record, { profileDir, profileRootIdentity }, hasLocalProof) {
  if (!hasLocalProof || record.schema !== REGISTRATION_SCHEMA || record.profileDir !== profileDir
      || typeof record.profileRootIdentity !== 'string' || typeof profileRootIdentity !== 'string'
      || !DIRECTORY_ID.test(record.profileRootIdentity) || !DIRECTORY_ID.test(profileRootIdentity)) {
    return false;
  }
  const [, recordedIno] = record.profileRootIdentity.split(':');
  const [, currentIno] = profileRootIdentity.split(':');
  return recordedIno === currentIno;
}

function isOrphanedRegistration(record, session) {
  if (record === null || record.session !== session || typeof record.profileDir !== 'string' || !isAbsolute(record.profileDir)) {
    return false;
  }
  // A registration whose recorded DSH_HOME root no longer exists on disk is
  // orphaned (for example after deleting an old DSH_HOME) and may be reclaimed.
  return statIfPresent(dirname(dirname(record.profileDir))) === null;
}

function assertSameProfile(record, { session, profileDir, profileRootIdentity }, hasLocalProof) {
  if (record === null) return false;
  if (record.session !== session || typeof record.profileDir !== 'string' || !isAbsolute(record.profileDir)) {
    fail('IAM_CLI_TARGET_CONFLICT');
  }
  if (record.schema === 1 && hasLocalProof && record.profileDir === profileDir) return false;
  if (record.schema === REGISTRATION_SCHEMA && typeof record.profileRootIdentity === 'string'
      && DIRECTORY_ID.test(record.profileRootIdentity)
      && (record.profileRootIdentity === profileRootIdentity
        || (profileRootIdentity === undefined && record.profileDir === profileDir))) return true;
  // Overlayfs, NFS, FUSE and encrypted-home mounts can assign a new st_dev on
  // reboot while keeping the same physical path, inode and matching local copy.
  if (sameInodeAfterRemount(record, { profileDir, profileRootIdentity }, hasLocalProof)) return false;
  fail('IAM_CLI_TARGET_CONFLICT');
}

function readOwnedRegistration(currentBytes, localBytes, profile, { force = false } = {}) {
  const current = objectOf(currentBytes);
  const local = objectOf(localBytes);
  if (force) return current;
  if (isOrphanedRegistration(current, profile.session)) {
    assertSameProfile(local, profile, true);
    return current;
  }
  const pinned = assertSameProfile(current, profile, localBytes !== null && currentBytes?.equals(localBytes));
  // An interrupted migration leaves the original generation at the already pinned root.
  const pinnedLegacyCopy = pinned && local?.schema === 1 && typeof local.profileDir === 'string' && isAbsolute(local.profileDir)
    && isDeepStrictEqual(current, {
      ...local, schema: current.schema, profileDir: current.profileDir, profileRootIdentity: current.profileRootIdentity,
    });
  if (!pinnedLegacyCopy) assertSameProfile(local, profile, true);
  return current;
}

function pinRegistrationRoot(path, currentBytes, current, profile) {
  if (current === null || profile.profileRootIdentity === undefined
      || (current.schema === profile.schema && current.profileDir === profile.profileDir
        && current.profileRootIdentity === profile.profileRootIdentity)) return currentBytes;
  const pinned = Buffer.from(json({ ...current, ...profile }));
  publish(path, pinned, 0o600, currentBytes);
  return pinned;
}

function withdraw(root, session, requestedDir, { keepRegistryRecord = false, force = false } = {}) {
  const path = registrationPath(root, session);
  const currentBytes = read(path);
  let profile = null;
  try {
    profile = registrationProfile(session, requestedDir);
  } catch (error) {
    if (!force || error?.code !== 'IAM_CLI_TARGET_CONFLICT') throw error;
  }
  const target = profile === null ? null : join(profile.profileDir, TARGET_FILE);
  const localBytes = target === null ? null : read(target);
  const current = profile === null
    ? objectOf(currentBytes)
    : readOwnedRegistration(currentBytes, localBytes, profile, { force });
  // Preserve the physical ownership proof until the local registration is gone.
  if (!force && profile !== null && !isOrphanedRegistration(current, session)) {
    pinRegistrationRoot(path, currentBytes, current, profile);
  }
  if (localBytes !== null && target !== null) rmSync(target);
  if (current !== null && !keepRegistryRecord) rmSync(path);
}

/** Withdraw only the selected target before profile writes. The returned lease spans the install. */
export function beginCliUpdate({ session, profileDir, env, home = homedir(), startedAt = processStartedAt }) {
  assertSession({ session, profileDir });
  const { root } = cliLayout(env, home);
  const release = acquire(root, session, startedAt);
  try {
    withLock(root, 'registry', () => withdraw(root, session, profileDir), startedAt);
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
  // The launcher is native to the running Node: Windows ARM64 ships none and is refused here.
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

const LAUNCHER_VERSION_OUTPUT = /^heluo-forge cli\/[12](?: \([^\r\n]{1,128}\))?\r?\n$/u;

function verifyLauncher(path) {
  if (process.platform !== 'win32' && !canExecute(path)) chmodSync(path, 0o755);
  try {
    const version = execFileSync(path, ['--version'], { windowsHide: true, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
    if (LAUNCHER_VERSION_OUTPUT.test(version.toString('utf8'))) return;
  } catch {
    // A staged file that cannot run must stay out of the shared command path.
  }
  fail('IAM_CLI_TARGET_INCOMPATIBLE');
}

function stageLauncher(path, bytes) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp${process.platform === 'win32' ? '.exe' : ''}`;
  try {
    writeFileSync(temporary, bytes, { flag: 'wx', mode: 0o755 });
    verifyLauncher(temporary);
    return temporary;
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

function fileID(path) {
  const { dev, ino } = lstatSync(path, { bigint: true });
  return ino === 0n ? null : `${dev}:${ino}`;
}

function hasPosixPathConflict(env, bin, commandPath) {
  const command = basename(commandPath);
  for (const directory of (env.PATH ?? '').split(delimiter).filter(Boolean)) {
    if (equalPath(directory, bin)) return false;
    if (canExecute(join(directory, command))) return true;
  }
  return false;
}

function shellFiles(env, home) {
  // A graphical launch can omit SHELL. Read the account's login shell without running it.
  const shell = env.SHELL?.trim() || userInfo().shell;
  switch (basename(shell ?? '')) {
    case 'zsh': {
      // .zshenv can redirect startup files; .zlogin can override the PATH
      // after both files we manage. Do not source or edit either to verify it.
      const zdotdir = env.ZDOTDIR;
      if ((zdotdir !== undefined && (!isAbsolute(zdotdir) || !equalPath(zdotdir, home)))
          || ['.zshenv', '.zlogin'].some((name) => statIfPresent(join(home, name)) !== null)) return [];
      return ZSH_STARTUP.map((file) => join(home, file));
    }
    case 'bash': {
      const logon = BASH_LOGIN.map((name) => join(home, name));
      return [logon.find((path) => statIfPresent(path) !== null) ?? logon.at(-1), join(home, '.bashrc')];
    }
    default: return [];
  }
}

function editShellFile(path, remove, recordOwnership) {
  const stat = statIfPresent(path);
  if (stat !== null && !stat.isFile()) return false;
  const original = read(path);
  const contents = original?.toString('utf8') ?? '';
  // Leave symlinked, encoded, and edited fragments under their existing owner.
  if (original !== null && !original.equals(Buffer.from(contents))) return false;
  const mode = stat === null ? 0o600 : stat.mode & 0o777;
  const installedBlock = [PATH_FRAGMENT_BLOCK, LEGACY_PATH_FRAGMENT_BLOCK].find((block) => contents.includes(block));
  if (installedBlock !== undefined) {
    if (!remove) recordOwnership();
    const updated = contents.replace(installedBlock, remove ? '' : PATH_FRAGMENT_BLOCK);
    if (updated !== contents) publish(path, updated, mode, original);
    return true;
  }
  if (remove || contents.includes(MARK_START) || contents.includes(MARK_END)) return false;
  recordOwnership();
  publish(path, contents + PATH_FRAGMENT_BLOCK, mode, original);
  return true;
}

// Use the raw user registry value so existing expandable segments and their order survive.
// Broadcast the change so Explorer can pass the updated environment to new processes;
// hosts that block dynamic compilation still register through persisted registry values.
const WINDOWS_PATH = `
$ErrorActionPreference = 'Stop'
$operation = $env:HELUO_CLI_PATH_OPERATION
$bin = $env:HELUO_CLI_PATH_BIN
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  $raw = $key.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
  $present = $null -ne $raw
  $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
  if ($present) { $kind = $key.GetValueKind('Path') }
  if ($kind -notin @('String','ExpandString')) { throw 'Unexpected Path type' }
  $parts = @()
  if ($present) { $parts = @(([string]$raw).Split(';')) }
  $exact = $parts -ccontains $bin
  if ($operation -eq 'remove' -and -not $exact) { Write-Output 'absent'; exit }
  $native = $false
  if ($env:HELUO_CLI_PATH_TEST_FALLBACK -ne '1') {
    try {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class HeluoCliEnvironment {
  [DllImport("userenv.dll", SetLastError = true)]
  private static extern bool CreateEnvironmentBlock(out IntPtr block, IntPtr token, bool inherit);
  [DllImport("userenv.dll")]
  private static extern bool DestroyEnvironmentBlock(IntPtr block);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr w, string text, uint flags, uint timeout, out UIntPtr result);

  public static string ReadUserPath() {
    using (var identity = WindowsIdentity.GetCurrent(TokenAccessLevels.Query | TokenAccessLevels.Duplicate)) {
      IntPtr block;
      if (!CreateEnvironmentBlock(out block, identity.Token, false)) {
        throw new Win32Exception(Marshal.GetLastWin32Error());
      }
      try {
        for (var entry = block; ; ) {
          var variable = Marshal.PtrToStringUni(entry);
          if (String.IsNullOrEmpty(variable)) return "";
          if (variable.StartsWith("Path=", StringComparison.OrdinalIgnoreCase)) return variable.Substring(5);
          entry = IntPtr.Add(entry, (variable.Length + 1) * sizeof(char));
        }
      } finally {
        DestroyEnvironmentBlock(block);
      }
    }
  }
}
'@
      $native = $true
    } catch { $native = $false }
  }
  function Read-EnvironmentPath([Microsoft.Win32.RegistryKey]$root, [string]$subKey) {
    $source = $root.OpenSubKey($subKey)
    if ($null -eq $source) { return '' }
    try {
      $value = $source.GetValue('Path', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      if ($null -eq $value) { return '' }
      return [string]$value
    } finally { $source.Dispose() }
  }
  function Import-EnvironmentValues([Microsoft.Win32.RegistryKey]$root, [string]$subKey) {
    $source = $root.OpenSubKey($subKey)
    if ($null -eq $source) { return }
    try {
      foreach ($name in $source.GetValueNames()) {
        if ([string]::IsNullOrEmpty($name) -or $name -ieq 'Path' -or $name -imatch '^HELUO_CLI_PATH_') { continue }
        $value = [string]$source.GetValue($name, '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        try { [Environment]::SetEnvironmentVariable($name, $value, 'Process') } catch { }
      }
    } finally { $source.Dispose() }
  }
  $effective = $false
  if ($operation -ne 'remove') {
    $effectivePath = ''
    if ($native) {
      # Use Windows' new-user environment so Path variable expansion also
      # reflects persisted changes made after the installer process started.
      $effectivePath = [HeluoCliEnvironment]::ReadUserPath()
    } else {
      try {
        $machineKey = 'SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
        $machinePath = Read-EnvironmentPath ([Microsoft.Win32.Registry]::LocalMachine) $machineKey
        Import-EnvironmentValues ([Microsoft.Win32.Registry]::LocalMachine) $machineKey
        Import-EnvironmentValues ([Microsoft.Win32.Registry]::CurrentUser) 'Environment'
        $userPath = if ($null -ne $raw) { [string]$raw } else { '' }
        $effectivePath = [Environment]::ExpandEnvironmentVariables(((@($machinePath, $userPath) | Where-Object { $_ -ne '' }) -join ';'))
      } catch { $effectivePath = '' }
    }
    foreach ($part in $effectivePath.Split(';')) {
      $directory = $part.Trim('"').Replace('/', '\\')
      if ($directory.TrimEnd('\\') -ieq $bin.TrimEnd('\\')) { $effective = $true; break }
      if ($directory -notmatch '^(?:[a-z]:\\\\|\\\\\\\\)') { continue }
      foreach ($suffix in @('.exe', '.com', '.cmd', '.bat', '.ps1')) {
        if ([IO.File]::Exists($directory.TrimEnd('\\') + '\\heluo-forge' + $suffix)) { Write-Output 'conflict'; exit }
      }
    }
  }
  if ($operation -eq 'probe') {
    if ($exact -and $effective) { Write-Output 'exact' }
    elseif ($exact) { Write-Output 'unavailable' }
    elseif ($effective) { Write-Output 'present' }
    else { Write-Output 'missing' }
    exit
  }
  if ($operation -eq 'add' -and $effective) { Write-Output 'present'; exit }
  if ($operation -eq 'add') { $parts += $bin }
  else {
    $index = $parts.Length - 1
    while ($index -ge 0 -and $parts[$index] -cne $bin) { $index-- }
    if ($index -lt 0) { Write-Output 'absent'; exit }
    $parts = @(for ($i = 0; $i -lt $parts.Length; $i++) { if ($i -ne $index) { $parts[$i] } })
  }
  $key.SetValue('Path', ($parts -join ';'), $kind)
  if ($native) {
    try {
      $result = [UIntPtr]::Zero
      [void][HeluoCliEnvironment]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 1000, [ref]$result)
    } catch { }
  }
  Write-Output 'changed'
} finally { $key.Dispose() }
`;

function windowsPathCommand(bin, env, operation) {
  const systemRoot = windowsEnv(env, 'SYSTEMROOT');
  if (!isFullyQualifiedWindowsPath(systemRoot)) return null;
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const command = ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_PATH, 'utf16le').toString('base64')];
  const scriptEnv = { ...env, HELUO_CLI_PATH_BIN: bin, HELUO_CLI_PATH_OPERATION: operation };
  return { powershell, command, options: { env: scriptEnv, windowsHide: true, timeout: 15000, encoding: 'utf8' } };
}

function editWindowsPath(bin, env, operation) {
  const request = windowsPathCommand(bin, env, operation);
  if (!request) return null;
  const { powershell, command, options } = request;
  try {
    return execFileSync(powershell, command, { ...options, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    // A cold Add-Type compile can miss the deadline on a loaded host; the persisted registry
    // fallback performs the same probe/add/remove without compiling a helper assembly.
    if (error?.code !== 'ETIMEDOUT') throw error;
    return execFileSync(powershell, command, {
      ...options, env: { ...options.env, HELUO_CLI_PATH_TEST_FALLBACK: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  }
}

async function editWindowsPathAsync(bin, env, operation) {
  const request = windowsPathCommand(bin, env, operation);
  if (!request) return null;
  const { powershell, command, options } = request;
  const run = (env) => new Promise((resolve, reject) => {
    execFile(powershell, command, { ...options, env }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout.trim());
    });
  });
  try {
    return await run(options.env);
  } catch (error) {
    if (!error.killed && error.code !== 'ETIMEDOUT') throw error;
    // The fallback reads the current registry again before any edit.
    return run({ ...options.env, HELUO_CLI_PATH_TEST_FALLBACK: '1' });
  }
}

function afterResult(value, next) {
  return value instanceof Promise ? value.then(next) : next(value);
}

function exposeCommand({ env, home, bin, commandPath, owner, saveOwner, editPath, loginPath }) {
  if (process.platform === 'win32') {
    // A raw Path value cannot round-trip a segment with separators or expansion.
    if (/[;"%\x00-\x1f]/u.test(bin)) return false;
    try {
      const exposed = afterResult(editPath(bin, env, 'probe'), (probe) => {
        if (probe === 'exact' || probe === 'present') {
          if (owner.windowsPathPending) owner.windowsPathOwned ||= probe === 'exact';
          owner.windowsPathPending = false;
          return true;
        }
        if (probe !== 'missing') return false;
        owner.windowsPathPending = true;
        saveOwner();
        return afterResult(editPath(bin, env, 'add'), (result) => {
          if (result === 'changed') owner.windowsPathOwned = true;
          owner.windowsPathPending = false;
          return result === 'changed' || result === 'present';
        });
      });
      return exposed instanceof Promise ? exposed.catch(() => false) : exposed;
    } catch { return false; } // Managed registry policy or a missing PowerShell.
  }
  if (hasPosixPathConflict(env, bin, commandPath)) return false;
  // An inherited PATH can be local to the installer process.
  let files;
  try { files = shellFiles(env, home); } catch { return false; }
  const changed = files.map((path) => {
    try {
      return editShellFile(path, false, () => {
        if (owner.shellFiles.includes(path)) return;
        owner.shellFiles.push(path);
        try { saveOwner(); } catch (error) {
          owner.shellFiles.pop();
          throw error;
        }
      });
    } catch { return false; } // Unwritable or managed startup files need manual PATH setup.
  });
  return (changed.length > 0 && changed.every(Boolean)) || loginPathExposes(loginPath, bin);
}

function isPlainWindowsBin(bin) {
  return [dirname(bin), bin].every((path) => statIfPresent(path)?.isDirectory() ?? true);
}

function retryWindowsOperation(operation, windows = process.platform === 'win32') {
  const waits = windows ? [50, 100, 200, 400, 800, undefined] : [undefined];
  for (const wait of waits) {
    try {
      return operation();
    } catch (error) {
      if (wait === undefined || !['EACCES', 'EBUSY', 'EPERM'].includes(error?.code)) throw error;
      // Windows can retain an executable briefly after checking its version.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  }
}

function removeOwnedLauncher(commandPath, bin, owner, windows) {
  try {
    retryWindowsOperation(() => {
      if ((windows && !isPlainWindowsBin(bin)) || !statIfPresent(commandPath)?.isFile()) return;
      const bytes = read(commandPath);
      if (bytes === null || ![owner.sha256, owner.pending?.sha256].includes(digest(bytes))) return;
      rmSync(commandPath);
    }, windows);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
}

function checkedNode(node) {
  if (typeof node !== 'string' || !isAbsolute(node) || !canExecute(node)) fail('IAM_CLI_TARGET_UNAVAILABLE');
  return realpathSync(node);
}

function publishRegistration(root, profile, evidence, startedAt = processStartedAt) {
  const { session, profileDir } = profile;
  const registration = { ...profile, ...evidence };
  const path = registrationPath(root, session);
  const marker = join(profileDir, TARGET_FILE);
  const currentBytes = read(path);
  const localBytes = read(marker);
  const current = readOwnedRegistration(currentBytes, localBytes, profile);
  // Never revive a generation from one copy alone.
  if (typeof current?.installId === 'string' && current.installId.trim() !== '' && !current.installId.includes('\0')
      && localBytes !== null && currentBytes.equals(localBytes)
      && Object.entries(registration).every(([key, value]) => current[key] === value)) {
    recoverAbandonedLock(join(root, '.registry.lock'), startedAt);
    return;
  }
  const contents = json({ ...registration, installId: randomUUID() });
  withLock(root, 'registry', () => {
    if (registrationProfile(session, profileDir).profileRootIdentity !== profile.profileRootIdentity) fail('IAM_CLI_TARGET_CONFLICT');
    // Preserve the proven generation until both copies can be replaced.
    const expected = pinRegistrationRoot(path, currentBytes, current, profile);
    publish(marker, contents, 0o600, localBytes);
    publish(path, contents, 0o600, expected);
  }, startedAt);
}

/**
 * The login shell's PATH, read by the desktop host before it hands this installer the
 * environment. A directory that PATH already exports needs no startup edit, and the
 * fragments this installer adds are the only other evidence that a new terminal sees
 * the command; without this, a zsh whose `.zshenv` may redirect startup files is
 * reported as needing the full path even when `heluo-forge` resolves by name.
 */
function loginPathExposes(loginPath, bin) {
  if (typeof loginPath !== 'string' || loginPath === '') return false;
  try {
    return loginPath.split(delimiter).filter(Boolean).some((directory) => equalPath(directory, bin));
  } catch { return false; }
}

/**
 * The PATH to judge exposure by: the one the caller named, else the environment
 * the installer runs in when the host verified it. A desktop host hands over the
 * resolved login environment, and a terminal install IS its own terminal
 * environment, so either way the directory is what the command runs with.
 */
function judgedLoginPath({ loginPath, env, loginPathVerified }) {
  if (typeof loginPath === 'string' && loginPath !== '') return loginPath;
  if (loginPathVerified === false) return null;
  const value = env?.PATH ?? env?.Path;
  return typeof value === 'string' && value !== '' ? value : null;
}

/** Hold the per-session lease for one registration phase. */
function withRegistrationLease(input, action) {
  const { session, profileDir, env, home = homedir(), leaseHeld = false, startedAt = processStartedAt } = input;
  assertSession({ session, profileDir });
  const layout = cliLayout(env, home);
  const release = leaseHeld ? () => {} : acquire(layout.root, session, startedAt);
  return withRelease(release, () => action({ ...layout, env, home, startedAt }));
}

/** Publish the registration and promote the launcher without touching PATH. */
function prepareRegistrationLocked(input, layout) {
  const { assetsRoot, node, session, profileDir, expectedTarballSha256 } = input;
  const { root, bin, commandPath, startedAt } = layout;
  const profile = registrationProfile(session, profileDir);
  if (profile.profileRootIdentity === undefined) fail('IAM_CLI_TARGET_INCOMPATIBLE');
  const asset = cliAsset({ assetsRoot, expectedTarballSha256 });
  const runtime = checkedNode(node);
  const entry = read(join(profile.profileDir, ...ENTRY));
  const installed = read(join(profile.profileDir, INSTALL_RECORD));
  const install = objectOf(installed);
  if (entry === null || digest(entry) !== asset.entrySha256 || install?.schema !== 1
      || install.package !== '@heluo/forge-enterprise-bundle' || install.tarballSha256 !== expectedTarballSha256
      || !SHA256.test(install.installedTreeSha256)) fail('IAM_CLI_TARGET_INCOMPATIBLE');
  // The launcher lock serializes installer changes to the common binary and
  // PATH. Auth commits only need the separate, short-lived registration lock.
  return withLock(root, 'launcher', () => {
    const ownerPath = join(root, 'launcher.json');
    const ownership = objectOf(read(ownerPath));
    if (ownership !== null && (ownership.schema !== 1 || !SHA256.test(ownership.sha256) || !Array.isArray(ownership.shellFiles))) {
      fail('IAM_CLI_TARGET_INCOMPATIBLE');
    }
    const windows = process.platform === 'win32';
    if (windows && !isPlainWindowsBin(bin)) fail('IAM_CLI_TARGET_CONFLICT');
    const bytes = read(commandPath);
    const installedHash = bytes === null ? null : digest(bytes);
    // An interrupted promotion can leave either the original or staged
    // binary at the public path. Its digest determines which record applies.
    const { pending, ...active } = ownership ?? {};
    const previous = ownership === null ? null
      : installedHash === pending?.sha256 ? { ...active, ...pending } : active;
    // Repair upgrades older binding and management protocols even when
    // the employee package version stays the same.
    const compatible = previous?.bindingSchema === 2 && previous.managedClientSecret === MANAGED_CLIENT_SECRET_PROTOCOL
      && previous.registrationSchema === REGISTRATION_SCHEMA;
    const order = compatible ? compareVersion(asset.version, previous.version) : 1;
    const ownedFile = bytes !== null && typeof previous?.fileID === 'string' && fileID(commandPath) === previous.fileID;
    if (installedHash !== null && installedHash !== previous?.sha256 && installedHash !== asset.sha256 && !ownedFile) {
      fail('IAM_CLI_TARGET_CONFLICT');
    }
    if (order < 0 && installedHash !== null && installedHash !== previous.sha256) fail('IAM_CLI_TARGET_INCOMPATIBLE');
    // Same-version rebuilt launchers replace the installed bytes; only a genuinely
    // newer installed package keeps its binary against an older package.
    const retained = installedHash === previous?.sha256 && order < 0;
    const staged = !retained && installedHash !== asset.sha256 ? stageLauncher(commandPath, asset.bytes) : null;
    try {
      if (staged === null) verifyLauncher(commandPath);
      publishRegistration(root, profile, {
        node: runtime, entrySha256: asset.entrySha256, installRecordSha256: digest(installed),
      }, startedAt);

      const binary = {
        sha256: retained ? installedHash : asset.sha256,
        version: retained ? previous.version : asset.version,
        bindingSchema: 2,
        managedClientSecret: MANAGED_CLIENT_SECRET_PROTOCOL,
        registrationSchema: REGISTRATION_SCHEMA,
        accountHomeRevision: retained ? previous.accountHomeRevision : ACCOUNT_HOME_REVISION,
        fileID: fileID(staged ?? commandPath),
      };
      const sameBin = windows && previous?.windowsPathBin === bin;
      const owner = {
        schema: 1, ...binary, ...(windows ? { windowsPathBin: bin } : {}),
        windowsPathOwned: sameBin && previous.windowsPathOwned === true,
        windowsPathPending: sameBin && previous.windowsPathPending === true, shellFiles: previous?.shellFiles ?? [],
      };
      const saveOwner = () => publish(ownerPath, json(owner));
      if (staged !== null) {
        // Keep proof for both binaries until the replacement is confirmed.
        publish(ownerPath, json(previous === null ? owner : { ...previous, pending: binary }));
        retryWindowsOperation(() => renameSync(staged, commandPath));
      }
      saveOwner();
      return { status: 'prepared', session, commandPath };
    } finally {
      if (staged !== null) rmSync(staged, { force: true });
    }
  }, startedAt);
}

/** Expose the installed launcher on PATH without rewriting either registration copy. */
function exposeRegistrationLocked(input, layout) {
  const { session, loginPathVerified = true, loginPath = null, editPath = editWindowsPath } = input;
  const { root, bin, commandPath, env, home, startedAt } = layout;
  const windows = process.platform === 'win32';
  return withLock(root, 'launcher', () => {
    const ownerPath = join(root, 'launcher.json');
    const ownership = objectOf(read(ownerPath));
    if (ownership === null || ownership.schema !== 1 || !SHA256.test(ownership.sha256)
        || !Array.isArray(ownership.shellFiles) || ownership.pending !== undefined) {
      fail('IAM_CLI_TARGET_INCOMPATIBLE');
    }
    if (windows && !isPlainWindowsBin(bin)) fail('IAM_CLI_TARGET_CONFLICT');
    const bytes = read(commandPath);
    if (bytes === null || digest(bytes) !== ownership.sha256) fail('IAM_CLI_TARGET_INCOMPATIBLE');
    const owner = { ...ownership };
    const saveOwner = () => publish(ownerPath, json(owner));
    const onPath = exposeCommand({ env, home, bin, commandPath, owner, saveOwner, editPath, loginPath: judgedLoginPath({ loginPath, env, loginPathVerified }) });
    return afterResult(onPath, (available) => {
      saveOwner();
      return { status: available && (windows || loginPathVerified) ? 'registered' : 'path-manual', session, commandPath };
    });
  }, startedAt);
}

/** Publish a target only after the employee manifest and installed entry match the install record. */
export function registerCli(input = {}) {
  return withRegistrationLease(input, (layout) => {
    prepareRegistrationLocked(input, layout);
    return exposeRegistrationLocked(input, layout);
  });
}

/** Publish registration files before PATH exposure; used when the caller must not delay the Host. */
export function prepareCliRegistration(input = {}) {
  return withRegistrationLease(input, (layout) => prepareRegistrationLocked(input, layout));
}

/** Expose PATH after the registration was published; never rewrites the registration copies. */
export function exposeCliRegistration(input = {}) {
  return withRegistrationLease(input, (layout) => exposeRegistrationLocked(input, layout));
}

/** The shell calls this only after the paired workspace verification and load. */
export async function exposeStartupPath(input) {
  return withRegistrationLease(input, (layout) => {
    if (!cliRegistrationCurrent(input)) fail('IAM_CLI_TARGET_INCOMPATIBLE');
    return exposeRegistrationLocked({ ...input, editPath: editWindowsPathAsync }, layout);
  });
}

/** Whether a later registerCli would leave both the published registration and installed launcher untouched. */
export function cliRegistrationCurrent(input = {}) {
  try {
    const { assetsRoot, node, session, profileDir, expectedTarballSha256, env, home = homedir() } = input;
    assertSession({ session, profileDir });
    const { root, bin, commandPath } = cliLayout(env, home);
    const profile = registrationProfile(session, profileDir);
    if (profile.profileRootIdentity === undefined) return false;
    const asset = cliAsset({ assetsRoot, expectedTarballSha256 });
    const runtime = checkedNode(node);
    const entry = read(join(profile.profileDir, ...ENTRY));
    const installed = read(join(profile.profileDir, INSTALL_RECORD));
    const install = objectOf(installed);
    if (entry === null || digest(entry) !== asset.entrySha256 || install?.schema !== 1
        || install.package !== '@heluo/forge-enterprise-bundle' || install.tarballSha256 !== expectedTarballSha256
        || !SHA256.test(install.installedTreeSha256)) return false;
    const registration = { ...profile, node: runtime, entrySha256: asset.entrySha256, installRecordSha256: digest(installed) };
    const currentBytes = read(registrationPath(root, session));
    const localBytes = read(join(profile.profileDir, TARGET_FILE));
    const current = readOwnedRegistration(currentBytes, localBytes, profile);
    if (typeof current?.installId !== 'string' || current.installId.trim() === '' || current.installId.includes('\0')
        || localBytes === null || !currentBytes.equals(localBytes)
        || !Object.entries(registration).every(([key, value]) => current[key] === value)) return false;
    const ownership = objectOf(read(join(root, 'launcher.json')));
    if (ownership === null || ownership.schema !== 1 || !SHA256.test(ownership.sha256)
        || !Array.isArray(ownership.shellFiles) || ownership.pending !== undefined) return false;
    if (process.platform === 'win32' && !isPlainWindowsBin(bin)) return false;
    if (ownership.bindingSchema !== 2 || ownership.managedClientSecret !== MANAGED_CLIENT_SECRET_PROTOCOL
        || ownership.registrationSchema !== REGISTRATION_SCHEMA) return false;
    const bytes = read(commandPath);
    if (bytes === null || digest(bytes) !== ownership.sha256) return false;
    const order = compareVersion(asset.version, ownership.version);
    const retained = order < 0;
    return ownership.sha256 === asset.sha256 || retained;
  } catch {
    return false;
  }
}

/** Remove this installation's registration, then clean the shared owned files. */
export function unregisterCli({ session, profileDir, env, home = homedir(), expectedNode, force = false, editPath = editWindowsPath, startedAt = processStartedAt }) {
  assertSession({ session, profileDir });
  const { root, bin, commandPath } = cliLayout(env, home);
  const release = acquire(root, session, startedAt);
  try {
    return withLock(root, 'launcher', () => {
      const current = objectOf(read(registrationPath(root, session)));
      let verifiedOwner = force === true;
      if (expectedNode !== undefined) {
        if (typeof current?.node !== 'string' || !equalPath(current.node, checkedNode(expectedNode))) return false;
        profileDir = current.profileDir;
        assertSession({ session, profileDir });
        verifiedOwner = true;
      }
      // The launcher, PATH fragment and ownership record are shared by every installation.
      // Without a desktop registration (registry record or local target) they belong to a
      // legacy install or to nobody, so there is nothing of this app's to clean up.
      if (current === null) {
        let local = null;
        try {
          local = read(join(registrationProfile(session, profileDir).profileDir, TARGET_FILE));
        } catch (error) {
          if (!verifiedOwner || error?.code !== 'IAM_CLI_TARGET_CONFLICT') throw error;
        }
        if (local === null) return false;
      }
      // Both copies are required to launch. Keep the registry record as
      // proof of ownership for the same uninstaller until cleanup succeeds.
      withLock(root, 'registry', () => withdraw(root, session, profileDir, { keepRegistryRecord: true, force: verifiedOwner }), startedAt);
      const ownerPath = join(root, 'launcher.json');
      const owner = objectOf(read(ownerPath));
      if (owner?.schema === 1 && SHA256.test(owner.sha256) && Array.isArray(owner.shellFiles)) {
        const windows = process.platform === 'win32';
        removeOwnedLauncher(commandPath, bin, owner, windows);
        if (windows && owner.windowsPathBin === bin && (owner.windowsPathOwned || owner.windowsPathPending)
            && editPath(bin, env, 'remove') === null) fail('IAM_CLI_PATH_UPDATE_FAILED');
        for (const file of owner.shellFiles) {
          if (typeof file === 'string' && isAbsolute(file) && equalPath(dirname(file), home)
              && STARTUP_FILES.has(basename(file))) editShellFile(file, true);
        }
        rmSync(ownerPath);
      }
      withLock(root, 'registry', () => withdraw(root, session, profileDir, { force: verifiedOwner }), startedAt);
      return true;
    }, startedAt);
  } finally { release(); }
}
