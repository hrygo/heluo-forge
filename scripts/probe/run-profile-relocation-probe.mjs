#!/usr/bin/env node
/**
 * Spike probe for the pre-assembled profile (#982, workflow B1): does a profile
 * installed on one machine keep working after it is moved to another?
 *
 * In two throwaway homes under one temporary directory:
 *   1. create `heluo-desktop` with the pinned dsh and install the enterprise
 *      bundle from an archive staged the way the desktop installer stages it;
 *   2. list the files of that profile which name the machine they were made on;
 *   3. copy the profile and its archives to the second home — not the pnpm store,
 *      as on a machine that never installed anything — and ask pnpm to install:
 *      the untouched copy is refused;
 *   4. rewrite the paths naming the first home and its store, ask again: pnpm
 *      finds nothing to do;
 *   5. add one more plugin to the moved profile: the base's files stay as they are.
 * Each command's duration is reported, so a slow platform can say where time goes.
 *
 * It runs the plain Node CLI of the pinned dsh (not the desktop's Electron/ASAR
 * layout) and the pnpm this repository's `packageManager` pins:
 *
 *   DSH_NODE_MODULES=<node_modules holding @deepseek-ai/dsh> \
 *   PNPM_MJS=<that pnpm package's bin/pnpm.mjs> \
 *   node scripts/probe/run-profile-relocation-probe.mjs [--keep] [--bundle <tgz>] [--extension <tgz>]
 *
 * Without `--bundle` / `--extension` both tarballs are built from the working
 * tree. Nothing of the user's is read or written: HOME, DSH_HOME, the XDG and
 * local-app-data directories, the pnpm store and the temporary directory all
 * live under the one temporary directory, the registry points at a closed port
 * and every package operation is offline. The exit code is 0 when every fact
 * holds, 1 when one does not, and 2 when the probe did not get as far as asking.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBundle } from '../build-enterprise-bundle.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const usage = 'this probe needs the pinned dsh as a plain Node package and the pinned pnpm:\n'
  + '  DSH_NODE_MODULES=<node_modules holding @deepseek-ai/dsh> PNPM_MJS=<pnpm package>/bin/pnpm.mjs node scripts/probe/run-profile-relocation-probe.mjs';
/** Leave at once, with the reason on stderr: a probe that cannot ask must not look like one that answered no. */
const stop = (message) => {
  console.error(message);
  process.exit(2);
};

const arguments_ = process.argv.slice(2);
const keep = arguments_.includes('--keep');
const tarballOf = (flag) => {
  const at = arguments_.indexOf(flag);
  return at === -1 ? null : resolve(arguments_[at + 1] ?? stop(`${flag} needs a tarball path`));
};
const bundleOption = tarballOf('--bundle');
const extensionOption = tarballOf('--extension');

const profile = 'heluo-desktop';
const basePackage = '@heluo/forge-enterprise-bundle';
const extensionPackage = '@heluo/forge-plugin-skills-manager';
const pinnedDsh = readFileSync(join(repo, '.dsh-version'), 'utf8').trim();
const pinnedPnpm = /pnpm@(\d+\.\d+\.\d+)/u.exec(JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).packageManager)?.[1] ?? '';

const modules = process.env.DSH_NODE_MODULES ?? '';
if (modules === '' || !existsSync(join(modules, '@deepseek-ai', 'dsh', 'package.json'))) stop(`DSH_NODE_MODULES does not hold @deepseek-ai/dsh\n${usage}`);
const dshEntry = join(resolve(modules), '@deepseek-ai', 'dsh', 'lib', 'bin.js');
const dshVersion = JSON.parse(readFileSync(join(dirname(dshEntry), '..', 'package.json'), 'utf8')).version;
if (dshVersion !== pinnedDsh) stop(`the probe runs the pinned dsh ${pinnedDsh}; DSH_NODE_MODULES holds ${dshVersion}`);
const pnpmMjs = process.env.PNPM_MJS ?? '';
if (pnpmMjs === '' || !existsSync(pnpmMjs)) stop(`PNPM_MJS does not name the pinned pnpm's bin/pnpm.mjs\n${usage}`);

