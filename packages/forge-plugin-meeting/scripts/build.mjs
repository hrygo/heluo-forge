import { build } from 'esbuild';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildPluginClientBundle,
  collectThirdPartyNotices,
  DSH_PLATFORM_EXTERNALS,
  publishStagedDir,
} from '@heluo/forge-ui/build';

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
  await mkdir(output, { recursive: true });
  const result = await buildPluginClientBundle({
    root: packageRoot,
    pluginId: PACKAGE_ID,
    entry: join(packageRoot, CLIENT_ENTRY),
    outfile: join(output, CLIENT_OUTPUT),
    externals: [...DSH_PLATFORM_EXTERNALS],
    minifyWhitespace: true,
    esbuild: { build },
  });
  await writeFile(
    join(output, 'THIRD-PARTY-NOTICES.txt'),
    await collectThirdPartyNotices([result.metafile], packageRoot),
  );
}

/** Builds beside `lib`, then swaps it in, so a failed build leaves the published files as they were. */
export async function publishBuild() {
  await publishStagedDir({
    buildFn: (stage) => buildPlugin(stage),
    targetDir: join(packageRoot, 'lib'),
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await publishBuild();
  console.log('forge-meeting: built one client bundle and its third-party notices');
}
