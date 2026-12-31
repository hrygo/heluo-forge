import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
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
    get: key => (key === 'workspaceRegistry' ? { list: () => registered.map((_, idx) => ({ id: 'ws-' + idx, defaultEnvironmentId: 'env-' + idx })), environments: { get: id => { const idx = Number(String(id).replace('env-', '')); return Number.isInteger(idx) && registered[idx] ? { id, resources: [{ kind: 'dir', path: registered[idx] }] } : undefined; } } } : undefined),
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

test('legacy repositories.json without seriesId/installedVersion degrades to versionUnknown and refuses blind upgrade', async context => {
  const ui = await createHarness(context);
  ui.setRemoteVersion('1.0.0', 'Line 1\nLine 2', 'resource-v1');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  const downloadsAfterInstall = ui.clientDownloads();

  // Verify normal install exposes installedVersion in /state
  const stateBeforeStrip = await ui.request('/state');
  const skillWithVersion = stateBeforeStrip.data.roots.find(r => r.key === 'dsh').skills.find(s => s.name === 'example-skill');
  assert.equal(skillWithVersion.installedVersion, '1.0.0');

  // Strip seriesId / installedVersion / namespaceId to simulate pre-#800 repositories.json
  const stored = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  assert.match(stored.catalogInstalls[0].seriesId, /^nacos-series:[a-f0-9]{64}$/);
  assert.equal(stored.catalogInstalls[0].installedVersion, '1.0.0');
  assert.equal(stored.catalogInstalls[0].namespaceId, 'public');
  delete stored.catalogInstalls[0].seriesId;
  delete stored.catalogInstalls[0].installedVersion;
  delete stored.catalogInstalls[0].namespaceId;
  await writeFile(ui.recordFile, JSON.stringify(stored, null, 2));

  // Same version still projects as downloaded (exact id verifies base + namespace + name + version)
  const sameList = await ui.request('/nacos/list');
  assert.deepEqual(sameList.data.items[0].installations, [{ state: 'downloaded' }]);

  // Remote publishes 1.1.0 -> legacy record degrades to state: "legacy", versionUnknown: true and refuses diff/upgrade
  ui.setRemoteVersion('1.1.0', 'Line 1\nLine 2 updated', 'resource-v2');
  const nextList = await ui.request('/nacos/list');
  assert.deepEqual(nextList.data.items[0].installations, [
    { state: 'legacy', versionUnknown: true },
  ]);
  const legacyDiff = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });
  assert.equal(legacyDiff.status, 409, JSON.stringify(legacyDiff));
  assert.equal(legacyDiff.ok, false);
  assert.equal(legacyDiff.code, 'error.repo.invalid');

  const legacyUp = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: 'a'.repeat(64),
  });
  assert.equal(legacyUp.status, 409, JSON.stringify(legacyUp));
  assert.equal(legacyUp.ok, false);
  assert.equal(legacyUp.code, 'error.repo.invalid');
  assert.equal(ui.clientDownloads(), downloadsAfterInstall, 'refusing legacy upgrade must not increment Nacos download count');
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-v1', 'legacy local files must remain untouched');

  // Cross-origin legacy record (different Nacos server/namespace hash) also cannot be blindly upgraded
  const foreignRecord = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  foreignRecord.catalogInstalls[0].id = 'nacos:' + 'f'.repeat(64);
  await writeFile(ui.recordFile, JSON.stringify(foreignRecord, null, 2));
  const foreignList = await ui.request('/nacos/list');
  assert.deepEqual(foreignList.data.items[0].installations, [{ state: 'legacy', versionUnknown: true }]);
  const foreignDiff = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });
  assert.equal(foreignDiff.status, 409);
  assert.equal(foreignDiff.code, 'error.repo.invalid');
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
    remoteDigest: diffRes.data.remoteDigest,
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.code, 'error.nacos.localModified');
  assert.equal(blocked.outcome, 'rejected');
  assert.equal(ui.clientDownloads(), downloadsBefore, 'localModified rejection must not trigger Nacos download');
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'local-custom-edit');

  // Local file changes AFTER diff preview -> stalePreview TOCTOU rejection (even without confirmOverwriteModified)
  await writeFile(join(ui.installedDir, 'scripts', 'example.txt'), 'edited-after-diff');
  const stale = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: diffRes.data.token,
    remoteDigest: diffRes.data.remoteDigest,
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
    remoteDigest: freshDiff.data.remoteDigest,
    confirmOverwriteModified: true,
  });
  assert.equal(confirmed.status, 200);
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-v2');
});

