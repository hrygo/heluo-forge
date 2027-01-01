#!/usr/bin/env node
/**
 * Project CHANGELOG CLI (Keep a Changelog 2.0.0 + changelog.d fragments + Release Notes linkage).
 *
 * Subcommands:
 *   node scripts/changelog.mjs check [--file <path>] [--fragments-dir <dir>] [--no-fragments] [--require-empty-fragments]
 *   node scripts/changelog.mjs add --id <issue-or-pr> --type <added|changed|deprecated|removed|fixed|security> --text <entry> [--slug <slug>] [--fragments-dir <dir>]
 *   node scripts/changelog.mjs check-pr --base <rev> --head <rev> [--labels <csv>] [--branch <name>] [--author <login>] [--pr-number <num>] [--worktree]
 *   node scripts/changelog.mjs extract --tag <vX.Y.Z> --strict [--file <path>] [--output <path>] [--json]
 *   node scripts/changelog.mjs draft [--from <ref>] [--to <ref>] [--include-internal]
 *   node scripts/changelog.mjs release --tag <vX.Y.Z> [--date YYYY-MM-DD] [--summary <text>] [--file <path>] [--fragments-dir <dir>] [--dry-run] [--allow-empty]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ChangelogError,
  DEFAULT_FRAGMENTS_DIR,
  DEFAULT_REPO_URL,
  FRAGMENT_IGNORED_FILES,
  checkPrChangelogPolicy,
  draftFromCommits,
  formatFragmentFilename,
  normalizeFragmentBody,
  normalizeVersion,
  promoteUnreleased,
  releaseNoteForTag,
  validateChangelog,
  validateFragments,
} from './lib/changelog.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_CHANGELOG = join(REPO_ROOT, 'CHANGELOG.md');
const DEFAULT_FRAGMENTS_PATH = join(REPO_ROOT, DEFAULT_FRAGMENTS_DIR);

function fail(code, message) {
  throw new ChangelogError(code, message);
}

function parseFlags(argv) {
  const options = {
    file: DEFAULT_CHANGELOG,
    fragmentsDir: DEFAULT_FRAGMENTS_PATH,
    noFragments: false,
    requireEmptyFragments: false,
    tag: undefined,
    date: undefined,
    summary: undefined,
    from: undefined,
    to: 'HEAD',
    repoUrl: DEFAULT_REPO_URL,
    includeInternal: false,
    dryRun: false,
    allowEmpty: false,
    strict: false,
    output: undefined,
    json: false,
    id: undefined,
    slug: undefined,
    type: undefined,
    text: undefined,
    base: undefined,
    head: undefined,
    branch: '',
    author: '',
    prNumber: '',
    worktree: false,
  };
  const valued = new Map([
    ['--file', 'file'],
    ['--fragments-dir', 'fragmentsDir'],
    ['--tag', 'tag'],
    ['--date', 'date'],
    ['--summary', 'summary'],
    ['--from', 'from'],
    ['--to', 'to'],
    ['--repo-url', 'repoUrl'],
    ['--output', 'output'],
    ['--id', 'id'],
    ['--slug', 'slug'],
    ['--type', 'type'],
    ['--text', 'text'],
    ['--base', 'base'],
    ['--head', 'head'],
    ['--labels', 'labels'],
    ['--branch', 'branch'],
    ['--author', 'author'],
    ['--pr-number', 'prNumber'],
  ]);
  const flags = new Map([
    ['--no-fragments', 'noFragments'],
    ['--require-empty-fragments', 'requireEmptyFragments'],
    ['--include-internal', 'includeInternal'],
    ['--dry-run', 'dryRun'],
    ['--allow-empty', 'allowEmpty'],
    ['--strict', 'strict'],
    ['--json', 'json'],
    ['--worktree', 'worktree'],
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (valued.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${arg} requires a value`);
      options[valued.get(arg)] = value;
      i += 1;
      continue;
    }
    if (flags.has(arg)) {
      options[flags.get(arg)] = true;
      continue;
    }
    fail('BAD_ARGUMENT', `unknown argument ${arg}`);
  }
  return options;
}

export function loadFragmentsFromDir(dir) {
  const resolved = resolve(dir);
  if (!existsSync(resolved)) {
    return { ok: true, errors: [], fragments: [], files: [] };
  }
  const dirEntries = readdirSync(resolved, { withFileTypes: true }).sort((a, b) => (
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  ));
  const errors = [];
  const entries = [];
  const files = [];
  for (const entry of dirEntries) {
    if (FRAGMENT_IGNORED_FILES.has(entry.name)) continue;
    const fullPath = join(resolved, entry.name);
    if (!entry.isFile()) {
      errors.push(`${DEFAULT_FRAGMENTS_DIR}/${entry.name}: subdirectories or special entries are not allowed`);
      continue;
    }
    entries.push({ filename: entry.name, content: readFileSync(fullPath, 'utf8') });
    files.push(fullPath);
  }
  const result = validateFragments(entries);
  return {
    ok: errors.length === 0 && result.ok,
    errors: [...errors, ...result.errors],
    fragments: result.fragments,
    files,
  };
}

export function listGitCommits(root, fromRef, toRef = 'HEAD') {
  const range = fromRef ? `${fromRef}..${toRef}` : toRef;
  try {
    const raw = execFileSync('git', ['-C', root, 'log', '--no-merges', '--format=%H%x1f%ad%x1f%s', '--date=short', range], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!raw) return [];
    return raw.split('\n').map((line) => {
      const [hash, date, subject] = line.split('\x1f');
      return { hash, date, subject };
    });
  } catch {
    return [];
  }
}

export function listChangedFiles(root, baseRef, headRef = 'HEAD') {
  try {
    const raw = execFileSync('git', ['-C', root, 'diff', '--name-only', `${baseRef}...${headRef}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (!raw) return [];
    return raw.split('\n').map((line) => line.trim()).filter(Boolean);
  } catch (error) {
    const detail = error?.stderr ? String(error.stderr).trim() : (error instanceof Error ? error.message : String(error));
    fail('GIT_DIFF_FAILED', `git diff ${baseRef}...${headRef} failed: ${detail}`);
  }
}

function parseNameStatus(raw) {
  if (!raw) return [];
  const tokens = raw.split('\0');
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') tokens.pop();
  const entries = [];
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i]?.trim() ?? '';
    i += 1;
    if (!status) continue;
    if (status.startsWith('R')) {
      const oldPath = tokens[i] ?? '';
      const newPath = tokens[i + 1] ?? '';
      i += 2;
      if (oldPath) entries.push({ status: 'D', path: oldPath });
      if (newPath) entries.push({ status: 'A', path: newPath });
    } else if (status.startsWith('C')) {
      const newPath = tokens[i + 1] ?? '';
      i += 2;
      if (newPath) entries.push({ status: 'A', path: newPath });
    } else {
      const filePath = tokens[i] ?? '';
      i += 1;
      if (filePath) entries.push({ status, path: filePath });
    }
  }
  return entries;
}

export function listChangedFileStatuses(root, baseRef, headRef = 'HEAD') {
  try {
    const raw = execFileSync('git', ['-C', root, 'diff', '--name-status', '-M', '-z', `${baseRef}...${headRef}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return parseNameStatus(raw);
  } catch (error) {
    const detail = error?.stderr ? String(error.stderr).trim() : (error instanceof Error ? error.message : String(error));
    fail('GIT_DIFF_FAILED', `git diff ${baseRef}...${headRef} failed: ${detail}`);
  }
}

/** List branch changes since the merge base plus the current working-tree edits and untracked files. */
export function listWorktreeFileStatuses(root, baseRef) {
  try {
    const mergeBase = execFileSync('git', ['-C', root, 'merge-base', baseRef, 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const raw = execFileSync('git', ['-C', root, 'diff', '--name-status', '-M', '-z', mergeBase], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const entries = parseNameStatus(raw);
    const untracked = execFileSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard', '-z'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const seen = new Set(entries.map((entry) => entry.path));
    for (const filePath of untracked.split('\0')) {
      if (filePath && !seen.has(filePath)) entries.push({ status: 'A', path: filePath });
    }
    return entries;
  } catch (error) {
    const detail = error?.stderr ? String(error.stderr).trim() : (error instanceof Error ? error.message : String(error));
    fail('GIT_DIFF_FAILED', `git diff ${baseRef}...working tree failed: ${detail}`);
  }
}

export function inferIssueIdFromBranch(branchName) {
  if (typeof branchName !== 'string') return null;
  const trimmed = branchName.trim();
  if (!trimmed || trimmed === 'HEAD') return null;
  const leaf = trimmed.split('/').at(-1) ?? '';
  if (/^\d{4}-\d{2}-\d{2}(?:$|[-_])/u.test(leaf)) return null;
  const match = /^(?:(?:issue|pr|gh)[-_]?)?(\d+)(?:$|[-_])/iu.exec(leaf);
  return match ? match[1] : null;
}

export function inferSlugFromBranch(branchName) {
  if (typeof branchName !== 'string') return null;
  const trimmed = branchName.trim();
  if (!trimmed || trimmed === 'HEAD') return null;
  const leaf = trimmed.split('/').at(-1) ?? '';
  if (/^\d{4}-\d{2}-\d{2}(?:$|[-_])/u.test(leaf)) return null;
  const match = /^(?:(?:issue|pr|gh)[-_]?)?(\d+)[-_]+(.+)$/iu.exec(leaf);
  if (!match) return null;
  const slug = match[2]
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48)
    .replace(/-+$/gu, '');
  return slug || null;
}

export function readGitFileAtRevision(root, rev, filePath) {
  try {
    return execFileSync('git', ['-C', root, 'show', `${rev}:${filePath}`], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
}

export function getCurrentGitBranch(root) {
  try {
    const branch = execFileSync('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return branch && branch !== 'HEAD' ? branch : null;
  } catch {
    return null;
  }
}

export function findPreviousReleaseTag(root, targetTag = 'HEAD') {
  try {
    const raw = execFileSync('git', ['-C', root, 'tag', '--merged', targetTag, '--sort=-creatordate', 'v*'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!raw) return null;
    const targetVersion = normalizeVersion(targetTag);
    const tags = raw.split('\n').filter((tag) => /^v\d+\.\d+\.\d+$/u.test(tag));
    for (const tag of tags) {
      if (targetVersion && normalizeVersion(tag) === targetVersion) continue;
      return tag;
    }
    return null;
  } catch {
    return null;
  }
}

function runCheck(options) {
  const file = resolve(options.file);
  if (!existsSync(file)) fail('FILE_MISSING', `changelog file not found: ${file}`);
  const text = readFileSync(file, 'utf8');
  const { ok, errors, parsed } = validateChangelog(text);
  const fragResult = options.noFragments
    ? { ok: true, errors: [], fragments: [] }
    : loadFragmentsFromDir(options.fragmentsDir);
  const extraErrors = [];
  if (options.requireEmptyFragments && fragResult.fragments.length > 0) {
    const names = fragResult.fragments.map((fragment) => fragment.filename).join(', ');
    extraErrors.push(
      `${DEFAULT_FRAGMENTS_DIR}/: found ${fragResult.fragments.length} unconsumed fragment(s) (${names}); run "pnpm changelog:release" before tagging a release`,
    );
  }
  const allErrors = [...errors, ...fragResult.errors, ...extraErrors];
  if (!ok || !fragResult.ok || extraErrors.length > 0) {
    for (const error of allErrors) console.error(`- ${error}`);
    console.error(`changelog: ${allErrors.length} error(s)`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `changelog: ok (${parsed.versions.length} version(s), latest ${parsed.versions[0]?.version ?? 'none'}, ${parsed.links.size} reference links, ${fragResult.fragments.length} fragment(s))`,
  );
}

function runAdd(options) {
  const currentBranch = getCurrentGitBranch(REPO_ROOT);
  const inferredId = inferIssueIdFromBranch(currentBranch);
  const id = options.id ?? inferredId;
  if (!id) {
    fail(
      'BAD_ARGUMENT',
      '--id is required (e.g. --id 1008), or check out a branch containing an issue/PR number such as feat/1008-...',
    );
  }
  if (!options.type) fail('BAD_ARGUMENT', '--type is required (added|changed|deprecated|removed|fixed|security)');
  if (!options.text) fail('BAD_ARGUMENT', '--text is required');
  const slug = options.slug ?? (inferredId && String(id).trim() === inferredId ? inferSlugFromBranch(currentBranch) : undefined);
  const filename = formatFragmentFilename({
    id,
    slug,
    type: options.type,
  });
  const body = normalizeFragmentBody(options.text, filename);
  const dir = resolve(options.fragmentsDir);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, filename);
  if (existsSync(target)) {
    fail('FRAGMENT_EXISTS', `fragment already exists: ${target} (pass --slug <distinct-slug> to add another entry)`);
  }
  writeFileSync(target, `${body}\n`, 'utf8');
  const displayPath = relative(REPO_ROOT, target).split(sep).join('/');
  console.log(`changelog: created fragment ${displayPath}`);
}

function gitTry(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return '';
  }
}

function isGitAncestor(root, ancestor, descendant) {
  try {
    execFileSync('git', ['-C', root, 'merge-base', '--is-ancestor', ancestor, descendant], {
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the default base ref for local `check-pr` runs.
 * Mirrors sensitive-scan's pre-push base selection: branches cut from a
 * descended `origin/alpha` compare against `origin/alpha` instead of falsely
 * flagging `CHANGELOG.md` promotions already merged into `alpha`.
 */
export function resolveDefaultPrBase(root, headRef = 'HEAD', branch = '') {
  if (branch === 'main' || branch === 'alpha') return 'origin/main';
  const mainSha = gitTry(root, ['rev-parse', '--verify', 'origin/main']);
  const alphaSha = gitTry(root, ['rev-parse', '--verify', 'origin/alpha']);
  if (mainSha && alphaSha && alphaSha !== mainSha && isGitAncestor(root, mainSha, alphaSha)) {
    const mainMergeBase = gitTry(root, ['merge-base', mainSha, headRef]);
    const alphaMergeBase = gitTry(root, ['merge-base', alphaSha, headRef]);
    if (
      alphaMergeBase
      && (!mainMergeBase || (alphaMergeBase !== mainMergeBase && isGitAncestor(root, mainMergeBase, alphaMergeBase)))
    ) {
      return 'origin/alpha';
    }
  }
  return 'origin/main';
}

function runCheckPr(options) {
  const head = options.head ?? 'HEAD';
  const branch = options.branch || (getCurrentGitBranch(REPO_ROOT) ?? '');
  const base = options.base ?? resolveDefaultPrBase(REPO_ROOT, head, branch);
  const fileChanges = options.worktree
    ? listWorktreeFileStatuses(REPO_ROOT, base)
    : listChangedFileStatuses(REPO_ROOT, base, head);
  if (options.worktree && fileChanges.length === 0) {
    console.log(`changelog: no changes against ${base}; PR changelog policy not evaluated`);
    return;
  }
  const labels = String(options.labels ?? process.env.CHANGELOG_PR_LABELS ?? '')
    .split(',')
    .map((label) => label.trim())
    .filter(Boolean);
  const decision = checkPrChangelogPolicy({
    fileChanges,
    labels,
    branch,
    author: options.author ?? '',
    prNumber: options.prNumber ?? '',
  });
  if (!decision.ok) {
    console.error(`${decision.code ?? 'PR_CHANGELOG_POLICY_FAILED'}: ${decision.error}`);
    process.exitCode = 1;
    return;
  }
  if (Array.isArray(decision.fragments) && decision.fragments.length > 0) {
    const entries = [];
    const missing = [];
    for (const fragmentPath of decision.fragments) {
      const fullPath = resolve(REPO_ROOT, fragmentPath);
      const content = options.worktree
        ? (existsSync(fullPath) ? readFileSync(fullPath, 'utf8') : null)
        : (readGitFileAtRevision(REPO_ROOT, head, fragmentPath) ?? (existsSync(fullPath) ? readFileSync(fullPath, 'utf8') : null));
      if (content === null) {
        missing.push(`${fragmentPath}: fragment file not found at ${head} or in working tree`);
        continue;
      }
      entries.push({ filename: basename(fragmentPath), content });
    }
    const fragValidation = validateFragments(entries);
    const fragErrors = [...missing, ...fragValidation.errors];
    if (fragErrors.length > 0) {
      console.error(`PR_CHANGELOG_FRAGMENT_INVALID:\n- ${fragErrors.join('\n- ')}`);
      process.exitCode = 1;
      return;
    }
  }
  console.log(`changelog: pr policy ok (${decision.reason})`);
}

function runExtract(options) {
  if (!options.tag) fail('BAD_ARGUMENT', '--tag is required');
  if (options.strict !== true) fail('BAD_ARGUMENT', '--strict is required; draft Release bodies never fall back to commits');
  const file = resolve(options.file);
  if (!existsSync(file)) fail('FILE_MISSING', `changelog file not found: ${file}`);
  const note = releaseNoteForTag(readFileSync(file, 'utf8'), options.tag);
  const output = options.output === undefined ? undefined : resolve(options.output);
  if (output !== undefined) writeFileSync(output, note.body, 'utf8');

  if (options.json) {
    process.stdout.write(`${JSON.stringify({
      tag: note.tag,
      version: note.version,
      date: note.date,
      yanked: note.yanked,
      bodySha256: note.bodySha256,
      bodyBytes: Buffer.byteLength(note.body, 'utf8'),
      ...(output === undefined ? {} : { output }),
    }, null, 2)}\n`);
    return;
  }
  if (output === undefined) process.stdout.write(note.body);
}

function runDraft(options) {
  const fromRef = options.from ?? findPreviousReleaseTag(REPO_ROOT, options.to);
  const commits = listGitCommits(REPO_ROOT, fromRef, options.to);
  const drafted = draftFromCommits(commits, { includeInternal: options.includeInternal });
  if (!drafted) {
    console.error(`changelog: no qualifying conventional commits found in ${fromRef ? `${fromRef}..${options.to}` : options.to}`);
    return;
  }
  process.stdout.write(`${drafted}\n`);
}

function runRelease(options) {
  if (!options.tag) fail('BAD_ARGUMENT', '--tag is required');
  const file = resolve(options.file);
  if (!existsSync(file)) fail('FILE_MISSING', `changelog file not found: ${file}`);
  const fragResult = options.noFragments
    ? { ok: true, errors: [], fragments: [], files: [] }
    : loadFragmentsFromDir(options.fragmentsDir);
  if (!fragResult.ok) {
    fail('FRAGMENTS_INVALID', `changelog fragments failed validation:\n- ${fragResult.errors.join('\n- ')}`);
  }
  const text = readFileSync(file, 'utf8');
  const updated = promoteUnreleased(text, {
    tag: options.tag,
    date: options.date,
    repoUrl: options.repoUrl,
    allowEmpty: options.allowEmpty,
    fragments: fragResult.fragments,
    summary: options.summary,
  });
  const checked = validateChangelog(updated);
  if (!checked.ok) {
    fail('VALIDATION_FAILED', `promoted changelog failed validation:\n- ${checked.errors.join('\n- ')}`);
  }
  if (options.dryRun) {
    process.stdout.write(updated);
    return;
  }
  writeFileSync(file, updated, 'utf8');
  const removed = [];
  try {
    for (const fragmentFile of fragResult.files) {
      unlinkSync(fragmentFile);
      removed.push(fragmentFile);
    }
  } catch (error) {
    const remaining = fragResult.files.slice(removed.length);
    const detail = error instanceof Error ? error.message : String(error);
    if (removed.length === 0) {
      try {
        writeFileSync(file, text, 'utf8');
      } catch {
        // Ignore rollback failure and surface delete error
      }
      fail('FRAGMENT_DELETE_FAILED', `failed to delete fragment ${remaining[0]} (CHANGELOG.md rolled back): ${detail}`);
    }
    fail(
      'FRAGMENT_DELETE_PARTIAL',
      `CHANGELOG.md updated and ${removed.length} fragment(s) deleted, but failed to delete ${remaining[0]} (${remaining.length} remaining): ${detail}`,
    );
  }
  console.log(
    `changelog: promoted [Unreleased] + ${fragResult.fragments.length} fragment(s) to [${normalizeVersion(options.tag)}] in ${file}`,
  );
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    console.log([
      'Usage:',
      '  node scripts/changelog.mjs check [--file <path>] [--fragments-dir <dir>] [--no-fragments] [--require-empty-fragments]',
      '  node scripts/changelog.mjs add --id <issue-or-pr> --type <added|changed|deprecated|removed|fixed|security> --text <entry> [--slug <slug>] [--fragments-dir <dir>]',
      '  node scripts/changelog.mjs check-pr --base <rev> --head <rev> [--labels <csv>] [--branch <name>] [--author <login>] [--pr-number <num>] [--worktree]',
      '  node scripts/changelog.mjs extract --tag <vX.Y.Z> --strict [--file <path>] [--output <path>] [--json]',
      '  node scripts/changelog.mjs draft [--from <ref>] [--to <ref>] [--include-internal]',
      '  node scripts/changelog.mjs release --tag <vX.Y.Z> [--date YYYY-MM-DD] [--summary <text>] [--file <path>] [--fragments-dir <dir>] [--dry-run] [--allow-empty]',
    ].join('\n'));
    return;
  }
  const options = parseFlags(rest);
  switch (command) {
    case 'check':
      runCheck(options);
      break;
    case 'add':
      runAdd(options);
      break;
    case 'check-pr':
      runCheckPr(options);
      break;
    case 'extract':
      runExtract(options);
      break;
    case 'draft':
      runDraft(options);
      break;
    case 'release':
      runRelease(options);
      break;
    default:
      fail('BAD_ARGUMENT', `unknown subcommand: ${command}`);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    const code = error instanceof ChangelogError ? error.code : 'FAILED';
    process.stderr.write(`${code}: ${error.message}\n`);
    process.exitCode = 1;
  }
}
