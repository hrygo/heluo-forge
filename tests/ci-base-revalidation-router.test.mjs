import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';

const checkWorkflow = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
const router = readFileSync(new URL('../.github/workflows/pr-base-revalidation.yml', import.meta.url), 'utf8');
const attestation = readFileSync(new URL('../.github/workflows/sensitive-attestation.yml', import.meta.url), 'utf8');
const classifier = readFileSync(new URL('../scripts/ci-classify-changes.mjs', import.meta.url), 'utf8');

const requiredCheckContexts = [
  'require selected documentation or test lane to pass (ubuntu-x64)',
  'run Linux x64 platform, CLI launcher, enterprise bundle install, and DSH host checks (ubuntu-24.04)',
  'run Linux arm64 SQLite, credential, and CLI installation checks (ubuntu-24.04-arm)',
  'require Windows x64 SQLite, credential, and IAM test results (ubuntu-x64)',
];

function jobBlock(source, id) {
  const start = new RegExp(`^  ${id}:[ \\t]*$`, 'm').exec(source);
  assert.ok(start, `missing job ${id}`);
  const rest = source.slice(start.index + start[0].length).replace(/^\n/u, '');
  const next = /^  [a-z][a-z0-9-]*:[ \t]*$/m.exec(rest);
  return rest.slice(0, next?.index ?? rest.length);
}

function permissionSet(block, indent) {
  const prefix = ' '.repeat(indent);
  const match = new RegExp(`^${prefix}permissions:\\s*$\n((?:${prefix}  [a-z-]+:\\s*(?:read|write)\\s*\n)+)`, 'm').exec(block);
  return match?.[1].trimEnd().split('\n').map((line) => line.trim()).sort();
}

function stepScript(source, name) {
  const marker = `      - name: ${name}\n`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `missing step ${name}`);
  const rest = source.slice(start + marker.length);
  const next = rest.search(/^      - name:/mu);
  const block = rest.slice(0, next < 0 ? rest.length : next);
  const match = /^        run: \|[ \t]*\n((?:          [^\n]*\n|\n)*)/mu.exec(block);
  assert.ok(match, `missing shell script for ${name}`);
  return match[1].replace(/^          /gmu, '');
}

const shellQuote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
const canRunShellMock = process.platform !== 'win32' && spawnSync('jq', ['--version']).status === 0;

