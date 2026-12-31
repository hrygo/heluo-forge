import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { fail, ShellError } from './errors.mjs';
import { listenForCacheFlush, reportHostStartup } from './compile-cache.mjs';
import { ensureUpgradeState } from './dsh-upgrade-state.mjs';
import { APP_ARCHIVE_PARTS, DSH_ENTRY_PARTS, PRIMARY_RUNTIME_PNPM_PARTS, primaryRuntimeNodeParts } from './layout.mjs';
import { installLazyOfficeEngine } from './office-engine.mjs';
import { archiveRootOf, installPhysicalPaths } from './physical-paths.mjs';

/**
 * The one entry the shell starts whenever it needs dsh: the `heluo-desktop`
 * profile's service, and every command the installer runs. It executes as Node (`ELECTRON_RUN_AS_NODE`),
 * so nothing here imports `electron`; the real Electron process is `main.mjs`.
 */
export { EMBEDDED_ENTRY } from './layout.mjs';

const UPGRADE_STATE_REPORTED = Symbol('upgradeStateReported');

export function resolveEmbeddedTargetDshVersion(dshEntry, explicitTargetVersion) {
  if (typeof explicitTargetVersion === 'string' && explicitTargetVersion.trim() !== '') {
    return explicitTargetVersion.trim();
  }
  if (typeof dshEntry === 'string' && dshEntry !== '') {
    const candidatePkg = join(dirname(dshEntry), '..', 'package.json');
    try {
      if (existsSync(candidatePkg)) {
        const parsed = JSON.parse(readFileSync(candidatePkg, 'utf8'));
        if (typeof parsed?.version === 'string' && parsed.version.trim() !== '') {
          return parsed.version.trim();
        }
      }
    } catch {
      // Fall back to runtime-lock.json when synthetic entry has no adjacent package.json.
    }
  }
  try {
    // Packaged inside app.asar by scripts/build-desktop-installer.mjs alongside src/**/* and package.json.
    const lock = JSON.parse(readFileSync(new URL('../runtime-lock.json', import.meta.url), 'utf8'));
    if (typeof lock?.dsh?.version === 'string' && lock.dsh.version.trim() !== '') {
      return lock.dsh.version.trim();
    }
  } catch {
    // Let ensureUpgradeState fail closed if version still cannot be determined.
  }
  return '';
}

/**
 * How dsh reaches pnpm for every package operation: the Node and the pnpm of
 * the primary runtime the app ships, as one plain child process. Left to
 * itself dsh looks for a `pnpm` on PATH, so a machine without one could not
 * install the enterprise plugin. The payload's Node — the interpreter its own
 * tools run — is the interpreter here too, so the app keeps a single copy of
 * pnpm and no `ELECTRON_RUN_AS_NODE` switch: the binary is a Node already.
 * Nothing is added to the environment; dsh merges what is here itself.
 *
 * @param {{nodeEntry: string, pnpmEntry: string}} input
 *   `nodeEntry` is the payload's Node binary; `pnpmEntry` is its `bin/pnpm.mjs`.
 */
export function packageManagerFor({ nodeEntry, pnpmEntry }) {
  if (typeof nodeEntry !== 'string' || nodeEntry === '' || typeof pnpmEntry !== 'string' || pnpmEntry === '') {
    fail('BAD_ARGUMENT', 'the package manager needs the bundled runtime Node and its pnpm entry');
  }
  return { command: nodeEntry, args: [pnpmEntry], env: {} };
}

/** `import()` of the dsh entry; an injection point for the offline tests. */
const loadEntry = (path) => import(pathToFileURL(path).href);

/**
 * Run the dsh command line with the app's package
 * manager. dsh's public entry takes the package manager as an option, which is
 * how the install reaches pnpm: nothing of dsh is modified or wrapped.
 *
 * @param {{dshEntry: string, nodeEntry: string, pnpmEntry: string, resourcesPath?: string,
 *   dshHome?: string, env?: Record<string, string|undefined>, home?: string,
 *   targetDshVersion?: string, appVersion?: string, checkUpgradeState?: Function,
 *   writeStderr?: Function, install?: Function, installOfficeEngine?: Function,
 *   load?: Function, writeProbe?: Function, ipc?: object}} input
 *   `install`, `installOfficeEngine`, `checkUpgradeState`, and `load` are injection points for tests.
 */
