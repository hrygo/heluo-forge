import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openCredentialReader } from '@heluo/forge-core-credentials-keychain';

// `heluo-forge --deliver-secret`: the installer's entry for a secret the employee package
// delivers that is not the IAM client's (CORP-DSH-ARCH-009 §7.3), and the only way such a
// reference is written. It is not a command for an administrator: the value travels on stdin,
// from the package. The file keeps its name for the reference it writes.
const bin = fileURLToPath(new URL('../bin/heluo-forge.mjs', import.meta.url));
const REF = 'xiaoyuan_dev_pulsar_token';
const ENTRY = '--deliver-secret';
const ENTRIES = '--deliver-secrets';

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

test('--deliver-secret reads the value from stdin, writes the reference and echoes its name alone', async (t) => {
  const store = await mkdtemp(join(tmpdir(), 'forge-credential-set-'));
  t.after(() => rm(store, { recursive: true, force: true }));
  const run = runner({ HELUO_FORGE_STORE_DIRECTORY: store, HELUO_FORGE_KEYCHAIN_SERVICE: 'heluo-forge', HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX: 'iam' });
  const deliver = (input, ...options) => run([ENTRY, '--ref', REF, ...options], input);

  const first = await deliver('synthetic-token', '--if-unchanged');
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stdout, `已写入凭据（引用 ${REF}）。\n`);
  assert.equal(first.stderr, '');
  // The same value under --if-unchanged writes nothing; another value, or the same value
  // without the flag, is written.
  const unchanged = await deliver('synthetic-token', '--if-unchanged');
  assert.equal(unchanged.code, 0, unchanged.stderr);
  assert.equal(unchanged.stdout, `凭据未变化，未重写（引用 ${REF}）。\n`);
  const replaced = await deliver('synthetic-replacement', '--if-unchanged');
  assert.equal(replaced.stdout, `已写入凭据（引用 ${REF}）。\n`);
  const rewritten = await deliver('synthetic-replacement');
  assert.equal(rewritten.stdout, `已写入凭据（引用 ${REF}）。\n`);
  const reader = await openCredentialReader({ directory: store });
  t.after(() => reader.close());
  assert.equal((await reader.resolve(REF))?.value, 'synthetic-replacement');
  await reader.close();
  for (const output of [first, unchanged, replaced, rewritten]) {
    assert.doesNotMatch(`${output.stdout}${output.stderr}`, /synthetic-/u, 'the value never appears in the output');
  }
});

test('--deliver-secrets writes several delivered references in one process and reports each status without values', async (t) => {
  const store = await mkdtemp(join(tmpdir(), 'forge-credential-set-batch-'));
  t.after(() => rm(store, { recursive: true, force: true }));
  const run = runner({ HELUO_FORGE_STORE_DIRECTORY: store, HELUO_FORGE_KEYCHAIN_SERVICE: 'heluo-forge', HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX: 'iam' });
  const payload = (entries) => JSON.stringify({ schema: 'heluo-delivered-secrets/1', entries });
  const first = await run([ENTRIES, '--if-unchanged'], payload([
    { ref: REF, valueBase64: Buffer.from('synthetic-token').toString('base64') },
    { ref: 'xiaoyuan_office_pulsar_token', valueBase64: Buffer.from('synthetic-office').toString('base64') },
  ]));
  assert.equal(first.code, 0, first.stderr);
  assert.equal(first.stderr, '');
  assert.deepEqual(first.stdout.trim().split('\n').map((line) => JSON.parse(line)), [
    { ref: REF, status: 'written' },
    { ref: 'xiaoyuan_office_pulsar_token', status: 'written' },
  ]);
  const unchanged = await run([ENTRIES, '--if-unchanged'], payload([
    { ref: REF, valueBase64: Buffer.from('synthetic-token').toString('base64') },
    { ref: 'xiaoyuan_office_pulsar_token', valueBase64: Buffer.from('synthetic-office').toString('base64') },
  ]));
  assert.equal(unchanged.code, 0, unchanged.stderr);
  assert.deepEqual(unchanged.stdout.trim().split('\n').map((line) => JSON.parse(line)), [
    { ref: REF, status: 'unchanged' },
    { ref: 'xiaoyuan_office_pulsar_token', status: 'unchanged' },
  ]);
  const reader = await openCredentialReader({ directory: store });
  t.after(() => reader.close());
  assert.equal((await reader.resolve(REF))?.value, 'synthetic-token');
  assert.equal((await reader.resolve('xiaoyuan_office_pulsar_token'))?.value, 'synthetic-office');
  await reader.close();
  for (const output of [first, unchanged]) {
    assert.doesNotMatch(`${output.stdout}${output.stderr}`, /synthetic-/u, 'values never appear in the output');
  }
});

