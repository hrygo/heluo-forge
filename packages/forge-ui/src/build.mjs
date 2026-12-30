import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Built-in host-safe JSX runtime shim (`React.createElement` + variadic static children). */
export const DEFAULT_JSX_RUNTIME_PATH = fileURLToPath(new URL('./jsx-runtime.ts', import.meta.url));

/** Frozen host platform module singletons kept external in plugin client bundles. */
export const DSH_PLATFORM_EXTERNALS = Object.freeze([
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
]);

function loadConsumerDeps(root) {
  const req = createRequire(join(root, 'package.json'));
  return {
    getEsbuild: () => req('esbuild'),
    getTs: () => {
      try {
        return req('typescript');
      } catch {
        return null;
      }
    },
  };
}

function normalizeDependencyIds(text, ts) {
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

/** Normalize esbuild comments and CommonJS dependency IDs for reproducible SHA-256 outputs. */
export function normalizeBuildOutput(text, options = {}) {
  const ts = options.ts ?? (options.root ? loadConsumerDeps(options.root).getTs() : null);
  let out = text.replace(/^\/\/ [^\r\n]*\/node_modules\/[^\r\n]*\r?\n/gm, '');
  if (!options.keepForgeUiComments) {
    out = out.replace(/^\/\/ [^\r\n]*(?:^|[/\\])forge-ui[/\\]src[/\\][^\r\n]*\r?\n/gm, '');
  }
  out = out.replace(
    /^\/\/ (?:.*[/\\])?((?:src|packages[/\\][^/\\]+[/\\]src)[/\\][^/\\]+(?:[/\\][^/\\]+)*\.(?:tsx?|css))\r?$/gm,
    (_m, rel) => `// ${rel.replace(/\\/g, '/')}`,
  );
  if (ts) out = normalizeDependencyIds(out, ts);
  return out;
}

/** Break accidental 10+ digit literal runs in bundled vendor data tables if needed. */
export function sanitizeBundledDigitRuns(text) {
  return text.replace(
    /^(\s*var\s+\w+\s*=\s*["'][^"']*)(\d{10,})([^"']*["'])/gm,
    (_m, pre, digits, post) => `${pre}${digits.slice(0, 5)}" + "${digits.slice(5)}${post}`,
  );
}

/** Add `-webkit-backdrop-filter` literal fallback immediately before `backdrop-filter`. */
export function rewriteWebkitBackdropFallback(cssText) {
  return cssText.replace(
    /([ \t]*)(backdrop-filter\s*:\s*([^;\r\n]+);)/gi,
    (match, indent, decl, value, offset, source) => {
      const declStart = offset + indent.length;
      if (declStart > 0 && source[declStart - 1] === '-') return match;
      const prefix = source.slice(Math.max(0, declStart - 120), declStart);
      if (/-webkit-backdrop-filter\s*:[^;]*;\s*$/i.test(prefix)) return match;
      return `${indent}-webkit-backdrop-filter: ${value};\n${indent}${decl}`;
    },
  );
}

async function resolveBundledPackageRoot(root, input) {
  let directory = dirname(resolve(root, input));
  let fallback = null;
  while (true) {
    try {
      const candidate = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
      if (candidate.name && candidate.version) {
        const folder = basename(directory);
        // Prefer the enclosing directory named after the package itself so
        // nested ESM/CJS sub-manifests (e.g. `socket.io-client/build/esm/package.json`)
        // do not shadow the real package root that holds the LICENSE file.
        if (candidate.name === folder || candidate.name.endsWith(`/${folder}`)) {
          return { manifest: candidate, directory };
        }
        if (!fallback) fallback = { manifest: candidate, directory };
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = dirname(directory);
    if (parent === directory || basename(directory) === 'node_modules') {
      if (fallback) return fallback;
      throw new Error(`Bundled dependency manifest is missing for ${input}`);
    }
    directory = parent;
  }
}

/** Collect redacted license notices strictly from esbuild metafile inputs. */
export async function collectThirdPartyNotices(metafiles, root, packageName) {
  const packages = new Map();
  for (const metadata of metafiles) {
    for (const output of Object.values(metadata.outputs ?? {})) {
      for (const [input, contribution] of Object.entries(output.inputs ?? {})) {
        if (!contribution.bytesInOutput || !input.replaceAll('\\', '/').includes('node_modules/')) continue;
        const { manifest, directory } = await resolveBundledPackageRoot(root, input);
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
  const headerTarget = packageName ? `code bundled in ${packageName}` : 'code bundled in this plugin';
  return `Third-party notices for ${headerTarget}\n\n${body}`;
}

/** Build a deterministic single `lib/client.js` bundle wrapped in `window.__ModuleLoader__.load`. */
export async function buildPluginClientBundle(options) {
  const {
    root,
    pluginId,
    entry,
    outfile,
    jsxRuntimePath,
    minifyWhitespace = false,
    externals = DSH_PLATFORM_EXTERNALS.filter((m) => m !== 'react/jsx-runtime' && m !== 'react/jsx-dev-runtime'),
    plugins = [],
    esbuild: esbuildOpt,
    ts: tsOpt,
  } = options;
  const deps = loadConsumerDeps(root);
  const esbuild = esbuildOpt ?? deps.getEsbuild();
  const ts = tsOpt ?? deps.getTs();
  const resolvedJsxRuntime = jsxRuntimePath === true
    ? DEFAULT_JSX_RUNTIME_PATH
    : (typeof jsxRuntimePath === 'string' && jsxRuntimePath ? jsxRuntimePath : undefined);

  const hostReactPlugin = {
    name: 'forge-ui-host-react',
    setup(builder) {
      builder.onResolve({ filter: /^react$/ }, () => ({ path: 'react', external: true }));
      if (resolvedJsxRuntime) {
        builder.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: resolvedJsxRuntime }));
        builder.onResolve({ filter: /^react\/jsx-dev-runtime$/ }, () => ({ path: resolvedJsxRuntime }));
      }
    },
  };

  const webkitBackdropPlugin = {
    name: 'forge-ui-webkit-backdrop',
    setup(builder) {
      builder.onLoad({ filter: /\.css$/ }, async (args) => ({
        contents: rewriteWebkitBackdropFallback(await readFile(args.path, 'utf8')),
        loader: 'text',
      }));
    },
  };

  const result = await esbuild.build({
    absWorkingDir: root,
    entryPoints: [entry],
    outfile,
    metafile: true,
    bundle: true,
    format: 'cjs',
    platform: 'browser',
    target: 'es2022',
    minify: false,
    ...(minifyWhitespace ? { minifyWhitespace: true, minifySyntax: false, minifyIdentifiers: false } : {}),
    loader: { '.css': 'text' },
    external: externals,
    legalComments: 'none',
    jsx: 'automatic',
    jsxImportSource: 'react',
    plugins: [hostReactPlugin, webkitBackdropPlugin, ...plugins],
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
    banner: {
      js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(pluginId)}, factory: (require) => {\nvar module = { exports: {} }; var exports = module.exports;`,
    },
    footer: {
      js: 'return module.exports;\n} });',
    },
  });

  const normalized = normalizeBuildOutput(await readFile(outfile, 'utf8'), { ts });
  await writeFile(outfile, normalized);
  return result;
}

/**
 * Atomically build into a sibling staging directory and swap into `targetDir`,
 * rolling back to the previous directory on swap failure.
 */
export async function publishStagedDir({ buildFn, targetDir, parentDir = dirname(targetDir) }) {
  const stage = join(parentDir, `.build-${randomUUID()}`);
  const previous = join(parentDir, `.build-backup-${randomUUID()}`);
  let moved = false;
  try {
    await buildFn(stage);
    try {
      await rename(targetDir, previous);
      moved = true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    try {
      await rename(stage, targetDir);
    } catch (error) {
      if (moved) await rename(previous, targetDir);
      throw error;
    }
    if (moved) await rm(previous, { recursive: true, force: true });
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

async function listInventory(root, dir = root) {
  const files = [];
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) files.push(...(await listInventory(root, path)));
    else files.push(relative(root, path).replaceAll('\\', '/'));
  }
  return files.sort();
}

/** Rebuild into a temp directory and assert file inventory + normalized SHA-256 digests match. */
export async function checkGeneratedArtifacts({ buildFn, trackedDir, tempPrefix = 'forge-ui-generated-', label = 'package' }) {
  const temporary = await mkdtemp(join(tmpdir(), tempPrefix));
  try {
    await buildFn(temporary);
    const generated = await listInventory(temporary);
    assert.deepEqual(await listInventory(trackedDir), generated, `generated file list differs; rebuild ${label}`);
    for (const file of generated) {
      const normalize = (bytes) => bytes.toString('utf8').replaceAll('\r\n', '\n');
      const digest = (bytes) => createHash('sha256').update(normalize(bytes)).digest('hex');
      assert.equal(
        digest(await readFile(join(trackedDir, file))),
        digest(await readFile(join(temporary, file))),
        `${file} differs; rebuild ${label}`,
      );
    }
    return generated;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
