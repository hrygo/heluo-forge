import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { classifyChanges } from '../scripts/ci-classify-changes.mjs';

function createGitFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ci-phase2-dsh-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'CI Test',
    GIT_AUTHOR_EMAIL: 'ci-test',
    GIT_COMMITTER_NAME: 'CI Test',
    GIT_COMMITTER_EMAIL: 'ci-test',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const write = (rel, content) => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  };
  const commit = (message = 'update') => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  return { root, env, git, write, commit };
}

function classify(repo, base, head, labels = []) {
  return classifyChanges({
    eventName: 'pull_request',
    event: { pull_request: { base: { sha: base }, head: { sha: head }, labels: labels.map((name) => ({ name })) } },
    githubSha: head,
    cwd: repo.root,
  });
}

test('ordinary business package PRs run L1 host probe without L2 install rehearsal', (t) => {
  const repo = createGitFixture(t);
  repo.write('packages/forge-plugin-devops/src/index.mjs', 'export const v = 1;\n');
  const base = repo.commit('seed');
  repo.write('packages/forge-plugin-devops/src/index.mjs', 'export const v = 2;\n');
  const head = repo.commit('update business code');

  const result = classify(repo, base, head);
  assert.equal(result.test_suite, 'full');
  assert.equal(result.run_platforms, true);
  assert.equal(result.run_dsh_host_probe, true);
  assert.equal(result.run_dsh_rehearsal, false);
});

test('install-chain sensitive paths trigger L2 rehearsal and ci:full-dsh labels are ignored', (t) => {
  const repo = createGitFixture(t);
  const sensitivePaths = [
    'packages/forge-plugin-devops/cordis.patch.yml',
    'scripts/build-enterprise-bundle.mjs',
    'services/forge-desktop/runtime-lock.json',
    '.dsh-version',
    'pnpm-lock.yaml',
    'tests/bundle-install-rehearsal.test.mjs',
  ];
  for (const file of sensitivePaths) repo.write(file, 'v1\n');
  repo.write('docs/engineering/guide.md', '# v1\n');
  let base = repo.commit('seed');

  for (const file of sensitivePaths) {
    repo.write(file, 'v2\n');
    const head = repo.commit(`edit ${file}`);
    const result = classify(repo, base, head);
    assert.equal(result.run_dsh_host_probe, true, file);
    assert.equal(result.run_dsh_rehearsal, true, file);
    base = head;
  }

  // Label events no longer trigger or influence routing; only the explicit
  // manual dispatch path can request full rehearsal outside a sensitive diff.
  repo.write('docs/engineering/guide.md', '# v2\n');
  const docHead = repo.commit('edit doc');
  const forced = classify(repo, base, docHead, ['ci:full-dsh']);
  assert.equal(forced.test_suite, 'docs');
  assert.equal(forced.run_platforms, false);
  assert.equal(forced.run_dsh_host_probe, false);
  assert.equal(forced.run_dsh_rehearsal, false);
});

test('non-PR events always run L2 rehearsal', () => {
  for (const eventName of ['push', 'merge_group', 'workflow_dispatch']) {
    const result = classifyChanges({ eventName });
    assert.equal(result.run_dsh_host_probe, true, eventName);
    assert.equal(result.run_dsh_rehearsal, true, eventName);
  }
});

test('check.yml uses exact-key read-only actions/cache and nightly workflow runs uncached cold rehearsal', () => {
  const checkYml = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
  assert.match(checkYml, /uses: actions\/cache@[0-9a-f]{40} # v6\.1\.0/u);
  assert.match(checkYml, /key: dsh-probe-npm-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('\.dsh-version', 'services\/forge-desktop\/runtime-lock\.json'\) \}\}/u);
  assert.doesNotMatch(checkYml, /restore-keys:/u);
  assert.match(checkYml, /run_dsh_rehearsal: \$\{\{ steps\.classify\.outputs\.run_dsh_rehearsal \|\| steps\.revalidate\.outputs\.run_dsh_rehearsal \|\| steps\.full\.outputs\.run_dsh_rehearsal \}\}/u);
  assert.match(checkYml, /\[dsh-probe timing\] install\+verify:/u);
  assert.match(checkYml, /\[dsh-probe timing\] L1 contract probes:/u);
  assert.match(checkYml, /\[dsh-probe timing\] L2 web rehearsal:/u);
  assert.match(checkYml, /\[dsh-probe timing\] L2 sdk rehearsal:/u);

  const nightlyYml = readFileSync(new URL('../.github/workflows/dsh-rehearsal-nightly.yml', import.meta.url), 'utf8');
  assert.match(nightlyYml, /^permissions:\n  contents: read$/mu);
  assert.match(nightlyYml, /^  schedule:\n/mu);
  assert.match(nightlyYml, /^  workflow_dispatch:/mu);
  assert.doesNotMatch(nightlyYml, /actions\/cache/u);
  for (const match of nightlyYml.matchAll(/uses:\s+([^\s#]+)/gu)) {
    assert.match(match[1], /@[0-9a-f]{40}$/u, `unpinned action in nightly workflow: ${match[1]}`);
  }
});
