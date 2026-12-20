#!/usr/bin/env node
/**
 * Install the release build toolchain through a versioned, isolated pnpm store.
 *
 * A restored store is accepted only when a frozen offline install and
 * `pnpm store status` both succeed. A corrupt or incomplete store is removed,
 * node_modules is cleared, and the install is rebuilt from the registry. The
 * result, duration and rebuild reason are written to the job summary.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export class ReleaseToolchainError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ReleaseToolchainError';
  }
}

function defaultRun(args, cwd) {
  return execFileSync('pnpm', args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

function summary(path, lines) {
  if (typeof path !== 'string' || path === '') return;
  appendFileSync(path, ['### Release pnpm store', '', ...lines, ''].join('\n'));
}

export function installReleaseToolchain({
  storeDir,
  cacheHit = false,
  cwd = process.cwd(),
  nodeModules = join(cwd, 'node_modules'),
  summaryPath = process.env.GITHUB_STEP_SUMMARY,
  run = defaultRun,
  clock = () => performance.now(),
}) {
  if (typeof storeDir !== 'string' || storeDir.trim() === '') throw new ReleaseToolchainError('store directory is required');
  const started = clock();
  const store = resolve(storeDir);
  const modules = resolve(nodeModules);
  const hit = cacheHit === true || cacheHit === 'true';
  const invoke = (args) => run(args, cwd);
  const install = (mode) => invoke([
    'install',
    '--frozen-lockfile',
    '--verify-store-integrity',
    ...(mode === 'offline' ? ['--offline', '--frozen-store'] : []),
    '--store-dir',
    store,
  ]);
  const verify = () => invoke(['store', 'status', '--store-dir', store]);

  let verification = hit ? 'passed' : 'not-restored';
  let rebuilt = !hit;
  let rebuildReason = hit ? 'none' : 'cache miss';

  if (hit) {
    try {
      install('offline');
      verify();
      console.log('[release-toolchain] restored pnpm store verified offline');
    } catch {
      verification = 'failed';
      rebuilt = true;
      rebuildReason = 'offline verification failed';
      console.error('[release-toolchain] restored pnpm store failed verification; rebuilding from registry');
      rmSync(store, { recursive: true, force: true });
      rmSync(modules, { recursive: true, force: true });
      install('online');
      verify();
    }
  } else {
    install('online');
    verify();
    console.log('[release-toolchain] pnpm store cache miss; built and verified from registry');
  }

  const elapsedMs = Math.round(clock() - started);
  const result = { cacheHit: hit, verification, rebuilt, rebuildReason, elapsedMs };
  summary(summaryPath, [
    `- cache-hit: ${hit}`,
    `- verification: ${verification}`,
    `- rebuilt: ${rebuilt}`,
    `- rebuild-reason: ${rebuildReason}`,
    `- elapsed-ms: ${elapsedMs}`,
  ]);
  return result;
}

export function parseArguments(argv) {
  const options = { storeDir: undefined, cwd: process.cwd(), json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    const key = new Map([['--store-dir', 'storeDir'], ['--cwd', 'cwd']]).get(argument);
    if (key === undefined) throw new ReleaseToolchainError(`unknown argument: ${argument}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new ReleaseToolchainError(`${argument} requires a value`);
    options[key] = value;
    index += 1;
  }
  if (options.storeDir === undefined) throw new ReleaseToolchainError('--store-dir is required');
  return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const result = installReleaseToolchain({
      ...options,
      cacheHit: process.env.PNPM_STORE_CACHE_HIT,
    });
    if (process.argv.includes('--json')) process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