test('clean preview mutated on disk before submit returns stalePreview (not localModified) without polluting Nacos downloads', async context => {
  const ui = await createHarness(context);
  ui.setRemoteVersion('1.0.0', 'Original clean body', 'resource-v1');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });

  ui.setRemoteVersion('1.1.0', 'Remote v2 body', 'resource-v2');
  const diffRes = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });
  assert.equal(diffRes.status, 200);
  assert.equal(diffRes.data.localModified, false);

  // Mutate the local file AFTER diff preview while the confirmation UI has no overwrite checkbox
  const skillMdPath = join(ui.installedDir, 'SKILL.md');
  const original = await readFile(skillMdPath, 'utf8');
  await writeFile(skillMdPath, `${original}\n<!-- edited after preview -->\n`);

  const downloadsBefore = ui.clientDownloads();
  const stale = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: diffRes.data.token,
    remoteDigest: diffRes.data.remoteDigest,
    confirmOverwriteModified: false,
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.code, 'error.nacos.stalePreview');
  assert.equal(stale.outcome, 'rejected');
  assert.equal(ui.clientDownloads(), downloadsBefore, 'stalePreview rejection in preflight must not trigger Nacos download');
  assert.match(await readFile(skillMdPath, 'utf8'), /edited after preview/);

  // Invalid remoteDigest format is rejected cleanly with 400
  const invalid = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: diffRes.data.token,
    remoteDigest: 'not-a-digest',
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.code, 'error.nacos.query');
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

  // 1.5) Step-6 final state write failure rolls back disk AND strips keys absent from previousRecord
  failOnRename = 0;
  const beforeCommitFail = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  delete beforeCommitFail.catalogInstalls[0].disabledOnInstall;
  delete beforeCommitFail.catalogInstalls[0].namespaceId;
  await writeFile(ui.recordFile, JSON.stringify(beforeCommitFail, null, 2));
  const diffCommitFail = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });
  const originalFsRename = fs.rename;
  let stateWriteCount = 0;
  fs.rename = async (src, dst) => {
    if (String(dst) === ui.recordFile) {
      stateWriteCount++;
      // 1st write: step-3 pendingUpgrade intent; 2nd write: step-6 commit (fail); 3rd write: rollback cleanup (allow)
      if (stateWriteCount === 2) {
        const err = new Error('synthetic EIO on final state commit');
        err.code = 'EIO';
        throw err;
      }
    }
    return originalFsRename(src, dst);
  };
  let commitFailRes;
  try {
    commitFailRes = await ui.request('/nacos/upgrade', { skillName: 'example-skill', version: '1.1.0', token: diffCommitFail.data.token });
  } finally {
    fs.rename = originalFsRename;
  }
  assert.equal(commitFailRes.ok, false);
  assert.equal(commitFailRes.code, 'error.repo.state');
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-v1', 'disk rolled back to v1.0.0');
  assert.equal((await findLocal()).enabled, true, 'enabled state restored after step-6 commit failure rollback');
  const afterCommitRollback = JSON.parse(await readFile(ui.recordFile, 'utf8')).catalogInstalls[0];
  assert.equal(afterCommitRollback.installedVersion, '1.0.0', 'record version rolled back to v1.0.0');
  assert.equal(afterCommitRollback.pendingUpgrade, undefined);
  assert.equal('disabledOnInstall' in afterCommitRollback, false, 'newly-added disabledOnInstall must be deleted on rollback');
  assert.equal('namespaceId' in afterCommitRollback, false, 'newly-added namespaceId must be deleted on rollback');
  const listAfterCommitRollback = await ui.request('/nacos/list');
  assert.deepEqual(listAfterCommitRollback.data.items[0].installations, [
    { state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
  ], 'updateAvailable remains visible after rollback');

  // 2) Simulated crash BEFORE disk swap (after disable) -> recoverPending clears pendingUpgrade and emits recovery warning
  const v2Payload = ui.setRemoteVersion('1.1.0', 'Body v2', 'resource-v2');
  const nextId = ui.nacos.identity({ skillName: 'example-skill', version: '1.1.0' });
  const { fileIndex, signature } = await import('../lib/installation-records.js');
  const nextFiles = fileIndex({
    'SKILL.md': strToU8(v2Payload.skillMd),
    'scripts/example.txt': strToU8('resource-v2'),
    'assets/binary.dat': new Uint8Array([0, 255, 17]),
  });
  const preSwapStored = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  preSwapStored.catalogInstalls[0].pendingUpgrade = {
    id: nextId,
    seriesId: ui.nacos.seriesIdentity('example-skill'),
    installedVersion: '1.1.0',
    namespaceId: 'public',
    files: nextFiles,
    previousDiskFingerprint: signature(preSwapStored.catalogInstalls[0].files),
    keepEnabled: false,
  };
  await writeFile(ui.recordFile, JSON.stringify(preSwapStored, null, 2));
  ui.mount();
  const listAfterPreSwapCrash = await ui.request('/nacos/list');
  assert.deepEqual(listAfterPreSwapCrash.data.items[0].installations, [
    { state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
  ]);
  const stateAfterPreSwapCrash = await ui.request('/state');
  assert.ok(
    stateAfterPreSwapCrash.data.warnings.some(w => w.code === 'warning.nacos.upgradeInterrupted' && w.params?.name === 'example-skill'),
    `expected warning.nacos.upgradeInterrupted in /state warnings, got: ${JSON.stringify(stateAfterPreSwapCrash.data.warnings)}`,
  );

  // 3) Simulated crash AFTER disk swap with persisted pendingUpgrade -> recoverPending converges to v1.1.0, sets disabledOnInstall and disables skill
  const stored = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  await writeFile(join(ui.installedDir, 'SKILL.md'), v2Payload.skillMd);
  await writeFile(join(ui.installedDir, 'scripts', 'example.txt'), 'resource-v2');
  stored.catalogInstalls[0].pendingUpgrade = {
    id: nextId,
    installedVersion: '1.1.0',
    files: nextFiles,
    keepEnabled: false,
  };
  await writeFile(ui.recordFile, JSON.stringify(stored, null, 2));

  // Remount fresh manager and trigger recovery via list -> record converges to 1.1.0, disabledOnInstall=true & disabled
  ui.mount();
  const recoveredList = await ui.request('/nacos/list');
  assert.deepEqual(recoveredList.data.items[0].installations, [{ state: 'downloaded' }]);
  const afterRecover = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  assert.equal(afterRecover.catalogInstalls[0].id, nextId);
  assert.equal(afterRecover.catalogInstalls[0].installedVersion, '1.1.0');
  assert.equal(afterRecover.catalogInstalls[0].disabledOnInstall, true, 'crash recovery sets disabledOnInstall=true consistently with normal upgrade');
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

test('trash deduplicates identical content, records version/localModified metadata, and marks active restore conflicts', async context => {
  const ui = await createHarness(context);
  const project = join(ui.directory, 'trash-proj');
  await mkdir(project, { recursive: true });
  ui.registered.push(project);

  ui.setRemoteVersion('1.0.0', 'Trash body v1', 'res-v1');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });

  // 1) First delete creates one Trash entry with enterprise version & localModified=false
  const del1 = await ui.request('/delete', { root: 'dsh', name: 'example-skill' });
  assert.equal(del1.ok, true, JSON.stringify(del1));
  const state1 = await ui.request('/state');
  assert.equal(state1.data.trash.length, 1);
  const firstTrash = state1.data.trash[0];
  assert.equal(firstTrash.originType, 'enterprise');
  assert.equal(firstTrash.skillVersion, '1.0.0');
  assert.equal(firstTrash.localModified, false);
  assert.equal(Boolean(firstTrash.restoreConflict), false);

  // 2) Reinstall same skill -> Trash count stays 1, and existing Trash entry reports restoreConflict=true
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  const stateWhileActive = await ui.request('/state');
  assert.equal(stateWhileActive.data.trash.length, 1);
  assert.equal(stateWhileActive.data.trash[0].restoreConflict, true, 'active same-name copy marks Trash entry as restoreConflict');

  // 3) Delete identical unmodified reinstall -> merges into existing Trash entry (count stays 1, deletedAt updated, no duplicate catalog record)
  await new Promise(resolve => setTimeout(resolve, 15));
  const del2 = await ui.request('/delete', { root: 'dsh', name: 'example-skill' });
  assert.equal(del2.ok, true, JSON.stringify(del2));
  assert.equal(del2.data.id, firstTrash.id, 'identical content must merge into existing Trash entry');
  assert.equal(del2.data.merged, true);
  assert.notEqual(del2.data.deletedAt, firstTrash.deletedAt, 'merged Trash entry updates deletedAt');
  const state2 = await ui.request('/state');
  assert.equal(state2.data.trash.length, 1, 'repeated uninstall of identical skill must not accumulate duplicate Trash entries');
  assert.equal(Boolean(state2.data.trash[0].restoreConflict), false);
  const storedAfterMerge = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  assert.equal(storedAfterMerge.catalogInstalls.filter(r => typeof r !== 'string' && r.name === 'example-skill').length, 1, 'merged uninstall does not duplicate catalogInstalls');

  // 4) Reinstall, modify local file, then delete -> different fingerprint creates a 2nd entry with localModified=true
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  await writeFile(join(ui.installedDir, 'scripts', 'example.txt'), 'local-modified-res');
  const del3 = await ui.request('/delete', { root: 'dsh', name: 'example-skill' });
  assert.equal(del3.ok, true);
  assert.notEqual(del3.data.id, firstTrash.id, 'locally modified copy must be preserved as a separate Trash entry');
  const state3 = await ui.request('/state');
  assert.equal(state3.data.trash.length, 2);
  const modifiedEntry = state3.data.trash.find(item => item.id === del3.data.id);
  const cleanEntry = state3.data.trash.find(item => item.id === firstTrash.id);
  assert.equal(modifiedEntry.originType, 'enterprise');
  assert.equal(modifiedEntry.skillVersion, '1.0.0');
  assert.equal(modifiedEntry.localModified, true);
  assert.equal(cleanEntry.localModified, false);

  // Restore modified entry -> active copy restored and remaining clean Trash entry now shows restoreConflict=true
  const restored = await ui.request('/trash-restore', { id: modifiedEntry.id });
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'local-modified-res');
  const stateAfterRestore = await ui.request('/state');
  assert.equal(stateAfterRestore.data.trash.length, 1);
  assert.equal(stateAfterRestore.data.trash[0].id, cleanEntry.id);
  assert.equal(stateAfterRestore.data.trash[0].restoreConflict, true);

  // 5) Plain local skill deduplication: identical content merges, edited content stays separate
  await ui.request('/create', { root: 'dsh', name: 'plain-local', description: 'Local skill', body: '# Local v1' });
  const localDel1 = await ui.request('/delete', { root: 'dsh', name: 'plain-local' });
  await ui.request('/create', { root: 'dsh', name: 'plain-local', description: 'Local skill', body: '# Local v1' });
  const localDel2 = await ui.request('/delete', { root: 'dsh', name: 'plain-local' });
  assert.equal(localDel2.data.id, localDel1.data.id, 'plain local skill with identical content merges in Trash');
  await ui.request('/create', { root: 'dsh', name: 'plain-local', description: 'Local skill', body: '# Local v2' });
  const localDel3 = await ui.request('/delete', { root: 'dsh', name: 'plain-local' });
  assert.notEqual(localDel3.data.id, localDel1.data.id, 'plain local skill with different content keeps a separate Trash entry');

  // 6) Project-scope Trash restoreConflict is detected via registeredWorkspaces even when /state has no active session cwd
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0', workspace: project });
  const projDel = await ui.request('/delete', { workspace: project, name: 'example-skill' });
  assert.equal(projDel.ok, true);
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0', workspace: project });
  const projState = await ui.request('/state');
  const projTrash = projState.data.trash.find(item => item.id === projDel.data.id);
  assert.ok(projTrash, 'project Trash entry present in /state');
  assert.equal(projTrash.restoreConflict, true, 'project Trash entry detects active conflict across registeredWorkspaces');
});

