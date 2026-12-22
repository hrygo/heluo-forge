import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const NODE_FS = Object.freeze({ readFileSync, statSync });

function isRegularFile(fsApi, targetPath) {
  try {
    const stat = fsApi.statSync(targetPath);
    return stat.isFile() || stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function isInsideDir(baseDir, candidatePath) {
  const rel = relative(baseDir, candidatePath);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

function resolveBinRelative(pkg, preferredBin) {
  if (typeof pkg?.bin === 'string' && pkg.bin.trim() !== '') {
    return pkg.bin.trim();
  }
  if (pkg?.bin !== null && typeof pkg?.bin === 'object' && !Array.isArray(pkg.bin)) {
    if (typeof preferredBin === 'string' && typeof pkg.bin[preferredBin] === 'string' && pkg.bin[preferredBin].trim() !== '') {
      return pkg.bin[preferredBin].trim();
    }
    const first = Object.values(pkg.bin).find((value) => typeof value === 'string' && value.trim() !== '');
    if (first) return first.trim();
  }
  return null;
}

function resolveSdkRelative(pkg, preferredEntry) {
  if (typeof preferredEntry === 'string' && preferredEntry.trim() !== '') {
    return preferredEntry.trim();
  }
  if (typeof pkg?.exports === 'string' && pkg.exports.trim() !== '') {
    return pkg.exports.trim();
  }
  if (pkg?.exports !== null && typeof pkg?.exports === 'object' && !Array.isArray(pkg.exports)) {
    const rootExport = pkg.exports['.'] ?? pkg.exports;
    if (typeof rootExport === 'string' && rootExport.trim() !== '') return rootExport.trim();
    if (rootExport !== null && typeof rootExport === 'object') {
      for (const key of ['import', 'node', 'default', 'require']) {
        if (typeof rootExport[key] === 'string' && rootExport[key].trim() !== '') {
          return rootExport[key].trim();
        }
      }
    }
  }
  if (typeof pkg?.module === 'string' && pkg.module.trim() !== '') return pkg.module.trim();
  if (typeof pkg?.main === 'string' && pkg.main.trim() !== '') return pkg.main.trim();
  return 'index.js';
}

function resolveCliBinaryPath(packageDir, relPath, platform, fsApi) {
  const candidate = resolve(packageDir, relPath);
  if (!isInsideDir(packageDir, candidate)) return null;
  if (platform === 'win32') {
    if (!candidate.toLowerCase().endsWith('.exe')) {
      const exeCandidate = `${candidate}.exe`;
      if (isInsideDir(packageDir, exeCandidate) && isRegularFile(fsApi, exeCandidate)) {
        return exeCandidate;
      }
    }
    if (isRegularFile(fsApi, candidate)) return candidate;
    return null;
  }
  return isRegularFile(fsApi, candidate) ? candidate : null;
}

/**
 * Stateless real-time resolution for a single runtime dependency.
 *
 * Resolution order:
 * 1. L3 user explicit `binPath` (when present and exists on disk)
 * 2. `<runtimeDepsRoot>/node_modules/<pkg>/package.json` directly (never relies on `.bin/`)
 * 3. Not ready (`ready: false, source: 'none'`)
 */
export function resolveDep(spec, { rootDir, platform = process.platform, fs = NODE_FS } = {}) {
  const id = typeof spec?.id === 'string' ? spec.id : '';
  const packageName = typeof spec?.packageName === 'string' && spec.packageName !== '' ? spec.packageName : null;

  if (typeof spec?.binPath === 'string' && spec.binPath !== '') {
    if (isRegularFile(fs, spec.binPath)) {
      return Object.freeze({
        id,
        ready: true,
        source: 'user-override',
        packageName,
        version: null,
        packageDir: null,
        binPath: spec.binPath,
        entryPath: spec.binPath,
      });
    }
  }

  if (packageName === null || typeof rootDir !== 'string' || rootDir === '') {
    return Object.freeze({
      id,
      ready: false,
      source: 'none',
      packageName,
      version: null,
      packageDir: null,
      binPath: null,
      entryPath: null,
    });
  }

  const packageDir = join(rootDir, 'node_modules', ...packageName.split('/'));
  const manifestPath = join(packageDir, 'package.json');
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return Object.freeze({
      id,
      ready: false,
      source: 'none',
      packageName,
      version: null,
      packageDir: null,
      binPath: null,
      entryPath: null,
    });
  }

  if (pkg === null || typeof pkg !== 'object' || pkg.name !== packageName || typeof pkg.version !== 'string') {
    return Object.freeze({
      id,
      ready: false,
      source: 'none',
      packageName,
      version: null,
      packageDir: null,
      binPath: null,
      entryPath: null,
    });
  }

  const kind = spec?.kind ?? 'cli';
  if (kind === 'asset') {
    return Object.freeze({
      id,
      ready: true,
      source: 'runtime-deps',
      packageName: pkg.name,
      version: pkg.version,
      packageDir,
      binPath: null,
      entryPath: packageDir,
    });
  }

  if (kind === 'sdk') {
    const relEntry = resolveSdkRelative(pkg, spec?.entry);
    const entryPath = resolve(packageDir, relEntry);
    if (!isInsideDir(packageDir, entryPath) || !isRegularFile(fs, entryPath)) {
      return Object.freeze({
        id,
        ready: false,
        source: 'none',
        packageName: pkg.name,
        version: pkg.version,
        packageDir,
        binPath: null,
        entryPath: null,
      });
    }
    return Object.freeze({
      id,
      ready: true,
      source: 'runtime-deps',
      packageName: pkg.name,
      version: pkg.version,
      packageDir,
      binPath: null,
      entryPath,
    });
  }

  // kind === 'cli'
  const relBin = resolveBinRelative(pkg, spec?.bin);
  const binPath = relBin === null ? null : resolveCliBinaryPath(packageDir, relBin, platform, fs);
  if (binPath === null) {
    return Object.freeze({
      id,
      ready: false,
      source: 'none',
      packageName: pkg.name,
      version: pkg.version,
      packageDir,
      binPath: null,
      entryPath: null,
    });
  }

  return Object.freeze({
    id,
    ready: true,
    source: 'runtime-deps',
    packageName: pkg.name,
    version: pkg.version,
    packageDir,
    binPath,
    entryPath: binPath,
  });
}
