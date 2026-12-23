import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBundle } from '../../build-enterprise-bundle.mjs';
import { readDshVersion } from '../../lib/dsh-version.mjs';
import { createRuntime } from '../../../services/forge-desktop/src/runtime.mjs';
import { startMockOidc } from '../../../packages/forge-core-iam/test/support/mock-oidc.mjs';
import { employee } from '../../../packages/forge-enterprise-bundle/src/telemetry/collector.mjs';
import { bulkBody } from '../../../packages/forge-enterprise-bundle/src/telemetry/transport.mjs';
import { querySummary, summaryRequest } from '../../../packages/forge-enterprise-bundle/src/telemetry/query.mjs';

async function prepare(request, issuer, password) {
  const now = Date.now();
  const owner = employee({ getSession: () => ({
    principal: { issuer, subject: 'E1001' }, signedIn: true, status: 'ready', accessExpiresAt: now + 3600000,
  }) });
  const ids = [randomUUID(), randomUUID()];
  const events = [];
  const midnight = Math.floor((now + 28800000) / 86400000) * 86400000 - 28800000;
  for (let day = 0; day < 30; day++) {
    function add(event_type, data, device = 0, user_id = owner) {
      events.push({
        event_type, data, user_id, event_id: randomUUID(), install_id: ids[device],
        network_zone: device ? 'dev' : 'office', timestamp: new Date(midnight - day * 86400000).toISOString(),
        schema_version: 1, dsh_version: readDshVersion(),
        app_version: '1.0.0', platform: 'darwin-arm64',
      });
    }
    add('conversation', { session_created_count: 3, user_message_count: 10 });
    add('conversation', { user_message_count: 8 }, 1);
    add('conversation', { user_message_count: 777 }, 0, 'b'.repeat(64));
    for (let i = 0; i < 17; i++) {
      add('task', { task_type: 'turn', duration_ms: 12000 + i * 800, outcome: i === 16 ? 'cancelled' : 'completed' });
      add('model', { model_id: i < 11 ? 'deepseek-v4-pro' : 'team/推理-32B:chat', purpose: 'inference',
        outcome: i === 2 && day % 2 ? 'failed' : 'success', retry_count: 0, first_response_ms: i < 11 ? 1800 : 900,
        ...(i < 2 ? { duration_ms: 1800 + (i ? 10000 : 2000), output_tokens: i ? 300 : 100, decode_ms: i ? 10000 : 2000 } : {}) });
    }
    add('task', { task_type: 'subagent', duration_ms: 90000, outcome: 'completed' });
    for (const [feature_type, feature_id, action, count] of [
      ['skill', 'private:0000000000000000', 'auto', 6], ['skill', 'private:0000000000000000', 'explicit', 1],
      ['skill', 'private:' + String(1 + day % 5).padStart(16, '0'), 'auto', 4], ['tool', 'read', 'call', 38],
      ['business', 'forge_experts.delegate', 'delegate', 2],
    ]) add('usage', { feature_type, feature_id, action, count });
  }
  const indices = summaryRequest(owner, now).path.split('/')[1];
  // The exact UTC month containing now may be empty during the first eight hours of a month.
  const existing = await request('/_cat/indices?format=json');
  for (const name of indices.split(',')) {
    if (!existing.some(row => row.index === name)) await request('/' + name, {});
  }
  const bulk = await request('/_bulk?refresh=true', bulkBody([...events, events[0]]), undefined, 'POST');
  assert.ok(bulk.items.slice(0, -1).every(row => row.create.status === 201));
  assert.equal(bulk.items.at(-1).create.status, 409);
  await request('/_security/role/preview', { indices: [{ names: ['heluo-telemetry-*'], privileges: ['create_doc', 'read'] }] });
  await request('/_security/user/stats-probe', { password, roles: ['preview'] });
  const data = await querySummary((path, body) => request(path, body, 'stats-probe:' + password, 'POST'), owner, undefined, now);
  assert.deepEqual([data.today, data.last7Days, data.last30Days].map(p => p.overview.messages), [18, 126, 540]);
  assert.deepEqual([data.today, data.last7Days, data.last30Days].map(p => p.overview.skillKinds), [2, 6, 6]);
  assert.deepEqual([data.today, data.last7Days, data.last30Days].map(p => p.overview.processingMs), [288000, 2016000, 8640000]);
  assert.equal(data.last7Days.tasks.completed, 112);
  assert.equal(data.last7Days.models[0].calls, 77);
  for (const period of [data.today, data.last7Days, data.last30Days]) {
    assert.equal(period.models[0].outputTokensPerSecond, 400 / 12);
    assert.equal(period.models[1].outputTokensPerSecond, null);
  }
  assert.equal(data.last7Days.models[1].id, 'team/推理-32B:chat');
  assert.deepEqual(data.today.usage, { tools: 38, skills: 11, experts: 2 });
  console.log('Stats: two devices, another owner, duplicate delivery, three windows OK');
}

