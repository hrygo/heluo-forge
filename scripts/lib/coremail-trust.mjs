import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';

export async function locateCoremailTrust(home, override) {
  if (override !== undefined && !isAbsolute(override)) throw new Error('invalid Coremail trust directory');
  const directory = override ?? join(home, 'trust', 'coremail');
  try {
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
