/**
 * Build-time CI packaging gates (CORP-DSH-DESIGN-032F §1.1):
 * - Zero DSH / Cordis / Keychain hard-dependency gate for the standalone bundle.
 * - Zero Playwright / Chromium binary closure gate for both desktop bundles.
 */

export const FORBIDDEN_STANDALONE_DSH_RE =
  /(^|[\\/])(dsh|cordis|@cordisjs|forge-dsh|forge-core-iam|forge-core-credentials-keychain)([\\/]|$|[.\-_])/i;

export const FORBIDDEN_PLAYWRIGHT_RE =
  /(^|[\\/])(@playwright|playwright-core|playwright|ms-playwright|chromium-\d+|chrome-headless-shell)([\\/]|$|[.\-_])/i;

function collectDependencyNames(packageJson) {
  if (!packageJson || typeof packageJson !== 'object') return [];
  const names = [];
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const map = packageJson[field];
    if (map && typeof map === 'object') {
      names.push(...Object.keys(map));
    }
  }
  return names;
}

/**
 * Validate an unpacked standalone Coremail Desktop file tree and `package.json`.
 */
export function scanStandaloneBundle({ filePaths = [], packageJson = null } = {}) {
  const violations = [];

  for (const relPath of filePaths) {
    const target = String(relPath ?? '');
    if (FORBIDDEN_STANDALONE_DSH_RE.test(target)) {
      violations.push({ code: 'STANDALONE_DSH_FORBIDDEN', target });
    }
    if (FORBIDDEN_PLAYWRIGHT_RE.test(target)) {
      violations.push({ code: 'PLAYWRIGHT_FORBIDDEN', target });
    }
  }

  for (const dep of collectDependencyNames(packageJson)) {
    if (FORBIDDEN_STANDALONE_DSH_RE.test(dep)) {
      violations.push({ code: 'STANDALONE_DSH_FORBIDDEN', target: `package.json:${dep}` });
    }
    if (FORBIDDEN_PLAYWRIGHT_RE.test(dep)) {
      violations.push({ code: 'PLAYWRIGHT_FORBIDDEN', target: `package.json:${dep}` });
    }
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Validate an unpacked 小原 Work fusion file tree and `package.json`.
 */
export function scanFusionBundle({ filePaths = [], packageJson = null } = {}) {
  const violations = [];

  for (const relPath of filePaths) {
    const target = String(relPath ?? '');
    if (FORBIDDEN_PLAYWRIGHT_RE.test(target)) {
      violations.push({ code: 'PLAYWRIGHT_FORBIDDEN', target });
    }
  }

  for (const dep of collectDependencyNames(packageJson)) {
    if (FORBIDDEN_PLAYWRIGHT_RE.test(dep)) {
      violations.push({ code: 'PLAYWRIGHT_FORBIDDEN', target: `package.json:${dep}` });
    }
  }

  return { ok: violations.length === 0, violations };
}
