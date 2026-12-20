import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { classifyChanges, formatRoutingSummary } from '../scripts/ci-classify-changes.mjs';

const script = fileURLToPath(new URL('../scripts/ci-classify-changes.mjs', import.meta.url));

function createGitFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ci-phase1-routing-'));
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

function classify(repo, base, head) {
  return classifyChanges({
    eventName: 'pull_request',
    event: { pull_request: { base: { sha: base }, head: { sha: head } } },
    githubSha: head,
    cwd: repo.root,
  });
}

function writeManifest(repo, documents, extra = {}) {
  repo.write('scripts/ci/docs-lane-manifest.json', `${JSON.stringify({
    schemaVersion: 1,
    documents,
    specialPolicies: [],
    dynamicReaders: [],
    ...extra,
  }, null, 2)}\n`);
}

test('the docs lane comes from reviewed consumer evidence and defaults unlisted paths to full', (t) => {
  const repo = createGitFixture(t);
  const safeDocs = [
    'docs/architecture/safe.md',
    'docs/design/verification/safe.md',
  ];
  const blockedDoc = 'docs/design/blocked.md';
  const unlistedDoc = 'docs/design/unlisted.md';
  const consumer = 'tests/guard-consumer.test.mjs';
  for (const path of [...safeDocs, blockedDoc, unlistedDoc]) repo.write(path, '# initial\n');
  repo.write(consumer, "readFileSync('docs/design/blocked.md', 'utf8');\n");
  writeManifest(repo, [
    ...safeDocs.map((path) => ({ path, consumers: [] })),
    { path: blockedDoc, consumers: [consumer] },
  ]);
  let base = repo.commit('seed');

  for (const path of [...safeDocs, blockedDoc, unlistedDoc]) {
    repo.write(path, '# changed\n');
    const head = repo.commit(`edit ${path}`);
    const decision = classify(repo, base, head);
    const expectedSuite = safeDocs.includes(path) ? 'docs' : 'full';
    assert.equal(decision.test_suite, expectedSuite, path);
    assert.equal(decision.run_platforms, false, path);
    assert.equal(decision.dsh_mode, 'none', path);
    assert.equal(decision.run_windows_git, false, path);
    base = head;
  }

  // A new Markdown file or a mixed code change never borrows the docs fast path.
  repo.write('docs/design/brand-new-doc.md', '# new\n');
  const addedHead = repo.commit('add design doc');
  const addedDecision = classify(repo, base, addedHead);
  assert.equal(addedDecision.test_suite, 'full');
  assert.equal(addedDecision.run_platforms, false);

  repo.write('docs/architecture/safe.md', '# mixed\n');
  repo.write('packages/example/src/app.mjs', 'export const changed = true;\n');
  const mixedDecision = classify(repo, addedHead, repo.commit('mixed'));
  assert.equal(mixedDecision.test_suite, 'full');
  assert.equal(mixedDecision.run_platforms, true);
});

test('a missing manifest fails closed even for an ordinary Markdown update', (t) => {
  const repo = createGitFixture(t);
  repo.write('docs/architecture/safe.md', '# initial\n');
  const base = repo.commit('seed');
  repo.write('docs/architecture/safe.md', '# changed\n');
  const decision = classify(repo, base, repo.commit('edit'));
  assert.equal(decision.test_suite, 'full');
  assert.equal(decision.run_platforms, false);
});

test('CLI writes a structured routing summary when GITHUB_STEP_SUMMARY is set', (t) => {
  const repo = createGitFixture(t);
  const overview = 'docs/architecture/overview.md';
  repo.write(overview, '# initial\n');
  writeManifest(repo, [{ path: overview, consumers: [] }]);
  const base = repo.commit('seed');
  repo.write(overview, '# updated\n');
  const head = repo.commit('edit architecture doc');
  const eventPath = join(repo.root, 'event.json');
  const outputPath = join(repo.root, 'output.txt');
  const summaryPath = join(repo.root, 'summary.md');
  writeFileSync(eventPath, JSON.stringify({ pull_request: { base: { sha: base }, head: { sha: head } } }));

  const result = spawnSync(process.execPath, [script], {
    cwd: repo.root,
    env: {
      ...repo.env,
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_OUTPUT: outputPath,
      GITHUB_STEP_SUMMARY: summaryPath,
      GITHUB_SHA: head,
    },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(outputPath, 'utf8'), 'test_suite=docs\nrun_platforms=false\ndsh_mode=none\nrun_windows_git=false\n');
  const summary = readFileSync(summaryPath, 'utf8');
  assert.match(summary, /### CI 变更分类与路由摘要/u);
  assert.match(summary, /\| Ubuntu 校验通道 \(`test_suite`\) \| `docs` \|/u);
  assert.match(summary, /\| 跨平台矩阵 \(`run_platforms`\) \| `false` \|/u);
  assert.match(summary, /\| DSH 路由 \(`dsh_mode`\) \| `none` \(skip\) \|/u);
  assert.match(summary, /`run-unit-tests-shard-1`, `run-static-and-tests-shard-2`/u);
  assert.match(
    summary,
    /`verify-linux-x64-platform-and-bundle`, `verify-linux-arm64-platform-and-cli`, `test-windows-x64-credentials`, `test-windows-x64-iam`, `require-windows-x64-results`/u,
  );

  const fullSummary = formatRoutingSummary({
    test_suite: 'full',
    run_platforms: true,
    dsh_mode: 'contract',
    run_windows_git: false,
    reason: 'platform-relevant changes',
  });
  assert.match(fullSummary, /\| DSH 路由 \(`dsh_mode`\) \| `contract` \(L1 contract\) \|/u);
  assert.match(fullSummary, /`check-docs-and-repo`, `DSH install rehearsal`, `Windows Git checks`/u);
});
