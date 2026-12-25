import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, delimiter as pathDelimiter, dirname, isAbsolute, join, posix, win32 } from 'node:path';

import { COMPILE_CACHE_VARIABLE } from './compile-cache.mjs';
import { HELUO_PRIMARY_RUNTIME_VARIABLE, PRIMARY_RUNTIME_VARIABLE, PULSAR_SDK_DIR } from './layout.mjs';

// Node and Electron knobs are set by the shell for its own children, and so is
// the location of the bundled runtime. They are dropped from everything
// inherited, so a value in the user's shell profile cannot add loaders to, or
// change the mode of, the embedded runtime, nor point the web profile at a
// payload the app did not ship.
const PULSAR_SDK_VARIABLE = 'HELUO_XIAOYUAN_SDK_DIRECTORY';
const SHELL_OWNED = new Set([
  'NODE_OPTIONS',
  'NODE_PATH',
  'ELECTRON_RUN_AS_NODE',
  COMPILE_CACHE_VARIABLE,
  PRIMARY_RUNTIME_VARIABLE,
  HELUO_PRIMARY_RUNTIME_VARIABLE,
  PULSAR_SDK_VARIABLE,
]);
const VARIABLE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/u;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

export function bundledPulsarEnvironment(resources) {
  const sdk = join(resources, PULSAR_SDK_DIR);
  return existsSync(join(sdk, 'node_modules', 'pulsar-client', 'package.json'))
    ? { [PULSAR_SDK_VARIABLE]: sdk }
    : {};
}

/**
 * Arguments that ask the user's login shell for its environment, the way a
 * terminal would have it (version managers, package managers, proxies). The
 * shell is interactive on purpose: what a terminal has is what the workspace's
 * children get, and most version managers put that on PATH in the rc files
 * only an interactive shell reads.
 * `env -0` separates entries with NUL, so a value may contain newlines.
 * Windows has no login shell: a GUI process there already carries the user's
 * PATH.
 */
export function loginShellArgs({ platform = process.platform, shell = '' } = {}) {
  if (platform === 'win32' || shell === '') return null;
  return [shell, '-ilc', 'env -0'];
}

/**
 * The same question for a shell whose `env` has no `-0` (it answers with a
 * non-zero code): one entry per line.
 */
export function loginShellFallbackArgs({ platform = process.platform, shell = '' } = {}) {
  if (platform === 'win32' || shell === '') return null;
  return [shell, '-ilc', 'printenv'];
}

/** Finder and some Linux desktop launchers omit SHELL. */
export async function readLoginEnvironment({ env, platform = process.platform, ask, account = userInfo, onFailure = () => {} }) {
  return (await askLoginShell({ env, platform, ask, account, onFailure }))?.env ?? {};
}

/**
 * The login shell's answer, or null when there was none: no login shell, or
 * one that answered neither form. Each step that failed is told to
 * `onFailure`. An answer that was cancelled for whoever asked is no failure of
 * the shell and is not told.
 */
async function askLoginShell({ env, platform, ask, account, onFailure, signal }) {
  if (platform === 'win32') return null;
  const shell = loginShellPath({ env, account });
  if (shell === '') {
    onFailure({ step: 'none', detail: 'login shell unavailable' });
    return null;
  }
  const options = { platform, shell };
  const asked = await ask(loginShellArgs(options), { signal });
  if (asked.code === 0) return { env: parseNulEnv(asked.stdout) };
  if (signal?.aborted) return null;
  onFailure({ step: 'primary', exit: asked.code, detail: asked.stderr });
  const retried = await ask(loginShellFallbackArgs(options), { signal });
  if (retried.code === 0) return { env: parseShellEnv(retried.stdout) };
  if (signal?.aborted) return null;
  onFailure({ step: 'fallback', exit: retried.code, detail: retried.stderr });
  return null;
}

/** The shell to ask: `SHELL`, or the account's where a launcher left it out; empty when there is none that is a path. */
function loginShellPath({ env, account }) {
  let shell = env.SHELL?.trim() ?? '';
  if (shell === '') {
    // An unresolved account leaves the GUI environment in place.
    try { shell = account().shell ?? ''; } catch { /* asked of nobody */ }
  }
  return typeof shell === 'string' && isAbsolute(shell) ? shell : '';
}

/** NUL-separated `KEY=VALUE` entries, as `env -0` prints them. A value keeps its newlines. */
export function parseNulEnv(text) {
  const env = {};
  for (const entry of String(text ?? '').split('\0')) {
    const cut = entry.indexOf('=');
    if (cut <= 0) continue;
    const name = entry.slice(0, cut);
    if (!NAME.test(name) || SHELL_OWNED.has(name)) continue;
    env[name] = entry.slice(cut + 1);
  }
  return env;
}

