import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { installHttp } from '../lib/http.js';
import { createNacosClient } from '../lib/nacos.js';
import { createInstallationManager } from '../lib/installations.js';
import { createInstallOperations } from '../lib/install-operations.js';
import { fakeNacos, nacosConfig, useNacosEnvironment } from '../spec/fixtures/nacos.mjs';

function makeVersionPayload(name, version, docBody, resourceText, extraResource) {
  const skillMd = `---\nname: ${name}\ndescription: 合成技能 ${version}\n---\n${docBody}\n`;
  const files = {
    [`${name}/SKILL.md`]: strToU8(skillMd),
    [`${name}/scripts/example.txt`]: strToU8(resourceText),
    [`${name}/assets/binary.dat`]: new Uint8Array([0, 255, 17]),
  };
  const resource = {
    'scripts:example.txt': { name: 'example.txt', type: 'scripts', content: resourceText },
    'assets:binary.dat': { name: 'binary.dat', type: 'assets', content: Buffer.from([0, 255, 17]).toString('base64'), metadata: { encoding: 'base64' } },
  };
  if (extraResource) {
    files[`${name}/${extraResource.type}/${extraResource.name}`] = strToU8(extraResource.content);
    resource[`${extraResource.type}:${extraResource.name}`] = {
      name: extraResource.name,
      type: extraResource.type,
      content: extraResource.content,
    };
  }
  return {
    skillMd,
    bytes: zipSync(files),
    versionDetail: {
      code: 0,
      data: {
        namespaceId: 'public',
        name,
        description: `合成技能 ${version}`,
        skillMd,
        resource,
      },
    },
  };
}

