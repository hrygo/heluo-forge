import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Global static UI registry for all UI-bearing `@heluo/*` packages.
 * Serves as the single executable ledger for slot order uniqueness,
 * icon coverage, CSS namespace isolation, and `<style>` disposal hygiene.
 */
export const UI_REGISTRY = Object.freeze([
  Object.freeze({
    packageName: '@heluo/forge-core-brand',
    dir: 'packages/forge-core-brand',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['heluo-forge-brand-']),
    settingsSections: Object.freeze([]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1200,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-core-iam',
    dir: 'packages/forge-core-iam',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['fiam-', 'heluo-iam-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'forge-iam', order: -10, requiresIcon: true }),
      Object.freeze({ id: 'forge-my-stats', order: -5, requiresIcon: true }),
      Object.freeze({ id: 'forge-models', order: 10, requiresIcon: true }),
    ]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1100,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-engineering-bundle',
    dir: 'packages/forge-engineering-bundle',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['heluo-engineering-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'forge-engineering', order: 30, requiresIcon: true }),
    ]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1000,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-desktop-actions',
    dir: 'packages/forge-plugin-desktop-actions',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['heluo-desktop-actions-']),
    settingsSections: Object.freeze([]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1000,
    requiresStyleDisposal: false,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-devops',
    dir: 'packages/forge-plugin-devops',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['heluo-devops-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'devops-readiness', order: 29, requiresIcon: false }),
      Object.freeze({ id: 'devops', order: 60, requiresIcon: false }),
    ]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1000,
    requiresStyleDisposal: false,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-devops-workbench',
    dir: 'packages/forge-plugin-devops-workbench',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['heluo-wb-']),
    settingsSections: Object.freeze([]),
    sidebarPanels: Object.freeze([
      Object.freeze({ id: 'forge-devops-workbench', order: 20 }),
    ]),
    zIndexCeiling: 1100,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-experts',
    dir: 'packages/forge-plugin-experts',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['fexp-', 'forge-experts-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'forge-experts', order: 26, requiresIcon: true }),
    ]),
    sidebarPanels: Object.freeze([
      Object.freeze({ id: 'forge-experts-directory', order: 25 }),
    ]),
    zIndexCeiling: 1100,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-gitee',
    dir: 'packages/forge-plugin-gitee',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['heluo-gitee-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'gitee', order: 50, requiresIcon: false }),
    ]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1000,
    requiresStyleDisposal: false,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-mail',
    dir: 'packages/forge-plugin-mail',
    clientEntry: 'lib/client.js',
    sourceFiles: Object.freeze(['src/client.ts']),
    cssPrefixes: Object.freeze(['fmail-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'forge-mail', order: 58, requiresIcon: true }),
    ]),
    sidebarPanels: Object.freeze([
      Object.freeze({ id: 'forge-mail', order: 30 }),
    ]),
    zIndexCeiling: 1200,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-market',
    dir: 'packages/forge-plugin-market',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['heluo-market-']),
    settingsSections: Object.freeze([]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1000,
    requiresStyleDisposal: false,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-meeting',
    dir: 'packages/forge-plugin-meeting',
    clientEntry: 'lib/client.js',
    sourceFiles: Object.freeze(['src/client/index.ts']),
    cssPrefixes: Object.freeze(['fmeet-']),
    settingsSections: Object.freeze([]),
    sidebarPanels: Object.freeze([
      Object.freeze({ id: 'meeting', order: 3 }),
    ]),
    zIndexCeiling: 1000,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-skills-manager',
    dir: 'packages/forge-plugin-skills-manager',
    clientEntry: 'lib/client.js',
    sourceFiles: Object.freeze([
      'src/client.ts',
      'src/sidebar-entry.ts',
      'src/query-tool-rows.ts',
      'src/settings-nav-icon.ts',
    ]),
    cssPrefixes: Object.freeze(['dssm-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'skills-manager', order: 25, requiresIcon: true }),
    ]),
    sidebarPanels: Object.freeze([
      Object.freeze({ id: 'skills-manager', order: 2 }),
    ]),
    zIndexCeiling: 1100,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-wps',
    dir: 'packages/forge-plugin-wps',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['hfd-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'forge-docs', order: 56, requiresIcon: true }),
    ]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1000,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-xiaoyuan',
    dir: 'packages/forge-plugin-xiaoyuan',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['xy-', 'hxy-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'xiaoyuan', order: 55, requiresIcon: true }),
    ]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1000,
    requiresStyleDisposal: false,
  }),
]);

