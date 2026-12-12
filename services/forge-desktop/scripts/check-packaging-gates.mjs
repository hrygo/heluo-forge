import { lstatSync, openSync, closeSync, readSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { scanFusionBundle, scanStandaloneBundle } from '../src/packaging-gates.mjs';

function readAsarFilePaths(asarPath, asarRelPath) {
  let fd;
  try {
    fd = openSync(asarPath, 'r');
    const headerBuf = Buffer.alloc(16);
    if (readSync(fd, headerBuf, 0, 16, 0) < 16) return [];
    const jsonSize = headerBuf.readUInt32LE(12);
    if (jsonSize <= 0 || jsonSize > 64 * 1024 * 1024) return [];
    const jsonBuf = Buffer.alloc(jsonSize);
    if (readSync(fd, jsonBuf, 0, jsonSize, 16) < jsonSize) return [];
    const parsed = JSON.parse(jsonBuf.toString('utf8'));
    const out = [];
    function collect(node, prefix) {
      if (!node || typeof node !== 'object' || !node.files || typeof node.files !== 'object') return;
      for (const [name, child] of Object.entries(node.files)) {
        const entryPath = `${prefix}/${name}`;
        if (child && typeof child === 'object' && child.files) {
          collect(child, entryPath);
        } else {
          out.push(entryPath);
        }
      }
    }
    collect(parsed, asarRelPath);
    return out;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // ignore close error
      }
    }
  }
}

function walkFiles(rootDir, currentDir = rootDir, acc = []) {
  for (const entry of readdirSync(currentDir)) {
    const full = join(currentDir, entry);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      acc.push(relative(rootDir, full));
    } else if (st.isDirectory()) {
      walkFiles(rootDir, full, acc);
    } else {
      const rel = relative(rootDir, full);
      acc.push(rel);
      if (entry.endsWith('.asar')) {
        acc.push(...readAsarFilePaths(full, rel));
      }
    }
  }
  return acc;
}

export function runPackagingGateCheck({ mode, unpackedDir, packageJsonPath = null }) {
  const filePaths = walkFiles(unpackedDir);
  const packageJson = packageJsonPath ? JSON.parse(readFileSync(packageJsonPath, 'utf8')) : null;
  return mode === 'standalone'
    ? scanStandaloneBundle({ filePaths, packageJson })
    : scanFusionBundle({ filePaths, packageJson });
}

const isMainModule = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
})();

if (isMainModule) {
  const mode = process.argv[2];
  const unpackedDir = process.argv[3];
  if ((mode !== 'standalone' && mode !== 'fusion') || !unpackedDir) {
    console.error('Usage: node check-packaging-gates.mjs <standalone|fusion> <unpackedDir> [packageJsonPath]');
    process.exit(2);
  }
  const result = runPackagingGateCheck({
    mode,
    unpackedDir,
    packageJsonPath: process.argv[4] ?? null,
  });
  if (!result.ok) {
    console.error('Packaging gate failed:', JSON.stringify(result.violations, null, 2));
    process.exit(1);
  }
  console.log(`Packaging gate passed (${mode})`);
}
