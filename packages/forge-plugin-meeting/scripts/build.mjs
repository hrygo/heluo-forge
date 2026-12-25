import { build } from 'esbuild';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { normalizeDependencyIds } from './build-identities.mjs';
import { bundledNotices } from './build-notices.mjs';

export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PACKAGE_ID = '@heluo/forge-plugin-meeting';
/** The client entry: the one file the Host loads, `./client` of the manifest. */
const CLIENT_ENTRY = join('src', 'client', 'index.ts');
const CLIENT_OUTPUT = 'client.js';

/**
 * Builds the Client half: the TypeScript under `src/client` and the two
 * libraries it needs, as one bundle in the shape the Host's module loader
 * takes. React is the Host's and stays external. The output is written to
 * `output` (`lib` in the package) in two files: the bundle and the notices of
 * the libraries in it.
 */
export async function buildPlugin(output = join(packageRoot, 'lib')) {
  await mkdir(output, { recursive: true });
  const result = await build({
    absWorkingDir: packageRoot,
    entryPoints: [join(packageRoot, CLIENT_ENTRY)],
    outfile: join(output, CLIENT_OUTPUT),
    metafile: true,
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    // Whitespace only. It takes the comments with it, and the libraries carry
    // example session descriptions in theirs that read as private addresses to
    // the scanners a commit has to pass. Statements and names stay: a stack
    // trace from a user's machine still names the function that failed.
    minifyWhitespace: true,
    minifySyntax: false,
    minifyIdentifiers: false,
    external: ['react'],
    legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
    banner: { js: `window.__ModuleLoader__.load({ id: "${PACKAGE_ID}", factory: (require) => {\nvar module = { exports: {} }; var exports = module.exports;` },
    footer: { js: 'return module.exports;\n} });' },
  });
  const bundlePath = join(output, CLIENT_OUTPUT);
  await writeFile(bundlePath, normalizeDependencyIds(await readFile(bundlePath, 'utf8')));
  // esbuild names the inputs relative to the working directory; the workspace's store sits two levels up.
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
