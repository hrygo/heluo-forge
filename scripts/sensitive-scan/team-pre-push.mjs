#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { gitOutput } from './lib.mjs';

// Git feeds "<local ref> <local sha> <remote ref> <remote sha>" for every ref a
// push would move. Checking that range here turns a broken commit into a refused
// push instead of a red required check minutes later. Standard input stays
// connected because the installed shim forwards it.
process.env.GIT_NO_REPLACE_OBJECTS = '1';

const ZERO = /^0{40,64}$/;
const verifier = resolve(import.meta.dirname, 'verify.mjs');

function pushedBranches(input) {
  const branches = [];
  for (const line of String(input).split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length !== 4) continue;
    const [localRef, localSha, remoteRef, remoteSha] = parts;
    // Tags and deletions carry no commits of their own.
    if (!localRef.startsWith('refs/heads/') || remoteRef.startsWith('refs/tags/') || ZERO.test(localSha)) continue;
    branches.push({ name: localRef.slice('refs/heads/'.length), localSha, remoteSha });
  }
  return branches;
}

function resolveRef(candidates) {
  for (const candidate of candidates) {
    try {
      return gitOutput(['rev-parse', '--verify', `${candidate}^{commit}`]).trim();
    } catch {
      // Try the next conventional baseline name.
    }
  }
  return '';
}

function isAncestor(ancestor, descendant) {
  try {
    gitOutput(['merge-base', '--is-ancestor', ancestor, descendant]);
    return true;
  } catch {
    return false;
  }
}

function mergeBase(a, b) {
  try {
    return gitOutput(['merge-base', a, b]).trim();
  } catch {
    return '';
  }
}

function publishedBase() {
  return resolveRef(['origin/main', 'origin/HEAD', 'main']);
}

function alphaBase(mainSha) {
  if (!mainSha) return '';
  const alphaSha = resolveRef(['origin/alpha', 'alpha']);
  if (!alphaSha || alphaSha === mainSha) return '';
  return isAncestor(mainSha, alphaSha) ? alphaSha : '';
}

function baseFor(branch) {
  // Replaying a branch onto a newer base brings already-published commits into
  // "<remote tip>..<head>", where they look like missing attestations. The merge
  // base with the base branch keeps only what this branch actually delivers; a
  // push of the base branch itself is measured against its own remote tip.
  // Branches cut from alpha (when alpha descends from main) also exclude
  // already-published alpha commits so release/feature PRs targeting alpha pass.
  const published = publishedBase();
  if (published && branch.name !== 'main') {
    const mainMergeBase = mergeBase(published, branch.localSha);
    if (branch.name !== 'alpha') {
      const alpha = alphaBase(published);
      const alphaMergeBase = alpha ? mergeBase(alpha, branch.localSha) : '';
      if (alphaMergeBase && (!mainMergeBase || (alphaMergeBase !== mainMergeBase && isAncestor(mainMergeBase, alphaMergeBase)))) {
        return alphaMergeBase;
      }
    }
    if (mainMergeBase) return mainMergeBase;
  }
  if (branch.remoteSha && !ZERO.test(branch.remoteSha)) return branch.remoteSha;
  return published;
}

function rejected(branch) {
  const base = baseFor(branch);
  if (!base || base === branch.localSha) return '';
  try {
    if (gitOutput(['rev-list', '--count', `${base}..${branch.localSha}`]).trim() === '0') return '';
  } catch {
    return '';
  }
  try {
    execFileSync(process.execPath, [verifier, '--base', base, '--head', branch.localSha], { stdio: ['ignore', 'pipe', 'pipe'] });
    return '';
  } catch (error) {
    // The verifier reports short commit ids and reasons only; never file content.
    return String(error.stderr ?? '').trim() || 'verification failed';
  }
}

function main() {
  let input = '';
  try {
    input = readFileSync(0, 'utf8');
  } catch {
    input = '';
  }
  const failures = [];
  for (const branch of pushedBranches(input)) {
    const detail = rejected(branch);
    if (detail) failures.push({ branch, detail });
  }
  if (!failures.length) return 0;
  for (const { branch, detail } of failures) {
    console.error(`sensitive-scan: ${branch.name} was not pushed`);
    for (const line of detail.split('\n')) console.error(`  ${line}`);
  }
  console.error('sensitive-scan: push blocked; run git rebase to re-sign the branch, then push again');
  return 1;
}

try {
  process.exitCode = main();
} catch {
  console.error('sensitive-scan: blocked; push could not be verified');
  process.exitCode = 1;
}