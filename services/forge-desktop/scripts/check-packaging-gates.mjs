import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { scanFusionBundle, scanStandaloneBundle } from '../src/packaging-gates.mjs';

function walkFiles(rootDir, currentDir = rootDir, acc = []) {
  for (const entry of readdirSync(currentDir)) {
    const full = join(currentDir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(rootDir, full, acc);
    } else {
      acc.push(relative(rootDir, full));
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.argv[2] === 'fusion' ? 'fusion' : 'standalone';
  const unpackedDir = process.argv[3];
  if (!unpackedDir) {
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
