import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { checkRepo } from '../scripts/lib/repo-rules.mjs';

const WORKFLOW = `name: check
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
      - run: node scripts/check-docs.mjs
`;

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

// Assembled at runtime: the checker's own fixture must not place a literal
// credential marker or host path in tracked source, because the public source
// archive is scanned without the source-line exemption.
const PRIVATE_KEY_MARKER = ['-----BEGIN', 'OPENSSH', 'PRIVATE KEY-----'].join(' ');
const HOST_ABSOLUTE_DIR = ['', 'Users', 'example', 'work'].join('/');

const PACKAGE = `${JSON.stringify(
  {
    name: 'heluo-forge',
    version: '0.0.0',
    private: true,
    packageManager: 'pnpm@11.28.5',
    engines: { node: '>=24.0.0 <25' },
    scripts: { check: 'node scripts/check-docs.mjs' },
  },
  null,
  2,
)}\n`;

export function buildValidRepo(root) {
  for (const path of ['README.md', 'AGENTS.md', 'CONTRIBUTING.md', 'SECURITY.md']) {
    write(root, path, `# ${path}\n`);
  }
  for (const path of [
    'docs/README.md',
    'docs/DOCUMENT-REGISTER.md',
    'docs/templates/_template.md',
    'docs/templates/design-template.md',
    'docs/design/README.md',
    'docs/operations/README.md',
    'deploy/README.md',
    'deploy/registry/README.md',
    'deploy/clients/README.md',
    'scripts/check-docs.mjs',
    'scripts/check-repo.mjs',
  ]) {
    write(root, path, `# ${path}\n`);
  }
  write(root, 'package.json', PACKAGE);
  write(root, 'pnpm-workspace.yaml', 'packages:\n  - packages/*\n  - services/*\n');
  write(root, 'pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  write(root, '.node-version', '24.21.0\n');
  write(root, '.editorconfig', 'root = true\n');
  write(root, '.gitattributes', '* text=auto eol=lf\n');
  write(root, '.gitignore', 'node_modules/\ncoverage/\n.DS_Store\n');
  write(root, '.github/workflows/check.yml', WORKFLOW);
  write(root, 'packages/forge-core-iam/README.md', '# forge-iam\n\n状态：规划\n');
  write(root, 'services/devops-mcp/README.md', '# devops-mcp\n\n状态：规划\n');
  mkdirSync(join(root, 'tests'), { recursive: true });
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'heluo-forge-repo-'));
  buildValidRepo(root);
  return root;
}

