import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkUiRegistry, UI_REGISTRY } from '../scripts/lib/ui-registry.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

test('UI_REGISTRY covers all UI-bearing packages and passes checkUiRegistry', () => {
  assert.ok(UI_REGISTRY.length > 0);
  const errors = checkUiRegistry(ROOT);
  assert.deepEqual(errors, []);
});

test('checkUiRegistry rejects duplicate settings.section order', () => {
  const mutated = UI_REGISTRY.map((entry) =>
    entry.packageName === '@heluo/forge-plugin-wps'
      ? { ...entry, settingsSections: [{ id: 'forge-docs', order: 60, requiresIcon: true }] }
      : entry
  );
  const errors = checkUiRegistry(ROOT, { registry: mutated });
  assert.ok(errors.some((e) => e.includes('duplicate settings.section order 60')));
});

test('checkUiRegistry rejects duplicate sidebar.panellist order', () => {
  const mutated = UI_REGISTRY.map((entry) =>
    entry.packageName === '@heluo/forge-plugin-experts'
      ? { ...entry, sidebarPanels: [{ id: 'forge-experts-directory', order: 20 }] }
      : entry
  );
  const errors = checkUiRegistry(ROOT, { registry: mutated });
  assert.ok(errors.some((e) => e.includes('duplicate sidebar.panellist order 20')));
});

test('checkUiRegistry rejects missing settings.section.icon', () => {
  const targetRel = 'packages/forge-plugin-experts/client.js';
  const targetAbs = join(ROOT, targetRel);
  const original = readFileSync(targetAbs, 'utf8');
  const stripped = original.replaceAll('settings.section.icon', 'settings.section.removed_icon');
  const errors = checkUiRegistry(ROOT, {
    readFile: (p) => (p === targetAbs ? stripped : readFileSync(p, 'utf8')),
  });
  assert.ok(errors.some((e) => e.includes('forge-experts') && e.includes('missing settings.section.icon')));
});

test('checkUiRegistry rejects undisposed <style> injection', () => {
  const targetRel = 'packages/forge-plugin-devops-workbench/client.js';
  const targetAbs = join(ROOT, targetRel);
  const original = readFileSync(targetAbs, 'utf8');
  const leaked = original.replace(
    /function ensureDeliverableStyle\(\) \{[\s\S]*?\n\s{4}\}/,
    `function ensureDeliverableStyle() {\n      const el = document.createElement('style');\n      document.head.appendChild(el);\n    }`,
  );
  assert.notEqual(leaked, original);
  const errors = checkUiRegistry(ROOT, {
    readFile: (p) => (p === targetAbs ? leaked : readFileSync(p, 'utf8')),
  });
  assert.ok(errors.some((e) => e.includes('ensureDeliverableStyle')));
});

test('checkUiRegistry rejects void-returning style helper in TypeScript source', () => {
  const targetRel = 'packages/forge-plugin-skills-manager/src/sidebar-entry.ts';
  const targetAbs = join(ROOT, targetRel);
  const original = readFileSync(targetAbs, 'utf8');
  const leaked = original.replace(
    /export function ensureSidebarEntryStyle\(\): \(\) => void \{[\s\S]*?\n\}/,
    `export function ensureSidebarEntryStyle(): void {\n  const style = document.createElement("style");\n  document.head.appendChild(style);\n}`,
  );
  assert.notEqual(leaked, original);
  const errors = checkUiRegistry(ROOT, {
    readFile: (p) => (p === targetAbs ? leaked : readFileSync(p, 'utf8')),
  });
  assert.ok(errors.some((e) => e.includes('ensureSidebarEntryStyle')));
});

test('checkUiRegistry rejects unregistered UI-bearing packages', () => {
  const withoutMail = UI_REGISTRY.filter((entry) => entry.packageName !== '@heluo/forge-plugin-mail');
  const errors = checkUiRegistry(ROOT, { registry: withoutMail });
  assert.ok(errors.some((e) => e.includes('@heluo/forge-plugin-mail') && e.includes('not registered in scripts/lib/ui-registry.mjs')));
});

test('checkUiRegistry rejects unregistered package declaring exports["./client"] only', () => {
  const synthRoot = resolve(tmpdir(), 'forge-ui-registry-synth');
  const packagesDir = join(synthRoot, 'packages');
  const manifestPath = join(packagesDir, 'custom-ui', 'package.json');
  const errors = checkUiRegistry(synthRoot, {
    registry: [],
    exists: (p) => p === packagesDir || p === manifestPath,
    readDir: () => [{ name: 'custom-ui', isDirectory: () => true }],
    readFile: (p) => (
      p === manifestPath
        ? JSON.stringify({ name: '@heluo/custom-ui', exports: { './client': './dist/client.js' } })
        : ''
    ),
  });
  assert.ok(errors.some((e) => e.includes('@heluo/custom-ui') && e.includes('not registered in scripts/lib/ui-registry.mjs')));
});