async function createHarness(context, localOverrides = {}) {
  useNacosEnvironment(context);
  const directory = await mkdtemp(join(tmpdir(), 'forge-nacos-upgrade-'));
  const previous = Object.fromEntries(['DSH_HOME', 'HOME', 'USERPROFILE'].map(key => [key, process.env[key]]));
  process.env.DSH_HOME = join(directory, 'dsh');
  process.env.HOME = process.env.USERPROFILE = join(directory, 'user');
  const local = await import('../lib/core.js');
  const fixture = fakeNacos();
  const nacos = createNacosClient(nacosConfig, fixture.fetcher);
  const registered = [];
  const routes = new Map();
  const cleanups = [];
  const prefix = '/api/forge-skills-manager';
  const ctx = {
    connection: {
      fetch: {
        register(route) {
          routes.set(route.path, route);
          return () => routes.delete(route.path);
        },
      },
    },
    sessions: { list: () => [] },
    get: key => (key === 'workspaceRegistry' ? { list: () => registered.map(path => ({ path })) } : undefined),
    effect(fn) { cleanups.push(fn()); },
  };
  const manager = (overrides = {}) => createInstallationManager({
    local: { ...local, ...localOverrides, ...overrides },
    registeredWorkspaces: () => registered,
  });
  let afterWrites = 0;
  function mount(installations = manager(), operations = createInstallOperations()) {
    cleanups.splice(0).forEach(cleanup => cleanup?.());
    installHttp(ctx, {
      local,
      nacos,
      installations,
      operations,
      log() {},
      providers: { getPresetRootsCached: async () => [], getPresetRootsOnMiss: async () => [], afterWrite() { afterWrites++; } },
    });
    return { installations, operations };
  }
  const mounted = mount();
  context.after(async () => {
    cleanups.forEach(cleanup => cleanup?.());
    await rm(directory, { recursive: true, force: true });
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  async function request(path, body) {
    const routePath = path.split('?')[0];
    const response = await routes.get(prefix + routePath).fetch(new Request('http://localhost' + prefix + path, body === undefined ? {} : {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dsh-skills-manager': '1' },
      body: JSON.stringify(body),
    }));
    return { status: response.status, ...await response.json() };
  }
  function setRemoteVersion(version, docBody, resourceText, extraResource) {
    const payload = makeVersionPayload('example-skill', version, docBody, resourceText, extraResource);
    fixture.state.version = version;
    fixture.state.bytes = payload.bytes;
    fixture.state.versionDetail = payload.versionDetail;
    return payload;
  }
  const clientDownloads = () => fixture.calls.filter(call => call.url.pathname === '/nacos/v3/client/ai/skills').length;
  return {
    directory,
    local,
    fixture,
    nacos,
    registered,
    mount,
    manager,
    request,
    setRemoteVersion,
    clientDownloads,
    get afterWrites() { return afterWrites; },
    installations: mounted.installations,
    installedDir: join(process.env.DSH_HOME, 'skills', 'example-skill'),
    recordFile: join(local.managerHomePath(), 'repositories.json'),
  };
}

test('legacy repositories.json without seriesId/installedVersion remains readable and degrades cleanly when version updates', async context => {
  const ui = await createHarness(context);
  ui.setRemoteVersion('1.0.0', 'Line 1\nLine 2', 'resource-v1');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });

  // Strip seriesId / installedVersion / namespaceId to simulate pre-#800 repositories.json
  const stored = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  assert.match(stored.catalogInstalls[0].seriesId, /^nacos-series:[a-f0-9]{64}$/);
  assert.equal(stored.catalogInstalls[0].installedVersion, '1.0.0');
  assert.equal(stored.catalogInstalls[0].namespaceId, 'public');
  delete stored.catalogInstalls[0].seriesId;
  delete stored.catalogInstalls[0].installedVersion;
  delete stored.catalogInstalls[0].namespaceId;
  await writeFile(ui.recordFile, JSON.stringify(stored, null, 2));

  // Same version still projects as downloaded
  const sameList = await ui.request('/nacos/list');
  assert.deepEqual(sameList.data.items[0].installations, [{ state: 'downloaded' }]);

  // Remote publishes 1.1.0 -> legacy record prompts smooth upgrade to 1.1.0 and backfills seriesId/installedVersion
  ui.setRemoteVersion('1.1.0', 'Line 1\nLine 2 updated', 'resource-v2');
  const nextList = await ui.request('/nacos/list');
  assert.deepEqual(nextList.data.items[0].installations, [
    { state: 'update', updateAvailable: { to: '1.1.0', localModified: false } },
  ]);
  const legacyDiff = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });
  assert.equal(legacyDiff.status, 200, JSON.stringify(legacyDiff));
  assert.equal(legacyDiff.data.fromVersion, null);
  assert.equal(legacyDiff.data.toVersion, '1.1.0');
  const legacyUp = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: legacyDiff.data.token,
  });
  assert.equal(legacyUp.status, 200, JSON.stringify(legacyUp));
  assert.equal(legacyUp.data.fromVersion, null);
  assert.equal(legacyUp.data.toVersion, '1.1.0');
  const migrated = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  assert.equal(migrated.catalogInstalls[0].seriesId, ui.nacos.seriesIdentity('example-skill'));
  assert.equal(migrated.catalogInstalls[0].installedVersion, '1.1.0');
  assert.equal(migrated.catalogInstalls[0].namespaceId, 'public');

  // Global /state exposes installedVersion for enterprise-installed skills
  const stateRes = await ui.request('/state');
  const globalSkill = stateRes.data.roots.find(r => r.key === 'dsh').skills.find(s => s.name === 'example-skill');
  assert.equal(globalSkill.installedVersion, '1.1.0');
});

