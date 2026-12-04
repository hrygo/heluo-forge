import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const GLOBAL = 'pnpm_config_global_pnpmfile';
const LOCAL = 'pnpm_config_pnpmfile';
const IGNORE = 'pnpm_config_ignore_pnpmfile';
const DELEGATED = 'FORGE_DELEGATED_GLOBAL_PNPMFILE';
const SCOPE = 'FORGE_MANAGED_PROFILE_DIR';
const hook = fileURLToPath(new URL('./managed-pnpmfile.mjs', import.meta.url));

/** One Host process owns one profile. Installed hooks remain local to this process and its pnpm children. */
export async function configureManagedPnpm(profile, verifiedPnpm, exec) {
  const { command = 'pnpm', args = [], env = {} } = profile.packageManager ?? {};
  if (process.env[SCOPE] !== undefined || Object.keys(env).some(key => [GLOBAL, LOCAL, IGNORE].includes(key.toLowerCase()))) {
    throw new Error('package-manager-settings-conflict');
  }
  const options = { cwd: profile.dir, env: { ...process.env, ...env }, extendEnv: false, timeout: 5000, windowsHide: true };
  const run = async (flags, override = {}) => (await exec(command, [...args, ...flags], {
    ...options, env: { ...options.env, ...override },
  })).stdout.trim();
  const config = (key, override, ...flags) => run(['config', 'get', key, ...flags], override);
  const version = await run(['--version']);
  if (version !== verifiedPnpm) throw new Error('unverified-pnpm-version');
  const bypass = { [IGNORE]: 'true' };
  const previous = await config('global-pnpmfile', bypass);
  const localText = await config('pnpmfile', bypass, '--json');
  const previousLocal = localText === '' || localText === 'undefined' ? null : JSON.parse(localText);
  const local = previousLocal ?? ['.pnpmfile.mjs', '.pnpmfile.cjs'].find(name => existsSync(join(profile.dir, name)));
  const ignore = await config('ignore-pnpmfile', { [GLOBAL]: '', [LOCAL]: hook }) === 'true';
  const physical = (name) => {
    const path = resolve(profile.dir, name);
    return existsSync(path) ? realpathSync(path) : path;
  };
  const overlay = new Map([[GLOBAL, hook], [IGNORE, 'false'], [DELEGATED, undefined], [SCOPE, realpathSync(profile.dir)]]);
  if (ignore) overlay.set(LOCAL, hook);
  else if (previous !== '' && previous !== 'undefined') {
    const oldHook = physical(previous);
    if (oldHook === physical(hook)) throw new Error('recursive-package-manager-hook');
    if (![local].flat().filter(Boolean).some(path => physical(path) === oldHook)) overlay.set(DELEGATED, oldHook);
  }
  const prior = new Map([...overlay.keys()].map(key => [key, process.env[key]]));
  for (const [key, value] of overlay) set(key, value);
  return () => {
    for (const [key, value] of prior) if (process.env[key] === overlay.get(key)) set(key, value);
  };
}

function set(key, value) {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}