test('checkUiRegistry enforces non-empty sourceFiles, zIndexCeiling, comments, balanced ensureStyle, injectPluginStyles, duplicates, and valid JSON', () => {
  const synthRoot = resolve(tmpdir(), 'forge-ui-registry-guards');
  const entryA = join(synthRoot, 'packages', 'forge-a', 'client.js');
  const entryB = join(synthRoot, 'packages', 'forge-b', 'client.js');
  const makeEntry = (overrides = {}) => ({
    packageName: '@heluo/forge-a',
    dir: 'packages/forge-a',
    clientEntry: 'client.js',
    sourceFiles: ['client.js'],
    cssPrefixes: ['fa-'],
    settingsSections: [],
    sidebarPanels: [],
    zIndexCeiling: 1000,
    requiresStyleDisposal: true,
    ...overrides,
  });

  const emptySourceErrors = checkUiRegistry(synthRoot, {
    registry: [makeEntry({ sourceFiles: [] })],
    checkCoverage: false,
    exists: (p) => p === entryA,
    readFile: () => '',
  });
  assert.ok(emptySourceErrors.some((e) => e.includes('sourceFiles must not be empty')));

  const zIndexErrors = checkUiRegistry(synthRoot, {
    registry: [makeEntry()],
    checkCoverage: false,
    exists: (p) => p === entryA,
    readFile: () => 'const style = { zIndex: 9999 };',
  });
  assert.ok(zIndexErrors.some((e) => e.includes('z-index 9999 exceeds')));

  const commentOrderErrors = checkUiRegistry(synthRoot, {
    registry: [makeEntry({ settingsSections: [{ id: 'sec-a', order: 42, requiresIcon: false }] })],
    checkCoverage: false,
    exists: (p) => p === entryA,
    readFile: () => '// id: "sec-a", order: 42\nconst x = 1;',
  });
  assert.ok(commentOrderErrors.some((e) => e.includes('expected order 42 not found')));

  const balancedOk = checkUiRegistry(synthRoot, {
    registry: [makeEntry()],
    checkCoverage: false,
    exists: (p) => p === entryA,
    readFile: () => [
      'function ensureAStyle() {',
      '  if (typeof document === "undefined") {',
      '    return null;',
      '  }',
      '  const el = document.createElement("style");',
      '  document.head.appendChild(el);',
      '  return () => el.remove();',
      '}',
    ].join('\n'),
  });
  assert.deepEqual(balancedOk, []);

  const discardedInject = checkUiRegistry(synthRoot, {
    registry: [makeEntry()],
    checkCoverage: false,
    exists: (p) => p === entryA,
    readFile: () => '  injectPluginStyles("a", ".fa-x {}");\n',
  });
  assert.ok(discardedInject.some((e) => e.includes('injectPluginStyles() return value is discarded')));

  const dupErrors = checkUiRegistry(synthRoot, {
    registry: [
      makeEntry({ settingsSections: [{ id: 'dup', order: 1, requiresIcon: false }] }),
      makeEntry({
        packageName: '@heluo/forge-a',
        dir: 'packages/forge-a',
        cssPrefixes: ['fa-'],
        settingsSections: [{ id: 'dup', order: 2, requiresIcon: false }],
      }),
    ],
    checkCoverage: false,
    exists: (p) => p === entryA || p === entryB,
    readFile: () => 'const a = { id: "dup", order: 1 }; const b = { id: "dup", order: 2 };',
  });
  assert.ok(dupErrors.some((e) => e.includes('duplicate packageName')));
  assert.ok(dupErrors.some((e) => e.includes('duplicate dir')));
  assert.ok(dupErrors.some((e) => e.includes('duplicate CSS prefix "fa-"')));
  assert.ok(dupErrors.some((e) => e.includes('duplicate settings.section id "dup"')));

  const badJsonDir = join(synthRoot, 'packages');
  const badJsonManifest = join(badJsonDir, 'broken', 'package.json');
  const badJsonErrors = checkUiRegistry(synthRoot, {
    registry: [],
    exists: (p) => p === badJsonDir || p === badJsonManifest,
    readDir: () => [{ name: 'broken', isDirectory: () => true }],
    readFile: () => '{not valid json',
  });
  assert.ok(badJsonErrors.some((e) => e.includes('packages/broken/package.json: invalid JSON')));
});
