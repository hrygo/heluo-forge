import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const toPosix = (p) => p.split(sep).join('/');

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
    cssPrefixes: Object.freeze(['heluo-forge-brand-', 'heluo-hero-', 'heluo-cangchi-', 'heluo-rider-']),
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
    cssPrefixes: Object.freeze(['fiam-', 'heluo-iam-', 'forge-iam-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'forge-iam', order: -10, requiresIcon: true }),
      Object.freeze({ id: 'forge-my-stats', order: -5, requiresIcon: true }),
      Object.freeze({ id: 'forge-models', order: 10, requiresIcon: true }),
    ]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1200,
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
    cssPrefixes: Object.freeze(['hda-', 'heluo-desktop-actions-']),
    settingsSections: Object.freeze([]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 2147483000,
    requiresStyleDisposal: false,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-devops',
    dir: 'packages/forge-plugin-devops',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['fdv-', 'heluo-devops-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'devops-readiness', order: 29, requiresIcon: false }),
      Object.freeze({ id: 'devops', order: 60, requiresIcon: false }),
    ]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 9999,
    requiresStyleDisposal: true,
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
    zIndexCeiling: 1200,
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
    zIndexCeiling: 9999,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-gitee',
    dir: 'packages/forge-plugin-gitee',
    clientEntry: 'client.js',
    sourceFiles: Object.freeze(['client.js']),
    cssPrefixes: Object.freeze(['fge-', 'heluo-gitee-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'gitee', order: 50, requiresIcon: false }),
    ]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1000,
    requiresStyleDisposal: true,
  }),
  Object.freeze({
    packageName: '@heluo/forge-plugin-mail',
    dir: 'packages/forge-plugin-mail',
    clientEntry: 'lib/client.js',
    sourceFiles: Object.freeze([
      'src/client.ts',
      'src/ui/styles/tokens.css',
      'src/ui/styles/layout.css',
      'src/ui/styles/list-reader.css',
      'src/ui/styles/compose.css',
      'src/ui/styles/overlays.css',
      'src/ui/styles/capsule-overlay.css',
      'src/ui/styles/workbench.css',
      'src/ui/styles/chat-cards.css',
    ]),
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
    cssPrefixes: Object.freeze(['xy-', 'hxy-', 'forge-xiaoyuan-', 'xiaoyuan-']),
    settingsSections: Object.freeze([
      Object.freeze({ id: 'xiaoyuan', order: 55, requiresIcon: true }),
    ]),
    sidebarPanels: Object.freeze([]),
    zIndexCeiling: 1000,
    requiresStyleDisposal: false,
  }),
]);

function stripComments(source) {
  let out = '';
  let quote = null;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '/' && next === '/' && source[i - 1] !== ':' && source[i - 1] !== '\\') {
      while (i < source.length && source[i] !== '\n') i += 1;
      if (i < source.length) out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 1;
      continue;
    }
    out += ch;
  }
  return out;
}

function extractBalancedBody(source, openBraceIndex) {
  let depth = 0;
  let quote = null;
  for (let i = openBraceIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\' && i + 1 < source.length) i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openBraceIndex + 1, i);
    }
  }
  return null;
}