test('--deliver-secrets refuses malformed input, duplicate or invalid references and empty values before writing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forge-credential-set-batch-refused-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = join(root, 'store');
  const run = runner({ HELUO_FORGE_STORE_DIRECTORY: store });
  const value = Buffer.from('synthetic-token').toString('base64');
  for (const [args, input, code, pattern] of [
    [[ENTRIES, '--unknown'], '{}', 64, /用法/u],
    [[ENTRIES, '--managed-client-secret'], '{}', 64, /用法/u],
    [['--managed-client-secret', ENTRIES], '{}', 64, /用法/u],
    [[ENTRIES], 'not json', 4, /IAM_CREDENTIAL_PROVISION_FAILED/u],
    [[ENTRIES], JSON.stringify({ schema: 'other', entries: [] }), 4, /IAM_CREDENTIAL_PROVISION_FAILED/u],
    [[ENTRIES], JSON.stringify({ schema: 'heluo-delivered-secrets/1', entries: [] }), 4, /IAM_CREDENTIAL_PROVISION_FAILED/u],
    [[ENTRIES], JSON.stringify({ schema: 'heluo-delivered-secrets/1', entries: [{ ref: 'valid_ref', valueBase64: value }, { ref: 'valid_ref', valueBase64: value }] }), 4, /IAM_CREDENTIAL_PROVISION_FAILED/u],
    [[ENTRIES], JSON.stringify({ schema: 'heluo-delivered-secrets/1', entries: [{ ref: 'has-dash', valueBase64: value }] }), 4, /IAM_CREDENTIAL_PROVISION_FAILED/u],
    [[ENTRIES], JSON.stringify({ schema: 'heluo-delivered-secrets/1', entries: [{ ref: 'valid_ref', valueBase64: '***' }] }), 4, /IAM_CREDENTIAL_PROVISION_FAILED/u],
    [[ENTRIES], JSON.stringify({ schema: 'heluo-delivered-secrets/1', entries: [{ ref: 'valid_ref', valueBase64: '' }] }), 4, /IAM_CREDENTIAL_PROVISION_FAILED/u],
  ]) {
    const result = await run(args, input);
    assert.equal(result.code, code, `${args.join(' ')} ${input}: ${result.stderr}`);
    assert.equal(result.stdout, '', `${args.join(' ')} prints nothing`);
    assert.match(result.stderr, pattern, `${args.join(' ')}`);
    assert.doesNotMatch(result.stderr, /synthetic-token/u);
  }
  await assert.rejects(readFile(join(store, 'credentials.sqlite'), 'utf8'), { code: 'ENOENT' });
});

