import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openCredentialReader } from '@heluo/forge-core-credentials-keychain';

// `heluo-forge credential set`: the administrator's command for a secret a package lists
// but does not embed (CORP-DSH-ARCH-009 §7.3). The value travels on stdin alone.
const bin = fileURLToPath(new URL('../bin/heluo-forge.mjs', import.meta.url));
const REF = 'xiaoyuan_dev_pulsar_token';

function runner(env) {
  return (args, input) => new Promise((resolveRun) => {
    const child = spawn(process.execPath, [bin, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolveRun({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

test('credential set reads the value from stdin, writes the reference and echoes its name alone', async (t) => {
  const store = await mkdtemp(join(tmpdir(), 'forge-credential-set-'));
  t.after(() => rm(store, { recursive: true, force: true }));
  const run = runner({ HELUO_FORGE_STORE_DIRECTORY: store, HELUO_FORGE_KEYCHAIN_SERVICE: 'heluo-forge', HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX: 'iam' });
  const set = (input, ...options) => run(['credential', 'set', '--ref', REF, ...options], input);

  const first = await set('synthetic-token', '--if-unchanged');
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stdout, `已预置凭据（引用 ${REF}）。\n`);
  assert.equal(first.stderr, '');
  // The same value under --if-unchanged writes nothing; another value, or the same value
  // without the flag, is written.
  const unchanged = await set('synthetic-token', '--if-unchanged');
  assert.equal(unchanged.code, 0, unchanged.stderr);
  assert.equal(unchanged.stdout, `凭据未变化，未重写（引用 ${REF}）。\n`);
  const replaced = await set('synthetic-replacement', '--if-unchanged');
  assert.equal(replaced.stdout, `已预置凭据（引用 ${REF}）。\n`);
  const rewritten = await set('synthetic-replacement');
  assert.equal(rewritten.stdout, `已预置凭据（引用 ${REF}）。\n`);
  const reader = await openCredentialReader({ directory: store });
  t.after(() => reader.close());
  assert.equal((await reader.resolve(REF))?.value, 'synthetic-replacement');
  await reader.close();
  for (const output of [first, unchanged, replaced, rewritten]) {
    assert.doesNotMatch(`${output.stdout}${output.stderr}`, /synthetic-/u, 'the value never appears in the output');
  }
});

test('credential set refuses a malformed command, an unusable reference and an empty value', async (t) => {
  const store = await mkdtemp(join(tmpdir(), 'forge-credential-set-refused-'));
  t.after(() => rm(store, { recursive: true, force: true }));
  const run = runner({ HELUO_FORGE_STORE_DIRECTORY: store });
  const value = 'synthetic-token';
  for (const [args, input, code, pattern] of [
    [['credential', 'set'], value, 64, /用法/u],
    [['credential', 'set', '--ref'], value, 64, /用法/u],
    [['credential', 'set', '--ref', 'first', '--ref', 'second'], value, 64, /用法/u],
    [['credential', 'set', '--ref', 'valid_ref', '--unknown'], value, 64, /用法/u],
    [['credential', 'set', '--if-unchanged'], value, 64, /用法/u],
    [['credential', 'set', '--ref', 'valid_ref', 'positional'], value, 64, /用法/u],
    // The guarded launcher entry serves the IAM client secret alone.
    [['--managed-client-secret', 'credential', 'set', '--ref', 'valid_ref'], value, 64, /用法/u],
    [['credential', 'set', '--ref', '2fa'], value, 64, /引用名只接受/u],
    [['credential', 'set', '--ref', 'has-dash'], value, 64, /引用名只接受/u],
    [['credential', 'set', '--ref', 'empty_value'], '', 4, /IAM_CREDENTIAL_PROVISION_FAILED: 标准输入缺少密钥内容/u],
    [['credential', 'unset', '--ref', 'valid_ref'], value, 64, /用法/u],
  ]) {
    const result = await run(args, input);
    assert.equal(result.code, code, `${args.join(' ')}: ${result.stderr}`);
    assert.equal(result.stdout, '', `${args.join(' ')} prints nothing on success streams`);
    assert.match(result.stderr, pattern, args.join(' '));
    assert.doesNotMatch(result.stderr, /synthetic-token/u);
  }
  // Every refusal came before the store: nothing was created.
  await assert.rejects(readFile(join(store, 'credentials.sqlite')), { code: 'ENOENT' });
});

test('credential set reports a store that cannot be opened by its code, without the value or the path', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forge-credential-set-store-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repository = join(root, 'repo');
  await mkdir(join(repository, '.git'), { recursive: true });
  const result = await runner({ HELUO_FORGE_STORE_DIRECTORY: join(repository, 'store') })(['credential', 'set', '--ref', 'valid_ref'], 'synthetic-token');
  assert.equal(result.code, 4);
  assert.match(result.stderr, /IAM_CREDENTIAL_PROVISION_FAILED: .*KEYCHAIN_FILE_INSIDE_REPOSITORY/u);
  assert.doesNotMatch(result.stderr, /synthetic-token|forge-credential-set-store/u);
  await assert.rejects(readFile(join(repository, 'store', 'credentials.sqlite')), { code: 'ENOENT' });
});

// A terminal on stdin would echo what is typed. No test runner has one, so the
// child is told its stdin is a terminal before the command starts.
test('credential set refuses a terminal on stdin before it reads anything', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forge-credential-set-tty-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const preload = join(root, 'terminal-stdin.mjs');
  const store = join(root, 'store');
  await writeFile(preload, 'Object.defineProperty(process.stdin, "isTTY", { value: true });\n');
  const run = (args, input) => new Promise((resolveRun) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, bin, ...args], {
      env: { ...process.env, HELUO_FORGE_STORE_DIRECTORY: store }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolveRun({ code, stdout, stderr }));
    child.stdin.end(input);
  });
  for (const args of [['credential', 'set', '--ref', REF], ['credential', 'set', '--ref', REF, '--if-unchanged']]) {
    const result = await run(args, 'synthetic-token');
    assert.equal(result.code, 64, `${args.join(' ')}: ${result.stderr}`);
    assert.equal(result.stdout, '', args.join(' '));
    assert.match(result.stderr, /用法/u, args.join(' '));
    assert.doesNotMatch(result.stderr, /synthetic-token/u, args.join(' '));
  }
  // The value travelled on the pipe and was never taken: nothing was written.
  await assert.rejects(readFile(join(store, 'credentials.sqlite')), { code: 'ENOENT' });
});