function hasOrderInSource(source, sectionId, expectedOrder) {
  const escapedId = sectionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const direct = new RegExp(`id\\s*:\\s*['"]${escapedId}['"][\\s\\S]{0,160}?order\\s*:\\s*${expectedOrder}\\b`);
  if (direct.test(source)) return true;
  if (new RegExp(`\\border\\s*:\\s*${expectedOrder}\\b`).test(source)) return true;
  if (new RegExp(`(?:SECTION_ORDER|SETTINGS_SECTION_ORDER|SIDEBAR_ENTRY_ORDER|SIDEBAR_PANEL_ORDER)\\s*=\\s*${expectedOrder}\\b`).test(source)) {
    return true;
  }
  return false;
}

function hasSectionIconInSource(source, sectionId) {
  if (!source.includes('settings.section.icon') && !source.includes('ICON_SLOT')) return false;
  if (sectionId === 'forge-my-stats') {
    return source.includes("statsSlot(ctx.slots, 'settings.section.icon'") && source.includes("id: 'forge-my-stats'");
  }
  if (sectionId === 'forge-engineering') {
    return source.includes('ICON_SLOT') && source.includes('SECTION_ID');
  }
  const escapedId = sectionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`['"]settings\\.section\\.icon['"][\\s\\S]{0,200}?id\\s*:\\s*['"]${escapedId}['"]`).test(source)) {
    return true;
  }
  if (source.includes('MAIN_PANEL_KEY') && source.includes(`'${sectionId}'`)) {
    return true;
  }
  return false;
}

