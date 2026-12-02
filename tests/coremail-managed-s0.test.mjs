import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { requestService } from '../scripts/probe/fixtures/coremail-s0/shared-service.mjs';

const runner = fileURLToPath(new URL('../scripts/probe/run-coremail-s0.mjs', import.meta.url));
const relay = new URL('../scripts/probe/fixtures/coremail-s0/managed-service.mjs', import.meta.url);
const exec = promisify(execFile);

test('a managed S0 fixture is explicit and uses the shared profile protocol', async () => {
  const localFile = fileURLToPath(import.meta.url);
  for (const flags of [[], ['--shared', '--late-activation']]) {
    await assert.rejects(exec(process.execPath, [runner, 'unused-launcher', ...flags, '--managed-fixture', localFile]),
      (error) => error.code === 1 && error.stderr.includes('--managed-fixture requires --shared without --late-activation'));
  }
  await assert.rejects(exec(process.execPath, [runner, 'unused-launcher', '--shared', '--managed-fixture', 'some-relative-fixture.mjs']),
    (error) => error.code === 1 && error.stderr.includes('--managed-fixture requires an absolute path') &&
      !error.stderr.includes('some-relative-fixture.mjs'));
});

function startRelay(t, { tamper, cliSource = '' } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'forge-managed-probe-test-')));
  const workspace = join(root, 'managed-work');
  const outside = join(root, 'outside-DSH');
  const candidate = join(root, 'candidate');
  const fixture = join(candidate, 'test', 'fixtures', 'coremail-managed.mjs');
  const cli = join(candidate, 'scripts', 'coremail-managed.js');
  const called = join(root, 'cli-called');
  const eof = join(root, 'fixture-ended');
  for (const dir of [workspace, outside, join(candidate, 'test', 'fixtures'), join(candidate, 'scripts')]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(cli, `
    require('node:fs').writeFileSync(${JSON.stringify(called)}, 'started');
    ${cliSource}
  `);
  writeFileSync(fixture, `
    import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';
    const fixtureRoot = realpathSync(mkdtempSync(join(tmpdir(), 'managed-')));
    const home = join(fixtureRoot, 'home');
    const dsh = join(fixtureRoot, 'dsh');
    const trust = join(fixtureRoot, 'trust');
    const materials = join(fixtureRoot, 'materials');
    for (const dir of [home, dsh, trust, materials]) mkdirSync(dir);
    const protocol = 'coremail-managed-v1';
    process.stdout.write(JSON.stringify({
      evidence: ${JSON.stringify(tamper === 'evidence' ? 'production' : 'synthetic')},
      protocol,
      cli_entry: ${JSON.stringify(cli)},
      resource_path: '/managed/resource',
      env: {
        HOME: home,
        USERPROFILE: home,
        DSH_HOME: ${tamper === 'home' ? JSON.stringify(outside) : 'dsh'},
        XDG_DATA_HOME: join(fixtureRoot, 'xdg'),
        PLAYWRIGHT_BROWSERS_PATH: join(fixtureRoot, 'browser-cache'),
        COREMAIL_MANAGED_TRUST_DIR: trust,
        COREMAIL_MANAGED_FIXTURE: '1',
        NODE_OPTIONS: '',
        NODE_EXTRA_CA_CERTS: '',
        NODE_TLS_REJECT_UNAUTHORIZED: '1',
      },
      prepare: { protocol, materials_dir: materials },
    }) + '\\n');
    process.stdin.once('end', () => writeFileSync(${JSON.stringify(eof)}, 'ended'));
    process.stdin.resume();
  `);
  const child = fork(relay, [fixture, workspace], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const messages = [];
  let output = '';
  child.on('message', (message) => messages.push(message));
  child.stderr.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
  // An explicit parent-side IPC disconnect can suppress the child close event.
  const closed = Promise.all([once(child, 'exit'), once(child.stderr, 'end')]).then(([exit]) => exit);
  const ready = Promise.race([
    once(child, 'message').then(([message]) => message),
    closed.then(() => null),
  ]);
  const tickets = [randomUUID(), randomUUID()];
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed.catch(() => {});
    rmSync(root, { recursive: true, force: true });
  });
  child.send(tickets);
  return { root, called, eof, child, messages, tickets, closed, ready, output: () => output };
}

for (const tamper of ['evidence', 'home']) {
  test(`a managed S0 relay rejects a fixture with invalid ${tamper} before executing its CLI`, { timeout: 10_000 }, async (t) => {
    const run = startRelay(t, { tamper });
    assert.deepEqual(await run.closed, [1, null]);
    assert.equal(run.messages.some((message) => message?.port !== undefined), false);
    assert.equal(existsSync(run.called), false);
    assert.equal(existsSync(run.eof), true);
    assert.ok(!run.output().includes(run.root) && !run.output().includes('outside-DSH'));
  });
}

test('a failed managed prepare closes the fixture stdin before reporting failure', { timeout: 10_000 }, async (t) => {
  const run = startRelay(t, { cliSource: "process.stderr.write('private test diagnostic'); process.exitCode = 2;" });
  assert.deepEqual(await run.closed, [1, null]);
  assert.equal(run.messages.some((message) => message?.port !== undefined), false);
  assert.equal(existsSync(run.called), true);
  assert.equal(existsSync(run.eof), true);
  assert.ok(!run.output().includes('private test diagnostic'));
});

const cli = `
  const fs = require('node:fs');
  const action = process.argv[2];
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const data = { protocol: 'coremail-managed-v1', action };
  switch (action) {
    case 'prepare':
      data.installation = { version: '1.2.3', install_id: '1'.repeat(64) };
      break;
    case 'probe':
      data.proof = '2'.repeat(64);
      break;
    case 'activate':
      data.health = 'healthy';
      data.mailbox = 'login_required';
      data.grant = '3'.repeat(64);
      data.instance = input.owner.profile_id === 'web'
        ? { id: 'instance-one', pid: 2_000_000, port: 59001 }
        : { id: 'instance-two', pid: 2_000_000, port: 59002 };
      break;
    case 'deactivate':
      data.stopped = false;
      break;
  }
  process.stdout.write(JSON.stringify({ schema_version: 1, code: 'OK', data }));
`;

test('a shared PID cannot conceal distinct managed instances', { timeout: 10_000 }, async (t) => {
  const run = startRelay(t, { cliSource: cli });
  const ready = await run.ready;
  assert.ok(ready?.port);
  const address = `http://127.0.0.1:${ready.port}/`;
  const acquire = (ticket) => requestService({ address, ticket }, 'PUT', { sessionId: randomUUID() });
  assert.equal((await acquire(run.tickets[0])).status, 204);
  assert.equal((await acquire(run.tickets[1])).status, 500);
  assert.deepEqual(await run.closed, [1, null]);
  assert.equal(existsSync(run.eof), true);
});

test('parent IPC disconnect lets the managed fixture finish cleanup', { timeout: 10_000 }, async (t) => {
  const run = startRelay(t, { cliSource: cli });
  assert.ok((await run.ready)?.port);
  run.child.disconnect();
  assert.deepEqual(await run.closed, [1, null]);
  assert.equal(existsSync(run.eof), true);
});
