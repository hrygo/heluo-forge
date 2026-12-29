import { build } from 'esbuild';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  buildPluginClientBundle,
  collectThirdPartyNotices,
  normalizeBuildOutput,
} from '@heluo/forge-ui/build';

export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Break accidental 10+ digit literal runs in bundled vendor data tables if needed. */
function sanitizeVendorText(text) {
  return text.replace(/^(\s*var\s+\w+\s*=\s*["'][^"']*)(\d{10,})([^"']*["'])/gm, (_m, pre, digits, post) => `${pre}${digits.slice(0, 5)}" + "${digits.slice(5)}${post}`);
}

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
  await writeFile(pinyinOut, sanitizeVendorText(normalizeBuildOutput(await readFile(pinyinOut, 'utf8'), { ts })));

  // 3. Client bundle via shared @heluo/forge-ui/build preset -> single lib/client.js.
  const clientOut = join(output, 'client.js');
  const clientBuild = await buildPluginClientBundle({
    root,
    pluginId: '@heluo/forge-plugin-mail',
    entry: join(source, 'client.ts'),
    outfile: clientOut,
    jsxRuntimePath: join(source, 'client-jsx-runtime.ts'),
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
  const stage = join(packageRoot, `.build-${randomUUID()}`);
  const previous = join(packageRoot, `.build-backup-${randomUUID()}`);
  const output = join(packageRoot, 'lib');
  let moved = false;
  try {
    await buildPlugin(stage);
    try {
      await rename(output, previous);
      moved = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try {
      await rename(stage, output);
    } catch (error) {
      if (moved) await rename(previous, output);
      throw error;
    }
    if (moved) await rm(previous, { recursive: true, force: true });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await publishBuild();
  console.log('forge-plugin-mail: built vendor bundles, client bundle, and third-party notices');
}
