#!/usr/bin/env node
/**
 * Fetch, validate, and stage the upstream EGM snapshot or resolve a tag-pinned
 * upstream commit for reproducible tag reruns.
 *
 * Usage:
 *   node scripts/fetch-egm-upstream.mjs --output <dir> [--commit <sha>] [--from <path>] [--json]
 *   node scripts/fetch-egm-upstream.mjs --resolve-for-tag <tag> --repo <owner/name> [--private-build <n>] [--json]
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  EGM_UPSTREAM_ERROR_CODES,
  EgmUpstreamError,
  resolveTagPinnedEgmCommit,
  stageEgmUpstream,
} from './lib/egm-upstream.mjs';

export function parseArguments(argv) {
  const options = {
    output: undefined,
    commit: undefined,
    from: undefined,
    resolveForTag: undefined,
    repo: undefined,
    privateBuild: 1,
    json: false,
  };
  const valued = new Map([
    ['--output', 'output'],
    ['--commit', 'commit'],
    ['--from', 'from'],
    ['--resolve-for-tag', 'resolveForTag'],
    ['--repo', 'repo'],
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
    if (arg === '--private-build') {
      const value = argv[index + 1];
      if (value === undefined || !/^\d+$/u.test(value) || Number(value) < 1) {
        throw new EgmUpstreamError('BAD_ARGUMENT', '--private-build must be a positive integer');
      }
      options.privateBuild = Number(value);
      index += 1;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    throw new EgmUpstreamError('BAD_ARGUMENT', `unknown argument ${arg}`);
  }

  if (options.resolveForTag !== undefined) {
    if (options.output !== undefined) {
      throw new EgmUpstreamError('BAD_ARGUMENT', '--resolve-for-tag cannot be combined with --output');
    }
    if (!options.repo) {
      throw new EgmUpstreamError('BAD_ARGUMENT', '--repo is required with --resolve-for-tag');
    }
  } else if (!options.output) {
    throw new EgmUpstreamError('BAD_ARGUMENT', '--output or --resolve-for-tag is required');
  }
  return options;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || undefined;

  if (options.resolveForTag !== undefined) {
    const resolved = await resolveTagPinnedEgmCommit({
      tag: options.resolveForTag,
      repo: options.repo,
      privateBuild: options.privateBuild,
      token,
    });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(resolved, null, 2)}\n`);
    } else {
      process.stdout.write(`${resolved.commit ?? ''}\n`);
    }
    return;
  }

  const provenance = await stageEgmUpstream({
    destination: resolve(options.output),
    commit: options.commit,
    fromPath: options.from,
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
