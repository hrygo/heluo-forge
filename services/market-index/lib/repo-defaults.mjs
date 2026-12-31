// Repo-source defaults loader for `aihub-gate.mjs`.
// Replaced at standalone build time by `scripts/build-aihub-gate.mjs` with an
// inlined JSON snapshot so standalone artifacts have zero repo-path coupling.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractPatchIdentities, HOST_RESERVED_IDS } from './gate-plugin.mjs';
import { OFFICIAL_ROWS } from '../../../packages/forge-enterprise-bundle/src/reflow.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export const TOOL_VERSION = '0.1.0';

/**
 * Load default baseline metadata and protected IDs/package names from the live
 * workspace source tree when running `services/market-index/aihub-gate.mjs` directly.
 */
export async function loadGateDefaults() {
  const baseDir = join(REPO_ROOT, 'packages', 'forge-enterprise-bundle');
  const basePkg = JSON.parse(readFileSync(join(baseDir, 'package.json'), 'utf8'));
  const patchText = readFileSync(join(baseDir, 'cordis.patch.yml'), 'utf8');
  const dshVersion = readFileSync(join(REPO_ROOT, '.dsh-version'), 'utf8').trim();
  const { exclusiveRows, ownedRows } = await import('../../../packages/forge-enterprise-bundle/src/managed-plugins.mjs');

  const patchEntries = extractPatchIdentities(patchText);
  const protectedIds = new Set([...OFFICIAL_ROWS, ...HOST_RESERVED_IDS]);
  const protectedNames = new Set([...exclusiveRows.values(), ...ownedRows.values()]);

  for (const entry of patchEntries) {
    if (entry.id) protectedIds.add(entry.id);
    if (entry.name && entry.name !== 'cordis:group') protectedNames.add(entry.name);
  }

  return {
    toolVersion: TOOL_VERSION,
    enterprisePackage: basePkg.name,
    enterpriseVersion: basePkg.version,
    dshEngine: basePkg.engines?.dsh ?? `>=${dshVersion}`,
    lockedDshVersion: dshVersion,
    protectedIds: [...protectedIds].sort(),
    protectedNames: [...protectedNames].sort(),
  };
}
