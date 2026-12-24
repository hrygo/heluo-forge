import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { zipSync, strToU8 } from 'fflate';
import {
  ACTION_TOOL_NAMES,
  CONFIRM_CODES,
  CONFIRM_LABELS,
  actionRowMeta,
  buildActionTools,
  installActionTools,
} from '../lib/action-tools.js';
import { parseUpgradeConfirmDetail, UPGRADE_CONFIRM_QUESTION_ID } from '../lib/upgrade-confirm.js';
import { buildQueryTools, queryRowMeta } from '../lib/query-tools.js';
import { createGitRepoClient, defaultGitRunner } from '../lib/git-repos.js';
import { createInstallationManager } from '../lib/installations.js';
import { createInstallOperations } from '../lib/install-operations.js';
import { createNacosClient } from '../lib/nacos.js';
import { fakeNacos, nacosConfig, useNacosEnvironment } from './fixtures/nacos.mjs';
import { bareEnglishLabels, modelFacingText } from './fixtures/ui-labels.mjs';
import { UI_LABEL_RULE, uiLabel } from '../lib/ui-labels.js';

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
  return {
    bareDir,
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
    },
  };
}

function makeEnv(t, options = {}) {
  useNacosEnvironment(t);
  return (async () => {
    const root = await mkdtemp(join(tmpdir(), 'forge-action-tools-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const dshHome = join(root, 'dsh');
    const userHome = join(root, 'user');
    const projectDir = join(root, 'proj');
    await mkdir(projectDir, { recursive: true });
    const extraProjects = [];
    for (const name of options.extraProjects ?? []) {
      const dir = join(root, name);
      await mkdir(dir, { recursive: true });
      extraProjects.push(dir);
    }
    const allProjects = [projectDir, ...extraProjects];
    await mkdir(join(userHome, '.codex', 'skills', 'codex-readonly'), { recursive: true });
    await writeFile(
      join(userHome, '.codex', 'skills', 'codex-readonly', 'SKILL.md'),
      '---\nname: codex-readonly\ndescription: Read-only external skill\n---\nBody',
    );
    process.env.DSH_HOME = dshHome;
    process.env.HOME = process.env.USERPROFILE = userHome;

    const baseLocal = await import('../lib/core.js');
    const local = options.localOverrides ? { ...baseLocal, ...options.localOverrides } : baseLocal;
    const repoFix = await createRepoFixture(root, {
      'skills/reviewer/SKILL.md': '---\nname: git-reviewer\ndescription: Git review helper\n---\n\n# Reviewer v1',
      'skills/reviewer/rules.txt': 'v1-rules',
    });
    const remoteUrl = 'https://github.com/corp-org/demo-skills.git';
    const runner = async (args, cwd, opts) => {
      const rewritten = ['-c', 'protocol.file.allow=always', ...args.map(a => (a === remoteUrl ? repoFix.bareDir : a))];
      return defaultGitRunner(rewritten, cwd, opts);
    };

    const operations = createInstallOperations();
    const gitRepos = createGitRepoClient(undefined, { managerHomePath: local.managerHomePath, signal: operations.signal, runner });
    const nacosFix = fakeNacos();
    const nacos = createNacosClient(nacosConfig, nacosFix.fetcher);
    const installations = createInstallationManager({
      local,
      log() {},
      registeredWorkspaces: () => allProjects,
      getPresetRoots: async () => [],
    });

    // Seed one subscribed + scanned Git repository
    const admitted = gitRepos.parseAndAdmit({ url: 'https://github.com/corp-org/demo-skills' });
    const repo = await installations.addRepository(admitted.source, admitted.id);
    const begin = await installations.beginRepositoryRefresh(repo.id);
    const scanned = await gitRepos.fetchAndScan(begin.repo);
    await installations.commitRepositoryRefresh(repo.id, begin.version, {
      ok: true,
      commit: scanned.commit,
      skills: scanned.skills,
      commitStage: () => gitRepos.commitStage(repo.id, scanned.commit, scanned.stageDir),
      discardStage: () => gitRepos.discardStage(scanned.stageDir),
    });

    const asked = [];
    let afterWrites = 0;
    const roots = options.roots ?? [{ id: 'root-session' }];
    const services = new Map([
      ['agents', { list: () => roots, roots: () => roots, get: id => roots.find(r => r.id === id) }],
      ['workspaceRegistry', { list: () => allProjects.map(p => ({ path: p })) }],
    ]);
    if (options.userQuestions !== null) {
      services.set('userQuestions', options.userQuestions ?? {
        async ask(req) {
          asked.push(req);
          const q = req.questions[0];
          const chosen = typeof options.choose === 'function' ? await options.choose(req) : (options.choice ?? q.options[0].label);
          return { answers: [{ id: q.id, selected: [chosen] }] };
        },
      });
    }
    const ctx = {
      get: key => services.get(key),
      effect() {},
      logger: { warn() {} },
    };
    const providers = {
      getPresetRootsCached: async () => [],
      afterWrite() { afterWrites++; },
    };

    const projectCwds = options.projectCwds ?? (() => allProjects);
    const registeredWorkspaces = options.registeredWorkspaces ?? (() => allProjects);
    const built = buildActionTools(ctx, {
      local,
      nacos,
      gitRepos,
      installations,
      operations,
      providers,
      log() {},
      confirmTimeoutMs: options.confirmTimeoutMs,
    }, {
      projectCwds,
      registeredWorkspaces,
    });
    const tools = Object.fromEntries(built.definitions.map(def => [def.name, def]));
    const queryTools = Object.fromEntries(
      buildQueryTools(
        { local, nacos, git: installations, presetRoots: async () => [] },
        { projectCwds: () => allProjects },
      ).map(def => [def.name, def]),
    );

    t.after(() => built.dispose());

    return {
      root, dshHome, userHome, projectDir, extraProjects, local, repoId: repo.id, repoFix, nacosFix, gitRepos, installations,
      asked, tools, queryTools, built,
      get afterWrites() { return afterWrites; },
      exec: (overrides = {}) => ({
        agent: { id: 'root-session' },
        signal: new AbortController().signal,
        ...overrides,
      }),
    };
  })();
}

test('skills_search & skills_detail 支持 git 范围检索已订阅仓库的本地缓存', async t => {
  const env = await makeEnv(t);
  const res = await env.queryTools.skills_search.execute({ scope: 'git', query: 'reviewer' }, env.exec());
  assert.equal(res.ok, true);
  assert.equal(res.scopes.length, 1);
  assert.equal(res.scopes[0].scope, 'git');
  assert.equal(res.scopes[0].items.length, 1);
  assert.equal(res.scopes[0].items[0].name, 'git-reviewer');
  assert.equal(res.scopes[0].items[0].repoId, env.repoId);
  assert.equal(res.scopes[0].items[0].path, 'skills/reviewer');

  const meta = queryRowMeta('skills_search', res);
  assert.equal(meta.kind, 'search');
  assert.equal(meta.items[0].where, 'git');
  assert.equal(meta.items[0].label, 'corp-org/demo-skills');

  const detail = await env.queryTools.skills_detail.execute(
    { name: 'git-reviewer', source: 'git', repoId: env.repoId, path: 'skills/reviewer' },
    env.exec(),
  );
  assert.equal(detail.ok, true);
  assert.equal(detail.source, 'git');
  assert.ok(detail.body.includes('Reviewer v1'));
  assert.ok(detail.files.includes('rules.txt'));
});

test('skills_install 企业库三选一确认：安装并启用 vs 仅安装停用 vs 取消，且同名冲突不弹卡', async t => {
  // 1) 取消不落盘
  const envCancel = await makeEnv(t, { choice: CONFIRM_LABELS.cancel });
  const cancelled = await envCancel.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0' },
    envCancel.exec(),
  );
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.reason, CONFIRM_CODES.DENIED);
  assert.equal(envCancel.asked.length, 1);
  assert.equal(envCancel.afterWrites, 0);
  const rowCancelled = actionRowMeta('skills_install', cancelled);
  assert.equal(rowCancelled.status, 'cancelled');

  // 2) 安装并启用
  const envEnable = await makeEnv(t, { choice: CONFIRM_LABELS.installAndEnable });
  const installed = await envEnable.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0', target: 'global' },
    envEnable.exec(),
  );
  assert.equal(installed.ok, true);
  assert.equal(installed.enabled, true);
  assert.equal(envEnable.afterWrites, 1);
  const state1 = await envEnable.local.state();
  assert.equal(state1.roots.find(r => r.key === 'dsh').skills.find(s => s.name === 'example-skill').enabled, true);

  // 同名冲突提前拦截，不弹确认卡
  const conflict = await envEnable.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0', target: 'global' },
    envEnable.exec(),
  );
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, 'error.repo.conflict');
  assert.equal(envEnable.asked.length, 1, '同名冲突不得再弹确认卡');

  // 3) 仅安装（保持停用）
  const envDisabled = await makeEnv(t, { choice: CONFIRM_LABELS.installOnly });
  const installedDisabled = await envDisabled.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0', target: 'global' },
    envDisabled.exec(),
  );
  assert.equal(installedDisabled.ok, true);
  assert.equal(installedDisabled.enabled, false);
  const state2 = await envDisabled.local.state();
  assert.equal(state2.roots.find(r => r.key === 'dsh').skills.find(s => s.name === 'example-skill').enabled, false);
});

