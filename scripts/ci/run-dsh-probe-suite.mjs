import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { readDshVersion } from '../lib/dsh-version.mjs';

export const DSH_PROBE_MODES = Object.freeze(['contract', 'rehearsal']);
export const DSH_PROBE_CACHE_MODES = Object.freeze(['on', 'off']);
// Longest first: Node starts up to L1_TEST_CONCURRENCY files at once, so the
// longest file must be in the first batch or it alone extends the wall clock.
export const L1_TEST_FILES = Object.freeze([
  'tests/forge-egm-host.test.mjs',
  'tests/forge-enterprise-host.test.mjs',
  'tests/forge-enterprise-host-offline-suite.test.mjs',
  'tests/forge-enterprise-host-management.test.mjs',
  'tests/forge-enterprise-host-iam.test.mjs',
  'tests/forge-enterprise-host-market-zones.test.mjs',
  'tests/forge-enterprise-host-cli.test.mjs',
  'tests/forge-enterprise-host-cli-web.test.mjs',
  'tests/forge-enterprise-host-runtime.test.mjs',
  'tests/forge-enterprise-host-market.test.mjs',
  'tests/forge-enterprise-host-offline.test.mjs',
  'tests/forge-enterprise-host-offline-v1.test.mjs',
  'tests/forge-enterprise-host-xiaoyuan.test.mjs',
  'tests/forge-enterprise-host-teamflow-headless.test.mjs',
  'tests/host-probe.test.mjs',
]);
// Each file starts one or more DSH Host processes. Six keeps the L1 critical
// path within the four-vCPU runner's budget without the oversubscription seen
// at eight; the Host fixture also allows 60s for a contended child process.
export const L1_TEST_CONCURRENCY = Math.min(6, L1_TEST_FILES.length);
export const L2_PROFILES = Object.freeze(['web', 'sdk']);
const HOST_TEST_BUNDLES_SCRIPT = 'scripts/ci/prepare-host-test-bundles.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const probePrefix = 'dsh-probe-suite-';

function readRuntimePnpmVersion(root) {
  const lock = JSON.parse(readFileSync(join(root, 'services/forge-desktop/runtime-lock.json'), 'utf8'));
  const version = lock?.pnpm?.version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/u.test(version)) {
    throw new Error('services/forge-desktop/runtime-lock.json has an invalid pnpm version');
  }
  return version;
}

function defaultRun({ command, args, cwd, env, capture = false }) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (capture) {
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
  }
  return result;
}

function safeRemoveProbeDirectory(directory, root) {
  const absolute = resolve(directory);
  const parent = resolve(root);
  if (dirname(absolute) !== parent || !basename(absolute).startsWith(probePrefix)) {
    throw new Error(`refusing to remove unexpected DSH probe directory: ${absolute}`);
  }
  if (!existsSync(absolute)) return;
  if (lstatSync(absolute).isSymbolicLink()) {
    throw new Error(`refusing to follow a symlinked DSH probe directory: ${absolute}`);
  }
  rmSync(absolute, { recursive: true, force: true });
}

function resetDirectory(directory) {
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
}

function cleanProbeEnvironment(probeDir, sourceEnv) {
  const home = join(probeDir, 'home');
  const env = {
    PATH: [join(probeDir, 'node_modules', '.bin'), sourceEnv.PATH].filter(Boolean).join(delimiter),
    HOME: home,
    USERPROFILE: home,
    DSH_TELEMETRY_MODE: 'DISABLED',
  };
  for (const key of ['TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT']) {
    if (sourceEnv[key]) env[key] = sourceEnv[key];
  }
  return env;
}

function npmInstallArgs({ probeDir, cacheDir, preferOffline, dshVersion, pnpmVersion }) {
  return [
    'install',
    '--prefix', probeDir,
    '--cache', cacheDir,
    '--registry=https://registry.npmjs.org',
    '--no-package-lock',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    ...(preferOffline ? ['--prefer-offline'] : []),
    `@deepseek-ai/dsh@${dshVersion}`,
    `pnpm@${pnpmVersion}`,
  ];
}

