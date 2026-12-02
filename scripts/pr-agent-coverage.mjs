import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isBranch, isSha, validId } from './pr-agent-github.mjs';
import { parseReviewPatch } from './pr-agent-review-comments.mjs';

const repositoryName = /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/u;
const positiveDecimal = /^[1-9][0-9]*$/u;
const recommendations = new Set(['changes_required', 'needs_review', 'no_concerns_found']);
const fileStatuses = new Set(['modified', 'added', 'removed', 'renamed']);
const regularFileModes = new Set(['100644', '100755']);
const ALLOWED_EXCLUDED_PATTERNS = [/^docs\/assets\/(?:[^/]+\/)*[^/]+\.(?:png|ico)$/u];
const emptyBlob = 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391';

export function isGitPath(path) {
  return typeof path === 'string' && path.isWellFormed() && path === path.trim() &&
    !/[\u0000-\u001f\u007f\\]/u.test(path) && path.split('/').every((part) => part && part !== '.' && part !== '..');
}

export function hasCompleteReviewFiles(files, changedFileCount) {
  if (!validId(changedFileCount) || !Array.isArray(files) || files.length !== changedFileCount) return false;
  const paths = new Set();
  for (const file of files) {
    if (!isGitPath(file?.filename) || paths.has(file.filename) || !fileStatuses.has(file.status) ||
        ![file.additions, file.deletions].every((count) => Number.isSafeInteger(count) && count >= 0) ||
        (file.status === 'added' && file.deletions !== 0) || (file.status === 'removed' && file.additions !== 0) ||
        (file.status === 'renamed' && (!isGitPath(file.previous_filename) || file.previous_filename === file.filename))) return false;
    paths.add(file.filename);
  }
  return true;
}

function hasNoTextPatch(file) {
  return file.additions === 0 && file.deletions === 0 && (file.patch == null || file.patch === '');
}

function isPureRename(file) {
  return file.status === 'renamed' && hasNoTextPatch(file);
}

function isEmptyFileChange(file) {
  return (file.status === 'added' || file.status === 'removed') && hasNoTextPatch(file);
}

