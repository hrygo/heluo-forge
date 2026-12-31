import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { promises as fsNode } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { installHttp } from '../lib/http.js';
import { createNacosClient } from '../lib/nacos.js';
import { createGitRepoClient, defaultGitRunner } from '../lib/git-repos.js';
import { computeRepoId } from '../lib/git-url.js';
import { parseGitUrl } from '../lib/legacy-sources.js';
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
      if (service === 'workspaceRegistry') return { list: () => [{ id: 'ws-git-1', defaultEnvironmentId: 'env-git-1' }], environments: { get: (id) => id === 'env-git-1' ? { id, resources: [{ kind: 'dir', path: projectDir }] } : undefined } };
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
    assert.equal(dup.code, 'error.repo.duplicate');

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

test('review regressions: http://github.com persistence, EXDEV cross-device update/rollback, backup pruning, and read-only git queries', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-git-review-reg-'));
  const dshHome = join(root, 'dsh-home');
  const userHome = join(root, 'user-home');
  const prevDsh = process.env.DSH_HOME;
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  process.env.DSH_HOME = dshHome;
  process.env.HOME = userHome;
  process.env.USERPROFILE = userHome;

  try {
    const local = await import('../lib/core.js');
    const repoFix = await createRepoFixture(root, {
      'SKILL.md': '---\nname: root-skill\ndescription: Root skill v1\n---\n\n# Root v1',
      'data.txt': 'v1',
    });
    const httpGithubUrl = 'http://github.com/corp-org/root-demo.git';
    const mirrorUrl = 'https://github.com.corp.example/team/mirror-demo.git';
    const runner = async (args, cwd, opts) => {
      const rewritten = [
        '-c', 'protocol.file.allow=always',
        ...args.map((a) => (a === httpGithubUrl || a === mirrorUrl ? repoFix.bareDir : a)),
      ];
      return defaultGitRunner(rewritten, cwd, opts);
    };

    // Inject EXDEV on cross-device renameWithRetry calls to prove cross-disk update/rollback succeeds
    let exdevTriggered = 0;
    const exdevLocal = {
      ...local,
      renameWithRetry: async (src, dst, opts) => {
        if (src.includes('repository-backups') !== dst.includes('repository-backups')) {
          exdevTriggered += 1;
          const err = new Error('EXDEV: cross-device link not permitted');
          err.code = 'EXDEV';
          throw err;
        }
        return local.renameWithRetry(src, dst, opts);
      },
    };

    const operations = createInstallOperations();
    const gitRepos = createGitRepoClient(undefined, { managerHomePath: local.managerHomePath, signal: operations.signal, runner });
    const installations = createInstallationManager({
      local: exdevLocal,
      log() {},
      registeredWorkspaces: () => [],
      getPresetRoots: async () => [],
    });

    // 1) http://github.com/... and github.com.* domains persist, reload, and survive sources()
    const admittedHttp = gitRepos.parseAndAdmit({ url: 'http://github.com/corp-org/root-demo' });
    const repoHttp = await installations.addRepository(admittedHttp.source, admittedHttp.id);
    assert.equal(repoHttp.url, 'http://github.com/corp-org/root-demo');

    const admittedMirror = gitRepos.parseAndAdmit({ url: 'https://github.com.corp.example/team/mirror-demo' });
    await installations.addRepository(admittedMirror.source, admittedMirror.id);

    // Refresh & install root-skill from http://github.com/...
    const b1 = await installations.beginRepositoryRefresh(repoHttp.id);
    const s1 = await gitRepos.fetchAndScan(b1.repo);
    await installations.commitRepositoryRefresh(repoHttp.id, b1.version, {
      ok: true,
      commit: s1.commit,
      skills: s1.skills,
      commitStage: () => gitRepos.commitStage(repoHttp.id, s1.commit, s1.stageDir),
      discardStage: () => gitRepos.discardStage(s1.stageDir),
    });
    const cached1 = await gitRepos.readCachedSkill({ ...repoHttp, commit: s1.commit }, s1.skills[0], '');
    await installations.installRepositorySkill(repoHttp.id, '', { entries: cached1.entries }, { root: 'dsh' });

    // sources() must NOT throw on http://github.com/... records!
    const allSources = await installations.sources();
    assert.equal(Object.keys(allSources).length, 1);
    assert.equal(Object.values(allSources)[0].url, 'http://github.com/corp-org/root-demo');

    // 2) Update v1 -> v2 -> v3 with EXDEV fallback, and verify orphaned backup directories are pruned
    const v2 = await repoFix.commitUpdate({
      'SKILL.md': '---\nname: root-skill\ndescription: Root skill v2\n---\n\n# Root v2',
      'data.txt': 'v2',
    });
    const b2 = await installations.beginRepositoryRefresh(repoHttp.id);
    const s2 = await gitRepos.fetchAndScan(b2.repo);
    await installations.commitRepositoryRefresh(repoHttp.id, b2.version, {
      ok: true, commit: s2.commit, skills: s2.skills,
      commitStage: () => gitRepos.commitStage(repoHttp.id, s2.commit, s2.stageDir),
      discardStage: () => gitRepos.discardStage(s2.stageDir),
    });
    const p2 = await installations.previewRepositoryUpdate({ id: repoHttp.id, path: '', root: 'dsh' });
    assert.equal(p2.name, 'root-skill');
    assert.equal(p2.repoLabel, 'corp-org/root-demo');
    await installations.replaceRepositoryInstall(
      { id: repoHttp.id, path: '', root: 'dsh', rollback: false, token: p2.token, overwrite: false },
      (r, sk, sp) => gitRepos.readCachedSkill(r, sk, sp).then((res) => res.raw),
    );
    assert.ok(exdevTriggered >= 2, 'EXDEV cross-device fallback must have been exercised');
    assert.equal(await readFile(join(dshHome, 'skills', 'root-skill', 'data.txt'), 'utf8'), 'v2');

    const backupsAfterV2 = await readdir(join(local.managerHomePath(), 'repository-backups'));
    assert.equal(backupsAfterV2.length, 1);

    const v3 = await repoFix.commitUpdate({
      'SKILL.md': '---\nname: root-skill\ndescription: Root skill v3\n---\n\n# Root v3',
      'data.txt': 'v3',
    });
    const b3 = await installations.beginRepositoryRefresh(repoHttp.id);
    const s3 = await gitRepos.fetchAndScan(b3.repo);
    await installations.commitRepositoryRefresh(repoHttp.id, b3.version, {
      ok: true, commit: s3.commit, skills: s3.skills,
      commitStage: () => gitRepos.commitStage(repoHttp.id, s3.commit, s3.stageDir),
      discardStage: () => gitRepos.discardStage(s3.stageDir),
    });
    const p3 = await installations.previewRepositoryUpdate({ id: repoHttp.id, path: '', root: 'dsh' });
    await installations.replaceRepositoryInstall(
      { id: repoHttp.id, path: '', root: 'dsh', rollback: false, token: p3.token, overwrite: false },
      (r, sk, sp) => gitRepos.readCachedSkill(r, sk, sp).then((res) => res.raw),
    );
    assert.equal(await readFile(join(dshHome, 'skills', 'root-skill', 'data.txt'), 'utf8'), 'v3');
    const backupsAfterV3 = await readdir(join(local.managerHomePath(), 'repository-backups'));
    assert.equal(backupsAfterV3.length, 1, 'old backup directory must be pruned after replacement');
    assert.notEqual(backupsAfterV3[0], backupsAfterV2[0]);

    // Rollback v3 -> v2 via EXDEV path
    const pRollback = await installations.previewRepositoryUpdate({ id: repoHttp.id, path: '', root: 'dsh', rollback: true });
    await installations.replaceRepositoryInstall(
      { id: repoHttp.id, path: '', root: 'dsh', rollback: true, token: pRollback.token, overwrite: false },
      async () => { throw new Error('unexpected cache read'); },
    );
    assert.equal(await readFile(join(dshHome, 'skills', 'root-skill', 'data.txt'), 'utf8'), 'v2');
    assert.equal(v2.length, 40);
    assert.equal(v3.length, 40);

    // 3) Read-only listRepositories({ recover: false }) & repositoryDetail(..., { recover: false }) do NOT write repositories.json
    const stateFile = join(local.managerHomePath(), 'repositories.json');
    const rawBefore = await readFile(stateFile, 'utf8');
    const parsedBefore = JSON.parse(rawBefore);
    // Inject an incomplete install intent that recoverPending would clean up if recover=true ran
    parsedBefore.installs.push({
      id: repoHttp.id,
      path: 'ghost',
      root: 'dsh',
      name: 'ghost-skill',
      commit: v2,
      complete: false,
      files: [{ path: 'SKILL.md', hash: 'a'.repeat(64) }],
    });
    await writeFile(stateFile, JSON.stringify(parsedBefore, null, 2));
    const injectedRaw = await readFile(stateFile, 'utf8');

    await installations.listRepositories({ recover: false });
    await installations.repositoryDetail(repoHttp.id, '', { recover: false });
    assert.equal(await readFile(stateFile, 'utf8'), injectedRaw, 'read-only git queries must never trigger recovery writes');
  } finally {
    if (prevDsh === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDsh;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevProfile;
    await rm(root, { recursive: true, force: true });
  }
});

