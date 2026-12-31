import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname, sep } from 'node:path';

import { checkBundleClosure } from './bundle-rules.mjs';
import { forgeDependencyErrors } from './forge-dependency-rules.mjs';
import { RELEASE_CONFIG_SECRET, RELEASE_TOKEN_SECRET } from './release-config.mjs';
import { HOST_PATH, SECRETS } from './sensitive-patterns.mjs';

export const FORBIDDEN_BRAND_PATTERN = /小芳|xiao\s*fang|\bxiaoyuanwork\b|小原\u00A0?work|小原办公(?!网(?:$|[（(的，。、\s"”'）)]))/giu;

export function findForbiddenBrandTerms(text) {
  return [...text.matchAll(FORBIDDEN_BRAND_PATTERN)].map((match) => match[0]);
}

const BRAND_TEXT_EXTENSIONS = /\.(?:md|mjs|cjs|js|ts|tsx|json|ya?ml|html|css|svg|sh|ps1|go|nsh|txt)$/iu;
const BRAND_SCOPE = /^(?:packages\/|services\/|deploy\/|scripts\/init-enterprise-plugin\.mjs$)/u;
const BRAND_SKIP = /(?:^|\/)(?:test|tests|spec|fixtures)\//u;

const REQUIRED = [
  'README.md',
  'AGENTS.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  '.node-version',
  '.editorconfig',
  '.gitattributes',
  '.gitignore',
  '.github/workflows/check.yml',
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
  'tests',
];

export { SECRETS, HOST_PATH } from './sensitive-patterns.mjs';
const ALLOW_MARKER = 'security-scan: allow';
// Case-insensitive on purpose: `.MD`/`.JSON` are the same text carriers as their
// lowercase forms, so skipping them would silently exempt their content from the
// secret/host-path scan. The `u` flag alone made the extension list case-sensitive.
const TEXT_EXTENSIONS = /\.(?:md|mjs|cjs|js|json|yaml|yml|txt|html|css|ts|tsx|sh|toml|ini|cfg)$/iu;
// The run-time sources of a shipped package: its whole `src/` tree, nested directories
// included. Generated and vendored directories inside that tree are not its own code.

// The root is a closed entry surface: the audience-split entry documents, the
// workspace configuration and the top-level areas below. Reports, audits,
// check records and scratch notes belong under docs/ where the document
// register and the link checker govern them. A new root entry is added here
// only after its audience, owner and lifecycle are decided, so an ad-hoc file
// cannot land at the root without leaving a deliberate trace in this list.
export const ROOT_FILES = new Set([
  'README.md',
  'CHANGELOG.md',
  'AGENTS.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.node-version',
  '.editorconfig',
  '.gitattributes',
  '.gitignore',
  '.gitmodules',
  '.env.example',
  '.pr_agent.toml',
  '.dsh-version',
]);

export const ROOT_DIRS = new Set([
  '.agents',
  '.github',
  '.vscode',
  '.worktrees',
  'changelog.d',
  'config',
  'demos',
  'deploy',
  'docs',
  'packages',
  'scripts',
  'services',
  'tests',
  'node_modules',
  'output',
  'artifacts',
  'coverage',
  'logs',
]);

function posix(path) {
  return path.split(sep).join('/');
}

function walk(root, skip = new Set(['node_modules', '.git'])) {
  const files = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  visit(root);
  return files.sort();
}

export function listTracked(root) {
  try {
    const output = execFileSync('git', ['-C', root, 'ls-files', '-z'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return output.split('\0').filter(Boolean).sort();
  } catch {
    return walk(root).map((file) => posix(relative(root, file)));
  }
}

export function checkRootSurface(root, tracked, errors) {
  const entries = new Set(tracked);
  // Untracked-but-unignored files are what a careless write leaves behind
  // before anyone stages it; include them so a local `pnpm check:repo` reports
  // the stray file instead of waiting for CI to see the commit.
  try {
    const output = execFileSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard', '-z'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const path of output.split('\0').filter(Boolean)) entries.add(path);
  } catch {
    // No Git (source archive or fixture): tracked already came from a directory walk.
  }

  const reportedDirs = new Set();
  for (const path of [...entries].sort()) {
    // An index-only deletion is pending commit; the file is already gone.
    if (!existsSync(join(root, path))) continue;
    const [head, ...rest] = path.split('/');
    if (rest.length === 0) {
      if (!ROOT_FILES.has(head)) {
        errors.push(
          `repo: ${path} is an unapproved root file; keep the root to the entry documents in ROOT_FILES and file reports or notes under docs/`,
        );
      }
      continue;
    }
    if (ROOT_DIRS.has(head) || reportedDirs.has(head)) continue;
    reportedDirs.add(head);
    errors.push(
      `repo: ${head}/ is an unapproved top-level directory; nest new material under docs/ or an existing area, then allowlist it deliberately`,
    );
  }
}

function workflowFiles(root) {
  const dir = join(root, '.github/workflows');
  if (!existsSync(dir)) return [];
    return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => join(dir, name));
}

function workflowJobBlock(text, id) {
  const start = new RegExp(`^  ${id}:[ \\t]*$`, 'm').exec(text);
  if (!start) return '';
  const rest = text.slice(start.index + start[0].length).replace(/^\n/u, '');
  const next = /^  [a-z][a-z0-9-]*:[ \t]*$/m.exec(rest);
  return rest.slice(0, next?.index ?? rest.length);
}

function workflowTriggers(text, event) {
  const inline = /^on:[ \t]*([^#\n]*)/m.exec(text)?.[1] ?? '';
  if (new RegExp(`(?:^|[\\s,\\[{])${event}\\b`).test(inline)) return true;
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^on:[ \t]*$/u.test(line));
  if (start < 0) return false;
  const block = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line && !/^\s/u.test(line)) break;
    block.push(line);
  }
  return new RegExp(`^  ${event}:[ \\t]*$`, 'm').test(block.join('\n'));
}

// The unified build is the one workflow that writes to the repository: it
// creates the draft Release and uploads assets (CORP-DSH-PLAN-026 §4.0). Every
// other workflow stays read-only; the single exception is the recovery workflow
// that may re-run an existing release run after GitHub cancelled a job it never
// assigned a hosted runner to. The write grant is admitted only under the
// conditions below, each of which removes one way the grant could be misused.
export const RELEASE_BUNDLE_WORKFLOW = '.github/workflows/release-bundle.yml';
export const RELEASE_RUNNER_RECOVERY_WORKFLOW = '.github/workflows/release-runner-recovery.yml';
const RELEASE_TRIGGERS = ['push:', "tags: ['v*']", 'workflow_dispatch:'];
const SECRET_REFERENCE = /\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/gu;
// A whole line that is one `NAME: ${{ secrets.SECRET }}` mapping and nothing else.
const SECRET_MAPPING = /^\s*([A-Za-z_][A-Za-z0-9_]*):\s*\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}\s*$/u;
const VARIABLE_REFERENCE = /\bvars\.([A-Za-z0-9_]+)/gu;

// The release configuration reaches a terminal as configuration and credential references,
// never as the document. The document is in exactly one variable at build time, the name of
// the Secret the staging step maps, so that read is what no run-time source may make. That
// no run-time source imports the declaration or the module which reads the document is
// guarded by a test of the same sources.
const RUNTIME_SOURCE = /^(?:packages|services)\/[^/]+\/src\/(?:[^/]+\/)*[^/]+\.(?:mjs|js|ts|go)$/u;
const VENDORED_DIRECTORY = /\/(?:node_modules|lib|pulsar-sdk)\//u;
export const RELEASE_CONFIG_READ = new RegExp(String.raw`(?:process\.env(?:\.|\[\s*['"])|os\.(?:Getenv|LookupEnv)\(\s*['"])${RELEASE_CONFIG_SECRET}\b`, 'u');

const indentOf = (line) => line.length - line.trimStart().length;
const isComment = (line) => line.trim().startsWith('#');
const keyOf = (text) => /^([A-Za-z_][A-Za-z0-9_-]*):/u.exec(text)?.[1] ?? text;

/** Non-comment lines that belong to the block opened at `index`: every following line indented deeper than it. */
function nestedLines(lines, index) {
  const base = indentOf(lines[index]);
  const nested = [];
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    const line = lines[cursor];
    if (line.trim() === '' || isComment(line)) continue;
    if (indentOf(line) <= base) break;
    nested.push(line);
  }
  return nested;
}

/** The direct children of the block opened at `index`: one level in, keys only. */
function directChildren(lines, index) {
  const base = indentOf(lines[index]);
  const children = [];
  let childIndent;
  for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
    const line = lines[cursor];
    if (line.trim() === '' || isComment(line)) continue;
    const indent = indentOf(line);
    if (indent <= base) break;
    if (childIndent === undefined) childIndent = indent;
    if (indent === childIndent) children.push({ line: line.trim(), index: cursor });
  }
  return children;
}

/**
 * What may start a write-privileged run. `workflow_dispatch` may carry inputs (a
 * rebuild needs the private build number); nothing else may be added, because any
 * further trigger widens which commits can reach the write grant.
 */
function releaseTriggerProblems(lines, index, label) {
  const problems = [];
  const children = directChildren(lines, index);
  const keys = children.map((child) => keyOf(child.line));
  if (keys.length !== 2 || !keys.includes('push') || !keys.includes('workflow_dispatch')) {
    return [`${label} may only trigger on push of v* tags and workflow_dispatch`];
  }
  const push = children[keys.indexOf('push')];
  const pushed = directChildren(lines, push.index).map((child) => child.line);
  if (pushed.join(' ') !== "tags: ['v*']") problems.push(`${label} may only trigger on push of v* tags and workflow_dispatch`);
  const dispatch = children[keys.indexOf('workflow_dispatch')];
  const extra = directChildren(lines, dispatch.index).filter((child) => keyOf(child.line) !== 'inputs');
  if (extra.length > 0) problems.push(`${label} may only trigger on push of v* tags and workflow_dispatch`);
  return problems;
}

/** The keys of the step that owns `index`, up to a `run:` block: script text is not configuration. */
function stepKeys(lines, index) {
  const start = indentOf(lines[index]);
  let open = index;
  if (!/^\s*-/u.test(lines[index])) {
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      if (lines[cursor].trim() !== '' && indentOf(lines[cursor]) < start) {
        open = cursor;
        break;
      }
    }
  }
  const base = indentOf(lines[open]);
  const keys = [];
  for (let cursor = open + 1; cursor < lines.length; cursor += 1) {
    const line = lines[cursor];
    if (line.trim() === '' || isComment(line)) continue;
    if (indentOf(line) <= base) break;
    keys.push(line.trim());
    if (/^run:/u.test(line.trim())) break;
  }
  return keys;
}