export async function runEmbeddedCli({
  dshEntry,
  nodeEntry,
  pnpmEntry,
  resourcesPath,
  dshHome,
  env,
  home,
  targetDshVersion,
  appVersion,
  checkUpgradeState,
  writeStderr = (line) => process.stderr.write(line),
  install = installPhysicalPaths,
  installOfficeEngine = installLazyOfficeEngine,
  load = loadEntry,
  writeProbe = (line) => process.stdout.write(line),
  ipc = process,
}) {
  // Before any of dsh is linked. A builtin's named exports are bound to the
  // functions an importer finds at that moment, so a runtime loaded from inside
  // the archive must have the physical path layer in place first.
  const hostProcessInitMs = Math.max(0, Math.round(process.uptime() * 1000));
  const hookStart = performance.now();
  const archiveRoot = archiveRootOf(dshEntry);
  if (archiveRoot !== null) install({ archiveRoot });
  const resolvedResources = resourcesPath ?? (archiveRoot !== null ? dirname(archiveRoot) : process.resourcesPath);
  if (typeof resolvedResources === 'string' && resolvedResources !== '') {
    installOfficeEngine({ resourcesPath: resolvedResources });
  }
  const hostHookSetupMs = Math.max(0, Math.round(performance.now() - hookStart));

  // The snapshot gate is the default for any real embedded entry, including when a
  // test or wrapper injects `load`; only a non-existent synthetic path skips it unless
  // an explicit gate, DSH_HOME or version input was supplied.
  const shouldRunUpgradeGate = checkUpgradeState !== undefined
    || dshHome !== undefined
    || env !== undefined
    || home !== undefined
    || targetDshVersion !== undefined
    || (typeof dshEntry === 'string' && dshEntry !== '' && existsSync(dshEntry));

  if (shouldRunUpgradeGate) {
    const gate = checkUpgradeState ?? ensureUpgradeState;
    const resolvedTargetVersion = resolveEmbeddedTargetDshVersion(dshEntry, targetDshVersion);
    try {
      await gate({
        dshHome,
        ...(env === undefined ? {} : { env }),
        ...(home === undefined ? {} : { home }),
        profile: 'heluo-desktop',
        targetDshVersion: resolvedTargetVersion,
        ...(appVersion === undefined ? {} : { appVersion }),
      });
    } catch (error) {
      const subCode = typeof error?.code === 'string' && /^UPGRADE_STATE_[A-Z0-9_]+$/u.test(error.code)
        ? error.code
        : 'UPGRADE_STATE_FAILED';
      const rawDetail = String(error?.message ?? '').replace(/[\r\n]+/gu, ' ').trim();
      const detail = rawDetail || 'upgrade state snapshot failed; existing data has not been migrated';
      writeStderr(`UPGRADE_STATE_FAILED ${subCode}: ${detail}\n`);
      process.exitCode = 1;
      // Only the gate's own UPGRADE_STATE_* codes are stable markers; raw filesystem
      // codes (EACCES, EIO, ...) are reclassified so callers can trust the prefix.
      const wrapped = error instanceof ShellError && error.code === subCode
        ? error
        : new ShellError(subCode, detail);
      Object.defineProperty(wrapped, UPGRADE_STATE_REPORTED, { value: true });
      throw wrapped;
    }
  }

  const loadStart = performance.now();
  const entry = await load(dshEntry);
  // The pinned entry can load in under one millisecond. The imports inside
  // runCli happen later and remain part of the wider Host readiness interval.
  const hostModuleLoadUs = Math.round((performance.now() - loadStart) * 1000);
  if (typeof entry?.runCli !== 'function') fail('EMBEDDED_RUNTIME_MISSING', 'the embedded runtime does not provide the command line entry');
  const options = { packageManager: packageManagerFor({ nodeEntry, pnpmEntry }) };
  if (process.argv[2] !== '--heluo-verify') {
    if (ipc.connected && process.argv[2] === '--profile' && process.argv.includes('--no-open')) {
      const enabled = reportHostStartup(ipc, hostModuleLoadUs, { hostProcessInitMs, hostHookSetupMs });
      if (process.platform === 'win32' && enabled) {
        const detach = listenForCacheFlush(ipc);
        try { return await entry.runCli(options); } catch (error) { detach(); throw error; }
      }
    }
    return entry.runCli(options);
  }

  // Only the shell's read-only preflight shares a process. The pinned CLI returns
  // from --version after printing its real version, leaving the loader unstarted.
  const argv = process.argv;
  const dump = argv.slice(3);
  if (dump[0] !== '--profile' || dump[1] !== 'heluo-desktop' || dump.at(-1) !== '--dump-config'
      || !(dump.length === 3 || (dump.length === 5 && dump[2] === '--patch'))) {
    fail('BAD_ARGUMENT', 'invalid desktop verification command');
  }
  try {
    process.argv = [...argv.slice(0, 2), '--version'];
    await entry.runCli(options);
    if (process.exitCode) fail('HOST_VERSION_UNVERIFIED', 'embedded host version check failed');
    writeProbe(`heluo-version-ms=${Math.round(performance.now())}\n`);
    process.argv = [...argv.slice(0, 2), ...dump];
    const dumpStart = performance.now();
    await entry.runCli(options);
    writeProbe(`\nheluo-dump-ms=${Math.round(performance.now() - dumpStart)}\n`);
  } finally {
    process.argv = argv;
  }
}

/**
 * Where the packaged app keeps the three entries; outside it there is nothing
 * to run. All are looked for before anything is imported, so a missing one is
 * refused as such, not reported as a load error. The embedded runtime is inside
 * the archive; the bundled runtime it uses for pnpm travels unpacked beside it.
 */
function entryPaths() {
  const resources = process.resourcesPath;
  if (typeof resources !== 'string' || resources === '') {
    fail('EMBEDDED_RUNTIME_MISSING', 'this entry runs only from the packaged application');
  }
  const paths = {
    dshEntry: join(resources, ...APP_ARCHIVE_PARTS, ...DSH_ENTRY_PARTS),
    nodeEntry: join(resources, ...primaryRuntimeNodeParts(process.platform)),
    pnpmEntry: join(resources, ...PRIMARY_RUNTIME_PNPM_PARTS),
  };
  if (!existsSync(paths.dshEntry) || !existsSync(paths.nodeEntry) || !existsSync(paths.pnpmEntry)) {
    fail('EMBEDDED_RUNTIME_MISSING', 'this entry runs only from the packaged application: the embedded runtime, or the bundled runtime its pnpm runs from, is missing');
  }
  return paths;
}

if (import.meta.main) {
  Promise.resolve()
    .then(entryPaths)
    .then((paths) => runEmbeddedCli(paths))
    .catch((error) => {
      // What the command printed is on the streams already; this is only why it ended.
      if (!error?.[UPGRADE_STATE_REPORTED]) {
        process.stderr.write(`${error?.stack ?? String(error)}\n`);
      }
      process.exitCode = 1;
    });
}