test('POST /nacos/install honors enableAfterInstall boolean and rejects invalid values', async t => {
  const ui = await createHarness(t);
  ui.setRemoteVersion('1.0.0', 'Install enable test', 'res-v1');

  // Invalid non-boolean rejected with 400
  const invalid = await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0', root: 'dsh', enableAfterInstall: 'yes' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.code, 'error.nacos.query');

  // enableAfterInstall: true -> installs enabled
  const enabledRes = await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0', root: 'dsh', enableAfterInstall: true });
  assert.equal(enabledRes.status, 200, JSON.stringify(enabledRes));
  assert.equal(enabledRes.data.enabled, true);
  const stateEnabled = await ui.request('/state');
  const dshRoot1 = stateEnabled.data.roots.find(r => r.key === 'dsh');
  assert.equal(dshRoot1.skills.find(s => s.name === 'example-skill').enabled, true);

  // Move to Trash, then install with enableAfterInstall: false -> installs disabled
  assert.equal((await ui.request('/delete', { root: 'dsh', name: 'example-skill' })).ok, true);
  const disabledRes = await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0', root: 'dsh', enableAfterInstall: false });
  assert.equal(disabledRes.status, 200, JSON.stringify(disabledRes));
  assert.equal(disabledRes.data.enabled, false);
  const stateDisabled = await ui.request('/state');
  const dshRoot2 = stateDisabled.data.roots.find(r => r.key === 'dsh');
  assert.equal(dshRoot2.skills.find(s => s.name === 'example-skill').enabled, false);
});

