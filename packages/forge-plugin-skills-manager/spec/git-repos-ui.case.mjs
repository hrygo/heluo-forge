import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { clientModule } from './fixtures/client-module.mjs';

const {
  createGitReposUI,
  createClientOperations,
  gitReposLocales,
  defaultDestination,
  destinationPayload,
  destinationReady,
  failureDetails,
  normalizeApiFailure,
} = clientModule;

const h = React.createElement;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const text = (node) =>
  typeof node === 'string'
    ? node
    : !node || node.type === 'style'
      ? ''
      : Array.isArray(node)
        ? node.map(text).join('')
        : text(node.children);

const translate = (key, params = {}) =>
  (
    gitReposLocales.zh[key] ||
    { 'btn.detail': '查看详情', 'btn.close': '关闭', 'btn.cancel': '取消', 'format.locale': 'zh-CN' }[key] ||
    key
  ).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? `{${name}}`));

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
};

async function harness(t, initial = {}) {
  const calls = [];
  const installs = [];
  const navigated = [];
  const options = {
    enabled: true,
    repositories: [],
    workspaces: [{ name: 'DemoProj', path: '/proj', available: true, registeredPaths: ['/proj'], skillCount: 0 }],
    sessionDirectory: '',
    holdInstall: false,
    failTransport: false,
    outcome: { state: 'pending' },
    previewResponse: {
      token: 'tok-1',
      commit: '2222222222222222222222222222222222222222',
      localModified: false,
      changes: [{ path: 'SKILL.md', kind: 'modified' }, { path: 'extra.txt', kind: 'added' }],
      rollback: false,
    },
    ...initial,
  };
  let refreshed = 0;
  let renderer;
  let openAddRef;
  let setPendingMutationRef;

  const api = async (path, init = {}) => {
    calls.push({ path, init });
    if (path === '/repos') {
      return {
        enabled: options.enabled,
        repositories: structuredClone(options.repositories),
        warnings: [],
      };
    }
    if (path === '/repos/add') {
      const body = JSON.parse(init.body);
      const repo = {
        id: 'repo-1',
        url: body.url,
        owner: 'corp-org',
        name: 'skills-repo',
        ref: body.ref || '',
        subdirectory: body.subdirectory || '',
        commit: null,
        refreshedAt: null,
        error: null,
        skills: [],
      };
      options.repositories.push(repo);
      return repo;
    }
    if (path === '/repos/refresh') {
      const body = JSON.parse(init.body);
      const repo = options.repositories.find((r) => r.id === body.id);
      if (repo) {
        repo.commit = '1111111111111111111111111111111111111111';
        repo.skills = [
          {
            path: 'skills/demo',
            name: 'demo-skill',
            description: 'Demo repository skill',
            valid: true,
            documentHash: 'a'.repeat(64),
            descriptionTokens: 12,
            bodyTokens: 45,
            status: 'available',
            installations: [],
          },
        ];
      }
      return repo;
    }
    if (path === '/repos/detail') {
      const body = JSON.parse(init.body);
      const repo = options.repositories.find((r) => r.id === body.id);
      const skill = repo?.skills.find((s) => s.path === body.path);
      return {
        path: body.path,
        name: skill.name,
        description: skill.description,
        body: '# Safe Heading\n\n<script>alert(1)</script>\n\n[Click](javascript:alert(1))\n\n[Docs](https://github.com/corp-org/skills-repo)',
        valid: true,
        documentHash: skill.documentHash,
        commit: repo.commit,
        files: ['SKILL.md', 'scripts/run.sh'],
        repo: { id: repo.id, owner: repo.owner, name: repo.name, ref: repo.ref, subdirectory: repo.subdirectory, url: repo.url },
        installations: structuredClone(skill.installations || []),
      };
    }
    if (path === '/workspaces') {
      return { items: structuredClone(options.workspaces) };
    }
    if (path === '/state') {
      return { roots: [{ key: 'dsh', path: '/workspace/skills', mutable: true }] };
    }
    if (path.startsWith('/repos/install-status?')) {
      return options.outcome;
    }
    if (path === '/repos/install') {
      if (options.failTransport) throw new TypeError('network dropped');
      if (options.holdInstall) {
        const pending = deferred();
        installs.push(pending);
        return pending.promise;
      }
      const body = JSON.parse(init.body);
      const repo = options.repositories.find((r) => r.id === body.id);
      const skill = repo?.skills.find((s) => s.path === body.path);
      if (skill) {
        skill.status = 'installed';
        skill.installations.push({
          installedRoot: 'dsh',
          ...(body.workspace ? { installedWorkspace: body.workspace } : {}),
          state: 'installed',
          tracked: true,
          updateAvailable: false,
          canRollback: false,
          canUninstall: true,
        });
      }
      return { name: skill.name, root: '/workspace/skills', enabled: body.enableAfterInstall === true };
    }
    if (path === '/repos/preview') {
      if (typeof options.previewHandler === 'function') return options.previewHandler(init);
      const body = JSON.parse(init.body);
      return { ...options.previewResponse, rollback: body.rollback === true };
    }
    if (path === '/repos/update' || path === '/repos/rollback') {
      return { name: 'demo-skill', commit: options.previewResponse.commit };
    }
    if (path === '/repos/uninstall') {
      return { ok: true };
    }
    if (path === '/repos/clear-pending') {
      if (typeof options.clearPendingHandler === 'function') return options.clearPendingHandler(init);
      const body = JSON.parse(init.body);
      const repo = options.repositories.find((r) => r.id === body.id);
      const skill = repo?.skills.find((s) => s.path === body.path);
      if (skill) {
        skill.installations = skill.installations.filter((c) => c.state !== 'pending');
        skill.status = skill.installations.length ? skill.installations[0].state : 'available';
      }
      return { cleared: true };
    }
    if (path === '/repos/remove') {
      const body = JSON.parse(init.body);
      options.repositories = options.repositories.filter((r) => r.id !== body.id);
      return { id: body.id };
    }
    throw new Error('Unexpected API: ' + path);
  };

  function Button({ variant: _v, size: _s, icon, children, ...props }) {
    return h('button', props, icon, children);
  }
  function Modal({ title, description, children, footer, onClose }) {
    return h('section', { role: 'dialog' }, h('h2', null, title), description ? h('p', null, description) : null, h('button', { 'aria-label': '关闭弹窗', onClick: onClose }), children, footer);
  }
  function SourceSelect({ value, options: opts, onChange, label, disabled }) {
    return h(
      'select',
      { 'aria-label': label, value, disabled, onChange: (e) => onChange(e.target.value) },
      opts.map((opt) => h('option', { key: opt.value, value: opt.value, disabled: opt.disabled }, opt.label)),
    );
  }

  const useUI = createGitReposUI({
    react: React,
    Modal,
    Input: 'input',
    Button,
    SourceSelect,
    destination: { defaultDestination, destinationPayload, destinationReady },
    api,
    headers: { 'x-dsh-skills-manager': '1' },
    translateError: (_t, payload) => {
      const details = failureDetails(payload);
      return details.code ? translate(details.code) : details.message;
    },
    renderBrandIcon: () => h('span', { className: 'brand-icon' }, 'G'),
  });

  function App() {
    const [pendingMutation, setPendingMutation] = React.useState(false);
    setPendingMutationRef = setPendingMutation;
    const ui = useUI({
      active: true,
      pendingMutation,
      sessionDirectory: options.sessionDirectory,
      t: translate,
      onInstalled: async () => {
        refreshed++;
      },
      onNavigate: (target) => navigated.push(target),
    });
    openAddRef = ui.openAdd;
    return ui.content;
  }

  const flush = async () => {
    await act(async () => {
      await tick();
    });
  };
  const event = async (fn) => {
    await act(async () => {
      fn();
      await tick();
    });
  };
  await act(async () => {
    renderer = TestRenderer.create(h(App));
    await tick();
  });
  t.after(() => {
    act(() => renderer.unmount());
  });

  const button = (label) =>
    renderer.root.findAllByType('button').find((node) => text(node) === label || node.props['aria-label'] === label);
  const body = () => text(renderer.toJSON());

  return {
    options,
    calls,
    installs,
    navigated,
    renderer,
    flush,
    event,
    button,
    body,
    get refreshed() {
      return refreshed;
    },
    openAdd: () => event(() => openAddRef()),
    setPendingMutation: (value) => event(() => setPendingMutationRef(value)),
    setSessionDirectory: (dir) => {
      options.sessionDirectory = dir;
      return event(() => renderer.update(h(App)));
    },
    click: (label) =>
      event(() => {
        const node = button(label);
        assert.ok(node, `Button missing: ${label}`);
        assert.ok(!node.props.disabled, `Button disabled: ${label}`);
        node.props.onClick?.();
      }),
  };
}

