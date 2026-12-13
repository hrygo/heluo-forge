import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runPackagingGateCheck } from '../scripts/check-packaging-gates.mjs';
import { scanFusionBundle, scanStandaloneBundle } from '../src/packaging-gates.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = dirname(HERE);
const CHECK_SCRIPT = join(PKG_ROOT, 'scripts', 'check-packaging-gates.mjs');

function buildTestAsar(filePaths) {
  const root = { files: {} };
  for (const rel of filePaths) {
    const parts = rel.split('/');
    let cur = root.files;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (i === parts.length - 1) {
        cur[part] = { size: 0, offset: '0' };
      } else {
        cur[part] ??= { files: {} };
        cur = cur[part].files;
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

test('standalone bundle gate blocks DSH/Cordis/Playwright on POSIX and Windows paths, allows @heluo/iam-core and standalone driver', () => {
  const clean = scanStandaloneBundle({
    filePaths: [
      'src/main.mjs',
      'src/coremail-login.mjs',
      'src/auth-broker.mjs',
      'drivers/coremail-standalone-driver.mjs',
      'node_modules/@heluo/iam-core/index.js',
      'resources/coremail-runtime/src/managed/local-session.js',
    ],
    packageJson: {
      dependencies: {
        '@heluo/iam-core': 'workspace:*',
      },
    },
  });
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.violations, []);

  // Must block DSH/Cordis fixtures (POSIX & Windows)
  const dshBlocked = scanStandaloneBundle({
    filePaths: [
      'packages/dsh-mail/client.js',
      'src/managed/dsh-host.js',
      'drivers/dsh-workspace-driver.mjs',
      'drivers\\dsh-workspace-driver.mjs',
      'node_modules/@cordisjs/core/lib/index.js',
      'node_modules/forge-core-iam/index.js',
      'node_modules/forge-core-credentials-keychain/index.js',
    ],
    packageJson: {
      dependencies: {
        '@cordisjs/core': '^1.0.0',
        '@heluo/forge-core-iam': 'workspace:*',
      },
    },
  });
  assert.equal(dshBlocked.ok, false);
  assert.equal(dshBlocked.violations.length, 9);
  assert.ok(dshBlocked.violations.every((v) => v.code === 'STANDALONE_DSH_FORBIDDEN'));

  // Must block Playwright/Chromium fixtures (including @playwright/*) in both standalone and fusion
  const pwTargets = [
    'node_modules/playwright-core/index.js',
    'node_modules\\playwright\\index.js',
    'node_modules/@playwright/test/index.js',
    'resources/ms-playwright/chromium-1140/chrome',
    'resources/chrome-headless-shell/headless',
  ];
  const pwStandalone = scanStandaloneBundle({
    filePaths: pwTargets,
    packageJson: { devDependencies: { '@playwright/test': '^1.49.0' } },
  });
  assert.equal(pwStandalone.ok, false);
  assert.equal(pwStandalone.violations.length, 6);
  assert.ok(pwStandalone.violations.every((v) => v.code === 'PLAYWRIGHT_FORBIDDEN'));

  const pwFusion = scanFusionBundle({
    filePaths: pwTargets,
    packageJson: { devDependencies: { '@playwright/test': '^1.49.0' } },
  });
  assert.equal(pwFusion.ok, false);
  assert.equal(pwFusion.violations.length, 6);
  assert.ok(pwFusion.violations.every((v) => v.code === 'PLAYWRIGHT_FORBIDDEN'));

  // Fusion bundle allows DSH/Cordis while blocking Playwright
  const fusionClean = scanFusionBundle({
    filePaths: ['drivers/dsh-workspace-driver.mjs', 'node_modules/@cordisjs/core/lib/index.js'],
    packageJson: { dependencies: { '@cordisjs/core': '^1.0.0' } },
  });
  assert.equal(fusionClean.ok, true);
  assert.deepEqual(fusionClean.violations, []);
});

test('runPackagingGateCheck scans unpacked directories, app.asar archives, symlinks, and validates CLI mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hf-pkg-gate-'));
  try {
    const cleanDir = join(dir, 'clean');
    mkdirSync(join(cleanDir, 'resources'), { recursive: true });
    writeFileSync(join(cleanDir, 'resources', 'app.asar'), buildTestAsar(['src/main.mjs', 'drivers/coremail-standalone-driver.mjs']));
    const pkgPath = join(dir, 'package.json');
    writeFileSync(pkgPath, JSON.stringify({ dependencies: { '@heluo/iam-core': 'workspace:*' } }));

    const cleanRes = runPackagingGateCheck({ mode: 'standalone', unpackedDir: cleanDir, packageJsonPath: pkgPath });
    assert.equal(cleanRes.ok, true);

    const cliOut = execFileSync(process.execPath, [CHECK_SCRIPT, 'standalone', cleanDir, pkgPath], { encoding: 'utf8' });
    assert.match(cliOut, /Packaging gate passed \(standalone\)/u);

    // Broken symlink must not crash walkFiles (lstatSync)
    const symlinkDir = join(dir, 'symlink-test');
    mkdirSync(symlinkDir, { recursive: true });
    symlinkSync('/nonexistent/target', join(symlinkDir, 'safe-link'));
    assert.equal(runPackagingGateCheck({ mode: 'standalone', unpackedDir: symlinkDir }).ok, true);

    // app.asar containing forbidden DSH file must fail standalone gate
    const dirtyAsarDir = join(dir, 'dirty-asar');
    mkdirSync(join(dirtyAsarDir, 'resources'), { recursive: true });
    writeFileSync(join(dirtyAsarDir, 'resources', 'app.asar'), buildTestAsar(['drivers/dsh-workspace-driver.mjs']));
    const dirtyRes = runPackagingGateCheck({ mode: 'standalone', unpackedDir: dirtyAsarDir });
    assert.equal(dirtyRes.ok, false);
    assert.equal(dirtyRes.violations[0].code, 'STANDALONE_DSH_FORBIDDEN');
    assert.match(dirtyRes.violations[0].target, /app\.asar\/drivers\/dsh-workspace-driver\.mjs/u);

    // Fusion mode via runPackagingGateCheck allows DSH but blocks @playwright
    const fusionRes = runPackagingGateCheck({ mode: 'fusion', unpackedDir: dirtyAsarDir });
    assert.equal(fusionRes.ok, true);

    // Invalid CLI mode exits with code 2
    assert.throws(
      () => execFileSync(process.execPath, [CHECK_SCRIPT, 'invalid-mode', cleanDir], { stdio: 'pipe' }),
      (err) => err.status === 2,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('electron-builder.coremail.yml configures isolated appId, coremail-main entry, valid UUIDv4 nsis.guid, and zero-DSH/zero-Playwright filters', () => {
  const yml = readFileSync(join(PKG_ROOT, 'electron-builder.coremail.yml'), 'utf8');
  assert.match(yml, /appId:\s*com\.heluo\.coremail\.desktop/u);
  assert.match(yml, /main:\s*src\/coremail-main\.mjs/u);
  assert.match(yml, /drivers\/coremail-standalone-driver\.mjs/u);
  assert.match(yml, /!drivers\/dsh-workspace-driver\.mjs/u);
  assert.match(yml, /!\*\*\/forge-dsh\/\*\*/u);
  assert.match(yml, /!\*\*\/dsh-\*/u);
  assert.match(yml, /!\*\*\/@cordisjs\/\*\*/u);
  assert.match(yml, /!\*\*\/@heluo\/iam-core\/\*\*/u);
  assert.match(yml, /!\*\*\/playwright\*\/\*\*/u);
  assert.match(yml, /!\*\*\/ms-playwright\/\*\*/u);
  assert.match(yml, /guid:\s*[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/iu);
  assert.match(yml, /arm64/u);
  assert.match(yml, /x64/u);
});