test('skills_install (Git -> 项目) + skills_toggle + skills_update (含本地修改备份与回退) + skills_uninstall (进回收站)', async t => {
  const env = await makeEnv(t, {
    choose: req => (req.questions[0].id === 'skills-manager-install' ? CONFIRM_LABELS.installAndEnable : CONFIRM_LABELS.confirm),
  });

  // 1) 从 Git 技能仓库安装到已登记项目并启用
  const inst = await env.tools.skills_install.execute(
    { source: 'git', repoId: env.repoId, path: 'skills/reviewer', target: 'project' },
    env.exec(),
  );
  assert.equal(inst.ok, true);
  assert.equal(inst.scope, 'project');
  assert.equal(inst.enabled, true);
  assert.equal(await readFile(join(env.projectDir, '.dsh', 'skills', 'git-reviewer', 'rules.txt'), 'utf8'), 'v1-rules');

  // 2) skills_toggle 停用 -> 再次停用无变更（不弹卡）
  const askBeforeToggle = env.asked.length;
  const disabled = await env.tools.skills_toggle.execute(
    { name: 'git-reviewer', enabled: false },
    env.exec(),
  );
  assert.equal(disabled.ok, true);
  assert.equal(disabled.changed, true);
  assert.equal(disabled.enabled, false);
  assert.equal(env.asked.length, askBeforeToggle + 1);

  const noopToggle = await env.tools.skills_toggle.execute(
    { name: 'git-reviewer', enabled: false },
    env.exec(),
  );
  assert.equal(noopToggle.ok, true);
  assert.equal(noopToggle.changed, false);
  assert.equal(env.asked.length, askBeforeToggle + 1, '状态未变不重复弹确认卡');

  // 3) 推送 v2 并刷新仓库，同时本地修改 rules.txt -> skills_update 确认卡片展示差异与本地修改警告
  await env.repoFix.commitUpdate({
    'skills/reviewer/SKILL.md': '---\nname: git-reviewer\ndescription: Git review helper v2\n---\n\n# Reviewer v2',
    'skills/reviewer/rules.txt': 'v2-rules',
    'skills/reviewer/extra.txt': 'added-file',
  });
  const begin = await env.installations.beginRepositoryRefresh(env.repoId);
  const scanned = await env.gitRepos.fetchAndScan(begin.repo);
  await env.installations.commitRepositoryRefresh(env.repoId, begin.version, {
    ok: true,
    commit: scanned.commit,
    skills: scanned.skills,
    commitStage: () => env.gitRepos.commitStage(env.repoId, scanned.commit, scanned.stageDir),
    discardStage: () => env.gitRepos.discardStage(scanned.stageDir),
  });
  await writeFile(join(env.projectDir, '.dsh', 'skills', 'git-reviewer', 'rules.txt'), 'local-custom');

  const updated = await env.tools.skills_update.execute(
    { repoId: env.repoId, path: 'skills/reviewer', action: 'update', target: 'project' },
    env.exec(),
  );
  assert.equal(updated.ok, true);
  assert.equal(updated.action, 'update');
  const updateCard = env.asked.at(-1).questions[0];
  assert.ok(updateCard.detail.includes('检测到本地修改'));
  assert.ok(updateCard.detail.includes('extra.txt'));
  assert.equal(await readFile(join(env.projectDir, '.dsh', 'skills', 'git-reviewer', 'rules.txt'), 'utf8'), 'v2-rules');

  // 4) 回退到上一版（本地修改备份）
  const rolled = await env.tools.skills_update.execute(
    { repoId: env.repoId, path: 'skills/reviewer', action: 'rollback', target: 'project' },
    env.exec(),
  );
  assert.equal(rolled.ok, true, JSON.stringify(rolled));
  assert.equal(rolled.action, 'rollback');
  assert.equal(await readFile(join(env.projectDir, '.dsh', 'skills', 'git-reviewer', 'rules.txt'), 'utf8'), 'local-custom');

  // 5) 卸载进回收站（不永久删除）
  const uninstalled = await env.tools.skills_uninstall.execute({ name: 'git-reviewer' }, env.exec());
  assert.equal(uninstalled.ok, true, JSON.stringify(uninstalled));
  assert.equal(uninstalled.where, 'trash');
  const trash = await env.local.listTrash();
  assert.equal(trash.length, 1);
  assert.equal(trash[0].name, 'git-reviewer');

  // 6) 只读外部来源（Codex）拒绝卸载且不弹卡
  const askBeforeRo = env.asked.length;
  const ro = await env.tools.skills_uninstall.execute({ name: 'codex-readonly', source: 'codex' }, env.exec());
  assert.equal(ro.ok, false);
  assert.equal(ro.reason, 'error.root.readonly');
  assert.equal(env.asked.length, askBeforeRo);
});

