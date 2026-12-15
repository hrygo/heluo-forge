#!/usr/bin/env node
/**
 * Maintainer helper: read the checked-in EGM upstream lock, download that immutable commit,
 * verify its archive digest, and materialize a validated snapshot directory for inspection.
 * Builds use the lock directly; this tool never resolves a moving branch or rewrites a lock.
 *
 * Usage:
 *   node scripts/fetch-egm-upstream.mjs --output <dir> [--lock <file>] [--json]
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EGM_UPSTREAM_ERROR_CODES,
  EGM_UPSTREAM_LOCK_PATH,
  EgmUpstreamError,
  readEgmUpstreamLock,
  stageEgmUpstream,
} from './lib/egm-upstream.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function parseArguments(argv) {
  const options = { output: undefined, lock: undefined, json: false };
  const valued = new Map([
    ['--output', 'output'],
    ['--lock', 'lock'],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (valued.has(arg)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new EgmUpstreamError('BAD_ARGUMENT', `${arg} requires a value`);
      }
      options[valued.get(arg)] = value;
      index += 1;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    throw new EgmUpstreamError('BAD_ARGUMENT', `unknown argument ${arg}`);
  }

  if (!options.output) {
    throw new EgmUpstreamError('BAD_ARGUMENT', '--output is required');
  }
  return options;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || undefined;
  const lockPath = resolve(options.lock ?? join(REPO_ROOT, EGM_UPSTREAM_LOCK_PATH));
  const lock = readEgmUpstreamLock(lockPath);
  const provenance = await stageEgmUpstream({
    destination: resolve(options.output),
    lock,
    token,
  });
  if (options.json) {
    process.stdout.write(`${JSON.stringify(provenance, null, 2)}\n`);
  } else {
    process.stdout.write(
      `staged ${provenance.repository}@${provenance.ref} (${provenance.commit}, version ${provenance.version}, sha256 ${provenance.archiveSha256})\n`,
    );
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const code = typeof error?.code === 'string' ? error.code : EGM_UPSTREAM_ERROR_CODES.VALIDATION_FAILED;
    process.stderr.write(`${code}: ${error?.message ?? error}\n`);
    process.exitCode = 1;
  });
}
