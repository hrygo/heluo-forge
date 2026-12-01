/** Run the synthetic lifecycle fixture through the repository's locked DSH. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const fixture = new URL('./fixtures/coremail-s0/', import.meta.url);
const pin = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8').trim();
const nodeVersion = `v${pin('.node-version')}`;
const dshVersion = pin('.dsh-version');
const profiles = ['web', 'heluo-desktop'];

function environment(home) {
  return {
    PATH: [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
    HOME: home,
    USERPROFILE: home,
    DSH_HOME: join(home, 'dsh-home'),
    APPDATA: join(home, 'appdata'),
    LOCALAPPDATA: join(home, 'localappdata'),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_STATE_HOME: join(home, 'state'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_PERMISSION_MODE: 'workspace-write',
    SystemRoot: process.env.SystemRoot,
  };
}

function profileFiles(root) {
  return ['package.json', 'cordis.yml', 'cordis.patch.yml'].map((name) =>
    createHash('sha256').update(readFileSync(join(root, name))).digest('hex'));
}

async function probeProfile(launcher, home, profile) {
  const cwd = join(home, 'workspace');
  mkdirSync(cwd, { recursive: true });
  const resultFile = join(home, 'result.json');
  const disabledMarker = join(home, 'disabled-executed');
  const env = {
    ...environment(home),
    FORGE_COREMAIL_S0_RESULT: resultFile,
    FORGE_COREMAIL_S0_DISABLED_MARKER: disabledMarker,
  };
  const profileArgs = ['--profile', profile, ...(profile === 'web' ? [] : ['--from-default-profile', 'web'])];
  const setup = spawnSync(launcher, [...profileArgs, '--dump-config'], { cwd, env, stdio: 'ignore', timeout: 15_000 });
  assert.equal(setup.status, 0, `could not initialize ${profile}`);
  const root = join(env.DSH_HOME, 'profiles', profile);
  const nativePatch = join(root, 'cordis.patch.yml');
  const initialPatch = readFileSync(nativePatch, 'utf8').split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n').trim();
  const row = '- insert:\n    - id: forge-coremail-s0-native-disabled\n' +
    `      name: ${JSON.stringify(new URL('native-disabled.mjs', fixture).href)}\n      disabled: true\n`;
  assert.equal(initialPatch, '[]', 'the isolated DSH profile already has a custom patch');
  writeFileSync(nativePatch, row);
  const overlay = join(home, 'observer.patch.yml');
  writeFileSync(overlay, '- insert:\n    - id: forge-coremail-s0-observer\n' +
    `      name: ${JSON.stringify(new URL('observer.mjs', fixture).href)}\n`);
  const before = profileFiles(root);
  const daemon = spawn(launcher, ['--profile', profile, '--patch', overlay, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    cwd, env, stdio: 'ignore',
  });
  const exited = new Promise((done) => {
    daemon.once('error', done);
    daemon.once('exit', done);
  });
  try {
    const deadline = Date.now() + 15_000;
    while (!existsSync(resultFile) && daemon.exitCode === null && Date.now() < deadline) await sleep(60);
    assert.ok(existsSync(resultFile), `${profile} did not produce a probe result`);
  } finally {
    if (daemon.pid !== undefined) daemon.kill('SIGTERM');
    const grace = new AbortController();
    try {
      if (await Promise.race([exited.then(() => false), sleep(2_500, true, { signal: grace.signal })])) {
        daemon.kill('SIGKILL');
        await exited;
      }
    } finally {
      grace.abort();
    }
  }
  const result = JSON.parse(readFileSync(resultFile, 'utf8'));
  assert.equal(result.ok, true, result.error);
  assert.equal(result.pid, daemon.pid);
  assert.equal(result.node, nodeVersion);
  assert.equal(existsSync(disabledMarker), false);
  assert.deepEqual(profileFiles(root), before);
  const { ok, pid, node, ...facts } = result;
  return { profile, ...facts, sameHost: true, profileFilesUnchanged: true, disabledPluginExecuted: false };
}

async function main() {
  assert.equal(process.version, nodeVersion);
  assert.equal(process.argv.length, 3, 'usage: node scripts/probe/run-coremail-s0.mjs <path-to-locked-dsh>');
  const dsh = resolve(process.argv[2]);
  const temp = mkdtempSync(join(tmpdir(), 'forge-coremail-s0-'));
  try {
    const versionHome = join(temp, 'version');
    mkdirSync(versionHome);
    const version = spawnSync(dsh, ['--version'], { env: environment(versionHome), encoding: 'utf8', timeout: 10_000 });
    assert.equal(version.status, 0, 'unable to query the DSH version');
    assert.equal(version.stdout.trim(), dshVersion, 'DSH differs from the repository pin');
    const evidence = [];
    for (const profile of profiles) evidence.push(await probeProfile(dsh, join(temp, profile), profile));
    console.log(JSON.stringify({ schema: 'heluo-coremail-s0/1', dsh: dshVersion, node: nodeVersion, evidence }, null, 2));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

await main();