test('确认网关 Fail-Closed：通道缺失、超时、非法自定义文本、子代理多根拒绝与单根代问', async t => {
  // 1) 无 userQuestions 服务
  const envNoSvc = await makeEnv(t, { userQuestions: null });
  const r1 = await envNoSvc.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0' },
    envNoSvc.exec(),
  );
  assert.equal(r1.ok, false);
  assert.equal(r1.reason, CONFIRM_CODES.UNAVAILABLE);

  // 2) 超时拒绝
  const envTimeout = await makeEnv(t, {
    confirmTimeoutMs: 30,
    userQuestions: { ask: () => new Promise(() => {}) },
  });
  const r2 = await envTimeout.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0' },
    envTimeout.exec(),
  );
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, CONFIRM_CODES.TIMEOUT);

  // 3) 带自定义文本的非法应答拒绝
  const envCustom = await makeEnv(t, {
    userQuestions: {
      ask: async req => ({ answers: [{ id: req.questions[0].id, selected: [CONFIRM_LABELS.installOnly], custom: 'extra' }] }),
    },
  });
  const r3 = await envCustom.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0' },
    envCustom.exec(),
  );
  assert.equal(r3.ok, false);
  assert.equal(r3.reason, CONFIRM_CODES.INVALID_ANSWER);

  // 4) 子代理多根且无 parentSession -> 拒绝
  const envMultiRoot = await makeEnv(t, { roots: [{ id: 'root-a' }, { id: 'root-b' }], choice: CONFIRM_LABELS.installOnly });
  const r4 = await envMultiRoot.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0' },
    envMultiRoot.exec({ agent: { id: 'child-1', session: { header: { origin: 'subagent' } } } }),
  );
  assert.equal(r4.ok, false);
  assert.equal(r4.reason, CONFIRM_CODES.DELEGATED);

  // 5) 子代理沿 parentSession 找到匹配主会话 -> 转交主会话弹卡并执行
  const r5 = await envMultiRoot.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0' },
    envMultiRoot.exec({ agent: { id: 'child-1', session: { header: { origin: 'subagent', parentSession: 'root-b' } } } }),
  );
  assert.equal(r5.ok, true);
  assert.equal(envMultiRoot.asked[0].agent.id, 'root-b');
});