const exists = async path => { try { await fs.lstat(path); return true; } catch { return false; } };
const localSkillState = async ui => (await ui.local.state()).roots.find(r => r.key === 'dsh').skills.find(s => s.name === 'example-skill');
const storedCatalogRecords = async ui => JSON.parse(await readFile(ui.recordFile, 'utf8')).catalogInstalls;

/** 按升级中断后的磁盘现场构造状态：目标位空缺或留有未知内容，原版本在临时备份、新版本在暂存目录。 */
async function interruptUpgrade(ui, version, { target, backup, stage }) {
  const { fileIndex, signature } = await import('../lib/installation-records.js');
  const payload = ui.setRemoteVersion(version, `Body ${version}`, `resource-${version}`);
  const nextFiles = fileIndex({
    'SKILL.md': strToU8(payload.skillMd),
    'scripts/example.txt': strToU8(`resource-${version}`),
    'assets/binary.dat': new Uint8Array([0, 255, 17]),
  });
  const stored = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  stored.catalogInstalls[0].pendingUpgrade = {
    id: ui.nacos.identity({ skillName: 'example-skill', version }),
    seriesId: ui.nacos.seriesIdentity('example-skill'),
    installedVersion: version,
    namespaceId: 'public',
    files: nextFiles,
    previousDiskFingerprint: signature(stored.catalogInstalls[0].files),
    keepEnabled: true,
  };
  await writeFile(ui.recordFile, JSON.stringify(stored, null, 2));
  const upgradeRoot = join(ui.local.managerHomePath(), 'catalog-upgrades');
  const write = async (dir, skillMd, resource) => {
    await mkdir(join(dir, 'scripts'), { recursive: true });
    await mkdir(join(dir, 'assets'), { recursive: true });
    await writeFile(join(dir, 'SKILL.md'), skillMd);
    await writeFile(join(dir, 'scripts', 'example.txt'), resource);
    await writeFile(join(dir, 'assets', 'binary.dat'), new Uint8Array([0, 255, 17]));
  };
  if (backup) {
    await write(join(upgradeRoot, '.backup-11111111-1111-4111-8111-111111111111'), '---\nname: example-skill\ndescription: 合成技能 1.0.0\n---\nBody 1.0.0\n', 'resource-1.0.0');
    await rm(ui.installedDir, { recursive: true });
  }
  if (stage) await write(join(upgradeRoot, '.stage-22222222-2222-4222-8222-222222222222'), payload.skillMd, `resource-${version}`);
  if (target === 'unknown') {
    await mkdir(join(ui.installedDir, 'notes'), { recursive: true });
    await writeFile(join(ui.installedDir, 'notes', 'user.txt'), 'written after the crash');
  }
  return upgradeRoot;
}