function isAllowedExclusion(file) {
  return hasNoTextPatch(file) && ALLOWED_EXCLUDED_PATTERNS.some((pattern) =>
    pattern.test(file.filename) && (file.status !== 'renamed' || pattern.test(file.previous_filename)));
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matchesInvocation(proof, options) {
  const { repository, prNumber, head, base, baseRef, runId, runAttempt, invocation, review, previousHead } = options;
  if (!isObject(proof) || proof.version !== 3 || Object.hasOwn(proof, 'diagnostic')) return false;
  const scopeMatches = previousHead === undefined
    ? proof.mode === 'full' && !Object.hasOwn(proof, 'previousHead')
    : proof.mode === 'incremental' && isSha(previousHead) && previousHead !== head && proof.previousHead === previousHead;
  return scopeMatches &&
    typeof runId === 'string' && positiveDecimal.test(runId) && proof.runId === runId &&
    typeof runAttempt === 'string' && positiveDecimal.test(runAttempt) && proof.runAttempt === runAttempt &&
    ['initial', 'retry'].includes(invocation) && proof.invocation === invocation &&
    typeof repository === 'string' && repositoryName.test(repository) && validId(prNumber) &&
    isSha(head) && isSha(base) && isBranch(baseRef) &&
    isObject(proof.pr) && proof.pr.provider === 'github' && proof.pr.repo === repository &&
    proof.pr.number === prNumber && proof.pr.head === head && proof.pr.base === base && proof.pr.baseRef === baseRef &&
    isObject(review) && typeof review.merge_recommendation === 'string' &&
    recommendations.has(review.merge_recommendation.trim()) && isDeepStrictEqual(proof.review, review);
}

function changedRowFingerprint(file) {
  const metadataOnly = isPureRename(file) || isEmptyFileChange(file);
  if (!metadataOnly && (typeof file.patch !== 'string' || !file.patch.isWellFormed())) return;
  const { hunks, complete, leftNoNewline, rightNoNewline } = parseReviewPatch(file.patch);
  if (!metadataOnly && (!complete || !hunks.length)) return;
  const leftHash = createHash('sha256');
  const rightHash = createHash('sha256');
  let deletions = 0;
  let additions = 0;
  let previousLeftEnd = 1;
  let previousRightEnd = 1;
  for (const { LEFT: left, RIGHT: right } of hunks) {
    if (!left.lines.length && !right.lines.length) return;
    // A zero-length range names the previous line. Shift it to the insertion/deletion position.
    const leftOffset = left.start === left.end ? 1 : 0;
    const rightOffset = right.start === right.end ? 1 : 0;
    const leftGap = left.start + leftOffset - previousLeftEnd;
    const rightGap = right.start + rightOffset - previousRightEnd;
    if (leftGap < 0 || leftGap !== rightGap) return;
    previousLeftEnd = left.end + leftOffset;
    previousRightEnd = right.end + rightOffset;
    deletions += left.lines.length;
    additions += right.lines.length;
    for (const { number, text } of left.lines) leftHash.update(`${number}\t${text}\n`);
    for (const { number, text } of right.lines) rightHash.update(`${number}\t${text}\n`);
  }
  if (deletions !== file.deletions || additions !== file.additions) return;
  return { left: leftHash.digest('hex'), right: rightHash.digest('hex'), leftNoNewline, rightNoNewline };
}

function matchesChangedRows(left, right) {
  return Boolean(left && right && left.left === right.left && left.right === right.right &&
    left.leftNoNewline === right.leftNoNewline && left.rightNoNewline === right.rightNoNewline);
}

export function verifyReviewCoverage(proof, options) {
  if (!isObject(options) || !matchesInvocation(proof, options)) return false;
  // The proof binds the captured target base; the reviewer's merge base travels in mergeBase.
  if (isSha(options.base) && proof.pr?.base !== options.base) return false;
  const { files, changedFileCount } = options;
  if (!hasCompleteReviewFiles(files, changedFileCount) || !Array.isArray(proof.files) || !proof.files.length ||
      !Array.isArray(proof.excludedFiles) || proof.files.length + proof.excludedFiles.length !== changedFileCount) return false;

  const excluded = new Set(proof.excludedFiles);
  if (excluded.size !== proof.excludedFiles.length) return false;
  const manifest = new Map();
  for (const entry of proof.files) {
    if (!isObject(entry) || !isGitPath(entry.path) || excluded.has(entry.path) || manifest.has(entry.path)) return false;
    manifest.set(entry.path, entry);
  }
  for (const file of files) {
    if (excluded.delete(file.filename)) {
      if (!isAllowedExclusion(file)) return false;
      continue;
    }
    const entry = manifest.get(file.filename);
    const previousPath = file.status === 'renamed' ? file.previous_filename : undefined;
    if (entry?.status !== file.status || entry.previousPath !== previousPath ||
        !matchesChangedRows(changedRowFingerprint(file), entry)) return false;
    manifest.delete(file.filename);
  }
  return manifest.size === 0 && excluded.size === 0;
}

async function readCommitTree(github, sha) {
  if (!isSha(sha)) return undefined;
  const commit = await github.get(`/git/commits/${sha}`, 'Cannot verify the diff commit');
  if (commit?.sha === sha && isSha(commit.tree?.sha)) return commit.tree.sha;
}

function treeReader(github) {
  const trees = new Map();
  return async (root, path) => {
    const parts = path.split('/');
    let sha = root;
    for (const [index, part] of parts.entries()) {
      if (!trees.has(sha)) trees.set(sha, github.get(`/git/trees/${sha}`, 'Cannot verify the diff tree'));
      const result = await trees.get(sha);
      if (result?.sha !== sha || result.truncated !== false || !Array.isArray(result.tree)) return;
      const entries = result.tree.filter((item) => item?.path === part);
      const [entry] = entries;
      if (entries.length !== 1 || !isSha(entry?.sha)) return;
      if (index === parts.length - 1) return entry;
      if (entry.type !== 'tree' || entry.mode !== '040000') return;
      sha = entry.sha;
    }
  };
}

export async function verifyGitHubReviewFileModes(github, path, files, { base, head, previousHead, excludedFiles }) {
  if (!hasCompleteReviewFiles(files, files?.length) || !isSha(head) || !isSha(base)) return;
  const diff = await github.getDiff(path);
  const renamed = files.filter(isPureRename);
  const renames = new Map();
  if (renamed.length) {
    let left = previousHead;
    if (left === undefined) {
      const comparison = await github.get(`/compare/${base}...${head}?per_page=1`, 'Cannot verify the PR merge base');
      if (comparison?.base_commit?.sha !== base || !['ahead', 'diverged'].includes(comparison.status)) return;
      left = comparison.merge_base_commit?.sha;
    }
    const [fromTree, toTree] = await Promise.all([readCommitTree(github, left), readCommitTree(github, head)]);
    if (!fromTree || !toTree) return;
    const readTree = treeReader(github);
    for (const { filename, previous_filename: previousPath } of renamed) {
      const [from, to] = await Promise.all([readTree(fromTree, previousPath), readTree(toTree, filename)]);
      renames.set(filename, { from, to });
    }
  }
  if (!verifyReviewFileModes(diff, files, renames, excludedFiles)) return;
  const expanded = Boolean(excludedFiles?.length) ||
    files.some((file) => ['removed', 'renamed'].includes(file.status) || isEmptyFileChange(file) ||
      typeof file.patch === 'string' && /^\\ No newline at end of file\r?$/mu.test(file.patch)) ||
    /^(?:new|deleted) file mode 100755$/mu.test(diff);
  return { expanded };
}

// Ordinary reviews can publish without a proof; these records say why no proof exists.
const coverageDiagnostics = new Set(['multi_chunk_pr', 'revision_mismatch']);

export function reviewCoverageDiagnostic(coverage, { runId, runAttempt, invocation }) {
  if (coverage?.version === 3 && coverageDiagnostics.has(coverage.diagnostic) &&
      positiveDecimal.test(runId ?? '') && coverage.runId === runId &&
      positiveDecimal.test(runAttempt ?? '') && coverage.runAttempt === runAttempt &&
      ['initial', 'retry'].includes(invocation) && coverage.invocation === invocation) return coverage.diagnostic;
}

const gitPathEscapes = {
  '\x07': '\\a', '\b': '\\b', '\t': '\\t', '\n': '\\n', '\v': '\\v', '\f': '\\f', '\r': '\\r',
  '"': '\\"', '\\': '\\\\',
};

function gitDiffPath(path) {
  const bytes = Buffer.from(path).toString('latin1');
  const escaped = bytes.replace(/[\u0000-\u001f"\\\u007f-\u00ff]/gu, (character) =>
    gitPathEscapes[character] ?? '\\' + character.charCodeAt(0).toString(8).padStart(3, '0'));
  return bytes === escaped ? path : '"' + escaped + '"';
}

function sameRegularBlob(entries) {
  const { from, to } = entries ?? {};
  return from?.type === 'blob' && to?.type === 'blob' && isSha(from.sha) && from.sha === to.sha &&
    regularFileModes.has(from.mode) && from.mode === to.mode;
}

function matchesDiffFile(lines, { file, left, right }, renameEntries, excludedPaths) {
  const added = file.status === 'added';
  const removed = file.status === 'removed';
  if (added && !/^new file mode (100644|100755)$/u.test(lines.shift())) return false;
  if (removed && !/^deleted file mode (100644|100755)$/u.test(lines.shift())) return false;
  if (file.status === 'renamed') {
    const similarity = /^similarity index (100|[0-9]{1,2})%$/u.exec(lines.shift());
    if (!similarity || lines.shift() !== 'rename from ' + gitDiffPath(file.previous_filename) ||
        lines.shift() !== 'rename to ' + gitDiffPath(file.filename)) return false;
    if (lines.length === 1 && lines[0] === '') {
      return !excludedPaths?.has(file.filename) && similarity[1] === '100' && isPureRename(file) &&
        sameRegularBlob(renameEntries.get(file.filename));
    }
  }
  const index = /^index ([0-9a-f]{4,40})\.\.([0-9a-f]{4,40})(?: (100644|100755))?$/u.exec(lines.shift());
  if (!index) return false;
  const [, oldBlob, newBlob, mode] = index;
  if (Boolean(mode) !== (!added && !removed) || oldBlob === newBlob ||
      /^0+$/u.test(oldBlob) !== added || /^0+$/u.test(newBlob) !== removed) return false;
  const oldPath = added ? '/dev/null' : left;
  const newPath = removed ? '/dev/null' : right;
  const excluded = excludedPaths?.has(file.filename);
  if (isAllowedExclusion(file) && excluded !== false && lines.length === 2 && lines[1] === '' &&
      lines[0] === 'Binary files ' + oldPath + ' and ' + newPath + ' differ') {
    return true;
  }
  if (excluded) return false;
  if (isEmptyFileChange(file) && lines.length === 1 && lines[0] === '') {
    return emptyBlob.startsWith(added ? newBlob : oldBlob);
  }
  const from = '--- ' + oldPath;
  const to = '+++ ' + newPath;
  const fromLine = lines.shift();
  const toLine = lines.shift();
  if ((fromLine !== from && fromLine !== from + '\t') || (toLine !== to && toLine !== to + '\t')) return false;
  // The two GitHub endpoints can give the same changes different context and hunk boundaries.
  return matchesChangedRows(changedRowFingerprint({ ...file, patch: lines.join('\n') }), changedRowFingerprint(file));
}

// Bind each raw Git header to the same file and changed rows already checked against the review proof.
// Absent or truncated metadata cannot authorize approval.
export function verifyReviewFileModes(diff, files, renameEntries = new Map(), excludedFiles) {
  if (typeof diff !== 'string' || !diff.endsWith('\n') || !hasCompleteReviewFiles(files, files?.length)) return false;
  // Mode-only checks infer allowed binary sections. A current proof must list them exactly.
  const excludedPaths = excludedFiles && new Set(excludedFiles);
  if (excludedFiles && (excludedPaths.size !== excludedFiles.length ||
      !excludedFiles.every((path) => files.some(({ filename }) => filename === path)))) return false;
  const sections = diff.split(/(?<=\n)(?=diff --git )/u);
  if (sections.length !== files.length) return false;
  const expected = new Map(files.map((file) => {
    const left = gitDiffPath('a/' + (file.status === 'renamed' ? file.previous_filename : file.filename));
    const right = gitDiffPath('b/' + file.filename);
    return ['diff --git ' + left + ' ' + right, { file, left, right }];
  }));
  for (const section of sections) {
    const [header, ...lines] = section.split('\n');
    const candidate = expected.get(header);
    if (!candidate || !matchesDiffFile(lines, candidate, renameEntries, excludedPaths)) return false;
    expected.delete(header);
  }
  return expected.size === 0;
}