test('installActionTools 串行注册、冲突回滚与卸载清理', () => {
  const registered = new Map();
  let cleanup;
  const ctx = {
    tools: {
      register(def) {
        if (registered.has(def.name)) throw new Error('duplicate');
        registered.set(def.name, def);
        return () => registered.delete(def.name);
      },
    },
    effect(fn) { cleanup = fn(); },
    logger: { warn() {} },
  };
  installActionTools(ctx, {
    local: {},
    nacos: {},
    installations: {},
    operations: { enqueue: fn => fn(), signal: new AbortController().signal },
    providers: { getPresetRootsCached: async () => [], afterWrite() {} },
  });
  assert.deepEqual([...registered.keys()], [...ACTION_TOOL_NAMES]);
  for (const def of registered.values()) assert.equal(def.isConcurrencySafe(), false);
  cleanup();
  assert.equal(registered.size, 0);
});

// 缺陷回归：安装、启停等写操作的描述只写了英文界面名，模型在中文回答里会让用户去「Skills Manager 页面」。
// 描述必须按界面实际显示的名称指路：英文名只以「中文名」(英文名) 的形式出现。
test('写操作工具的描述按界面显示的名称指路', () => {
  const registered = new Map();
  installActionTools(
    {
      tools: { register(def) { registered.set(def.name, def); return () => {}; } },
      effect(fn) { fn(); },
      logger: { warn() {} },
    },
    {
      local: {},
      nacos: {},
      installations: {},
      operations: { enqueue: fn => fn(), signal: new AbortController().signal },
      providers: { getPresetRootsCached: async () => [], afterWrite() {} },
    },
  );
  assert.equal(registered.size, ACTION_TOOL_NAMES.length);
  const text = name => modelFacingText(registered.get(name));
  for (const name of ACTION_TOOL_NAMES) {
    assert.equal(bareEnglishLabels(text(name)), 0, `${name} names an interface location only in English`);
    assert.ok(text(name).includes(UI_LABEL_RULE), `${name} tells the model to keep the displayed labels`);
  }
  for (const key of ['discover', 'repositories', 'global', 'project']) {
    assert.ok(text('skills_install').includes(uiLabel(key)), `install names the ${key} location`);
  }
  assert.ok(text('skills_toggle').includes(uiLabel('page')));
  assert.ok(text('skills_uninstall').includes(uiLabel('trash')));
  assert.ok(text('skills_update').includes(uiLabel('repositories')));
});