test('技能仓库空态 -> 添加仓库并自动扫描 -> 安全详情渲染 -> 安装并导航', async (t) => {
  const ui = await harness(t);
  assert.ok(ui.body().includes('尚未添加技能仓库'));

  await ui.openAdd();
  assert.ok(!ui.body().includes('安装后自动启用') && !ui.body().includes('安装后保持停用'), 'add repo modal must not show install enable hints');
  const urlInput = ui.renderer.root.findAllByType('input')[0];
  await ui.event(() => urlInput.props.onChange({ target: { value: 'https://github.com/corp-org/skills-repo' } }));
  await ui.click('添加并扫描');

  assert.ok(ui.calls.some((c) => c.path === '/repos/add'));
  assert.ok(ui.calls.some((c) => c.path === '/repos/refresh'));
  assert.ok(ui.body().includes('corp-org/skills-repo'));
  assert.ok(ui.body().includes('demo-skill'));
  assert.ok(ui.body().includes('1111111'));

  await ui.click('查看详情');
  const html = JSON.stringify(ui.renderer.toJSON());
  assert.ok(html.includes('Safe Heading'));
  assert.ok(!html.includes('<script>'), 'Markdown must skip raw HTML script');
  assert.ok(!html.includes('javascript:alert'), 'Markdown must strip unsafe javascript: URL');
  assert.ok(html.includes('https://github.com/corp-org/skills-repo'));
  assert.ok(ui.body().includes('安装后自动启用'));
  assert.ok(!ui.body().includes('安装后自动启用（可取消勾选）。'), 'footer must not duplicate the checkbox hint');
  const enableBox = ui.renderer.root.findAllByType('input').find((node) => node.props.type === 'checkbox');
  assert.ok(enableBox, 'git detail modal shows enableAfterInstall checkbox');
  assert.equal(enableBox.props.checked, true, 'git enableAfterInstall defaults to checked');

  await ui.click('安装到本地');
  assert.equal(ui.refreshed, 1);
  assert.ok(ui.body().includes('已安装并启用 demo-skill。'));
  const installCall = ui.calls.find((c) => c.path === '/repos/install');
  const installBody = JSON.parse(installCall.init.body);
  assert.equal(installBody.workspace, '/proj');
  assert.equal(installBody.enableAfterInstall, true);

  await ui.click('前往项目技能');
  assert.deepEqual(ui.navigated, [{ name: 'demo-skill', scope: 'workspace', workspace: '/proj' }]);
});