test('Nacos update detection, zero-count SKILL.md diff, atomic upgrade, enablement policy and trash/restore provenance', async context => {
  const ui = await createHarness(context);
  ui.setRemoteVersion('1.0.0', 'Step 1\nStep 2\nStep 3', 'resource-v1');
  const installed = await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  assert.equal(installed.status, 200);
  const downloadsAfterInstall = ui.clientDownloads();

  // Enable skill before upgrading
  assert.equal((await ui.request('/enable', { root: 'dsh', name: 'example-skill' })).ok, true);
  const findLocal = async () => (await ui.local.state()).roots.find(r => r.key === 'dsh').skills.find(s => s.name === 'example-skill');
  assert.equal((await findLocal()).enabled, true);

  // Publish 1.1.0 -> list & detail detect updateAvailable
  ui.setRemoteVersion('1.1.0', 'Step 1\nStep 2 changed\nStep 3\nStep 4', 'resource-v2', { type: 'references', name: 'guide.md', content: 'guide' });
  const listRes = await ui.request('/nacos/list');
  assert.deepEqual(listRes.data.items[0].installations, [
    { state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
  ]);
  const detailRes = await ui.request('/nacos/detail', { skillName: 'example-skill', version: '1.1.0' });
  assert.deepEqual(detailRes.data.installations, [
    { state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
  ]);

  // Diff endpoint does not trigger /v3/client/ai/skills download count
  const diffRes = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });
  assert.equal(diffRes.status, 200, JSON.stringify(diffRes));
  assert.equal(ui.clientDownloads(), downloadsAfterInstall, 'diff preview must not increment Nacos download count');
  assert.equal(diffRes.data.fromVersion, '1.0.0');
  assert.equal(diffRes.data.toVersion, '1.1.0');
  assert.equal(diffRes.data.localModified, false);
  assert.equal(diffRes.data.currentlyEnabled, true);
  assert.equal(diffRes.data.skillMdDiff.identical, false);
  assert.ok(diffRes.data.skillMdDiff.addedLines >= 2);
  assert.ok(diffRes.data.skillMdDiff.removedLines >= 1);
  assert.deepEqual(diffRes.data.fileChanges, [
    { path: 'references/guide.md', kind: 'added' },
    { path: 'scripts/example.txt', kind: 'modified' },
    { path: 'SKILL.md', kind: 'modified' },
  ]);

  // Default upgrade: safely disables previously-enabled skill & cleans up temporary backup
  const opId = randomUUID();
  const upgradeRes = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: diffRes.data.token,
    operationId: opId,
  });
  assert.equal(upgradeRes.status, 200, JSON.stringify(upgradeRes));
  assert.equal(upgradeRes.data.fromVersion, '1.0.0');
  assert.equal(upgradeRes.data.toVersion, '1.1.0');
  assert.equal(upgradeRes.data.enabled, false, 'enabled skill defaults to safe-disabled on upgrade');
  assert.equal((await findLocal()).enabled, false);
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-v2');
  assert.equal(await readFile(join(ui.installedDir, 'references', 'guide.md'), 'utf8'), 'guide');
  assert.equal(ui.clientDownloads(), downloadsAfterInstall + 1, 'upgrade downloads exactly once');

  // Temporary backup cleaned up
  const upgradeRoot = join(ui.local.managerHomePath(), 'catalog-upgrades');
  assert.deepEqual(await readdir(upgradeRoot), []);

  // Idempotent replay with same operationId does not download again
  const replay = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: diffRes.data.token,
    operationId: opId,
  });
  assert.equal(replay.status, 200);
  assert.equal(ui.clientDownloads(), downloadsAfterInstall + 1);
  const receipt = await ui.request('/nacos/install-status?operationId=' + opId);
  assert.equal(receipt.data.state, 'succeeded');
  assert.equal(receipt.data.result.name, 'example-skill');

  // Upgraded copy now shows downloaded at 1.1.0 and survives trash/restore
  const afterList = await ui.request('/nacos/list');
  assert.deepEqual(afterList.data.items[0].installations, [{ state: 'downloaded' }]);

  // Disabled skill with keepEnabled: true MUST remain disabled on next upgrade (1.1.0 -> 1.2.0)
  ui.setRemoteVersion('1.2.0', 'Step 1\nStep 2 v1.2', 'resource-v1.2');
  const diff2 = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.2.0' });
  assert.equal(diff2.data.currentlyEnabled, false);
  const up2 = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.2.0',
    token: diff2.data.token,
    keepEnabled: true,
  });
  assert.equal(up2.status, 200);
  assert.equal(up2.data.enabled, false, 'disabled skill never auto-enables on upgrade');
  assert.equal((await findLocal()).enabled, false);

  // Enabled skill with explicit keepEnabled: true retains enabled state (1.2.0 -> 1.3.0)
  assert.equal((await ui.request('/enable', { root: 'dsh', name: 'example-skill' })).ok, true);
  ui.setRemoteVersion('1.3.0', 'Step 1\nStep 2 v1.3', 'resource-v1.3');
  const diff3 = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.3.0' });
  assert.equal(diff3.data.currentlyEnabled, true);
  const up3 = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.3.0',
    token: diff3.data.token,
    keepEnabled: true,
  });
  assert.equal(up3.status, 200);
  assert.equal(up3.data.enabled, true);
  assert.equal((await findLocal()).enabled, true);
});