export function formatDshProbeSummary(result) {
  return [
    '### DSH probe suite result',
    '',
    '| Item | Value |',
    '| --- | --- |',
    `| mode | \`${result.mode}\` |`,
    `| cache | \`${result.cache}\` |`,
    `| cache-hit | \`${result.cacheHit}\` |`,
    `| cache-integrity | \`${result.cacheIntegrity}\` |`,
    `| cache-rebuild-reason | \`${result.cacheRebuildReason ?? 'none'}\` |`,
    `| total | \`${result.totalSeconds.toFixed(1)}s\` |`,
    '',
    '| Phase | Seconds |',
    '| --- | ---: |',
    ...result.timings.map(({ label, seconds }) => `| ${label} | ${seconds.toFixed(1)} |`),
    '',
  ].join('\n');
}

export function runDshProbeSuite({
  mode,
  cache,
  cacheHit = false,
  root = repoRoot,
  env = process.env,
  run = defaultRun,
  log = (line) => console.log(line),
} = {}) {
  if (!DSH_PROBE_MODES.includes(mode)) throw new Error(`mode must be one of ${DSH_PROBE_MODES.join(', ')}`);
  if (!DSH_PROBE_CACHE_MODES.includes(cache)) throw new Error(`cache must be one of ${DSH_PROBE_CACHE_MODES.join(', ')}`);
  if (typeof cacheHit !== 'boolean') throw new Error('cacheHit must be a boolean');

  const started = Date.now();
  const timings = [];
  const tempRoot = resolve(env.RUNNER_TEMP || tmpdir());
  mkdirSync(tempRoot, { recursive: true });
  const probeDir = mkdtempSync(join(tempRoot, probePrefix));
  const cacheDir = cache === 'on' ? join(tempRoot, 'dsh-npm-cache') : join(probeDir, 'npm-cache');
  let cacheIntegrity = cache === 'off' ? 'ephemeral' : cacheHit ? 'unverified' : 'miss';
  let cacheRebuildReason;

  const runTimed = (label, { command, args = [], cwd = root, commandEnv = env, capture = false }) => {
    const phaseStarted = Date.now();
    try {
      const result = run({ command, args, cwd, env: commandEnv, capture });
      if (result?.error) throw result.error;
      if (result?.status !== 0) {
        const suffix = result?.signal ? ` (signal ${result.signal})` : '';
        throw new Error(`${label} exited with status ${String(result?.status)}${suffix}`);
      }
      return result;
    } finally {
      const seconds = (Date.now() - phaseStarted) / 1000;
      timings.push({ label, seconds });
      log(`[dsh-probe timing] ${label}: ${seconds.toFixed(1)}s`);
    }
  };

  log(`[dsh-probe cache] mode=${cache} hit=${cacheHit} path=${cacheDir}`);
  try {
    mkdirSync(cacheDir, { recursive: true });
    if (cache === 'on' && cacheHit) {
      try {
        runTimed('cache verify', {
          command: process.platform === 'win32' ? 'npm.cmd' : 'npm',
          args: ['cache', 'verify', '--cache', cacheDir],
          capture: true,
        });
        cacheIntegrity = 'verified';
      } catch {
        resetDirectory(cacheDir);
        cacheIntegrity = 'rebuilt';
        cacheRebuildReason = 'verification_failed';
        log('[dsh-probe cache] verification failed; rebuilt the local cache directory');
      }
    }

    const dshVersion = readDshVersion(root);
    const pnpmVersion = readRuntimePnpmVersion(root);
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    let preferOffline = cache === 'on' && cacheHit && cacheIntegrity === 'verified';
    try {
      runTimed('install+verify', {
        command: npm,
        args: npmInstallArgs({ probeDir, cacheDir, preferOffline, dshVersion, pnpmVersion }),
      });
    } catch (error) {
      if (cache !== 'on' || !cacheHit) throw error;
      resetDirectory(cacheDir);
      rmSync(probeDir, { recursive: true, force: true });
      mkdirSync(probeDir, { recursive: true });
      cacheIntegrity = 'rebuilt';
      cacheRebuildReason = 'install_failed_after_cache_hit';
      preferOffline = false;
      log(`[dsh-probe cache] cached install failed (${error.message}); retrying after cache reset`);
      runTimed('install+verify retry', {
        command: npm,
        args: npmInstallArgs({ probeDir, cacheDir, preferOffline, dshVersion, pnpmVersion }),
      });
    }

    mkdirSync(join(probeDir, 'home'), { recursive: true });
    const probeEnv = cleanProbeEnvironment(probeDir, env);
    const pnpmBin = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
    const dshBin = join(probeDir, 'node_modules', '.bin', process.platform === 'win32' ? 'dsh.cmd' : 'dsh');
    const actualPnpm = String(runTimed('verify pnpm', {
      command: pnpmBin,
      args: ['--version'],
      commandEnv: probeEnv,
      capture: true,
    }).stdout ?? '').trim();
    if (actualPnpm !== pnpmVersion) throw new Error(`Expected pnpm@${pnpmVersion} but found pnpm@${actualPnpm || 'unknown'}`);

    const actualDsh = String(runTimed('verify DSH', {
      command: dshBin,
      args: ['--version'],
      commandEnv: probeEnv,
      capture: true,
    }).stdout ?? '').trim();
    if (actualDsh !== dshVersion) throw new Error(`Expected DSH ${dshVersion} but found ${actualDsh || 'unknown'}`);

    const hostTestBundlesDir = join(probeDir, 'host-test-bundles');
    runTimed('prepare host test bundles', {
      command: process.execPath,
      args: [HOST_TEST_BUNDLES_SCRIPT, hostTestBundlesDir],
      commandEnv: probeEnv,
    });

    const probeRunEnv = {
      ...probeEnv,
      DSH_BIN: dshBin,
      DSH_HOST_PROBE_REQUIRED: '1',
    };
    runTimed('L1 contract probes', {
      command: process.execPath,
      args: ['--test', `--test-concurrency=${L1_TEST_CONCURRENCY}`, ...L1_TEST_FILES],
      commandEnv: { ...probeRunEnv, DSH_HOST_TEST_BUNDLES_DIR: hostTestBundlesDir },
    });

    if (mode === 'rehearsal') {
      for (const profile of L2_PROFILES) {
        runTimed(`L2 ${profile} rehearsal`, {
          command: process.execPath,
          args: ['--test', 'tests/bundle-install-rehearsal.test.mjs'],
          commandEnv: { ...probeRunEnv, DSH_INSTALL_REHEARSAL: '1', DSH_HOST_PROBE_PROFILE: profile },
        });
      }
    } else {
      log('[dsh-probe timing] L2 install rehearsals skipped (contract mode)');
    }

    const result = {
      mode,
      cache,
      cacheHit,
      cacheIntegrity,
      cacheRebuildReason: cacheRebuildReason ?? null,
      timings,
      totalSeconds: (Date.now() - started) / 1000,
    };
    log(`[dsh-probe result] success mode=${mode} cache=${cache} cacheHit=${cacheHit} integrity=${cacheIntegrity}`);
    if (env.GITHUB_STEP_SUMMARY) {
      try {
        appendFileSync(env.GITHUB_STEP_SUMMARY, formatDshProbeSummary(result), 'utf8');
      } catch {
        log('[dsh-probe warning] cannot write GITHUB_STEP_SUMMARY');
      }
    }
    return result;
  } finally {
    safeRemoveProbeDirectory(probeDir, tempRoot);
  }
}