/** The lines of the step that owns `index`, from its opening list item, script text included. */
function stepLines(lines, index) {
  let open = index;
  for (let cursor = index; cursor >= 0; cursor -= 1) {
    if (/^\s*-\s/u.test(lines[cursor])) {
      open = cursor;
      break;
    }
  }
  const base = indentOf(lines[open]);
  const text = [];
  for (let cursor = open; cursor < lines.length; cursor += 1) {
    if (cursor > open && lines[cursor].trim() !== '' && indentOf(lines[cursor]) <= base) break;
    text.push(lines[cursor]);
  }
  return text;
}

/** Keys enclosing the line at `index`, nearest first, each the last line above that is indented less. */
function ancestorsOf(lines, index) {
  const keys = [];
  let base = indentOf(lines[index]);
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const line = lines[cursor];
    if (line.trim() === '' || isComment(line) || indentOf(line) >= base) continue;
    keys.push(keyOf(line.trim().replace(/^-\s*/u, '')));
    base = indentOf(line);
  }
  return keys;
}

export function checkReleaseBundleWorkflow(lines) {
  const problems = [];
  const label = RELEASE_BUNDLE_WORKFLOW.slice(RELEASE_BUNDLE_WORKFLOW.lastIndexOf('/') + 1);

  // Only a pushed v* tag or a human dispatch may start a write-privileged run:
  // a PR or branch trigger would let any pushed commit reach the grant.
  const triggerBlock = lines.findIndex((line) => /^on:\s*$/u.test(line));
  if (triggerBlock === -1) {
    problems.push(`${label} must declare an on: trigger block`);
  } else {
    problems.push(...releaseTriggerProblems(lines, triggerBlock, label));
  }

  // The grant is the single top-level entry. A job-level block would re-scope
  // it per job, and one more entry would widen what the token can write.
  if (lines.some((line) => /^\s+permissions:\s*$/u.test(line))) {
    problems.push(`${label} must not declare job-level permissions; the top-level contents: write is its only grant`);
  }
  const permissionBlock = lines.findIndex((line) => /^permissions:\s*$/u.test(line));
  if (permissionBlock === -1) {
    problems.push(`${label} must declare top-level permissions`);
  } else {
    const entries = nestedLines(lines, permissionBlock).map((line) => line.trim());
    if (entries.length !== 1 || entries[0] !== 'contents: write') {
      problems.push(`${label} top-level permissions must be exactly one entry: contents: write`);
    }
  }

  // A checkout that keeps the token in the git config hands the write grant to
  // every later step, including the ones that only build.
  for (const [index, line] of lines.entries()) {
    if (!/^\s*(?:-\s*)?uses:\s*actions\/checkout@/u.test(line)) continue;
    if (!stepKeys(lines, index).includes('persist-credentials: false')) {
      problems.push(`${label} checkout at line ${index + 1} must set persist-credentials: false`);
    }
  }

  // The configuration reaches the workflow as one Secret, the release configuration
  // document: mapped under `env:` by the step that stages it, and nowhere else. Expanded
  // anywhere else it lands in the script text, the command line or the logs. No variable
  // carries configuration: a variable is plain text, in the settings and in the log.
  const stageCommand = `scripts/env-contract.mjs stage`;
  const buildCommand = 'scripts/build-employee-package.mjs';
  let staged = 0;
  let stageLine = -1;
  let stagedFile;
  for (const [index, line] of lines.entries()) {
    // A comment is documentation: it may quote a mapping or an expression without
    // mapping or reading anything.
    if (isComment(line)) continue;
    for (const match of line.matchAll(VARIABLE_REFERENCE)) {
      problems.push(`${label} line ${index + 1} reads the variable ${match[1]}; configuration comes from the ${RELEASE_CONFIG_SECRET} Secret alone`);
    }
    const names = [...line.matchAll(SECRET_REFERENCE)];
    if (names.length === 0) continue;
    const mapping = SECRET_MAPPING.exec(line);
    if (mapping === null) {
      problems.push(`${label} line ${index + 1} expands a secret inline; map it through an env: entry instead`);
      continue;
    }
    const [, name, secret] = mapping;
    // The runner token is the one secret admitted under the name its tools read.
    if (secret === RELEASE_TOKEN_SECRET) continue;
    if (secret !== RELEASE_CONFIG_SECRET) {
      problems.push(`${label} line ${index + 1} maps ${secret}; the only configuration secret is ${RELEASE_CONFIG_SECRET}`);
      continue;
    }
    if (name !== secret) {
      problems.push(`${label} line ${index + 1} maps ${secret} as ${name}; an entry carries the key's own name`);
      continue;
    }
    staged += 1;
    stageLine = index;
    const ancestors = ancestorsOf(lines, index);
    if (ancestors[0] !== 'env' || ancestors.includes('run') || ancestors.includes('with')) {
      problems.push(`${label} line ${index + 1} must map the secret through an env: block`);
    }
    // The document is read by the staging step alone; the build gets the file it wrote.
    const step = stepLines(lines, index).filter((text) => !isComment(text)).join('\n');
    if (!step.includes(stageCommand)) {
      problems.push(`${label} line ${index + 1}: the step that maps ${RELEASE_CONFIG_SECRET} must run ${stageCommand}`);
    }
    if (step.includes(buildCommand)) {
      problems.push(`${label} line ${index + 1}: the build must not run in the step that maps ${RELEASE_CONFIG_SECRET}`);
    }
    if (/(?:^|\s)--build-config(?==|\s|$)/u.test(step)) {
      problems.push(`${label} line ${index + 1}: the staging step must not pass retired --build-config`);
    }
    // The file the staging step writes, as its own command names it.
    stagedFile = /--output\s+("?)([^"\s]+)\1/u.exec(step)?.[2];
  }
  if (staged !== 1) problems.push(`${label} must map the ${RELEASE_CONFIG_SECRET} Secret exactly once`);
  // The build reads the staged document: the document is the one entry beside the one Secret,
  // and the build script takes no other source.
  const build = lines.findIndex((line) => !isComment(line) && line.includes(buildCommand));
  if (build === -1) {
    problems.push(`${label} does not run ${buildCommand}`);
  } else {
    const step = stepLines(lines, build).filter((text) => !isComment(text)).join('\n');
    const jobOf = (index) => {
      const ancestors = ancestorsOf(lines, index);
      const at = ancestors.indexOf('steps');
      return at === -1 ? undefined : ancestors[at + 1];
    };
    const buildJob = jobOf(build);
    const inTheBuildJob = (index) => buildJob !== undefined && jobOf(index) === buildJob;
    if (stageLine !== -1) {
      if (!inTheBuildJob(stageLine)) {
        problems.push(`${label} line ${stageLine + 1}: the staging step must run in the same job as ${buildCommand}`);
      } else if (stageLine > build) {
        problems.push(`${label} line ${stageLine + 1}: the staging step must come before ${buildCommand}`);
      }
    }
    const buildConfig = /(?:^|\s)--config-json(?:\s+("?)([^"\s\\]+)\1)?/u.exec(step);
    if (buildConfig === null || buildConfig[2] === undefined) {
      problems.push(`${label} line ${build + 1}: the build must read the staged document with --config-json`);
    } else if (stagedFile !== undefined && buildConfig[2] !== stagedFile) {
      problems.push(`${label} line ${build + 1}: the build must read the same staged document (${stagedFile}) that stage wrote, not ${buildConfig[2]}`);
    }
    for (const match of step.matchAll(/(?:^|\s)(--config|--config-from-env|--build-config|--license|--companions-npm-registry)(?==|\s|$)/gu)) {
      problems.push(`${label} line ${build + 1}: the build must not pass retired ${match[1]}`);
    }
    // The staged file holds every value of the configuration, so it does not outlive its read:
    // the build removes it the moment it has read it, and the job removes it once more after
    // the build, whatever the outcome, for a run that stopped before the build got that far.
    // The step is looked for in the build's job alone: another job runs on another runner.
    // A flag of its own, with nothing after it but the end of the line or a continuation.
    if (!/^\s*--remove-config-json\s*\\?$/mu.test(step)) {
      problems.push(`${label} line ${build + 1}: the build must remove the staged document once it has read it, with --remove-config-json`);
    }
    const removesStaged = stagedFile === undefined ? /^$/u
      : new RegExp(`\\brm\\s+(?:-[A-Za-z]+\\s+)*["']?${stagedFile.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?![\\w.-])`, 'u');
    const cleanup = lines.findIndex((line, index) => inTheBuildJob(index)
      && /^\s*if:\s*always\(\)\s*$/u.test(line)
      && removesStaged.test(stepLines(lines, index).filter((text) => !isComment(text)).join('\n')));
    if (cleanup === -1) {
      problems.push(`${label} must remove the staged document again after the build, in a step that runs whatever the outcome: if: always() and rm -f of the staged file`);
    } else if (cleanup < build) {
      problems.push(`${label} line ${cleanup + 1}: the step that removes the staged document again comes after the build`);
    }
  }
  return problems;
}