test('技能仓库禁用态显示明确说明且隐藏添加入口', async (t) => {
  const ui = await harness(t, { enabled: false });
  assert.ok(ui.body().includes('技能仓库功能已停用'));
  assert.equal(ui.button('添加仓库'), undefined);
});

test('安装传输中断后进入待确认态，并通过 /repos/install-status 核对回执', async (t) => {
  const ui = await harness(t, {
    failTransport: true,
    repositories: [
      {
        id: 'repo-1',
        url: 'https://gitee.com/corp-org/skills-repo',
        owner: 'corp-org',
        name: 'skills-repo',
        ref: 'main',
        subdirectory: '',
        commit: '1111111111111111111111111111111111111111',
        refreshedAt: '2026-12-07T00:00:00Z',
        error: null,
        skills: [
          {
            path: 'skills/demo',
            name: 'demo-skill',
            description: 'Demo',
            valid: true,
            documentHash: 'a'.repeat(64),
            status: 'available',
            installations: [],
          },
        ],
      },
    ],
  });

  await ui.click('查看详情');
  await ui.click('安装到本地');
  assert.equal(ui.refreshed, 0);
  assert.equal(ui.button('安装到本地').props.disabled, true);
  assert.ok(ui.button('核对安装结果'));

  ui.options.outcome = { state: 'succeeded', result: { name: 'demo-skill', root: '/workspace/skills' } };
  await ui.click('核对安装结果');
  assert.equal(ui.refreshed, 1);
  assert.ok(ui.body().includes('已确认 demo-skill 已安装'));
});

