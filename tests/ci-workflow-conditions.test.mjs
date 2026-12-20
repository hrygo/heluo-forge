import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
const macosWorkflow = readFileSync(new URL('../.github/workflows/check-macos.yml', import.meta.url), 'utf8');
const kylinWorkflow = readFileSync(new URL('../.github/workflows/check-kylin.yml', import.meta.url), 'utf8');

test('ordinary PRs and main pushes do not start the optional Mac workflow', () => {
  assert.match(macosWorkflow, /^on:\n  workflow_dispatch:\n  pull_request:\n    types: \[labeled\]\n/mu);
  const mac = jobsOf(macosWorkflow).get('check-macos-15-arm64');
  assert.equal(field(mac, 'runs-on'), 'macos-15');
  assert.deepEqual(dependencies(mac), []);
  const condition = resolveIf(macosWorkflow, mac);
  const pullRequest = { event: 'pull_request', action: 'labeled', label: 'ci:macos', repository: 'owner/repo', headRepo: 'owner/repo' };
  for (const [input, expected] of [
    [pullRequest, true],
    [{ ...pullRequest, event: 'workflow_dispatch' }, true],
    [{ ...pullRequest, event: 'push' }, false],
    [{ ...pullRequest, event: 'merge_group' }, false],
    [{ ...pullRequest, action: 'synchronize' }, false],
    [{ ...pullRequest, action: 'unlabeled' }, false],
    [{ ...pullRequest, label: 'other' }, false],
    [{ ...pullRequest, headRepo: 'fork/repo' }, false],
  ]) assert.equal(expressionValue(condition, input), expected, JSON.stringify(input));
  const macSteps = stepBlocks(stepsOf(macosWorkflow, mac));
  const compatibility = macSteps.find((step) => stepField(step, 'id') === 'compatibility');
  assert.equal(stepField(compatibility, 'continue-on-error'), 'true');
  assert.ok(Number(stepField(compatibility, 'timeout-minutes')) < Number(field(mac, 'timeout-minutes')));
  assert.match(mac, /ref: \$\{\{ github\.sha \}\}/u);
  assert.match(mac, /steps\.compatibility\.outcome/u);
});

test('changelog policy denial fails the classify job before the routing guard', () => {
  const job = jobsOf(workflow).get('classify-and-route');
  const steps = stepBlocks(stepsOf(workflow, job));
  const policy = steps.find((step) => stepField(step, 'id') === 'changelog_policy');
  assert.ok(policy);
  assert.equal(stepField(policy, 'continue-on-error'), undefined);
  const script = bashScript(policy);
  assert.ok(script);
  assert.match(script, /GITHUB_STEP_SUMMARY[\s\S]*echo 'ok=false' >> "\$GITHUB_OUTPUT"[\s\S]*exit 1/u);
  const routingIndex = steps.findIndex((step) => step.startsWith('      - name: Validate routing decisions\n'));
  assert.ok(routingIndex > steps.indexOf(policy));
});