function hasOrderInSource(source, sectionId, expectedOrder) {
  const escapedId = sectionId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const ids = [escapedId];
  for (const aliasMatch of source.matchAll(new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*['"]${escapedId}['"]`, 'g'))) {
    ids.push(aliasMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  }
  for (const idToken of ids) {
    const isLiteral = idToken === escapedId;
    const idExpr = isLiteral ? `['"]${idToken}['"]` : `\\b${idToken}\\b`;
    if (new RegExp(`id\\s*:\\s*${idExpr}[\\s\\S]{0,220}?order\\s*:\\s*${expectedOrder}\\b`).test(source)) return true;
    if (new RegExp(`order\\s*:\\s*${expectedOrder}\\b[\\s\\S]{0,220}?id\\s*:\\s*${idExpr}`).test(source)) return true;
  }
  if (sectionId === 'forge-my-stats') {
    if (new RegExp(`statsSlot\\s*\\([^,]+,\\s*['"]settings\\.section['"]\\s*,\\s*\\{[\\s\\S]{0,160}?order\\s*:\\s*${expectedOrder}\\b`).test(source)) {
      return true;
    }
  }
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

function inspectStyleDisposal(filePath, rawSource) {
  const source = stripComments(rawSource);
  const issues = [];
  if (/createElement\s*\(\s*['"]style['"]\s*\)/.test(source)) {
    const hasRemove = /\.(?:remove\s*\(|remove\?\.\s*\(|removeChild\s*\()/.test(source);
    if (!hasRemove) {
      issues.push(`${filePath}: injects <style> via createElement('style') without calling .remove() / removeChild()`);
    }
    const fnPattern = /function\s+(ensure[A-Za-z0-9_]*Style[A-Za-z0-9_]*)\s*\([^)]*\)(?:\s*:\s*([^{]+))?\s*\{/g;
    for (const match of source.matchAll(fnPattern)) {
      const [, fnName, returnType] = match;
      if (returnType && /\bvoid\b/.test(returnType) && !/=>\s*void/.test(returnType)) {
        issues.push(`${filePath}: ${fnName} declares void return instead of returning a style disposer`);
        continue;
      }
      const openIdx = match.index + match[0].length - 1;
      const body = extractBalancedBody(source, openIdx);
      if (body === null || !/return\s*\(\s*\)\s*=>/.test(body)) {
        issues.push(`${filePath}: ${fnName} does not return a disposer callback`);
      }
    }
  }
  for (const match of source.matchAll(/\binjectPluginStyles\s*\(/g)) {
    const before = source.slice(Math.max(0, match.index - 80), match.index);
    const linePrefix = before.slice(before.lastIndexOf('\n') + 1);
    const trimmed = linePrefix.trim();
    if (trimmed === '' || trimmed === ';' || trimmed === '{' || trimmed === '}') {
      issues.push(`${filePath}: injectPluginStyles() return value is discarded; register its disposer with ctx.effect`);
    }
  }
  return issues;
}

function inspectZIndexCeiling(filePath, rawSource, ceiling) {
  if (typeof ceiling !== 'number') return [];
  const source = stripComments(rawSource);
  const issues = [];
  for (const match of source.matchAll(/(?:zIndex|z-index|Z_INDEX)\s*[:=]\s*['"]?(\d+)/gi)) {
    const value = Number(match[1]);
    if (value > ceiling) {
      issues.push(`${filePath}: z-index ${value} exceeds UI_REGISTRY zIndexCeiling ${ceiling}`);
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

    const entryRel = toPosix(join(entry.dir, entry.clientEntry));
    const entryPath = join(root, entry.dir, entry.clientEntry);
    if (!fileExists(entryPath)) {
      errors.push(`${entry.packageName}: missing clientEntry ${entryRel}`);
    }

    if (!Array.isArray(entry.sourceFiles) || entry.sourceFiles.length === 0) {
      errors.push(`${entry.packageName}: UI_REGISTRY sourceFiles must not be empty`);
    }

    const combinedSources = [];
    for (const rel of entry.sourceFiles ?? []) {
      const relPath = toPosix(join(entry.dir, rel));
      const absPath = join(root, entry.dir, rel);
      if (!fileExists(absPath)) {
        errors.push(`${entry.packageName}: missing source file ${relPath}`);
        continue;
      }
      const source = readText(absPath);
      combinedSources.push({ relPath, source });
      if (entry.requiresStyleDisposal) {
        errors.push(...inspectStyleDisposal(relPath, source));
      }
      errors.push(...inspectZIndexCeiling(relPath, source, entry.zIndexCeiling));
    }

    const joinedSource = stripComments(combinedSources.map((item) => item.source).join('\n'));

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
        if (!entry.isDirectory()) continue;
        const pkgRoot = join(packagesDir, entry.name);
        const manifestPath = join(pkgRoot, 'package.json');
        if (!fileExists(manifestPath)) continue;
        let pkg;
        try {
          pkg = JSON.parse(readText(manifestPath));
        } catch (error) {
          errors.push(`packages/${entry.name}/package.json: invalid JSON (${error.message})`);
          continue;
        }
        const hasClient = Boolean(pkg.dsh?.client)
          || Boolean(pkg.exports?.['./client'])
          || Boolean(pkg.exports?.['./client.js'])
          || fileExists(join(pkgRoot, 'client.js'))
          || fileExists(join(pkgRoot, 'client.mjs'))
          || fileExists(join(pkgRoot, 'lib', 'client.js'))
          || fileExists(join(pkgRoot, 'dist', 'client.js'));
        if (hasClient && typeof pkg.name === 'string' && !seenPackages.has(pkg.name)) {
          errors.push(`${pkg.name} (packages/${entry.name}) ships a client UI but is not registered in scripts/lib/ui-registry.mjs; add a UI_REGISTRY entry with unique slot orders, icon coverage, and cssPrefixes`);
        }
      }
    }
  }

  return errors;
}

function main() {
  const root = resolve(process.argv[2] ?? process.cwd());
  const errors = checkUiRegistry(root);
  console.log(`ui-registry: ${UI_REGISTRY.length} packages`);
  for (const error of errors) console.error(`- ${error}`);
  if (errors.length > 0) {
    console.error(`ui-registry: ${errors.length} error(s)`);
    process.exit(1);
  }
  console.log('ui-registry: ok');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
