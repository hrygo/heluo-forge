import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ALPHA_TAG_PATTERN, isAlphaReleaseTag } from '../scripts/check-release-tag-ancestry.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT_PATH = join(REPO_ROOT, 'scripts', 'check-release-tag-ancestry.mjs');
const tempDirs = [];

function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-release-tag-ancestry-'));
  tempDirs.push(dir);
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Test User');
  git('config', 'user.email', 'synthetic-test-user');
  const commit = (message) => {
    git('commit', '-q', '--allow-empty', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  return { dir, git, commit };
}

function runGate(repoDir, args = [], env = {}) {
  return spawnSync(process.execPath, [SCRIPT_PATH, '--repo', repoDir, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isAlphaReleaseTag accepts valid alpha prerelease tags and rejects others', () => {
  assert.ok(ALPHA_TAG_PATTERN instanceof RegExp);
  for (const tag of ['v0.3.2-alpha-9.8', 'v0.4.0-alpha.1', 'v0.4.0-alpha', 'v1.2.3-alpha-1.rc2']) {
    assert.equal(isAlphaReleaseTag(tag), true, `expected alpha tag: ${tag}`);
  }
  for (const tag of ['v0.4.0', 'v0.4.0-rc.1', 'v0.4.0-beta.1', 'alpha-1', 'v0.4.0-alpha_1', '0.4.0-alpha.1', '']) {
    assert.equal(isAlphaReleaseTag(tag), false, `expected non-alpha tag: ${tag}`);
  }
});

test('release-bundle.yml invokes scripts/check-release-tag-ancestry.mjs', () => {
  const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'release-bundle.yml'), 'utf8');
  assert.match(workflow, /- name: Refuse anything but an approved tag commit\n\s+run: node scripts\/check-release-tag-ancestry\.mjs\b/u);
});

test('CLI enforces main/alpha ancestry rules across release, alpha, diverged, orphan, and branch cases', () => {
  const { dir, git, commit } = makeTempRepo();
  const base = commit('base');
  const mainC1 = commit('main-c1');
  git('update-ref', 'refs/remotes/origin/main', mainC1);

  // Alpha ahead of main (contains mainC1).
  git('checkout', '-q', '-b', 'alpha-work', mainC1);
  const alphaC1 = commit('alpha-c1');
  git('update-ref', 'refs/remotes/origin/alpha', alphaC1);

  // Diverged alpha missing mainC1.
  git('checkout', '-q', '-b', 'alpha-diverged', base);
  const alphaDiv = commit('alpha-div');

  // Orphan commit on neither main nor alpha.
  git('checkout', '-q', '-b', 'orphan-work', base);
  const orphan = commit('orphan');

  // 1. Stable tag on main passes.
  let res = runGate(dir, ['--ref-type', 'tag', '--ref-name', 'v0.4.0', '--head', mainC1]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /reachable from main/u);

  // 2. Stable tag only on alpha fails.
  res = runGate(dir, ['--ref-type', 'tag', '--ref-name', 'v0.4.0', '--head', alphaC1]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not reachable from the protected main branch/u);

  // 3. Non-alpha prerelease tag (rc) only on alpha fails.
  res = runGate(dir, ['--ref-type', 'tag', '--ref-name', 'v0.4.0-rc.1', '--head', alphaC1]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not reachable from the protected main branch/u);

  // 4. Alpha tag on main passes.
  res = runGate(dir, ['--ref-type', 'tag', '--ref-name', 'v0.3.2-alpha-9.8', '--head', mainC1]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /reachable from main/u);

  // 5. Alpha tags on alpha (containing main) pass.
  for (const tag of ['v0.3.2-alpha-9.8', 'v0.4.0-alpha.1']) {
    res = runGate(dir, ['--ref-type', 'tag', '--ref-name', tag, '--head', alphaC1]);
    assert.equal(res.status, 0, `${tag}: ${res.stderr}`);
    assert.match(res.stdout, /reachable from alpha \(main verified as ancestor of alpha\)/u);
  }

  // 6. Alpha tag on diverged alpha missing main fails.
  res = runGate(dir, ['--ref-type', 'tag', '--ref-name', 'v0.3.2-alpha-9.8', '--head', alphaDiv, '--alpha-ref', alphaDiv]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /must contain main as an ancestor/u);

  // 7. Alpha tag on orphan commit fails.
  res = runGate(dir, ['--ref-type', 'tag', '--ref-name', 'v0.3.2-alpha-9.8', '--head', orphan]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not reachable from the protected main or alpha branch/u);

  // 8. Alpha tag when origin/alpha is missing fails.
  res = runGate(dir, ['--ref-type', 'tag', '--ref-name', 'v0.3.2-alpha-9.8', '--head', alphaC1, '--alpha-ref', '']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /alpha branch could not be resolved/u);

  // 9. Branch dispatch rejected via env vars as invoked in GitHub Actions.
  res = runGate(dir, [], { GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'alpha' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /must be dispatched on a tag/u);
});

test('merge-down preserves reachability for historical alpha tags after main advances', () => {
  const { dir, git, commit } = makeTempRepo();
  const mainC1 = commit('main-c1');
  git('checkout', '-q', '-b', 'main-branch', mainC1);
  git('update-ref', 'refs/remotes/origin/main', mainC1);

  git('checkout', '-q', '-b', 'alpha-branch', mainC1);
  const alphaA1 = commit('alpha-a1');
  git('update-ref', 'refs/remotes/origin/alpha', alphaA1);

  // Initially, alpha tag on A1 passes.
  let res = runGate(dir, ['--ref-type', 'tag', '--ref-name', 'v0.3.2-alpha-9.8', '--head', alphaA1]);
  assert.equal(res.status, 0, res.stderr);

  // Main advances to M2; stale alpha rejects rebuilding A1.
  git('checkout', '-q', 'main-branch');
  const mainM2 = commit('main-m2');
  git('update-ref', 'refs/remotes/origin/main', mainM2);

  res = runGate(dir, ['--ref-type', 'tag', '--ref-name', 'v0.3.2-alpha-9.8', '--head', alphaA1]);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /must contain main as an ancestor/u);

  // Merge-down main into alpha with --no-ff; historical tag commit A1 remains reachable and passes.
  git('checkout', '-q', 'alpha-branch');
  git('merge', '-q', '--no-ff', 'main-branch', '-m', 'chore(alpha): merge main into alpha');
  const alphaA2 = git('rev-parse', 'HEAD');
  git('update-ref', 'refs/remotes/origin/alpha', alphaA2);

  res = runGate(dir, ['--ref-type', 'tag', '--ref-name', 'v0.3.2-alpha-9.8', '--head', alphaA1]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /reachable from alpha \(main verified as ancestor of alpha\)/u);
});
