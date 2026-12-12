/** Adapts the independent Coremail synthetic fixture to the Forge S0 loopback observer. */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { VALUE } from './component/host.mjs';
import { INSTANCE_HEADER, LEASE_HEADER, SESSION_HEADER } from './shared-service.mjs';

const PROTOCOL = 'coremail-managed-v1';
const RESOURCE = '/managed/resource';
const MAX_STDOUT = 64 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const TOKEN = /^[a-f0-9]{64}$/u;

function requireFixture(condition) {
  if (!condition) throw new Error('Coremail managed fixture evidence invalid');
}

function inside(root, candidate) {
  if (typeof candidate !== 'string' || resolve(candidate) !== candidate) return false;
  const path = relative(root, candidate);
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function ordinaryFile(file) {
  requireFixture(typeof file === 'string' && isAbsolute(file));
  const info = await lstat(file);
  requireFixture(info.isFile() && await realpath(file) === file);
  return file;
}

async function isolatedPath(root, candidate) {
  requireFixture(inside(root, candidate));
  let current = root;
  for (const part of relative(root, candidate).split(sep)) {
    current = join(current, part);
    const info = await lstat(current).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (info === null) break;
    requireFixture(info.isDirectory());
  }
  return candidate;
}

function withTimeout(promise, ms) {
  const timer = AbortSignal.timeout(ms);
  let onTimeout;
  const expired = new Promise((_, reject) => {
    onTimeout = () => reject(new Error('Coremail managed fixture timed out'));
    timer.addEventListener('abort', onTimeout, { once: true });
  });
  return Promise.race([promise, expired]).finally(() => {
    timer.removeEventListener('abort', onTimeout);
  });
}

function launch(file, args, env, { line = false, input } = {}) {
  const child = spawn(process.execPath, [file, ...args], {
    cwd: env.HOME ?? env.TMPDIR,
    env,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let expectedExit = !line;
  let chunks = [];
  let size = 0;
  let firstLine;
  let rejectLine;
  let resolveLine;
  if (line) {
    firstLine = new Promise((resolve, reject) => {
      resolveLine = resolve;
      rejectLine = reject;
    });
  }

  child.stdout.on('data', (chunk) => {
    size += chunk.length;
    if (size > MAX_STDOUT) {
      rejectLine?.(new Error('Coremail managed fixture output exceeded limit'));
      child.kill();
      return;
    }
    if (line && resolveLine === undefined) return;
    chunks.push(chunk);
    if (line && chunk.includes(10)) {
      const bytes = Buffer.concat(chunks);
      resolveLine(bytes.subarray(0, bytes.indexOf(10)).toString('utf8'));
      resolveLine = undefined;
      chunks = [];
    }
  });

  child.stdin.on('error', () => {});
  child.on('error', () => {});
  const exited = new Promise((resolve) => {
    child.once('close', (code) => {
      rejectLine?.(new Error('Coremail managed fixture exited before readiness'));
      resolve({ code: size <= MAX_STDOUT ? code : null, output: Buffer.concat(chunks).toString('utf8'), expectedExit });
    });
  });

  if (input !== undefined) child.stdin.end(JSON.stringify(input));
  return {
    firstLine,
    exited,
    close() {
      expectedExit = true;
      child.stdin.end();
    },
    forceKill() {
      expectedExit = true;
      child.kill('SIGKILL');
    },
    async cancel() {
      expectedExit = true;
      child.kill();
      try {
        await withTimeout(exited, 500);
      } catch {
        child.kill('SIGKILL');
        await exited;
      }
    },
  };
}

async function fixtureSettings(value, checkout, root, baseEnv) {
  requireFixture(value?.evidence === 'synthetic' && value.protocol === PROTOCOL
    && value.resource_path === RESOURCE && value.prepare?.protocol === PROTOCOL);
  requireFixture(inside(checkout, value.cli_entry));
  const cli = await ordinaryFile(value.cli_entry);
  const materials = await isolatedPath(root, value.prepare.materials_dir);
  const env = { ...baseEnv };
  for (const key of ['HOME', 'USERPROFILE', 'DSH_HOME', 'XDG_DATA_HOME', 'PLAYWRIGHT_BROWSERS_PATH', 'COREMAIL_MANAGED_TRUST_DIR']) {
    env[key] = await isolatedPath(root, value.env?.[key]);
  }
  requireFixture(env.HOME === env.USERPROFILE);
  for (const [key, expected] of Object.entries({
    COREMAIL_MANAGED_FIXTURE: '1',
    NODE_OPTIONS: '',
    NODE_EXTRA_CA_CERTS: '',
    NODE_TLS_REJECT_UNAUTHORIZED: '1',
  })) {
    requireFixture(value.env?.[key] === expected);
    env[key] = expected;
  }
  return { cli, env, prepare: { protocol: PROTOCOL, materials_dir: materials } };
}

async function workerGone(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return true;
    throw error;
  }
  // A container's PID 1 may retain an exited worker in the process table.
  if (process.platform !== 'linux') return false;
  try {
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
    return /^[ZXx] /u.test(stat.slice(stat.lastIndexOf(') ') + 2));
  } catch (error) {
    if (error.code === 'ENOENT') return true;
    throw error;
  }
}

function portRefused(port) {
  return new Promise((resolve) => {
    const connection = createConnection({ host: '127.0.0.1', port });
    connection.once('error', (error) => resolve(error.code === 'ECONNREFUSED'));
    connection.once('connect', () => {
      connection.destroy();
      resolve(false);
    });
    connection.setTimeout(400, () => {
      connection.destroy();
      resolve(false);
    });
  });
}

async function verifyStopped({ pid, port }) {
  const end = performance.now() + 3_000;
  do {
    if (await workerGone(pid) && await portRefused(port)) return;
    await delay(50);
  } while (performance.now() < end);
  requireFixture(false);
}

async function run() {
  const [fixturePath, tempRoot] = process.argv.slice(2);
  requireFixture(process.connected);
  const [tickets] = await once(process, 'message');
  requireFixture(Array.isArray(tickets) && tickets.length === 2
    && tickets.every((ticket) => typeof ticket === 'string' && UUID.test(ticket))
    && new Set(tickets).size === 2);
  let interrupted = false;
  const interruptSetup = () => { interrupted = true; };
  process.on('message', interruptSetup);
  process.once('disconnect', interruptSetup);
  const root = await realpath(tempRoot);
  requireFixture((await lstat(root)).isDirectory());
  requireFixture(typeof fixturePath === 'string' && isAbsolute(fixturePath) && (await lstat(fixturePath)).isFile());
  const fixtureFile = await ordinaryFile(await realpath(fixturePath));
  const fixtures = dirname(fixtureFile);
  const test = dirname(fixtures);
  requireFixture(basename(fixtureFile) === 'coremail-managed.mjs' && basename(fixtures) === 'fixtures' && basename(test) === 'test');
  const checkout = dirname(test);
  const baseEnv = { TMPDIR: root, TMP: root, TEMP: root, HOME: root, USERPROFILE: root };
  for (const key of ['PATH', 'SystemRoot']) {
    if (process.env[key]) baseEnv[key] = process.env[key];
  }

  requireFixture(!interrupted && process.connected);
  const fixture = launch(fixtureFile, [], baseEnv, { line: true });
  process.off('message', interruptSetup);
  process.off('disconnect', interruptSetup);
  const leases = new Map(tickets.map((ticket, index) => [ticket, {
    profile: index === 0 ? 'web' : 'heluo-desktop',
  }]));
  let settings;
  let install;
  let server;
  let stopping;
  let operations = Promise.resolve();
  let terminating = false;
  let workerStopped = false;
  let finishing = false;
  let completed = false;
  const commands = new Set();

  async function call(action, input, timeout = 8_000) {
    const command = launch(settings.cli, [action, '--stdin-json', '--agent-json'], settings.env, {
      input: { protocol: PROTOCOL, ...input },
    });
    commands.add(command);
    try {
      const { code, output } = await withTimeout(command.exited, timeout);
      requireFixture(code === 0);
      const result = JSON.parse(output);
      requireFixture(result?.schema_version === 1 && result.code === 'OK'
        && result.data?.protocol === PROTOCOL && result.data.action === action);
      return result.data;
    } catch (error) {
      await command.cancel();
      throw error;
    } finally {
      commands.delete(command);
    }
  }

  async function revoke(lease, timeout) {
    const { install, owner, request_id } = lease.request;
    const result = await call('deactivate', { install, owner, activation_request_id: request_id }, timeout);
    requireFixture(typeof result.stopped === 'boolean');
    lease.released = true;
    return result;
  }

  function disconnect() {
    if (process.connected) process.disconnect();
  }

  function stop() {
    if (stopping) return stopping;
    terminating = true;
    process.exitCode = 1;
    server?.close();
    server?.closeAllConnections();
    stopping = (async () => {
      await Promise.allSettled([...commands].map((command) => command.cancel()));
      await withTimeout(operations, 400).catch(() => {});
      await Promise.allSettled([...leases.values()].filter((lease) => lease.request && !lease.released)
        .map((lease) => revoke(lease, 2_000)));
      fixture.close();
      try {
        await withTimeout(fixture.exited, 3_000);
      } catch {
        fixture.forceKill();
        await fixture.exited;
      } finally {
        disconnect();
      }
    })();
    return stopping;
  }

  process.once('disconnect', () => { if (!completed) void stop(); });
  process.once('SIGTERM', () => { void stop(); });
  process.once('SIGINT', () => { void stop(); });
  void fixture.exited.then(({ expectedExit }) => { if (!expectedExit) void stop(); });
  process.on('message', (message) => {
    if (message?.type !== 'finish' || !workerStopped || finishing || stopping) {
      void stop();
      return;
    }
    finishing = true;
    void (async () => {
      fixture.close();
      const { code } = await withTimeout(fixture.exited, 4_000);
      requireFixture(code === 0 && !stopping);
      completed = true;
      disconnect();
    })().catch(() => stop());
  });

  async function activate(lease, sessionId) {
    const owner = { profile_id: lease.profile, session_id: sessionId, generation: 1 };
    const { proof } = await call('probe', { install, owner });
    requireFixture(typeof proof === 'string' && TOKEN.test(proof));
    requireFixture(!terminating);
    lease.request = { install, owner, request_id: randomUUID(), lease_ms: 60_000, proof };
    const result = await call('activate', lease.request);
    const { grant, instance } = result;
    requireFixture(result.health === 'healthy' && result.mailbox === 'login_required'
      && typeof grant === 'string' && TOKEN.test(grant)
      && typeof instance?.id === 'string' && instance.id.length > 0
      && Number.isSafeInteger(instance.pid) && instance.pid > 1 && instance.pid !== process.pid
      && Number.isInteger(instance.port) && instance.port > 0 && instance.port <= 65_535);
    const peerInstance = [...leases.values()].find((peer) => peer.instance)?.instance;
    requireFixture(peerInstance === undefined || (instance.id === peerInstance.id
      && instance.pid === peerInstance.pid && instance.port === peerInstance.port));
    lease.grant = grant;
    lease.instance = instance;
  }

  async function read(lease, response) {
    const upstream = await fetch(`http://127.0.0.1:${lease.instance.port}${RESOURCE}`, {
      headers: { Authorization: `Bearer ${lease.grant}` },
      redirect: 'error',
      signal: AbortSignal.timeout(3_000),
    });
    if (upstream.status === 403) {
      await upstream.body?.cancel();
      response.writeHead(403).end();
      return;
    }
    if (upstream.status !== 200) {
      await upstream.body?.cancel();
      requireFixture(false);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of upstream.body) {
      size += chunk.length;
      requireFixture(size <= 1_024);
      chunks.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requireFixture(data?.service === 'Coremail' && data.evidence === 'synthetic' && Object.keys(data).length === 2);
    response.writeHead(200, { [INSTANCE_HEADER]: String(lease.instance.pid) }).end(VALUE);
  }

  async function requestHandler(request, response, lease) {
    if (request.url !== '/') return response.writeHead(404).end();
    if (terminating || lease === undefined) return response.writeHead(403).end();
    if (request.method === 'PUT' && !lease.request) {
      const sessionId = request.headers[SESSION_HEADER];
      if (typeof sessionId !== 'string' || !UUID.test(sessionId)) return response.writeHead(403).end();
      await activate(lease, sessionId);
      return response.writeHead(204).end();
    }
    if (request.method === 'GET' && lease.grant) {
      await read(lease, response);
      return;
    }
    if (request.method === 'DELETE' && lease.grant && !lease.released) {
      const result = await revoke(lease);
      if (!result.stopped) return response.writeHead(204).end();
      requireFixture(result.last_exit?.instance_id === lease.instance.id);
      await verifyStopped(lease.instance);
      terminating = true;
      response.writeHead(204).end();
      server.close(() => {
        if (stopping) return;
        workerStopped = true;
        process.send({ type: 'worker-stopped' }, (error) => {
          if (error) void stop();
        });
      });
      return;
    }
    response.writeHead(403).end();
  }

  try {
    settings = await fixtureSettings(JSON.parse(await withTimeout(fixture.firstLine, 8_000)), checkout, root, baseEnv);
    requireFixture(!terminating);
    const { installation } = await call('prepare', settings.prepare, 19_000);
    requireFixture(typeof installation?.version === 'string' && installation.version.length > 0
      && typeof installation.install_id === 'string' && TOKEN.test(installation.install_id));
    install = { version: installation.version, install_id: installation.install_id };
    requireFixture(!terminating);
    server = createServer((request, response) => {
      const lease = leases.get(request.headers[LEASE_HEADER]);
      const handle = () => requestHandler(request, response, lease).catch(() => {
        if (!response.headersSent) response.writeHead(500).end();
        else response.destroy();
        void stop();
      });
      if (request.method === 'GET') {
        // Wait for this lease's writes without blocking reads on a peer's activation.
        void (lease?.pendingWrite ?? Promise.resolve()).then(handle);
        return;
      }
      operations = operations.then(handle);
      if (lease) lease.pendingWrite = operations;
    });
    server.on('error', () => { void stop(); });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    process.send({ port: server.address().port, dshHome: settings.env.DSH_HOME }, (error) => {
      if (error) void stop();
    });
  } catch {
    await stop();
  }
}

await run().catch(() => {
  process.exitCode = 1;
  if (process.connected) process.disconnect();
});
