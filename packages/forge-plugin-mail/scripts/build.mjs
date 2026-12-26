import { build } from 'esbuild';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function normalizeDependencyIds(text) {
  const source = ts.createSourceFile('bundle.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits = [];
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === '__commonJS') {
      const factory = node.arguments[0];
      if (factory && ts.isObjectLiteralExpression(factory)) {
        for (const member of factory.properties) {
          if (!member.name || !ts.isStringLiteral(member.name)) continue;
          const path = member.name.text.replaceAll('\\', '/');
          const marker = path.lastIndexOf('/node_modules/');
          if (marker >= 0) {
            edits.push({
              start: member.name.getStart(source),
              end: member.name.end,
              text: JSON.stringify(`node_modules/${path.slice(marker + '/node_modules/'.length)}`),
            });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  for (const edit of edits.sort((left, right) => right.start - left.start)) {
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
  }
  return text;
}

function normalizeComments(text) {
  let out = text.replace(/^\/\/ [^\r\n]*\/node_modules\/[^\r\n]*\r?\n/gm, '');
  out = out.replace(/^\/\/ (?:.*[/\\])?(src[/\\][^/\\]+(?:[/\\][^/\\]+)*\.(?:tsx?|css))\r?$/gm, (_m, rel) => `// ${rel.replace(/\\/g, '/')}`);
  return normalizeDependencyIds(out);
}

/** Break accidental 10+ digit literal runs in bundled vendor data tables if needed. */
function sanitizeVendorText(text) {
  return text.replace(/^(\s*var\s+\w+\s*=\s*["'][^"']*)(\d{10,})([^"']*["'])/gm, (_m, pre, digits, post) => `${pre}${digits.slice(0, 5)}" + "${digits.slice(5)}${post}`);
}

async function collectNotices(metafiles, root) {
  const packages = new Map();
  for (const metadata of metafiles) {
    for (const output of Object.values(metadata.outputs)) {
      for (const [input, contribution] of Object.entries(output.inputs)) {
        if (!contribution.bytesInOutput || !input.replaceAll('\\', '/').includes('node_modules/')) continue;
        let directory = dirname(resolve(root, input));
        let manifest;
        while (true) {
          try {
            const candidate = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
            if (candidate.name && candidate.version) {
              manifest = candidate;
              break;
            }
          } catch (error) {
            if (error.code !== 'ENOENT') throw error;
          }
          const parent = dirname(directory);
          if (parent === directory) throw new Error(`Bundled dependency manifest is missing for ${input}`);
          directory = parent;
        }
        const id = `${manifest.name}@${manifest.version}`;
        if (packages.has(id)) continue;
        const names = (await readdir(directory)).filter((name) => /^(?:licen[sc]e|copying|notice)(?:[.-].*)?$/i.test(name)).sort();
        if (!names.some((name) => /^(?:licen[sc]e|copying)/i.test(name))) {
          throw new Error(`Bundled dependency has no license file: ${id}`);
        }
        const texts = await Promise.all(
          names.map(async (name) => {
            const raw = (await readFile(join(directory, name), 'utf8')).replaceAll('\r\n', '\n').trimEnd();
            const redacted = raw.replaceAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, '[email redacted]');
            return `${name}\n${redacted}\n`;
          }),
        );
        packages.set(
          id,
          `${id}\nLicense: ${typeof manifest.license === 'string' ? manifest.license : 'See original text below'}\n\n${texts.join('\n')}`,
        );
      }
    }
  }
  const body = [...packages]
    .sort(([a], [b]) => a.localeCompare(b, 'en'))
    .map(([, text]) => text)
    .join('\n------------------------------------------------------------\n\n');
  return `Third-party notices for code bundled in @heluo/forge-plugin-mail\n\n${body}`;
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
  await writeFile(parse5Out, normalizeComments(await readFile(parse5Out, 'utf8')));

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
  await writeFile(pinyinOut, sanitizeVendorText(normalizeComments(await readFile(pinyinOut, 'utf8'))));

  // 3. Client bundle: multi-file React TSX + CSS text injection -> single lib/client.js.
  const clientOut = join(output, 'client.js');
  const clientBuild = await build({
    absWorkingDir: root,
    entryPoints: [join(source, 'client.ts')],
    outfile: clientOut,
    metafile: true,
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    minify: false,
    loader: { '.css': 'text' },
    external: ['@deepseek-ai/dsh-client-ui-primitives'],
    legalComments: 'none',
    jsx: 'automatic',
    jsxImportSource: 'react',
    plugins: [
      {
        name: 'host-react',
        setup(builder) {
          builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', external: true }));
          builder.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: join(source, 'client-jsx-runtime.ts') }));
          builder.onResolve({ filter: /^react\/jsx-dev-runtime$/ }, () => ({ path: join(source, 'client-jsx-runtime.ts') }));
        },
      },
    ],
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
    banner: {
      js: 'window.__ModuleLoader__.load({ id: "@heluo/forge-plugin-mail", factory: (require) => {\nvar module = { exports: {} }; var exports = module.exports;',
    },
    footer: {
      js: 'return module.exports;\n} });',
    },
  });
  await writeFile(clientOut, normalizeComments(await readFile(clientOut, 'utf8')));

  // 4. Third-party notices derived strictly from actual esbuild metafiles.
  const notices = await collectNotices([parse5Build.metafile, pinyinBuild.metafile, clientBuild.metafile], root);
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
