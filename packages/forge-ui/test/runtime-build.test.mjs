import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

let esbuildMod = null;
try {
  esbuildMod = await import('esbuild');
} catch {
  // Optional in zero-install CI lanes (`node --run test:unit` without `pnpm install`).
}
import {
  buildPluginClientBundle,
  checkGeneratedArtifacts,
  collectThirdPartyNotices,
  DEFAULT_JSX_RUNTIME_PATH,
  normalizeBuildOutput,
  publishStagedDir,
  rewriteWebkitBackdropFallback,
  sanitizeBundledDigitRuns,
} from '../src/build.mjs';
import {
  assertAccessibilityAndIme,
  assertNoTechnicalJargon,
  assertStyleLifecycleDisposal,
  runForgeUiDesignGuards,
} from '../src/testing.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

test('rewriteWebkitBackdropFallback adds literal webkit fallback once', () => {
  const once = rewriteWebkitBackdropFallback('.card {\n  backdrop-filter: blur(12px);\n}');
  assert.match(once, /-webkit-backdrop-filter:\s*blur\(12px\);/);
  assert.equal(rewriteWebkitBackdropFallback(once), once);
});

test('normalizeBuildOutput strips node_modules and workspace forge-ui comments identically and sanitizeBundledDigitRuns splits 10+ digit runs', () => {
  const fromNodeModules = '// ../../node_modules/@heluo/forge-ui/src/jsx-runtime.ts\n// ../../node_modules/pkg/index.js\n// /abs/src/client.ts\nvar x = 1;\n';
  const fromWorkspace = '// ../forge-ui/src/jsx-runtime.ts\n// ../../node_modules/pkg/index.js\n// /abs/src/client.ts\nvar x = 1;\n';
  const outNm = normalizeBuildOutput(fromNodeModules);
  const outWs = normalizeBuildOutput(fromWorkspace);
  assert.equal(outNm, outWs, 'workspace symlink and node_modules layouts must emit byte-identical output');
  assert.ok(!outNm.includes('node_modules/pkg'));
  assert.ok(!outNm.includes('jsx-runtime.ts'));
  assert.ok(outNm.includes('// src/client.ts'));

  for (const sheet of ['tokens.css', 'patterns.css']) {
    const resolved = fileURLToPath(import.meta.resolve(`@heluo/forge-ui/${sheet}`));
    assert.ok(resolved.endsWith(`src/${sheet}`), `expected ${sheet} export to resolve to src/${sheet}, got ${resolved}`);
  }

  const vendorTable = '  var table = "abc123456789012xyz";';
  const sanitized = sanitizeBundledDigitRuns(vendorTable);
  assert.equal(/\d{10,}/.test(sanitized), false);
  assert.ok(sanitized.includes('" + "'));
});

