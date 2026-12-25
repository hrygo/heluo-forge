import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspectDocsLane, isSafeDocsPath, isSpecialDocsPath, SPECIAL_DOC_PATHS } from './ci/check-docs-lane-guard.mjs';
import { parseFragmentFilename } from './lib/changelog.mjs';

const decoder = new TextDecoder('utf-8', { fatal: true });
export const DSH_MODES = Object.freeze(['none', 'contract', 'rehearsal']);
const full = (reason) => ({ test_suite: 'full', run_platforms: true, dsh_mode: 'rehearsal', run_windows_git: true, reason });
const isObjectId = (value) => typeof value === 'string'
  && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/iu.test(value)
  && !/^0+$/u.test(value);

function runGit(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'buffer',
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' },
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// NUL-separated Git output is either refused as malformed or fully parsed;
// a partial record must never be read as a smaller change set.
function nulFields(output) {
  if (!Buffer.isBuffer(output)) throw new Error('invalid Git output');
  if (output.length === 0) return [];
  if (output[output.length - 1] !== 0) throw new Error('truncated Git output');
  const fields = [];
  let start = 0;
  for (let index = 0; index < output.length; index += 1) {
    if (output[index] === 0) {
      fields.push(decoder.decode(output.subarray(start, index)));
      start = index + 1;
    }
  }
  return fields;
}

// --raw -z emits alternating NUL-terminated metadata and path records.
export function parseRawDiff(output) {
  const fields = nulFields(output);
  if (fields.length % 2 !== 0) throw new Error('incomplete Git record');

  const entries = [];
  for (let index = 0; index < fields.length; index += 2) {
    const match = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([AMD])$/u.exec(fields[index]);
    const path = fields[index + 1];
    if (!match || !path || path.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      throw new Error('invalid Git record');
    }
    const [, oldMode, newMode, oldId, newId, status] = match;
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(oldId) || oldId.length !== newId.length) {
      throw new Error('invalid Git object ID');
    }
    const oldZero = /^0+$/u.test(oldId);
    const newZero = /^0+$/u.test(newId);
    const validTransition = status === 'A'
      ? oldMode === '000000' && oldZero && newMode !== '000000' && !newZero
      : status === 'D'
        ? oldMode !== '000000' && !oldZero && newMode === '000000' && newZero
        : oldMode !== '000000' && !oldZero && newMode !== '000000' && !newZero;
    if (!validTransition) throw new Error('invalid Git transition');
    entries.push({ path, status, oldMode, newMode });
  }
  return entries;
}