test('review regressions: TOCTOU drift detection on install/uninstall, update card shows skill name, and error row preserves action/name', async t => {
  // 1) Git skills_install rejects if repository refreshes to a new commit while confirmation card is waiting
  let driftEnv;
  driftEnv = await makeEnv(t, {
    choose: async req => {
      await driftEnv.repoFix.commitUpdate({
        'skills/reviewer/SKILL.md': '---\nname: git-reviewer\ndescription: Git review helper v2\n---\n\n# Drifted v2',
        'skills/reviewer/rules.txt': 'v2-rules',
      });
      const b = await driftEnv.installations.beginRepositoryRefresh(driftEnv.repoId);
      const s = await driftEnv.gitRepos.fetchAndScan(b.repo);
      await driftEnv.installations.commitRepositoryRefresh(driftEnv.repoId, b.version, {
        ok: true, commit: s.commit, skills: s.skills,
        commitStage: () => driftEnv.gitRepos.commitStage(driftEnv.repoId, s.commit, s.stageDir),
        discardStage: () => driftEnv.gitRepos.discardStage(s.stageDir),
      });
      return CONFIRM_LABELS.installOnly;
    },
  });
  const drifted = await driftEnv.tools.skills_install.execute(
    { source: 'git', repoId: driftEnv.repoId, path: 'skills/reviewer', target: 'global' },
    driftEnv.exec(),
  );
  assert.equal(drifted.ok, false);
  assert.equal(drifted.reason, 'error.repo.invalid');
  assert.equal(drifted.action, 'install');
  assert.equal(drifted.name, 'git-reviewer');

  // 2) skills_uninstall re-checks inside enqueue and refuses if skill turned into a symlink during confirmation
  const symlinkTarget = join(driftEnv.root, 'external-dir');
  await mkdir(symlinkTarget, { recursive: true });
  await writeFile(join(symlinkTarget, 'SKILL.md'), '---\nname: swap-skill\ndescription: External\n---\n\nBody');
  let swapEnv;
  swapEnv = await makeEnv(t, {
    choose: async () => {
      const skillDir = join(swapEnv.dshHome, 'skills', 'swap-skill');
      await rm(skillDir, { recursive: true, force: true });
      await symlink(symlinkTarget, skillDir);
      return CONFIRM_LABELS.confirm;
    },
  });
  await mkdir(join(swapEnv.dshHome, 'skills', 'swap-skill'), { recursive: true });
  await writeFile(join(swapEnv.dshHome, 'skills', 'swap-skill', 'SKILL.md'), '---\nname: swap-skill\ndescription: Mutable\n---\n\nBody');
  const swappedRes = await swapEnv.tools.skills_uninstall.execute({ name: 'swap-skill', source: 'dsh' }, swapEnv.exec());
  assert.equal(swappedRes.ok, false);
  assert.equal(swappedRes.reason, 'error.skill.linked');
  assert.equal(swappedRes.action, 'uninstall');
  assert.equal(swappedRes.name, 'swap-skill');

  // 3) skills_update card shows real skill name & repoLabel, and disable/rollback failures preserve action & name in actionRowMeta
  const env = await makeEnv(t, { choice: CONFIRM_LABELS.confirm });
  const disableMiss = await env.tools.skills_toggle.execute({ name: 'nonexistent', enabled: false }, env.exec());
  assert.equal(disableMiss.ok, false);
  const disableMeta = actionRowMeta('skills_toggle', disableMiss);
  assert.equal(disableMeta.action, 'disable');
  assert.equal(disableMeta.name, 'nonexistent');

  const rollbackMiss = await env.tools.skills_update.execute(
    { repoId: env.repoId, path: 'skills/reviewer', action: 'rollback', target: 'global' },
    env.exec(),
  );
  assert.equal(rollbackMiss.ok, false);
  const rollbackMeta = actionRowMeta('skills_update', rollbackMiss);
  assert.equal(rollbackMeta.action, 'rollback');

  // Install then cancel update -> confirmation card must include skill name & repo owner/name
  const envCancel = await makeEnv(t, {
    choose: req => (req.questions[0].id === 'skills-manager-install' ? CONFIRM_LABELS.installOnly : CONFIRM_LABELS.cancel),
  });
  assert.equal((await envCancel.tools.skills_install.execute(
    { source: 'git', repoId: envCancel.repoId, path: 'skills/reviewer', target: 'global' },
    envCancel.exec(),
  )).ok, true);
  const cancelUpdate = await envCancel.tools.skills_update.execute(
    { repoId: envCancel.repoId, path: 'skills/reviewer', action: 'update', target: 'global' },
    envCancel.exec(),
  );
  assert.equal(cancelUpdate.ok, false);
  assert.equal(cancelUpdate.name, 'git-reviewer');
  const updateQuestion = envCancel.asked[1].questions[0];
  assert.ok(updateQuestion.question.includes('git-reviewer'));
  assert.ok(updateQuestion.detail.includes('corp-org/demo-skills'));
});

test('二轮审查回归：中止归类为已取消、未登记工作区前置拒绝与安装后启用失败降级', async t => {
  // A5: error.repo.cancelled 与 error.nacos.cancelled 均映射为 cancelled
  assert.equal(
    actionRowMeta('skills_install', { ok: false, action: 'install', name: 'x', reason: 'error.repo.cancelled', detail: '已取消' }).status,
    'cancelled',
  );
  assert.equal(
    actionRowMeta('skills_install', { ok: false, action: 'install', name: 'x', reason: 'error.nacos.cancelled', detail: '已取消' }).status,
    'cancelled',
  );

  // B1: skills_toggle 与 skills_uninstall 对未登记工作区前置拒绝，不触发扫描或弹卡
  const env = await makeEnv(t, { choice: CONFIRM_LABELS.confirm });
  const rogueWs = join(env.root, 'unregistered-workspace');
  await mkdir(rogueWs, { recursive: true });
  const askedBefore = env.asked.length;
  const badToggle = await env.tools.skills_toggle.execute({ name: 'git-reviewer', enabled: true, workspace: rogueWs }, env.exec());
  assert.equal(badToggle.ok, false);
  assert.equal(badToggle.reason, 'error.workspace.unregistered');
  const badUninstall = await env.tools.skills_uninstall.execute({ name: 'git-reviewer', workspace: rogueWs }, env.exec());
  assert.equal(badUninstall.ok, false);
  assert.equal(badUninstall.reason, 'error.workspace.unregistered');
  assert.equal(env.asked.length, askedBefore, '未登记工作区必须前置拒绝，不能弹确认卡');

  // B4: 安装并启用时 setSkillEnabled 抛预期错误（如策略文件锁/待确认），应诚实降级为已安装未启用且仍触发 afterWrite
  const envEnableWarn = await makeEnv(t, {
    choice: CONFIRM_LABELS.installAndEnable,
    localOverrides: {
      setSkillEnabled: async () => {
        const err = new Error('policy update pending');
        err.code = 'error.policy.corrupt';
        err.statusCode = 409;
        throw err;
      },
    },
  });
  const res = await envEnableWarn.tools.skills_install.execute(
    { source: 'git', repoId: envEnableWarn.repoId, path: 'skills/reviewer', target: 'global' },
    envEnableWarn.exec(),
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.enabled, false);
  assert.ok(typeof res.enableWarning === 'string' && res.enableWarning.length > 0);
  assert.equal(envEnableWarn.afterWrites, 1, '即使启用阶段抛预期错误，安装落盘后仍须触发 afterWrite');
  assert.equal(await readFile(join(envEnableWarn.dshHome, 'skills', 'git-reviewer', 'rules.txt'), 'utf8'), 'v1-rules');
});