export function parseDshProbeArgs(argv) {
  let mode;
  let cache;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument.startsWith('--mode=')) {
      if (mode !== undefined) throw new Error('--mode may only be specified once');
      mode = argument.slice('--mode='.length);
    } else if (argument === '--mode') {
      if (mode !== undefined || index + 1 >= argv.length) throw new Error('--mode requires one value');
      mode = argv[++index];
    } else if (argument.startsWith('--cache=')) {
      if (cache !== undefined) throw new Error('--cache may only be specified once');
      cache = argument.slice('--cache='.length);
    } else if (argument === '--cache') {
      if (cache !== undefined || index + 1 >= argv.length) throw new Error('--cache requires one value');
      cache = argv[++index];
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  if (!DSH_PROBE_MODES.includes(mode)) throw new Error(`mode must be one of ${DSH_PROBE_MODES.join(', ')}`);
  if (!DSH_PROBE_CACHE_MODES.includes(cache)) throw new Error(`cache must be one of ${DSH_PROBE_CACHE_MODES.join(', ')}`);
  return { mode, cache };
}

function main() {
  try {
    const options = parseDshProbeArgs(process.argv.slice(2));
    runDshProbeSuite({ ...options, cacheHit: process.env.DSH_CACHE_HIT === 'true' });
  } catch (error) {
    console.error(`dsh probe suite failed: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