/**
 * `KEY=VALUE` lines, as `printenv` prints them: the fallback, for a system
 * without `env -0`. A value with a newline in it cannot be told apart from
 * what follows it in this form, so a line that is not a variable is dropped
 * rather than guessed at: joined to the variable before it, it could be the
 * body of an exported shell function, which many login environments carry.
 */
export function parseShellEnv(text) {
  const env = {};
  for (const raw of String(text ?? '').split('\n')) {
    const match = VARIABLE.exec(raw.replace(/\r$/u, ''));
    if (match !== null && !SHELL_OWNED.has(match[1])) env[match[1]] = match[2];
  }
  return env;
}

/**
 * What the login shell adds to or changes in the environment the GUI process
 * handed it. A login shell reports that environment with its own startup files
 * layered on top, so a variable it merely passed on is left out: the next
 * start is given that one by the GUI process itself, as it is then and not as
 * it was when the shell was asked.
 */
export function shellOverrides(guiEnv = {}, loginEnv = {}) {
  const layer = {};
  for (const [name, value] of Object.entries(loginEnv)) {
    if (typeof value === 'string' && value !== guiEnv[name]) layer[name] = value;
  }
  return layer;
}

/**
 * The environment of a child the shell starts: the GUI process's variables,
 * overridden by the login shell's, with `prepend` ahead of PATH and `append`
 * after PATH (deduplicated). A login shell that produced nothing leaves the
 * GUI environment in place.
 */
export function childEnvironment(guiEnv = {}, loginEnv = {}, { prepend = [], append = [], delimiter = pathDelimiter } = {}) {
  const env = {};
  for (const [key, value] of Object.entries(guiEnv)) {
    if (!SHELL_OWNED.has(key) && typeof value === 'string') env[key] = value;
  }
  for (const [key, value] of Object.entries(loginEnv)) {
    if (!SHELL_OWNED.has(key) && typeof value === 'string') env[key] = value;
  }
  const before = prepend.filter((entry) => typeof entry === 'string' && entry !== '');
  const after = append.filter((entry) => typeof entry === 'string' && entry !== '');
  if (before.length === 0 && after.length === 0) return env;
  // Keep whichever spelling the environment already uses (`Path` on Windows),
  // and only one: its value is read before the spelling is settled.
  const isPath = (key) => key.toLowerCase() === 'path';
  const pathKey = Object.keys(env).find(isPath) ?? 'PATH';
  const existing = Object.entries(env).filter(([key]) => isPath(key)).map(([, value]) => value);
  for (const key of Object.keys(env)) if (isPath(key)) delete env[key];
  const existingSegments = existing.flatMap((value) => value.split(delimiter)).filter(Boolean);
  const caseInsensitive = delimiter === ';';
  const norm = (entry) => (caseInsensitive ? entry.toLowerCase() : entry);
  const seen = new Set([...before, ...existingSegments].map(norm));
  const uniqueAfter = [];
  for (const entry of after) {
    const key = norm(entry);
    if (!seen.has(key)) {
      seen.add(key);
      uniqueAfter.push(entry);
    }
  }
  env[pathKey] = [...before, ...existing, ...uniqueAfter].filter(Boolean).join(delimiter);
  return env;
}

function windowsEnvValue(env, name) {
  if (!env || typeof env !== 'object') return '';
  const key = Object.keys(env).sort().find((entry) => entry.toUpperCase() === name);
  return key === undefined || typeof env[key] !== 'string' ? '' : env[key];
}

/**
 * Directory where the `heluo-forge` CLI launcher is installed (`cliLayout()` in
 * `scripts/lib/cli-registration.mjs`): `%LOCALAPPDATA%\HeluoForge-CLI\bin` on
 * Windows and `~/.local/bin` on macOS/Linux. Returns `null` when the required
 * base path is missing or not absolute.
 */
export function heluoForgeCliBinDir({ env = process.env, home = homedir(), platform = process.platform } = {}) {
  if (platform === 'win32') {
    const localAppData = windowsEnvValue(env, 'LOCALAPPDATA').trim();
    if (localAppData === '' || !win32.isAbsolute(localAppData) || win32.parse(localAppData).root.length <= 1) {
      return null;
    }
    return win32.join(localAppData, 'HeluoForge-CLI', 'bin');
  }
  if (platform !== 'darwin' && platform !== 'linux') return null;
  const resolvedHome = (typeof env?.HOME === 'string' && env.HOME.trim() !== '' ? env.HOME.trim() : (typeof home === 'string' ? home.trim() : ''));
  if (resolvedHome === '' || !posix.isAbsolute(resolvedHome)) return null;
  return posix.join(resolvedHome, '.local', 'bin');
}