test('--deliver-secret refuses a malformed command, an unusable reference and an empty value', async (t) => {
  const store = await mkdtemp(join(tmpdir(), 'forge-credential-set-refused-'));
  t.after(() => rm(store, { recursive: true, force: true }));
  const run = runner({ HELUO_FORGE_STORE_DIRECTORY: store });
  const value = 'synthetic-token';
  for (const [args, input, code, pattern] of [
    [[ENTRY], value, 64, /用法/u],
    [[ENTRY, '--ref'], value, 64, /用法/u],
    [[ENTRY, '--ref', 'first', '--ref', 'second'], value, 64, /用法/u],
    [[ENTRY, '--ref', 'valid_ref', '--unknown'], value, 64, /用法/u],
    [[ENTRY, '--if-unchanged'], value, 64, /用法/u],
    [[ENTRY, '--ref', 'valid_ref', 'positional'], value, 64, /用法/u],
    // It writes and does nothing else: there is no `unset` beside it.
    [[ENTRY, 'unset', '--ref', 'valid_ref'], value, 64, /用法/u],
    // The guarded launcher entry serves the IAM client secret alone.
    [['--managed-client-secret', ENTRY, '--ref', 'valid_ref'], value, 64, /用法/u],
    [[ENTRY, '--ref', '2fa'], value, 64, /引用名只接受/u],
    [[ENTRY, '--ref', 'has-dash'], value, 64, /引用名只接受/u],
    [[ENTRY, '--ref', 'empty_value'], '', 4, /IAM_CREDENTIAL_PROVISION_FAILED: 标准输入缺少密钥内容/u],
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

test('--deliver-secret reports a store that cannot be opened by its code, without the value or the path', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'forge-credential-set-store-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = join(root, 'store');
  await mkdir(`${store}.keys`, { mode: 0o700 });
  await writeFile(join(`${store}.keys`, 'credentials.sqlite'), 'synthetic', { mode: 0o600 });
  const result = await runner({ HELUO_FORGE_STORE_DIRECTORY: store })([ENTRY, '--ref', 'valid_ref'], 'synthetic-token');
  assert.equal(result.code, 4);
  assert.match(result.stderr, /IAM_CREDENTIAL_PROVISION_FAILED: .*CRED_STORE_PATH_CONFLICT/u);
  assert.doesNotMatch(result.stderr, /synthetic-token|forge-credential-set-store/u);
  await assert.rejects(readFile(join(store, 'credentials.sqlite')), { code: 'ENOENT' });
});

// A terminal on stdin would echo what is typed. No test runner has one, so the
// child is told its stdin is a terminal before the command starts.
test('--deliver-secret refuses a terminal on stdin before it reads anything', async (t) => {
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
  for (const args of [[ENTRY, '--ref', REF], [ENTRY, '--ref', REF, '--if-unchanged']]) {
    const result = await run(args, 'synthetic-token');
    assert.equal(result.code, 64, `${args.join(' ')}: ${result.stderr}`);
    assert.equal(result.stdout, '', args.join(' '));
    assert.match(result.stderr, /用法/u, args.join(' '));
    assert.doesNotMatch(result.stderr, /synthetic-token/u, args.join(' '));
  }
  // The value travelled on the pipe and was never taken: nothing was written.
  await assert.rejects(readFile(join(store, 'credentials.sqlite')), { code: 'ENOENT' });
});

test('there is no command to supply a secret by hand: `credential set` is refused like an unknown command and writes nothing', async (t) => {
  // 管理员预置的入口已收掉：不是 IAM 客户端密钥的密钥只随员工包交付，由安装脚本经内部入口写入。
  const store = await mkdtemp(join(tmpdir(), 'forge-credential-set-retired-'));
  t.after(() => rm(store, { recursive: true, force: true }));
  const run = runner({ HELUO_FORGE_STORE_DIRECTORY: store });
  for (const args of [
    ['credential', 'set', '--ref', REF], ['credential', 'set', '--ref', REF, '--if-unchanged'], ['credential', 'set'], ['credential', 'list'],
  ]) {
    const result = await run(args, 'synthetic-token');
    assert.equal(result.code, 64, `${args.join(' ')}: ${result.stderr}`);
    assert.equal(result.stdout, '', args.join(' '));
    assert.match(result.stderr, /用法/u, args.join(' '));
    assert.doesNotMatch(result.stderr, /credential set|--deliver-secret/u, 'neither the old command nor the installer entry is offered');
    assert.doesNotMatch(result.stderr, /synthetic-token|xiaoyuan/u, args.join(' '));
  }
  // The usage says what remains: the IAM client secret's own commands, and that the other
  // secrets have no command of their own.
  const usage = (await run(['credential', 'set'], 'synthetic-token')).stderr;
  assert.match(usage, /heluo-forge client-secret set --issuer URL/u);
  assert.match(usage, /员工包交付的其余密钥没有供人调用的命令/u);
  // The store was never created.
  await assert.rejects(readFile(join(store, 'credentials.sqlite')), { code: 'ENOENT' });
});