test('三轮审查回归：多工作区会话下启停与卸载严格命中确认卡所示项目，不误伤 projectCwds[0]', async t => {
  const env = await makeEnv(t, { choice: CONFIRM_LABELS.confirm, extraProjects: ['proj-b'] });
  const projA = env.projectDir;
  const projB = env.extraProjects[0];

  // 两个项目里放同名技能 dup-skill，内容不同
  const skillA = join(projA, '.dsh', 'skills', 'dup-skill');
  const skillB = join(projB, '.dsh', 'skills', 'dup-skill');
  await mkdir(skillA, { recursive: true });
  await mkdir(skillB, { recursive: true });
  await writeFile(join(skillA, 'SKILL.md'), '---\nname: dup-skill\ndescription: Skill in project A\n---\n\nfrom-A');
  await writeFile(join(skillB, 'SKILL.md'), '---\nname: dup-skill\ndescription: Skill in project B\n---\n\nfrom-B');

  const snapshot = await env.local.state({ projectCwds: [projA, projB] });
  const realA = await realpath(projA);
  const realB = await realpath(projB);
  const rootA = snapshot.roots.find(r => r.scope === 'project' && r.projectRoot === realA);
  const rootB = snapshot.roots.find(r => r.scope === 'project' && r.projectRoot === realB);
  assert.ok(rootA && rootB && rootA.key !== rootB.key);

  // 1) 不传 workspace、仅指定 source = rootB.key 停用 -> 只能停用 projB，projA 仍保持启用！
  const toggled = await env.tools.skills_toggle.execute(
    { name: 'dup-skill', enabled: false, source: rootB.key },
    env.exec(),
  );
  assert.equal(toggled.ok, true, JSON.stringify(toggled));
  const afterToggle = await env.local.state({ projectCwds: [projA, projB] });
  assert.equal(afterToggle.roots.find(r => r.key === rootB.key).skills.find(s => s.name === 'dup-skill').enabled, false);
  assert.equal(afterToggle.roots.find(r => r.key === rootA.key).skills.find(s => s.name === 'dup-skill').enabled, true);

  // 2) 不传 workspace、仅指定 source = rootB.key 卸载 -> 只能卸载 projB，projA 副本必须完好无损！
  const uninstalled = await env.tools.skills_uninstall.execute(
    { name: 'dup-skill', source: rootB.key },
    env.exec(),
  );
  assert.equal(uninstalled.ok, true, JSON.stringify(uninstalled));
  assert.equal(await readFile(join(skillA, 'SKILL.md'), 'utf8'), '---\nname: dup-skill\ndescription: Skill in project A\n---\n\nfrom-A');
  await assert.rejects(() => readFile(join(skillB, 'SKILL.md'), 'utf8'), { code: 'ENOENT' });
});

