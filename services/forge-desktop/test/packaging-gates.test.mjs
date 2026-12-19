import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { scanFusionBundle } from '../src/packaging-gates.mjs';
import { runPackagingGateCheck } from '../scripts/check-packaging-gates.mjs';

const CLI_PATH = fileURLToPath(new URL('../scripts/check-packaging-gates.mjs', import.meta.url));

function buildTestAsar(entries) {
  const root = { files: {} };
  for (const relPath of entries) {
    const parts = relPath.split('/');
    let node = root;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (i === parts.length - 1) {
        node.files[part] = { size: 0, offset: '0' };
      } else {
        node.files[part] ??= { files: {} };
        node = node.files[part];
      }
    }
  }
  const jsonBuf = Buffer.from(JSON.stringify(root), 'utf8');
  const header = Buffer.alloc(16);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(jsonBuf.length + 8, 4);
  header.writeUInt32LE(jsonBuf.length + 4, 8);
  header.writeUInt32LE(jsonBuf.length, 12);
  return Buffer.concat([header, jsonBuf]);
}

test('fusion bundle gate allows DSH/Coremail fusion files and blocks Playwright/Chromium closures on POSIX and Windows paths', () => {
  const clean = scanFusionBundle({
    filePaths: [
      'resources/app.asar',
      'resources/components/coremail/runtime/server.mjs',
      'node_modules/@heluo/forge-core-iam/src/index.mjs',
    ],
    packageJson: {
      dependencies: {
        '@heluo/forge-core-iam': 'workspace:*',
      },
    },
  });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.violations, []);

  const dirty = scanFusionBundle({
    filePaths: [
      'node_modules/playwright-core/index.js',
      'resources\\ms-playwright\\chromium-1148\\chrome.exe',
      'resources/chrome-headless-shell/headless',
    ],
    packageJson: {
      optionalDependencies: {
        '@playwright/test': '1.50.0',
      },
    },
  });
  assert.equal(dirty.ok, false);
  assert.equal(dirty.violations.length, 4);
  assert.ok(dirty.violations.every((v) => v.code === 'PLAYWRIGHT_FORBIDDEN'));
});

test('runPackagingGateCheck scans unpacked directories and .asar archives in fusion mode and rejects unsupported modes', () => {
  const root = mkdtempSync(join(tmpdir(), 'hf-fusion-gate-'));
  try {
    const cleanDir = join(root, 'clean');
    mkdirSync(join(cleanDir, 'resources'), { recursive: true });
    writeFileSync(join(cleanDir, 'resources', 'app.asar'), buildTestAsar(['src/main.mjs', 'src/coremail-login.mjs']));
    const pkgPath = join(root, 'package.json');
    writeFileSync(pkgPath, JSON.stringify({ dependencies: { electron: '35.0.0' } }));

    const cleanRes = runPackagingGateCheck({ mode: 'fusion', unpackedDir: cleanDir, packageJsonPath: pkgPath });
    assert.equal(cleanRes.ok, true);

    const dirtyAsarDir = join(root, 'dirty-asar');
    mkdirSync(join(dirtyAsarDir, 'resources'), { recursive: true });
    writeFileSync(
      join(dirtyAsarDir, 'resources', 'app.asar'),
      buildTestAsar(['src/main.mjs', 'node_modules/playwright-core/lib/index.js']),
    );
    const dirtyRes = runPackagingGateCheck({ mode: 'fusion', unpackedDir: dirtyAsarDir });
    assert.equal(dirtyRes.ok, false);
    assert.match(dirtyRes.violations[0].target, /app\.asar\/node_modules\/playwright-core\/lib\/index\.js/u);

    assert.throws(
      () => runPackagingGateCheck({ mode: 'standalone', unpackedDir: cleanDir }),
      (err) => err.code === 'UNSUPPORTED_GATE_MODE',
    );

    const cliOut = execFileSync(process.execPath, [CLI_PATH, 'fusion', cleanDir, pkgPath], { encoding: 'utf8' });
    assert.match(cliOut, /Packaging gate passed \(fusion\)/u);

    assert.throws(
      () => execFileSync(process.execPath, [CLI_PATH, 'standalone', cleanDir], { stdio: 'pipe' }),
      (err) => err.status === 2,
    );

    const corruptAsarDir = join(root, 'corrupt-asar');
    mkdirSync(join(corruptAsarDir, 'resources'), { recursive: true });
    writeFileSync(join(corruptAsarDir, 'resources', 'app.asar'), Buffer.from('not-a-valid-asar'));
    assert.throws(
      () => runPackagingGateCheck({ mode: 'fusion', unpackedDir: corruptAsarDir }),
      (err) => err.code === 'ASAR_UNREADABLE',
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
