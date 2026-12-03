import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const GLOBAL_PNPMFILE = 'pnpm_config_global_pnpmfile';
const LOCAL_PNPMFILE = 'pnpm_config_pnpmfile';
const IGNORE_PNPMFILE = 'pnpm_config_ignore_pnpmfile';
const DELEGATED_PNPMFILE = 'FORGE_DELEGATED_GLOBAL_PNPMFILE';
const hook = fileURLToPath(new URL('./managed-pnpmfile.mjs', import.meta.url));
const configured = Symbol.for('@heluo/forge-policy/managed-pnpm');

export function configureManagedPackageOperations(profile) {
  // The two tarballs can carry separate copies of forge-policy in one profile.
  if (process[configured]) return;
  const { command = 'pnpm', args = [], env = {} } = profile.packageManager ?? {};
  if (Object.keys(env).some(key => [GLOBAL_PNPMFILE, LOCAL_PNPMFILE, IGNORE_PNPMFILE].includes(key.toLowerCase()))) {
    throw new Error('forge: the launcher overrides managed package hooks');
  }
  const options = {
    cwd: profile.dir,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 5000,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  };
  function readSetting(name, overrides, flags = []) {
    try {
      return execFileSync(command, [...args, 'config', 'get', name, ...flags], {
        ...options, env: { ...options.env, ...overrides },
      }).trim();
    } catch (error) {
      // A standalone manager can use its own absolute pnpmCommand instead of PATH.
      if (profile.packageManager !== undefined || !['ENOENT', 'EINVAL'].includes(error.code)) throw error;
      const value = process.env[`pnpm_config_${name.replaceAll('-', '_')}`];
      if (value === undefined) return '';
      return flags.includes('--json') ? JSON.stringify(value) : value;
    }
  }
  const withoutHooks = { [IGNORE_PNPMFILE]: 'true' };
  const previousGlobal = readSetting('global-pnpmfile', withoutHooks);
  const ignorePreviousHooks = readSetting('ignore-pnpmfile', { [GLOBAL_PNPMFILE]: '', [LOCAL_PNPMFILE]: hook }) === 'true';
  const localSetting = readSetting('pnpmfile', withoutHooks, ['--json']);
  const configuredLocal = localSetting === '' || localSetting === 'undefined' ? null : JSON.parse(localSetting);
  const paths = configuredLocal ?? ['.pnpmfile.mjs', '.pnpmfile.cjs'].find(name => existsSync(join(profile.dir, name)));
  delete process.env[DELEGATED_PNPMFILE];
  if (ignorePreviousHooks) {
    // Keep previously ignored local hooks off while loading the required guard.
    process.env[LOCAL_PNPMFILE] = hook;
  } else if (previousGlobal !== '' && previousGlobal !== 'undefined') {
    const physicalPath = path => {
      const absolute = resolve(profile.dir, path);
      return existsSync(absolute) ? realpathSync(absolute) : absolute;
    };
    const original = physicalPath(previousGlobal);
    const local = paths === undefined ? [] : [paths].flat();
    if (!local.some(path => physicalPath(path) === original)) process.env[DELEGATED_PNPMFILE] = original;
  }
  // A global pnpmfile does not change the profile lockfile's hook checksum.
  // The native manager forwards these settings to its child, outside terminal maintenance.
  process.env[GLOBAL_PNPMFILE] = hook;
  process.env[IGNORE_PNPMFILE] = 'false';
  process[configured] = true;
}