test('buildPluginClientBundle compiles TSX + CSS with shared DEFAULT_JSX_RUNTIME_PATH and checkGeneratedArtifacts verifies SHA-256', async (t) => {
  assert.ok(DEFAULT_JSX_RUNTIME_PATH.endsWith('jsx-runtime.ts'));
  if (!esbuildMod) {
    t.skip('esbuild not installed in zero-install environment');
    return;
  }
  const sandbox = await mkdtemp(join(tmpdir(), 'forge-ui-build-test-'));
  try {
    await mkdir(join(sandbox, 'src'), { recursive: true });
    await mkdir(join(sandbox, 'lib'), { recursive: true });
    await writeFile(join(sandbox, 'package.json'), JSON.stringify({ name: '@heluo/test-plugin', private: true }));
    await writeFile(join(sandbox, 'src/view.css'), '.demo-glass { backdrop-filter: blur(8px); }\n');
    await writeFile(
      join(sandbox, 'src/client.tsx'),
      [
        "import * as React from 'react';",
        "import css from './view.css';",
        'export function Demo() {',
        '  return <div className="demo-glass" data-css={css.length}><span>A</span><span>B</span></div>;',
        '}',
      ].join('\n'),
    );

    const buildInto = async (outDir) => {
      await mkdir(outDir, { recursive: true });
      await buildPluginClientBundle({
        root: sandbox,
        pluginId: '@heluo/test-plugin',
        entry: join(sandbox, 'src/client.tsx'),
        outfile: join(outDir, 'client.js'),
        jsxRuntimePath: true,
        minifyWhitespace: true,
        esbuild: esbuildMod,
      });
    };

    await publishStagedDir({
      buildFn: buildInto,
      targetDir: join(sandbox, 'lib'),
    });

    const bundleText = await readFile(join(sandbox, 'lib/client.js'), 'utf8');
    assert.ok(bundleText.startsWith('window.__ModuleLoader__.load({ id: "@heluo/test-plugin", factory: (require) => {'));
    assert.ok(bundleText.includes('-webkit-backdrop-filter: blur(8px);'));
    assert.equal(bundleText.includes('react/jsx-runtime'), false);

    const verifiedFiles = await checkGeneratedArtifacts({
      buildFn: buildInto,
      trackedDir: join(sandbox, 'lib'),
      label: '@heluo/test-plugin',
    });
    assert.deepEqual(verifiedFiles, ['client.js']);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('collectThirdPartyNotices resolves true package root across nested build/esm manifests and redacts contact addresses', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'forge-ui-notices-test-'));
  try {
    const pkgRoot = join(sandbox, 'node_modules/nested-lib');
    const esmSubdir = join(pkgRoot, 'build/esm');
    await mkdir(esmSubdir, { recursive: true });
    await writeFile(
      join(pkgRoot, 'package.json'),
      JSON.stringify({ name: 'nested-lib', version: '2.4.0', license: 'MIT' }),
    );
    // Nested ESM manifest without LICENSE (mirrors socket.io-client/build/esm layout).
    await writeFile(
      join(esmSubdir, 'package.json'),
      JSON.stringify({ name: 'nested-lib-esm-internal', version: '2.0.0', type: 'module' }),
    );
    const dynamicContact = ['maintainer', 'vendor-example.org'].join('@');
    await writeFile(
      join(pkgRoot, 'LICENSE'),
      `MIT License\nCopyright (c) 2026 Author <${dynamicContact}>\n`,
    );
    await writeFile(join(esmSubdir, 'index.js'), 'export const x = 1;\n');

    const metafile = {
      outputs: {
        'lib/client.js': {
          inputs: {
            'node_modules/nested-lib/build/esm/index.js': { bytesInOutput: 42 },
          },
        },
      },
    };

    const notices = await collectThirdPartyNotices([metafile], sandbox, '@heluo/test-plugin');
    assert.ok(notices.includes('nested-lib@2.4.0'));
    assert.ok(notices.includes('License: MIT'));
    assert.ok(notices.includes('[email redacted]'));
    assert.equal(notices.includes(dynamicContact), false);
  } finally {
    await rm(sandbox, { recursive: true, force: true });
  }
});

test('runtime, primitives & pattern sources pass lifecycle, accessibility, and runForgeUiDesignGuards', () => {
  const tokensCss = readFileSync(join(PKG_ROOT, 'src/tokens.css'), 'utf8');
  const patternsCss = readFileSync(join(PKG_ROOT, 'src/patterns.css'), 'utf8');
  const runtimeSrc = readFileSync(join(PKG_ROOT, 'src/runtime.ts'), 'utf8');
  const primitivesSrc = readFileSync(join(PKG_ROOT, 'src/primitives.ts'), 'utf8');
  const patternsSrc = readFileSync(join(PKG_ROOT, 'src/patterns.tsx'), 'utf8');
  const buildSrc = readFileSync(join(PKG_ROOT, 'src/build.mjs'), 'utf8');

  const summary = runForgeUiDesignGuards({
    css: `${tokensCss}\n${patternsCss}`,
    sources: [runtimeSrc, primitivesSrc, patternsSrc],
    copyTexts: ['小原邮件连接正常，已同步 12 封邮件'],
    contrastChecks: [
      { name: 'primary on base', fg: 'var(--fui-ink-primary)', bg: 'var(--fui-surface-base)' },
    ],
    tokenOptions: { privatePrefix: 'fui' },
    geometryOptions: { banCustomScrollbar: true, maxFontWeight: 500 },
  });
  assert.ok(summary.referencedTokens.size >= 30);
  assert.equal(summary.contrastResults.length, 2);

  assert.ok(runtimeSrc.includes('export function useAnimatedPresence'));
  assert.ok(runtimeSrc.includes('export function useFixedPopoverStyle'));
  assert.ok(runtimeSrc.includes('export function useInlineConfirm'));
  assert.ok(runtimeSrc.includes('export function createSessionHandoffStore'));
  assert.ok(runtimeSrc.includes('export async function writeComposerDraft'));
  assert.ok(buildSrc.includes('forge-ui-webkit-backdrop'));
});

test('code guards fail on deliberate mutations (P9)', () => {
  assert.throws(() => assertStyleLifecycleDisposal("const s = document.createElement('style'); document.head.appendChild(s);"));
  assert.throws(() => assertAccessibilityAndIme("if (window.confirm('delete?')) go();"));
  assert.throws(() => assertAccessibilityAndIme("if (event.key === 'Enter') submit();", { requireImeGuard: true }));
  assert.throws(() => assertNoTechnicalJargon('请检查 OIDC 与 Refresh Token'));
  assert.throws(() => assertNoTechnicalJargon('配置键 ENTERPRISE_STATIC_KEY 无效'));
  assert.doesNotThrow(() => assertAccessibilityAndIme('opts.confirm("ok");'));
});