test('升级在两次目录移动之间中断：重启后按摘要把临时备份里的原版本放回原位、清掉升级意图，之后可以正常升级', async context => {
  const ui = await createHarness(context);
  ui.setRemoteVersion('1.0.0', 'Body 1.0.0', 'resource-1.0.0');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  const upgradeRoot = await interruptUpgrade(ui, '1.1.0', { backup: true, stage: true });

  ui.mount();
  assert.deepEqual((await ui.request('/nacos/list')).data.items[0].installations, [
    { state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
  ]);
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-1.0.0', '原版本回到原位');
  const record = (await storedCatalogRecords(ui))[0];
  assert.equal(record.pendingUpgrade, undefined);
  assert.equal(record.installedVersion, '1.0.0');
  const warnings = (await ui.request('/state')).data.warnings;
  assert.ok(warnings.some(w => w.code === 'warning.nacos.upgradeInterrupted' && w.params?.name === 'example-skill'), JSON.stringify(warnings));
  assert.deepEqual(await readdir(upgradeRoot), [], '新版暂存副本已清理，临时备份已回位');

  const diff = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });
  assert.equal((await ui.request('/nacos/upgrade', { skillName: 'example-skill', version: '1.1.0', token: diff.data.token })).status, 200);
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-1.1.0');
});

test('升级中断后目标位留有未知内容时不覆盖：原版本仍在临时备份，记录保持待确认', async context => {
  const ui = await createHarness(context);
  ui.setRemoteVersion('1.0.0', 'Body 1.0.0', 'resource-1.0.0');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  const upgradeRoot = await interruptUpgrade(ui, '1.1.0', { backup: true, target: 'unknown' });

  ui.mount();
  assert.deepEqual((await ui.request('/nacos/list')).data.items[0].installations, [{ state: 'pending' }]);
  assert.equal(await readFile(join(ui.installedDir, 'notes', 'user.txt'), 'utf8'), 'written after the crash', '未知内容原样保留');
  assert.ok((await storedCatalogRecords(ui))[0].pendingUpgrade, '无法判定时不猜测');
  assert.equal((await readdir(upgradeRoot)).filter(name => name.startsWith('.backup-')).length, 1, '原版本仍在临时备份里等待人工核对');
});

