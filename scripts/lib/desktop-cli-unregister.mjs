import { homedir } from 'node:os';
import { join } from 'node:path';
import { unregisterCli } from './cli-registration.mjs';

const home = homedir();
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
