import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { clientModule } from './fixtures/client-module.mjs';

const {
  createGitReposUI,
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
      return { items: [{ name: 'DemoProj', path: '/proj', available: true, registeredPaths: ['/proj'], skillCount: 0 }] };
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
      return { name: skill.name, root: '/workspace/skills' };
    }
    if (path === '/repos/preview') {
      const body = JSON.parse(init.body);
      return { ...options.previewResponse, rollback: body.rollback === true };
    }
    if (path === '/repos/update' || path === '/repos/rollback') {
      return { name: 'demo-skill', commit: options.previewResponse.commit };
    }
    if (path === '/repos/uninstall') {
      return { ok: true };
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
    const ui = useUI({
      active: true,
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
  assert.ok(ui.body().includes('安装后默认停用'));

  await ui.click('安装到本地');
  assert.equal(ui.refreshed, 1);
  assert.ok(ui.body().includes('已安装 demo-skill，当前为停用状态。'));

  await ui.click('前往全局技能');
  assert.deepEqual(ui.navigated, [{ name: 'demo-skill', scope: 'user', workspace: '' }]);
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
