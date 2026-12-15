import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const workflow = await readFile(new URL('../.github/workflows/ocr-pr-review.yml', import.meta.url), 'utf8');
const helper = fileURLToPath(new URL('../.github/workflows/ocr-pr.mjs', import.meta.url));
const head = 'a'.repeat(40);
const marker = '<!-- ocr-pr-review -->';
const llm = { OCR_LLM_URL: 'https://llm.corp.example/api', OCR_LLM_TOKEN: 'fixture-token', OCR_LLM_MODEL: 'fixture-model' };

async function temporaryDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'forge-ocr-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function workflowScript(name) {
  const step = new RegExp(`- name: ${name}\\n(?:(?!\\n      - )[\\s\\S])*?\\n        run: (?:&[\\w-]+ )?\\|\\n((?: {10}[^\\n]*\\n)+)`, 'u').exec(workflow);
  assert.ok(step, name);
  return step[1].replace(/^ {10}/gmu, '');
}

test('OCR requires all three review settings before starting work', async (t) => {
  const output = join(await temporaryDirectory(t), 'output');
  const script = workflowScript('Check configuration');
  for (const missing of [undefined, ...Object.keys(llm)]) {
    const env = { PATH: process.env.PATH, GITHUB_OUTPUT: output, ...llm };
    if (missing) delete env[missing];
    await writeFile(output, '');
    await run('bash', ['-e', '-c', script], { env });
    assert.equal((await readFile(output, 'utf8')).includes('ready=true\n'), !missing, missing);
  }
});

test('only an explicit OCR label on a same-repository non-draft PR schedules review', () => {
  assert.match(workflow, /^on:\n  pull_request:\n    types: \[labeled\]\n\n/mu);
  const guard = /^  run-ocr-review:\n    name:[^\n]+\n    if: >-\n((?: {6}[^\n]+\n)+)/mu.exec(workflow)?.[1];
  assert.ok(guard);
  const eligible = [
    "github.event.label.name == 'ocr:review'",
    'github.event.pull_request.draft == false',
    'github.event.pull_request.head.repo.full_name == github.repository',
  ];
  assert.deepEqual(guard.trim().split(/\s+&&\s+/u), ["vars.OCR_ENABLED != 'false'", ...eligible]);
  const group = /^concurrency:\n(?:  #[^\n]+\n)*  group: >-\n((?: {4}[^\n]+\n)+)  cancel-in-progress: true$/mu.exec(workflow)?.[1];
  assert.ok(group);
  assert.equal(group.trim().replace(/\s+/gu, ' '),
    `ocr-pr-review-\${{ ${eligible.join(' && ')} && format('pr-{0}', github.event.pull_request.number) || format('run-{0}', github.run_id) }}`);
});

test('only the publish job gets write permission and both jobs run the helper from the PR base', () => {
  const [review, publish] = workflow.split(/^  publish-ocr-review:\s*$/mu);
  assert.doesNotMatch(review, /pull-requests:\s*write/u);
  assert.match(review, /if: steps\.current\.outputs\.ready == 'true'\s+uses: actions\/checkout@[a-f0-9]{40}/u);
  assert.match(review, /git show "\$OCR_BASE_SHA:\.github\/workflows\/ocr-pr\.mjs"/u);
  assert.match(publish, /pull-requests:\s*write/u);
  assert.match(publish, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/u);
  assert.doesNotMatch(publish, /secrets\.OCR_LLM_|npm install|pull_request\.head\.sha\s*\}\}\s*\n\s*persist-credentials:/u);
});

test('OCR checks live PR eligibility before checkout and again before publishing a report', async (t) => {
  const script = workflowScript('Check current PR');
  assert.match(workflow, /- name: Recheck current PR\n[^]*?run: \*check-current-pr/u);
  assert.match(workflow, /ready: \$\{\{ steps\.final\.outputs\.ready \}\}/u);
  assert.match(workflow, /- name: Upload OCR report\n\s+if: .*steps\.final\.outputs\.ready == 'true'/u);
  assert.match(workflow, /  publish-ocr-review:\n    name:[^\n]+\n    needs: run-ocr-review\n\s+if: .*needs\.run-ocr-review\.outputs\.ready == 'true'/u);
  const dir = await temporaryDirectory(t);
  const output = join(dir, 'output');
  await writeFile(join(dir, 'gh'), `#!/bin/bash -e
[[ "$1" == api && "$2" == repos/corp/example/pulls/42 ]]
[[ "$3" == --jq && "$4" == '[.state, .draft, .head.sha, .head.repo.full_name] | @tsv' ]]
printf '%s\\n' "$CURRENT_PR"
`, { mode: 0o700 });
  for (const [state, draft, sha, repo, eligible] of [
    ['open', 'false', head, 'corp/example', true],
    ['open', 'false', 'b'.repeat(40), 'corp/example', false],
    ['open', 'true', head, 'corp/example', false],
    ['open', 'false', head, 'fork/example', false],
    ['closed', 'false', head, 'corp/example', false],
  ]) {
    const current = [state, draft, sha, repo].join('\t');
    await writeFile(output, '');
    await run('bash', ['-e', '-c', script], { env: {
      PATH: `${dir}:${process.env.PATH}`,
      OCR_PR_NUMBER: '42', OCR_HEAD_SHA: head, GITHUB_REPOSITORY: 'corp/example',
      GITHUB_OUTPUT: output, CURRENT_PR: current,
    } });
    assert.equal(await readFile(output, 'utf8'), eligible ? 'ready=true\n' : '', current);
  }
});

