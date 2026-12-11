import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

export async function locateCoremailTrust(home, override) {
  if (override !== undefined && !isAbsolute(override)) throw new Error('invalid Coremail trust directory');
  try {
    // The home itself may be a symbolic link (on macOS /var is one). Resolve it
    // first so the trusted directory is compared within one canonical tree.
    const base = await realpath(home);
    const directory = override ?? join(base, 'trust', 'coremail');
    const canonical = await realpath(directory);
    if (!(await lstat(canonical)).isDirectory()
        || (override === undefined && relative(directory, canonical) !== '')) {
      throw new Error('invalid Coremail trust directory');
    }
    return canonical;
  } catch (error) {
    if (override === undefined && error.code === 'ENOENT') return null;
    throw error;
  }
}