test('对话内企业技能升级：skills_install 写入 seriesId，skills_update (enterprise) 展示 SKILL.md Diff、三选一/二选一确认、防 TOCTOU 与拒回退', async t => {
  const choices = [];
  const env = await makeEnv(t, {
    choose: req => {
      const next = choices.shift();
      return typeof next === 'function' ? next(req) : next ?? CONFIRM_LABELS.cancel;
    },
  });
  const setEnterpriseVersion = (version, body, resourceText) => {
    const skillMd = `---\nname: example-skill\ndescription: 企业技能 ${version}\n---\n${body}\n`;
    env.nacosFix.state.version = version;
    env.nacosFix.state.bytes = zipSync({
      'example-skill/SKILL.md': strToU8(skillMd),
      'example-skill/scripts/example.txt': strToU8(resourceText),
      'example-skill/assets/binary.dat': new Uint8Array([0, 255, 17]),
    });
    env.nacosFix.state.versionDetail = {
      code: 0,
      data: {
        namespaceId: 'public',
        name: 'example-skill',
        description: `企业技能 ${version}`,
        skillMd,
        resource: {
          'scripts:example.txt': { name: 'example.txt', type: 'scripts', content: resourceText },
          'assets:binary.dat': { name: 'binary.dat', type: 'assets', content: Buffer.from([0, 255, 17]).toString('base64'), metadata: { encoding: 'base64' } },
        },
      },
    };
  };

  // 1) 通过对话安装 v1.0.0 并启用
  setEnterpriseVersion('1.0.0', 'Old step', 'res-v1');
  choices.push(CONFIRM_LABELS.installAndEnable);
  const installed = await env.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0', target: 'global' },
    env.exec(),
  );
  assert.equal(installed.ok, true, JSON.stringify(installed));
  assert.equal(installed.enabled, true);

  // 企业技能升级拒绝 rollback 动作
  const badRollback = await env.tools.skills_update.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.1.0', action: 'rollback' },
    env.exec(),
  );
  assert.equal(badRollback.ok, false);
  assert.equal(badRollback.reason, 'error.proto.invalidParams');

  // 2) 远端发布 v1.1.0 且本地已修改 -> 确认卡片明示当前/目标版本、内嵌版本差异段、默认推荐首项「升级并保持启用（推荐）」（模拟真实 DSH Web 剥离「（推荐）」后缀回传）
  await writeFile(join(env.dshHome, 'skills', 'example-skill', 'scripts', 'example.txt'), 'local-edit');
  setEnterpriseVersion('1.1.0', 'New step\nAdded step', 'res-v2');
  choices.push(req => {
    const q = req.questions[0];
    assert.equal(q.id, 'skills-manager-upgrade-enterprise');
    assert.ok(q.question.includes('v1.0.0'));
    assert.ok(q.question.includes('v1.1.0'));
    assert.ok(q.detail.includes('当前版本'));
    assert.ok(q.detail.includes('目标版本'));
    assert.ok(q.detail.includes('### 版本差异'));
    assert.ok(q.detail.includes('```diff'));
    assert.ok(q.detail.includes('-Old step'));
    assert.ok(q.detail.includes('+New step'));
    assert.ok(q.detail.includes('检测到本地修改'));
    // 真实工具输出交给客户端确认卡的真实解析器：两端的详情契约一致。
    assert.equal(q.id, UPGRADE_CONFIRM_QUESTION_ID, '工具轴与客户端卡片用同一个问题 ID');
    const card = parseUpgradeConfirmDetail(q.detail);
    assert.equal(card.meta.length, 4);
    assert.match(card.meta[2].value, /^\+\d+ \/ -\d+ 行$/);
    assert.equal(card.warningIsLocalModified, true);
    assert.ok(card.diffLines.some(line => line.text === '+New step'));
    assert.deepEqual(q.options.map(o => o.label), [
      CONFIRM_LABELS.upgradeAndKeepEnabled,
      CONFIRM_LABELS.upgradeAndDisable,
      CONFIRM_LABELS.cancel,
    ]);
    return '升级并保持启用';
  });
  const up1 = await env.tools.skills_update.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.1.0', target: 'global' },
    env.exec(),
  );
  assert.equal(up1.ok, true, JSON.stringify(up1));
  assert.equal(up1.fromVersion, '1.0.0');
  assert.equal(up1.toVersion, '1.1.0');
  assert.equal(up1.enabled, true);
  assert.equal(await readFile(join(env.dshHome, 'skills', 'example-skill', 'scripts', 'example.txt'), 'utf8'), 'res-v2');
  const meta1 = actionRowMeta('skills_update', up1);
  assert.equal(meta1.status, 'succeeded');
  assert.equal(meta1.enabled, true);

  // 2.5) 已启用副本显式选择「升级并安全停用」 -> 升级至 v1.1.5 并转为停用
  setEnterpriseVersion('1.1.5', 'v1.1.5 step', 'res-v115');
  choices.push(() => CONFIRM_LABELS.upgradeAndDisable);
  const upDisable = await env.tools.skills_update.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.1.5', target: 'global' },
    env.exec(),
  );
  assert.equal(upDisable.ok, true, JSON.stringify(upDisable));
  assert.equal(upDisable.enabled, false);

  // 3) 当前停用态升级至 v1.2.0 -> 含确认/取消，升级后保持停用
  setEnterpriseVersion('1.2.0', 'v1.2 step', 'res-v3');
  choices.push(req => {
    assert.deepEqual(req.questions[0].options.map(o => o.label), [
      CONFIRM_LABELS.confirm,
      CONFIRM_LABELS.cancel,
    ]);
    return CONFIRM_LABELS.confirm;
  });
  const up2 = await env.tools.skills_update.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.2.0', target: 'global' },
    env.exec(),
  );
  assert.equal(up2.ok, true, JSON.stringify(up2));
  assert.equal(up2.enabled, false);
  assert.equal(await readFile(join(env.dshHome, 'skills', 'example-skill', 'scripts', 'example.txt'), 'utf8'), 'res-v3');

  // 4) 确认期间远端包内容漂移 -> fail-closed 拒绝 error.nacos.stalePreview 且不改本地文件
  setEnterpriseVersion('1.3.0', 'v1.3 preview', 'res-v4-preview');
  choices.push(() => {
    setEnterpriseVersion('1.3.0', 'v1.3 drifted after confirm', 'res-v4-drifted');
    return CONFIRM_LABELS.confirm;
  });
  const drifted = await env.tools.skills_update.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.3.0', target: 'global' },
    env.exec(),
  );
  assert.equal(drifted.ok, false);
  assert.equal(drifted.reason, 'error.nacos.stalePreview');
  assert.equal(await readFile(join(env.dshHome, 'skills', 'example-skill', 'scripts', 'example.txt'), 'utf8'), 'res-v3');
});