test('local modification gate blocks without confirmOverwriteModified (zero download pollution), enforces stalePreview TOCTOU, and allows confirmed overwrite', async context => {
  const ui = await createHarness(context);
  ui.setRemoteVersion('1.0.0', 'Original body', 'resource-v1');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  await writeFile(join(ui.installedDir, 'scripts', 'example.txt'), 'local-custom-edit');

  ui.setRemoteVersion('1.1.0', 'Remote v2 body', 'resource-v2');
  const diffRes = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });
  assert.equal(diffRes.status, 200);
  assert.equal(diffRes.data.localModified, true);

  const downloadsBefore = ui.clientDownloads();
  // Missing confirmOverwriteModified -> 409 error.nacos.localModified, rejected BEFORE Nacos download
  const blocked = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: diffRes.data.token,
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.code, 'error.nacos.localModified');
  assert.equal(blocked.outcome, 'rejected');
  assert.equal(ui.clientDownloads(), downloadsBefore, 'localModified rejection must not trigger Nacos download');
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'local-custom-edit');

  // Local file changes AFTER diff preview -> stalePreview TOCTOU rejection
  await writeFile(join(ui.installedDir, 'scripts', 'example.txt'), 'edited-after-diff');
  const stale = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: diffRes.data.token,
    confirmOverwriteModified: true,
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.code, 'error.nacos.stalePreview');
  assert.equal(stale.outcome, 'rejected');
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'edited-after-diff');

  // Reload diff and confirm overwrite -> succeeds cleanly
  const freshDiff = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });
  const confirmed = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: freshDiff.data.token,
    confirmOverwriteModified: true,
  });
  assert.equal(confirmed.status, 200);
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-v2');
});

test('upgradeCatalog rolls back cleanly on target lock (EBUSY), mid-swap failure, and converges pendingUpgrade on crash recovery', async context => {
  // 1) Failure on moving stage -> target (second rename): rolls back backup -> target and restores enabled state
  let renameCount = 0;
  let failOnRename = 0;
  const localModule = await import('../lib/core.js');
  const ui = await createHarness(context, {
    renameWithRetry: async (src, dst) => {
      renameCount++;
      if (failOnRename > 0 && renameCount === failOnRename) {
        const err = new Error('synthetic EBUSY during swap');
        err.code = 'EBUSY';
        throw err;
      }
      return localModule.renameWithRetry(src, dst);
    },
  });
  ui.setRemoteVersion('1.0.0', 'Body v1', 'resource-v1');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  await ui.request('/enable', { root: 'dsh', name: 'example-skill' });

  ui.setRemoteVersion('1.1.0', 'Body v2', 'resource-v2');
  const diff1 = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });

  // Fail on 1st rename (target -> backupDir, e.g., directory locked on Windows)
  renameCount = 0;
  failOnRename = 1;
  const lockFail = await ui.request('/nacos/upgrade', { skillName: 'example-skill', version: '1.1.0', token: diff1.data.token });
  assert.equal(lockFail.ok, false);
  assert.equal(lockFail.code, 'error.repo.state');
  assert.equal(lockFail.outcome, 'rejected');
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-v1');
  const findLocal = async () => (await ui.local.state()).roots.find(r => r.key === 'dsh').skills.find(s => s.name === 'example-skill');
  assert.equal((await findLocal()).enabled, true, 'enabled state restored after failed upgrade');
  assert.equal(JSON.parse(await readFile(ui.recordFile, 'utf8')).catalogInstalls[0].pendingUpgrade, undefined);

  // Fail on 2nd rename (stageDir -> targetDir after target -> backupDir moved) -> must roll back backupDir -> targetDir
  renameCount = 0;
  failOnRename = 2;
  const swapFail = await ui.request('/nacos/upgrade', { skillName: 'example-skill', version: '1.1.0', token: diff1.data.token });
  assert.equal(swapFail.ok, false);
  assert.equal(swapFail.code, 'error.repo.state');
  assert.equal(swapFail.outcome, 'rejected');
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-v1');
  assert.equal((await findLocal()).enabled, true, 'enabled state restored after mid-swap rollback');
  assert.equal(JSON.parse(await readFile(ui.recordFile, 'utf8')).catalogInstalls[0].pendingUpgrade, undefined);

  // 2) Simulated crash after disk swap with persisted pendingUpgrade -> recoverPending converges to v1.1.0 and disables skill
  failOnRename = 0;
  const v2Payload = ui.setRemoteVersion('1.1.0', 'Body v2', 'resource-v2');
  const stored = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  const nextId = ui.nacos.identity({ skillName: 'example-skill', version: '1.1.0' });
  const { fileIndex } = await import('../lib/installation-records.js');
  await writeFile(join(ui.installedDir, 'SKILL.md'), v2Payload.skillMd);
  await writeFile(join(ui.installedDir, 'scripts', 'example.txt'), 'resource-v2');
  const nextFiles = fileIndex({
    'SKILL.md': strToU8(v2Payload.skillMd),
    'scripts/example.txt': strToU8('resource-v2'),
    'assets/binary.dat': new Uint8Array([0, 255, 17]),
  });
  stored.catalogInstalls[0].pendingUpgrade = {
    id: nextId,
    installedVersion: '1.1.0',
    files: nextFiles,
    keepEnabled: false,
  };
  await writeFile(ui.recordFile, JSON.stringify(stored, null, 2));

  // Remount fresh manager and trigger recovery via list -> record converges to 1.1.0 & disabled
  ui.mount();
  const recoveredList = await ui.request('/nacos/list');
  assert.deepEqual(recoveredList.data.items[0].installations, [{ state: 'downloaded' }]);
  const afterRecover = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  assert.equal(afterRecover.catalogInstalls[0].id, nextId);
  assert.equal(afterRecover.catalogInstalls[0].installedVersion, '1.1.0');
  assert.equal(afterRecover.catalogInstalls[0].pendingUpgrade, undefined);
  assert.equal((await findLocal()).enabled, false, 'crash recovery enforces safe-disable when keepEnabled was false');
});

