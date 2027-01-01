#!/usr/bin/env node
/**
 * Release tag ancestry gate for `.github/workflows/release-bundle.yml`.
 *
 * Rules:
 * - Only `v*` tag dispatches are accepted (never branch dispatches).
 * - Non-alpha tags (stable `vX.Y.Z`, beta, rc, etc.) must be reachable from `origin/main`.
 * - Alpha tags (`vX.Y.Z-alpha*`) may be reachable from `origin/main`, or from
 *   `origin/alpha` provided that `origin/main` is an ancestor of `origin/alpha`.
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ALPHA_TAG_PATTERN = /^v\d+\.\d+\.\d+-alpha(?:[.-][0-9A-Za-z]+)*$/u;

export function isAlphaReleaseTag(tag) {
  return typeof tag === 'string' && ALPHA_TAG_PATTERN.test(tag);
}

export function checkReleaseTagAncestry({ refType, refName, headSha, mainRef, alphaRef, isAncestor }) {
  if (refType !== 'tag') {
    return {
      ok: false,
      code: 'NOT_TAG',
      message: 'release-bundle must be dispatched on a tag, not a branch.',
    };
  }
  if (!mainRef) {
    return {
      ok: false,
      code: 'MAIN_REF_MISSING',
      message: 'The protected main branch could not be resolved.',
    };
  }
  if (isAncestor(headSha, mainRef)) {
    return {
      ok: true,
      branch: 'main',
    };
  }
  if (isAlphaReleaseTag(refName)) {
    if (!alphaRef) {
      return {
        ok: false,
        code: 'ALPHA_REF_MISSING',
        message: 'The alpha tag commit is not on main, and the protected alpha branch could not be resolved.',
      };
    }
    if (!isAncestor(mainRef, alphaRef)) {
      return {
        ok: false,
        code: 'MAIN_NOT_ANCESTOR_OF_ALPHA',
        message: 'The protected alpha branch must contain main as an ancestor before publishing an alpha tag.',
      };
    }
    if (!isAncestor(headSha, alphaRef)) {
      return {
        ok: false,
        code: 'TAG_NOT_ON_ALPHA',
        message: 'The alpha tag commit is not reachable from the protected main or alpha branch.',
      };
    }
    return {
      ok: true,
      branch: 'alpha',
      mainAncestorVerified: true,
    };
  }
  return {
    ok: false,
    code: 'TAG_NOT_ON_MAIN',
    message: 'The tag commit is not reachable from the protected main branch.',
  };
}

function parseArgs(argv) {
  const args = {
    repo: process.cwd(),
    refType: process.env.GITHUB_REF_TYPE ?? '',
    refName: process.env.GITHUB_REF_NAME ?? '',
    head: 'HEAD',
    mainRef: undefined,
    alphaRef: undefined,
    hasMainRef: false,
    hasAlphaRef: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--repo') {
      args.repo = resolve(argv[++i] ?? '');
    } else if (token === '--ref-type') {
      args.refType = argv[++i] ?? '';
    } else if (token === '--ref-name') {
      args.refName = argv[++i] ?? '';
    } else if (token === '--head') {
      args.head = argv[++i] ?? '';
    } else if (token === '--main-ref') {
      args.mainRef = argv[++i] ?? '';
      args.hasMainRef = true;
    } else if (token === '--alpha-ref') {
      args.alphaRef = argv[++i] ?? '';
      args.hasAlphaRef = true;
    } else {
      throw new Error(`unknown argument: ${token}`);
    }
  }
  return args;
}

function tryResolveCommit(repo, candidates) {
  for (const ref of candidates) {
    if (!ref) continue;
    try {
      const target = ref.endsWith('^{commit}') ? ref : `${ref}^{commit}`;
      const sha = execFileSync('git', ['-C', repo, 'rev-parse', '--verify', target], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (sha) return sha;
    } catch {
      // Try next candidate ref.
    }
  }
  return '';
}

function isGitAncestor(repo, ancestor, descendant) {
  if (!ancestor || !descendant) return false;
  try {
    execFileSync('git', ['-C', repo, 'merge-base', '--is-ancestor', ancestor, descendant], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

function usage() {
  return 'usage: node scripts/check-release-tag-ancestry.mjs [--repo <dir>] [--ref-type <tag|branch>] [--ref-name <name>] [--head <rev>] [--main-ref <rev>] [--alpha-ref <rev>]';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }
  const headSha = tryResolveCommit(args.repo, [args.head]);
  if (args.refType === 'tag' && !headSha) {
    console.error(`Could not resolve commit for head revision "${args.head}".`);
    process.exitCode = 1;
    return;
  }
  const mainRef = args.hasMainRef
    ? tryResolveCommit(args.repo, [args.mainRef])
    : tryResolveCommit(args.repo, ['refs/remotes/origin/main', 'origin/main']);
  const alphaRef = args.hasAlphaRef
    ? tryResolveCommit(args.repo, [args.alphaRef])
    : tryResolveCommit(args.repo, ['refs/remotes/origin/alpha', 'origin/alpha']);

  const result = checkReleaseTagAncestry({
    refType: args.refType,
    refName: args.refName,
    headSha,
    mainRef,
    alphaRef,
    isAncestor: (ancestor, descendant) => isGitAncestor(args.repo, ancestor, descendant),
  });

  if (!result.ok) {
    console.error(result.message);
    process.exitCode = 1;
    return;
  }
  const suffix = result.mainAncestorVerified ? ' (main verified as ancestor of alpha)' : '';
  console.log(`release-tag-ancestry: ok (${args.refName} reachable from ${result.branch}${suffix})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(`release-tag-ancestry: ${error.message}`);
    process.exitCode = 1;
  }
}