test('OCR passes exclude globs with spaces as a single argument and previews omit review flags', async () => {
  const excludes = 'docs with spaces/**,**/*.golden.js';
  const args = async (mode, setting) => {
    const { stdout } = await run(process.execPath, [helper, 'args', '--mode', mode, '--null'], {
      env: { OCR_OUTPUT_LANGUAGE: '', OCR_EXCLUDES: setting },
    });
    return stdout ? stdout.slice(0, -1).split('\0') : [];
  };
  assert.deepEqual(await args('preview', excludes), ['--exclude', excludes]);
  assert.deepEqual(await args('review', excludes), ['--exclude', excludes, '--effort', 'low', '--max-tokens-budget', '2000000']);
  assert.deepEqual(await args('preview', '__NONE__'), []);
});

test('OCR review step creates a report and redacts the configured endpoint and token', async (t) => {
  const dir = await temporaryDirectory(t);
  const bin = join(dir, 'ocr-cli', 'bin');
  await mkdir(bin, { recursive: true });
  await copyFile(helper, join(dir, 'ocr-pr.mjs'));
  await writeFile(join(dir, 'ocr-review-args'), '');
  await writeFile(join(bin, 'ocr'), `#!/bin/bash -e
[[ "$1" == review && "$4" == --from && "$6" == --to && "$7" == "$OCR_HEAD_SHA" ]]
[[ "\${10}" == --output ]]
printf '%s\\n' "$RAW_REPORT" > "\${11}"
`, { mode: 0o700 });
  // macOS Bash 3 lacks mapfile. This fixture has an empty argument file.
  const script = `if ! type mapfile >/dev/null 2>&1; then mapfile() { ocr_args=(); }; fi\n${workflowScript('Run OCR review')}`;
  await run('bash', ['-e', '-c', script], { cwd: dir, env: {
    ...llm, PATH: process.env.PATH, RUNNER_TEMP: dir, GITHUB_WORKSPACE: dir,
    OCR_HEAD_SHA: head, OCR_BASE_SHA: 'c'.repeat(40), OCR_CONCURRENCY: '4',
    RAW_REPORT: JSON.stringify({ status: 'partial', warnings: [{ message: `${llm.OCR_LLM_URL} rejected ${llm.OCR_LLM_TOKEN}` }] }),
  } });
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'result.json'), 'utf8')), {
    status: 'partial', warnings: [{ message: '[redacted] rejected [redacted]' }],
  });
});

async function comment(t, { comments = [], currentHead = head, draft = false, repository = 'corp/example', state = 'open' } = {}) {
  const result = join(await temporaryDirectory(t), 'result.json');
  await writeFile(result, JSON.stringify({ status: 'success', comments: [], summary: { files_reviewed: 1 } }));
  const api = `
    globalThis.fetch = async (url, { method = 'GET', body, headers }) => {
      if (headers.Authorization !== 'Bearer fixture-token') throw new Error('Missing mock token');
      const path = new URL(url).pathname;
      console.error(JSON.stringify({ method, path, body: body && JSON.parse(body) }));
      if (path.endsWith('/pulls/42')) return Response.json(${JSON.stringify({ state, draft, head: { sha: currentHead, repo: { full_name: repository } } })});
      if (method === 'GET' && path.endsWith('/issues/42/comments')) return Response.json(${JSON.stringify(comments)});
      if (method === 'DELETE') return new Response(null, { status: 204 });
      return Response.json({ html_url: 'https://corp.example/comment' });
    };`;
  const { stderr } = await run(process.execPath, [
    '--import', `data:text/javascript,${encodeURIComponent(api)}`, helper, 'comment',
    '--result', result, '--repo', 'corp/example', '--pr', '42', '--sha', head,
  ], { env: { GH_TOKEN: 'fixture-token' } });
  return stderr.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

test('OCR creates a bot comment once and updates it in place on reruns', async (t) => {
  const user = { login: 'github-actions[bot]' };
  const unrelated = { id: 2, user, body: `Another workflow quoted ${marker}` };
  const first = (await comment(t, { comments: [unrelated] })).filter(({ method }) => method !== 'GET');
  assert.deepEqual(first.map(({ method, path }) => [method, path]), [['POST', '/repos/corp/example/issues/42/comments']]);
  assert.ok(first[0].body.body.startsWith(`${marker}\n`));

  const owned = { id: 7, user, body: `${marker}\nPrevious review` };
  const next = (await comment(t, { comments: [unrelated, owned] })).filter(({ method }) => method !== 'GET');
  assert.deepEqual(next.map(({ method, path }) => [method, path]), [['PATCH', '/repos/corp/example/issues/comments/7']]);
});

test('an obsolete OCR review cannot replace the comment for a newer head', async (t) => {
  const requests = await comment(t, { currentHead: 'b'.repeat(40) });
  assert.ok(requests.some(({ path }) => path.endsWith('/pulls/42')));
  assert.ok(requests.every(({ method }) => method === 'GET'));
});

test('OCR cannot post to a draft, closed or cross-repository PR at publication', async (t) => {
  for (const pr of [{ draft: true }, { state: 'closed' }, { repository: 'fork/example' }]) {
    const requests = await comment(t, pr);
    assert.ok(requests.some(({ path }) => path.endsWith('/pulls/42')));
    assert.ok(requests.every(({ method }) => method === 'GET'), JSON.stringify(pr));
  }
});