test('Phase 2：审查更新差异、本地修改强确认门禁、回退与卸载', async (t) => {
  const ui = await harness(t, {
    previewResponse: {
      token: 'tok-mod',
      commit: '2222222222222222222222222222222222222222',
      localModified: true,
      changes: [
        { path: 'extra.txt', kind: 'added' },
        { path: 'SKILL.md', kind: 'modified' },
      ],
      rollback: false,
    },
    repositories: [
      {
        id: 'repo-1',
        url: 'https://github.com/corp-org/skills-repo',
        owner: 'corp-org',
        name: 'skills-repo',
        ref: 'main',
        subdirectory: '',
        commit: '2222222222222222222222222222222222222222',
        refreshedAt: '2026-12-07T00:00:00Z',
        error: null,
        skills: [
          {
            path: 'skills/demo',
            name: 'demo-skill',
            description: 'Demo',
            valid: true,
            documentHash: 'a'.repeat(64),
            status: 'modified',
            installations: [
              {
                installedRoot: 'dsh',
                state: 'modified',
                tracked: true,
                updateAvailable: true,
                canRollback: true,
                canUninstall: true,
              },
            ],
          },
        ],
      },
    ],
  });

  // Review update with localModified=true -> button disabled until checkbox ticked
  await ui.click('审查更新');
  assert.ok(ui.body().includes('extra.txt'));
  assert.ok(ui.body().includes('检测到本地副本已被手动修改'));
  assert.equal(ui.button('备份并更新').props.disabled, true);

  const checkbox = ui.renderer.root.findAllByType('input').find((node) => node.props.type === 'checkbox');
  await ui.event(() => checkbox.props.onChange({ target: { checked: true } }));
  assert.equal(ui.button('备份并更新').props.disabled, false);

  await ui.click('备份并更新');
  const updateCall = ui.calls.find((c) => c.path === '/repos/update');
  assert.ok(updateCall);
  assert.equal(JSON.parse(updateCall.init.body).overwrite, true);

  // Uninstall flow
  await ui.click('卸载');
  assert.ok(ui.body().includes('卸载仓库技能？'));
  const confirmUninstallBtn = ui.renderer.root
    .findAllByType('button')
    .filter((node) => text(node) === '卸载')
    .at(-1);
  await ui.event(() => confirmUninstallBtn.props.onClick());
  assert.ok(ui.calls.some((c) => c.path === '/repos/uninstall'));
});