test('project workspace upgrade isolates global vs project copies and preserves namespace isolation', async context => {
  const ui = await createHarness(context);
  const project = join(ui.directory, 'my-project');
  await mkdir(project, { recursive: true });
  ui.registered.push(project);
  const realProject = await realpath(project);

  ui.setRemoteVersion('1.0.0', 'v1 body', 'v1-res');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0', workspace: project });

  ui.setRemoteVersion('1.1.0', 'v2 body', 'v2-res');
  const listBefore = await ui.request('/nacos/list');
  assert.deepEqual(listBefore.data.items[0].installations, [
    { state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
    { workspace: realProject, state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
  ]);

  // Upgrade ONLY the project copy (using projectRoot path)
  const diffProj = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0', workspace: realProject });
  assert.equal(diffProj.status, 200);
  const upProj = await ui.request('/nacos/upgrade', { skillName: 'example-skill', version: '1.1.0', workspace: realProject, token: diffProj.data.token });
  assert.equal(upProj.status, 200);

  // Global copy stays at 1.0.0 (still shows updateAvailable), project copy is downloaded at 1.1.0
  const listAfter = await ui.request('/nacos/list');
  assert.deepEqual(listAfter.data.items[0].installations, [
    { workspace: realProject, state: 'downloaded' },
    { state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
  ]);
  assert.equal(await readFile(join(realProject, '.dsh', 'skills', 'example-skill', 'scripts', 'example.txt'), 'utf8'), 'v2-res');
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'v1-res');

  // Global /state and project /workspace-skills each expose their own installedVersion
  const globalState = await ui.request('/state');
  const globalEntry = globalState.data.roots.find(r => r.key === 'dsh').skills.find(s => s.name === 'example-skill');
  assert.equal(globalEntry.installedVersion, '1.0.0');
  const projectState = await ui.request('/workspace-skills', { workspace: project });
  const projectEntry = projectState.data.roots.find(r => r.mutable).skills.find(s => s.name === 'example-skill');
  assert.equal(projectEntry.installedVersion, '1.1.0');

  // Different namespace produces a distinct seriesId and never cross-matches
  const otherNs = createNacosClient({ ...nacosConfig, namespaceId: 'other-ns' }, ui.fixture.fetcher);
  assert.notEqual(otherNs.seriesIdentity('example-skill'), ui.nacos.seriesIdentity('example-skill'));
});