function shellFixture(t, mode) {
  const root = mkdtempSync(join(tmpdir(), 'ci-base-revalidation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, 'gh.log');
  const count = join(root, 'post-count');
  const output = join(root, 'github-output');
  writeFileSync(log, '');
  writeFileSync(count, '0');
  writeFileSync(output, '');
  const gh = join(root, 'gh');
  writeFileSync(gh, `#!/usr/bin/env bash
set -u
args="$*"
printf '%s\n' "$args" >> ${shellQuote(log)}
case "$args" in
  *"pulls/42"*"--jq"*)
    printf 'open\\t0123456789012345678901234567890123456789\\tabcdefabcdefabcdefabcdefabcdefabcdefabcd\\towner/repo\\towner/repo\\n'
    ;;
  *"--method POST"*)
    n=$(cat ${shellQuote(count)})
    n=$((n + 1))
    printf '%s' "$n" > ${shellQuote(count)}
    if [ "$n" = "${mode.failPostAt ?? ''}" ]; then exit 1; fi
    printf '%s\n' "$((100 + n))"
    ;;
  *"commits/"*"check-runs?check_name=sensitive-attestation-verify"*)
    printf '999\\t%s\\tcompleted\\t%s\\n' "${mode.attestationStartedAt ?? '2099-01-01T00:00:00Z'}" "${mode.attestationConclusion ?? 'success'}"
    ;;
  *"--method PATCH"*)
    ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(root, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: [root, process.env.PATH].filter(Boolean).join(delimiter),
    GITHUB_REPOSITORY: 'owner/repo',
    GITHUB_RUN_ID: '77',
    GITHUB_RUN_ATTEMPT: '1',
    PR_NUMBER: '42',
    HEAD_SHA: '0123456789012345678901234567890123456789',
    BASE_SHA: 'abcdefabcdefabcdefabcdefabcdefabcdefabcd',
    HEAD_REPOSITORY: 'owner/repo',
    BASE_REPOSITORY: 'owner/repo',
    PR_STATE: 'open',
    EVENT_UPDATED_AT: '2000-01-01T00:00:00Z',
    GITHUB_OUTPUT: output,
    GITHUB_STEP_SUMMARY: join(root, 'summary'),
  };
  return { root, log, output, env };
}

function runShell(script, env) {
  return spawnSync('bash', ['-c', script], { env, encoding: 'utf8', timeout: 10_000 });
}

function outputValues(path) {
  return Object.fromEntries(readFileSync(path, 'utf8').trim().split('\n').map((line) => {
    const separator = line.indexOf('=');
    return [line.slice(0, separator), line.slice(separator + 1)];
  }));
}

test('router stays trusted, serialized per PR, and delegates only to local read-only check.yml', () => {
  assert.match(router, /^on:\n  pull_request_target:\n    types: \[edited\]$/mu);
  assert.doesNotMatch(router, /^\s*pull_request:/mu);
  assert.match(router, /cancel-in-progress: false/u);
  assert.match(router, /group: \$\{\{ github\.event\.changes\.base != null && format\('pr-base-revalidation-\{0\}', github\.event\.pull_request\.number\) \|\| format\('pr-base-revalidation-noop-\{0\}-\{1\}', github\.event\.pull_request\.number, github\.run_id\) \}\}/u);
  assert.match(router, /if: \$\{\{ github\.event\.changes\.base != null \}\}/u);
  assert.doesNotMatch(router, /secrets\./u);
  assert.doesNotMatch(router, /^  actions:/mu);
  assert.doesNotMatch(router, /actions\/checkout@/u);
  assert.doesNotMatch(router, /git\s+(?:checkout|switch|worktree)\b/u);
  assert.deepEqual(permissionSet(router, 0), ['checks: write', 'contents: read', 'pull-requests: read']);

  const uses = [...router.matchAll(/^[ \t]*(?:-[ \t]*)?uses:[ \t]*([^\s#]+)/gmu)].map((match) => match[1]);
  assert.deepEqual(uses, ['./.github/workflows/check.yml']);
  const verify = jobBlock(router, 'verify-exact-base');
  assert.match(verify, /^    uses: \.\/\.github\/workflows\/check\.yml$/mu);
  assert.match(verify, /^    with:\n      revalidate_base: true$/mu);
  assert.deepEqual(permissionSet(verify, 4), ['contents: read', 'pull-requests: read']);
});

test('router blocks all five required contexts before verification and fails closed on dispatch gap', () => {
  for (const context of requiredCheckContexts) {
    assert.ok(checkWorkflow.includes(`name: ${context}`), `check.yml is missing required context ${context}`);
    assert.ok(router.includes(`'${context}'`), `router is missing required context ${context}`);
  }
  assert.match(attestation, /^    name: sensitive-attestation-verify$/mu);
  assert.match(router, /gh api --method POST "repos\/\$GITHUB_REPOSITORY\/check-runs"/u);
  assert.match(router, /-f status=in_progress/u);
  assert.match(router, /-f head_sha="\$HEAD_SHA"/u);
  assert.match(router, /gh api --method PATCH "repos\/\$GITHUB_REPOSITORY\/check-runs\/\$id"/u);
  assert.match(router, /-f conclusion=failure/u);
  assert.match(router, /trap fail_created_checks ERR/u);
  assert.match(router, /created_ids\+=\("\$id"\)/u);
  assert.match(router, /attestation_id=\$\(create_pending_check 'sensitive-attestation-verify' attestation\)/u);
  assert.match(router, /echo "verification_run_ids=\$verification_json" >> "\$GITHUB_OUTPUT"/u);
  assert.match(router, /echo "attestation_run_id=\$attestation_id" >> "\$GITHUB_OUTPUT"/u);
});

test('check.yml is reusable for base revalidation without label or edited triggers', () => {
  const prTypes = checkWorkflow.match(/pull_request:\n(?:[ \t]+#.*\n)*[ \t]+types:\s*\[([^\]]+)\]/u)?.[1];
  assert.equal(prTypes, 'opened, synchronize, reopened');
  assert.doesNotMatch(checkWorkflow, /\b(?:labeled|unlabeled)\b/u);
  assert.match(checkWorkflow, /^  workflow_dispatch:\n    inputs:\n      force_full_dsh:/mu);
  assert.match(checkWorkflow, /^  workflow_call:\n    inputs:\n      revalidate_base:/mu);
  assert.match(checkWorkflow, /revalidate_base:[\s\S]*?type: boolean/u);
  assert.match(checkWorkflow, /use workflow_dispatch with force_full_dsh=true to force L2|workflow_dispatch recorded force_full_dsh/u);
  assert.doesNotMatch(classifier, /ci:full-dsh|hasFullDshLabel/u);
  assert.match(attestation, /pull_request_target:[\s\S]*?types: \[[^\]]*edited[^\]]*\]/u);
});

test('base revalidation checks out the exact merge and verifies SHA, parents, metadata and changelog policy', () => {
  assert.match(checkWorkflow, /github\.event_name == 'pull_request_target' && inputs\.revalidate_base == true/u);
  assert.match(checkWorkflow, /format\('refs\/pull\/\{0\}\/merge', github\.event\.pull_request\.number\)/u);
  assert.match(checkWorkflow, /GH_TOKEN: \$\{\{ github\.token \}\}/u);
  assert.match(checkWorkflow, /EXPECTED_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/u);
  assert.match(checkWorkflow, /EXPECTED_BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/u);
  assert.match(checkWorkflow, /REVALIDATE_BASE: \$\{\{ inputs\.revalidate_base \}\}/u);
  assert.match(checkWorkflow, /if \[ "\$GITHUB_SHA" != "\$EXPECTED_BASE_SHA" \]/u);
  assert.match(checkWorkflow, /mapfile -t parents < <\(git rev-list --parents -n 1 HEAD\)/u);
  assert.match(checkWorkflow, /\$\{parents\[1\]\}" != "\$EXPECTED_BASE_SHA"/u);
  assert.match(checkWorkflow, /\$\{parents\[2\]\}" != "\$EXPECTED_HEAD_SHA"/u);
  assert.match(checkWorkflow, /gh api "repos\/\$GITHUB_REPOSITORY\/pulls\/\$PR_NUMBER"/u);
  assert.match(checkWorkflow, /api_repo" != "\$GITHUB_REPOSITORY"/u);
  assert.match(checkWorkflow, /Select full verification for a revalidated PR base/u);
  assert.match(checkWorkflow, /id: changelog_policy[\s\S]*?github\.event_name == 'pull_request_target' && inputs\.revalidate_base == true/u);
  assert.match(checkWorkflow, /ref: \$\{\{ needs\.classify-and-route\.outputs\.checkout_ref \|\| github\.sha \}\}/u);
  assert.match(checkWorkflow, /Restore DSH npm cache \(read-only\)[\s\S]*?github\.event_name == 'pull_request_target' && inputs\.revalidate_base == true/u);
  assert.match(checkWorkflow, /REVALIDATE_BASE: \$\{\{ github\.event_name == 'pull_request_target' && inputs\.revalidate_base == true \}\}/u);
  assert.match(checkWorkflow, /if \[ "\$\{REVALIDATE_BASE:-false\}" = "true" \]; then cache=off; fi/u);
});

test('finalizer waits for post-edit attestation, rechecks metadata and publishes exact check outcomes', () => {
  const finalize = jobBlock(router, 'finalize-base-revalidation');
  assert.match(finalize, /always\(\) && github\.event\.changes\.base != null/u);
  assert.match(finalize, /VERIFY_RESULT: \$\{\{ needs\.verify-exact-base\.result \}\}/u);
  assert.match(finalize, /VERIFICATION_IDS: \$\{\{ needs\.invalidate-previous-results\.outputs\.verification_run_ids \}\}/u);
  assert.match(finalize, /ATTESTATION_ID: \$\{\{ needs\.invalidate-previous-results\.outputs\.attestation_run_id \}\}/u);
  assert.match(finalize, /EVENT_UPDATED_AT:/u);
  assert.match(finalize, /commits\/\$HEAD_SHA\/check-runs\?check_name=sensitive-attestation-verify&filter=all/u);
  assert.match(finalize, /if \[ "\$id" = "\$ATTESTATION_ID" \]; then continue; fi/u);
  assert.ok(finalize.includes('select((.external_id // "") | startswith("pr-base-revalidation:") | not)'));
  assert.match(finalize, /if \[\[ "\$started" < "\$EVENT_UPDATED_AT" \]\]; then continue; fi/u);
  assert.match(finalize, /if \[ -z "\$latest_started" \] \|\| \[\[ "\$started" > "\$latest_started" \]\]; then/u);
  assert.match(finalize, /if \[ "\$latest_status" = "completed" \]; then/u);
  assert.match(finalize, /if \[ "\$latest_conclusion" = "success" \]; then/u);
  assert.match(finalize, /a base or head\n\s*# change during this window makes the whole result stale/u);
  assert.match(finalize, /if \[ "\$api_state" != "open" \] \|\| \[ "\$api_head" != "\$HEAD_SHA" \] \|\| \[ "\$api_base" != "\$BASE_SHA"/u);
  assert.match(finalize, /--method PATCH "repos\/\$GITHUB_REPOSITORY\/check-runs\/\$id"/u);
  assert.match(finalize, /--method PATCH "repos\/\$GITHUB_REPOSITORY\/check-runs\/\$ATTESTATION_ID"/u);
  assert.match(finalize, /conclusion="\$verification_conclusion"/u);
  assert.match(finalize, /conclusion="\$attestation_conclusion"/u);
  assert.match(finalize, /remaining pending contexts stay blocking/u);
});

test('attestation polling excludes synthetic base-revalidation check runs', { skip: !canRunShellMock }, () => {
  const finalize = jobBlock(router, 'finalize-base-revalidation');
  const query = finalize.split('\n').find((line) => line.includes('check_name=sensitive-attestation-verify'));
  assert.ok(query);
  const filter = /--jq '([^']+)'/u.exec(query)?.[1];
  assert.ok(filter);
  const result = spawnSync('jq', ['-r', filter], {
    encoding: 'utf8',
    input: JSON.stringify({
      check_runs: [
        {
          id: 1001,
          external_id: 'pr-base-revalidation:77:2:old:attestation',
          started_at: '2099-01-01T00:00:00Z',
          status: 'completed',
          conclusion: 'failure',
        },
        {
          id: 999,
          external_id: null,
          started_at: '2026-12-20T00:00:00Z',
          status: 'completed',
          conclusion: 'success',
        },
      ],
    }),
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '999\t2026-12-20T00:00:00Z\tcompleted\tsuccess\n');
});

test('router invalidation creates all five pending contexts and marks partial failures blocking', { skip: !canRunShellMock }, (t) => {
  const invalidate = stepScript(router, 'Block old required contexts on the exact PR head');

  const ok = shellFixture(t, {});
  const okRun = runShell(invalidate, ok.env);
  assert.equal(okRun.status, 0, `${okRun.stdout}${okRun.stderr}`);
  const values = outputValues(ok.output);
  const summaryStep = runShell(stepScript(router, 'Summarize blocked contexts'), ok.env);
  assert.equal(summaryStep.status, 0, `${summaryStep.stdout}${summaryStep.stderr}`);
  const expectedRange = 'on `' + ok.env.BASE_SHA.slice(0, 12) + '...' + ok.env.HEAD_SHA.slice(0, 12) + '` (base...head)';
  assert.ok(readFileSync(join(ok.root, 'summary'), 'utf8').includes(expectedRange));
  assert.deepEqual(JSON.parse(values.verification_run_ids), ['101', '102', '103', '104']);
  assert.equal(values.attestation_run_id, '105');
  const posts = readFileSync(ok.log, 'utf8').split('\n').filter((line) => line.includes('--method POST'));
  assert.equal(posts.length, 5);
  for (const context of [...requiredCheckContexts, 'sensitive-attestation-verify']) {
    assert.ok(posts.some((line) => line.includes(`-f name=${context}`)), context);
  }
  assert.ok(posts.every((line) => line.includes('-f status=in_progress') && line.includes(`-f head_sha=${ok.env.HEAD_SHA}`)));

  const partial = shellFixture(t, { failPostAt: '3' });
  const failed = runShell(invalidate, partial.env);
  assert.notEqual(failed.status, 0);
  const patches = readFileSync(partial.log, 'utf8').split('\n').filter((line) => line.includes('--method PATCH'));
  assert.equal(patches.length, 2);
  assert.ok(patches.every((line) => line.includes('-f conclusion=failure')));
});

test('router finalizer publishes success only for verification plus a fresh successful attestation', { skip: !canRunShellMock }, (t) => {
  const fixture = shellFixture(t, {});
  const blocked = runShell(stepScript(router, 'Block old required contexts on the exact PR head'), fixture.env);
  assert.equal(blocked.status, 0, `${blocked.stdout}${blocked.stderr}`);
  const values = outputValues(fixture.output);
  writeFileSync(fixture.output, '');
  writeFileSync(fixture.log, '');
  writeFileSync(join(fixture.root, 'summary'), '');
  const env = {
    ...fixture.env,
    VERIFY_RESULT: 'success',
    VERIFICATION_IDS: values.verification_run_ids,
    ATTESTATION_ID: values.attestation_run_id,
    EVENT_UPDATED_AT: values.event_updated_at,
  };
  const result = runShell(stepScript(router, 'Publish exact-base verification and attestation results'), env);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const expectedRange = 'on `' + fixture.env.BASE_SHA.slice(0, 12) + '...' + fixture.env.HEAD_SHA.slice(0, 12) + '` (base...head)';
  assert.ok(readFileSync(join(fixture.root, 'summary'), 'utf8').includes(expectedRange));
  const log = readFileSync(fixture.log, 'utf8');
  const patches = log.split('\n').filter((line) => line.includes('--method PATCH'));
  assert.equal(patches.length, 5);
  assert.ok(patches.every((line) => line.includes('-f conclusion=success')), patches.join('\n'));
  assert.match(log, /check_name=sensitive-attestation-verify/u);
});

test('router finalizer fails closed for stale attestation and failed verification runs', { skip: !canRunShellMock }, (t) => {
  for (const scenario of [
    { name: 'stale-attestation', mode: { attestationStartedAt: '1999-01-01T00:00:00Z' }, verify: 'success', queries: 24 },
    { name: 'verification-failure', mode: {}, verify: 'failure', queries: 0 },
  ]) {
    const fixture = shellFixture(t, scenario.mode);
    const blocked = runShell(stepScript(router, 'Block old required contexts on the exact PR head'), fixture.env);
    assert.equal(blocked.status, 0, scenario.name);
    const values = outputValues(fixture.output);
    writeFileSync(fixture.output, '');
    writeFileSync(fixture.log, '');
    const env = {
      ...fixture.env,
      VERIFY_RESULT: scenario.verify,
      VERIFICATION_IDS: values.verification_run_ids,
      ATTESTATION_ID: values.attestation_run_id,
      EVENT_UPDATED_AT: values.event_updated_at,
    };
    const result = runShell(stepScript(router, 'Publish exact-base verification and attestation results'), env);
    assert.equal(result.status, 0, `${scenario.name}: ${result.stdout}${result.stderr}`);
    const log = readFileSync(fixture.log, 'utf8');
    const patches = log.split('\n').filter((line) => line.includes('--method PATCH'));
    assert.equal(patches.length, 5, scenario.name);
    if (scenario.verify === 'failure') {
      assert.ok(patches.every((line) => line.includes('-f conclusion=failure')), scenario.name);
    } else {
      assert.equal(patches.filter((line) => line.includes('-f conclusion=success')).length, 4, scenario.name);
      assert.equal(patches.filter((line) => line.includes('-f conclusion=failure')).length, 1, scenario.name);
    }
    const queries = log.split('\n').filter((line) => line.includes('check_name=sensitive-attestation-verify'));
    assert.equal(queries.length, scenario.queries, scenario.name);
  }
});