export function checkReleaseRunnerRecoveryWorkflow(lines) {
  const problems = [];
  const label = RELEASE_RUNNER_RECOVERY_WORKFLOW.slice(RELEASE_RUNNER_RECOVERY_WORKFLOW.lastIndexOf('/') + 1);
  const text = lines.join('\n');

  if (lines.some((line) => /^\s+permissions:\s*$/u.test(line))) {
    problems.push(`${label} must not declare job-level permissions`);
  }
  const permissionBlock = lines.findIndex((line) => /^permissions:\s*$/u.test(line));
  if (permissionBlock === -1) {
    problems.push(`${label} must declare top-level permissions`);
  } else {
    const entries = nestedLines(lines, permissionBlock).map((line) => line.trim()).sort();
    const expected = ['actions: write', 'checks: read', 'contents: read'];
    if (JSON.stringify(entries) !== JSON.stringify(expected)) {
      problems.push(`${label} top-level permissions must be exactly actions: write, checks: read and contents: read`);
    }
  }

  const triggerBlock = lines.findIndex((line) => /^on:\s*$/u.test(line));
  if (triggerBlock === -1) {
    problems.push(`${label} must declare an on: trigger block`);
  } else {
    const triggers = directChildren(lines, triggerBlock);
    if (triggers.length !== 1 || keyOf(triggers[0].line) !== 'workflow_run') {
      problems.push(`${label} may only trigger on workflow_run`);
    } else {
      const spec = directChildren(lines, triggers[0].index).map((child) => child.line.trim());
      if (JSON.stringify(spec) !== JSON.stringify(['workflows: [release-bundle]', 'types: [completed]'])) {
        problems.push(`${label} workflow_run must listen only for completed release-bundle runs`);
      }
    }
  }

  for (const [index, line] of lines.entries()) {
    if (!/^\s*(?:-\s*)?uses:\s*actions\/checkout@/u.test(line)) continue;
    if (!stepKeys(lines, index).includes('persist-credentials: false')) {
      problems.push(`${label} checkout at line ${index + 1} must set persist-credentials: false`);
    }
  }

  if (/\$\{\{\s*secrets\./u.test(text)) problems.push(`${label} must not read repository secrets`);
  for (const [pattern, description] of [
    [/github\.event\.workflow_run\.head_repository\.full_name == github\.repository/u, 'a same-repository workflow_run guard'],
    [/startsWith\(github\.event\.workflow_run\.head_branch, 'v'\)/u, 'a v* source-name guard'],
    [/github\.event\.workflow_run\.path == '\.github\/workflows\/release-bundle\.yml'/u, 'a release-bundle path guard'],
    [/github\.event\.workflow_run\.conclusion != 'success'/u, 'a non-success conclusion guard'],
    [/github\.ref == format\('refs\/heads\/\{0\}', github\.event\.repository\.default_branch\)/u, 'a default-branch guard'],
  ]) {
    if (!pattern.test(text)) problems.push(`${label} must contain ${description}`);
  }
  return problems;
}

export function checkRepo(root) {
  const errors = [];
  const counts = { required: 0, packages: 0, services: 0, workflows: 0, tracked: 0 };

  for (const path of REQUIRED) {
    counts.required += 1;
    if (!existsSync(join(root, path))) errors.push(`repo: missing ${path}`);
  }

  const pkgPath = join(root, 'package.json');
  if (existsSync(pkgPath)) {
    let pkg = null;
    try {
      pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch (error) {
      errors.push(`repo: package.json is not valid JSON (${error.message})`);
    }
    if (pkg) {
      if (pkg.private !== true) errors.push('repo: package.json must set "private": true');
      if (!/^pnpm@\d+\.\d+\.\d+$/.test(String(pkg.packageManager ?? ''))) {
        errors.push('repo: package.json must pin packageManager to an exact pnpm version');
      }
      if (!pkg.engines?.node) errors.push('repo: package.json must declare engines.node');
      if (!pkg.scripts?.check) errors.push('repo: package.json must define a check script');
      if (pkg.workspaces) errors.push('repo: list workspaces in pnpm-workspace.yaml, not package.json');
      errors.push(...forgeDependencyErrors('bundle: root', pkg, { source: true }));
    }
  }

  const workspace = join(root, 'pnpm-workspace.yaml');
  if (existsSync(workspace)) {
    const text = readFileSync(workspace, 'utf8');
    for (const pattern of ['packages/*', 'services/*']) {
      if (!text.includes(pattern)) errors.push(`repo: pnpm-workspace.yaml is missing ${pattern}`);
    }
  }

  const nodeVersion = join(root, '.node-version');
  if (existsSync(nodeVersion) && !/^\d+\.\d+\.\d+\s*$/.test(readFileSync(nodeVersion, 'utf8'))) {
    errors.push('repo: .node-version must contain one exact version');
  }

  for (const group of ['packages', 'services']) {
    const dir = join(root, group);
    if (!existsSync(dir)) continue;
    const entries = readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
    for (const entry of entries) {
      const base = join(dir, entry.name);
      const readme = join(base, 'README.md');
      counts[group] += 1;
      if (!existsSync(readme)) {
        errors.push(`repo: ${group}/${entry.name} has no README.md`);
        continue;
      }
      const text = readFileSync(readme, 'utf8');
      if (!/状态：(规划|可用)/.test(text)) {
        errors.push(`repo: ${group}/${entry.name}/README.md must declare 状态：规划 or 状态：可用`);
      }
      const manifest = join(base, 'package.json');
      if (existsSync(manifest)) {
        let meta = null;
        try {
          meta = JSON.parse(readFileSync(manifest, 'utf8'));
        } catch (error) {
          errors.push(`repo: ${group}/${entry.name}/package.json is not valid JSON`);
        }
        if (meta) {
          if (!meta.engines?.dsh) errors.push(`repo: ${group}/${entry.name}/package.json must declare engines.dsh`);
          if (!meta.scripts?.test) errors.push(`repo: ${group}/${entry.name}/package.json must define a test script`);
          if (meta.private !== true) errors.push(`repo: ${group}/${entry.name}/package.json must set "private": true until publication is approved`);
          if (!/状态：可用/.test(text)) {
            errors.push(`repo: ${group}/${entry.name}/README.md must say 状态：可用 once a manifest exists`);
          }
        }
      } else if (/状态：可用/.test(text)) {
        errors.push(`repo: ${group}/${entry.name} claims 状态：可用 without package.json`);
      }
    }
  }

  const sensitiveAttestationWorkflow = '.github/workflows/sensitive-attestation.yml';
  const prBaseRevalidationWorkflow = '.github/workflows/pr-base-revalidation.yml';
  const pullRequestTargetWorkflows = new Set([sensitiveAttestationWorkflow, prBaseRevalidationWorkflow]);
  for (const file of workflowFiles(root)) {
    counts.workflows += 1;
    const name = posix(relative(root, file));
    const text = readFileSync(file, 'utf8');
    const triggersPullRequestTarget = workflowTriggers(text, 'pull_request_target');
    if (triggersPullRequestTarget && !pullRequestTargetWorkflows.has(name)) {
      errors.push(`repo: ${name} must not use pull_request_target`);
    }
    if (name === sensitiveAttestationWorkflow && triggersPullRequestTarget) {
      // This exception is intentionally narrow: base-only checkout, no PR code
      // checkout/execution, no secrets. The verifier reads git objects only.
      const checkoutUses = [...text.matchAll(/^\s*-?\s*uses:\s*actions\/checkout@/gm)].length;
      if (checkoutUses !== 1) errors.push(`repo: ${name} must use exactly one actions/checkout step`);
      const refs = [...text.matchAll(/^\s*ref:\s*(.+?)\s*$/gm)].map((match) => match[1]);
      const baseRef = /^\$\{\{\s*github\.event\.pull_request\.base\.sha\s*\}\}$/;
      if (refs.length !== 1 || !baseRef.test(refs[0])) {
        errors.push(`repo: ${name} must checkout only the pull_request base sha`);
      }
      // Permit the event SHA only as a fixed environment value for comparing
      // against the fetched object; never permit it as a checkout ref.
      const withoutExpectedSha = text.replace(/^\s*EXPECTED_HEAD_SHA:\s*\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\}\}\s*$/gm, '');
      if (/github\.head_ref|pull_request\.head\.(?:sha|ref)|refs\/pull\//.test(withoutExpectedSha)) {
        errors.push(`repo: ${name} must not reference the pull_request head`);
      }
      if (/git\s+(?:checkout|switch|worktree)\b/.test(text)) {
        errors.push(`repo: ${name} must not check out code at runtime`);
      }
      if (/secrets\./.test(text)) errors.push(`repo: ${name} must not read secrets`);
    }
    if (name === prBaseRevalidationWorkflow && triggersPullRequestTarget) {
      // This router may call the Checks API and one local reusable workflow,
      // but it must never check out or execute PR code in a privileged job.
      // The reusable workflow call is restricted to a read-only job token.
      const uses = [...text.matchAll(/^[ \t]*(?:-[ \t]*)?uses:[ \t]*([^\s#]+)/gm)].map((match) => match[1]);
      if (JSON.stringify(uses) !== JSON.stringify(['./.github/workflows/check.yml'])) {
        errors.push(`repo: ${name} must call exactly the local check.yml reusable workflow and no external action`);
      }
      const verifyJob = workflowJobBlock(text, 'verify-exact-base');
      if (!/^    uses:\s*\.\/\.github\/workflows\/check\.yml\s*$/m.test(verifyJob)) {
        errors.push(`repo: ${name} must keep the reusable workflow call in verify-exact-base`);
      }
      const verifyPermissionBlock = /^    permissions:\s*\n((?:      [a-z-]+:\s*(?:read|write)\s*\n)+)/m.exec(verifyJob);
      const verifyPermissions = verifyPermissionBlock
        ? verifyPermissionBlock[1].trimEnd().split('\n').map((line) => line.trim()).sort()
        : [];
      if (JSON.stringify(verifyPermissions) !== JSON.stringify(['contents: read', 'pull-requests: read'])) {
        errors.push(`repo: ${name} must run PR code with only contents: read and pull-requests: read`);
      }
      if (/git\s+(?:checkout|switch|worktree)\b/.test(text)) {
        errors.push(`repo: ${name} must not check out code at runtime`);
      }
      if (/secrets\./.test(text)) errors.push(`repo: ${name} must not read secrets`);
      if (!/github\.event\.changes\.base\s*!=\s*null/.test(text)) {
        errors.push(`repo: ${name} must only act when pull_request.base changed`);
      }
      if (!/^on:\s*\n  pull_request_target:\s*\n    types:\s*\[edited\]\s*$/m.test(text)) {
        errors.push(`repo: ${name} must listen only to pull_request_target edited events`);
      }
      const permissionBlock = /^permissions:\s*\n((?:  [a-z-]+:\s*(?:read|write)\s*\n)+)/m.exec(text);
      const permissions = permissionBlock
        ? permissionBlock[1].trimEnd().split('\n').map((line) => line.trim()).sort()
        : [];
      const expectedPermissions = [
        'checks: write',
        'contents: read',
        'pull-requests: read',
      ];
      if (JSON.stringify(permissions) !== JSON.stringify(expectedPermissions)) {
        errors.push(`repo: ${name} must grant exactly checks: write, contents: read and pull-requests: read`);
      }
    }
    if (name === RELEASE_BUNDLE_WORKFLOW) {
      errors.push(...checkReleaseBundleWorkflow(text.replace(/\r$/gm, '').split('\n')));
    } else {
      if (!/^permissions:\s*$/m.test(text) || !/^\s+contents:\s*read\s*$/m.test(text)) {
        errors.push(`repo: ${name} must declare permissions with contents: read`);
      }
      if (/^\s+contents:\s*write\s*$/m.test(text)) {
        errors.push(`repo: ${name} must not declare contents: write; only ${RELEASE_BUNDLE_WORKFLOW} may`);
      }
    }
    if (name === RELEASE_RUNNER_RECOVERY_WORKFLOW) {
      errors.push(...checkReleaseRunnerRecoveryWorkflow(text.replace(/\r$/gm, '').split('\n')));
    } else if (/^\s+actions:\s*write\s*$/m.test(text)) {
      errors.push(`repo: ${name} must not declare actions: write; only ${RELEASE_RUNNER_RECOVERY_WORKFLOW} may`);
    }
    for (const match of text.matchAll(/^[ \t]*(?:-[ \t]*)?uses:[ \t]*([^\r\n]*)$/gm)) {
      const reference = match[1].replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');
      if (reference.startsWith('./')) continue;
      if (reference.startsWith('docker://')) {
        if (!/^docker:\/\/[^@\s]+@sha256:[0-9a-f]{64}$/.test(reference)) {
          errors.push(`repo: ${name} Docker image ${reference} is not pinned to a full sha256 digest`);
        }
      } else if (!/@[0-9a-f]{40}$/.test(reference)) {
        errors.push(`repo: ${name} action ${reference} is not pinned to a full commit SHA`);
      }
    }
  }

  const tracked = listTracked(root);
  counts.tracked = tracked.length;
  checkRootSurface(root, tracked, errors);
  for (const path of tracked) {
    if (path.startsWith('node_modules/') || path.includes('/node_modules/')) {
      errors.push(`repo: tracked dependency directory ${path}`);
    }
    const full = join(root, path);
    if (!existsSync(full) || !statSync(full).isFile()) continue;
    const size = statSync(full).size;
    if (size > 5 * 1024 * 1024) errors.push(`repo: ${path} exceeds 5 MiB`);
    const checkBrand = BRAND_SCOPE.test(path)
      && BRAND_TEXT_EXTENSIONS.test(path)
      && !BRAND_SKIP.test(path)
      && !/\.(?:test|case)\./iu.test(path);
    const checkText = TEXT_EXTENSIONS.test(path);
    if (!checkText && !checkBrand) continue;
    const text = readFileSync(full, 'utf8');
    if (checkText && /^services\/[^/]+\/package\.json$/u.test(path)) {
      try {
        const svcPkg = JSON.parse(text);
        errors.push(...forgeDependencyErrors(`bundle: ${path.replace(/\/package\.json$/u, '')}`, svcPkg, { source: true }));
      } catch {
        // Invalid JSON is reported by the services/*/package.json check above.
      }
    }
    if (checkText && RUNTIME_SOURCE.test(path) && !VENDORED_DIRECTORY.test(path) && RELEASE_CONFIG_READ.test(text)) {
      errors.push(`repo: ${path} reads the release configuration document at run time; only the build tools read it`);
    }
    text.split('\n').forEach((line, index) => {
      if (line.includes(ALLOW_MARKER)) return;
      if (checkText) {
        if (HOST_PATH.test(line)) {
          errors.push(`repo: ${path}:${index + 1} contains a host-specific absolute path`);
        }
        for (const [pattern, label] of SECRETS) {
          if (pattern.test(line)) {
            errors.push(`repo: ${path}:${index + 1} contains a possible ${label} (value not printed)`);
          }
        }
      }
      if (checkBrand) {
        const brandHits = findForbiddenBrandTerms(line);
        if (brandHits.length > 0) {
          errors.push(`repo: ${path}:${index + 1} contains forbidden brand term(s): ${[...new Set(brandHits)].join(', ')}`);
        }
      }
    });
  }

  checkBundleClosure(root, errors);

  const assets = join(root, 'docs/assets');
  if (existsSync(assets)) {
    for (const name of readdirSync(assets).filter((file) => file.endsWith('.html'))) {
      const full = join(assets, name);
      const text = readFileSync(full, 'utf8');
      const label = `docs/assets/${name}`;
      if (/\/Users\/|\/home\//.test(text)) errors.push(`repo: ${label} embeds a host-specific path`);
      if (/<script[^>]+\ssrc=/i.test(text)) errors.push(`repo: ${label} must stay self-contained (no external script)`);
      for (const match of text.matchAll(/href="([^"]+)"/g)) {
        const href = match[1];
        if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) continue;
        if (!existsSync(resolve(dirname(full), href.split('#')[0]))) {
          errors.push(`repo: ${label} link ${href} does not resolve`);
        }
      }
    }
  }

  const ignore = join(root, '.gitignore');
  if (existsSync(ignore)) {
    const text = readFileSync(ignore, 'utf8');
    for (const entry of ['node_modules/', 'coverage/', '.DS_Store']) {
      if (!text.includes(entry)) errors.push(`repo: .gitignore should cover ${entry}`);
    }
  }

  return { errors, counts };
}
