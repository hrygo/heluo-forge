import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

import { classifyChanges, parseRawDiff } from '../scripts/ci-classify-changes.mjs';

const script = fileURLToPath(new URL('../scripts/ci-classify-changes.mjs', import.meta.url));
const MANIFEST_PATH = 'scripts/ci/docs-lane-manifest.json';
const SAFE_DOCS = [
  'docs/engineering/conventions.md',
  'docs/design/verification/sample.md',
  'docs/collaboration/notes.md',
  'docs/operations/runbook.md',
  'docs/plans/plan.md',
];

function docsManifest({ documents, specialPolicies, dynamicReaders = [] } = {}) {
  return {
    schemaVersion: 1,
    documents: documents ?? SAFE_DOCS.map((path) => ({ path, consumers: [] })),
    specialPolicies: specialPolicies ?? [{
      path: 'CHANGELOG.md',
      allowedOperations: ['modified', 'delete-changelog-fragments'],
      validation: 'node --run check:changelog',
      policy: 'issue #1050',
      consumers: [],
    }],
    dynamicReaders,
  };
}

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-ci-classifier-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const template = join(root, 'empty-template');
  mkdirSync(template);
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(root, 'absent-global-config'),
    GIT_TEMPLATE_DIR: template,
    GIT_AUTHOR_NAME: 'CI Test',
    GIT_AUTHOR_EMAIL: 'ci-test',
    GIT_COMMITTER_NAME: 'CI Test',
    GIT_COMMITTER_EMAIL: 'ci-test',
  };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key];
  const git = (...args) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim();
  const write = (path, contents = '# changed\n') => {
    const absolute = join(root, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, contents);
  };
  const commitStaged = () => {
    git('commit', '--quiet', '--no-gpg-sign', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  const commit = () => {
    git('add', '-A', '--');
    return commitStaged();
  };
  git('init', '--quiet', '--initial-branch=main');
  write('docs/guide.md', '# original\n');
  write('docs/deleted.md', '# original\n');
  for (const path of SAFE_DOCS) write(path, '# original\n');
  write('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n');
  write('README.md');
  write('CONTRIBUTING.md');
  write('SECURITY.md');
  write('packages/example/README.md');
  write('src/app.js', 'initial\n');
  write(MANIFEST_PATH, `${JSON.stringify(docsManifest(), null, 2)}\n`);
  const base = commit();
  return { root, env, git, write, commit, commitStaged, base };
}

function pullRequest(base, head) {
  return { pull_request: { base: { sha: base }, head: { sha: head } } };
}

function classify(repo, base, head, extra = {}) {
  const githubSha = execFileSync('git', ['rev-parse', '--verify', 'HEAD^{commit}'], {
    cwd: repo.root,
    encoding: 'utf8',
  }).trim();
  return classifyChanges({
    eventName: 'pull_request',
    event: pullRequest(base, head),
    cwd: repo.root,
    githubSha,
    ...extra,
  });
}

test('keeps ordinary Markdown edits and deletions isolated from platform checks', (t) => {
  const repo = fixture(t);
  repo.write('docs/guide.md', '# revised\n');
  repo.write('README.md', '# revised\n');
  repo.write('CONTRIBUTING.md', '# revised\n');
  repo.write('SECURITY.md', '# revised\n');
  rmSync(join(repo.root, 'docs/deleted.md'));
  const head = repo.commit();
  const result = classify(repo, repo.base, head);
  assert.equal(result.run_platforms, false);
  assert.ok(result.reason.length > 0);
});

function stageIndexFile(repo, path, oid) {
  // Git's index lets these fixtures represent Windows-incompatible names on
  // every host, without creating those names in the working tree.
  repo.git('-c', 'core.protectNTFS=false', '-c', 'core.protectHFS=false',
    '-c', 'core.precomposeUnicode=false',
    'update-index', '--add', '--cacheinfo', `100644,${oid},${path}`);
}

test('classification uses the full diff, including platform changes after 300 documentation paths', (t) => {
  const repo = fixture(t);
  for (let index = 0; index < 301; index += 1) repo.write(`docs/guide-${index}.md`);
  const docs = repo.commit();
  assert.equal(classify(repo, repo.base, docs).run_platforms, false);

  repo.write('packages/forge-core-credentials-keychain/src/store.mjs', 'export {};\n');
  assert.equal(classify(repo, repo.base, repo.commit()).run_platforms, true);
});

test('desktop-only changes skip shared platform checks and keep full Ubuntu', (t) => {
  const repo = fixture(t);
  repo.write('services/forge-desktop/src/app.mjs', 'export {};\n');
  const result = classify(repo, repo.base, repo.commit());
  assert.equal(result.run_platforms, false);
  assert.equal(result.test_suite, 'full');
});

test('only manifest-proven existing Markdown updates take the docs lane', (t) => {
  const repo = fixture(t);
  const prose = [...SAFE_DOCS];
  const consumers = [
    'README.md', 'CONTRIBUTING.md', 'SECURITY.md',
    'docs/design/README.md', 'docs/contracts/identity.md', 'docs/teamflow/contract.md',
  ];
  for (const path of [...prose, ...consumers]) repo.write(path, '# initial\n');
  let base = repo.commit();
  for (const path of [...prose, ...consumers]) {
    repo.write(path, '# changed\n');
    const head = repo.commit();
    const decision = classify(repo, base, head);
    assert.equal(decision.test_suite, prose.includes(path) ? 'docs' : 'full', path);
    if (decision.test_suite === 'docs') {
      assert.equal(decision.run_platforms, false);
      assert.equal(decision.dsh_mode, 'none');
      assert.equal(decision.run_windows_git, false);
    }
    base = head;
  }
  repo.write('docs/plans/new.md');
  const added = repo.commit();
  assert.equal(classify(repo, base, added).test_suite, 'full');
  renameSync(join(repo.root, 'docs/plans/new.md'), join(repo.root, 'docs/plans/renamed.md'));
  const renamed = repo.commit();
  assert.equal(classify(repo, added, renamed).test_suite, 'full');
  rmSync(join(repo.root, 'docs/plans/renamed.md'));
  assert.equal(classify(repo, renamed, repo.commit()).test_suite, 'full');
});

test('CHANGELOG and permitted changelog fragment deletions stay in the docs lane', (t) => {
  const repo = fixture(t);
  const fragment = 'changelog.d/1009-fast-lane.added.md';
  const second = 'changelog.d/1010-release.fixed.md';
  const invalid = 'changelog.d/bad-name.md';
  const nested = 'changelog.d/nested/1011-release.changed.md';
  for (const path of [fragment, second, invalid, nested, 'changelog.d/README.md']) {
    repo.write(path, path.endsWith('README.md') ? '# Fragments\n' : '- entry\n');
  }
  const fragmentsBase = repo.commit();

  repo.write('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- Fast lane.\n');
  const changelogOnly = repo.commit();
  assert.equal(classify(repo, fragmentsBase, changelogOnly).test_suite, 'docs');

  repo.write('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- Fast lane plus release.\n');
  rmSync(join(repo.root, fragment));
  const releaseCombo = repo.commit();
  const combo = classify(repo, changelogOnly, releaseCombo);
  assert.equal(combo.test_suite, 'docs');
  assert.equal(combo.run_platforms, false);
  assert.equal(combo.dsh_mode, 'none');
  assert.equal(combo.run_windows_git, false);

  rmSync(join(repo.root, second));
  const deletionOnly = repo.commit();
  assert.equal(classify(repo, releaseCombo, deletionOnly).test_suite, 'docs');

  repo.write('changelog.d/1012-new.added.md', '- new fragment\n');
  const added = repo.commit();
  assert.equal(classify(repo, deletionOnly, added).test_suite, 'full');

  repo.write('changelog.d/1012-new.added.md', '- edited fragment\n');
  const edited = repo.commit();
  assert.equal(classify(repo, added, edited).test_suite, 'full');

  repo.write('CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n- plus new fragment.\n');
  repo.write('changelog.d/1013-third.security.md', '- security\n');
  const changelogPlusNew = repo.commit();
  assert.equal(classify(repo, edited, changelogPlusNew).test_suite, 'full');

  rmSync(join(repo.root, 'changelog.d/README.md'));
  const readmeDeleted = repo.commit();
  assert.equal(classify(repo, changelogPlusNew, readmeDeleted).test_suite, 'full');

  rmSync(join(repo.root, invalid));
  const invalidDeleted = repo.commit();
  assert.equal(classify(repo, readmeDeleted, invalidDeleted).test_suite, 'full');

  rmSync(join(repo.root, nested));
  const nestedDeleted = repo.commit();
  assert.equal(classify(repo, invalidDeleted, nestedDeleted).test_suite, 'full');

  renameSync(join(repo.root, 'CHANGELOG.md'), join(repo.root, 'CHANGELOG.old.md'));
  const renamed = repo.commit();
  assert.equal(classify(repo, nestedDeleted, renamed).test_suite, 'full');

  repo.git('mv', 'CHANGELOG.old.md', 'CHANGELOG.md');
  const restored = repo.commit();
  repo.git('update-index', '--chmod=+x', 'CHANGELOG.md');
  const executable = repo.commitStaged();
  assert.equal(classify(repo, restored, executable).test_suite, 'full');

  repo.git('update-index', '--chmod=-x', 'CHANGELOG.md');
  repo.write('packages/example/src/app.mjs', 'export const changed = true;\n');
  const mixed = repo.commit();
  const mixedDecision = classify(repo, executable, mixed);
  assert.equal(mixedDecision.test_suite, 'full');
  assert.equal(mixedDecision.run_platforms, true);
});

test('a manifest consumer blocks only the document it reads', (t) => {
  const repo = fixture(t);
  const consumer = 'tests/reader.test.mjs';
  repo.write(consumer, "import { readFileSync } from 'node:fs';\nreadFileSync('docs/design/verification/sample.md');\n");
  repo.write(MANIFEST_PATH, `${JSON.stringify(docsManifest({
    documents: SAFE_DOCS.map((path) => ({
      path,
      consumers: path === 'docs/design/verification/sample.md' ? [consumer] : [],
    })),
  }), null, 2)}\n`);
  const base = repo.commit();
  repo.write('docs/design/verification/sample.md', '# read by a test\n');
  const consumed = repo.commit();
  const blocked = classify(repo, base, consumed);
  assert.equal(blocked.test_suite, 'full');
  assert.equal(blocked.run_platforms, false);

  repo.write('docs/engineering/conventions.md', '# still unread\n');
  const safe = repo.commit();
  assert.equal(classify(repo, consumed, safe).test_suite, 'docs');
});

test('pure market format changes skip native suites while Git inputs and unknown diffs enable Windows Git', (t) => {
  const repo = fixture(t);
  repo.write('services/market-index/index-format.mjs');
  repo.write('services/market-index/test/index-format.test.mjs');
  const format = repo.commit();
  const pure = classify(repo, repo.base, format);
  assert.equal(pure.test_suite, 'full');
  assert.equal(pure.run_platforms, false);
  assert.equal(pure.run_windows_git, false);
  let base = format;
  for (const path of ['packages/forge-core-iam/src/bridge.mjs', 'scripts/sensitive-scan/verify.mjs', 'tests/sensitive-scan-windows-paths.test.mjs', 'scripts/lib/bundle-rules.mjs', '.github/workflows/check.yml']) {
    repo.write(path);
    const head = repo.commit();
    const result = classify(repo, base, head);
    base = head;
    assert.equal(result.run_platforms, true, path);
    assert.equal(result.run_windows_git, path.startsWith('scripts/') || path.startsWith('tests/') || path.startsWith('.github/'), path);
  }
  for (const eventName of ['pull_request', 'push', 'merge_group', 'workflow_dispatch']) {
    const result = classifyChanges({ eventName });
    assert.equal(result.test_suite, 'full');
    assert.equal(result.run_platforms, true);
    assert.equal(result.run_windows_git, true);
  }
});

test('DSH routes distinguish safe package sources from all other platform inputs', (t) => {
  const repo = fixture(t);
  const paths = [
    '.dsh-version',
    '.node-version',
    '.github/workflows/check.yml',
    'scripts/ci-classify-changes.mjs',
    'scripts/link-workspace.mjs',
    'scripts/lib/dsh-version.mjs',
    'scripts/lib/host-probe-gate.mjs',
    'scripts/probe/run-host-probe.mjs',
    'scripts/probe/host-probe-plugin.mjs',
    'tests/host-probe.test.mjs',
    'scripts/build-enterprise-bundle.mjs',
    'scripts/init-enterprise-plugin.mjs',
    'scripts/lib/bundle-archive.mjs',
    'scripts/lib/bundle-manifest.mjs',
    'scripts/lib/bundle-rules.mjs',
    'scripts/lib/bundle-write.mjs',
    'scripts/lib/forge-dependency-rules.mjs',
    'scripts/lib/forge-gate-rules.mjs',
    'scripts/lib/native-resources.mjs',
    'services/forge-desktop/src/foundation-web.patch.yml',
    'services/forge-desktop/src/runtime.mjs',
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
    'tests/support/forge-enterprise-host-suite.mjs',
    'tests/support/forge-enterprise-host-cli.mjs',
    'tests/support/forge-enterprise-host-offline.mjs',
    'tests/support/forge-enterprise-host.mjs',
    'tests/forge-egm-host.test.mjs',
    'tests/support/forge-egm-host.mjs',
    'tests/forge-ppt-report-host.test.mjs',
    'tests/support/forge-ppt-report-host.mjs',
    'services/forge-desktop/runtime-lock.json',
    'packages/forge-enterprise-bundle/cordis.patch.yml',
    'packages/forge-plugin-devops/cordis.patch.yml',
    'packages/forge-plugin-gitee/cordis.patch.yml',
    'packages/forge-core-policy/src/catalog.mjs',
    'packages/forge-core-iam/src/model-gate.mjs',
    'packages/forge-core-credentials-keychain/src/index.mjs',
    'packages/forge-core-brand/src/index.mjs',
    'packages/forge-engineering-bundle/src/switches.mjs',
    'packages/forge-plugin-devops-workbench/cordis.patch.yml',
    'packages/forge-plugin-egm/cordis.patch.yml',
    'packages/forge-plugin-egm/src/provider.mjs',
    'packages/forge-plugin-ppt-report/cordis.patch.yml',
    'packages/forge-plugin-ppt-report/src/provider.mjs',
    'packages/forge-plugin-experts/cordis.patch.yml',
    'packages/forge-plugin-skills-manager/cordis.patch.yml',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
  ];
  let base = repo.base;
  for (const path of paths) {
    repo.write(path);
    const head = repo.commit();
    const result = classify(repo, base, head);
    const expected = path.startsWith('packages/forge-core-policy/src/')
      || path.startsWith('packages/forge-core-iam/src/')
      || path.startsWith('packages/forge-core-credentials-keychain/src/')
      || path.startsWith('packages/forge-core-brand/src/')
      || path.startsWith('packages/forge-engineering-bundle/src/')
      || path.startsWith('packages/forge-plugin-egm/src/')
      || path.startsWith('packages/forge-plugin-ppt-report/src/')
      ? 'contract'
      : 'rehearsal';
    assert.equal(result.dsh_mode, expected, path);
    assert.equal(result.run_platforms, true, path);
    base = head;
  }
});

test('DSH routing skips isolated documentation and defaults package docs or unknown code to rehearsal', (t) => {
  const repo = fixture(t);
  repo.write('docs/guide.md', '# revised\n');
  const docs = repo.commit();
  assert.equal(classify(repo, repo.base, docs).dsh_mode, 'none');

  repo.write('packages/forge-core-policy/docs/DETAIL.md');
  repo.write('packages/forge-engineering-bundle/README.md');
  const packageDocs = classify(repo, docs, repo.commit());
  assert.equal(packageDocs.run_platforms, true);
  assert.equal(packageDocs.dsh_mode, 'rehearsal');

  repo.write('packages/example/src/app.mjs', 'export {};\n');
  const result = classify(repo, repo.git('rev-parse', 'HEAD'), repo.commit());
  assert.equal(result.run_platforms, true);
  assert.equal(result.dsh_mode, 'rehearsal');
});

test('DSH host probe runs when a required input is renamed out of scope', (t) => {
  const repo = fixture(t);
  const input = 'scripts/probe/host-probe-plugin.mjs';
  repo.write(input);
  const base = repo.commit();
  renameSync(join(repo.root, input), join(repo.root, 'docs/moved.md'));
  assert.equal(classify(repo, base, repo.commit()).dsh_mode, 'rehearsal');
});

test('new portable documentation paths skip platforms', async (t) => {
  for (const path of ['docs/new.md', 'docs/新设计/说明.md']) {
    await t.test(JSON.stringify(path), (child) => {
      const repo = fixture(child);
      const oid = repo.git('rev-parse', `${repo.base}:docs/guide.md`);
      stageIndexFile(repo, path, oid);
      const result = classify(repo, repo.base, repo.commitStaged());
      assert.equal(result.run_platforms, false);
      assert.match(result.reason, /documentation-only/u);
    });
  }
});

test('new documentation paths that collide or are not portable run platforms', async (t) => {
  const paths = [
    'docs/CON.md',
    'docs/COM¹.md',
    'docs/colon:name.md',
    'docs/换行\n文件.md',
    'docs/GUIDE.md',
    'docs/CON/guide.md',
    'docs/directory./guide.md',
    'docs/directory /guide.md',
    `docs/${'a'.repeat(256)}/guide.md`,
    'docs/guide.md.',
    'docs/guide.md ',
  ];
  for (const path of paths) {
    await t.test(JSON.stringify(path), (child) => {
      const repo = fixture(child);
      const oid = repo.git('rev-parse', `${repo.base}:docs/guide.md`);
      stageIndexFile(repo, path, oid);
      assert.equal(classify(repo, repo.base, repo.commitStaged()).run_platforms, true);
    });
  }
});

test('a new path that folds onto an existing name runs platforms', async (t) => {
  for (const [existing, added] of [
    ['docs/name.md', 'docs/NAME.md'],
    ['docs/é.md', 'docs/e\u0301.md'],
    // Windows compares through an uppercase table, so both sigma forms collide
    // even though toLowerCase() keeps them apart.
    ['docs/σ.md', 'docs/ς.md'],
  ]) {
    await t.test(JSON.stringify(added), (child) => {
      const repo = fixture(child);
      stageIndexFile(repo, existing, repo.git('rev-parse', `${repo.base}:docs/guide.md`));
      const base = repo.commitStaged();
      stageIndexFile(repo, added, repo.git('rev-parse', `${base}:docs/guide.md`));
      assert.equal(classify(repo, base, repo.commitStaged()).run_platforms, true);
    });
  }
  await t.test('directory where the tree has a file', (child) => {
    const repo = fixture(child);
    const base = repo.base;
    stageIndexFile(repo, 'docs/Design', repo.git('rev-parse', `${base}:docs/guide.md`));
    const advanced = repo.commitStaged();
    stageIndexFile(repo, 'docs/design/guide.md', repo.git('rev-parse', `${advanced}:docs/guide.md`));
    assert.equal(classify(repo, advanced, repo.commitStaged()).run_platforms, true);
  });
  await t.test('file where the tree has a directory', (child) => {
    const repo = fixture(child);
    const base = repo.base;
    stageIndexFile(repo, 'docs/design/other.md', repo.git('rev-parse', `${base}:docs/guide.md`));
    const advanced = repo.commitStaged();
    stageIndexFile(repo, 'docs/Design', repo.git('rev-parse', `${advanced}:docs/guide.md`));
    assert.equal(classify(repo, advanced, repo.commitStaged()).run_platforms, true);
  });
});

test('existing nonportable paths run platforms for both content edits and deletions', async (t) => {
  const paths = [
    'docs/CON.md',
    'docs/aux.example.md',
    'docs/COM¹.md',
    'docs/LpT².example.md',
    'docs/colon:name.md',
    'docs/换行\n文件.md',
    'docs/control\x7fname.md',
    'docs/asterisk*.md',
    'docs/back\\slash.md',
    'docs/CON/guide.md',
    'docs/directory./guide.md',
    'docs/directory /guide.md',
    `docs/${'a'.repeat(256)}/guide.md`,
  ];
  for (const path of paths) {
    await t.test(JSON.stringify(path), (child) => {
      const repo = fixture(child);
      const original = repo.git('rev-parse', `${repo.base}:docs/guide.md`);
      const replacement = repo.git('hash-object', '-w', '--stdin');
      stageIndexFile(repo, path, original);
      const base = repo.commitStaged();
      stageIndexFile(repo, path, replacement);
      const modified = repo.commitStaged();
      assert.equal(classify(repo, base, modified).run_platforms, true, 'modified');
      repo.git('update-index', '--force-remove', '--', path);
      const deleted = repo.commitStaged();
      assert.equal(classify(repo, modified, deleted).run_platforms, true, 'deleted');
    });
  }
});

test('existing portable Unicode documentation can be edited without running platforms', (t) => {
  const repo = fixture(t);
  const path = 'docs/架构/设计.md';
  const original = repo.git('rev-parse', `${repo.base}:docs/guide.md`);
  stageIndexFile(repo, path, original);
  const base = repo.commitStaged();
  const replacement = repo.git('hash-object', '-w', '--stdin');
  stageIndexFile(repo, path, replacement);
  assert.equal(classify(repo, base, repo.commitStaged()).run_platforms, false);
});

test('allows isolated desktop, deploy and skill edits to skip platform jobs while guarding shared boundaries', async (t) => {
  const skipPaths = [
    'services/forge-desktop/src/main.mjs',
    'services/forge-desktop/README.md',
    'scripts/stage-desktop-payload.mjs',
    'scripts/stage-primary-runtime.mjs',
    'scripts/build-desktop-installer.mjs',
    'scripts/derive-brand-icons.mjs',
    'scripts/lib/desktop-archive.mjs',
    'scripts/lib/desktop-after-pack.mjs',
    'scripts/lib/desktop-payload.mjs',
    'scripts/lib/primary-runtime.mjs',
    'scripts/lib/zip-archive.mjs',
    'scripts/probe/run-primary-runtime-probe.mjs',
    'tests/stage-desktop-payload.test.mjs',
    'tests/build-desktop-installer.test.mjs',
    'tests/desktop-archive.test.mjs',
    'tests/desktop-shell-contract.test.mjs',
    'tests/support/asar-fixture.mjs',
    'deploy/clients/README.md',
    '.agents/skills/heluo-forge-release-bundle/SKILL.md',
  ];

  await t.test('isolated desktop/deploy/skill changes plus docs skip platforms', (child) => {
    const repo = fixture(child);
    repo.write('docs/guide.md', '# revised\n');
    for (const path of skipPaths) repo.write(path, '// updated\n');
    const result = classify(repo, repo.base, repo.commit());
    assert.equal(result.run_platforms, false);
    assert.match(result.reason, /isolated non-platform/u);
  });

  const requiredPlatformPaths = [
    'packages/forge-core-credentials-keychain/src/index.mjs',
    'packages/forge-core-iam/src/service.mjs',
    'packages/forge-enterprise-bundle/package.json',
    'packages/forge-core-brand/src/index.mjs',
    'packages/forge-core-policy/src/index.mjs',
    'packages/forge-plugin-devops/cordis.patch.yml',
    'scripts/build-enterprise-bundle.mjs',
    'scripts/verify-enterprise-bundle.mjs',
    'scripts/link-workspace.mjs',
    'scripts/lib/bundle-rules.mjs',
    'scripts/probe/installed-credential-smoke.mjs',
    'scripts/sensitive-scan/scan.mjs',
    '.node-version',
    'package.json',
  ];

  for (const path of requiredPlatformPaths) {
    await t.test(`mixing desktop change with ${path} still runs platforms`, (child) => {
      const repo = fixture(child);
      repo.write('services/forge-desktop/src/main.mjs', '// desktop\n');
      repo.write(path, '// platform-relevant\n');
      const result = classify(repo, repo.base, repo.commit());
      assert.equal(result.run_platforms, true);
    });
  }

  await t.test('non-portable path, collision, or executable mode inside desktop directory runs platforms', (child) => {
    const repo = fixture(child);
    repo.write('services/forge-desktop/CON.mjs', '// reserved\n');
    assert.equal(classify(repo, repo.base, repo.commit()).run_platforms, true);

    const repoCase = fixture(child);
    repoCase.write('services/forge-desktop/layout.mjs', '// lower\n');
    const base = repoCase.commit();
    stageIndexFile(repoCase, 'services/forge-desktop/LAYOUT.mjs', repoCase.git('rev-parse', `${base}:services/forge-desktop/layout.mjs`));
    assert.equal(classify(repoCase, base, repoCase.commitStaged()).run_platforms, true);

    const repoExec = fixture(child);
    repoExec.write('services/forge-desktop/run.mjs', '// exec\n');
    repoExec.git('add', '--', 'services/forge-desktop/run.mjs');
    repoExec.git('update-index', '--chmod=+x', '--', 'services/forge-desktop/run.mjs');
    assert.equal(classify(repoExec, repoExec.base, repoExec.commitStaged()).run_platforms, true);
  });
});

test('runs platforms for any change outside the exact documentation allowlist', async (t) => {
  const paths = [
    'AGENTS.md',
    'other.md',
    'packages/example/README.md',
    'src/app.js',
    'docs/image.svg',
    'docs/index.html',
    'docs/upper.MD',
    'docs-other/guide.md',
    '.github/workflows/check.yml',
    'README.md.js',
  ];
  for (const path of paths) {
    await t.test(path, (child) => {
      const repo = fixture(child);
      repo.write('docs/guide.md', '# documentation change\n');
      repo.write(path, 'other change\n');
      const result = classify(repo, repo.base, repo.commit());
      assert.equal(result.run_platforms, true);
      assert.ok(result.reason.length > 0);
    });
  }
});

test('checks both sides of renames, including disallowed deleted source paths', async (t) => {
  for (const [from, to, expected] of [
    ['packages/example/README.md', 'docs/moved.md', true],
    ['docs/guide.md', 'packages/example/moved.md', true],
    ['docs/guide.md', 'docs/renamed.md', false],
  ]) {
    await t.test(`${from} -> ${to}`, (child) => {
      const repo = fixture(child);
      mkdirSync(dirname(join(repo.root, to)), { recursive: true });
      renameSync(join(repo.root, from), join(repo.root, to));
      assert.equal(classify(repo, repo.base, repo.commit()).run_platforms, expected);
    });
  }
});

test('a renamed source containing Unicode and a newline cannot be hidden', (t) => {
  const repo = fixture(t);
  const source = 'packages/example/旧\n文件.md';
  repo.write(source, '# unchanged contents\n');
  const base = repo.commit();
  renameSync(join(repo.root, source), join(repo.root, 'docs/moved.md'));
  const head = repo.commit();
  const raw = execFileSync('git', ['diff', '--raw', '-z', '--no-abbrev', '--no-renames', base, head, '--'], {
    cwd: repo.root,
    env: repo.env,
    encoding: 'buffer',
  });
  assert.deepEqual(new Set(parseRawDiff(raw).map(({ path, status }) => `${status}:${path}`)),
    new Set([`D:${source}`, 'A:docs/moved.md']));
  assert.equal(classify(repo, base, head).run_platforms, true);
});

test('rejects non-regular files and changes in file mode or type', async (t) => {
  const cases = [
    ['executable addition', (repo) => {
      repo.write('docs/executable.md');
      repo.git('add', '--', 'docs/executable.md');
      repo.git('update-index', '--chmod=+x', '--', 'docs/executable.md');
    }],
    ['executable mode change', (repo) => {
      repo.git('update-index', '--chmod=+x', '--', 'docs/guide.md');
    }],
    ['symlink addition', (repo) => {
      const oid = repo.git('hash-object', '-w', '--stdin');
      repo.git('update-index', '--add', '--cacheinfo', `120000,${oid},docs/link.md`);
    }],
    ['regular file replaced by symlink', (repo) => {
      const oid = repo.git('hash-object', '-w', '--stdin');
      repo.git('update-index', '--cacheinfo', `120000,${oid},docs/guide.md`);
    }],
    ['gitlink addition', (repo) => {
      repo.git('update-index', '--add', '--cacheinfo', `160000,${repo.base},docs/module.md`);
    }],
  ];
  for (const [name, stage] of cases) {
    await t.test(name, (child) => {
      const repo = fixture(child);
      stage(repo);
      assert.equal(classify(repo, repo.base, repo.commitStaged()).run_platforms, true);
    });
  }
  await t.test('symlink deletion', (child) => {
    const repo = fixture(child);
    const oid = repo.git('hash-object', '-w', '--stdin');
    repo.git('update-index', '--add', '--cacheinfo', `120000,${oid},docs/link.md`);
    const base = repo.commitStaged();
    repo.git('update-index', '--force-remove', '--', 'docs/link.md');
    assert.equal(classify(repo, base, repo.commitStaged()).run_platforms, true);
  });
  await t.test('gitlink modification even when Git configuration hides submodules', (child) => {
    const repo = fixture(child);
    repo.git('update-index', '--add', '--cacheinfo', `160000,${repo.base},docs/module.md`);
    const base = repo.commitStaged();
    repo.git('update-index', '--cacheinfo', `160000,${base},docs/module.md`);
    const head = repo.commitStaged();
    repo.git('config', 'diff.ignoreSubmodules', 'all');
    assert.equal(classify(repo, base, head).run_platforms, true);
  });
});

test('PR compares the complete branch diff, not only its last commit', (t) => {
  const repo = fixture(t);
  repo.write('src/app.js', 'changed in an earlier PR commit\n');
  repo.commit();
  repo.write('docs/guide.md', '# changed in final PR commit\n');
  const head = repo.commit();
  assert.equal(classify(repo, repo.base, head).run_platforms, true);
});

test('a head checkout with an advanced base runs platforms', (t) => {
  const repo = fixture(t);
  repo.git('switch', '--quiet', '-c', 'feature');
  repo.write('docs/guide.md', '# feature docs\n');
  const head = repo.commit();
  repo.git('switch', '--quiet', 'main');
  repo.write('src/app.js', 'new main change not present on feature\n');
  const base = repo.commit();
  repo.git('switch', '--quiet', 'feature');
  const result = classify(repo, base, head);
  assert.equal(result.run_platforms, true);
  assert.match(result.reason, /PR base has advanced/u);
});

test('a stale documentation event cannot skip platform checks for a newer code checkout', (t) => {
  const repo = fixture(t);
  repo.write('docs/guide.md', '# documentation change\n');
  const eventHead = repo.commit();
  repo.write('src/app.js', 'later code change\n');
  const checkout = repo.commit();
  assert.equal(classify(repo, repo.base, eventHead, { githubSha: checkout }).run_platforms, true);
});

test('PR requires the checkout to be the PR head or its merge', (t) => {
  const repo = fixture(t);
  repo.write('docs/guide.md', '# documentation change\n');
  const eventHead = repo.commit();
  repo.git('commit', '--quiet', '--no-gpg-sign', '--allow-empty', '-m', 'same tree');
  const checkout = repo.git('rev-parse', 'HEAD');
  for (const githubSha of [undefined, null, '', '0'.repeat(40), checkout.slice(0, 12), `${checkout}^`, repo.base, eventHead, 'f'.repeat(40)]) {
    assert.equal(classify(repo, repo.base, eventHead, { githubSha }).run_platforms, true, String(githubSha));
  }
  // An unrelated commit with the same tree is not this PR's head.
  assert.equal(classify(repo, repo.base, eventHead, { githubSha: checkout }).run_platforms, true);
});

test('accepts a GitHub merge commit whose parents are the base tip and the PR head', (t) => {
  const repo = fixture(t);
  repo.write('docs/guide.md', '# documentation change\n');
  const head = repo.commit();
  const tree = repo.git('rev-parse', `${head}^{tree}`);
  const merge = execFileSync('git', ['commit-tree', tree, '-p', repo.base, '-p', head], {
    cwd: repo.root,
    env: repo.env,
    encoding: 'utf8',
    input: 'synthetic merge\n',
  }).trim();
  repo.git('switch', '--quiet', '--detach', merge);
  assert.notEqual(merge, head);
  assert.equal(classify(repo, repo.base, head, { githubSha: merge }).run_platforms, false);
});

test('a merge checkout keeps the documentation decision after the base branch advanced', (t) => {
  const repo = fixture(t);
  repo.git('switch', '--quiet', '-c', 'feature');
  stageIndexFile(repo, 'docs/hindsight.md', repo.git('rev-parse', `${repo.base}:docs/guide.md`));
  const head = repo.commitStaged();
  repo.git('switch', '--quiet', 'main');
  repo.write('src/app.js', 'new main change not present on feature\n');
  const base = repo.commit();
  repo.git('merge', '--quiet', '--no-ff', '--no-edit', 'feature');
  const merge = repo.git('rev-parse', 'HEAD');
  const result = classify(repo, base, head, { githubSha: merge });
  assert.equal(result.run_platforms, false);
  assert.match(result.reason, /documentation-only/u);
});

test('a merge checkout with unexpected parents runs platforms', (t) => {
  const repo = fixture(t);
  repo.write('docs/guide.md', '# documentation change\n');
  const head = repo.commit();
  const tree = repo.git('rev-parse', `${head}^{tree}`);
  const merge = execFileSync('git', ['commit-tree', tree, '-p', repo.base, '-p', repo.base], {
    cwd: repo.root,
    env: repo.env,
    encoding: 'utf8',
    input: 'synthetic merge\n',
  }).trim();
  repo.git('switch', '--quiet', '--detach', merge);
  assert.equal(classify(repo, repo.base, head, { githubSha: merge }).run_platforms, true);
});

test('Git failures while proving the checkout identity force a full run', (t) => {
  const repo = fixture(t);
  repo.write('docs/guide.md', '# documentation change\n');
  const head = repo.commit();
  for (const failed of [
    (args) => args.includes('HEAD^{commit}'),
    (args) => args.includes('--is-shallow-repository'),
    (args) => args.includes('merge-base'),
  ]) {
    const gitRunner = (args, cwd) => {
      if (failed(args)) throw new Error('Git verification failed');
      return execFileSync('git', args, { cwd, encoding: 'buffer' });
    };
    assert.equal(classify(repo, repo.base, head, { gitRunner }).run_platforms, true);
  }
  const tree = repo.git('rev-parse', `${head}^{tree}`);
  const merge = execFileSync('git', ['commit-tree', tree, '-p', repo.base, '-p', head], {
    cwd: repo.root,
    env: repo.env,
    encoding: 'utf8',
    input: 'synthetic merge\n',
  }).trim();
  repo.git('switch', '--quiet', '--detach', merge);
  const brokenGraph = (args, cwd) => {
    if (args.includes('rev-list')) throw new Error('Git verification failed');
    return execFileSync('git', args, { cwd, encoding: 'buffer' });
  };
  assert.equal(classify(repo, repo.base, head, { githubSha: merge, gitRunner: brokenGraph }).run_platforms, true);
});

test('empty, invalid or unavailable revisions always run platforms', (t) => {
  const repo = fixture(t);
  const zeros = '0'.repeat(40);
  const missing = 'f'.repeat(40);
  for (const [base, head] of [
    [repo.base, repo.base],
    [undefined, repo.base],
    [repo.base, undefined],
    [zeros, repo.base],
    [repo.base, zeros],
    [missing, repo.base],
    [repo.base, missing],
    [repo.base.slice(0, 12), repo.base],
    [`${repo.base}^`, repo.base],
  ]) {
    assert.equal(classify(repo, base, head).run_platforms, true, `${base} ${head}`);
  }
  for (const event of [null, {}, { pull_request: {} }, { pull_request: { base: {}, head: null } }]) {
    assert.equal(classifyChanges({ eventName: 'pull_request', event, cwd: repo.root }).run_platforms, true);
  }
  assert.equal(classify(repo, repo.base, repo.base, { cwd: join(repo.root, 'missing') }).run_platforms, true);
});

test('unrelated histories have no usable merge base and run platforms', (t) => {
  const repo = fixture(t);
  repo.git('switch', '--quiet', '--orphan', 'unrelated');
  repo.write('docs/new.md');
  const head = repo.commit();
  assert.equal(classify(repo, repo.base, head).run_platforms, true);
});

test('shallow history is not treated as a complete PR comparison', (t) => {
  const source = fixture(t);
  const clone = mkdtempSync(join(tmpdir(), 'forge-ci-shallow-'));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  execFileSync('git', ['clone', '--quiet', '--depth=1', pathToFileURL(source.root).href, clone], { env: source.env });
  const git = (...args) => execFileSync('git', args, { cwd: clone, env: source.env, encoding: 'utf8' }).trim();
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(clone, 'docs/guide.md'), '# changed\n');
  git('add', '--', 'docs/guide.md');
  git('commit', '--quiet', '--no-gpg-sign', '-m', 'docs');
  assert.equal(git('rev-parse', '--is-shallow-repository'), 'true');
  assert.equal(classify({ root: clone }, base, git('rev-parse', 'HEAD')).run_platforms, true);
});