// The kept answer of the login shell: one file under the user data, sealed with
// a key that lies beside it, each readable by its owner alone. What a shell's
// startup files put in an environment is the user's own and may be a secret;
// none of it is ever written down in the clear. The key stops nothing that
// already runs as this user: it keeps a copied or forwarded file from saying
// what a terminal would.
const CACHE_MAGIC = Buffer.from('heluo-login-env\0', 'utf8');
const CACHE_SCHEMA = 1;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

// What an interactive login shell reads before it answers. Only the two shells
// whose files these are have their answers kept: of any other there is no
// telling what it read, and it is asked every time.
const STARTUP_FILES = {
  zsh: ['/etc/zshenv', '/etc/zprofile', '/etc/zshrc', '/etc/zlogin', '.zshenv', '.zprofile', '.zshrc', '.zlogin'],
  bash: ['/etc/profile', '/etc/bash.bashrc', '.bash_profile', '.bash_login', '.profile', '.bashrc'],
};

/**
 * The shell, the home directory and the startup files its answer depends on,
 * or null when the answer cannot be kept: a shell other than zsh or bash, or
 * no home directory to find its files in. zsh reads its own files from
 * `ZDOTDIR`: one the GUI process already carries is followed, one set inside
 * `zshenv` is not.
 */
export function loginStartupFiles(shell, env) {
  const home = typeof env.HOME === 'string' && env.HOME !== '' ? env.HOME : null;
  if (home === null) return null;
  const name = basename(shell);
  const files = STARTUP_FILES[name];
  if (files === undefined) return null;
  const dot = name === 'zsh' && typeof env.ZDOTDIR === 'string' && isAbsolute(env.ZDOTDIR) ? env.ZDOTDIR : home;
  return { shell, home, files: files.map((file) => (file.startsWith('/') ? file : join(dot, file))) };
}

/** Each file as it is now, when it was last written and how long it is; null where there is no such file. */
function stamps(files) {
  return Object.fromEntries(files.map((file) => {
    try {
      const { mtimeMs, size } = statSync(file);
      return [file, { mtimeMs, size }];
    } catch {
      return [file, null];
    }
  }));
}

const sameStamps = (left, right) => JSON.stringify(left) === JSON.stringify(right);

/** `record` sealed with `key`: the file's mark, the IV, then the ciphertext and its tag. */
function seal(key, record) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(CACHE_MAGIC);
  const text = Buffer.from(JSON.stringify(record), 'utf8');
  return Buffer.concat([CACHE_MAGIC, iv, cipher.update(text), cipher.final(), cipher.getAuthTag()]);
}