test('review regressions: modified status filter matches copy.state, stale preview ignored, and error/status locales complete', async (t) => {
  // 1) Error & status locale keys match backend codes
  for (const locale of [gitReposLocales.zh, gitReposLocales.en]) {
    assert.ok(locale['error.repo.disk']);
    assert.ok(locale['error.repo.duplicate']);
    assert.ok(locale['gitRepos.status.pending']);
  }

  // 2) Backend sends skill.status="installed" with copy.state="modified": modified filter must match!
  const firstPreview = deferred();
  const secondPreview = deferred();
  let previewCount = 0;
  const ui = await harness(t, {
    previewHandler: () => (++previewCount === 1 ? firstPreview.promise : secondPreview.promise),
    repositories: [
      {
        id: 'repo-1',
        url: 'https://github.com/corp-org/skills-repo',
        owner: 'corp-org',
        name: 'skills-repo',
        ref: 'main',
        subdirectory: '',
        commit: '2222222222222222222222222222222222222222',
        refreshedAt: '2026-12-09T00:00:00Z',
        error: null,
        skills: [
          {
            path: 'skills/mod',
            name: 'modified-skill',
            description: 'Locally edited skill',
            valid: true,
            documentHash: 'a'.repeat(64),
            status: 'installed',
            installations: [
              {
                installedRoot: 'dsh',
                state: 'modified',
                tracked: true,
                updateAvailable: true,
                canRollback: true,
                canUninstall: true,
              },
            ],
          },
          {
            path: 'skills/clean',
            name: 'clean-skill',
            description: 'Unmodified skill',
            valid: true,
            documentHash: 'b'.repeat(64),
            status: 'installed',
            installations: [
              {
                installedRoot: 'dsh',
                state: 'installed',
                tracked: true,
                updateAvailable: false,
                canRollback: false,
                canUninstall: true,
              },
            ],
          },
        ],
      },
    ],
  });

  // Select "modified" in the status filter SourceSelect
  const selects = ui.renderer.root.findAllByType('select');
  const statusSelect = selects.find((node) => node.props['aria-label'] === '全部状态');
  assert.ok(statusSelect);
  await ui.event(() => statusSelect.props.onChange({ target: { value: 'modified' } }));
  assert.ok(ui.body().includes('modified-skill'));
  assert.equal(ui.body().includes('clean-skill'), false);

  // 3) Stale preview response from closed modal must NOT overwrite newly opened rollback preview
  await ui.click('审查更新');
  await ui.click('取消');
  await ui.click('回退上一版');
  await ui.event(async () => {
    secondPreview.resolve({
      token: 'tok-rollback',
      commit: '1111111111111111111111111111111111111111',
      localModified: false,
      changes: [{ path: 'FRESH.md', kind: 'modified' }],
      rollback: true,
    });
    await tick();
  });
  await ui.event(async () => {
    firstPreview.resolve({
      token: 'tok-stale',
      commit: '9999999999999999999999999999999999999999',
      localModified: true,
      changes: [{ path: 'STALE.md', kind: 'added' }],
      rollback: false,
    });
    await tick();
  });
  assert.ok(ui.body().includes('FRESH.md'));
  assert.equal(ui.body().includes('STALE.md'), false);
});

