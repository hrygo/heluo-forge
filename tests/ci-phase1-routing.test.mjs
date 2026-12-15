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

test('Phase 1 docs lane expands to non-test-read architecture and design Markdown while excluding consumer paths', (t) => {
  const repo = createGitFixture(t);
  const docsFastPath = [
    'docs/architecture/platform-architecture.md',
    'docs/design/ci-pipeline-staged-optimization.md',
    'docs/design/verification/sample.md',
  ];
  const excludedToFull = [
    'docs/design/README.md',
    'docs/design/plugins/forge-gitee.md',
    'docs/design/services/desktop-shell.md',
    'docs/contracts/identity.md',
    'docs/teamflow/contract.md',
  ];
  for (const path of [...docsFastPath, ...excludedToFull]) repo.write(path, '# initial\n');
  let base = repo.commit('seed');

  for (const path of [...docsFastPath, ...excludedToFull]) {
    repo.write(path, '# changed\n');
    const head = repo.commit(`edit ${path}`);
    const decision = classify(repo, base, head);
    const expectedSuite = docsFastPath.includes(path) ? 'docs' : 'full';
    assert.equal(decision.test_suite, expectedSuite, path);
    assert.equal(decision.run_platforms, false, path);
    assert.equal(decision.run_dsh_host_probe, false, path);
    assert.equal(decision.run_windows_git, false, path);
    base = head;
  }

  // Adding a new Markdown file under docs/architecture or docs/design stays fail-closed on full.
  repo.write('docs/design/brand-new-doc.md', '# new\n');
  const addedHead = repo.commit('add design doc');
  const addedDecision = classify(repo, base, addedHead);
  assert.equal(addedDecision.test_suite, 'full');
  assert.equal(addedDecision.run_platforms, false);
});

test('CLI writes a structured routing summary when GITHUB_STEP_SUMMARY is set', (t) => {
  const repo = createGitFixture(t);
  repo.write('docs/architecture/overview.md', '# initial\n');
  const base = repo.commit('seed');
  repo.write('docs/architecture/overview.md', '# updated\n');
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
  assert.equal(readFileSync(outputPath, 'utf8'), 'test_suite=docs\nrun_platforms=false\nrun_dsh_host_probe=false\nrun_dsh_rehearsal=false\nrun_windows_git=false\n');
  const summary = readFileSync(summaryPath, 'utf8');
  assert.match(summary, /### CI 变更分类与路由摘要/u);
  assert.match(summary, /\| Ubuntu 校验通道 \(`test_suite`\) \| `docs` \|/u);
  assert.match(summary, /\| 跨平台矩阵 \(`run_platforms`\) \| `false` \|/u);
  assert.match(summary, /\| DSH 宿主探针 \(`run_dsh_host_probe`\) \| `skip` \|/u);
  assert.match(summary, /\| DSH 安装演练 \(`run_dsh_rehearsal`\) \| `skip` \|/u);
  assert.match(summary, /`run-unit-tests-shard-1`, `run-static-and-tests-shard-2`/u);
  assert.match(
    summary,
    /`verify-linux-x64-platform-and-bundle`, `verify-linux-arm64-platform-and-cli`, `test-windows-x64-credentials`, `test-windows-x64-iam`, `require-windows-x64-results`/u,
  );

  const fullSummary = formatRoutingSummary({
    test_suite: 'full',
    run_platforms: true,
    run_dsh_host_probe: true,
    run_dsh_rehearsal: false,
    run_windows_git: false,
    reason: 'platform-relevant changes',
  });
  assert.match(fullSummary, /\| DSH 宿主探针 \(`run_dsh_host_probe`\) \| `run` \|/u);
  assert.match(fullSummary, /\| DSH 安装演练 \(`run_dsh_rehearsal`\) \| `skip` \|/u);
  assert.match(fullSummary, /`check-docs-and-repo`, `DSH install rehearsal`, `Windows Git checks`/u);
});