test('malformed raw Git output and failed Git queries fall back to all platforms', (t) => {
  const repo = fixture(t);
  repo.write('docs/guide.md', '# changed\n');
  const head = repo.commit();
  for (const malformed of [
    Buffer.from('garbage\0'),
    Buffer.from(':100644 100644 abc def M\0docs/guide.md\0'),
    Buffer.from(`:100644 100644 ${repo.base} ${head} M\0docs/guide.md`),
    Buffer.from(`:100644 100644 ${repo.base} ${head} Z\0docs/guide.md\0`),
    Buffer.from(`:100644 100644 ${repo.base} ${head} M\0docs/../outside.md\0`),
    Buffer.concat([Buffer.from(`:100644 100644 ${repo.base} ${head} M\0docs/`), Buffer.from([0xff]), Buffer.from('.md\0')]),
  ]) {
    assert.throws(() => parseRawDiff(malformed));
    const gitRunner = (args, cwd) => args.includes('--raw')
      ? malformed
      : execFileSync('git', args, { cwd, encoding: 'buffer' });
    assert.equal(classify(repo, repo.base, head, { gitRunner }).run_platforms, true);
  }
  const gitRunner = () => { throw new Error('git failed'); };
  assert.equal(classify(repo, repo.base, head, { gitRunner }).run_platforms, true);
  const ambiguousMergeBase = (args, cwd) => args.includes('merge-base')
    ? Buffer.from(`${repo.base}\n${head}\n`)
    : execFileSync('git', args, { cwd, encoding: 'buffer' });
  assert.equal(classify(repo, repo.base, head, { gitRunner: ambiguousMergeBase }).run_platforms, true);
});