function inspectStyleDisposal(filePath, source) {
  const issues = [];
  if (!/createElement\s*\(\s*['"]style['"]\s*\)/.test(source)) return issues;
  const hasRemove = /\.(?:remove\s*\(|remove\?\.\s*\(|removeChild\s*\()/.test(source);
  if (!hasRemove) {
    issues.push(`${filePath}: injects <style> via createElement('style') without calling .remove() / removeChild()`);
  }
  const fnPattern = /function\s+(ensure[A-Za-z0-9_]*Style[A-Za-z0-9_]*)\s*\([^)]*\)(?:\s*:\s*([^{]+))?\s*\{([\s\S]*?)\n\s*\}/g;
  for (const match of source.matchAll(fnPattern)) {
    const [, fnName, returnType, body] = match;
    if (returnType && /\bvoid\b/.test(returnType) && !/=>\s*void/.test(returnType)) {
      issues.push(`${filePath}: ${fnName} declares void return instead of returning a style disposer`);
      continue;
    }
    if (!/return\s*\(\s*\)\s*=>/.test(body)) {
      issues.push(`${filePath}: ${fnName} does not return a disposer callback`);
    }
  }
  return issues;
}

export function checkUiRegistry(root, options = {}) {
  const registry = options.registry ?? UI_REGISTRY;
  const fileExists = options.exists ?? existsSync;
  const readText = options.readFile ?? ((p) => readFileSync(p, 'utf8'));
  const errors = [];

  const seenPackages = new Set();
  const seenDirs = new Set();
  const seenPrefixes = new Map();
  const seenSettingsIds = new Map();
  const seenSettingsOrders = new Map();
  const seenSidebarIds = new Map();
  const seenSidebarOrders = new Map();

  for (const entry of registry) {
    if (seenPackages.has(entry.packageName)) {
      errors.push(`duplicate packageName in UI_REGISTRY: ${entry.packageName}`);
    }
    seenPackages.add(entry.packageName);

    if (seenDirs.has(entry.dir)) {
      errors.push(`duplicate dir in UI_REGISTRY: ${entry.dir}`);
    }
    seenDirs.add(entry.dir);

    for (const prefix of entry.cssPrefixes ?? []) {
      const owner = seenPrefixes.get(prefix);
      if (owner) {
        errors.push(`duplicate CSS prefix "${prefix}": ${owner} vs ${entry.packageName}`);
      } else {
        seenPrefixes.set(prefix, entry.packageName);
      }
    }

    const entryPath = join(root, entry.dir, entry.clientEntry);
    if (!fileExists(entryPath)) {
      errors.push(`${entry.packageName}: missing clientEntry ${join(entry.dir, entry.clientEntry)}`);
    }

    const combinedSources = [];
    for (const rel of entry.sourceFiles ?? []) {
      const relPath = join(entry.dir, rel);
      const absPath = join(root, relPath);
      if (!fileExists(absPath)) {
        errors.push(`${entry.packageName}: missing source file ${relPath}`);
        continue;
      }
      const source = readText(absPath);
      combinedSources.push({ relPath, source });
      if (entry.requiresStyleDisposal) {
        errors.push(...inspectStyleDisposal(relPath, source));
      }
    }

    const joinedSource = combinedSources.map((item) => item.source).join('\n');

    for (const section of entry.settingsSections ?? []) {
      const prevId = seenSettingsIds.get(section.id);
      if (prevId) {
        errors.push(`duplicate settings.section id "${section.id}": ${prevId} vs ${entry.packageName}`);
      } else {
        seenSettingsIds.set(section.id, entry.packageName);
      }
      const prevOrder = seenSettingsOrders.get(section.order);
      if (prevOrder) {
        errors.push(`duplicate settings.section order ${section.order}: ${prevOrder} vs ${entry.packageName} (${section.id})`);
      } else {
        seenSettingsOrders.set(section.order, `${entry.packageName} (${section.id})`);
      }
      if (joinedSource && !hasOrderInSource(joinedSource, section.id, section.order)) {
        errors.push(`${entry.packageName}: settings.section "${section.id}" expected order ${section.order} not found in source`);
      }
      if (section.requiresIcon && joinedSource && !hasSectionIconInSource(joinedSource, section.id)) {
        errors.push(`${entry.packageName}: settings.section "${section.id}" missing settings.section.icon registration`);
      }
    }

    for (const panel of entry.sidebarPanels ?? []) {
      const prevId = seenSidebarIds.get(panel.id);
      if (prevId) {
        errors.push(`duplicate sidebar.panellist id "${panel.id}": ${prevId} vs ${entry.packageName}`);
      } else {
        seenSidebarIds.set(panel.id, entry.packageName);
      }
      const prevOrder = seenSidebarOrders.get(panel.order);
      if (prevOrder) {
        errors.push(`duplicate sidebar.panellist order ${panel.order}: ${prevOrder} vs ${entry.packageName} (${panel.id})`);
      } else {
        seenSidebarOrders.set(panel.order, `${entry.packageName} (${panel.id})`);
      }
      if (joinedSource && !hasOrderInSource(joinedSource, panel.id, panel.order)) {
        errors.push(`${entry.packageName}: sidebar.panellist "${panel.id}" expected order ${panel.order} not found in source`);
      }
    }
  }

  if (options.checkCoverage !== false) {
    const packagesDir = join(root, 'packages');
    const readDir = options.readDir ?? readdirSync;
    if (fileExists(packagesDir)) {
      for (const entry of readDir(packagesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.startsWith('forge-')) continue;
        const pkgRoot = join(packagesDir, entry.name);
        const manifestPath = join(pkgRoot, 'package.json');
        if (!fileExists(manifestPath)) continue;
        let pkg;
        try {
          pkg = JSON.parse(readText(manifestPath));
        } catch {
          continue;
        }
        const hasClient = Boolean(pkg.dsh?.client)
          || Boolean(pkg.exports?.['./client'])
          || fileExists(join(pkgRoot, 'client.js'))
          || fileExists(join(pkgRoot, 'lib', 'client.js'));
        if (hasClient && typeof pkg.name === 'string' && !seenPackages.has(pkg.name)) {
          errors.push(`${pkg.name} (packages/${entry.name}) ships a client UI but is not registered in scripts/lib/ui-registry.mjs; add a UI_REGISTRY entry with unique slot orders, icon coverage, and cssPrefixes`);
        }
      }
    }
  }

  return errors;
}
