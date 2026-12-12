import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { scanFusionBundle, scanStandaloneBundle } from '../src/packaging-gates.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = dirname(HERE);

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

  // Must block Playwright/Chromium fixtures in both standalone and fusion
  const pwTargets = [
    'node_modules/playwright-core/index.js',
    'node_modules\\playwright\\index.js',
    'resources/ms-playwright/chromium-1140/chrome',
    'resources/chrome-headless-shell/headless',
  ];
  const pwStandalone = scanStandaloneBundle({ filePaths: pwTargets });
  assert.equal(pwStandalone.ok, false);
  assert.equal(pwStandalone.violations.length, 4);
  assert.ok(pwStandalone.violations.every((v) => v.code === 'PLAYWRIGHT_FORBIDDEN'));

  const pwFusion = scanFusionBundle({ filePaths: pwTargets });
  assert.equal(pwFusion.ok, false);
  assert.equal(pwFusion.violations.length, 4);
  assert.ok(pwFusion.violations.every((v) => v.code === 'PLAYWRIGHT_FORBIDDEN'));
});

test('electron-builder.coremail.yml configures isolated appId, 4 targets, and zero-DSH/zero-Playwright filters', () => {
  const yml = readFileSync(join(PKG_ROOT, 'electron-builder.coremail.yml'), 'utf8');
  assert.match(yml, /appId:\s*com\.heluo\.coremail\.desktop/u);
  assert.match(yml, /drivers\/coremail-standalone-driver\.mjs/u);
  assert.match(yml, /!drivers\/dsh-workspace-driver\.mjs/u);
  assert.match(yml, /!\*\*\/@cordisjs\/\*\*/u);
  assert.match(yml, /!\*\*\/playwright\*\/\*\*/u);
  assert.match(yml, /!\*\*\/ms-playwright\/\*\*/u);
  assert.match(yml, /arm64/u);
  assert.match(yml, /x64/u);
});