test('push and every other event run platforms, regardless of their payload', (t) => {
  const repo = fixture(t);
  repo.write('docs/guide.md');
  const head = repo.commit();
  for (const eventName of ['push', 'merge_group', 'workflow_dispatch', 'unknown', '', undefined]) {
    const event = { ref: 'refs/heads/main', before: repo.base, after: head };
    assert.equal(classifyChanges({ eventName, event, cwd: repo.root }).run_platforms, true, eventName);
  }
});

test('CLI appends its routing output and reports a reason', (t) => {
  const repo = fixture(t);
  repo.write('docs/guide.md', '# changed\n');
  const head = repo.commit();
  const eventPath = join(repo.root, 'event.json');
  const outputPath = join(repo.root, 'output.txt');
  writeFileSync(eventPath, JSON.stringify(pullRequest(repo.base, head)));
  writeFileSync(outputPath, 'already=present\n');
  const result = spawnSync(process.execPath, [script], {
    cwd: repo.root,
    env: { ...repo.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: outputPath, GITHUB_SHA: head },
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(outputPath, 'utf8'), 'already=present\ntest_suite=full\nrun_platforms=false\ndsh_mode=none\nrun_windows_git=false\n');
  assert.match(result.stdout, /documentation-only changes/u);
});

test('CLI runs all platforms when GITHUB_SHA is missing or mismatched', async (t) => {
  for (const githubSha of [undefined, '0'.repeat(40), 'f'.repeat(40)]) {
    await t.test(githubSha ?? 'missing', (child) => {
      const repo = fixture(child);
      repo.write('docs/guide.md', '# changed\n');
      const head = repo.commit();
      const eventPath = join(repo.root, 'event.json');
      const outputPath = join(repo.root, 'output.txt');
      writeFileSync(eventPath, JSON.stringify(pullRequest(repo.base, head)));
      const env = { ...repo.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: outputPath };
      if (githubSha === undefined) delete env.GITHUB_SHA;
      else env.GITHUB_SHA = githubSha;
      const result = spawnSync(process.execPath, [script], { cwd: repo.root, env, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(outputPath, 'utf8'), 'test_suite=full\nrun_platforms=true\ndsh_mode=rehearsal\nrun_windows_git=true\n');
    });
  }
});

test('CLI runs all platforms for push without requiring an event payload', (t) => {
  const repo = fixture(t);
  const outputPath = join(repo.root, 'output.txt');
  const env = { ...repo.env, GITHUB_EVENT_NAME: 'push', GITHUB_OUTPUT: outputPath };
  delete env.GITHUB_EVENT_PATH;
  const result = spawnSync(process.execPath, [script], { cwd: repo.root, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(outputPath, 'utf8'), 'test_suite=full\nrun_platforms=true\ndsh_mode=rehearsal\nrun_windows_git=true\n');
  assert.match(result.stdout, /full platform checks/u);
});

test('CLI falls back to full checks for missing or invalid event JSON', async (t) => {
  for (const invalid of [undefined, '{invalid json']) {
    await t.test(invalid === undefined ? 'missing' : 'invalid JSON', (child) => {
      const repo = fixture(child);
      const eventPath = join(repo.root, 'event.json');
      const outputPath = join(repo.root, 'output.txt');
      if (invalid !== undefined) writeFileSync(eventPath, invalid);
      const result = spawnSync(process.execPath, [script], {
        cwd: repo.root,
        env: { ...repo.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: eventPath, GITHUB_OUTPUT: outputPath },
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(outputPath, 'utf8'), 'test_suite=full\nrun_platforms=true\ndsh_mode=rehearsal\nrun_windows_git=true\n');
    });
  }
});

test('CLI fails when GITHUB_OUTPUT is absent or cannot be written', async (t) => {
  for (const output of [undefined, 'missing/output.txt']) {
    await t.test(output ?? 'absent', (child) => {
      const repo = fixture(child);
      const env = { ...repo.env, GITHUB_EVENT_NAME: 'push' };
      if (output === undefined) delete env.GITHUB_OUTPUT;
      else env.GITHUB_OUTPUT = join(repo.root, output);
      const result = spawnSync(process.execPath, [script], { cwd: repo.root, env, encoding: 'utf8' });
      assert.notEqual(result.status, 0);
    });
  }
});
