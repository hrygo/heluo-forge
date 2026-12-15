import { spawn as nodeSpawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';

/**
 * Run one command to completion and report what happened: `{ code, stdout,
 * stderr }`. A command that cannot start, times out or is cancelled resolves
 * with a non-zero code rather than throwing, so callers branch on one shape.
 * A cancelled child must close before its owner can proceed.
 * The command is never run through a shell. What a command prints is kept up
 * to `MAX_CAPTURE` per stream, the end first: an error is at the end, and a
 * command that talks too much must not take the shell's memory with it.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{timeout?: number, env?: object, input?: string, cwd?: string, signal?: AbortSignal, windowsHide?: boolean, spawn?: Function}} [options]
 *   `spawn` is an injection point for tests.
 */
export const MAX_CAPTURE = 1024 * 1024;

export function runCommand(command, args, { timeout, env, input, cwd, signal, windowsHide, spawn: spawnImpl = nodeSpawn } = {}) {
  if (signal?.aborted) return Promise.resolve({ code: 1, stdout: '', stderr: 'the command was cancelled' });
  return new Promise((settle) => {
    let timer;
    let stdout = '';
    let stderr = '';
    let failed = false;
    const abort = () => {
      clearTimeout(timer);
      stderr = keepEnd(`${stderr}the command was cancelled`);
      child.kill('SIGKILL');
    };
    const finish = (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      settle({ code: !failed && !signal?.aborted && typeof code === 'number' ? code : 1, stdout, stderr });
    };
    let child;
    try {
      child = spawnImpl(command, args, { cwd, env, shell: false, stdio: ['pipe', 'pipe', 'pipe'], ...(windowsHide === undefined ? {} : { windowsHide }) });
    } catch (error) {
      stderr = `the command could not be started (${error?.code ?? error?.message ?? 'UNKNOWN'})`;
      finish(1);
      return;
    }
    if (timeout !== undefined) {
      timer = setTimeout(() => {
        stderr = keepEnd(`${stderr}the command did not finish within ${timeout} ms and was killed`);
        child.kill('SIGKILL');
      }, timeout);
    }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout = keepEnd(stdout + chunk);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = keepEnd(stderr + chunk);
    });
    child.on('error', (error) => {
      failed = true;
      stderr = keepEnd(stderr + (error?.message ?? ''));
      // With an owner awaiting cancellation, an error is not proof of closure.
      if (signal === undefined) finish(1);
    });
    child.on('close', finish);
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

const keepEnd = (text) => (text.length > MAX_CAPTURE ? text.slice(-MAX_CAPTURE) : text);

/**
 * The `exec` handed to the installer when it must use the embedded runtime:
 * the Electron binary runs as Node with the shell's entry (`embedded-cli.mjs`,
 * which runs dsh with the bundled pnpm) ahead of the arguments. The installer
 * is given that same binary as `--dsh`, and any other command it tries is
 * refused, so no dsh from elsewhere can be reached.
 *
 * @param {{command: string, entry: string, env?: object, spawn?: Function}} input
 */
export function embeddedExec({ command, entry, env = {}, spawn: spawnImpl = nodeSpawn }) {
  return (bin, args, options = {}) => {
    if (bin !== command) {
      return Promise.resolve({ code: 1, stdout: '', stderr: 'the embedded runtime runs only from the shell' });
    }
    return runCommand(command, [entry, ...args], {
      timeout: options.timeout,
      cwd: options.cwd,
      input: options.input,
      signal: options.signal,
      env: { ...env, ...options.env, ELECTRON_RUN_AS_NODE: '1' },
      spawn: spawnImpl,
    });
  };
}

/**
 * Why `script` is not a script of `profileDir`, or null when it is one: a
 * regular file (the last component not a link) whose path stays inside the
 * profile directory. Containment is on the path, not on where a link points:
 * pnpm lays a profile's packages out with links along the way.
 */
function profileScriptProblem(profileDir, script) {
  if (typeof profileDir !== 'string' || profileDir === '') return 'there is no profile directory';
  if (typeof script !== 'string' || script === '' || !isAbsolute(script)) return 'not an absolute path';
  if (!resolve(script).startsWith(resolve(profileDir) + sep)) return 'outside the profile directory';
  try {
    if (!lstatSync(script).isFile()) return 'not a regular file';
  } catch {
    return 'not a regular file';
  }
  return null;
}

/**
 * The `scriptExec` handed to the installer for the plugin's own CLI: the app's
 * binary as Node, running the script the installer named — with nothing put in
 * front of it. The dsh entry must not be there: that entry is for dsh's own
 * command line, and dsh would read a script's path as a profile name.
 *
 * The installer decides which script it runs; this executor decides where that
 * script may be: a script of the profile the shell initializes, and no other.
 * Anything else is refused, so a call cannot reach a dsh entry or a file
 * outside the profile through this channel.
 *
 * @param {{command: string, profileDir: string, env?: object, spawn?: Function}} input
 */
export function embeddedScriptExec({ command, profileDir, env = {}, electronAsNode = true, spawn: spawnImpl = nodeSpawn }) {
  return (args, options = {}) => {
    const script = Array.isArray(args) && typeof args[0] === 'string' ? args[0] : '';
    if (profileScriptProblem(profileDir, script) !== null) {
      return Promise.resolve({ code: 1, stdout: '', stderr: 'the embedded runtime runs only a script of the profile it initializes' });
    }
    const childEnv = { ...env, ...options.env };
    if (electronAsNode) childEnv.ELECTRON_RUN_AS_NODE = '1';
    else delete childEnv.ELECTRON_RUN_AS_NODE;
    return runCommand(command, args, {
      timeout: options.timeout,
      cwd: options.cwd,
      input: options.input,
      env: childEnv,
      spawn: spawnImpl,
    });
  };
}

const TOOLCHAIN_PACKAGE_SLUG = /^[a-z0-9][a-z0-9-]*$/u;
const WINDOWS_NPM_CMD_LINE = /^npm (?:view @cli-tools\/[a-z0-9][a-z0-9-]* version --json|install -g @cli-tools\/[a-z0-9][a-z0-9-]*@latest)$/u;

function allowedToolchainCommand(bin, args, platform) {
  if (typeof bin !== 'string' || bin.trim() === '' || !Array.isArray(args)) return false;
  if (args.length === 1 && args[0] === '--version') return true;
  if (platform === 'win32') {
    return /(?:^|[\\/])cmd(?:\.exe)?$/iu.test(bin)
      && args.length === 4
      && args[0] === '/d' && args[1] === '/s' && args[2] === '/c'
      && typeof args[3] === 'string' && WINDOWS_NPM_CMD_LINE.test(args[3]);
  }
  if (bin !== 'npm') return false;
  if (args.length === 4 && args[0] === 'view' && args[2] === 'version' && args[3] === '--json') {
    const match = /^@cli-tools\/([a-z0-9][a-z0-9-]*)$/u.exec(args[1] ?? '');
    return match !== null && TOOLCHAIN_PACKAGE_SLUG.test(match[1]);
  }
  if (args.length === 3 && args[0] === 'install' && args[1] === '-g') {
    const match = /^@cli-tools\/([a-z0-9][a-z0-9-]*)@latest$/u.exec(args[2] ?? '');
    return match !== null && TOOLCHAIN_PACKAGE_SLUG.test(match[1]);
  }
  return false;
}

/**
 * Controlled executor for external engineering CLI toolchain probes and
 * npm global updates: no shell is ever opened (`shell: false`), no Electron
 * node-mode override is injected, and only CLI `--version` probes or exact
 * `@cli-tools/*` npm view/install operations are accepted.
 */
export function embeddedToolchainExec({ env = {}, platform = process.platform, spawn: spawnImpl = nodeSpawn } = {}) {
  return (bin, args, options = {}) => {
    if (!allowedToolchainCommand(bin, args, platform)) {
      return Promise.resolve({
        code: 1,
        stdout: '',
        stderr: 'the toolchain executor permits only CLI version probes and @cli-tools npm operations',
      });
    }
    return runCommand(bin, args, {
      timeout: options.timeout,
      cwd: options.cwd,
      signal: options.signal,
      env: { ...env, ...options.env },
      spawn: spawnImpl,
    });
  };
}