test('升级替换失败且自动回滚也失败：重启后恢复原版本，待确认请求经核对转为明确拒绝，同一目标可以重试', async context => {
  let renameCount = 0;
  const failing = new Set();
  const localModule = await import('../lib/core.js');
  const ui = await createHarness(context, {
    renameWithRetry: async (src, dst) => {
      renameCount += 1;
      if (failing.has(renameCount)) throw Object.assign(new Error('synthetic EBUSY during swap'), { code: 'EBUSY' });
      return localModule.renameWithRetry(src, dst);
    },
  });
  ui.setRemoteVersion('1.0.0', 'Body 1.0.0', 'resource-1.0.0');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  await ui.request('/enable', { root: 'dsh', name: 'example-skill' });
  ui.setRemoteVersion('1.1.0', 'Body 1.1.0', 'resource-1.1.0');
  const diff = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });

  // 第 2 次（暂存目录到目标位）与第 3 次（备份回目标位的回滚）移动都失败
  renameCount = 0;
  failing.add(2);
  failing.add(3);
  const operationId = randomUUID();
  const broken = await ui.request('/nacos/upgrade', { skillName: 'example-skill', version: '1.1.0', token: diff.data.token, operationId });
  assert.equal(broken.outcome, 'pending', JSON.stringify(broken));
  assert.equal(broken.code, 'error.repo.installState');
  assert.equal((await ui.request('/nacos/install-status?operationId=' + operationId)).data.state, 'pending', '磁盘未收敛前不能推断结果');
  assert.equal((await storedCatalogRecords(ui))[0].pendingUpgrade.installedVersion, '1.1.0');

  // 重启后的第一次读取：原版本回到原位、意图清掉；此时同一目标的升级仍被尚未核对的请求挡住
  ui.mount();
  assert.deepEqual((await ui.request('/nacos/list')).data.items[0].installations, [
    { state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
  ]);
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-1.0.0');
  const blocked = await ui.request('/nacos/upgrade', { skillName: 'example-skill', version: '1.1.0', token: diff.data.token, operationId: randomUUID() });
  assert.equal(blocked.code, 'error.proto.busy', JSON.stringify(blocked));

  // 核对结果：能证明升级没有发生，转为明确拒绝，不再挡住重试
  const outcome = await ui.request('/nacos/install-status?operationId=' + operationId);
  assert.equal(outcome.data.state, 'rejected', JSON.stringify(outcome));
  assert.equal(outcome.data.code, 'error.repo.state');
  assert.equal((await ui.request('/nacos/upgrade', { skillName: 'example-skill', version: '1.1.0', token: diff.data.token, operationId: randomUUID() })).status, 200);
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-1.1.0');
});

test('升级回滚成功但意图清理写入失败：按明确拒绝返回，重试时预检先收敛残留意图', async context => {
  let renameCount = 0;
  const localModule = await import('../lib/core.js');
  const ui = await createHarness(context, {
    renameWithRetry: async (src, dst) => {
      renameCount += 1;
      if (renameCount === 1) throw Object.assign(new Error('synthetic EBUSY'), { code: 'EBUSY' });
      return localModule.renameWithRetry(src, dst);
    },
  });
  ui.setRemoteVersion('1.0.0', 'Body 1.0.0', 'resource-1.0.0');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  await ui.request('/enable', { root: 'dsh', name: 'example-skill' });
  ui.setRemoteVersion('1.1.0', 'Body 1.1.0', 'resource-1.1.0');
  const diff = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });

  const originalRename = fs.rename;
  let stateWrites = 0;
  fs.rename = async (src, dst) => {
    // 第 1 次写升级意图成功；回滚后的清理写入失败
    if (String(dst) === ui.recordFile && ++stateWrites === 2) throw Object.assign(new Error('synthetic disk full'), { code: 'ENOSPC' });
    return originalRename(src, dst);
  };
  let rejected;
  try {
    rejected = await ui.request('/nacos/upgrade', { skillName: 'example-skill', version: '1.1.0', token: diff.data.token, operationId: randomUUID() });
  } finally {
    fs.rename = originalRename;
  }
  assert.equal(rejected.outcome, 'rejected', JSON.stringify(rejected));
  assert.equal(rejected.code, 'error.repo.state');
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-1.0.0');
  assert.equal((await localSkillState(ui)).enabled, true, '启用状态已恢复');
  assert.ok((await storedCatalogRecords(ui))[0].pendingUpgrade, '清理写入失败时意图仍留在磁盘上');

  // 不经过任何页面刷新直接重试
  const retried = await ui.request('/nacos/upgrade', { skillName: 'example-skill', version: '1.1.0', token: diff.data.token, operationId: randomUUID() });
  assert.equal(retried.status, 200, JSON.stringify(retried));
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-1.1.0');
});

