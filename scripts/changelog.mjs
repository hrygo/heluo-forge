#!/usr/bin/env node
/**
 * Project CHANGELOG CLI (Keep a Changelog 2.0.0 + Release Notes linkage).
 *
 * Subcommands:
 *   node scripts/changelog.mjs check [--file <path>]
 *   node scripts/changelog.mjs extract --tag <vX.Y.Z> [--file <path>] [--fallback-git] [--json]
 *   node scripts/changelog.mjs draft [--from <ref>] [--to <ref>] [--include-internal]
 *   node scripts/changelog.mjs release --tag <vX.Y.Z> [--date YYYY-MM-DD] [--file <path>] [--dry-run] [--allow-empty]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ChangelogError,
  DEFAULT_REPO_URL,
  draftFromCommits,
  extractReleaseNotes,
  normalizeVersion,
  promoteUnreleased,
  renderReleaseChangelogSection,
  validateChangelog,
} from './lib/changelog.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_CHANGELOG = join(REPO_ROOT, 'CHANGELOG.md');

function fail(code, message) {
  throw new ChangelogError(code, message);
}

function parseFlags(argv) {
  const options = {
    file: DEFAULT_CHANGELOG,
    tag: undefined,
    date: undefined,
    from: undefined,
    to: 'HEAD',
    repoUrl: DEFAULT_REPO_URL,
    fallbackGit: false,
    includeInternal: false,
    dryRun: false,
    allowEmpty: false,
    json: false,
  };
  const valued = new Map([
    ['--file', 'file'],
    ['--tag', 'tag'],
    ['--date', 'date'],
    ['--from', 'from'],
    ['--to', 'to'],
    ['--repo-url', 'repoUrl'],
  ]);
  const flags = new Map([
    ['--fallback-git', 'fallbackGit'],
    ['--include-internal', 'includeInternal'],
    ['--dry-run', 'dryRun'],
    ['--allow-empty', 'allowEmpty'],
    ['--json', 'json'],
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
  if (!ok) {
    for (const error of errors) console.error(`- ${error}`);
    console.error(`changelog: ${errors.length} error(s)`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `changelog: ok (${parsed.versions.length} version(s), latest ${parsed.versions[0]?.version ?? 'none'}, ${parsed.links.size} reference links)`,
  );
}

function runExtract(options) {
  if (!options.tag) fail('BAD_ARGUMENT', '--tag is required');
  const file = resolve(options.file);
  const changelogText = existsSync(file) ? readFileSync(file, 'utf8') : null;
  const extracted = changelogText ? extractReleaseNotes(changelogText, options.tag) : { found: false, tag: options.tag };

  let fallbackCommits = [];
  if (!extracted.found && options.fallbackGit) {
    const prevTag = findPreviousReleaseTag(REPO_ROOT, options.tag);
    fallbackCommits = listGitCommits(REPO_ROOT, prevTag, options.tag);
  }

  const markdown = renderReleaseChangelogSection({
    tag: options.tag,
    changelogText,
    fallbackCommits,
    repoUrl: options.repoUrl,
  });

  if (options.json) {
    process.stdout.write(`${JSON.stringify({ ...extracted, fallbackCount: fallbackCommits.length, markdown }, null, 2)}\n`);
    return;
  }
  if (!markdown) {
    fail('VERSION_NOT_FOUND', `no changelog entry found for ${options.tag}`);
  }
  process.stdout.write(`${markdown}\n`);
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
  const text = readFileSync(file, 'utf8');
  const updated = promoteUnreleased(text, {
    tag: options.tag,
    date: options.date,
    repoUrl: options.repoUrl,
    allowEmpty: options.allowEmpty,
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
  console.log(`changelog: promoted [Unreleased] to [${normalizeVersion(options.tag)}] in ${file}`);
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    console.log([
      'Usage:',
      '  node scripts/changelog.mjs check [--file <path>]',
      '  node scripts/changelog.mjs extract --tag <vX.Y.Z> [--file <path>] [--fallback-git] [--json]',
      '  node scripts/changelog.mjs draft [--from <ref>] [--to <ref>] [--include-internal]',
      '  node scripts/changelog.mjs release --tag <vX.Y.Z> [--date YYYY-MM-DD] [--file <path>] [--dry-run] [--allow-empty]',
    ].join('\n'));
    return;
  }
  const options = parseFlags(rest);
  switch (command) {
    case 'check':
      runCheck(options);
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
