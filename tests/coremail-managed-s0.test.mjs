import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { VALUE } from '../scripts/probe/fixtures/coremail-s0/component/host.mjs';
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

function startRelay(t, { tamper, cliSource = () => '' } = {}) {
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
    ${cliSource(root)}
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
  const run = startRelay(t, { cliSource: () => "process.stderr.write('private test diagnostic'); process.exitCode = 2;" });
  assert.deepEqual(await run.closed, [1, null]);
  assert.equal(run.messages.some((message) => message?.port !== undefined), false);
  assert.equal(existsSync(run.called), true);
  assert.equal(existsSync(run.eof), true);
  assert.ok(!run.output().includes('private test diagnostic'));
});

const cli = ({ probe = '', deactivate = '', instance = `input.owner.profile_id === 'web'
        ? { id: 'instance-one', pid: 2_000_000, port: 59001 }
        : { id: 'instance-two', pid: 2_000_000, port: 59002 }` } = {}) => `
  const fs = require('node:fs');
  const action = process.argv[2];
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  const data = { protocol: 'coremail-managed-v1', action };
  const respond = () => process.stdout.write(JSON.stringify({ schema_version: 1, code: 'OK', data }));
  switch (action) {
    case 'prepare':
      data.installation = { version: '1.2.3', install_id: '1'.repeat(64) };
      break;
    case 'probe':
      data.proof = '2'.repeat(64);
      ${probe}
      break;
    case 'activate':
      data.health = 'healthy';
      data.mailbox = 'login_required';
      data.grant = (input.owner.profile_id === 'web' ? '3' : '4').repeat(64);
      data.instance = ${instance};
      break;
    case 'deactivate':
      data.stopped = false;
      ${deactivate}
      break;
  }
  respond();
`;

test('a shared PID cannot conceal distinct managed instances', { timeout: 10_000 }, async (t) => {
  const run = startRelay(t, { cliSource: () => cli() });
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
  const run = startRelay(t, { cliSource: () => cli() });
  assert.ok((await run.ready)?.port);
  run.child.disconnect();
  assert.deepEqual(await run.closed, [1, null]);
  assert.equal(existsSync(run.eof), true);
});

function holdAction(root, action, profile, onRelease = '') {
  return `
    if (input.owner.profile_id === ${JSON.stringify(profile)}) {
      fs.writeFileSync(${JSON.stringify(join(root, `${action}-pending`))}, '');
      const checkReleased = setInterval(() => {
        if (fs.existsSync(${JSON.stringify(join(root, `${action}-release`))})) {
          clearInterval(checkReleased);
          ${onRelease}
          respond();
        }
      }, 10);
      return;
    }
  `;
}

async function waitForAction(root, action) {
  const signal = AbortSignal.timeout(3_000);
  while (!existsSync(join(root, `${action}-pending`))) await delay(20, undefined, { signal });
}

test('a managed holder can read during a peer probe and waits for its own revocation', { timeout: 15_000 }, async (t) => {
  let webRevoked;
  const webAuthorization = `Bearer ${'3'.repeat(64)}`;
  const desktopAuthorization = `Bearer ${'4'.repeat(64)}`;
  const resource = createServer((request, response) => {
    const authorization = request.headers.authorization;
    const authorized = authorization === desktopAuthorization
      || (authorization === webAuthorization && !existsSync(webRevoked));
    if (request.method !== 'GET' || request.url !== '/managed/resource' || !authorized) {
      response.writeHead(403).end();
      return;
    }
    response.writeHead(200).end(JSON.stringify({ service: 'Coremail', evidence: 'synthetic' }));
  });
  t.after(() => {
    resource.closeAllConnections();
    return new Promise((resolve) => resource.close(resolve));
  });
  resource.listen(0, '127.0.0.1');
  await once(resource, 'listening');

  const run = startRelay(t, { cliSource: (root) => cli({
    instance: JSON.stringify({ id: 'shared-instance', pid: process.pid, port: resource.address().port }),
    probe: holdAction(root, 'probe', 'heluo-desktop'),
    deactivate: holdAction(root, 'deactivate', 'web',
      `fs.writeFileSync(${JSON.stringify(join(root, 'web-revoked'))}, '');`),
  }) });
  webRevoked = join(run.root, 'web-revoked');
  const ready = await run.ready;
  assert.ok(ready?.port);
  const address = `http://127.0.0.1:${ready.port}/`;
  const web = { address, ticket: run.tickets[0] };
  const desktop = { address, ticket: run.tickets[1] };
  const acquire = (holder) => requestService(holder, 'PUT', {
    sessionId: randomUUID(),
    timeoutMs: 8_000,
  });
  try {
    assert.equal((await acquire(web)).status, 204);
    const second = acquire(desktop);
    void second.catch(() => {});
    try {
      await waitForAction(run.root, 'probe');
      const response = await requestService(web, 'GET', { timeoutMs: 1_000 });
      assert.equal(response.status, 200);
      assert.equal(await response.text(), VALUE);
    } finally {
      writeFileSync(join(run.root, 'probe-release'), '');
      assert.equal((await second).status, 204);
    }

    const deletion = requestService(web, 'DELETE', { timeoutMs: 8_000 });
    void deletion.catch(() => {});
    let readStatus;
    try {
      await waitForAction(run.root, 'deactivate');
      readStatus = requestService(web, 'GET', { timeoutMs: 4_000 }).then(async (response) => {
        await response.body?.cancel();
        return response.status;
      });
      void readStatus.catch(() => {});
      const peer = await requestService(desktop);
      assert.equal(peer.status, 200);
      await peer.body.cancel();
      const waiting = Symbol('waiting for revocation');
      assert.equal(await Promise.race([readStatus, delay(250, waiting)]), waiting);
    } finally {
      writeFileSync(join(run.root, 'deactivate-release'), '');
      assert.equal((await deletion).status, 204);
    }
    assert.equal(await readStatus, 403);
  } finally {
    writeFileSync(join(run.root, 'deactivate-release'), '');
    if (run.child.connected) run.child.disconnect();
    await run.closed;
  }
});
