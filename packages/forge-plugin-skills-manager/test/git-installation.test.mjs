import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { installHttp } from '../lib/http.js';
import { createNacosClient } from '../lib/nacos.js';
import { createGitRepoClient, defaultGitRunner } from '../lib/git-repos.js';
import { createInstallationManager } from '../lib/installations.js';
import { createInstallOperations } from '../lib/install-operations.js';

const execFileAsync = promisify(execFile);

async function runHostGit(cwd, args) {
  await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'skills-manager-test',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'skills-manager-test',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    },
  });
}

async function createRepoFixture(baseDir, files) {
  const workDir = join(baseDir, 'work');
  const bareDir = join(baseDir, 'remote.git');
  await mkdir(workDir, { recursive: true });
  await runHostGit(baseDir, ['init', '--bare', '-b', 'main', bareDir]);
  await runHostGit(workDir, ['init', '-b', 'main']);
  for (const [relPath, content] of Object.entries(files)) {
    const dest = join(workDir, ...relPath.split('/'));
    await mkdir(join(dest, '..'), { recursive: true });
    await writeFile(dest, content);
  }
  await runHostGit(workDir, ['add', '-A']);
  await runHostGit(workDir, ['commit', '-m', 'v1']);
  await runHostGit(workDir, ['remote', 'add', 'origin', bareDir]);
  await runHostGit(workDir, ['push', 'origin', 'main']);
  const head = async () => (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: workDir })).stdout.trim();
  return {
    bareDir,
    workDir,
    head,
    async commitUpdate(updates, removals = []) {
      for (const rel of removals) await rm(join(workDir, ...rel.split('/')), { force: true });
      for (const [rel, content] of Object.entries(updates)) {
        const dest = join(workDir, ...rel.split('/'));
        await mkdir(join(dest, '..'), { recursive: true });
        await writeFile(dest, content);
      }
      await runHostGit(workDir, ['add', '-A']);
      await runHostGit(workDir, ['commit', '-m', 'v2']);
      await runHostGit(workDir, ['push', 'origin', 'main']);
      return head();
    },
  };
}