test('skills_install 默认优先安装到当前会话项目工作区，无绑定工作区时回退全局；显式指定 project/workspace 时不静默回退', async t => {
  // 1) 未传 target 且当前会话绑定已登记工作区 -> 默认安装到项目级
  const envProj = await makeEnv(t, { choice: CONFIRM_LABELS.installOnly });
  const toProject = await envProj.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0' },
    envProj.exec(),
  );
  assert.equal(toProject.ok, true, JSON.stringify(toProject));
  assert.equal(toProject.scope, 'project');
  assert.equal(toProject.workspace, envProj.projectDir);
  assert.ok(envProj.asked[0].questions[0].detail.includes('项目技能'));
  assert.ok(await readFile(join(envProj.projectDir, '.dsh', 'skills', 'example-skill', 'SKILL.md'), 'utf8'));

  // 2) 未传 target 且当前会话未绑定工作区 -> 自动回退全局技能
  const envNoWs = await makeEnv(t, { choice: CONFIRM_LABELS.installOnly, projectCwds: () => [] });
  const toGlobalFallback = await envNoWs.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0' },
    envNoWs.exec(),
  );
  assert.equal(toGlobalFallback.ok, true, JSON.stringify(toGlobalFallback));
  assert.equal(toGlobalFallback.scope, 'user');
  assert.equal(toGlobalFallback.workspace, undefined);
  assert.ok(envNoWs.asked[0].questions[0].detail.includes('全局技能'));
  assert.ok(await readFile(join(envNoWs.dshHome, 'skills', 'example-skill', 'SKILL.md'), 'utf8'));

  // 3) 显式传 target: "project" 但当前会话无绑定工作区 -> 明确报错，不静默回退全局
  const askBeforeExplicit = envNoWs.asked.length;
  const explicitProjFail = await envNoWs.tools.skills_install.execute(
    { source: 'git', repoId: envNoWs.repoId, path: 'skills/reviewer', target: 'project' },
    envNoWs.exec(),
  );
  assert.equal(explicitProjFail.ok, false);
  assert.equal(explicitProjFail.reason, 'error.workspace.unregistered');
  assert.equal(envNoWs.asked.length, askBeforeExplicit, '目标校验失败不得弹确认卡');

  // 4) 未传 target 但显式传了未登记 workspace -> 明确报错，不静默回退全局
  const invalidWsFail = await envNoWs.tools.skills_install.execute(
    { source: 'git', repoId: envNoWs.repoId, path: 'skills/reviewer', workspace: join(envNoWs.root, 'not-registered') },
    envNoWs.exec(),
  );
  assert.equal(invalidWsFail.ok, false);
  assert.equal(invalidWsFail.reason, 'error.workspace.unregistered');
  assert.equal(envNoWs.asked.length, askBeforeExplicit);

  // 5) target: "global" 同时传 workspace 属于矛盾参数 -> 明确拒绝且不弹确认卡
  const conflictInstall = await envProj.tools.skills_install.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.0.0', target: 'global', workspace: envProj.projectDir },
    envProj.exec(),
  );
  assert.equal(conflictInstall.ok, false);
  assert.equal(conflictInstall.reason, 'error.proto.invalidParams');
});

test('skills_update 传入 workspace 但省略 target 时定向更新项目副本，且拒绝 target: "global" 与 workspace 并用', async t => {
  const choices = [];
  const env = await makeEnv(t, {
    choose: () => choices.shift() ?? CONFIRM_LABELS.cancel,
  });
  const setEnterpriseVersion = (version, body, resourceText) => {
    const skillMd = `---\nname: example-skill\ndescription: 企业技能 ${version}\n---\n${body}\n`;
    env.nacosFix.state.version = version;
    env.nacosFix.state.bytes = zipSync({
      'example-skill/SKILL.md': strToU8(skillMd),
      'example-skill/scripts/example.txt': strToU8(resourceText),
    });
    env.nacosFix.state.versionDetail = {
      code: 0,
      data: {
        namespaceId: 'public',
        name: 'example-skill',
        description: `企业技能 ${version}`,
        skillMd,
        resource: { 'scripts:example.txt': { name: 'example.txt', type: 'scripts', content: resourceText } },
      },
    };
  };

  // 同时在全局与项目安装 v1.0.0
  setEnterpriseVersion('1.0.0', 'v1 body', 'res-v1');
  choices.push(CONFIRM_LABELS.installOnly, CONFIRM_LABELS.installOnly);
  assert.equal((await env.tools.skills_install.execute({ source: 'enterprise', name: 'example-skill', version: '1.0.0', target: 'global' }, env.exec())).ok, true);
  assert.equal((await env.tools.skills_install.execute({ source: 'enterprise', name: 'example-skill', version: '1.0.0', target: 'project', workspace: env.projectDir }, env.exec())).ok, true);

  setEnterpriseVersion('1.1.0', 'v2 body', 'res-v2');
  const asksBeforeConflict = env.asked.length;
  const conflictUpdate = await env.tools.skills_update.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.1.0', target: 'global', workspace: env.projectDir },
    env.exec(),
  );
  assert.equal(conflictUpdate.ok, false);
  assert.equal(conflictUpdate.reason, 'error.proto.invalidParams');
  assert.equal(env.asked.length, asksBeforeConflict, '矛盾参数不得弹确认卡');

  // 仅传 workspace（不传 target）-> 必须命中项目副本，绝不能误改全局副本
  choices.push(CONFIRM_LABELS.confirm);
  const projectOnly = await env.tools.skills_update.execute(
    { source: 'enterprise', name: 'example-skill', version: '1.1.0', workspace: env.projectDir },
    env.exec(),
  );
  assert.equal(projectOnly.ok, true, JSON.stringify(projectOnly));
  assert.equal(projectOnly.scope, 'project');
  assert.equal(projectOnly.workspace, env.projectDir);
  assert.equal(await readFile(join(env.projectDir, '.dsh', 'skills', 'example-skill', 'scripts', 'example.txt'), 'utf8'), 'res-v2');
  assert.equal(await readFile(join(env.dshHome, 'skills', 'example-skill', 'scripts', 'example.txt'), 'utf8'), 'res-v1', '全局副本不得被误升级');
});
