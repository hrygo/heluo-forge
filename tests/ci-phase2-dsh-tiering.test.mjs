import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import {
  DSH_L1_SAFE_INPUTS,
  DSH_MODES,
  classifyChanges,
} from '../scripts/ci-classify-changes.mjs';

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
  write('docs/engineering/guide.md', '# initial\n');
  write('scripts/ci/docs-lane-manifest.json', JSON.stringify({
    schemaVersion: 1,
    documents: [{ path: 'docs/engineering/guide.md', consumers: [] }],
    specialPolicies: [],
    dynamicReaders: [],
  }, null, 2) + '\n');
  const base = commit('seed');
  return { root, env, git, write, commit, base };
}

function classify(repo, base, head, { eventName = 'pull_request', event = undefined } = {}) {
  return classifyChanges({
    eventName,
    event: event ?? { pull_request: { base: { sha: base }, head: { sha: head } } },
    githubSha: head,
    cwd: repo.root,
  });
}

test('the DSH route is a closed three-state enum', () => {
  assert.deepEqual([...DSH_MODES], ['none', 'contract', 'rehearsal']);
});

test('documentation and explicitly isolated paths stay on none while mixed platform work defaults to rehearsal', (t) => {
  const repo = createGitFixture(t);
  repo.write('docs/engineering/guide.md', '# updated\n');
  const docs = repo.commit('docs only');
  const docsResult = classify(repo, repo.base, docs);
  assert.equal(docsResult.test_suite, 'docs');
  assert.equal(docsResult.run_platforms, false);
  assert.equal(docsResult.dsh_mode, 'none');

  repo.write('services/forge-desktop/src/app.mjs', 'export const ui = true;\n');
  const desktop = repo.commit('desktop isolated');
  const desktopResult = classify(repo, docs, desktop);
  assert.equal(desktopResult.test_suite, 'full');
  assert.equal(desktopResult.run_platforms, false);
  assert.equal(desktopResult.dsh_mode, 'none');

  repo.write('docs/engineering/guide.md', '# mixed\n');
  repo.write('packages/forge-plugin-devops/src/index.mjs', 'export const v = 2;\n');
  const mixedResult = classify(repo, desktop, repo.commit('safe source plus docs'));
  assert.equal(mixedResult.dsh_mode, 'rehearsal');
  assert.equal(mixedResult.run_platforms, true);
});

test('only the explicit safe business-source allowlist takes contract mode', (t) => {
  assert.equal(DSH_L1_SAFE_INPUTS.length, 13);
  assert.ok(DSH_L1_SAFE_INPUTS.every((prefix) => prefix.startsWith('packages/') && prefix.endsWith('/')));

  const repo = createGitFixture(t);
  let base = repo.base;
  for (const prefix of DSH_L1_SAFE_INPUTS) {
    const file = `${prefix}probe-fixture.mjs`;
    repo.write(file, 'export const changed = true;\n');
    const head = repo.commit(`edit ${file}`);
    const result = classify(repo, base, head);
    assert.equal(result.dsh_mode, 'contract', file);
    assert.equal(result.run_platforms, true, file);
    base = head;
  }

  for (const file of [
    'packages/forge-plugin-devopsx/src/index.mjs',
    'packages/forge-plugin-market/src/index.mjs',
    'packages/forge-plugin-devops/package.json',
    'packages/forge-plugin-devops/cordis.patch.yml',
    'packages/forge-plugin-devops/client.js',
    'packages/forge-plugin-skills-manager/src/index.mjs',
  ]) {
    repo.write(file, 'changed\n');
    const head = repo.commit(`outside allowlist ${file}`);
    const result = classify(repo, base, head);
    assert.equal(result.dsh_mode, 'rehearsal', file);
    base = head;
  }
});