function isPortablePath(path) {
  return path.split('/').every((part) => part.length <= 255
    && !/[\u0000-\u001f\u007f-\u009f<>:"\\|?*]/u.test(part)
    && !/[. ]$/u.test(part)
    && !/^(?:con|prn|aux|nul|conin\$|conout\$|clock\$|com[0-9¹²³]|lpt[0-9¹²³])(?:[ .]|$)/iu.test(part));
}

// Windows compares names through a case table and default macOS volumes fold
// Unicode normalization too, so two distinct Git paths can name one file
// there. Folding to both letter cases keeps pairs such as U+03C3/U+03C2
// (sigma) that only one direction maps together; over-matching can only force
// a full run, never a wrong skip.
const foldKeys = (path) => {
  const normalized = path.normalize('NFC');
  return [...new Set([normalized.toLowerCase(), normalized.toUpperCase()])];
};

function createTreeIndex(paths) {
  const byFoldedName = new Map();
  const directories = new Set();
  const indexName = (keys, path) => {
    for (const key of keys) {
      const names = byFoldedName.get(key);
      if (names) names.push(path);
      else byFoldedName.set(key, [path]);
    }
  };
  for (const path of paths) {
    indexName(foldKeys(path), path);
    let separator = path.indexOf('/');
    while (separator !== -1) {
      for (const key of foldKeys(path.slice(0, separator))) directories.add(key);
      separator = path.indexOf('/', separator + 1);
    }
  }
  return { byFoldedName, directories };
}

// A new path that folds onto an existing file, onto an existing directory, or
// whose parent would have to replace an existing file makes the checked-out
// tree differ from the committed tree on a case-insensitive volume.
function collidesWithTree(index, path) {
  for (const key of foldKeys(path)) {
    const names = index.byFoldedName.get(key);
    if (names && names.some((name) => name !== path)) return true;
    if (index.directories.has(key)) return true;
  }
  let separator = path.indexOf('/');
  while (separator !== -1) {
    // Git cannot hold a file and a directory at one literal path, so a file at
    // one of these prefixes can only be a folding collision.
    for (const key of foldKeys(path.slice(0, separator))) {
      if (index.byFoldedName.has(key)) return true;
    }
    separator = path.indexOf('/', separator + 1);
  }
  return false;
}

const APPROVED_ROOT_DOCS = new Set(['README.md', 'CONTRIBUTING.md', 'SECURITY.md']);

const WINDOWS_GIT_INPUTS = new Set([
  '.gitattributes', '.gitignore', '.node-version', '.dsh-version',
  'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml',
  'scripts/ci-classify-changes.mjs', 'scripts/run-ci-platform.mjs',
  'scripts/link-workspace.mjs', 'scripts/lib/bundle-rules.mjs',
]);

const NON_PLATFORM_ASSET_PREFIXES = [
  '.agents/skills/',
  'changelog.d/',
  'deploy/',
];

const ISOLATED_NON_PLATFORM_FILES = new Set([
  'services/market-index/index-format.mjs',
  'services/market-index/test/index-format.test.mjs',
  'scripts/build-desktop-installer.mjs',
  'scripts/derive-brand-icons.mjs',
  'scripts/stage-desktop-payload.mjs',
  'scripts/stage-primary-runtime.mjs',
  'scripts/lib/desktop-archive.mjs',
  'scripts/lib/desktop-after-pack.mjs',
  'scripts/lib/desktop-payload.mjs',
  'scripts/lib/primary-runtime.mjs',
  'scripts/lib/primary-runtime-smoke.py',
  'scripts/lib/zip-archive.mjs',
  'scripts/probe/primary-runtime-probe-plugin.mjs',
  'scripts/probe/run-primary-runtime-probe.mjs',
  'tests/build-desktop-installer.test.mjs',
  'tests/derive-brand-icons.test.mjs',
  'tests/desktop-archive.test.mjs',
  'tests/desktop-shell-contract.test.mjs',
  'tests/stage-desktop-payload.test.mjs',
  'tests/stage-primary-runtime.test.mjs',
  'tests/support/asar-fixture.mjs',
  'tests/zip-archive.test.mjs',
  'tests/fixtures/primary-runtime-helpers.mjs',
  'tests/fixtures/zip-writer.mjs',
]);

// Only these explicitly reviewed business-package source prefixes may take the
// L1 contract route. A regular PR may also add or update a valid changelog
// fragment; manifests, patch files, tests, packaging scripts and any other path
// are outside this allowlist and default to rehearsal.
export const DSH_L1_SAFE_INPUTS = Object.freeze([
  'packages/forge-core-brand/src/',
  'packages/forge-core-credentials-keychain/src/',
  'packages/forge-core-iam/src/',
  'packages/forge-core-policy/src/',
  'packages/forge-engineering-bundle/src/',
  'packages/forge-enterprise-bundle/src/',
  'packages/forge-plugin-devops/src/',
  'packages/forge-plugin-devops-workbench/src/',
  'packages/forge-plugin-egm/src/',
  'packages/forge-plugin-experts/src/',
  'packages/forge-plugin-gitee/src/',
  'packages/forge-plugin-skills-manager/lib/',
  'packages/forge-plugin-ppt-report/src/',
]);

// These files are normally isolated from the cross-platform matrix, but they
// directly control the DSH host or its install lifecycle and must not be
// mistaken for unrelated desktop-only work.
const DSH_REHEARSAL_ISOLATED_INPUTS = new Set([
  'services/forge-desktop/runtime-lock.json',
  'services/forge-desktop/src/foundation-web.patch.yml',
  'services/forge-desktop/src/runtime.mjs',
]);

function isDshL1SafeInput(path) {
  return DSH_L1_SAFE_INPUTS.some((prefix) => path.startsWith(prefix));
}

function isApprovedDocPath(path) {
  return APPROVED_ROOT_DOCS.has(path) || SPECIAL_DOC_PATHS.includes(path)
    || (path.startsWith('docs/') && path.endsWith('.md'))
    || isChangelogFragmentPath(path);
}

function isChangelogFragmentPath(path) {
  if (!path.startsWith('changelog.d/')) return false;
  const name = path.slice('changelog.d/'.length);
  return name.length > 0 && !name.includes('/') && parseFragmentFilename(name) !== null;
}

function isDocsLaneEdit({ path, status }, inspection) {
  const allowsFragmentDeletion = [...inspection.specialPolicies.values()]
    .some((policy) => policy.allowedOperations?.includes('delete-changelog-fragments'));
  if (status === 'M' && isSpecialDocsPath(path, inspection)) return true;
  if (status === 'M') return isSafeDocsPath(path, inspection);
  if (status === 'D') return allowsFragmentDeletion && isChangelogFragmentPath(path);
  return false;
}

function isNonPlatformAsset(path) {
  return isApprovedDocPath(path)
    || NON_PLATFORM_ASSET_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function isIsolatedNonPlatformPath(path) {
  return isNonPlatformAsset(path)
    || path.startsWith('services/forge-desktop/')
    || ISOLATED_NON_PLATFORM_FILES.has(path);
}

function isWindowsGitInput(path) {
  if (WINDOWS_GIT_INPUTS.has(path)) return true;
  if (path.startsWith('.github/') || path.startsWith('scripts/') || path.startsWith('tests/')) {
    return !isIsolatedNonPlatformPath(path);
  }
  // Product packages cannot alter the standalone Git hooks or scanner.
  return !path.startsWith('packages/') && !isIsolatedNonPlatformPath(path);
}

function isPortableRegularChange({ path, status, oldMode, newMode }, tree) {
  if (!isPortablePath(path)) return false;
  if (status === 'A') return newMode === '100644' && tree !== null && !collidesWithTree(tree, path);
  if (status === 'D') return oldMode === '100644';
  return oldMode === '100644' && newMode === '100644';
}

function classifyDshMode(changes) {
  const hasBusinessSource = changes.some(({ path }) => isDshL1SafeInput(path));
  const onlySafeChanges = changes.every(({ path, status }) => isDshL1SafeInput(path)
    || ((status === 'A' || status === 'M') && isChangelogFragmentPath(path)));
  if (hasBusinessSource && onlySafeChanges) return 'contract';
  const isolatedOnly = changes.every(({ path }) => isIsolatedNonPlatformPath(path));
  const touchesDshIsolatedInput = changes.some(({ path }) => DSH_REHEARSAL_ISOLATED_INPUTS.has(path));
  return isolatedOnly && !touchesDshIsolatedInput ? 'none' : 'rehearsal';
}

export function classifyChanges({ eventName, event, githubSha, cwd = process.cwd(), gitRunner = runGit } = {}) {
  // The optimization is limited to PRs; every other event runs fully.
  if (eventName !== 'pull_request') return full('event requires full platform checks');
  const base = event?.pull_request?.base?.sha;
  const head = event?.pull_request?.head?.sha;
  if (!isObjectId(base) || !isObjectId(head)) return full('missing or invalid PR revisions');
  if (!isObjectId(githubSha)) return full('missing or invalid checkout revision');

  try {
    const verifyRevision = (revision) => {
      const output = decoder.decode(gitRunner(['rev-parse', '--verify', revision], cwd));
      if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})\n$/u.test(output)) throw new Error('invalid Git object ID');
      const id = output.slice(0, -1);
      if (!isObjectId(id)) throw new Error('invalid Git object ID');
      return id;
    };
    const checkout = verifyRevision('HEAD^{commit}');
    if (checkout !== githubSha.toLowerCase()) return full('checkout commit mismatch');

    // A pull_request checkout is either the PR head itself or GitHub's
    // synthetic merge of the base tip and that head. Its identity is proven by
    // the commit graph, not by comparing trees: the merge tree legitimately
    // differs from the head tree whenever the base branch has advanced.
    if (checkout !== head.toLowerCase()) {
      const parents = decoder.decode(gitRunner(['rev-list', '--parents', '-n', '1', checkout], cwd))
        .trim().split(/ +/u);
      if (parents.length !== 3 || parents[0] !== checkout
        || parents[1] !== base.toLowerCase() || parents[2] !== head.toLowerCase()) {
        return full('checkout is not the PR head or its merge');
      }
    }

    const shallow = decoder.decode(gitRunner(['rev-parse', '--is-shallow-repository'], cwd));
    if (shallow !== 'false\n') return full('incomplete Git history');

    const mergeBases = decoder.decode(gitRunner(['merge-base', '--all', base, head], cwd));
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})\n$/u.test(mergeBases)) {
      return full('no unique merge base');
    }
    // GitHub checks out a merge commit for pull requests, and the diff below
    // against its first parent is then exactly the PR diff. A plain head
    // checkout is only classifiable while the base tip is an ancestor of that
    // head; otherwise the diff would also revert the base branch's own work.
    if (checkout === head.toLowerCase() && mergeBases.slice(0, -1) !== base.toLowerCase()) {
      return full('PR base has advanced');
    }

    // The base tip is the baseline the platform jobs already covered on its
    // own push run; the diff against it is what this PR adds to that baseline.
    const output = gitRunner([
      'diff', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff',
      '--no-textconv', '--ignore-submodules=none', '--no-relative', '--no-color',
      base, checkout, '--',
    ], cwd);
    const changes = parseRawDiff(output);
    if (changes.length === 0) return full('empty diff');
    // Only documentation-shaped diffs pay for the full consumer scan. A mixed
    // code/documentation diff is already full and must not depend on manifest
    // state to reach that decision.
    const documentationShaped = changes.every(({ path }) => SPECIAL_DOC_PATHS.includes(path)
      || path.startsWith('changelog.d/')
      || path.startsWith('docs/'));
    const docsInspection = documentationShaped ? inspectDocsLane(cwd) : null;
    const docsCandidate = Boolean(docsInspection) && changes.every((entry) => isDocsLaneEdit(entry, docsInspection));
    const tree = (docsCandidate || changes.some(({ status }) => status === 'A'))
      ? createTreeIndex(nulFields(gitRunner(['ls-tree', '-r', '-z', '--name-only', '--full-tree', checkout], cwd)))
      : null;
    if (!changes.every((entry) => isPortableRegularChange(entry, tree))) {
      return full('non-isolated or unsafe change');
    }
    if (docsCandidate && changes.some(({ path }) => collidesWithTree(tree, path))) {
      return full('documentation path collides in the checkout');
    }
    const dshMode = classifyDshMode(changes);
    const runPlatforms = dshMode !== 'none';
    return {
      test_suite: docsCandidate ? 'docs' : 'full',
      run_platforms: runPlatforms,
      dsh_mode: dshMode,
      run_windows_git: runPlatforms && changes.some(({ path }) => isWindowsGitInput(path)),
      reason: runPlatforms ? 'platform-relevant changes' : changes.every(({ path }) => isApprovedDocPath(path))
        ? 'documentation-only changes' : 'isolated non-platform changes',
    };
  } catch {
    return full('Git comparison unavailable or invalid');
  }
}