const dir = mkdtempSync(join(tmpdir(), 'forge-profile-relocation-'));
const windows = process.platform === 'win32';
const evidence = {
  probe: 'forge-profile-relocation',
  startedAt: new Date().toISOString(),
  scope: 'profile relocation between two machines, NOT enterprise IAM, keychain or registry acceptance',
  env: { profile, platform: `${process.platform}-${process.arch}`, node: process.version, dsh: dshVersion, pnpm: pinnedPnpm },
  steps: [],
  ok: true,
};
const record = (id, ok, detail = {}) => {
  evidence.steps.push({ id, ok, ...detail });
  if (!ok) evidence.ok = false;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id}${ok ? '' : ` ${JSON.stringify(detail)}`}`);
};

const systemPath = [dirname(process.execPath), windows ? `${process.env.SystemRoot}\\System32` : '/usr/bin', windows ? '' : '/bin']
  .filter((part) => part !== '' && part !== undefined).join(delimiter);
const shims = join(dir, 'bin');
mkdirSync(shims);
// dsh looks for pnpm on PATH; the one it must find is the pinned package's own entry.
writeFileSync(join(shims, windows ? 'pnpm.cmd' : 'pnpm'), windows
  ? `@"${process.execPath}" "${resolve(pnpmMjs)}" %*\r\n`
  : `#!/bin/sh\nexec "${process.execPath}" "${resolve(pnpmMjs)}" "$@"\n`, { mode: 0o700 });