test('合并卸载的来源记录清理写入失败：下一次读取对照回收站同内容记录收尾，不留下悬空记录', async context => {
  const ui = await createHarness(context);
  ui.setRemoteVersion('1.0.0', 'Trash body v1', 'res-v1');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  const first = await ui.request('/delete', { root: 'dsh', name: 'example-skill' });
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });

  const originalRename = fs.rename;
  let writes = 0;
  fs.rename = async (src, dst) => {
    // 第 1 次写回收事务记录成功；并入既有条目后的来源记录清理写入失败
    if (String(dst) === ui.recordFile && ++writes === 2) throw Object.assign(new Error('synthetic disk full'), { code: 'ENOSPC' });
    return originalRename(src, dst);
  };
  let merged;
  try {
    merged = await ui.request('/delete', { root: 'dsh', name: 'example-skill' });
  } finally {
    fs.rename = originalRename;
  }
  assert.equal(merged.ok, true, JSON.stringify(merged));
  assert.equal(merged.data.merged, true);
  assert.equal(merged.data.id, first.data.id, '并入回收站里已有的同内容条目');
  assert.equal(await exists(ui.installedDir), false);
  assert.equal((await storedCatalogRecords(ui)).length, 2, '清理写入失败时两条记录都还在磁盘上');

  assert.equal((await ui.request('/state')).data.trash.length, 1);
  assert.equal((await storedCatalogRecords(ui)).length, 1, '下一次读取收尾后只剩回收条目自己的记录');
  assert.equal((await storedCatalogRecords(ui))[0].trashId, first.data.id);
  assert.deepEqual((await ui.request('/nacos/list')).data.items[0].installations, []);
});

test('合并判定与 core 复核不一致时按普通回收建立新条目，来源不丢失', async context => {
  const ui = await createHarness(context);
  const project = join(ui.directory, 'merge-proj');
  await mkdir(project, { recursive: true });
  ui.registered.push(project);
  ui.setRemoteVersion('1.0.0', 'Merge body', 'res-v1');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0', workspace: project });
  const projectDelete = await ui.request('/delete', { workspace: project, name: 'example-skill' });
  assert.equal(projectDelete.ok, true, JSON.stringify(projectDelete));

  // 让安装管理器把项目回收条目当成同一位置：core 复核时不认，必须退回普通回收而不是丢失来源
  ui.mount(ui.manager({ trashLocationKey: () => 'claimed-same-location' }));
  const globalDelete = await ui.request('/delete', { root: 'dsh', name: 'example-skill' });
  assert.equal(globalDelete.ok, true, JSON.stringify(globalDelete));
  assert.equal(globalDelete.data.merged, undefined, 'core 不认合并');
  assert.notEqual(globalDelete.data.id, projectDelete.data.id);
  const trash = (await ui.request('/state')).data.trash;
  assert.equal(trash.length, 2);
  const created = trash.find(item => item.id === globalDelete.data.id);
  assert.equal(created.root.scope, 'user');
  assert.equal(created.originType, 'enterprise');
  assert.deepEqual((await storedCatalogRecords(ui)).map(record => record.trashId).sort(), [projectDelete.data.id, globalDelete.data.id].sort(), '两份副本各归各自的回收条目');
  assert.equal(await exists(ui.installedDir), false);
});

test('本地已修改副本升级失败回滚异常：恢复原修改副本后，待确认请求经核对转为明确拒绝且不锁死目标', async context => {
  let renameCount = 0;
  const failing = new Set();
  const localModule = await import('../lib/core.js');
  const ui = await createHarness(context, {
    renameWithRetry: async (src, dst) => {
      renameCount += 1;
      if (failing.has(renameCount)) throw Object.assign(new Error('synthetic EBUSY during modified swap'), { code: 'EBUSY' });
      return localModule.renameWithRetry(src, dst);
    },
  });
  ui.setRemoteVersion('1.0.0', 'Body 1.0.0', 'resource-1.0.0');
  await ui.request('/nacos/install', { skillName: 'example-skill', version: '1.0.0' });
  await writeFile(join(ui.installedDir, 'scripts', 'example.txt'), 'local-user-edit-v1');

  ui.setRemoteVersion('1.1.0', 'Body 1.1.0', 'resource-1.1.0');
  const diff = await ui.request('/nacos/diff', { skillName: 'example-skill', version: '1.1.0' });
  assert.equal(diff.data.localModified, true);

  // 第 2 次（暂存到目标位）与第 3 次（备份回目标位）移动均失败，进入 pending
  renameCount = 0;
  failing.add(2);
  failing.add(3);
  const operationId = randomUUID();
  const broken = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: diff.data.token,
    confirmOverwriteModified: true,
    operationId,
  });
  assert.equal(broken.outcome, 'pending', JSON.stringify(broken));
  assert.equal(broken.code, 'error.repo.installState');
  assert.equal((await ui.request('/nacos/install-status?operationId=' + operationId)).data.state, 'pending');

  // 磁盘恢复后首次读取：recoverPending 通过 previousDiskFingerprint 把本地修改过的 v1.0.0 放回原位并清掉 pendingUpgrade
  failing.clear();
  ui.mount();
  assert.deepEqual((await ui.request('/nacos/list')).data.items[0].installations, [
    { state: 'modified', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: true } },
  ]);
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'local-user-edit-v1');

  // 只读核对必须凭升级前本地快照摘要识别升级未提交并转为 rejected，不得永久滞留 pending
  const outcome = await ui.request('/nacos/install-status?operationId=' + operationId);
  assert.equal(outcome.data.state, 'rejected', JSON.stringify(outcome));
  assert.equal(outcome.data.code, 'error.repo.state');

  // 解除阻塞后可以重新升级成功
  const retry = await ui.request('/nacos/upgrade', {
    skillName: 'example-skill',
    version: '1.1.0',
    token: diff.data.token,
    confirmOverwriteModified: true,
    operationId: randomUUID(),
  });
  assert.equal(retry.status, 200, JSON.stringify(retry));
  assert.equal(await readFile(join(ui.installedDir, 'scripts', 'example.txt'), 'utf8'), 'resource-1.1.0');
});

