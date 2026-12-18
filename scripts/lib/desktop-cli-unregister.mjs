import { lstatSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { unregisterCli } from './cli-registration.mjs';

const home = homedir();

// Best-effort cleanup of the local (non-roaming) extracted Office engine cache
// during true uninstall (`${IfNot} ${isUpdated}`). Kept standalone because only
// `cli-registration.mjs` and this file are copied into `resources/cli-maintenance/`.
try {
  const localAppData = typeof process.env.LOCALAPPDATA === 'string' && process.env.LOCALAPPDATA.trim() !== ''
    ? process.env.LOCALAPPDATA
    : join(home, 'AppData', 'Local');
  const officeEngineCache = join(localAppData, 'heluo-forge', 'office-engine');
  if (lstatSync(officeEngineCache, { throwIfNoEntry: false }) !== undefined) {
    rmSync(officeEngineCache, { recursive: true, force: true });
  }
} catch {
  // Never fail CLI unregistration if the Office engine cache is locked or absent.
}

try {
  unregisterCli({
    session: 'desktop',
    profileDir: join(home, '.dsh', 'profiles', 'heluo-desktop'),
    home,
    env: process.env,
    expectedNode: process.execPath,
  });
} catch {
  process.stderr.write('Heluo Forge CLI registration could not be removed.\n');
  process.exitCode = 1;
}