/** One machine: its own home, dsh home, store and configuration directories, and nothing inherited. */
function machine(tag) {
  const home = join(dir, `home${tag}`);
  const xdg = join(dir, `xdg${tag}`);
  const localAppData = join(home, 'AppData', 'Local');
  for (const path of [home, join(home, '.dsh'), join(xdg, 'config'), join(xdg, 'data'), join(xdg, 'cache'), join(xdg, 'tmp'), join(xdg, 'npm-cache'), localAppData]) {
    mkdirSync(path, { recursive: true });
  }
  const npmrc = join(xdg, 'empty-npmrc');
  writeFileSync(npmrc, '', { mode: 0o600 });
  const paths = { home, dshHome: join(home, '.dsh'), xdg, localAppData, profile: join(home, '.dsh', 'profiles', profile) };
  const env = {
    PATH: `${shims}${delimiter}${systemPath}`,
    HOME: home, USERPROFILE: home,
    DSH_HOME: paths.dshHome, DSH_TELEMETRY_DISABLED: '1',
    XDG_CONFIG_HOME: join(xdg, 'config'), XDG_DATA_HOME: join(xdg, 'data'), XDG_CACHE_HOME: join(xdg, 'cache'),
    LOCALAPPDATA: localAppData, APPDATA: join(home, 'AppData', 'Roaming'),
    TMPDIR: join(xdg, 'tmp'), TEMP: join(xdg, 'tmp'), TMP: join(xdg, 'tmp'),
    npm_config_cache: join(xdg, 'npm-cache'), npm_config_userconfig: npmrc, npm_config_globalconfig: npmrc, npm_config_update_notifier: 'false',
    pnpm_config_userconfig: npmrc, pnpm_config_globalconfig: npmrc, pnpm_config_offline: 'true', pnpm_config_ignore_scripts: 'true',
    ...(windows ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT } : {}),
  };
  return { ...paths, env };
}
const A = machine('A');
const B = machine('B');
const started = Date.now();
const timed = (begin) => ({ ms: Date.now() - begin });
const dsh = (target, args, cwd = target.profile) => {
  const begin = Date.now();
  const result = spawnSync(process.execPath, [dshEntry, ...args], { cwd, env: target.env, encoding: 'utf8', timeout: 300_000 });
  return { code: result.status, signal: result.signal, output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`, ...timed(begin) };
};
const pnpmErrorCode = (output) => /ERR_PNPM_[A-Z0-9_]+/u.exec(output)?.[0] ?? null;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const walk = (root) => readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
  const path = join(root, entry.name);
  return entry.isDirectory() ? walk(path) : [path];
});
/** Path, size and modification time of every file below `root`: what a rewrite of the base would change. */
const inventory = (root) => Object.fromEntries(walk(root).map((path) => [relative(root, path), `${lstatSync(path).size}:${Math.trunc(lstatSync(path).mtimeMs)}`]));

/** Put a tarball where the desktop installer keeps it, so the profile refers to it by that path. */
const stage = (target, tarball) => {
  const directory = join(target.dshHome, 'enterprise-archives', sha256(readFileSync(tarball)).slice(0, 12), 'enterprise-plugin');
  mkdirSync(directory, { recursive: true });
  const staged = join(directory, basename(tarball));
  cpSync(tarball, staged);
  return staged;
};

/** A probe that stopped before asking leaves nothing behind either. */
const stopHere = (message) => {
  rmSync(dir, { recursive: true, force: true });
  stop(message);
};

let bundle = bundleOption;
let extension = extensionOption;
if (bundle === null || extension === null) {
  try {
    const destination = join(dir, 'bundles');
    bundle ??= buildBundle({ root: repo, entry: basePackage, destination }).tarball;
    extension ??= buildBundle({ root: repo, entry: extensionPackage, destination }).tarball;
  } catch (error) {
    stopHere(`could not build the tarballs from the working tree: ${error?.message ?? error}`);
  }
}
if (!existsSync(bundle) || !existsSync(extension)) stopHere('--bundle and --extension must name tarballs that exist');

try {
  // 1. A first run on the first machine.
  const baseIn = (target) => join(target.profile, 'node_modules', ...basePackage.split('/'));
  const create = dsh(A, ['--profile', profile, '--from-default-profile', 'web', '--dump-config'], A.dshHome);
  const bundleTarball = stage(A, bundle);
  const install = dsh(A, ['plugin', '--profile', profile, 'add', bundleTarball, '--offline', '--ignore-scripts']);
  const base = baseIn(A);
  record('fresh-install-succeeds', create.code === 0 && install.code === 0 && existsSync(join(base, 'package.json')), {
    createProfileMs: create.ms, installMs: install.ms, ...(install.code === 0 ? {} : { output: install.output.slice(-600) }),
  });

  // 2. What in that profile names the machine it was made on.
  const machineSpecific = walk(A.profile).filter((path) => {
    const text = readFileSync(path, 'utf8');
    return text.includes(A.home) || text.includes(A.xdg) || text.includes(A.localAppData);
  }).map((path) => relative(A.profile, path)).sort();
  record('profile-names-its-machine', machineSpecific.length > 0, {
    files: walk(A.profile).length, baseFiles: walk(base).length, namingTheMachine: machineSpecific,
  });

  // 3. The same profile on a second machine, copied as it is.
  cpSync(A.dshHome, B.dshHome, { recursive: true, preserveTimestamps: true });
  const untouched = dsh(B, ['plugin', '--profile', profile, 'install', '--offline', '--ignore-scripts']);
  record('untouched-copy-is-refused', untouched.code !== 0 && pnpmErrorCode(untouched.output) !== null, {
    ms: untouched.ms, exit: untouched.code, pnpm: pnpmErrorCode(untouched.output),
  });

  // 4. The same copy with every path that named the first machine naming the second one.
  const storeBegin = Date.now();
  const store = spawnSync(process.execPath, [resolve(pnpmMjs), 'store', 'path'], { cwd: B.profile, env: B.env, encoding: 'utf8' });
  const storeDir = (store.stdout ?? '').trim().split(/\r?\n/u).at(-1) ?? '';
  const escaped = (path) => JSON.stringify(path).slice(1, -1);
  // A path can be written plainly or as a JSON string (the separator escaped on Windows); both forms move.
  const relocate = (text, from, to) => [from, escaped(from)]
    .reduce((current, form, at) => current.replaceAll(form, [to, escaped(to)][at]), text);
  for (const rel of machineSpecific) {
    const path = join(B.profile, rel);
    let text = relocate(relocate(relocate(readFileSync(path, 'utf8'), A.home, B.home), A.xdg, B.xdg), A.localAppData, B.localAppData);
    if (rel === join('node_modules', '.modules.yaml') && storeDir !== '') {
      text = `${JSON.stringify({ ...JSON.parse(text), storeDir }, null, 2)}\n`;
    }
    writeFileSync(path, text);
  }
  const settled = dsh(B, ['plugin', '--profile', profile, 'install', '--offline', '--ignore-scripts']);
  record('relocated-copy-is-up-to-date', storeDir !== '' && settled.code === 0 && /Already up to date/iu.test(settled.output), {
    storeProbeMs: timed(storeBegin).ms, installMs: settled.ms, ...(settled.code === 0 ? {} : { output: settled.output.slice(-600) }),
  });

  // 5. One more plugin on the moved profile: the base is reused, not written again.
  const before = inventory(baseIn(B));
  const countBefore = walk(join(B.profile, 'node_modules')).length;
  const extensionTarball = stage(B, extension);
  const add = dsh(B, ['plugin', '--profile', profile, 'add', extensionTarball, '--offline', '--ignore-scripts']);
  const after = inventory(baseIn(B));
  const rewritten = Object.keys(before).filter((path) => after[path] !== before[path]);
  const filesAfter = walk(join(B.profile, 'node_modules')).length;
  record('relocated-copy-adds-without-rewriting-base',
    add.code === 0 && rewritten.length === 0 && Object.keys(after).length === Object.keys(before).length && filesAfter > countBefore, {
      addMs: add.ms, baseFiles: Object.keys(before).length, filesBefore: countBefore, filesAfter, rewritten: rewritten.slice(0, 10),
      ...(add.code === 0 ? {} : { output: add.output.slice(-600) }),
    });
} catch (error) {
  record('probe-completed', false, { error: error?.message ?? String(error) });
}

evidence.finishedAt = new Date().toISOString();
evidence.totalMs = Date.now() - started;
writeFileSync(join(dir, 'profile-relocation.json'), `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`evidence: ${join(dir, 'profile-relocation.json')}`);
if (evidence.ok && !keep) rmSync(dir, { recursive: true, force: true });
else console.log(`kept: ${dir}`);
if (!evidence.ok) process.exitCode = 1;