/** The record again, or null when the bytes are not this file sealed with this key. */
function unseal(key, bytes) {
  if (!bytes.subarray(0, CACHE_MAGIC.length).equals(CACHE_MAGIC)) return null;
  const body = bytes.subarray(CACHE_MAGIC.length);
  if (body.length < IV_BYTES + TAG_BYTES) return null;
  const decipher = createDecipheriv('aes-256-gcm', key, body.subarray(0, IV_BYTES));
  decipher.setAAD(CACHE_MAGIC);
  decipher.setAuthTag(body.subarray(-TAG_BYTES));
  try {
    return JSON.parse(Buffer.concat([decipher.update(body.subarray(IV_BYTES, -TAG_BYTES)), decipher.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

/** `bytes` as `path`, whole or not at all, readable by its owner alone: false when they could not be written. */
function replaceFile(path, bytes) {
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temporary, bytes, { mode: 0o600 });
    renameSync(temporary, path);
    return true;
  } catch {
    try { rmSync(temporary, { force: true }); } catch { /* the false below is the report */ }
    return false;
  }
}

/**
 * The layer the login shell adds to the environment of a start's children,
 * with the shell's last answer kept for the start after the one that asked.
 *
 * A shell with nvm, conda or oh-my-zsh takes seconds to answer, and every
 * start used to wait for it. The answer is kept under the user data and used
 * while it stands: for the same shell and home directory, while no startup
 * file of the shell was written since, and for a day. A start that uses it
 * asks nothing and leaves the asking to `refresh`, for the start after it. A
 * start that finds no answer, or none that stands, asks the shell and waits as
 * before. Windows has no login shell and keeps nothing.
 *
 * @param {{env: object, platform?: string, ask: Function, account?: Function, onFailure?: Function,
 *   cachePath: string, keyPath: string, ttlMs?: number, now?: Function, useCache?: boolean}} options
 *   `ask(args, { signal })` runs the shell once and answers `{ code, stdout, stderr }`.
 *   `useCache` false asks the shell whatever was kept; the answer is kept all the same.
 * @returns {{resolve: () => Promise<{layer: object, source: 'cache'|'live'|'fallback'|null}>,
 *   refresh: (options?: {signal?: AbortSignal}) => Promise<object|null>}}
 *   `source` says where `layer` came from: the kept answer, the shell answering
 *   now, or no answer at all (`layer` is then empty and the GUI environment
 *   stands); null where no login shell exists.
 */
export function createLoginEnvironment({
  env = process.env, platform = process.platform, ask, account = userInfo, onFailure = () => {},
  cachePath, keyPath, ttlMs = CACHE_TTL_MS, now = () => Date.now(), useCache = true,
} = {}) {
  /** The key as it lies, or null when there is none that is whole. */
  function keptKey() {
    try {
      const key = readFileSync(keyPath);
      return key.length === KEY_BYTES ? key : null;
    } catch {
      return null;
    }
  }

  /** The kept answer for a start like `startup`, while it stands; null when there is none. */
  function read(startup) {
    if (!useCache) return null;
    let record;
    try {
      const key = keptKey();
      if (key === null) return null;
      record = unseal(key, readFileSync(cachePath));
    } catch {
      // No file, or none that can be read: the shell is asked instead.
      return null;
    }
    const age = now() - record?.createdAt;
    if (record?.schema !== CACHE_SCHEMA || !(age >= 0 && age <= ttlMs)) return null;
    if (record.shell !== startup.shell || record.home !== startup.home) return null;
    if (!sameStamps(record.files, stamps(startup.files))) return null;
    // Only what a shell could have reported is used, whatever else the file says.
    return shellOverrides({}, record.overrides);
  }

  /** The key the kept answer is sealed with, made where there is none: null when none can be had. */
  function sealingKey() {
    const kept = keptKey();
    if (kept !== null) return kept;
    const fresh = randomBytes(KEY_BYTES);
    try {
      mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
      writeFileSync(keyPath, fresh, { mode: 0o600 });
      return fresh;
    } catch {
      return null;
    }
  }

  /** `layer` as the answer for the next start, when the startup files stood still while the shell was asked. */
  function write(startup, before, layer) {
    if (!sameStamps(before, stamps(startup.files))) return false;
    const key = sealingKey();
    if (key === null) return false;
    try {
      mkdirSync(dirname(cachePath), { recursive: true, mode: 0o700 });
    } catch {
      return false;
    }
    return replaceFile(cachePath, seal(key, {
      schema: CACHE_SCHEMA, shell: startup.shell, home: startup.home, files: before, createdAt: now(), overrides: layer,
    }));
  }

  /** Ask the shell, and keep what it answers for the next start; null when it answered nothing. */
  async function asked(startup, signal) {
    const before = startup === null ? null : stamps(startup.files);
    const answer = await askLoginShell({ env, platform, ask, account, onFailure, signal });
    if (answer === null) return null;
    const layer = shellOverrides(env, answer.env);
    if (startup !== null) write(startup, before, layer);
    return layer;
  }

  return {
    /** The layer for this start: the kept one while it stands, else the shell's own. */
    async resolve() {
      if (platform === 'win32') return { layer: {}, source: null };
      const shell = loginShellPath({ env, account });
      const startup = shell === '' ? null : loginStartupFiles(shell, env);
      if (startup !== null) {
        const layer = read(startup);
        if (layer !== null) return { layer, source: 'cache' };
      }
      const layer = await asked(startup);
      return layer === null ? { layer: {}, source: 'fallback' } : { layer, source: 'live' };
    },

    /**
     * The shell asked again, and its answer kept for the next start; null when
     * it gave none, and then whatever was kept is left as it is.
     */
    async refresh({ signal } = {}) {
      if (platform === 'win32') return null;
      const shell = loginShellPath({ env, account });
      const startup = shell === '' ? null : loginStartupFiles(shell, env);
      // Nothing is kept where the shell's files are unknown, so there is nothing to ask again for.
      return startup === null ? null : asked(startup, signal);
    },
  };
}