test('Git repositories HTTP full lifecycle: Phase 1 (add/refresh/detail/install/trash-restore) & Phase 2 (preview/update/rollback/uninstall/remove)', async () => {
  const prevDsh = process.env.DSH_HOME;
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  const root = await mkdtemp(join(tmpdir(), 'forge-git-http-'));
  const dshHome = join(root, 'dsh');
  const userHome = join(root, 'user');
  const projectDir = join(root, 'my-project');
  await mkdir(projectDir, { recursive: true });
  process.env.DSH_HOME = dshHome;
  process.env.HOME = process.env.USERPROFILE = userHome;

  const local = await import('../lib/core.js');
  const repoFix = await createRepoFixture(root, {
    'skills/reviewer/SKILL.md': '---\nname: code-reviewer\ndescription: Review pull requests\n---\n\n# Reviewer v1\n\nCheck diffs carefully.',
    'skills/reviewer/rules.txt': 'v1-rules',
    'skills/reviewer/old.txt': 'obsolete-in-v2',
  });

  let failNetwork = false;
  let cancelNext = false;
  const remoteUrl = 'https://gitee.com/corp-org/skills-hub.git';
  const runner = async (args, cwd, options) => {
    if (cancelNext) {
      cancelNext = false;
      const err = new Error('cancelled');
      err.code = 'error.repo.cancelled';
      err.statusCode = 499;
      throw err;
    }
    if (failNetwork) {
      const err = new Error('remote unavailable');
      err.code = 'error.repo.network';
      err.statusCode = 502;
      throw err;
    }
    const rewritten = ['-c', 'protocol.file.allow=always', ...args.map((item) => (item === remoteUrl ? repoFix.bareDir : item))];
    return defaultGitRunner(rewritten, cwd, options);
  };

  const routes = new Map();
  const cleanups = [];
  const prefix = '/api/forge-skills-manager';
  const operations = createInstallOperations();
  const gitRepos = createGitRepoClient(undefined, { managerHomePath: local.managerHomePath, signal: operations.signal, runner });
  const nacos = createNacosClient(undefined);
  const installations = createInstallationManager({
    local,
    log() {},
    registeredWorkspaces: () => [projectDir],
    getPresetRoots: async () => [],
  });
  const providers = { getPresetRootsCached: async () => [], getPresetRootsOnMiss: async () => [], afterWrite() {} };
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
    get(service) {
      if (service === 'workspaceRegistry') return { list: () => [{ path: projectDir }] };
    },
    effect(fn) {
      cleanups.push(fn());
    },
  };

  const get = async (path) => {
    const res = await routes.get(prefix + path.split('?')[0]).fetch(new Request('http://localhost' + prefix + path));
    return { status: res.status, ...(await res.json()) };
  };
  const post = async (path, body) => {
    const res = await routes.get(prefix + path).fetch(
      new Request('http://localhost' + prefix + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-dsh-skills-manager': '1' },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, ...(await res.json()) };
  };

  try {
    installHttp(ctx, { local, nacos, gitRepos, installations, providers, operations, log() {} });

    // 1. Initial GET /repos
    const initial = await get('/repos');
    assert.equal(initial.status, 200);
    assert.equal(initial.data.enabled, true);
    assert.deepEqual(initial.data.repositories, []);

    // 2. Reject invalid domain (IP / localhost) and local path before probing
    const badIp = await post('/repos/add', { url: 'http://169.254.169.254/org/repo' });
    assert.equal(badIp.status, 400);
    assert.equal(badIp.code, 'error.repo.invalid');

    const badLocalhost = await post('/repos/add', { url: 'http://localhost:8080/org/repo' });
    assert.equal(badLocalhost.status, 400);
    assert.equal(badLocalhost.code, 'error.repo.invalid');

    const badLocal = await post('/repos/add', { url: '/tmp/local' });
    assert.equal(badLocal.status, 400);
    assert.equal(badLocal.code, 'error.repo.invalid');

    // 3. Add Gitee repo and reject duplicate
    const added = await post('/repos/add', { url: 'https://gitee.com/corp-org/skills-hub' });
    assert.equal(added.status, 200);
    const repoId = added.data.id;
    const dup = await post('/repos/add', { url: 'https://gitee.com/corp-org/skills-hub.git' });
    assert.equal(dup.status, 409);
    assert.equal(dup.code, 'error.repo.conflict');

    // 4. Refresh repo -> scans skills and commits cache
    const refreshed = await post('/repos/refresh', { id: repoId });
    assert.equal(refreshed.status, 200);
    const v1Commit = await repoFix.head();
    assert.equal(refreshed.data.commit, v1Commit);
    assert.equal(refreshed.data.skills.length, 1);
    assert.equal(refreshed.data.skills[0].name, 'code-reviewer');

    // 5. Network failure during refresh persists repo.error while preserving previous skills & commit
    failNetwork = true;
    const failedRefresh = await post('/repos/refresh', { id: repoId });
    assert.equal(failedRefresh.status, 200);
    assert.equal(failedRefresh.data.error.code, 'error.repo.network');
    assert.equal(failedRefresh.data.commit, v1Commit);
    assert.equal(failedRefresh.data.skills.length, 1);
    failNetwork = false;

    // 6. Cancellation does NOT overwrite repo.error
    cancelNext = true;
    const cancelledRefresh = await post('/repos/refresh', { id: repoId });
    assert.equal(cancelledRefresh.status, 499);
    assert.equal(cancelledRefresh.code, 'error.repo.cancelled');
    const afterCancel = await get('/repos');
    assert.equal(afterCancel.data.repositories[0].error.code, 'error.repo.network');

    // Clear error by refreshing cleanly
    const cleanRefresh = await post('/repos/refresh', { id: repoId });
    assert.equal(cleanRefresh.data.error, null);

    // 7. Detail view
    const detail = await post('/repos/detail', { id: repoId, path: 'skills/reviewer' });
    assert.equal(detail.status, 200);
    assert.equal(detail.data.name, 'code-reviewer');
    assert.ok(detail.data.body.includes('Reviewer v1'));
    assert.deepEqual(detail.data.files, ['old.txt', 'rules.txt', 'SKILL.md']);

    // 8. Install rejections (non-dsh root / unregistered workspace)
    assert.equal((await post('/repos/install', { id: repoId, path: 'skills/reviewer', root: 'agents' })).status, 400);
    assert.equal((await post('/repos/install', { id: repoId, path: 'skills/reviewer', workspace: join(root, 'unknown') })).ok, false);

    // 9. Install to Global DSH with operationId receipt -> starts DISABLED!
    const operationId = randomUUID();
    const installed = await post('/repos/install', { id: repoId, path: 'skills/reviewer', operationId });
    assert.equal(installed.status, 200);
    assert.equal(installed.data.name, 'code-reviewer');

    const statusRes = await get(`/repos/install-status?operationId=${operationId}`);
    assert.equal(statusRes.status, 200);
    assert.equal(statusRes.data.state, 'succeeded');
    assert.equal(statusRes.data.result.name, 'code-reviewer');

    // Idempotent replay
    const replayed = await post('/repos/install', { id: repoId, path: 'skills/reviewer', operationId });
    assert.equal(replayed.status, 200);

    // Confirm disabled by default
    const localState = await local.state();
    const globalSkill = localState.roots.find((r) => r.key === 'dsh').skills.find((s) => s.name === 'code-reviewer');
    assert.ok(globalSkill);
    assert.equal(globalSkill.enabled, false, 'Git repository install must start disabled');

    // Duplicate install rejected with 409 conflict
    const conflictInstall = await post('/repos/install', { id: repoId, path: 'skills/reviewer' });
    assert.equal(conflictInstall.status, 409);

    // Install into registered project also starts disabled
    const projInstall = await post('/repos/install', { id: repoId, path: 'skills/reviewer', workspace: projectDir });
    assert.equal(projInstall.status, 200);
    const projRules = await readFile(join(projectDir, '.dsh', 'skills', 'code-reviewer', 'rules.txt'), 'utf8');
    assert.equal(projRules, 'v1-rules');

    // 10. Local delete -> Trash restore preserves provenance AND keeps disabled
    assert.equal((await post('/delete', { root: 'dsh', name: 'code-reviewer' })).ok, true);
    const [trashEntry] = await local.listTrash();
    assert.ok(trashEntry);
    assert.equal(trashEntry.repository.id, repoId);
    assert.equal((await post('/trash-restore', { id: trashEntry.id })).ok, true);
    const afterRestoreState = await local.state();
    assert.equal(afterRestoreState.roots.find((r) => r.key === 'dsh').skills.find((s) => s.name === 'code-reviewer').enabled, false);

    // 11. Phase 2: Push v2 commit -> refresh -> preview diff -> update
    const v2Commit = await repoFix.commitUpdate(
      {
        'skills/reviewer/SKILL.md': '---\nname: code-reviewer\ndescription: Review pull requests v2\n---\n\n# Reviewer v2',
        'skills/reviewer/rules.txt': 'v2-rules',
        'skills/reviewer/new.txt': 'added-in-v2',
      },
      ['skills/reviewer/old.txt'],
    );
    const refreshedV2 = await post('/repos/refresh', { id: repoId });
    assert.equal(refreshedV2.data.commit, v2Commit);

    const listV2 = await get('/repos');
    const summarySkill = listV2.data.repositories[0].skills[0];
    assert.equal(summarySkill.status, 'update');
    const globalCopy = summarySkill.installations.find((c) => !c.installedWorkspace);
    assert.equal(globalCopy.state, 'update');
    assert.equal(globalCopy.updateAvailable, true);

    const preview = await post('/repos/preview', { id: repoId, path: 'skills/reviewer', root: 'dsh' });
    assert.equal(preview.status, 200);
    assert.equal(preview.data.localModified, false);
    assert.deepEqual(preview.data.changes, [
      { path: 'new.txt', kind: 'added' },
      { path: 'old.txt', kind: 'removed' },
      { path: 'rules.txt', kind: 'modified' },
      { path: 'SKILL.md', kind: 'modified' },
    ]);

    // Reject stale token
    const badToken = await post('/repos/update', { id: repoId, path: 'skills/reviewer', root: 'dsh', token: 'stale' });
    assert.equal(badToken.status, 409);

    // Apply update with valid token
    const updated = await post('/repos/update', { id: repoId, path: 'skills/reviewer', root: 'dsh', token: preview.data.token });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.commit, v2Commit);
    assert.equal(await readFile(join(dshHome, 'skills', 'code-reviewer', 'rules.txt'), 'utf8'), 'v2-rules');
    assert.equal(await readFile(join(dshHome, 'skills', 'code-reviewer', 'new.txt'), 'utf8'), 'added-in-v2');

    // 12. Phase 2: Local modification protection + Rollback with backup
    await writeFile(join(dshHome, 'skills', 'code-reviewer', 'rules.txt'), 'local-custom-edit');
    const previewRollback = await post('/repos/preview', { id: repoId, path: 'skills/reviewer', root: 'dsh', rollback: true });
    assert.equal(previewRollback.status, 200);
    assert.equal(previewRollback.data.localModified, true);

    // Reject without overwrite: true
    const blockedRollback = await post('/repos/rollback', {
      id: repoId,
      path: 'skills/reviewer',
      root: 'dsh',
      token: previewRollback.data.token,
      overwrite: false,
    });
    assert.equal(blockedRollback.status, 409);
    assert.equal(blockedRollback.code, 'error.repo.modified');

    // Succeed with overwrite: true
    const rolledBack = await post('/repos/rollback', {
      id: repoId,
      path: 'skills/reviewer',
      root: 'dsh',
      token: previewRollback.data.token,
      overwrite: true,
    });
    assert.equal(rolledBack.status, 200);
    assert.equal(rolledBack.data.commit, v1Commit);
    assert.equal(await readFile(join(dshHome, 'skills', 'code-reviewer', 'rules.txt'), 'utf8'), 'v1-rules');

    // 13. Phase 2: Uninstall copy to Trash & restore
    const uninstalled = await post('/repos/uninstall', { id: repoId, path: 'skills/reviewer', root: 'dsh' });
    assert.equal(uninstalled.status, 200);
    const [uninstalledTrash] = await local.listTrash();
    assert.ok(uninstalledTrash);
    assert.equal((await post('/trash-restore', { id: uninstalledTrash.id })).ok, true);

    // 14. Remove repository subscription & cache while preserving installed local files
    const removed = await post('/repos/remove', { id: repoId });
    assert.equal(removed.status, 200);
    const afterRemove = await get('/repos');
    assert.equal(afterRemove.data.repositories.length, 0);
    assert.equal(await readFile(join(dshHome, 'skills', 'code-reviewer', 'rules.txt'), 'utf8'), 'v1-rules');
  } finally {
    cleanups.forEach((fn) => fn?.());
    if (prevDsh === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDsh;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevProfile;
    await rm(root, { recursive: true, force: true });
  }
});