test('valid changelog fragments accompanying safe business sources keep the contract route', (t) => {
  const repo = createGitFixture(t);
  let base = repo.base;
  repo.write('packages/forge-plugin-devops/src/index.mjs', 'export const changed = 1;\n');
  repo.write('changelog.d/1204-dsh-l1.added.md', '- 安全业务变更。\n');
  const withFragment = repo.commit('safe source plus valid fragment');
  const contract = classify(repo, base, withFragment);
  assert.equal(contract.test_suite, 'full');
  assert.equal(contract.run_platforms, true);
  assert.equal(contract.dsh_mode, 'contract');

  base = withFragment;
  repo.write('packages/forge-plugin-devops/src/index.mjs', 'export const changed = 2;\n');
  repo.write('changelog.d/1204-dsh-l1.added.md', '- 更新安全业务变更。\n');
  const editedFragment = repo.commit('safe source plus fragment edit');
  assert.equal(classify(repo, base, editedFragment).dsh_mode, 'contract');

  base = editedFragment;
  repo.write('packages/forge-plugin-devops/src/index.mjs', 'export const changed = 3;\n');
  rmSync(join(repo.root, 'changelog.d/1204-dsh-l1.added.md'));
  const deletedFragment = repo.commit('safe source plus fragment deletion');
  assert.equal(classify(repo, base, deletedFragment).dsh_mode, 'rehearsal');

  base = deletedFragment;
  repo.write('packages/forge-plugin-devops/src/index.mjs', 'export const changed = 4;\n');
  repo.write('changelog.d/not-a-fragment.md', '- invalid\n');
  const invalidFragment = repo.commit('safe source plus invalid fragment');
  assert.equal(classify(repo, base, invalidFragment).dsh_mode, 'rehearsal');

  const fragmentRepo = createGitFixture(t);
  fragmentRepo.write('changelog.d/1204-only.added.md', '- only fragment\n');
  const fragmentOnly = classify(fragmentRepo, fragmentRepo.base, fragmentRepo.commit('valid fragment only'));
  assert.equal(fragmentOnly.dsh_mode, 'none');
});

test('DSH lifecycle, package closure, tests, fixtures and unknown paths all default to rehearsal', (t) => {
  const repo = createGitFixture(t);
  const rehearsalPaths = [
    '.dsh-version',
    '.node-version',
    '.github/workflows/check.yml',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'packages/forge-plugin-devops/package.json',
    'packages/forge-core-brand/package.json',
    'packages/forge-plugin-devops/cordis.patch.yml',
    'packages/forge-enterprise-bundle/cordis.patch.yml',
    'scripts/ci-classify-changes.mjs',
    'scripts/ci/run-dsh-probe-suite.mjs',
    'scripts/build-enterprise-bundle.mjs',
    'scripts/link-workspace.mjs',
    'scripts/probe/run-bundle-install-rehearsal.mjs',
    'scripts/probe/host-probe-plugin.mjs',
    'scripts/lib/host-probe-gate.mjs',
    'scripts/lib/dsh-probe-runtime.mjs',
    'scripts/run-ci-platform.mjs',
    'tests/bundle-install-rehearsal.test.mjs',
    'tests/host-probe.test.mjs',
    'tests/forge-enterprise-host.test.mjs',
    'tests/forge-enterprise-host-runtime.test.mjs',
    'tests/forge-enterprise-host-management.test.mjs',
    'tests/forge-enterprise-host-market-zones.test.mjs',
    'tests/forge-enterprise-host-offline.test.mjs',
    'tests/forge-enterprise-host-cli.test.mjs',
    'tests/forge-enterprise-host-cli-web.test.mjs',
    'tests/forge-enterprise-host-iam.test.mjs',
    'tests/forge-enterprise-host-xiaoyuan.test.mjs',
    'tests/forge-enterprise-host-offline-suite.test.mjs',
    'tests/forge-enterprise-host-offline-v1.test.mjs',
    'tests/forge-enterprise-host-market.test.mjs',
    'tests/forge-egm-host.test.mjs',
    'tests/forge-ppt-report-host.test.mjs',
    'tests/support/forge-enterprise-host-suite.mjs',
    'tests/support/forge-enterprise-host-cli.mjs',
    'tests/support/forge-enterprise-host-offline.mjs',
    'tests/support/forge-enterprise-host.mjs',
    'tests/support/forge-egm-host.mjs',
    'tests/support/forge-ppt-report-host.mjs',
    'services/forge-desktop/runtime-lock.json',
    'services/forge-desktop/src/runtime.mjs',
    'services/forge-desktop/src/foundation-web.patch.yml',
    'scripts/new-unknown-installer.mjs',
    'tests/support/new-dsh-helper.mjs',
  ];
  let base = repo.base;
  for (const file of rehearsalPaths) {
    repo.write(file, 'v2\n');
    const head = repo.commit(`edit ${file}`);
    const result = classify(repo, base, head);
    assert.equal(result.dsh_mode, 'rehearsal', file);
    assert.equal(result.run_platforms, true, file);
    base = head;
  }
});

test('every non-PR event, including forced workflow_dispatch, runs rehearsal', (t) => {
  const repo = createGitFixture(t);
  for (const [eventName, event] of [
    ['push', { ref: 'refs/heads/main' }],
    ['merge_group', {}],
    ['workflow_dispatch', { inputs: { force_full_dsh: 'true' } }],
    ['workflow_call', { inputs: { revalidate_base: true } }],
  ]) {
    const result = classify(repo, repo.base, repo.base, { eventName, event });
    assert.equal(result.test_suite, 'full', eventName);
    assert.equal(result.dsh_mode, 'rehearsal', eventName);
    assert.equal(result.run_platforms, true, eventName);
  }
});