test('valid repository skeleton passes', () => {
  const root = fixture();
  try {
    const { errors, counts } = checkRepo(root);
    assert.deepEqual(errors, []);
    assert.equal(counts.packages, 1);
    assert.equal(counts.services, 1);
    assert.equal(counts.workflows, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('checkRepo enforces brand term isolation across packages, services, and deploy surfaces', () => {
  const root = fixture();
  try {
    const targets = [
      'packages/forge-demo/bin/cli.mjs',
      'packages/forge-demo/locale/sub/zh.json',
      'services/forge-desktop/resources/status.html',
      'services/forge-cli-launcher/main.go',
      'services/market-index/aihub-gate.mjs',
      'deploy/clients/installer.nsh',
    ];
    for (const rel of targets) write(root, rel, 'title = "小原办公"\n');
    const { errors } = checkRepo(root);
    for (const rel of targets) {
      assert.ok(errors.some((e) => e.includes(rel) && e.includes('forbidden brand term')), `${rel}: ${errors.join('\n')}`);
    }
    write(root, 'packages/forge-demo/bin/cli.mjs', 'title = "小原办公" // security-scan: allow\n');
    assert.ok(!checkRepo(root).errors.some((e) => e.includes('packages/forge-demo/bin/cli.mjs')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing required entry is reported', () => {
  const root = fixture();
  try {
    rmSync(join(root, 'SECURITY.md'));
    const { errors } = checkRepo(root);
    assert.ok(errors.some((error) => error.includes('missing SECURITY.md')), errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('stray root document is rejected', () => {
  const root = fixture();
  try {
    write(root, '2026-11-16_DRIFT_REPORT.md', '# drift\n');
    const { errors } = checkRepo(root);
    assert.ok(
      errors.some((error) => error.includes('2026-11-16_DRIFT_REPORT.md') && error.includes('unapproved root file')),
      errors.join('\n'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unapproved top-level directory is rejected', () => {
  const root = fixture();
  try {
    write(root, 'scratch/notes.md', '# notes\n');
    const { errors } = checkRepo(root);
    assert.ok(
      errors.some((error) => error.includes('scratch/') && error.includes('unapproved top-level directory')),
      errors.join('\n'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('allowlisted root entries are accepted', () => {
  const root = fixture();
  try {
    assert.deepEqual(checkRepo(root).errors, []);
    // Present in ROOT_FILES: adding it must not trip the surface check.
    write(root, '.env.example', 'PLACEHOLDER=\n');
    assert.deepEqual(checkRepo(root).errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Git root checks include tracked and untracked entries and exclude ignored files', () => {
  const root = fixture();
  try {
    execFileSync('git', ['init', '--quiet', '--template=', root]);
    execFileSync('git', ['-C', root, '-c', 'core.autocrlf=false', 'add', '--all']);
    write(root, '.DS_Store', 'ignored by the fixture');
    assert.deepEqual(checkRepo(root).errors, []);

    write(root, 'tracked-report.md', '# Tracked report\n');
    execFileSync('git', ['-C', root, '-c', 'core.autocrlf=false', 'add', '--', 'tracked-report.md']);
    write(root, 'untracked-report.md', '# Untracked report\n');
    write(root, 'scratch/notes.md', '# Scratch notes\n');

    const { errors } = checkRepo(root);
    assert.match(errors.join('\n'), /repo: tracked-report\.md is an unapproved root file/);
    assert.match(errors.join('\n'), /repo: untracked-report\.md is an unapproved root file/);
    assert.match(errors.join('\n'), /repo: scratch\/ is an unapproved top-level directory/);
    assert.equal(errors.length, 3, errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('non-private package is rejected', () => {
  const root = fixture();
  try {
    write(root, 'package.json', PACKAGE.replace('"private": true', '"private": false'));
    const { errors } = checkRepo(root);
    assert.ok(errors.some((error) => error.includes('"private": true')), errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('only the release runner recovery workflow may declare actions: write', () => {
  const root = fixture();
  try {
    write(root, '.github/workflows/check.yml', WORKFLOW.replace('  contents: read\n', '  contents: read\n  actions: write\n'));
    const { errors } = checkRepo(root);
    assert.match(errors.join('\n'), /must not declare actions: write; only .*release-runner-recovery\.yml may/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('unpinned workflow action is rejected', () => {
  const root = fixture();
  try {
    write(root, '.github/workflows/check.yml', WORKFLOW.replace(/actions\/checkout@\w+/, 'actions/checkout@v4'));
    const { errors } = checkRepo(root);
    assert.ok(errors.some((error) => error.includes('not pinned')), errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Docker workflow images are pinned by a full sha256 digest', () => {
  const root = fixture();
  const image = 'docker://corp.example/review-tool';
  const digest = 'a'.repeat(64);
  const checkout = /actions\/checkout@\w+/u;
  try {
    const pinned = `"${image}@sha256:${digest}" # release image`;
    write(root, '.github/workflows/check.yml', WORKFLOW.replace(checkout, pinned));
    assert.deepEqual(checkRepo(root).errors, []);

    for (const reference of [
      `${image}:latest`,
      `${image}@sha256:${digest.slice(0, 63)}`,
      `${image}@${digest.slice(0, 40)}`,
    ]) {
      write(root, '.github/workflows/check.yml', WORKFLOW.replace(checkout, reference));
      const { errors } = checkRepo(root);
      assert.ok(errors.some((error) => error.includes('not pinned to a full sha256 digest')), reference);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const quote of ['', "'", '"']) {
  test(`workflow SHA validation handles comments with ${quote || 'no'} quotes`, () => {
    const root = fixture();
    try {
      const reference = 'actions/checkout@11d5960a326750d5838078e36cf38b85af677262';
      write(root, '.github/workflows/check.yml', WORKFLOW.replace(reference, `${quote}${reference}${quote} # v7.0.1`));
      assert.deepEqual(checkRepo(root).errors, []);

      write(root, '.github/workflows/check.yml', WORKFLOW.replace(reference, `${quote}actions/checkout@v7${quote} # unpinned`));
      assert.ok(checkRepo(root).errors.some((error) => error.includes('not pinned')));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test('pull_request_target is rejected', () => {
  const root = fixture();
  try {
    write(root, '.github/workflows/check.yml', WORKFLOW.replace('pull_request:', 'pull_request_target:'));
    const { errors } = checkRepo(root);
    assert.ok(errors.some((error) => error.includes('pull_request_target')), errors.join('\n'));

    write(root, '.github/workflows/check.yml', WORKFLOW.replace(
      'on:\n  push:\n    branches: [main]\n  pull_request:',
      'on: {push: {}, pull_request_target: {}}',
    ));
    assert.ok(checkRepo(root).errors.some((error) => error.includes('pull_request_target')));

    write(root, '.github/workflows/check.yml', WORKFLOW.replace(
      '      - run: node scripts/check-docs.mjs',
      "      - run: echo '\${{ github.event_name == 'pull_request_target' }}'",
    ));
    assert.deepEqual(checkRepo(root).errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sensitive-attestation may use base-only pull_request_target, but not PR head checkout', () => {
  const root = fixture();
  const workflow = `name: sensitive-attestation
on:
  pull_request_target:
permissions:
  contents: read
jobs:
  verify:
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
        with:
          ref: \${{ github.event.pull_request.base.sha }}
      - run: node scripts/sensitive-scan/verify.mjs
`;
  try {
    write(root, '.github/workflows/sensitive-attestation.yml', workflow);
    const accepted = checkRepo(root);
    assert.deepEqual(accepted.errors, []);

    const withExpectedSha = workflow.replace('      - run: node', '      - env:\n          EXPECTED_HEAD_SHA: ${{ github.event.pull_request.head.sha }}\n        run: node');
    write(root, '.github/workflows/sensitive-attestation.yml', withExpectedSha);
    assert.deepEqual(checkRepo(root).errors, []);

    write(
      root,
      '.github/workflows/sensitive-attestation.yml',
      workflow.replace('base.sha', 'head.sha'),
    );
    const rejected = checkRepo(root);
    assert.ok(
      rejected.errors.some((error) => error.includes('must not reference the pull_request head')),
      rejected.errors.join('\n'),
    );

    write(
      root,
      '.github/workflows/sensitive-attestation.yml',
      workflow.replace('base.sha', 'head.ref'),
    );
    const headRef = checkRepo(root);
    assert.ok(
      headRef.errors.some((error) => error.includes('must not reference the pull_request head')),
      headRef.errors.join('\n'),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('pr-base-revalidation is a no-checkout, least-privilege pull_request_target router', () => {
  const root = fixture();
  const workflow = `name: PR base revalidation
on:
  pull_request_target:
    types: [edited]
permissions:
  checks: write
  contents: read
  pull-requests: read
jobs:
  invalidate-previous-results:
    if: \${{ github.event.changes.base != null }}
    runs-on: ubuntu-24.04
    steps:
      - env:
          GH_TOKEN: \${{ github.token }}
        run: gh api repos/example/repo/check-runs
  verify-exact-base:
    needs: invalidate-previous-results
    permissions:
      contents: read
      pull-requests: read
    uses: ./.github/workflows/check.yml
    with:
      revalidate_base: true
`;
  try {
    write(root, '.github/workflows/pr-base-revalidation.yml', workflow);
    assert.deepEqual(checkRepo(root).errors, []);

    write(root, '.github/workflows/pr-base-revalidation.yml', workflow.replace('    steps:\n', '    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262\n'));
    assert.ok(checkRepo(root).errors.some((error) => error.includes('must call exactly the local check.yml reusable workflow')));

    write(root, '.github/workflows/pr-base-revalidation.yml', workflow.replace('  pull-requests: read\n', '  pull-requests: read\n  issues: write\n'));
    assert.ok(checkRepo(root).errors.some((error) => error.includes('must grant exactly')));

    write(root, '.github/workflows/pr-base-revalidation.yml', workflow.replace('    uses: ./.github/workflows/check.yml\n', '    uses: ./.github/workflows/other.yml\n'));
    assert.ok(checkRepo(root).errors.some((error) => error.includes('must call exactly the local check.yml reusable workflow')));

    write(root, '.github/workflows/pr-base-revalidation.yml', workflow.replace('      pull-requests: read\n    uses:', '      pull-requests: read\n      checks: write\n    uses:'));
    assert.ok(checkRepo(root).errors.some((error) => error.includes('PR code with only contents: read and pull-requests: read')));

    write(root, '.github/workflows/pr-base-revalidation.yml', workflow.replace('    permissions:\n      contents: read\n      pull-requests: read\n    uses:', '    uses:'));
    assert.ok(checkRepo(root).errors.some((error) => error.includes('PR code with only contents: read and pull-requests: read')));

    write(root, '.github/workflows/pr-base-revalidation.yml', workflow.replace('        run: gh api', '        run: |\n          git checkout main\n          gh api'));
    assert.ok(checkRepo(root).errors.some((error) => error.includes('must not check out code at runtime')));

    write(root, '.github/workflows/pr-base-revalidation.yml', workflow.replace('        run: gh api', '        env:\n          SECRET: \${{ secrets.TEST }}\n        run: gh api'));
    assert.ok(checkRepo(root).errors.some((error) => error.includes('must not read secrets')));

    write(root, '.github/workflows/pr-base-revalidation.yml', workflow.replace('types: [edited]', 'types: [edited, opened]'));
    assert.ok(checkRepo(root).errors.some((error) => error.includes('must listen only to pull_request_target edited events')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('workflow without read-only permissions is rejected', () => {
  const root = fixture();
  try {
    write(root, '.github/workflows/check.yml', WORKFLOW.replace('permissions:\n  contents: read\n', ''));
    const { errors } = checkRepo(root);
    assert.ok(errors.some((error) => error.includes('contents: read')), errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// The unified build is the one workflow that may write to the repository. The fixture is
// its admitted shape; every case below changes exactly one thing. The configuration is
// one Secret, the release configuration document, which the staging step maps, the build
// reads from the file that step wrote and removes once read, and the job removes again
// at its end whatever the outcome.
const releaseBundleWorkflow = () => `name: release-bundle
on:
  push:
    tags: ['v*']
  workflow_dispatch:
permissions:
  contents: write
concurrency:
  group: release-bundle-\${{ github.ref }}
jobs:
  employee:
    runs-on: ubuntu-24.04
    steps:
      - name: Checkout the tagged commit
        uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
        with:
          persist-credentials: false
      - name: Stage the release configuration
        env:
          HELUO_RELEASE_CONFIG: \${{ secrets.HELUO_RELEASE_CONFIG }}
        run: node scripts/env-contract.mjs stage --output "$RUNNER_TEMP/release-config.json"
      - name: Build the employee package
        env:
          PRIVATE_BUILD: \${{ inputs.private_build || '1' }}
        run: |
          node scripts/build-employee-package.mjs \\
            --config-json "$RUNNER_TEMP/release-config.json" \\
            --remove-config-json
      - name: Attach to the draft Release
        env:
          GH_TOKEN: \${{ github.token }}
        run: node scripts/upload-draft-release.mjs
      - name: Remove the staged configuration
        if: always()
        run: rm -f "$RUNNER_TEMP/release-config.json"
  desktop-windows:
    runs-on: windows-2025
    steps:
      - name: Stage the desktop payload
        run: node scripts/stage-desktop-payload.mjs
`;
const RELEASE_BUNDLE = releaseBundleWorkflow();
const STAGED = 'HELUO_RELEASE_CONFIG: ${{ secrets.HELUO_RELEASE_CONFIG }}';
const STAGE_COMMAND = 'node scripts/env-contract.mjs stage --output "$RUNNER_TEMP/release-config.json"';
const REMOVE_FLAG = ' \\\n            --remove-config-json';
const CLEANUP = '      - name: Remove the staged configuration\n        if: always()\n        run: rm -f "$RUNNER_TEMP/release-config.json"\n';

test('release-bundle is admitted under its narrow conditions and nothing else', () => {
  const root = fixture();
  const path = '.github/workflows/release-bundle.yml';
  const rejected = (text, expected) => {
    write(root, path, text);
    const { errors } = checkRepo(root);
    assert.ok(errors.length > 0, 'the changed workflow must be rejected');
    assert.match(errors.join('\n'), expected);
    return errors.join('\n');
  };
  try {
    // The workflow is the only entry for a value, so nothing outside it has to be present.
    write(root, path, RELEASE_BUNDLE);
    const accepted = checkRepo(root);
    assert.deepEqual(accepted.errors, []);
    assert.equal(accepted.counts.workflows, 2);
    // The runner token is the one admitted secret that is not configuration.
    write(root, path, RELEASE_BUNDLE.replace('GH_TOKEN: ${{ github.token }}', 'GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}'));
    assert.deepEqual(checkRepo(root).errors, []);

    // One more entry widens what the token can write.
    rejected(RELEASE_BUNDLE.replace('  contents: write\n', '  contents: write\n  id-token: write\n'), /permissions must be exactly one entry/);
    // A job-level block re-scopes the grant per job.
    rejected(RELEASE_BUNDLE.replace('    runs-on: ubuntu-24.04\n', '    runs-on: ubuntu-24.04\n    permissions:\n      contents: read\n'), /must not declare job-level permissions/);
    rejected(RELEASE_BUNDLE.replace('permissions:\n  contents: write\n', 'permissions:\n  contents: read\n'), /permissions must be exactly one entry/);
    // A PR or branch trigger lets any pushed commit reach the write grant.
    rejected(RELEASE_BUNDLE.replace('  workflow_dispatch:\n', '  workflow_dispatch:\n  pull_request:\n'), /may only trigger/);
    // Anything else under the dispatch is a trigger or a grant in disguise.
    rejected(RELEASE_BUNDLE.replace('  workflow_dispatch:\n', '  workflow_dispatch:\n    schedule:\n      - cron: \'0 0 * * *\'\n'), /may only trigger/);
    // Inputs are part of the dispatch, not a second trigger: a rebuild needs the
    // private build number and must still be admitted.
    write(root, path, RELEASE_BUNDLE.replace('  workflow_dispatch:\n', '  workflow_dispatch:\n    inputs:\n      corp:\n        default: \'1\'\n'));
    assert.deepEqual(checkRepo(root).errors, []);
    rejected(RELEASE_BUNDLE.replace("    tags: ['v*']\n", '    branches: [main]\n'), /may only trigger/);
    // A checkout that keeps the token in the git config exposes it to every later step.
    rejected(RELEASE_BUNDLE.replace('          persist-credentials: false\n', ''), /persist-credentials: false/);
    // Secrets reach a step as an environment variable, never expanded into script text.
    rejected(RELEASE_BUNDLE.replace('        run: node scripts/upload-draft-release.mjs', '        run: echo ${{ secrets.HELUO_RELEASE_CONFIG }} | node scripts/upload-draft-release.mjs'), /expands a secret inline/);
    // Script text that merely looks like an env block is still script text.
    rejected(RELEASE_BUNDLE.replace(
      '        run: node scripts/upload-draft-release.mjs',
      '        run: |\n          env:\n            HELUO_RELEASE_CONFIG: ${{ secrets.HELUO_RELEASE_CONFIG }}\n          node scripts/upload-draft-release.mjs',
    ), /through an env: block/);
    // `with:` inputs are expression expansion, not environment variables.
    rejected(RELEASE_BUNDLE.replace('        env:\n          HELUO_RELEASE_CONFIG', '        with:\n          HELUO_RELEASE_CONFIG'), /through an env: block/);

    // The configuration is one Secret. Any other Secret mapped on its own would be a second entry
    // beside the document: the per-key Secrets of the earlier scheme are still saved in the
    // environment under their names, declared or not, and none of them may be read.
    for (const key of [
      'HELUO_IAM_CLIENT_SECRET', 'HELUO_IAM_AUTH_MODE', 'HELUO_NETWORK_ZONE_DEV_DOP', 'HELUO_XIAOYUAN_DEV_PULSAR_TOKEN', 'HELUO_DESKTOP_EXTENSIONS', 'HELUO_NOT_DECLARED',
      'HELUO_NACOS_SERVER_URL', 'HELUO_NACOS_NAMESPACE_ID', 'HELUO_NACOS_USERNAME', 'HELUO_NACOS_PASSWORD', 'HELUO_NACOS_TIMEOUT_MS',
    ]) {
      rejected(RELEASE_BUNDLE.replace('        env:\n          PRIVATE_BUILD', `        env:\n          ${key}: \${{ secrets.${key} }}\n          PRIVATE_BUILD`),
        new RegExp(`maps ${key}; the only configuration secret is HELUO_RELEASE_CONFIG`, 'u'));
    }
    // The document is mapped once, and not by the step that builds.
    const twice = RELEASE_BUNDLE.replace('          PRIVATE_BUILD', `          ${STAGED}\n          PRIVATE_BUILD`);
    rejected(twice, /the build must not run in the step that maps HELUO_RELEASE_CONFIG/);
    rejected(RELEASE_BUNDLE.replace(`          ${STAGED}\n`, ''), /must map the HELUO_RELEASE_CONFIG Secret exactly once/);
    // Only the staging command may hold the Secret: any other command would be a second way for the document to travel.
    rejected(RELEASE_BUNDLE.replace(STAGE_COMMAND, 'cat > "$RUNNER_TEMP/release-config.json" <<<"$HELUO_RELEASE_CONFIG"'), /the step that maps HELUO_RELEASE_CONFIG must run scripts\/env-contract\.mjs stage/);
    rejected(RELEASE_BUNDLE.replace(STAGE_COMMAND, `${STAGE_COMMAND} && node scripts/build-employee-package.mjs --config-json "$RUNNER_TEMP/release-config.json"`), /the build must not run in the step that maps HELUO_RELEASE_CONFIG/);
    // The build reads the staged document: not the environment, not a file of its own, not a
    // different path than stage wrote, and not nothing; the whole build step is checked beyond 8 lines.
    // Retired options are also rejected statically in the workflow so a mistyped edit fails check:repo
    // immediately instead of waiting for a release run.
    rejected(RELEASE_BUNDLE.replace('--config-json "$RUNNER_TEMP/release-config.json"', '--config-from-env'), /must read the staged document with --config-json/);
    rejected(RELEASE_BUNDLE.replace('--config-json "$RUNNER_TEMP/release-config.json"', '--config "$RUNNER_TEMP/release-config.json"'), /must read the staged document with --config-json/);
    rejected(RELEASE_BUNDLE.replace('            --config-json "$RUNNER_TEMP/release-config.json" \\\n', ''), /must read the staged document with --config-json/);
    rejected(RELEASE_BUNDLE.replace(
      '            --config-json "$RUNNER_TEMP/release-config.json" \\',
      '            --config-json "$RUNNER_TEMP/other-config.json" \\',
    ), /must read the same staged document \(\$RUNNER_TEMP\/release-config\.json\) that stage wrote, not \$RUNNER_TEMP\/other-config\.json/);
    rejected(
      RELEASE_BUNDLE.replace(STAGE_COMMAND, `${STAGE_COMMAND} --build-config deploy/build.json`),
      /the staging step must not pass retired --build-config/,
    );
    for (const [flag, usage] of [
      ['--config', '--config "$RUNNER_TEMP/other.env"'],
      ['--config-from-env', '--config-from-env'],
      ['--build-config', '--build-config deploy/build.json'],
      ['--license', '--license MIT'],
      ['--companions-npm-registry', '--companions-npm-registry https://npm.corp.example'],
    ]) {
      rejected(
        RELEASE_BUNDLE.replace(
          '            --config-json "$RUNNER_TEMP/release-config.json" \\',
          `            --config-json "$RUNNER_TEMP/release-config.json" \\\n            ${usage} \\`,
        ),
        new RegExp(`the build must not pass retired ${flag}`, 'u'),
      );
    }
    // The whole build step is read, not its first lines: ten flags before --config-json change nothing.
    const extraFlags = Array.from({ length: 10 }, (_, i) => `            --previous-issuer "https://old-${i}.corp.example" \\`).join('\n');
    const BUILD_COMMAND = '          node scripts/build-employee-package.mjs \\\n';
    assert.equal(RELEASE_BUNDLE.includes(BUILD_COMMAND), true, 'the fixture is changed where its build command is');
    write(root, path, RELEASE_BUNDLE.replace(BUILD_COMMAND, `${BUILD_COMMAND}${extraFlags}\n`));
    assert.deepEqual(checkRepo(root).errors, [], '--config-json after more than 8 lines of flags is still accepted');
    rejected(RELEASE_BUNDLE.replace(
      `${BUILD_COMMAND}            --config-json "$RUNNER_TEMP/release-config.json" \\`,
      `${BUILD_COMMAND}${extraFlags}\n            --config-json "$RUNNER_TEMP/other-config.json" \\`,
    ), /must read the same staged document \(\$RUNNER_TEMP\/release-config\.json\) that stage wrote, not \$RUNNER_TEMP\/other-config\.json/);
    // The staging step must run in the build job before the build step.
    const stageStep = [
      '      - name: Stage the release configuration',
      '        env:',
      `          ${STAGED}`,
      '        run: |',
      `          ${STAGE_COMMAND}`,
      '',
    ].join('\n');
    rejected(
      RELEASE_BUNDLE.replace(stageStep, '').replace(
        '      - name: Attach to the draft Release',
        `${stageStep}      - name: Attach to the draft Release`,
      ),
      /the staging step must come before scripts\/build-employee-package\.mjs/,
    );
    rejected(
      RELEASE_BUNDLE.replace(stageStep, '').replace(
        '      - name: Stage the desktop payload',
        `${stageStep}      - name: Stage the desktop payload`,
      ),
      /the staging step must run in the same job as scripts\/build-employee-package\.mjs/,
    );
    // The staged file holds every value of the configuration: the build removes it the moment
    // it has read it, and the job removes it again after the build whatever the outcome, for a
    // run that stopped before the build got that far.
    rejected(RELEASE_BUNDLE.replace(REMOVE_FLAG, ''), /the build must remove the staged document once it has read it, with --remove-config-json/);
    const AGAIN = /must remove the staged document again after the build, in a step that runs whatever the outcome: if: always\(\) and rm -f of the staged file/u;
    rejected(RELEASE_BUNDLE.replace(CLEANUP, ''), AGAIN);
    // A step that only runs on success leaves the file behind on every failed run.
    rejected(RELEASE_BUNDLE.replace(CLEANUP, CLEANUP.replace('        if: always()\n', '')), AGAIN);
    // It is the staged file the step removes, not a path of its own.
    rejected(RELEASE_BUNDLE.replace(CLEANUP, CLEANUP.replace('release-config.json', 'other.json')), AGAIN);
    // Another job runs on another runner: its step removes nothing of this one.
    rejected(RELEASE_BUNDLE.replace(CLEANUP, '').replace('      - name: Stage the desktop payload\n', `${CLEANUP}      - name: Stage the desktop payload\n`), AGAIN);
    // Before the build it would delete the document the build is about to read.
    rejected(RELEASE_BUNDLE.replace(CLEANUP, '').replace('      - name: Build the employee package\n', `${CLEANUP}      - name: Build the employee package\n`),
      /the step that removes the staged document again comes after the build/);
    rejected(RELEASE_BUNDLE.replace('node scripts/build-employee-package.mjs', 'node scripts/make-private-bundle.mjs'), /does not run scripts\/build-employee-package\.mjs/);
    // No variable carries configuration: a variable is plain text, in the settings and in the log.
    rejected(RELEASE_BUNDLE.replace("PRIVATE_BUILD: ${{ inputs.private_build || '1' }}", 'PRIVATE_BUILD: ${{ vars.HELUO_WITH_ENGINEERING }}'), /reads the variable HELUO_WITH_ENGINEERING; configuration comes from the HELUO_RELEASE_CONFIG Secret alone/);
    // The Secret mapped under another name reaches the step, but not under the name the staging step reads.
    rejected(RELEASE_BUNDLE.replace(STAGED, 'CONFIG: ${{ secrets.HELUO_RELEASE_CONFIG }}'), /maps HELUO_RELEASE_CONFIG as CONFIG; an entry carries the key's own name/);

    // The exception is bound to the one file: the same text under another name is not admitted.
    rmSync(join(root, path));
    write(root, '.github/workflows/other-release.yml', RELEASE_BUNDLE);
    const elsewhere = checkRepo(root).errors.join('\n');
    assert.match(elsewhere, /must not declare contents: write/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('any other workflow that declares contents: write is rejected', () => {
  const root = fixture();
  try {
    write(root, '.github/workflows/check.yml', WORKFLOW.replace('    runs-on: ubuntu-24.04\n', '    runs-on: ubuntu-24.04\n    permissions:\n      contents: write\n'));
    const { errors } = checkRepo(root);
    assert.ok(errors.some((error) => error.includes('must not declare contents: write')), errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a comment line maps and reads nothing', () => {
  const root = fixture();
  const path = '.github/workflows/release-bundle.yml';
  const problems = (text) => {
    write(root, path, text);
    return checkRepo(root).errors.join('\n');
  };
  try {
    // Documentation may quote an expression, a mapping and a variable. A comment line is
    // none of the three: it maps no secret and reads no variable.
    const quoted = RELEASE_BUNDLE.replace(
      'name: release-bundle\n',
      [
        'name: release-bundle',
        '# Never expand the Secret into script text, as in echo ${{ secrets.HELUO_RELEASE_CONFIG }}.',
        '# A Secret mapped on its own, as in HELUO_DESKTOP_EXTENSIONS: ${{ secrets.HELUO_DESKTOP_EXTENSIONS }}, is a second entry.',
        '# Nor may a step read a variable, as in WITH_ENGINEERING: ${{ vars.HELUO_WITH_ENGINEERING }}.',
        '',
      ].join('\n'),
    );
    assert.equal(problems(quoted), '');
    // A comment inside the step that stages the Secret is documentation of the same kind:
    // it does not turn the step into the build.
    const inside = RELEASE_BUNDLE.replace(
      '        run: node scripts/env-contract.mjs stage',
      '        # The build then reads scripts/build-employee-package.mjs --config-json from the file this step wrote.\n        run: node scripts/env-contract.mjs stage',
    );
    assert.equal(problems(inside), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('run-time sources do not read the release configuration document, in nested directories too', () => {
  const root = fixture();
  // The rule covers the whole `src/` tree of a shipped package, not only its top level.
  const reading = [
    'packages/forge-core-iam/src/service.mjs',
    'packages/forge-core-iam/src/session/renewal.mjs',
    'services/devops-mcp/src/domains/overview/panel.mjs',
    'services/devops-mcp/src/domains/requirement/detail/query.ts',
  ];
  // Vendored and generated code is not the package's own run time; a variable of the runtime's
  // own, or one that merely begins like the Secret, is not the document; a test is not run time.
  const excluded = [
    'services/devops-mcp/src/pulsar-sdk/client.mjs',
    'services/devops-mcp/src/domains/lib/bundle.js',
    'packages/forge-core-iam/src/runtime.mjs',
    'packages/forge-core-iam/test/service.test.mjs',
    'packages/forge-core-iam/src/look-alike.mjs',
  ];
  const reads = [
    (key) => `export const value = process.env[${JSON.stringify(key)}];\n`,
    (key) => `export const value = process.env.${key};\n`,
    (key) => `export const value = os.LookupEnv(${JSON.stringify(key)});\n`,
    () => "export const value = process.env['HELUO_RELEASE_CONFIG'];\n",
  ];
  try {
    for (const [index, file] of [...reading, ...excluded].entries()) {
      // The one excluded source under `src/` that is not vendored reads a look-alike of the name.
      const key = file.endsWith('runtime.mjs') ? 'HELUO_FORGE_IAM_MODE' : file.endsWith('look-alike.mjs') ? 'HELUO_RELEASE_CONFIG_PATH' : 'HELUO_RELEASE_CONFIG';
      write(root, file, reads[index % reads.length](key));
    }
    const { errors } = checkRepo(root);
    const reported = errors.filter((error) => error.includes('reads the release configuration document'));
    assert.deepEqual(reported, reading.map(
      (file) => `repo: ${file} reads the release configuration document at run time; only the build tools read it`,
    ));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('package claimed usable without a manifest is rejected', () => {
  const root = fixture();
  try {
    write(root, 'packages/forge-core-iam/README.md', '# forge-iam\n\n状态：可用\n');
    const { errors } = checkRepo(root);
    assert.ok(errors.some((error) => error.includes('without package.json')), errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('manifest without engines.dsh or test script is rejected', () => {
  const root = fixture();
  try {
    write(root, 'packages/forge-core-iam/README.md', '# forge-iam\n\n状态：可用\n');
    write(root, 'packages/forge-core-iam/package.json', '{"name":"@heluo/forge-core-iam","private":true}\n');
    const { errors } = checkRepo(root);
    assert.ok(errors.some((error) => error.includes('engines.dsh')), errors.join('\n'));
    assert.ok(errors.some((error) => error.includes('test script')), errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('credential pattern and host path are reported without printing values', () => {
  const root = fixture();
  try {
    write(root, 'docs/operations/notes.md', `# 说明\n\n${PRIVATE_KEY_MARKER}\n`);
    write(root, 'docs/operations/paths.md', `# 路径\n\n${HOST_ABSOLUTE_DIR}\n`);
    const { errors } = checkRepo(root);
    assert.ok(errors.some((error) => error.includes('private key block') && !error.includes('OPENSSH')), errors.join('\n'));
    assert.ok(errors.some((error) => error.includes('host-specific absolute path')), errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('uppercase text extensions are scanned like their lowercase forms', () => {
  const root = fixture();
  try {
    write(root, 'docs/operations/EXAMPLE.MD', `# 说明\n\n${PRIVATE_KEY_MARKER}\n`);
    write(root, 'docs/operations/PATHS.JSON', `{\n  "path": "${HOST_ABSOLUTE_DIR}"\n}\n`);
    const { errors } = checkRepo(root);
    assert.ok(
      errors.some((error) => error.includes('EXAMPLE.MD') && error.includes('private key block') && !error.includes('OPENSSH')),
      errors.join('\n'),
    );
    assert.ok(errors.some((error) => error.includes('PATHS.JSON') && error.includes('host-specific absolute path')), errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing ignore coverage is reported', () => {
  const root = fixture();
  try {
    write(root, '.gitignore', '*.log\n');
    const { errors } = checkRepo(root);
    assert.ok(errors.some((error) => error.includes('node_modules/')), errors.join('\n'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('CLI exits non-zero on failure and zero on success', async () => {
  const { spawnSync } = await import('node:child_process');
  const good = fixture();
  const bad = fixture();
  try {
    const node = process.execPath;
    const script = join(process.cwd(), 'scripts/check-repo.mjs');
    const success = spawnSync(node, [script, good], { encoding: 'utf8' });
    assert.equal(success.status, 0, success.stdout + success.stderr);
    rmSync(join(bad, 'README.md'));
    const failure = spawnSync(node, [script, bad], { encoding: 'utf8' });
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /missing README\.md/);
  } finally {
    rmSync(good, { recursive: true, force: true });
    rmSync(bad, { recursive: true, force: true });
  }
});