test('旧版缺 root 字段的 Git 回收记录在合并卸载收尾失败后，recoverPending 按默认 dsh 位置正常清理悬空记录', async context => {
  const ui = await createHarness(context);
  const { readSkillManifest } = await import('../lib/installation-records.js');
  // 构造一条旧版无 root 字段的已回收 Git 安装记录，以及对应的真实回收站目录
  const trashId = `1700000000000-${randomUUID()}`;
  const trashDir = join(ui.local.trashRootPath(), trashId);
  await mkdir(join(trashDir, 'legacy-git'), { recursive: true });
  await writeFile(join(trashDir, 'legacy-git', 'SKILL.md'), '---\nname: legacy-git\ndescription: legacy\n---\nbody\n');
  const manifest = await readSkillManifest(trashDir, 'legacy-git');
  await writeFile(join(trashDir, 'metadata.json'), JSON.stringify({
    version: 2,
    id: trashId,
    name: 'legacy-git',
    deletedAt: '2026-12-20T00:00:00.000Z',
    entries: manifest.entries,
    root: { key: 'dsh', scope: 'user', label: '小原 Work' },
    repository: { id: 'a'.repeat(24), path: 'skills/legacy-git' },
    fingerprint: manifest.fingerprint,
  }, null, 2));

  // 构造一条同源但带有显式 root: "dsh"、对应已消失合并事务 ID 的悬空记录（模拟 settleMergedTrash 写入失败）
  const danglingTrashId = `1700000000001-${randomUUID()}`;
  const fileDigest = [{ path: 'SKILL.md', hash: manifest.files[0].hash }];
  const commit = '1'.repeat(40);
  await mkdir(ui.local.managerHomePath(), { recursive: true });
  await writeFile(ui.recordFile, JSON.stringify({
    version: 1,
    repositories: [],
    installs: [
      {
        id: 'a'.repeat(24),
        path: 'skills/legacy-git',
        name: 'legacy-git',
        commit,
        complete: true,
        files: fileDigest,
        trashId,
        uninstallFingerprint: manifest.fingerprint,
        trashEntries: manifest.entries,
      },
      {
        id: 'a'.repeat(24),
        path: 'skills/legacy-git',
        root: 'dsh',
        name: 'legacy-git',
        commit,
        complete: true,
        files: fileDigest,
        trashId: danglingTrashId,
        uninstallFingerprint: manifest.fingerprint,
        trashEntries: manifest.entries,
      },
    ],
  }, null, 2));

  ui.mount();
  const st = await ui.request('/state');
  assert.equal(st.ok, true);
  const stored = JSON.parse(await readFile(ui.recordFile, 'utf8'));
  assert.equal(stored.installs.length, 1, '缺 root 的旧记录应与 root: "dsh" 同位置匹配并清理悬空合并记录');
  assert.equal(stored.installs[0].trashId, trashId);
});

test('P5 回归：deleteSkill 计算指纹不得吞掉 TypeError 等未知编程异常', async context => {
  const ui = await createHarness(context);
  assert.equal((await ui.request('/create', { root: 'dsh', name: 'p5-probe', description: 'probe', body: 'body' })).ok, true);
  const dshRoot = ui.local.userRoots().find(r => r.key === 'dsh');
  const originalReaddir = fs.readdir;
  fs.readdir = async () => { throw new TypeError('synthetic programming defect'); };
  try {
    await assert.rejects(
      () => ui.local.deleteSkill(dshRoot, 'p5-probe'),
      error => error instanceof TypeError && /synthetic programming defect/.test(error.message),
    );
  } finally {
    fs.readdir = originalReaddir;
  }
  assert.equal(await exists(join(process.env.DSH_HOME, 'skills', 'p5-probe')), true, '未知异常触发时不得继续移动技能文件');
});