test('二轮审查回归：子目录工作区映射、清除待确认状态、取消 /repos/add 不锁队列与 pendingMutation 关闭弹窗', async (t) => {
  // A2 + B2: installedWorkspace 为项目根 /mono，登记工作区为子目录 /mono/packages/app
  const ui = await harness(t, {
    workspaces: [
      { name: 'AppSub', path: '/mono/packages/app', projectRoot: '/mono', available: true, registeredPaths: ['/mono/packages/app'], skillCount: 1 },
    ],
    repositories: [
      {
        id: 'repo-1',
        url: 'https://github.com/corp-org/skills-repo',
        owner: 'corp-org',
        name: 'skills-repo',
        ref: 'main',
        subdirectory: '',
        commit: '2222222222222222222222222222222222222222',
        refreshedAt: '2026-12-10T00:00:00Z',
        error: null,
        skills: [
          {
            path: 'skills/demo',
            name: 'demo-skill',
            description: 'Subdir project skill',
            valid: true,
            documentHash: 'a'.repeat(64),
            status: 'update',
            installations: [
              {
                installedRoot: 'dsh',
                installedWorkspace: '/mono',
                state: 'update',
                tracked: true,
                updateAvailable: true,
                canRollback: true,
                canUninstall: true,
              },
            ],
          },
          {
            path: 'skills/stuck',
            name: 'stuck-skill',
            description: 'Pending install copy',
            valid: true,
            documentHash: 'c'.repeat(64),
            status: 'pending',
            installations: [
              {
                installedRoot: 'dsh',
                installedWorkspace: '/mono',
                state: 'pending',
                tracked: true,
                updateAvailable: false,
                canRollback: false,
                canUninstall: false,
              },
            ],
          },
        ],
      },
    ],
  });

  // 已安装或待确认副本不显示自动启用复选框，底部也不得显示对应安装提示
  await ui.click('查看详情');
  assert.ok(!ui.body().includes('安装后自动启用') && !ui.body().includes('安装后保持停用'), 'installed git detail modal must not show install enable hints');
  await ui.click('关闭');

  // A2: 审查更新、确认更新与卸载都应发送登记路径 /mono/packages/app
  await ui.click('审查更新');
  const previewCall = ui.calls.find((c) => c.path === '/repos/preview');
  assert.equal(JSON.parse(previewCall.init.body).workspace, '/mono/packages/app');

  // B2: pendingMutation 变为 true 时自动关闭已打开的审查弹窗，避免遮挡待确认横幅
  await ui.setPendingMutation(true);
  assert.equal(ui.body().includes('审查更新：demo-skill'), false);
  await ui.setPendingMutation(false);

  await ui.click('审查更新');
  await ui.click('确认更新');
  const updateCall = ui.calls.find((c) => c.path === '/repos/update');
  assert.equal(JSON.parse(updateCall.init.body).workspace, '/mono/packages/app');

  await ui.click('卸载');
  const confirmUninstallBtn = ui.renderer.root.findAllByType('button').filter((node) => text(node) === '卸载').at(-1);
  await ui.event(() => confirmUninstallBtn.props.onClick());
  const uninstallCall = ui.calls.find((c) => c.path === '/repos/uninstall');
  assert.equal(JSON.parse(uninstallCall.init.body).workspace, '/mono/packages/app');

  // A6 (Option A): 待确认副本显示「清除待确认状态」按钮并发送映射后的登记路径
  assert.ok(ui.button('清除待确认状态'));
  await ui.click('清除待确认状态');
  const clearCall = ui.calls.find((c) => c.path === '/repos/clear-pending');
  assert.ok(clearCall);
  assert.equal(JSON.parse(clearCall.init.body).workspace, '/mono/packages/app');
  assert.ok(ui.body().includes('已清除未完成的安装记录，现在可以重新安装。'));

  // B2: client-operations 放行 /repos/add，中止后不会把队列锁死在 pending 态
  const ops = createClientOperations(async (path) => {
    if (path === '/repos/add') {
      const err = new Error('The operation was aborted.');
      err.name = 'AbortError';
      throw err;
    }
    return { id: 'repo-1' };
  });
  await assert.rejects(() => ops.request('/repos/add', { method: 'POST', body: '{}' }), { name: 'AbortError' });
  assert.equal(ops.getSnapshot(), null, '中止 /repos/add 不得锁死 clientMutations');
  const removed = await ops.request('/repos/remove', { method: 'POST', body: '{"id":"repo-1"}' });
  assert.deepEqual(removed, { id: 'repo-1' });
});