test('workflow consumers use one closed dsh_mode output and fail closed on classifier errors', () => {
  const checkYml = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(checkYml, /run_dsh_host_probe|run_dsh_rehearsal/u);
  assert.match(checkYml, /dsh_mode: \$\{\{ steps\.classify\.outputs\.dsh_mode \|\| steps\.revalidate\.outputs\.dsh_mode \|\| steps\.full\.outputs\.dsh_mode \}\}/u);
  assert.match(checkYml, /echo 'dsh_mode=rehearsal' >> "\$GITHUB_OUTPUT"/u);
  assert.match(checkYml, /if: needs\.classify-and-route\.result != 'success' \|\| needs\.classify-and-route\.outputs\.dsh_mode != 'none'/u);
  assert.match(checkYml, /Change classification did not succeed; executing rehearsal fail-closed\./u);
  assert.match(checkYml, /Invalid or missing dsh_mode .* executing rehearsal fail-closed\./u);
  assert.match(checkYml, /node scripts\/ci\/run-dsh-probe-suite\.mjs --mode="\$mode" --cache="\$cache"/u);
  assert.match(checkYml, /if \[ "\$invalid" = "1" \]; then exit 1; fi/u);
  assert.doesNotMatch(checkYml, /npm install --prefix/u);
  assert.doesNotMatch(checkYml, /node --test tests\/host-probe\.test\.mjs/u);
});

test('PR DSH cache is restore-only and only a successful main push saves the exact key', () => {
  const checkYml = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
  assert.match(checkYml, /uses: actions\/cache\/restore@[0-9a-f]{40} # v6\.1\.0/u);
  assert.match(checkYml, /uses: actions\/cache\/save@[0-9a-f]{40} # v6\.1\.0/u);
  assert.doesNotMatch(checkYml, /uses: actions\/cache@/u);
  assert.doesNotMatch(checkYml, /restore-keys:/u);
  assert.match(checkYml, /key: dsh-probe-npm-v2-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-\$\{\{ hashFiles\('\.dsh-version', '\.node-version', 'services\/forge-desktop\/runtime-lock\.json'\) \}\}/u);
  assert.match(checkYml, /if: \$\{\{ success\(\) && steps\.dsh-probe\.outcome == 'success' && github\.event_name == 'push' && github\.ref == 'refs\/heads\/main' && steps\.dsh-npm-cache\.outputs\.cache-hit != 'true' \}\}/u);
});

test('nightly workflow owns the only schedule and runs the shared uncached rehearsal on main', () => {
  const nightlyYml = readFileSync(new URL('../.github/workflows/dsh-rehearsal-nightly.yml', import.meta.url), 'utf8');
  const checkYml = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(checkYml, /^  schedule:/mu);
  assert.match(nightlyYml, /^  schedule:\n    # Daily 04:00 CST \(20:00 UTC\) cold uncached rehearsal on main\.\n    - cron: '0 20 \* \* \*'$/mu);
  assert.match(nightlyYml, /^  workflow_dispatch:$/mu);
  assert.match(nightlyYml, /^permissions:\n  contents: read$/mu);
  assert.match(nightlyYml, /^  cancel-in-progress: false$/mu);
  assert.match(nightlyYml, /^    runs-on: ubuntu-24\.04$/mu);
  assert.match(nightlyYml, /^    timeout-minutes: 15$/mu);
  assert.match(nightlyYml, /fetch-depth: 1/u);
  assert.doesNotMatch(nightlyYml, /actions\/cache/u);
  assert.match(nightlyYml, /Nightly DSH rehearsal only accepts refs\/heads\/main/u);
  assert.match(nightlyYml, /GITHUB_STEP_SUMMARY/u);
  assert.match(nightlyYml, /run: node scripts\/ci\/run-dsh-probe-suite\.mjs --mode=rehearsal --cache=off/u);
  assert.doesNotMatch(nightlyYml, /npm install --prefix/u);
  assert.doesNotMatch(nightlyYml, /node --test tests\/host-probe/u);

  const guardIndex = nightlyYml.indexOf('- name: Require the main branch');
  const checkoutIndex = nightlyYml.indexOf('- name: Checkout');
  assert.ok(guardIndex >= 0 && checkoutIndex > guardIndex, 'the main-branch guard must precede checkout');

  for (const match of nightlyYml.matchAll(/uses:\s+([^\s#]+)/gu)) {
    assert.match(match[1], /@[0-9a-f]{40}$/u, `unpinned action in nightly workflow: ${match[1]}`);
  }
});