test('the required Ubuntu summary fails closed unless exactly the chosen lane passes', { skip: process.platform === 'win32' }, () => {
  const jobs = jobsOf(workflow);
  const verify = jobs.get('require-verification-result');
  assert.equal(field(verify, 'name'), 'require selected documentation or test lane to pass (ubuntu-x64)');
  const fullLanes = ['run-unit-tests-shard-1', 'run-static-and-tests-shard-2'];
  assert.deepEqual(dependencies(verify).sort(), ['classify-and-route', 'check-docs-and-repo', ...fullLanes].sort());
  const steps = stepBlocks(stepsOf(workflow, verify));
  for (const testSuite of ['docs', 'full']) {
    for (const id of ['check-docs-and-repo', ...fullLanes]) {
      assert.deepEqual(dependencies(jobs.get(id)), ['classify-and-route']);
      const condition = resolveIf(workflow, jobs.get(id));
      assert.equal(runsAfterNeeds(condition, { testSuite, result: 'success' }), testSuite === 'docs' ? id === 'check-docs-and-repo' : fullLanes.includes(id));
      assert.equal(runsAfterNeeds(condition, { testSuite, result: 'success', changelogPolicyOk: 'false' }), false);
      assert.equal(runsAfterNeeds(condition, { testSuite, result: 'failure' }), false);
    }
  }
  const alwaysReport = resolveIf(workflow, verify);
  assert.equal(runsAfterNeeds(alwaysReport, { result: 'failure', cancelled: false }), true);
  assert.equal(runsAfterNeeds(alwaysReport, { result: 'success', cancelled: true }), false);
  const docs = jobs.get('check-docs-and-repo');
  assert.doesNotMatch(docs, /pnpm install|npm exec/u);
  const docsCommands = bashScript(stepBlocks(stepsOf(workflow, docs)).find((step) => stepField(step, 'run') === '|'));
  assert.deepEqual(docsCommands.trim().split(/\s*\n\s*/u), [
    'node --run check:docs', 'node --run check:repo', 'node --run check:version',
    'node --run check:changelog', 'node scripts/check-skills.mjs', 'node --test tests/register-consistency.test.mjs',
  ]);
  const [first, second] = fullLanes.map((id) => jobs.get(id));
  assert.match(first, /run: node scripts\/run-unit-shard\.mjs --shard=1\/2/u);
  assert.match(second, /run: node scripts\/run-unit-shard\.mjs --shard=2\/2/u);
  assert.doesNotMatch(first, /check:static|pr-agent-coverage/u);
  assert.match(second, /run: node --run check:static/u);
  assert.match(second, /run: python3 -B tests\/pr-agent-coverage\.test\.py/u);
  const guard = steps.find((step) => step.startsWith('      - name: Require the selected verification lane\n'));
  assert.ok(unconditionalStep(guard));
  const script = bashScript(guard);
  assert.ok(script);
  for (const [classification, suite, docs, shard1, shard2, expected] of [
    ['success', 'docs', 'success', 'skipped', 'skipped', 0],
    ['success', 'full', 'skipped', 'success', 'success', 0],
    ['success', 'docs', 'failure', 'skipped', 'skipped', 1],
    ['success', 'docs', 'skipped', 'skipped', 'skipped', 1],
    ['success', 'full', 'skipped', 'success', 'failure', 1],
    ['success', 'full', 'success', 'success', 'success', 1],
    ['success', 'full', 'skipped', 'cancelled', 'success', 1],
    ['success', 'full', 'skipped', 'success', 'cancelled', 1],
    ['success', 'full', 'skipped', 'success', 'skipped', 1],
    ['success', 'full', 'skipped', 'success', '', 1],
    ['success', 'DOCS', 'success', 'skipped', 'skipped', 1],
    ['success', '', 'success', 'skipped', 'skipped', 1],
    ['failure', 'docs', 'success', 'skipped', 'skipped', 1],
  ]) {
    const result = spawnSync('bash', ['-c', script], {
      env: { ...process.env, CLASSIFICATION_RESULT: classification, CHANGELOG_POLICY_OK: 'true', TEST_SUITE: suite, DOCS_RESULT: docs, SHARD_1_RESULT: shard1, SHARD_2_RESULT: shard2 },
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.status, expected, [classification, suite, docs, shard1, shard2, result.stderr].join('/'));
  }
  for (const policyOk of ['false', '']) {
    const result = spawnSync('bash', ['-c', script], {
      env: { ...process.env, CLASSIFICATION_RESULT: 'success', CHANGELOG_POLICY_OK: policyOk, TEST_SUITE: 'docs', DOCS_RESULT: 'skipped', SHARD_1_RESULT: 'skipped', SHARD_2_RESULT: 'skipped' },
      encoding: 'utf8',
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, `changelogPolicyOk=${policyOk}`);
  }
});

test('native jobs run the selected platform suites and reuse the Windows IAM runner for optional Git checks', () => {
  const jobs = jobsOf(workflow);
  for (const [id, suite] of [
    ['verify-linux-x64-platform-and-bundle', 'linux-x64'], ['verify-linux-arm64-platform-and-cli', 'linux-arm64'],
    ['test-windows-x64-credentials', 'windows-x64-credentials'], ['test-windows-x64-iam', 'windows-x64-iam'],
  ]) {
    const steps = stepBlocks(stepsOf(workflow, jobs.get(id)));
    const selected = steps.find((step) => stepField(step, 'run') === `node scripts/run-ci-platform.mjs --suite ${suite}`);
    assert.ok(selected && unconditionalStep(selected), id);
  }
  for (const id of ['verify-linux-arm64-platform-and-cli', 'test-windows-x64-iam']) {
    const steps = stepBlocks(stepsOf(workflow, jobs.get(id)));
    const registration = steps.find((step) => stepField(step, 'run') === 'node --test tests/iam-cli-registration.test.mjs');
    assert.ok(registration && unconditionalStep(registration), id);
  }
  const iam = stepBlocks(stepsOf(workflow, jobs.get('test-windows-x64-iam')));
  const windowsGit = iam.find((step) => stepField(step, 'run') === 'node scripts/run-ci-platform.mjs --suite windows-git');
  assert.equal(stepField(windowsGit, 'continue-on-error'), 'true');
  assert.match(stepField(windowsGit, 'if') ?? '', /needs\.classify-and-route\.outputs\.run_windows_git/u);
  for (const id of ['native-win32-arm64', 'native-linux-x64-next', 'sensitive-scan']) assert.equal(jobs.has(id), false);
});

test('native conditions keep three required context names and skip same-repo non-platform diffs before runner allocation', () => {
  const jobs = jobsOf(workflow);
  for (const [id, name] of [
    ['verify-linux-x64-platform-and-bundle', 'run Linux x64 platform, CLI launcher, enterprise bundle install, and DSH host checks (ubuntu-24.04)'],
    ['verify-linux-arm64-platform-and-cli', 'run Linux arm64 SQLite, credential, and CLI installation checks (ubuntu-24.04-arm)'],
    ['require-windows-x64-results', 'require Windows x64 SQLite, credential, and IAM test results (ubuntu-x64)'],
  ]) {
    assert.equal(field(jobs.get(id), 'name'), name);
    const condition = resolveIf(workflow, jobs.get(id));
    const sameRepo = { event: 'pull_request', repository: 'owner/repo', headRepo: 'owner/repo', result: 'success', output: 'true', cancelled: false };
    assert.equal(runsAfterNeeds(condition, sameRepo), true, id);
    assert.equal(runsAfterNeeds(condition, { ...sameRepo, output: 'false' }), false, id);
    assert.equal(runsAfterNeeds(condition, { ...sameRepo, changelogPolicyOk: 'false' }), false, id);
    assert.equal(runsAfterNeeds(condition, { ...sameRepo, output: 'false', result: 'failure' }), true, id);
    assert.equal(runsAfterNeeds(condition, { ...sameRepo, headRepo: 'fork/repo', result: 'failure' }), false, id);
    assert.equal(runsAfterNeeds(condition, { ...sameRepo, cancelled: true }), false, id);
  }
  const aggregate = jobs.get('require-windows-x64-results');
  assert.deepEqual(dependencies(aggregate), ['classify-and-route', 'test-windows-x64-credentials', 'test-windows-x64-iam']);
  assert.match(aggregate, /run: test "\$CREDENTIALS_RESULT" = success && test "\$IAM_RESULT" = success/u);
});

test('openKylin accepts only manual requests on the selected architecture', () => {
  const events = kylinWorkflow.split('on:\n')[1].split('\npermissions:')[0];
  assert.deepEqual(events.match(/^  [\w-]+:/gmu), ['  workflow_dispatch:']);
  assert.equal(jobsOf(kylinWorkflow).size, 2);
  for (const architecture of ['x64', 'arm64']) {
    const id = `check-openkylin-${architecture}`;
    const job = jobsOf(kylinWorkflow).get(id);
    assert.equal(field(job, 'runs-on'), architecture === 'x64' ? 'ubuntu-24.04' : 'ubuntu-24.04-arm');
    assert.match(job, /image: openkylin\/openkylin@sha256:[0-9a-f]{64}\b/u);
    assert.match(job, new RegExp(`run: node scripts/run-ci-platform.mjs --suite openkylin-${architecture}`, 'u'));
    assert.equal(expressionValue(resolveIf(kylinWorkflow, job), { architecture }), true);
    assert.equal(expressionValue(resolveIf(kylinWorkflow, job), { architecture: 'other' }), false);
  }
});

test('Windows ARM64 is unsupported: no workflow is dedicated to it or runs on it', () => {
  const directory = new URL('../.github/workflows/', import.meta.url);
  const windowsArm64 = /windows-\S*arm|\bWindows\b[^\n]*\bARM64\b|\bARM64\b[^\n]*\bWindows\b/iu;
  const definitions = readdirSync(directory).filter((name) => /\.ya?ml$/u.test(name))
    .map((name) => [name, readFileSync(new URL(name, directory), 'utf8')]);
  assert.ok(definitions.length > 1);
  for (const [name, definition] of definitions) {
    assert.equal(windowsArm64.test(name), false, name);
    for (const [index, line] of definition.split('\n').entries()) {
      if (/^\s*runs-on:/u.test(line)) assert.equal(windowsArm64.test(line), false, `${name}:${index + 1}`);
    }
  }
});

test('v* tags, main, merge groups, manual runs and base revalidation select full coverage', () => {
  assert.match(workflow, /^  push:\n    branches: \[main\]\n    tags: \['v\*'\]/mu);
  assert.match(workflow, /^  pull_request:\n(?:    #[^\n]*\n)*    types: \[opened, synchronize, reopened\]/mu);
  assert.match(workflow, /^  merge_group:\n    types: \[checks_requested\]/mu);
  assert.match(workflow, /^  workflow_dispatch:/mu);
  const changes = jobsOf(workflow).get('classify-and-route');
  const full = stepBlocks(stepsOf(workflow, changes)).find((step) => stepField(step, 'id') === 'full');
  for (const event of ['push', 'merge_group', 'workflow_dispatch', 'pull_request', 'pull_request_target']) {
    assert.equal(expressionValue(expressionBody(stepField(full, 'if')), { event }), !['pull_request', 'pull_request_target'].includes(event));
  }
  for (const output of ['test_suite=full', 'run_platforms=true', 'run_dsh_host_probe=true', 'run_windows_git=true', 'changelog_policy_ok=true']) {
    assert.ok(bashScript(full).includes(`echo '${output}' >> "$GITHUB_OUTPUT"`));
  }
  const revalidate = stepBlocks(stepsOf(workflow, changes)).find((step) => stepField(step, 'id') === 'revalidate');
  assert.ok(revalidate, 'base revalidation must select full routing without claiming a manual changelog pass');
  for (const [event, input, expected] of [
    ['pull_request_target', true, true],
    ['pull_request_target', false, false],
    ['pull_request', true, false],
    ['push', true, false],
  ]) {
    assert.equal(expressionValue(expressionBody(stepField(revalidate, 'if')), { event, revalidateBase: input }), expected);
  }
  for (const output of ['test_suite=full', 'run_platforms=true', 'run_dsh_host_probe=true', 'run_windows_git=true']) {
    assert.ok(bashScript(revalidate).includes(`echo '${output}' >> "$GITHUB_OUTPUT"`));
  }
  assert.doesNotMatch(bashScript(revalidate), /changelog_policy_ok=true/u);
});

// Only the workflow's job-level mappings are needed here. Do not interpret
// nested keys, shell scripts or comments as jobs or YAML aliases.
function jobsOf(source) {
  const offset = source.search(/^jobs:[ \t]*$/mu);
  if (offset < 0) return new Map();
  const text = source.slice(offset);
  const headers = [...text.matchAll(/^  ([a-z][a-z0-9-]*):(?:[ \t]+&[\w-]+)?[ \t]*$/gmu)];
  return new Map(headers.map((header, index) => [
    header[1],
    text.slice(header.index, headers[index + 1]?.index ?? text.length),
  ]));
}

function field(job, key) {
  return new RegExp(`^    ${key}:[ \\t]*([^\\r\\n]*)$`, 'mu').exec(job ?? '')?.[1].trim();
}

function stepField(step, key) {
  return new RegExp(`^ {8}${key}:[ \\t]*([^\\r\\n]*)$`, 'mu').exec(step ?? '')?.[1].trim();
}

function expressionBody(value) {
  const condition = (value ?? '').trim();
  return condition.startsWith('${{') && condition.endsWith('}}') ? condition.slice(3, -2).trim() : condition;
}

function dependencies(job) {
  const needs = field(job, 'needs') ?? '';
  return needs.replace(/[\[\]'" ]/gu, '').split(',').filter(Boolean);
}

function needsChanges(job) {
  return dependencies(job).includes('classify-and-route');
}

function resolveIf(source, job) {
  let condition = field(job, 'if') ?? '';
  if (condition.startsWith('*')) {
    const anchor = condition.slice(1);
    if (!/^[\w-]+$/u.test(anchor)) throw new Error('invalid condition alias');
    const definitions = [...source.matchAll(new RegExp(`^    if:[ \\t]*&${anchor}[ \\t]+([^\\r\\n]+)$`, 'gmu'))];
    if (definitions.length !== 1) throw new Error('condition alias is missing or ambiguous');
    condition = definitions[0][1].trim();
  }
  condition = condition.replace(/^&[\w-]+[ \t]+/u, '').trim();
  return expressionBody(condition);
}

function stepsOf(source, job) {
  const steps = field(job, 'steps');
  if (steps === undefined) return '';
  if (!steps.startsWith('*')) return job.slice(job.search(/^    steps:/mu));
  const anchor = steps.slice(1);
  if (!/^[\w-]+$/u.test(anchor)) return '';
  const definitions = [...jobsOf(source).values()].filter((candidate) => field(candidate, 'steps') === `&${anchor}`);
  return definitions.length === 1 ? definitions[0].slice(definitions[0].search(/^    steps:/mu)) : '';
}

function stepBlocks(steps) {
  const matches = [...steps.matchAll(/^      - (?:name|id):[^\r\n]*$/gmu)];
  return matches.map((match, index) => steps.slice(match.index, matches[index + 1]?.index ?? steps.length));
}

function unconditionalStep(step) {
  return stepField(step, 'if') === undefined && stepField(step, 'continue-on-error') === undefined;
}

function bashScript(step) {
  return /^ {8}run:[ \t]*\|[ \t]*\n((?: {10}[^\n]*\n|[ \t]*\n)*)/mu.exec(step)?.[1];
}

// Evaluate the small expression subset used by job conditions. Parsing rather
// than eval keeps the source as data, and makes each scenario test the actual
// Boolean expression, including its parentheses and operators.
function expressionValue(expression, scenario, { caseInsensitive = true } = {}) {
  const tokens = [];
  let remaining = expression.trim();
  while (remaining) {
    const space = /^\s+/u.exec(remaining);
    if (space) { remaining = remaining.slice(space[0].length); continue; }
    const token = /^(?:&&|\|\||!=|==|[!()]|'(?:''|[^'])*'|"[^"]*"|[A-Za-z_][A-Za-z0-9_-]*(?:\.[A-Za-z_][A-Za-z0-9_-]*)*)/u.exec(remaining);
    if (!token) throw new Error(`unsupported expression near ${remaining.slice(0, 30)}`);
    tokens.push(token[0]);
    remaining = remaining.slice(token[0].length);
  }
  let at = 0;
  const take = (token) => tokens[at] === token && (++at > 0);
  function primary() {
    if (take('!')) return !Boolean(primary());
    if (take('(')) {
      const value = or();
      if (!take(')')) throw new Error('missing closing parenthesis');
      return value;
    }
    const token = tokens[at++];
    if (token === undefined) throw new Error('missing expression operand');
    if (token.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (token.startsWith('"')) return token.slice(1, -1);
    if (token === 'true') return true;
    if (token === 'false') return false;
    if (token === 'needs.classify-and-route.result') return scenario.result;
    if (token === 'needs.classify-and-route.outputs.run_platforms') return scenario.output;
    if (token === 'needs.classify-and-route.outputs.test_suite') return scenario.testSuite;
    if (token === 'needs.classify-and-route.outputs.changelog_policy_ok') return scenario.changelogPolicyOk ?? 'true';
    if (token === 'needs.classify-and-route.outputs.run_windows_git') return scenario.windowsGit;
    if (token === 'inputs.architecture') return scenario.architecture;
    if (token === 'needs.classify-and-route.outputs.run_dsh_host_probe') return scenario.hostProbe;
    if (token === 'inputs.revalidate_base') return scenario.revalidateBase;
    if (token === 'github.event_name') return scenario.event;
    if (token === 'github.event.action') return scenario.action;
    if (token === 'github.event.label.name') return scenario.label;
    if (token === 'github.repository') return scenario.repository;
    if (token === 'github.event.pull_request.head.repo.full_name') return scenario.headRepo;
    if (['cancelled', 'always', 'success', 'failure'].includes(token)) {
      if (!take('(') || !take(')')) throw new Error(`invalid status function ${token}`);
      if (token === 'cancelled') return scenario.cancelled;
      if (token === 'always') return true;
      if (token === 'success') return scenario.result === 'success';
      return scenario.result === 'failure';
    }
    throw new Error(`unsupported expression operand ${token}`);
  }
  function equality() {
    let value = primary();
    const equal = (left, right) => caseInsensitive && typeof left === 'string' && typeof right === 'string'
      ? left.toLowerCase() === right.toLowerCase()
      : left === right;
    if (take('==')) value = equal(value, primary());
    else if (take('!=')) value = !equal(value, primary());
    return value;
  }
  function and() {
    let value = equality();
    while (take('&&')) { const right = equality(); value = Boolean(value) && Boolean(right); }
    return value;
  }
  function or() {
    let value = and();
    while (take('||')) { const right = and(); value = Boolean(value) || Boolean(right); }
    return value;
  }
  const value = or();
  if (at !== tokens.length) throw new Error(`unexpected expression token ${tokens[at]}`);
  return Boolean(value);
}

function runsAfterNeeds(condition, scenario) {
  // GitHub implicitly adds success() when there is no status function.
  if (!/\b(?:always|cancelled|success|failure)\s*\(/u.test(condition) && scenario.result !== 'success') return false;
  return expressionValue(condition, scenario);
}

// Pull requests are accepted only from branches inside this repository: the review,
// re-sign and forced-replay flow assumes a branch that branch protection and the
// commit hooks control. The condition must keep same-repository pull requests and
// every non-PR event on the normal path.
function forkGuardProblems(steps) {
  // Step names share the line with the list dash, so match the block prefix.
  const step = steps.find((candidate) => candidate.startsWith('      - name: Reject fork pull requests\n'));
  if (!step) return ['verify: missing fork pull request rejection'];
  const errors = [];
  if (stepField(step, 'continue-on-error') !== undefined) errors.push('verify: fork rejection must not tolerate failure');
  const checkout = steps.findIndex((candidate) => stepField(candidate, 'uses')?.startsWith('actions/checkout@'));
  const index = steps.indexOf(step);
  if (index !== 0 || checkout < 0 || index >= checkout) {
    errors.push('verify: fork rejection must precede the checkout');
  }
  const script = /^ {8}run:[ \t]*\|[ \t]*\n((?: {10}[^\n]*\n|[ \t]*\n)*)/mu.exec(step)?.[1] ?? '';
  const lines = script.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  if (lines.at(-1) !== 'exit 1' || !lines.slice(0, -1).every((line) => /^(?:echo|printf)\b/u.test(line))) {
    errors.push('verify: fork rejection must explain the reason and exit 1');
  }
  if (!/CONTRIBUTING\.md#/u.test(script)) errors.push('verify: fork rejection must point at the contribution guide');
  try {
    const condition = expressionBody(stepField(step, 'if'));
    const scenarios = [
      ['pull_request', 'other/fork', true],
      // A deleted or moved fork head has no repo, and must stay on the rejection side.
      ['pull_request', undefined, true],
      ['pull_request', 'owner/repo', false],
      ['pull_request_target', 'other/fork', true, true],
      ['pull_request_target', 'owner/repo', false, true],
      ['pull_request_target', 'other/fork', false, false],
      ['push', undefined, false],
      ['merge_group', undefined, false],
      ['workflow_dispatch', undefined, false],
    ];
    for (const [event, headRepo, expected, revalidateBase = false] of scenarios) {
      const actual = expressionValue(condition, { event, headRepo, repository: 'owner/repo', result: 'success', output: 'true', cancelled: false, revalidateBase });
      if (actual !== expected) errors.push(`verify: fork rejection is wrong for ${event}/${headRepo ?? '(no head)'}`);
    }
  } catch (error) { errors.push(`verify: cannot interpret the fork rejection condition: ${error.message}`); }
  return errors;
}

export function replaceJob(source, id, transform) {
  const job = jobsOf(source).get(id);
  assert.ok(job, `mutation requires job ${id}`);
  const changed = transform(job);
  assert.notEqual(changed, job, `mutation did not change job ${id}`);
  // A string replacement interprets $&, $' and $` sequences inside workflow
  // shell scripts. Use a function so the mutated job is inserted literally.
  return source.replace(job, () => changed);
}

test('the required Linux x64 check runs the locked DSH host probe only when needed', () => {
  const jobs = jobsOf(workflow);
  const changes = jobs.get('classify-and-route');
  const output = '$' + '{{ steps.classify.outputs.run_dsh_host_probe || steps.revalidate.outputs.run_dsh_host_probe || steps.full.outputs.run_dsh_host_probe }}';
  assert.ok(changes.includes('      run_dsh_host_probe: ' + output));
  assert.match(changes, /run_dsh_host_probe=true/u);

  const linux = jobs.get('verify-linux-x64-platform-and-bundle');
  assert.ok(needsChanges(linux));
  const linuxSteps = stepBlocks(stepsOf(workflow, linux));
  const isProbe = (step) => step.startsWith('      - name: Run the locked DSH host probe\n');
  const probe = linuxSteps.find(isProbe);
  const link = linuxSteps.find((step) => stepField(step, 'run') === 'node scripts/link-workspace.mjs');
  assert.ok(probe && link && linuxSteps.indexOf(link) < linuxSteps.indexOf(probe));
  assert.equal(stepField(probe, 'continue-on-error'), undefined);
  assert.match(probe, /dsh_version=\$\(node .*readDshVersion\(\)/u);
  assert.match(probe, /"@deepseek-ai\/dsh@\$dsh_version"/u);
  assert.match(probe, /runtime-lock\.json"\)\.pnpm\.version/u);
  assert.match(probe, /actual_pnpm=\$\([^\n]+ pnpm --version\)/u);
  assert.match(probe, /\[ "pnpm@\$actual_pnpm" != "\$pnpm_spec" \]/u);
  assert.match(probe, /actual_version=\$\([^\n]*"\$dsh_bin" --version\)/u);
  assert.match(probe, /\n {10}if \[ "\$actual_version" != "\$dsh_version" \]; then\n[^\n]+\n {12}exit 1\n {10}fi\n/u);
  assert.match(probe, /DSH_BIN="\$dsh_bin".* node --test tests\/host-probe\.test\.mjs tests\/forge-enterprise-host\.test\.mjs tests\/forge-egm-host\.test\.mjs/u);

  for (const [job, definition] of jobs) {
    for (const step of stepBlocks(stepsOf(workflow, definition)).filter(isProbe)) {
      for (const [result, hostProbe, required] of [
        ['success', 'true', true],
        ['success', 'false', false],
        ['success', '', true],
        ['failure', 'false', true],
      ]) {
        const actual = expressionValue(expressionBody(stepField(step, 'if')), { job, result, hostProbe });
        assert.equal(actual, job === 'verify-linux-x64-platform-and-bundle' && required, [job, result, hostProbe].join('/'));
      }
    }
  }
});

test('the required Linux x64 probe fails when the test cannot query DSH after preflight', { skip: process.platform === 'win32' }, (t) => {
  const steps = stepBlocks(stepsOf(workflow, jobsOf(workflow).get('verify-linux-x64-platform-and-bundle')));
  const script = bashScript(steps.find((step) => step.startsWith('      - name: Run the locked DSH host probe\n')));
  assert.ok(script, 'the probe must have a shell entry point');
  const fixture = mkdtempSync(join(tmpdir(), 'ci-dsh-host-probe-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  writeFileSync(join(fixture, 'npm'), `#!/bin/bash
set -euo pipefail
mkdir -p "$3/node_modules/.bin"
cp "$(dirname "$0")/dsh-fixture" "$3/node_modules/.bin/dsh"
cp "$(dirname "$0")/pnpm-fixture" "$3/node_modules/.bin/pnpm"
`, { mode: 0o755 });
  writeFileSync(join(fixture, 'pnpm-fixture'), `#!/bin/bash
set -euo pipefail
[[ "$*" == --version ]]
node -p 'require("./services/forge-desktop/runtime-lock.json").pnpm.version'
`, { mode: 0o755 });
  writeFileSync(join(fixture, 'dsh-fixture'), `#!/bin/bash
set -euo pipefail
[[ "$*" == --version ]]
marker="$(dirname "$0")/version-checked"
if [[ -e "$marker" ]]; then
  exit 37
fi
touch "$marker"
cat .dsh-version
`, { mode: 0o755 });
  const run = spawnSync('bash', ['-c', script], {
    cwd: new URL('../', import.meta.url),
    env: { PATH: [fixture, dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter), RUNNER_TEMP: fixture },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.ifError(run.error);
  const output = `${run.stdout}${run.stderr}`;
  assert.equal(run.status, 1, output);
  assert.match(output, /dsh --version failed \(exit 37\)/u);
});

test('verify rejects a pull request whose head is another repository', () => {
  const steps = stepBlocks(stepsOf(workflow, jobsOf(workflow).get('classify-and-route')));
  const step = steps.find((candidate) => candidate.startsWith('      - name: Reject fork pull requests\n'));
  assert.ok(step, 'verify must reject fork pull requests');
  assert.deepEqual(forkGuardProblems(steps), []);

  // Removing the step would accept a head outside the repository's branch surface.
  const removed = replaceJob(workflow, 'classify-and-route', (job) => job.replace(step, ''));
  assert.match(forkGuardProblems(stepBlocks(stepsOf(removed, jobsOf(removed).get('classify-and-route')))).join('\n'), /verify: missing fork pull request rejection/u);

  // Comparing against anything but the repository name would also reject same-repository PRs.
  const widened = replaceJob(workflow, 'classify-and-route', (job) => job.replace(
    'github.event.pull_request.head.repo.full_name != github.repository',
    "github.event.pull_request.head.repo.full_name != ''",
  ));
  assert.match(forkGuardProblems(stepBlocks(stepsOf(widened, jobsOf(widened).get('classify-and-route')))).join('\n'), /verify: fork rejection is wrong for pull_request\/owner\/repo/u);

  // continue-on-error would turn the rejection into a passing required check.
  const tolerated = replaceJob(workflow, 'classify-and-route', (job) => job.replace(
    '      - name: Reject fork pull requests\n',
    '      - name: Reject fork pull requests\n        continue-on-error: true\n',
  ));
  assert.match(forkGuardProblems(stepBlocks(stepsOf(tolerated, jobsOf(tolerated).get('classify-and-route')))).join('\n'), /verify: fork rejection must not tolerate failure/u);

  const late = replaceJob(workflow, 'classify-and-route', (job) => job.replace(step, '').replace(
    '      - name: Classify changed paths\n',
    step + '      - name: Classify changed paths\n',
  ));
  assert.match(forkGuardProblems(stepBlocks(stepsOf(late, jobsOf(late).get('classify-and-route')))).join('\n'), /verify: fork rejection must precede the checkout/u);
});

test('repository checks do not depend on macOS runner availability', () => {
  for (const [id, job] of jobsOf(workflow)) {
    assert.doesNotMatch(field(job, 'runs-on') ?? '', /^macos-/u, `${id} must run in the optional workflow`);
    assert.notEqual(field(job, 'uses'), './.github/workflows/check-macos.yml', 'macOS compatibility must be isolated from repository checks');
  }
});

test('check.yml omits pull_request.edited while sensitive-attestation.yml still enforces PR body edits', () => {
  const checkEvents = workflow.split('on:\n')[1].split('\npermissions:')[0].replace(/^\s*#.*$/gmu, '');
  assert.doesNotMatch(checkEvents, /\bedited\b/u);
  const sensitiveWorkflow = readFileSync(new URL('../.github/workflows/sensitive-attestation.yml', import.meta.url), 'utf8');
  const sensitiveEvents = sensitiveWorkflow.split('on:\n')[1].split('\npermissions:')[0];
  assert.match(sensitiveEvents, /types: \[[^\]]*\bedited\b[^\]]*\]/u);
});

test('all workflow jobs use unique explicit display names, verb-prefixed IDs, and valid needs references', () => {
  const directory = new URL('../.github/workflows/', import.meta.url);
  const files = readdirSync(directory).filter((name) => /\.ya?ml$/u.test(name)).sort();
  const verbPrefix = /^(?:attach|auto-approve|build|check|classify|finalize|invalidate|publish|rehearse|require|run|signal|sync|test|validate|verify)-/u;
  const globalNames = new Map();
  assert.ok(files.length > 0);
  for (const file of files) {
    const jobs = jobsOf(readFileSync(new URL(file, directory), 'utf8'));
    assert.ok(jobs.size > 0, `${file} must declare at least one job`);
    for (const [id, definition] of jobs) {
      assert.match(id, verbPrefix, `${file}: job ID ${id} must follow verb-object naming`);
      const displayName = field(definition, 'name');
      assert.ok(displayName && displayName.length > 0, `${file}: job ${id} must declare a non-empty name`);
      assert.equal(globalNames.has(displayName), false, `${file}:${id} duplicates display name already used by ${globalNames.get(displayName)}`);
      globalNames.set(displayName, `${file}:${id}`);
      for (const dependency of dependencies(definition)) {
        assert.ok(jobs.has(dependency), `${file}: job ${id} depends on unknown job ${dependency}`);
      }
    }
  }
});
