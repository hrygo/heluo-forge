/**
 * Plugin icon resolution coverage.
 *
 * DSH resolves an inserted plugin's icon per entry, not per bundle:
 *   - a package-root plugin uses `package.json#icon`, else its `./icon` export;
 *   - a subpath plugin uses only `./<subpath>/icon`.
 *
 * A bundle that inserts a subpath plugin without that export leaves the plugin
 * row on the panel's default artwork. This test walks every bundle patch and
 * asserts each inserted `@heluo/forge-*` entry resolves a concrete icon file.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGES_DIR = join(REPO_ROOT, 'packages');
const PLUGIN_PREFIX = '@heluo/';

function readPackage(dir) {
  const path = join(PACKAGES_DIR, dir, 'package.json');
  return existsSync(path) ? { dir, path, manifest: JSON.parse(readFileSync(path, 'utf8')) } : null;
}

/** Inserted plugin names, deduplicated, in patch order. */
function insertedPlugins() {
  const names = [];
  for (const dir of readdirSync(PACKAGES_DIR)) {
    const patch = join(PACKAGES_DIR, dir, 'cordis.patch.yml');
    if (!existsSync(patch)) continue;
    const text = readFileSync(patch, 'utf8');
    for (const match of text.matchAll(/name:\s*['"]?([^'"\n]+?)['"]?\s*$/gm)) {
      const name = match[1].trim();
      if (name.startsWith(PLUGIN_PREFIX) && !names.includes(name)) names.push(name);
    }
  }
  return names;
}

/** Resolve one plugin name to the file DSH would use, or null when undeclared. */
function resolveIcon(name, packages) {
  const parts = name.split('/');
  const packageName = `${parts[0]}/${parts[1]}`;
  const subpath = parts.slice(2).join('/');
  const owner = packages.get(packageName);
  if (!owner) return { owner: packageName, file: null, reason: 'package not found' };
  const { dir, manifest } = owner;
  const exports = manifest.exports ?? {};

  if (subpath !== '') {
    const target = exports[`./${subpath}/icon`];
    if (typeof target !== 'string') return { owner: packageName, subpath, file: null, reason: `missing "./${subpath}/icon" export` };
    return { owner: packageName, subpath, file: join(PACKAGES_DIR, dir, target) };
  }

  const target = typeof manifest.icon === 'string' ? manifest.icon : exports['./icon'];
  if (typeof target !== 'string') return { owner: packageName, file: null, reason: 'no icon field or "./icon" export' };
  return { owner: packageName, file: join(PACKAGES_DIR, dir, target) };
}

test('every inserted forge plugin resolves an existing icon file', () => {
  const packages = new Map();
  for (const dir of readdirSync(PACKAGES_DIR)) {
    const pkg = readPackage(dir);
    if (pkg) packages.set(pkg.manifest.name, pkg);
  }

  const names = insertedPlugins();
  assert.ok(names.length > 10, `expected the bundle patches to insert forge plugins, got ${names.length}`);

  const failures = [];
  for (const name of names) {
    const resolved = resolveIcon(name, packages);
    if (!resolved.file || !existsSync(resolved.file)) {
      failures.push(`${name}: ${resolved.reason ?? `icon file missing (${resolved.file})`}`);
    }
  }
  assert.deepEqual(failures, [], `plugins without a resolvable icon:\n${failures.join('\n')}`);
});

test('subpath plugins declare an icon export rather than falling back to the bundle icon', () => {
  const packages = new Map();
  for (const dir of readdirSync(PACKAGES_DIR)) {
    const pkg = readPackage(dir);
    if (pkg) packages.set(pkg.manifest.name, pkg);
  }
  const subpath = insertedPlugins().filter((name) => name.split('/').length > 2);
  assert.ok(subpath.length > 0, 'expected at least one subpath plugin in the bundle patches');
  for (const name of subpath) {
    const resolved = resolveIcon(name, packages);
    assert.ok(resolved.file, `${name} must declare "./<subpath>/icon"`);
  }
});