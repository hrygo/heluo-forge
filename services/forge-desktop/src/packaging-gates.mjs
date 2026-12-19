/**
 * Build-time CI packaging gate (CORP-DSH-DESIGN-032F / CORP-DSH-PLAN-044):
 * - Zero Playwright / Chromium binary closure gate for the 小原 Work fusion bundle.
 */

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