test('技能仓库安装默认优先选中当前会话所在工作区，无匹配退回首个可用工作区，无可用工作区回退全局', async (t) => {
  const sampleRepo = () => [{
    id: 'repo-1',
    url: 'https://github.com/corp-org/skills-repo',
    owner: 'corp-org',
    name: 'skills-repo',
    ref: 'main',
    subdirectory: '',
    commit: '1111111111111111111111111111111111111111',
    refreshedAt: '2026-12-23T00:00:00Z',
    error: null,
    skills: [
      {
        path: 'skills/demo',
        name: 'demo-skill',
        description: 'Demo',
        valid: true,
        documentHash: 'a'.repeat(64),
        status: 'available',
        installations: [],
      },
    ],
  }];
  const workspaces = [
    { name: 'Ghost', path: '/work/ghost', available: false, registeredPaths: ['/work/ghost'], skillCount: 0 },
    { name: 'Alpha', path: '/work/alpha', available: true, registeredPaths: ['/work/alpha'], skillCount: 0 },
    { name: 'Beta', path: '/work/beta', available: true, registeredPaths: ['/work/beta'], skillCount: 0 },
  ];

  // 1) 命中当前会话所在工作区 Beta；切到全局再切回项目恢复 Beta
  const matched = await harness(t, { repositories: sampleRepo(), workspaces, sessionDirectory: '/work/beta/sub/dir' });
  await matched.click('查看详情');
  const scopeGroup = matched.renderer.root.findByProps({ className: 'dssm-git-scope' });
  assert.deepEqual(scopeGroup.findAllByType('button').map((node) => text(node)), ['项目技能', '全局技能']);
  assert.equal(matched.button('项目技能').props['aria-pressed'], true);
  const projectSelect = () => matched.renderer.root.findAllByType('select').find((node) => node.props['aria-label'] === '选择项目');
  assert.equal(projectSelect().props.value, '/work/beta');
  await matched.click('全局技能');
  assert.equal(projectSelect(), undefined);
  await matched.click('项目技能');
  assert.equal(projectSelect().props.value, '/work/beta');
  await matched.click('安装到本地');
  assert.equal(JSON.parse(matched.calls.find((c) => c.path === '/repos/install').init.body).workspace, '/work/beta');

  // 2) 会话未匹配时跳过不可用项，选中首个可用工作区 Alpha；异步到达会话目录时仅在用户未手动改选前跟随
  const asyncSession = await harness(t, { repositories: sampleRepo(), workspaces, sessionDirectory: '' });
  await asyncSession.click('查看详情');
  const asyncProjectSelect = () => asyncSession.renderer.root.findAllByType('select').find((node) => node.props['aria-label'] === '选择项目');
  assert.equal(asyncProjectSelect().props.value, '/work/alpha');
  await asyncSession.setSessionDirectory('/work/beta/apps/web');
  assert.equal(asyncProjectSelect().props.value, '/work/beta');
  await asyncSession.click('全局技能');
  await asyncSession.setSessionDirectory('/work/alpha/apps/web');
  assert.equal(asyncSession.button('全局技能').props['aria-pressed'], true);

  // 3) 无可用工作区时回退全局技能；取消勾选自动启用则以停用态安装到全局
  const globalFallback = await harness(t, { repositories: sampleRepo(), workspaces: [] });
  await globalFallback.click('查看详情');
  assert.equal(globalFallback.button('全局技能').props['aria-pressed'], true);
  const disableBox = globalFallback.renderer.root.findAllByType('input').find((node) => node.props.type === 'checkbox');
  assert.equal(disableBox.props.checked, true);
  await globalFallback.event(() => disableBox.props.onChange({ target: { checked: false } }));
  assert.ok(globalFallback.body().includes('安装后保持停用'));
  await globalFallback.click('安装到本地');
  const fallbackBody = JSON.parse(globalFallback.calls.find((c) => c.path === '/repos/install').init.body);
  assert.equal(fallbackBody.root, 'dsh');
  assert.equal(fallbackBody.workspace, undefined);
  assert.equal(fallbackBody.enableAfterInstall, false);
  assert.ok(globalFallback.body().includes('已安装 demo-skill，当前为停用状态。'));
  await globalFallback.click('前往全局技能');
  assert.deepEqual(globalFallback.navigated, [{ name: 'demo-skill', scope: 'user', workspace: '' }]);
});
