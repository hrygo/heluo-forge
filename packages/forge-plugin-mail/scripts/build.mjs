import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  buildPluginClientBundle,
  collectThirdPartyNotices,
  normalizeBuildOutput,
  publishStagedDir,
  sanitizeBundledDigitRuns,
} from '@heluo/forge-ui/build';

export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function buildPlugin(output = join(packageRoot, 'lib'), root = packageRoot) {
  const source = join(root, 'src');
  const req = createRequire(join(root, 'package.json'));
  const parse5Entry = req.resolve('parse5');
  const pinyinEntry = join(dirname(req.resolve('pinyin-pro/package.json')), 'dist', 'esm', 'index.mjs');

  await mkdir(output, { recursive: true });

  // 1. Vendor bundle: parse5 (ESM for Node host HTML sanitizer, zero regex HTML parsing).
  const parse5Out = join(output, 'vendor-parse5.js');
  const parse5Build = await build({
    absWorkingDir: root,
    entryPoints: [parse5Entry],
    outfile: parse5Out,
    metafile: true,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    legalComments: 'none',
    logLevel: 'silent',
  });
  await writeFile(parse5Out, normalizeBuildOutput(await readFile(parse5Out, 'utf8'), { ts }));

  // 2. Vendor bundle: pinyin-pro (ESM for Node host 14-level recipient ranking).
  const pinyinOut = join(output, 'vendor-pinyin.js');
  const pinyinBuild = await build({
    absWorkingDir: root,
    entryPoints: [pinyinEntry],
    outfile: pinyinOut,
    metafile: true,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    legalComments: 'none',
    logLevel: 'silent',
  });
  await writeFile(pinyinOut, sanitizeBundledDigitRuns(normalizeBuildOutput(await readFile(pinyinOut, 'utf8'), { ts })));

  // 3. Client bundle via shared @heluo/forge-ui/build preset & built-in @heluo/forge-ui/jsx-runtime -> single lib/client.js.
  const clientOut = join(output, 'client.js');
  const clientBuild = await buildPluginClientBundle({
    root,
    pluginId: '@heluo/forge-plugin-mail',
    entry: join(source, 'client.ts'),
    outfile: clientOut,
    jsxRuntimePath: true,
    externals: ['@deepseek-ai/dsh-client-ui-primitives'],
    esbuild: { build },
    ts,
  });

  // 4. Third-party notices derived strictly from actual esbuild metafiles.
  const notices = await collectThirdPartyNotices(
    [parse5Build.metafile, pinyinBuild.metafile, clientBuild.metafile],
    root,
    '@heluo/forge-plugin-mail',
  );
  await writeFile(join(output, 'THIRD-PARTY-NOTICES.txt'), notices);
}

export async function publishBuild() {
  await publishStagedDir({
    buildFn: (stage) => buildPlugin(stage, packageRoot),
    targetDir: join(packageRoot, 'lib'),
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await publishBuild();
  console.log('forge-plugin-mail: built vendor bundles, client bundle, and third-party notices');
}