export async function preview(request, smoke, port = 19200) {
  const mock = await startMockOidc();
  const root = mkdtempSync(join(tmpdir(), 'forge-stats-'));
  const reader = randomUUID();
  const node = { clusterNodes: 'http://127.0.0.1:' + port };
  const telemetry = { clusterName: 'heluo-telemetry-test', dev: node, office: node };
  let host, electron;
  const dsh = process.env.DSH_BIN || 'dsh';
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
    DSH_HOME: root, HELUO_FORGE_STORE_DIRECTORY: join(root, 'credentials'), DSH_TELEMETRY_MODE: 'DISABLED',
    pnpm_config_offline: 'true', pnpm_config_store_dir: join(root, 'store'), pnpm_config_ignore_scripts: 'true',
  };
  const profile = 'heluo-desktop';
  const dir = join(root, 'profiles', profile);
  const patch = fileURLToPath(new URL('../../../services/forge-desktop/src/foundation-web.patch.yml', import.meta.url));
  const runtime = createRuntime({
    spawn() {
      const child = spawn(dsh, ['--profile', profile, '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
        cwd: root, env: { ...env, HELUO_IAM_DESKTOP: '1' }, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'ipc'],
      });
      host = child;
      child.on('message', message => {
        if (message?.channel === 'heluo-telemetry/1' && message.type === 'hello') {
          child.send({ channel: message.channel, type: 'start', config: telemetry, key: 'a'.repeat(64) });
        }
        if (message?.type === 'stats-probe-recorded') electron?.send(message);
      });
      child.stdio[3].end(reader);
      return {
        output: child.stdout, errors: child.stderr, kill: signal => child.kill(signal),
        exited: once(child, 'exit').then(([code, signal]) => ({ code, signal })),
      };
    },
  });
  try {
    const run = (...args) => execFileSync(dsh, args, { env, cwd: root, encoding: 'utf8', timeout: 40000 });
    assert.equal(run('--version').trim(), readDshVersion());
    await prepare(request, mock.issuer, reader);
    run('--profile', profile, '--from-default-profile', 'web', '--dump-config');
    const base = '@heluo/forge-enterprise-bundle';
    const { tarball } = buildBundle({ entry: base, destination: join(root, 'dist') });
    run('plugin', '--profile', profile, 'add', tarball, '--offline', '--ignore-scripts');
    const fixture = join(dir, 'node_modules', 'stats-preview');
    mkdirSync(fixture, { recursive: true });
    copyFileSync(new URL('host.mjs', import.meta.url), join(fixture, 'host.mjs'));
    writeFileSync(join(fixture, 'package.json'), JSON.stringify({
      name: 'stats-preview', version: '1.0.0', type: 'module', main: './host.mjs',
      exports: { '.': './host.mjs', './package.json': './package.json' },
    }));
    const manifest = join(dir, 'package.json');
    const pkg = JSON.parse(readFileSync(manifest));
    pkg.dsh.profile.bundles = [...new Set([...pkg.dsh.profile.bundles, base])];
    writeFileSync(manifest, JSON.stringify(pkg));
    writeFileSync(join(dir, '.heluo-enterprise-config.json'), JSON.stringify({
      schema: 'heluo-enterprise-config/1', config: { telemetry },
    }));
    writeFileSync(join(dir, '.heluo-network-zone.json'), JSON.stringify({
      schema: 1, zone: 'office', detectedAt: new Date().toISOString(),
      entries: { dev: 'https://dev.corp.example', office: 'https://office.corp.example' },
    }));
    writeFileSync(join(dir, 'cordis.patch.yml'), JSON.stringify([
      { id: 'heluo-iam', config: {
        clientId: 'dsh-desktop', callbackPort: 0, issuer: mock.issuer, authorizationEndpoint: mock.issuer + '/authorize',
        tokenEndpoint: mock.issuer + '/token', jwksUri: mock.issuer + '/jwks', revocationEndpoint: mock.issuer + '/revoke',
      } },
      { insert: [{ id: 'stats-preview', name: 'stats-preview', config: { exerciseActivity: smoke } }] },
    ]));
    const launch = await runtime.start();
    const executable = process.env.ELECTRON_BIN || createRequire(new URL('../../../services/forge-desktop/package.json', import.meta.url))('electron');
    const screenshots = smoke && process.argv.includes('--screenshots') ? mkdtempSync(join(tmpdir(), 'forge-stats-images-')) : null;
    electron = spawn(executable, ['--lang=zh-CN', fileURLToPath(new URL('window.cjs', import.meta.url)), '--user-data-dir=' + join(root, 'userData')], {
      cwd: root, env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    electron.on('message', message => {
      if (message?.type === 'stats-probe-turn') host.send(message);
    });
    electron.send({ launch: launch.href, issuer: mock.issuer, smoke, screenshots });
    const [code] = await once(electron, 'exit');
    assert.equal(code, 0, 'Electron preview failed');
    if (screenshots) console.log('Synthetic screenshots:', screenshots);
  } finally {
    await runtime.stop();
    await mock.close();
    rmSync(root, { recursive: true, force: true });
  }
}
