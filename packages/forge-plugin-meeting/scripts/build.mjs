import { build } from 'esbuild';
import { rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { buildPluginClientBundle, DSH_PLATFORM_EXTERNALS } from '@heluo/forge-ui/build';
import { bundledNotices } from './build-notices.mjs';

export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PACKAGE_ID = '@heluo/forge-plugin-meeting';
/** The client entry: the one file the Host loads, `./client` of the manifest. */
const CLIENT_ENTRY = join('src', 'client', 'index.ts');
const CLIENT_OUTPUT = 'client.js';

/**
 * Builds the Client half: the TypeScript under `src/client`, the interface
 * framework it is written on and the two libraries it needs, as one bundle in
 * the shape the Host's module loader takes. React and the Host's other platform
 * modules stay external, as the framework's build preset decides. The output
 * is written to `output` (`lib` in the package) in two files: the bundle and
 * the notices of the libraries in it.
 */
export async function buildPlugin(output = join(packageRoot, 'lib')) {
  // Whitespace only. It takes the comments with it, and the libraries carry
  // example session descriptions in theirs that read as private addresses to
  // the scanners a commit has to pass. Statements and names stay: a stack
  // trace from a user's machine still names the function that failed.
  //
  // The notices come from the package's own collector and not the preset's:
  // `socket.io-client` carries a second manifest under `build/esm` that names
  // an older version of itself, and the shared collector stops at the first
  // manifest it meets above a file, so it would ask for a licence that is not
  // there. The two read the same licences and redact the same way.
  const esbuild = { build: (options) => build({ ...options, minifyWhitespace: true, minifySyntax: false, minifyIdentifiers: false }) };
  const result = await buildPluginClientBundle({
    root: packageRoot,
    pluginId: PACKAGE_ID,
    entry: join(packageRoot, CLIENT_ENTRY),
    outfile: join(output, CLIENT_OUTPUT),
    externals: [...DSH_PLATFORM_EXTERNALS],
    esbuild,
  });
  await writeFile(join(output, 'THIRD-PARTY-NOTICES.txt'), await bundledNotices([result.metafile], packageRoot));
}

/** Builds beside `lib`, then swaps it in, so a failed build leaves the published files as they were. */
export async function publishBuild() {
  const stage = join(packageRoot, `.build-${randomUUID()}`);
  const previous = join(packageRoot, `.build-backup-${randomUUID()}`);
  const output = join(packageRoot, 'lib');
  let moved = false;
  try {
    await buildPlugin(stage);
    try { await rename(output, previous); moved = true; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { await rename(stage, output); }
    catch (error) { if (moved) await rename(previous, output); throw error; }
    if (moved) await rm(previous, { recursive: true, force: true });
  } finally { await rm(stage, { recursive: true, force: true }); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await publishBuild();
  console.log('forge-meeting: built one client bundle and its third-party notices');
}