function main() {
  if (!process.env.GITHUB_OUTPUT) {
    console.error('GITHUB_OUTPUT is required');
    process.exitCode = 1;
    return;
  }
  let event = null;
  try {
    event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  } catch {
    // Invalid or unavailable PR payloads must result in full checks.
  }
  const result = classifyChanges({ eventName: process.env.GITHUB_EVENT_NAME, event, githubSha: process.env.GITHUB_SHA });
  try {
    appendFileSync(process.env.GITHUB_OUTPUT, [
      `test_suite=${result.test_suite}`,
      `run_platforms=${result.run_platforms}`,
      `dsh_mode=${result.dsh_mode}`,
      `run_windows_git=${result.run_windows_git}`,
      '',
    ].join('\n'), 'utf8');
  } catch {
    console.error('cannot write GITHUB_OUTPUT');
    process.exitCode = 1;
    return;
  }
  console.log(`Ubuntu verification: ${result.test_suite} (${result.reason})`);
  console.log(`platform checks: ${result.run_platforms ? 'run' : 'skip'}`);
  console.log(`DSH route: ${result.dsh_mode}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatRoutingSummary(result), 'utf8');
    } catch {
      // Step summary is informational and must not fail change classification.
    }
  }
  console.log(`Windows Git checks: ${result.run_windows_git ? 'run' : 'skip'}`);
}

export function formatRoutingSummary(result) {
  const skipped = [];
  if (result.test_suite === 'docs') skipped.push('run-unit-tests-shard-1', 'run-static-and-tests-shard-2');
  else skipped.push('check-docs-and-repo');
  if (!result.run_platforms) {
    skipped.push(
      'verify-linux-x64-platform-and-bundle',
      'verify-linux-arm64-platform-and-cli',
      'test-windows-x64-credentials',
      'test-windows-x64-iam',
      'require-windows-x64-results',
    );
  } else {
    if (result.dsh_mode === 'none') skipped.push('DSH probe suite');
    else if (result.dsh_mode === 'contract') skipped.push('DSH install rehearsal');
    if (!result.run_windows_git) skipped.push('Windows Git checks');
  }
  const dshSummary = result.dsh_mode === 'none'
    ? 'skip'
    : result.dsh_mode === 'contract' ? 'L1 contract' : 'L1 contract + L2 web/sdk rehearsal';
  return [
    '### CI 变更分类与路由摘要',
    '',
    '| 路由项 | 决策 |',
    '| --- | --- |',
    `| Ubuntu 校验通道 (\`test_suite\`) | \`${result.test_suite}\` |`,
    `| 跨平台矩阵 (\`run_platforms\`) | \`${result.run_platforms}\` |`,
    `| DSH 路由 (\`dsh_mode\`) | \`${result.dsh_mode}\` (${dshSummary}) |`,
    `| Windows Git 检查 (\`run_windows_git\`) | \`${result.run_windows_git}\` |`,
    `| 分类原因 | ${result.reason} |`,
    `| 跳过项 | ${skipped.length > 0 ? skipped.map((item) => `\`${item}\``).join(', ') : '无'} |`,
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
