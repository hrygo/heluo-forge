import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { runCommand } from './process.mjs';

const PRESERVED_PM_CONFIG_KEYS = new Set([
  'pnpm_config_store_dir',
  'pnpm_config_cache_dir',
  'pnpm_config_global_pnpmfile',
  'npm_config_store_dir',
  'npm_config_cache_dir',
  'npm_config_global_pnpmfile',
]);

/**
 * Isolate user/global `.npmrc` and conflicting `npm_config_*`/`pnpm_config_*`
 * overrides while keeping store/cache overrides aligned with the installer.
 *
 * @template T
 * @param {Record<string, string|undefined>} env
 * @param {(isolatedEnv: Record<string, string>) => Promise<T>|T} run
 * @returns {Promise<T>}
 */
export async function withIsolatedNpmConfig(env, run) {
  const scratch = mkdtempSync(join(tmpdir(), 'heluo-npmrc-'));
  const emptyConfig = join(scratch, 'empty-npmrc');
  writeFileSync(emptyConfig, '', { mode: 0o600 });
  const isolated = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    if (value === undefined) continue;
    if (/^(?:npm|pnpm)_config_/iu.test(key) && !PRESERVED_PM_CONFIG_KEYS.has(key.toLowerCase())) continue;
    isolated[key] = value;
  }
  isolated.npm_config_userconfig = emptyConfig;
  isolated.pnpm_config_userconfig = emptyConfig;
  isolated.npm_config_globalconfig = emptyConfig;
  isolated.pnpm_config_globalconfig = emptyConfig;
  isolated.npm_config_offline = 'true';
  isolated.pnpm_config_offline = 'true';
  isolated.npm_config_registry = 'http://127.0.0.1:9';
  isolated.pnpm_config_registry = 'http://127.0.0.1:9';
  try {
    return await run(isolated);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * The store the bundled pnpm will use for the shell's profile (CORP-DSH-DESIGN-025).
 *
 * The installer can compare two store directories, but it cannot run pnpm
 * itself: in the shell's form the pnpm is the host's, reachable only through
 * dsh. So the shell — the one that owns the payload — asks that pnpm directly,
 * in the same setting the package operations will reach it in (the profile
 * directory as the working directory, the same environment), and hands the
 * answer to the installer as `--pnpm-store`.
 */

/** One attempt to name the store: a store that cannot be named in time is not named at all. */
export const STORE_PROBE_TIMEOUT_MS = 30_000;

/**
 * The store directory the bundled pnpm resolves, or null when it cannot be
 * named. The probe is an input to the installer's own pre-check, never a
 * precondition: every failure here means only that the installer falls back to
 * reacting to pnpm's own refusal, the way it did before the flag existed.
 *
 * A profile directory that does not exist yet (a first run that will create
 * it) makes the probe fail, which is the right answer — there is no recorded
 * store to compare against on a fresh profile.
 *
 * @param {{nodeEntry: string, pnpmEntry: string, cwd?: string, env?: object, isolateUserConfig?: boolean, run?: Function}} input
 *   `run` is an injection point for tests.
 * @returns {Promise<string|null>} the store directory, absolute, as pnpm printed it
 */
export async function resolvePnpmStore({ nodeEntry, pnpmEntry, cwd, env, isolateUserConfig = false, run = runCommand }) {
  if (typeof nodeEntry !== 'string' || nodeEntry === '' || typeof pnpmEntry !== 'string' || pnpmEntry === '') return null;
  let result;
  try {
    const probe = (probeEnv) => run(nodeEntry, [pnpmEntry, 'store', 'path'], { cwd, env: probeEnv, timeout: STORE_PROBE_TIMEOUT_MS });
    result = isolateUserConfig
      ? await withIsolatedNpmConfig(env ?? process.env, probe)
      : await probe(env);
  } catch {
    // The one-shot runner settles instead of throwing; a throw is still only a probe that failed.
    return null;
  }
  if (result.code !== 0) return null;
  const printed = String(result.stdout ?? '')
    .split(/\r?\n/u)
    .map((value) => value.trim())
    .filter((value) => value !== '');
  const line = printed.length > 0 ? printed[printed.length - 1] : '';
  return line !== '' && isAbsolute(line) ? line : null;
}
