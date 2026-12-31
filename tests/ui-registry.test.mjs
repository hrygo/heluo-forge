import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkUiRegistry, UI_REGISTRY } from '../scripts/lib/ui-registry.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

test('UI_REGISTRY covers all 14 UI-bearing packages and passes checkUiRegistry', () => {
  assert.equal(UI_REGISTRY.length, 14);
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
  const synthRoot = '/synthetic';
  const packagesDir = join(synthRoot, 'packages');
  const manifestPath = join(packagesDir, 'forge-plugin-synth', 'package.json');
  const errors = checkUiRegistry(synthRoot, {
    registry: [],
    exists: (p) => p === packagesDir || p === manifestPath,
    readDir: () => [{ name: 'forge-plugin-synth', isDirectory: () => true }],
    readFile: (p) => (
      p === manifestPath
        ? JSON.stringify({ name: '@heluo/forge-plugin-synth', exports: { './client': './dist/client.js' } })
        : ''
    ),
  });
  assert.ok(errors.some((e) => e.includes('@heluo/forge-plugin-synth') && e.includes('not registered in scripts/lib/ui-registry.mjs')));
});