test('second-pass review regressions: legacy repo IDs, subdir workspace ops, refresh lock, rescue backups, clear-pending, inspect, and modified+update status', async () => {
  const prevDsh = process.env.DSH_HOME;
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  const root = await mkdtemp(join(tmpdir(), 'forge-git-pass2-'));
  const dshHome = join(root, 'dsh');
  const userHome = join(root, 'user');
  const monoRoot = join(root, 'mono-repo');
  const subWorkspace = join(monoRoot, 'packages', 'app');
  await mkdir(subWorkspace, { recursive: true });
  await runHostGit(monoRoot, ['init', '-b', 'main']);

  process.env.DSH_HOME = dshHome;
  process.env.HOME = process.env.USERPROFILE = userHome;

  const cleanups = [];
  try {
    const local = await import('../lib/core.js');
    const repoFix = await createRepoFixture(root, {
      'skills/reviewer/SKILL.md': '---\nname: code-reviewer\ndescription: Review v1\n---\n\n# v1',
      'skills/reviewer/rules.txt': 'v1',
    });

    // A1: Legacy repositories.json saved with pre-normalization IDs (.git suffix, trailing slash, uppercase host) must load cleanly
    const legacy1 = { id: computeRepoId(parseGitUrl({ url: 'https://gitee.com/org/repo.git' })) };
    const legacy2 = { id: computeRepoId(parseGitUrl({ url: 'https://GitHub.com/org/repo/' })) };
    const managerHome = local.managerHomePath();
    await mkdir(managerHome, { recursive: true });
    await writeFile(
      join(managerHome, 'repositories.json'),
      JSON.stringify(
        {
          version: 1,
          repositories: [
            { id: legacy1.id, url: 'https://gitee.com/org/repo.git', owner: 'org', name: 'repo', ref: '', subdirectory: '', commit: null, refreshedAt: null, error: null, skills: [] },
            { id: legacy2.id, url: 'https://GitHub.com/org/repo/', owner: 'org', name: 'repo', ref: '', subdirectory: '', commit: null, refreshedAt: null, error: null, skills: [] },
          ],
          installs: [],
        },
        null,
        2,
      ),
    );
    const compatInst = createInstallationManager({
      local,
      log() {},
      registeredWorkspaces: () => [subWorkspace],
      getPresetRoots: async () => [],
    });
    const compatList = await compatInst.listRepositories();
    assert.equal(compatList.repositories.length, 2, 'legacy repo IDs must be accepted without corrupting repositories.json');
    assert.equal(compatList.repositories[0].id, legacy1.id);
    assert.equal(compatList.repositories[1].id, legacy2.id);

    // Genuinely tampered ID must still be rejected
    await writeFile(
      join(managerHome, 'repositories.json'),
      JSON.stringify({
        version: 1,
        repositories: [
          { id: '0'.repeat(64), url: 'https://github.com/org/repo', owner: 'org', name: 'repo', ref: '', subdirectory: '', commit: null, refreshedAt: null, error: null, skills: [] },
        ],
        installs: [],
      }),
    );
    await assert.rejects(() => compatInst.listRepositories(), { code: 'error.repo.state' });
    await rm(join(managerHome, 'repositories.json'), { force: true });

    // Setup full HTTP server with subdirectory workspace registered and controllable refresh gate + EXDEV
    let holdFetchResolve = null;
    let holdFetchEntered = null;
    let holdNextFetch = false;
    let exdevCount = 0;
    const remoteUrl = 'https://github.com/corp-org/pass2-repo.git';
    const runner = async (args, cwd, opts) => {
      if (holdNextFetch && args[0] === 'fetch') {
        holdNextFetch = false;
        holdFetchEntered?.();
        await new Promise((resolve) => { holdFetchResolve = resolve; });
      }
      const rewritten = ['-c', 'protocol.file.allow=always', ...args.map((a) => (a === remoteUrl ? repoFix.bareDir : a))];
      return defaultGitRunner(rewritten, cwd, opts);
    };
    const exdevLocal = {
      ...local,
      renameWithRetry: async (src, dst, opts) => {
        if (src.includes('repository-backups') !== dst.includes('repository-backups')) {
          exdevCount += 1;
          const err = new Error('EXDEV');
          err.code = 'EXDEV';
          throw err;
        }
        return local.renameWithRetry(src, dst, opts);
      },
    };
    const operations = createInstallOperations();
    const gitRepos = createGitRepoClient(undefined, { managerHomePath: local.managerHomePath, signal: operations.signal, runner });
    const installations = createInstallationManager({
      local: exdevLocal,
      log() {},
      registeredWorkspaces: () => [subWorkspace],
      getPresetRoots: async () => [],
    });
    const routes = new Map();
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
      get: (name) => (name === 'workspaceRegistry' ? { list: () => [{ id: 'ws-git-2', defaultEnvironmentId: 'env-git-2' }], environments: { get: (id) => id === 'env-git-2' ? { id, resources: [{ kind: 'dir', path: subWorkspace }] } : undefined } } : undefined),
      effect: (fn) => cleanups.push(fn()),
      logger: { warn() {} },
    };
    installHttp(ctx, {
      local: exdevLocal,
      nacos: createNacosClient(undefined),
      gitRepos,
      installations,
      operations,
      providers: { getPresetRootsCached: async () => [], getPresetRootsOnMiss: async () => [], afterWrite() {} },
      log() {},
    });

    const invoke = async (method, rawUrl, body, extraHeaders = {}) => {
      const [pathOnly] = rawUrl.split('?');
      const route = routes.get(prefix + pathOnly);
      assert.ok(route, `Missing route ${method} ${pathOnly}`);
      const res = await route.fetch(
        new Request('http://localhost' + prefix + rawUrl, {
          method,
          headers: {
            ...(method === 'POST' ? { 'content-type': 'application/json', 'x-dsh-skills-manager': '1' } : {}),
            ...extraHeaders,
          },
          ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
        }),
      );
      return { status: res.status, ...(await res.json()) };
    };

    const added = await invoke('POST', '/repos/add', { url: 'https://github.com/corp-org/pass2-repo' });
    assert.equal(added.status, 200);
    const repoId = added.data.id;

    // A3: Overlapping /repos/refresh on the same repo must return 409 error.repo.busy
    holdNextFetch = true;
    const entered = new Promise((resolve) => { holdFetchEntered = resolve; });
    const firstRefresh = invoke('POST', '/repos/refresh', { id: repoId });
    await entered;
    const busyRefresh = await invoke('POST', '/repos/refresh', { id: repoId });
    assert.equal(busyRefresh.status, 409);
    assert.equal(busyRefresh.code, 'error.repo.busy');
    holdFetchResolve();
    assert.equal((await firstRefresh).status, 200);

    // A2: Install via registered subdir -> stored installedWorkspace is monoRoot -> preview/update/rollback/uninstall accept monoRoot!
    const installed = await invoke('POST', '/repos/install', { id: repoId, path: 'skills/reviewer', workspace: subWorkspace });
    assert.equal(installed.status, 200);

    const listedAfterInstall = await invoke('GET', '/repos');
    const copy = listedAfterInstall.data.repositories[0].skills[0].installations[0];
    assert.ok(copy.installedWorkspace, 'project install must record project root');
    assert.notEqual(copy.installedWorkspace, subWorkspace, 'recorded projectRoot differs from registered subdirectory');

    // Unregistered workspace (even a canonical existing directory on disk) must still be rejected
    const strangerDir = join(root, 'stranger');
    await mkdir(strangerDir, { recursive: true });
    const roguePreview = await invoke('POST', '/repos/preview', { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: await realpath(strangerDir) });
    assert.equal(roguePreview.status, 400);
    assert.equal(roguePreview.code, 'error.workspace.unregistered');

    // A4: Plant an unreferenced rescue backup directory before updates/deletes
    const backupsRoot = join(managerHome, 'repository-backups');
    const rescueDir = join(backupsRoot, 'rescue-manual-backup');
    await mkdir(rescueDir, { recursive: true });
    await writeFile(join(rescueDir, 'SKILL.md'), 'rescue-content');

    // B7: Local edit + upstream v2 commit -> copy.state === 'modified', updateAvailable === true, AND skill.status === 'update'
    await writeFile(join(monoRoot, '.dsh', 'skills', 'code-reviewer', 'rules.txt'), 'local-edit');
    await repoFix.commitUpdate({
      'skills/reviewer/SKILL.md': '---\nname: code-reviewer\ndescription: Review v2\n---\n\n# v2',
      'skills/reviewer/rules.txt': 'v2',
    });
    assert.equal((await invoke('POST', '/repos/refresh', { id: repoId })).status, 200);
    const listedV2 = await invoke('GET', '/repos');
    const skillV2 = listedV2.data.repositories[0].skills[0];
    assert.equal(skillV2.status, 'update', 'locally modified copy with upstream update must surface status=update');
    assert.equal(skillV2.installations[0].state, 'modified');
    assert.equal(skillV2.installations[0].updateAvailable, true);

    // A2 + B2 + B3: Preview & update using projectRoot (copy.installedWorkspace) with x-dsh-skills-operation tracking
    const previewSub = await invoke('POST', '/repos/preview', { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace });
    assert.equal(previewSub.status, 200);
    assert.equal(previewSub.data.localModified, true);

    const badOpId = randomUUID();
    const badUpdate = await invoke(
      'POST',
      '/repos/update',
      { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace, token: previewSub.data.token, overwrite: false },
      { 'x-dsh-skills-operation': badOpId },
    );
    assert.equal(badUpdate.status, 409);
    const badOpStatus = await invoke('GET', `/operation-status?operationId=${badOpId}`);
    assert.equal(badOpStatus.data.state, 'rejected');

    const updateOpId = randomUUID();
    const appliedSub = await invoke(
      'POST',
      '/repos/update',
      { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace, token: previewSub.data.token, overwrite: true },
      { 'x-dsh-skills-operation': updateOpId },
    );
    assert.equal(appliedSub.status, 200);
    assert.ok(exdevCount >= 2);
    const updateOpStatus = await invoke('GET', `/operation-status?operationId=${updateOpId}`);
    assert.equal(updateOpStatus.data.state, 'succeeded');

    // Push v3 & update again to ensure old superseded backup is cleaned while rescue-manual-backup survives!
    await repoFix.commitUpdate({
      'skills/reviewer/SKILL.md': '---\nname: code-reviewer\ndescription: Review v3\n---\n\n# v3',
      'skills/reviewer/rules.txt': 'v3',
    });
    assert.equal((await invoke('POST', '/repos/refresh', { id: repoId })).status, 200);
    const p3 = await invoke('POST', '/repos/preview', { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace });
    assert.equal((await invoke('POST', '/repos/update', { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace, token: p3.data.token })).status, 200);

    const backupNames = (await readdir(backupsRoot)).sort();
    assert.equal(backupNames.length, 2, 'only current backup + preserved unreferenced rescue backup should exist');
    assert.ok(backupNames.includes('rescue-manual-backup'), 'unreferenced rescue backup must never be pruned');
    assert.equal(await readFile(join(rescueDir, 'SKILL.md'), 'utf8'), 'rescue-content');

    // A2 + B2: Rollback using projectRoot with x-dsh-skills-operation
    const pRb = await invoke('POST', '/repos/preview', { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace, rollback: true });
    assert.equal(pRb.status, 200);
    const rbOpId = randomUUID();
    const rbRes = await invoke(
      'POST',
      '/repos/rollback',
      { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace, token: pRb.data.token },
      { 'x-dsh-skills-operation': rbOpId },
    );
    assert.equal(rbRes.status, 200);
    assert.equal((await invoke('GET', `/operation-status?operationId=${rbOpId}`)).data.state, 'succeeded');
    assert.equal(await readFile(join(monoRoot, '.dsh', 'skills', 'code-reviewer', 'rules.txt'), 'utf8'), 'v2');

    // A2 + A4: Uninstall using projectRoot -> permanent trash delete still preserves rescue-manual-backup
    const uninstRes = await invoke('POST', '/repos/uninstall', { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace });
    assert.equal(uninstRes.status, 200);
    const [trashRow] = await local.listTrash();
    assert.equal((await invoke('POST', '/trash-delete', { id: trashRow.id })).status, 200);
    assert.deepEqual(await readdir(backupsRoot), ['rescue-manual-backup']);

    // A6 (Option A): /repos/clear-pending behavior across 3 cases
    const stateFile = join(managerHome, 'repositories.json');
    const injectPending = async (workspacePath) => {
      const state = JSON.parse(await readFile(stateFile, 'utf8'));
      state.installs.push({
        id: repoId,
        path: 'skills/reviewer',
        root: 'dsh',
        ...(workspacePath ? { workspace: workspacePath } : {}),
        name: 'code-reviewer',
        commit: listedV2.data.repositories[0].commit,
        complete: false,
        files: [{ path: 'SKILL.md', hash: 'b'.repeat(64) }],
      });
      await writeFile(stateFile, JSON.stringify(state, null, 2));
    };

    // Case 1: Target dir exists with non-matching files -> clear-pending refuses 409 conflict
    await injectPending(copy.installedWorkspace);
    const conflictTargetDir = join(monoRoot, '.dsh', 'skills', 'code-reviewer');
    await mkdir(conflictTargetDir, { recursive: true });
    await writeFile(join(conflictTargetDir, 'SKILL.md'), 'partial-leftover');
    const clearConflict = await invoke('POST', '/repos/clear-pending', { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace });
    assert.equal(clearConflict.status, 409);
    assert.equal(clearConflict.code, 'error.repo.conflict');

    // Case 2: Target dir missing (ENOENT) -> clear-pending succeeds and unblocks fresh reinstall
    await rm(conflictTargetDir, { recursive: true, force: true });
    const cleared = await invoke('POST', '/repos/clear-pending', { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.cleared, true);
    const reinstalled = await invoke('POST', '/repos/install', { id: repoId, path: 'skills/reviewer', workspace: subWorkspace });
    assert.equal(reinstalled.status, 200);

    // Case 3: Pending record whose files on disk actually match complete digest -> recoverPending promotes it and returns recovered: true
    const beforeCompleteState = JSON.parse(await readFile(stateFile, 'utf8'));
    beforeCompleteState.installs[0].complete = false;
    await writeFile(stateFile, JSON.stringify(beforeCompleteState, null, 2));
    const recovered = await invoke('POST', '/repos/clear-pending', { id: repoId, path: 'skills/reviewer', root: 'dsh', workspace: copy.installedWorkspace });
    assert.equal(recovered.status, 200);
    assert.equal(recovered.data.cleared, false);
    assert.equal(recovered.data.recovered, true);
    assert.equal(recovered.data.name, 'code-reviewer');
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

test('third-pass review regressions: EXDEV staging preserves dst on src rm EBUSY, preserves +x mode & empty dirs, and /repos/remove & /repos/clear-pending inspect', async () => {
  const prevDsh = process.env.DSH_HOME;
  const prevHome = process.env.HOME;
  const prevProfile = process.env.USERPROFILE;
  const root = await mkdtemp(join(tmpdir(), 'forge-git-pass3-'));
  const dshHome = join(root, 'dsh');
  const userHome = join(root, 'user');
  process.env.DSH_HOME = dshHome;
  process.env.HOME = process.env.USERPROFILE = userHome;

  const cleanups = [];
  const origFsRm = fsNode.rm;
  try {
    const local = await import('../lib/core.js');
    const repoFix = await createRepoFixture(root, {
      'skills/scripted/SKILL.md': '---\nname: scripted-skill\ndescription: Scripted skill v1\n---\n\n# v1',
      'skills/scripted/scripts/run.sh': '#!/bin/sh\necho v1\n',
    });
    const remoteUrl = 'https://github.com/corp-org/pass3-repo.git';
    const runner = async (args, cwd, opts) => {
      const rewritten = ['-c', 'protocol.file.allow=always', ...args.map((a) => (a === remoteUrl ? repoFix.bareDir : a))];
      return defaultGitRunner(rewritten, cwd, opts);
    };

    // Force EXDEV on cross-boundary moves AND simulate EBUSY when removing `.dsh-exdev-src-*`
    let ebusyHitCount = 0;
    const exdevLocal = {
      ...local,
      renameWithRetry: async (src, dst, opts) => {
        if (src.includes('repository-backups') !== dst.includes('repository-backups')) {
          const err = new Error('EXDEV');
          err.code = 'EXDEV';
          throw err;
        }
        return local.renameWithRetry(src, dst, opts);
      },
    };
    const operations = createInstallOperations();
    const gitRepos = createGitRepoClient(undefined, { managerHomePath: local.managerHomePath, signal: operations.signal, runner });
    const installations = createInstallationManager({
      local: exdevLocal,
      log() {},
      registeredWorkspaces: () => [],
      getPresetRoots: async () => [],
    });
    const routes = new Map();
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
      get: () => undefined,
      effect: (fn) => cleanups.push(fn()),
      logger: { warn() {} },
    };
    installHttp(ctx, {
      local: exdevLocal,
      nacos: createNacosClient(undefined),
      gitRepos,
      installations,
      operations,
      providers: { getPresetRootsCached: async () => [], getPresetRootsOnMiss: async () => [], afterWrite() {} },
      log() {},
    });
    const invoke = async (method, rawUrl, body, extraHeaders = {}) => {
      const [pathOnly] = rawUrl.split('?');
      const route = routes.get(prefix + pathOnly);
      const res = await route.fetch(
        new Request('http://localhost' + prefix + rawUrl, {
          method,
          headers: {
            ...(method === 'POST' ? { 'content-type': 'application/json', 'x-dsh-skills-manager': '1' } : {}),
            ...extraHeaders,
          },
          ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
        }),
      );
      return { status: res.status, ...(await res.json()) };
    };

    const added = await invoke('POST', '/repos/add', { url: 'https://github.com/corp-org/pass3-repo' });
    const repoId = added.data.id;
    assert.equal((await invoke('POST', '/repos/refresh', { id: repoId })).status, 200);
    assert.equal((await invoke('POST', '/repos/install', { id: repoId, path: 'skills/scripted' })).status, 200);

    // Local skill has executable +x script AND an empty subdirectory before EXDEV update + rollback
    const skillDir = join(dshHome, 'skills', 'scripted-skill');
    const scriptFile = join(skillDir, 'scripts', 'run.sh');
    const emptySubdir = join(skillDir, 'empty-dir');
    await mkdir(emptySubdir, { recursive: true });
    if (process.platform !== 'win32') await chmod(scriptFile, 0o755);

    await repoFix.commitUpdate({
      'skills/scripted/SKILL.md': '---\nname: scripted-skill\ndescription: Scripted skill v2\n---\n\n# v2',
      'skills/scripted/scripts/run.sh': '#!/bin/sh\necho v2\n',
    });
    assert.equal((await invoke('POST', '/repos/refresh', { id: repoId })).status, 200);
    const previewUpdate = await invoke('POST', '/repos/preview', { id: repoId, path: 'skills/scripted', root: 'dsh' });
    assert.equal(previewUpdate.status, 200);

    // Simulate persistent EBUSY when cleaning up `.dsh-exdev-src-*`:
    // moveDirectoryAcrossDevices must STILL succeed and preserve the verified backup & new copy!
    fsNode.rm = async (target, opts) => {
      if (typeof target === 'string' && target.includes('.dsh-exdev-src-')) {
        ebusyHitCount += 1;
        const err = new Error('EBUSY: resource busy');
        err.code = 'EBUSY';
        throw err;
      }
      return origFsRm(target, opts);
    };
    const updated = await invoke('POST', '/repos/update', { id: repoId, path: 'skills/scripted', root: 'dsh', token: previewUpdate.data.token });
    fsNode.rm = origFsRm;
    assert.equal(updated.status, 200);
    assert.ok(ebusyHitCount >= 1, 'EBUSY on staged src cleanup must have been exercised without deleting dst');
    assert.equal(await readFile(scriptFile, 'utf8'), '#!/bin/sh\necho v2\n');

    // Rollback across EXDEV: backup must have preserved +x on scripts/run.sh AND empty-dir!
    const previewRb = await invoke('POST', '/repos/preview', { id: repoId, path: 'skills/scripted', root: 'dsh', rollback: true });
    assert.equal(previewRb.status, 200);
    const rolledBack = await invoke('POST', '/repos/rollback', { id: repoId, path: 'skills/scripted', root: 'dsh', token: previewRb.data.token });
    assert.equal(rolledBack.status, 200);
    assert.equal(await readFile(scriptFile, 'utf8'), '#!/bin/sh\necho v1\n');
    assert.equal((await stat(emptySubdir)).isDirectory(), true, 'empty subdirectory must survive EXDEV backup + rollback');
    if (process.platform !== 'win32') {
      const mode = (await stat(scriptFile)).mode & 0o777;
      assert.equal(mode & 0o111, 0o111, 'executable bit (+x) on scripts/run.sh must survive EXDEV backup + rollback');
    }

    // Verify /repos/clear-pending and /repos/remove register read-only inspect & resolve via /operation-status
    const managerHome = local.managerHomePath();
    const stateFile = join(managerHome, 'repositories.json');
    const st = JSON.parse(await readFile(stateFile, 'utf8'));
    st.installs.push({
      id: repoId,
      path: 'skills/ghost',
      root: 'dsh',
      name: 'ghost-skill',
      commit: st.repositories[0].commit,
      complete: false,
      files: [{ path: 'SKILL.md', hash: 'a'.repeat(64) }],
    });
    await writeFile(stateFile, JSON.stringify(st, null, 2));
    const clearOpId = randomUUID();
    const clearRes = await invoke('POST', '/repos/clear-pending', { id: repoId, path: 'skills/ghost', root: 'dsh' }, { 'x-dsh-skills-operation': clearOpId });
    assert.equal(clearRes.status, 200);
    assert.equal((await invoke('GET', `/operation-status?operationId=${clearOpId}`)).data.state, 'succeeded');

    // Verify Git repository uninstall writes git origin/commit/localModified metadata and deduplicates identical uninstalls
    const uninst1 = await invoke('POST', '/repos/uninstall', { id: repoId, path: 'skills/scripted', root: 'dsh' });
    assert.equal(uninst1.status, 200);
    const trashAfterFirst = (await invoke('GET', '/state')).data.trash;
    assert.equal(trashAfterFirst.length, 1);
    assert.equal(trashAfterFirst[0].originType, 'git');
    assert.equal(trashAfterFirst[0].originLabel, 'corp-org/pass3-repo');
    assert.match(trashAfterFirst[0].skillVersion, /^[a-f0-9]{7}$/);
    assert.equal((await invoke('POST', '/repos/install', { id: repoId, path: 'skills/scripted' })).status, 200);
    assert.equal((await invoke('GET', '/state')).data.trash[0].restoreConflict, true);
    const uninst2 = await invoke('POST', '/repos/uninstall', { id: repoId, path: 'skills/scripted', root: 'dsh' });
    assert.equal(uninst2.status, 200);
    const trashAfterSecond = (await invoke('GET', '/state')).data.trash;
    assert.equal(trashAfterSecond.length, 2, 'different commit (v2 vs v1 rollback) keeps distinct Trash entry');
    // Reinstall v2 with enableAfterInstall: true -> active & enabled; reject invalid boolean; uninstall unmodified v2 again -> merges into v2 Trash entry
    const badEnable = await invoke('POST', '/repos/install', { id: repoId, path: 'skills/scripted', enableAfterInstall: 'true' });
    assert.equal(badEnable.status, 400);
    assert.equal(badEnable.code, 'error.repo.invalid');
    const instEnabled = await invoke('POST', '/repos/install', { id: repoId, path: 'skills/scripted', enableAfterInstall: true });
    assert.equal(instEnabled.status, 200);
    assert.equal(instEnabled.data.enabled, true);
    const stateAfterEnabled = (await invoke('GET', '/state')).data;
    assert.equal(stateAfterEnabled.roots.find((r) => r.key === 'dsh').skills.find((s) => s.name === 'scripted-skill').enabled, true);
    const uninst3 = await invoke('POST', '/repos/uninstall', { id: repoId, path: 'skills/scripted', root: 'dsh' });
    assert.equal(uninst3.status, 200);
    assert.equal(uninst3.data.id, uninst2.data.id, 'identical Git reinstall + uninstall merges into existing Trash entry');
    assert.equal((await invoke('GET', '/state')).data.trash.length, 2);

    // Install with enableAfterInstall: false -> installed disabled
    const instDisabled = await invoke('POST', '/repos/install', { id: repoId, path: 'skills/scripted', enableAfterInstall: false });
    assert.equal(instDisabled.status, 200);
    assert.equal(instDisabled.data.enabled, false);
    const stateAfterDisabled = (await invoke('GET', '/state')).data;
    assert.equal(stateAfterDisabled.roots.find((r) => r.key === 'dsh').skills.find((s) => s.name === 'scripted-skill').enabled, false);
    assert.equal((await invoke('POST', '/repos/uninstall', { id: repoId, path: 'skills/scripted', root: 'dsh' })).status, 200);

    const removeOpId = randomUUID();
    const removeRes = await invoke('POST', '/repos/remove', { id: repoId }, { 'x-dsh-skills-operation': removeOpId });
    assert.equal(removeRes.status, 200);
    assert.equal((await invoke('GET', `/operation-status?operationId=${removeOpId}`)).data.state, 'succeeded');
  } finally {
    fsNode.rm = origFsRm;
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
