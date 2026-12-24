import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { renderToStaticMarkup } from 'react-dom/server';
import { clientModule } from './fixtures/client-module.mjs';

const { createNacosUI, nacosLocales, SkillDocument, skillDocumentUrl, defaultDestination, destinationPayload, destinationReady } = clientModule;
const h = React.createElement;
const skillVersion = '1.0.0';
const refreshButton = '刷新企业技能库（重新核对最新状态）';
const tick = () => new Promise(resolve => setImmediate(resolve));
const text = node => typeof node === 'string' ? node : !node || node.type === 'style' ? '' : Array.isArray(node) ? node.map(text).join('') : text(node.children);
const translate = (key, params = {}) => (nacosLocales.zh[key] || ({ 'btn.detail': '查看详情', 'btn.refresh': '刷新', 'btn.close': '关闭', 'btn.cancel': '取消' })[key] || key)
  .replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? `{${name}}`));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

for (const result of [{}, { name: 'example-skill' }, { name: 'other-skill', root: '/workspace/skills' }]) test('P2 first POST receipt is validated: ' + JSON.stringify(result), async t => {
  const ui = await harness(t, { holdInstall: true });
  await ui.click('查看详情'); await ui.click('下载到本地');
  ui.installs[0].resolve(result); await ui.flush();
  assert.equal(ui.refreshed, 0);
  assert.equal(ui.button('下载到本地').props.disabled, true);
  await ui.click('核对下载结果');
  assert.equal(ui.calls.filter(call => call.path === '/nacos/install').length, 1);
  ui.options.outcome = { state: 'succeeded', result: { name: 'other-skill', root: '/workspace/skills' } };
  await ui.click('核对下载结果');
  assert.equal(ui.refreshed, 0);
  ui.options.outcome = { state: 'succeeded', result: { name: 'example-skill', root: '/workspace/skills' } };
  await ui.click('核对下载结果');
  assert.equal(ui.refreshed, 1);
});

test('Host JSX 适配保留 key、ref、children 并通过宿主公开接口创建元素', () => {
  const ref = React.createRef();
  const props = { children: ['one', 'two'], ref, title: 'document' };
  const element = clientModule.jsxs('div', props, 'item');
  assert.equal(element.key, 'item'); assert.equal(element.ref, ref);
  assert.deepEqual(element.props.children, ['one', 'two']);
  assert.deepEqual(props, { children: ['one', 'two'], ref, title: 'document' });
  assert.equal(renderToStaticMarkup(clientModule.jsx(clientModule.Fragment, { children: element })), '<div title="document">onetwo</div>');
});

test('卡片显示真实命名空间及下载次数，缺失不补零，保留服务端顺序', async t => {
  const ui = await harness(t);
  assert.ok(ui.body().includes('按下载次数排序'));
  assert.ok(ui.body().includes('22 次下载'));
  const namespace = ui.renderer.root.findByProps({ className: 'dssm-nacos-namespace' });
  assert.equal(namespace.props.title, '命名空间：public');
  assert.equal(namespace.props['aria-label'], '命名空间：public');
  assert.ok(ui.renderer.root.findByProps({ className: 'dssm-nacos-downloads' }).props.title.includes('不代表安装人数'));
  ui.data.items = [
    { ...ui.data.items[0], name: 'zero-skill', namespaceId: 'namespace-' + 'long'.repeat(24), downloadCount: 0 },
    { ...ui.data.items[0], name: 'popular-skill', downloadCount: 12345 },
    { name: 'missing-count', version: '1', description: 'No count' },
  ];
  await ui.click(refreshButton);
  assert.deepEqual(ui.renderer.root.findAllByType('h4').map(node => text(node)), ['zero-skill', 'popular-skill', 'missing-count']);
  const counters = ui.renderer.root.findAllByProps({ className: 'dssm-nacos-downloads' });
  assert.equal(counters.length, 2);
  assert.equal(text(counters[0]), '0 次下载');
  assert.equal(text(counters[1]), (12345).toLocaleString() + ' 次下载');
  assert.equal(ui.renderer.root.findAllByProps({ className: 'dssm-nacos-namespace' })[0].props.title, '命名空间：' + ui.data.items[0].namespaceId);
  assert.equal(ui.renderer.root.findAllByType('button').filter(node => text(node) === '查看详情').length, 3);
});

async function harness(t, initial = {}) {
  const calls = [], lists = [], details = [], installs = [], navigated = [];
  const options = { holdList: false, holdDetail: false, holdInstall: false, failRefresh: false, failDetail: false, failList: false, ignoreAbort: false, failTransport: false, rejectInstall: false, outcome: { state: 'pending' }, sessionDirectory: '', ...initial };
  const data = { configured: true, items: [{ name: 'example-skill', description: 'Example', version: '1.0.0', namespaceId: 'public', downloadCount: 22 }], page: 1, total: 1, pageSize: 20 };
  let active = true, refreshed = 0, renderer;
  const api = async (path, init = {}) => {
    calls.push({ path, init });
    if (path.startsWith('/nacos/list?')) {
      if (options.holdList) { const pending = deferred(); lists.push(pending); return pending.promise; }
      if (options.failList) throw { code: 'error.nacos.unavailable' };
      return { ...structuredClone(data), page: Number(new URL('http://localhost' + path).searchParams.get('page')) };
    }
    if (path === '/nacos/detail') {
      if (options.holdDetail) { const pending = deferred(); details.push(pending); return pending.promise; }
      if (options.failDetail) throw { code: typeof options.failDetail === 'string' ? options.failDetail : 'error.nacos.unavailable' };
      return { ...JSON.parse(init.body), name: JSON.parse(init.body).skillName, description: 'Example', body: '# Instructions\n\nUse carefully.', files: ['SKILL.md', 'assets/binary.dat'], digest: 'a'.repeat(64),
        installations: structuredClone(data.items.find(item => item.name === JSON.parse(init.body).skillName && item.version === JSON.parse(init.body).version)?.installations || []) };
    }
    if (path === '/workspaces') return { items: options.workspaces || [{ name: 'Project', path: '/project', available: true, registeredPaths: ['/project'], skillCount: 0 }] };
    if (path === '/state') return { roots: [{ key: 'dsh', path: '/workspace/skills', mutable: true }] };
    if (path.startsWith('/nacos/install-status?')) return options.outcome;
    if (path === '/nacos/diff') {
      if (options.failDiff) throw clientModule.normalizeApiFailure({ code: typeof options.failDiff === 'string' ? options.failDiff : 'error.nacos.unavailable', outcome: 'rejected' });
      const input = JSON.parse(init.body);
      return structuredClone(options.diffResult ?? {
        name: input.skillName,
        namespaceId: 'public',
        fromVersion: '1.0.0',
        toVersion: input.version,
        ...(input.workspace ? { workspace: input.workspace } : {}),
        localModified: Boolean(options.diffLocalModified),
        currentlyEnabled: options.diffCurrentlyEnabled !== false,
        token: 'b'.repeat(64),
        remoteDigest: 'c'.repeat(64),
        fileChanges: [
          { path: 'SKILL.md', kind: 'modified' },
          { path: 'scripts/new.sh', kind: 'added' },
        ],
        skillMdDiff: {
          identical: false,
          addedLines: 2,
          removedLines: 1,
          contextLines: 1,
          truncated: false,
          hunks: [
            {
              oldStart: 1,
              oldCount: 2,
              newStart: 1,
              newCount: 3,
              lines: [
                { kind: 'context', oldLine: 1, newLine: 1, text: '# Skill' },
                { kind: 'removed', oldLine: 2, newLine: null, text: 'Old rule' },
                { kind: 'added', oldLine: null, newLine: 2, text: 'New rule' },
                { kind: 'added', oldLine: null, newLine: 3, text: 'Extra check' },
              ],
            },
          ],
        },
      });
    }
    if (path === '/nacos/upgrade') {
      if (options.rejectUpgrade) throw clientModule.normalizeApiFailure({ code: typeof options.rejectUpgrade === 'string' ? options.rejectUpgrade : 'error.nacos.stalePreview', outcome: 'rejected' });
      if (options.failUpgradeTransport) throw new TypeError('fetch failed during upgrade');
      const input = JSON.parse(init.body);
      const item = data.items.find(item => item.name === input.skillName && item.version === input.version);
      if (item) item.installations = [{ ...(input.workspace ? { workspace: input.workspace } : {}), state: 'downloaded' }];
      return { name: input.skillName, root: '/workspace/skills', fromVersion: '1.0.0', toVersion: input.version, enabled: Boolean(input.keepEnabled) };
    }
    if (path === '/nacos/install') {
      if (options.rejectInstall) throw clientModule.normalizeApiFailure({ code: 'error.nacos.notFound', outcome: 'rejected' });
      if (options.failTransport) throw new TypeError('fetch failed after commit');
      if (options.holdInstall) {
        const pending = deferred(); installs.push(pending);
        if (!options.ignoreAbort) init.signal.addEventListener('abort', () => pending.reject({ code: 'error.nacos.cancelled' }), { once: true });
        return pending.promise;
      }
      const input = JSON.parse(init.body);
      const item = data.items.find(item => item.name === input.skillName && item.version === input.version);
      if (item) (item.installations ||= []).push({ ...(input.workspace ? { workspace: input.workspace } : {}), state: 'downloaded' });
      return { name: input.skillName, root: '/workspace/skills', enabled: input.enableAfterInstall === true };
    }
    throw new Error('Unexpected API: ' + path);
  };
  function Button({ variant: _variant, size: _size, icon, children, ...props }) { return h('button', props, icon, children); }
  function Modal({ title, children, footer, onClose }) { return h('section', { role: 'dialog' }, h('h2', null, title), h('button', { 'aria-label': '关闭详情', onClick: onClose }), children, footer); }
  function SourceSelect({ value, options, onChange, label, disabled }) { return h('select', { 'aria-label': label, value, disabled, onChange: event => onChange(event.target.value) }, options.map(option => h('option', { key: option.value, value: option.value, disabled: option.disabled }, option.label))); }
  const useUI = createNacosUI({ react: React, Modal, Input: 'input', Button, SourceSelect,
    destination: { defaultDestination, destinationPayload, destinationReady }, api, headers: { 'x-dsh-skills-manager': '1' }, translateError: (_t, error) => { const details = clientModule.failureDetails(error); return details.code ? translate(details.code) : details.message; } });
  function App() { return useUI({ active, t: translate, sessionDirectory: options.sessionDirectory, onInstalled: async () => { refreshed++; if (options.failRefresh) throw new Error('Synthetic refresh failure'); }, onNavigate: value => navigated.push(value), searchRequest: options.searchRequest ?? null }).content; }
  const flush = async () => { await act(async () => { await tick(); }); };
  async function event(fn) { act(fn); await flush(); }
  await act(async () => { renderer = TestRenderer.create(h(App)); await tick(); });
  t.after(() => { act(() => renderer.unmount()); });
  const button = label => renderer.root.findAllByType('button').find(node => text(node) === label || node.props['aria-label'] === label);
  const body = () => text(renderer.toJSON());
  return { options, data, calls, lists, details, installs, navigated, renderer, flush, event, button, body, App,
    click: label => event(() => { const node = button(label); assert.ok(node, `Button missing: ${label}`); assert.ok(!node.props.disabled, `Button disabled: ${label}`); node.props.onClick?.(); }),
    async search(value) { await event(() => renderer.root.findByType('input').props.onChange({ target: { value } })); await event(() => renderer.root.findByType('form').props.onSubmit({ preventDefault() {} })); },
    async stop() { active = false; await event(() => renderer.update(h(App))); },
    async start() { active = true; await event(() => renderer.update(h(App))); },
    async remount() { await event(() => renderer.update(h(App, { key: 'remounted' }))); },
    async setSessionDirectory(dir) { options.sessionDirectory = dir; await event(() => renderer.update(h(App))); },
    get refreshed() { return refreshed; },
  };
}

test('下载后卡片即时显示 Host 状态，重入市场及重挂载后仍展示并阻止同位置重复下载', async context => {
  const ui = await harness(context);
  await ui.click('查看详情'); await ui.click('下载到本地');
  assert.ok(ui.body().includes('已下载 · 项目技能（1）'));
  await ui.stop(); await ui.start(); await ui.remount();
  assert.ok(ui.body().includes('已下载 · 项目技能（1）'));
  assert.ok(!ui.body().includes('当前为禁用状态'), 'transient success notice is gone');
  await ui.click('查看详情');
  assert.equal(ui.button('已下载').props.disabled, true);
  await ui.click('前往项目技能');
  assert.deepEqual(ui.navigated, [{ name: 'example-skill', scope: 'workspace', workspace: '/project' }]);
  assert.equal(ui.calls.filter(call => call.path === '/nacos/install').length, 1);
  await ui.click('全局技能');
  assert.equal(ui.button('下载到本地').props.disabled, false, 'another target remains available');
});

test('项目下载和本地修改独立展示，选择已下载项目只允许前往本地管理', async context => {
  const ui = await harness(context);
  ui.data.items[0].installations = [{ workspace: '/project', state: 'modified' }];
  await ui.click(refreshButton);
  assert.ok(ui.body().includes('已下载 · 本地已修改 · 项目技能（1）'));
  await ui.click('查看详情');
  assert.equal(ui.button('已下载').props.disabled, true);
  await ui.click('前往项目技能');
  assert.deepEqual(ui.navigated, [{ name: 'example-skill', scope: 'workspace', workspace: '/project' }]);
  await ui.click('全局技能');
  assert.equal(ui.button('下载到本地').props.disabled, false, 'project copy does not block global');
  await ui.click('关闭');
  ui.data.items[0].installations = [];
  await ui.click(refreshButton);
  assert.ok(!ui.body().includes('本地已修改'), 'removed/trash copy clears after Host refresh');
  await ui.click('查看详情');
  assert.equal(ui.button('下载到本地').props.disabled, false);
});

for (const [state, label] of [['pending', '下载待确认'], ['unavailable', '下载状态暂不可核验']]) {
  test(`Host ${state} 状态不显示下载成功且不能重复下载`, async context => {
    const ui = await harness(context);
    ui.data.items[0].installations = [{ state }, { workspace: '/project', state }];
    await ui.click(refreshButton); await ui.remount();
    assert.ok(ui.body().includes(label));
    assert.ok(!ui.body().includes('已下载'));
    await ui.click('查看详情');
    assert.equal(ui.button('下载到本地').props.disabled, true);
    assert.equal(ui.button('前往项目技能'), undefined);
    await ui.click('全局技能');
    assert.equal(ui.button('下载到本地').props.disabled, true);
    assert.equal(ui.button('前往全局技能'), undefined);
    assert.equal(ui.calls.filter(call => call.path === '/nacos/install').length, 0);
  });
}

test('项目状态按规范根匹配，支持登记子目录及 Windows 路径大小写', async context => {
  for (const [path, registered, recorded] of [['/project', '/project/nested', '/project'], ['C:\\Project', 'C:\\Project\\nested', 'c:/project']]) {
    const ui = await harness(context, { workspaces: [{ name: 'Project', path: registered, projectRoot: path, available: true, registeredPaths: [registered] }] });
    ui.data.items[0].installations = [{ workspace: recorded, state: 'downloaded' }];
    await ui.click('查看详情'); await ui.click('项目技能');
    await ui.event(() => ui.renderer.root.findByType('select').props.onChange({ target: { value: registered } }));
    assert.equal(ui.button('已下载').props.disabled, true);
    assert.ok(!ui.body().includes('下载后自动启用') && !ui.body().includes('下载后需手动启用'), 'installed dialog must not show download enable hints');
    await ui.click('前往项目技能');
    assert.equal(ui.navigated[0].workspace, registered);
  }
});

test('发现仅请求 Nacos，详情渲染说明和资源且无工作区时回退全局技能', async t => {
  const ui = await harness(t, { workspaces: [] });
  assert.ok(ui.body().includes('本页 1 项'));
  assert.equal(ui.renderer.root.findAllByType('nav').length, 0);
  await ui.click('查看详情');
  assert.equal(ui.renderer.root.findAllByType('h1')[0].children[0], 'Instructions');
  assert.ok(ui.body().includes('完整资源（2 个文件）'));
  assert.equal(ui.renderer.root.findAllByType('select').length, 0);
  const enableBox = ui.renderer.root.findAllByType('input').find(node => node.props.type === 'checkbox');
  assert.ok(enableBox, 'new download dialog shows enableAfterInstall checkbox');
  assert.equal(enableBox.props.checked, true, 'enableAfterInstall defaults to checked');
  await ui.click('下载到本地');
  const { operationId, ...selection } = JSON.parse(ui.calls.find(call => call.path === '/nacos/install').init.body);
  assert.match(operationId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(selection, { skillName: 'example-skill', version: skillVersion, root: 'dsh', enableAfterInstall: true });
  assert.equal(ui.refreshed, 1); assert.ok(ui.body().includes('已下载并启用 example-skill'));
  await ui.click('前往全局技能');
  assert.deepEqual(ui.navigated, [{ name: 'example-skill', scope: 'user', workspace: '' }]);
  assert.ok(ui.calls.every(call => call.path.startsWith('/nacos/') || ['/state', '/workspaces'].includes(call.path)));
});

test('项目下载默认选中可用工作区且只传登记路径，取消勾选自动启用则以停用态安装', async t => {
  const ui = await harness(t); await ui.click('查看详情');
  assert.equal(ui.renderer.root.findByType('select').props.value, '/project');
  assert.equal(ui.button('下载到本地').props.disabled, false);
  const enableBox = ui.renderer.root.findAllByType('input').find(node => node.props.type === 'checkbox');
  assert.equal(enableBox.props.checked, true);
  assert.ok(ui.body().includes('下载后自动启用'));
  assert.ok(!ui.body().includes('下载后自动启用（可取消勾选）'), 'footer must not duplicate the checkbox hint');
  await ui.event(() => enableBox.props.onChange({ target: { checked: false } }));
  assert.ok(ui.body().includes('下载后需手动启用'));
  await ui.click('下载到本地'); await ui.click('前往项目技能');
  const { operationId, ...selection } = JSON.parse(ui.calls.find(call => call.path === '/nacos/install').init.body);
  assert.match(operationId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(selection, { skillName: 'example-skill', version: '1.0.0', workspace: '/project', enableAfterInstall: false });
  assert.ok(ui.body().includes('当前为禁用状态'));
  assert.deepEqual(ui.navigated, [{ name: 'example-skill', scope: 'workspace', workspace: '/project' }]);
});

test('刷新保留卡片且详情加载独立，不冻结列表操作', async t => {
  const ui = await harness(t); ui.options.holdList = true; await ui.click(refreshButton);
  assert.ok(ui.body().includes('example-skill')); assert.ok(ui.body().includes('暂时显示上次结果'));
  ui.options.holdDetail = true; await ui.click('查看详情');
  assert.ok(ui.body().includes('正在读取技能说明')); assert.equal(ui.button('查看详情').props.disabled, false);
  assert.equal(ui.calls.filter(call => call.path === '/nacos/detail').length, 1);
});

test('名称搜索、翻页、刷新和清空使用一致的已提交条件', async t => {
  const ui = await harness(t); ui.data.total = 60;
  await ui.search('report'); await ui.click('下一页');
  assert.ok(ui.calls.at(-1).path.includes('q=report&page=2'));
  await ui.click(refreshButton); assert.ok(ui.calls.at(-1).path.includes('q=report&page=2'));
  await ui.click('清空搜索'); assert.ok(ui.calls.at(-1).path.endsWith('q=&page=1'));
  assert.equal(ui.renderer.root.findByType('input').props.value, '');
});

test('过期查询即使忽略 AbortSignal 也不能覆盖新结果或页码', async t => {
  const ui = await harness(t); ui.options.holdList = true;
  await ui.search('old'); await ui.search('new');
  ui.lists[1].resolve({ ...ui.data, items: [{ name: 'new-skill', version: '1', description: 'New' }] }); await ui.flush();
  ui.lists[0].resolve({ ...ui.data, items: [{ name: 'stale-skill', version: '1', description: 'Old' }] }); await ui.flush();
  assert.ok(ui.body().includes('new-skill')); assert.ok(!ui.body().includes('stale-skill')); assert.ok(ui.body().includes('名称包含“new”'));
});

test('详情失败提供重试，关闭后的迟到详情不能替换新技能', async t => {
  const ui = await harness(t); ui.options.failDetail = true; await ui.click('查看详情');
  assert.ok(ui.body().includes('连接失败')); assert.equal(ui.button('下载到本地').props.disabled, true);
  ui.options.failDetail = false; await ui.click('重试'); assert.equal(ui.button('下载到本地').props.disabled, false);
  await ui.click('关闭详情'); ui.options.holdDetail = true; await ui.click('查看详情'); await ui.click('关闭详情');
  ui.data.items = [{ name: 'other-skill', version: '2', description: 'Other' }]; await ui.click(refreshButton); await ui.click('查看详情');
  ui.details[1].resolve({ ...ui.data.items[0], body: '# Current detail', files: [], digest: 'b'.repeat(64) }); await ui.flush();
  ui.details[0].resolve({ name: 'example-skill', version: '1', body: '# Stale detail', files: [], digest: 'a'.repeat(64) }); await ui.flush();
  assert.ok(ui.body().includes('Current detail')); assert.ok(!ui.body().includes('Stale detail'));
});

test('同一轮事件重复点击仅发送一次下载', async t => {
  const ui = await harness(t); await ui.click('查看详情'); ui.options.holdInstall = true;
  const install = ui.button('下载到本地').props.onClick;
  await ui.event(() => { install(); install(); });
  assert.equal(ui.calls.filter(call => call.path === '/nacos/install').length, 1);
  ui.installs[0].resolve({ name: 'example-skill', root: '/workspace/skills' }); await ui.flush();
  assert.equal(ui.refreshed, 1);
});

test('下载成功后的本地刷新失败保留成功事实与导航，不重复安装', async t => {
  const ui = await harness(t); ui.options.failRefresh = true; await ui.click('查看详情'); await ui.click('下载到本地');
  assert.ok(ui.body().includes('勿重复下载')); assert.ok(ui.button('前往项目技能'));
  assert.equal(ui.calls.filter(call => call.path === '/nacos/install').length, 1);
});

for (const ignoreAbort of [false, true]) test(`取消后不显示成功或自动重试（transport ignores abort=${ignoreAbort}）`, async t => {
  const ui = await harness(t); await ui.click('查看详情'); ui.options.holdInstall = true; ui.options.ignoreAbort = ignoreAbort;
  await ui.click('下载到本地'); await ui.click('取消');
  if (ignoreAbort) { ui.installs[0].resolve({ name: 'example-skill', root: '/workspace/skills' }); await ui.flush(); }
  assert.equal(ui.refreshed, 0); assert.ok(ui.body().includes('确认是否已完成本地写入'));
  assert.ok(!ui.button('前往全局技能')); assert.equal(ui.button('下载到本地').props.disabled, true);
  assert.equal(ui.calls.filter(call => call.path === '/nacos/install').length, 1);
});

test('离开发现页会取消下载，迟到成功不会触发刷新或成功提示', async t => {
  const ui = await harness(t); await ui.click('查看详情'); ui.options.holdInstall = true; ui.options.ignoreAbort = true;
  await ui.click('下载到本地'); const request = ui.calls.find(call => call.path === '/nacos/install'); await ui.stop();
  assert.equal(request.init.signal.aborted, true); ui.installs[0].resolve({ name: 'example-skill' }); await ui.flush(); assert.equal(ui.refreshed, 0);
});

test('未配置、连接失败、无匹配与被过滤的空页分别呈现，空页仍可翻页', async t => {
  const ui = await harness(t); ui.data.configured = false; ui.data.items = []; await ui.click(refreshButton); assert.ok(ui.body().includes('尚未配置'));
  ui.data.configured = true; ui.options.failList = true; await ui.click('重试'); assert.ok(ui.body().includes('连接失败'));
  ui.options.failList = false; ui.data.total = 0; await ui.search('missing'); assert.ok(ui.body().includes('没有找到匹配'));
  ui.data.total = 60; await ui.click('清空搜索'); assert.ok(ui.body().includes('本页暂无可下载')); assert.ok(ui.body().includes('本页 0 项'));
  assert.ok(!ui.body().includes('60')); assert.equal(ui.button('下一页').props.disabled, false);
});

test('响应丢失后重开详情和组件重挂载仍禁止重发，Host 成功回执才能完成', async t => {
  const ui = await harness(t, { failTransport: true });
  await ui.click('查看详情'); await ui.click('下载到本地');
  assert.equal(ui.button('下载到本地').props.disabled, true);
  await ui.click('关闭详情'); await ui.click('查看详情');
  assert.equal(ui.button('下载到本地').props.disabled, true);
  await ui.remount(); await ui.click('查看详情');
  assert.equal(ui.button('下载到本地').props.disabled, true);
  await ui.click('核对下载结果');
  assert.equal(ui.refreshed, 0);
  assert.equal(ui.button('下载到本地').props.disabled, true);
  ui.options.outcome = { state: 'succeeded', result: { name: 'example-skill', root: '/workspace/skills' } };
  await ui.click('核对下载结果');
  assert.equal(ui.refreshed, 1);
  assert.ok(ui.body().includes('已确认 example-skill 已下载'));
  assert.equal(ui.calls.filter(call => call.path === '/nacos/install').length, 1);
});

test('只有 Host 确认拒绝后才恢复下载按钮', async t => {
  const ui = await harness(t, { failTransport: true });
  await ui.click('查看详情'); await ui.click('下载到本地');
  ui.options.outcome = { state: 'rejected', code: 'error.nacos.notFound', error: 'not found' };
  await ui.click('核对下载结果');
  assert.equal(ui.button('下载到本地').props.disabled, false);
  assert.ok(ui.body().includes('版本已不可用'));
});

test('无效回执保持待确认，不能解锁下载或报告成功', async t => {
  const ui = await harness(t, { failTransport: true });
  await ui.click('查看详情'); await ui.click('下载到本地');
  for (const outcome of [null, {}, { state: 'unknown' }, { state: 'succeeded' }, { state: 'rejected' }]) {
    ui.options.outcome = outcome;
    await ui.click('核对下载结果');
    assert.equal(ui.button('下载到本地').props.disabled, true);
    assert.equal(ui.refreshed, 0);
  }
  assert.equal(ui.calls.filter(call => call.path === '/nacos/install').length, 1);
});

test('核对成功后刷新失败不把历史禁用状态当作当前状态', async t => {
  const ui = await harness(t, { failTransport: true, failRefresh: true });
  await ui.click('查看详情'); await ui.click('下载到本地');
  ui.options.outcome = { state: 'succeeded', result: { name: 'example-skill', root: '/workspace/skills' } };
  await ui.click('核对下载结果');
  assert.ok(ui.body().includes('查看当前启用状态'));
  assert.ok(!ui.body().includes('保持禁用'));
  assert.ok(ui.button('前往项目技能'));
});

test('Host 明确拒绝的响应无需等待不存在的安装回执', async t => {
  const ui = await harness(t, { rejectInstall: true });
  await ui.click('查看详情'); await ui.click('下载到本地');
  assert.equal(ui.button('下载到本地').props.disabled, false);
  assert.ok(ui.body().includes('版本已不可用'));
  assert.equal(ui.calls.filter(call => call.path === '/nacos/install').length, 1);
});

test('首次加载显示骨架，首个连接失败有明确重试入口', async t => {
  const loading = await harness(t, { holdList: true });
  assert.equal(loading.renderer.root.findAll(node => node.props.className?.includes('dssm-nacos-skeleton')).length, 3);
  const failed = await harness(t, { failList: true });
  assert.ok(failed.body().includes('暂时无法读取')); failed.options.failList = false;
  await failed.click('重试'); assert.ok(failed.body().includes('example-skill'));
});

test('列表刷新失败保留上次卡片和计数，可独立重试', async t => {
  const ui = await harness(t); ui.options.failList = true; await ui.click(refreshButton);
  assert.ok(ui.body().includes('example-skill')); assert.ok(ui.body().includes('本页 1 项')); assert.ok(ui.body().includes('连接失败'));
  ui.options.failList = false; await ui.click('重试'); assert.ok(!ui.body().includes('连接失败'));
});

test('Markdown 渲染标题、列表、代码与表格，禁止 HTML、图片和危险链接', () => {
  const html = renderToStaticMarkup(h(SkillDocument, { body: '# Title\n\n- Item\n\n```js\nconst x = 1\n```\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n<script>window.attack=1</script>\n\n<img src="https://corp.example/track">\n\n![track](https://corp.example/track)\n\n[x](javascript:alert%281%29) [local](file:///example) [safe](https://corp.example/help)' }));
  for (const tag of ['<h1>', '<ul>', '<pre>', '<table>']) assert.ok(html.includes(tag), tag);
  assert.doesNotMatch(html, /<script|<img|window\.attack|href="(?:javascript|file):/);
  assert.match(html, /href="https:\/\/corp\.example\/help" target="_blank" rel="noopener noreferrer"/);
  for (const value of ['javascript:alert(1)', 'file:///example', '//corp.example/x', 'data:text/html,x']) assert.equal(skillDocumentUrl(value), undefined);
  const authenticated = new URL('https://corp.example/');
  authenticated.username = 'svc-ci'; authenticated.password = 'synthetic';
  assert.equal(skillDocumentUrl(authenticated.href), undefined);
});

test('实际客户端接入独立详情、会话目录和导航端口，中文英文词条一致', async () => {
  const source = await readFile(new URL('../src/client.ts', import.meta.url), 'utf8');
  assert.match(source, /useRepositoryUI = createNacosUI/);
  // 企业库下载提示与对话工具行共用同一个本地定位入口；来源不再写死为 dsh。
  assert.match(source, /function locateSkill\(target: \{ name: string; scope: "user" \| "workspace"; workspace\?: string; source\?: string \}\)/);
  assert.match(source, /onNavigate: locateSkill,/); assert.match(source, /searchRequest: enterpriseSearch,/);
  // 项目页签自身也读取会话目录（兜底项跟随当前会话所在的工作区），所以按市场入口分别断言，不做全文件计数。
  assert.match(source, /useRepositoryUI\(\{[^}]*sessionDirectory: props\.sessionDirectory/, '发现技能接入当前会话目录');
  assert.match(source, /useGitReposUI\(\{[^}]*sessionDirectory: props\.sessionDirectory/, '技能仓库接入当前会话目录');
  assert.deepEqual(Object.keys(nacosLocales.zh).sort(), Object.keys(nacosLocales.en).sort());

  const { sessionWorkingDirectory, defaultMarketDestination } = clientModule;
  assert.equal(sessionWorkingDirectory({
    byId: { s1: { cwd: 'D:\\work\\init', projectionValues: { workingDirectory: 'D:\\work\\row' } } },
    projectionsBySession: { s1: { values: { workingDirectory: 'D:\\work\\proj' } } },
  }, 's1'), 'D:\\work\\proj');
  assert.equal(sessionWorkingDirectory({ byId: { s1: { cwd: '/work/only-cwd' } } }, 's1'), '/work/only-cwd');
  assert.equal(sessionWorkingDirectory(undefined, 's1'), '');
  assert.deepEqual(
    defaultMarketDestination([
      { name: 'Alpha', path: 'D:\\Work\\Alpha', available: true, registeredPaths: ['D:\\Work\\Alpha'] },
      { name: 'Beta', path: 'D:\\Work\\Beta', available: true, registeredPaths: ['D:\\Work\\Beta'] },
    ], 'd:/work/beta/apps/web'),
    { scope: 'workspace', location: 'dsh', workspace: 'D:\\Work\\Beta', presetKey: '' },
  );
  assert.deepEqual(defaultMarketDestination([], '/work/beta'), { scope: 'user', location: 'dsh', workspace: '', presetKey: '' });
});

test('对话工具行的定位请求让发现页用指定名称搜索一次，重复的请求不重复搜索', async t => {
  const ui = await harness(t, { holdList: true });
  assert.deepEqual(ui.lists.length, 1, '挂载时先做一次默认列表请求');
  ui.options.searchRequest = { query: 'example-skill', nonce: 7 };
  await ui.event(() => ui.renderer.update(h(ui.App)));
  assert.equal(ui.lists.length, 2, 'the request triggers exactly one search');
  assert.equal(ui.renderer.root.findByType('input').props.value, 'example-skill');
  ui.options.searchRequest = { query: 'example-skill', nonce: 7 };
  await ui.event(() => ui.renderer.update(h(ui.App)));
  assert.equal(ui.lists.length, 2, 'the same nonce does not search again');
  ui.options.searchRequest = { query: 'other-skill', nonce: 8 };
  await ui.event(() => ui.renderer.update(h(ui.App)));
  assert.equal(ui.lists.length, 3);
  for (const pending of ui.lists) pending.resolve({ ...structuredClone(ui.data), items: [], total: 0 });
  await ui.flush();
  assert.deepEqual(ui.calls.filter(call => call.path.startsWith('/nacos/list?')).map(call => call.path), ['/nacos/list?q=&page=1', '/nacos/list?q=example-skill&page=1', '/nacos/list?q=other-skill&page=1']);
});

test('下载进行中收到对话定位搜索不打断安装，安装完成后补做目标定位搜索且后续搜索正常', async t => {
  const ui = await harness(t, { holdInstall: true });
  assert.equal(ui.calls.filter(call => call.path.startsWith('/nacos/list?')).length, 1);
  await ui.click('查看详情');
  await ui.click('下载到本地');
  // 安装进行中连续发来定位搜索请求：不打断安装，只保留最新一条，待安装结束后补做一次。
  ui.options.searchRequest = { query: 'stale-skill', nonce: 10 };
  await ui.event(() => ui.renderer.update(h(ui.App)));
  ui.options.searchRequest = { query: 'other-skill', nonce: 11 };
  await ui.event(() => ui.renderer.update(h(ui.App)));
  assert.equal(ui.calls.filter(call => call.path.startsWith('/nacos/list?')).length, 1, '安装进行中不中断并发起新列表搜索');
  ui.installs[0].resolve({ name: 'example-skill', root: '/workspace/skills' });
  await ui.flush();
  await ui.flush();
  const listPaths = ui.calls.filter(call => call.path.startsWith('/nacos/list?')).map(call => call.path);
  assert.equal(listPaths.filter(path => path === '/nacos/list?q=other-skill&page=1').length, 1, '下载结束后补做等待中的目标定位搜索一次');
  assert.equal(listPaths.includes('/nacos/list?q=stale-skill&page=1'), false, '只应用最新的待处理定位请求');
  assert.equal(ui.renderer.root.findByType('input').props.value, 'other-skill', '搜索框同步填入目标名称');
  const beforeManual = ui.calls.filter(call => call.path.startsWith('/nacos/list?')).length;
  await ui.search('manual-query');
  assert.equal(ui.calls.filter(call => call.path.startsWith('/nacos/list?')).length, beforeManual + 1, '安装完成后手动搜索仍正常发起请求');
});

test('手动刷新才带 refresh=1，首次加载、搜索、翻页、切页重入与清空都复用 Host 的在线缓存', async t => {
  const ui = await harness(t); ui.data.total = 60;
  const lists = () => ui.calls.filter(call => call.path.startsWith('/nacos/list?')).map(call => call.path);
  assert.ok(lists().at(-1).endsWith('q=&page=1'), 'the first load reuses the cache');
  await ui.search('report');
  assert.ok(lists().at(-1).endsWith('q=report&page=1'));
  await ui.click('下一页');
  assert.ok(lists().at(-1).endsWith('q=report&page=2'));
  await ui.click(refreshButton);
  assert.ok(lists().at(-1).endsWith('q=report&page=2&refresh=1'), 'a manual refresh bypasses the cache');
  await ui.stop();
  await ui.start();
  assert.ok(lists().at(-1).endsWith('q=report&page=2'), 're-entering the tab after a manual refresh reuses the cache');
  await ui.click(refreshButton);
  assert.ok(lists().at(-1).endsWith('q=report&page=2&refresh=1'), 'a second manual refresh bypasses the cache again');
  await ui.click('清空搜索');
  assert.ok(lists().at(-1).endsWith('q=&page=1'), 'clearing the search goes back to the cached path');
  assert.equal(lists().filter(path => path.includes('refresh=1')).length, 2);
});

test('刷新在途时切走页签不丢掉这次手动刷新：重入后仍带 refresh=1，拿到结果后的重入才复用缓存', async t => {
  const ui = await harness(t);
  const lists = () => ui.calls.filter(call => call.path.startsWith('/nacos/list?')).map(call => call.path);
  ui.options.holdList = true;
  await ui.click(refreshButton);
  assert.ok(lists().at(-1).endsWith('q=&page=1&refresh=1'));
  await ui.stop(); // 在途的刷新请求被中止
  assert.equal(ui.lists.length, 1, 'leaving the tab does not dispatch another request');
  await ui.start();
  assert.ok(lists().at(-1).endsWith('q=&page=1&refresh=1'), 'the interrupted manual refresh is re-issued on re-entry');
  assert.equal(ui.lists.length, 2);
  ui.options.holdList = false;
  ui.lists[1].resolve({ ...structuredClone(ui.data) });
  await ui.flush();
  await ui.stop();
  await ui.start();
  assert.ok(lists().at(-1).endsWith('q=&page=1'), 're-entering after the refresh completed reuses the cache');
  assert.equal(lists().filter(path => path.includes('refresh=1')).length, 2);
});

test('详情遇到 error.nacos.notFound 时提供刷新列表动作，关闭弹窗并带 refresh=1 重新核对', async t => {
  const ui = await harness(t);
  const lists = () => ui.calls.filter(call => call.path.startsWith('/nacos/list?')).map(call => call.path);
  ui.options.failDetail = 'error.nacos.notFound';
  await ui.click('查看详情');
  assert.ok(ui.body().includes('版本已不可用'));
  assert.equal(ui.button('重试'), undefined, 'stale version does not offer blind retry on the same version');
  assert.ok(ui.button('刷新列表'), 'stale version offers refreshing the list');
  ui.options.failDetail = false;
  ui.data.items = [{ name: 'example-skill', description: 'Updated', version: '2.0.0', namespaceId: 'public', downloadCount: 30 }];
  await ui.click('刷新列表');
  assert.equal(ui.renderer.root.findAllByProps({ role: 'dialog' }).length, 0, 'refreshing closes the stale detail dialog');
  assert.ok(lists().at(-1).endsWith('q=&page=1&refresh=1'), 'refreshing bypasses the 60s online cache');
  assert.ok(ui.body().includes('版本 2.0.0'));
});

test('下载统计提示保留回退计入说明，资源包错误不暴露 ZIP 术语', () => {
  assert.ok(nacosLocales.zh['nacos.downloadCountHint'].includes('不支持详情直读的实例查看详情也会计入'));
  assert.ok(nacosLocales.en['nacos.downloadCountHint'].includes('without direct detail read'));
  assert.doesNotMatch(nacosLocales.zh['error.nacos.package'], /ZIP/i);
  assert.ok(nacosLocales.zh['error.nacos.package'].includes('技能资源包'));
  assert.doesNotMatch(nacosLocales.en['error.nacos.package'], /archive/i);
  assert.ok(nacosLocales.en['error.nacos.package'].includes('skill package'));
});

test('刷新按钮反馈、列表忙碌过渡、详情加载样式与 Design Token 合规', async t => {
  const ui = await harness(t);
  const refresh = ui.button(refreshButton);
  assert.equal(refresh.props.title, refreshButton);
  assert.equal(refresh.props['aria-label'], refreshButton);
  assert.equal(refresh.props.className.includes('is-loading'), false);
  ui.options.holdList = true;
  await ui.click(refreshButton);
  assert.equal(ui.button(refreshButton).props.className.includes('is-loading'), true);
  assert.equal(ui.renderer.root.findByProps({ className: 'dssm-nacos-grid' }).props['aria-busy'], true);
  ui.options.holdList = false;
  ui.lists[0].resolve({ ...structuredClone(ui.data) });
  await ui.flush();
  assert.equal(ui.button(refreshButton).props.className.includes('is-loading'), false);
  assert.equal(ui.renderer.root.findByProps({ className: 'dssm-nacos-grid' }).props['aria-busy'], false);

  ui.options.holdDetail = true;
  await ui.click('查看详情');
  const detailLoading = ui.renderer.root.findByProps({ className: 'dssm-nacos-loading' });
  assert.equal(detailLoading.props.role, 'status');
  assert.ok(text(detailLoading).includes('正在读取技能说明'));

  const css = ui.renderer.root.findByType('style').children.join('');
  assert.ok(css.includes('--dsw-alias-state-warn-primary'));
  assert.doesNotMatch(css, /--dsw-alias-state-warning-primary/);
  assert.doesNotMatch(css, /border-radius:4px/);
  assert.ok(css.includes('.dssm-nacos-grid[aria-busy="true"]'));
  assert.ok(css.includes('.dssm-nacos-refresh.is-loading svg'));
  assert.ok(css.includes('prefers-reduced-motion:reduce'));
});

test('卡片与详情展示可更新徽章，点击「查看变更并升级」展示 SKILL.md Diff、本地修改强确认与启用策略', async t => {
  const ui = await harness(t, { diffLocalModified: true, diffCurrentlyEnabled: true });
  ui.data.items = [{
    name: 'example-skill',
    description: 'Example',
    version: '1.1.0',
    namespaceId: 'public',
    downloadCount: 42,
    installations: [{ state: 'modified', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: true } }],
  }];
  await ui.click(refreshButton);
  assert.ok(ui.body().includes('可更新 v1.0.0 → v1.1.0 · 本地已修改'));

  await ui.click('查看详情');
  // 存在全局可更新副本时，即使存在已登记项目工作区也自动定位到可升级位置，直接展示「查看变更并升级」按钮
  assert.equal(ui.button('全局技能').props['aria-pressed'], true);
  assert.ok(ui.body().includes('当前已安装 v1.0.0（本地已修改），可升级至 v1.1.0'));
  assert.ok(ui.button('查看变更并升级'));

  await ui.click('查看变更并升级');
  assert.ok(ui.body().includes('SKILL.md 变更：+2 / -1 行'));
  assert.ok(ui.body().includes('Old rule'));
  assert.ok(ui.body().includes('New rule'));
  assert.ok(ui.body().includes('scripts/new.sh'));
  assert.ok(ui.body().includes('检测到本地文件已被手动修改'));

  // Local modified: confirm button must stay disabled until overwrite checkbox is checked
  const submitBtn = ui.button('确认覆盖并升级');
  assert.ok(submitBtn);
  assert.equal(submitBtn.props.disabled, true);

  const checkboxes = ui.renderer.root.findAllByType('input').filter(node => node.props.type === 'checkbox');
  assert.equal(checkboxes.length, 2, 'shows both overwrite confirmation and keepEnabled checkboxes');
  assert.equal(checkboxes[0].props.checked, false);
  assert.equal(checkboxes[1].props.checked, true, 'keepEnabled defaults to checked');

  await ui.event(() => checkboxes[0].props.onChange({ target: { checked: true } }));
  assert.equal(ui.button('确认覆盖并升级').props.disabled, false);

  await ui.click('确认覆盖并升级');
  const upgradeCall = ui.calls.find(call => call.path === '/nacos/upgrade');
  assert.ok(upgradeCall);
  const sent = JSON.parse(upgradeCall.init.body);
  assert.equal(sent.confirmOverwriteModified, true);
  assert.equal(sent.keepEnabled, true);
  assert.equal(sent.token, 'b'.repeat(64));
  assert.ok(ui.body().includes('已将 example-skill 从 v1.0.0 升级至 v1.1.0，并保持启用状态'));
  assert.equal(ui.refreshed, 1);

  // Unchecking keepEnabled sends keepEnabled: false and shows disabled notice
  const uiDisable = await harness(t, { diffLocalModified: false, diffCurrentlyEnabled: true });
  uiDisable.data.items = [{
    name: 'example-skill', description: 'Example', version: '1.1.0', namespaceId: 'public', downloadCount: 42,
    installations: [{ state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } }],
  }];
  await uiDisable.click(refreshButton);
  await uiDisable.click('查看详情');
  await uiDisable.click('查看变更并升级');
  const keepBox = uiDisable.renderer.root.findAllByType('input').find(node => node.props.type === 'checkbox');
  assert.equal(keepBox.props.checked, true);
  await uiDisable.event(() => keepBox.props.onChange({ target: { checked: false } }));
  await uiDisable.click('确认升级');
  const disableSent = JSON.parse(uiDisable.calls.find(call => call.path === '/nacos/upgrade').init.body);
  assert.equal(disableSent.keepEnabled, false);
  assert.ok(uiDisable.body().includes('当前已转为安全停用'));
});

test('升级遇 stalePreview 提供重新获取变更，传输中断进入待确认并可经 /nacos/install-status 核对，旧记录展示降级提示', async t => {
  const ui = await harness(t, { diffLocalModified: false, diffCurrentlyEnabled: false, rejectUpgrade: 'error.nacos.stalePreview' });
  ui.data.items = [{
    name: 'example-skill',
    description: 'Example',
    version: '1.1.0',
    namespaceId: 'public',
    downloadCount: 10,
    installations: [{ state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } }],
  }];
  await ui.click(refreshButton);
  await ui.click('查看详情');
  assert.equal(ui.button('全局技能').props['aria-pressed'], true);
  await ui.click('查看变更并升级');

  // Disabled skill hides keepEnabled checkbox
  const checkboxes = ui.renderer.root.findAllByType('input').filter(node => node.props.type === 'checkbox');
  assert.equal(checkboxes.length, 0);
  assert.ok(ui.body().includes('当前为停用状态，升级后仍保持停用'));

  await ui.click('确认升级');
  assert.ok(ui.body().includes('重新获取变更'));
  await ui.click('重新获取变更');
  assert.equal(ui.calls.filter(call => call.path === '/nacos/diff').length, 2);

  // Transport drop enters pending state -> check result via /nacos/install-status
  ui.options.rejectUpgrade = false;
  ui.options.failUpgradeTransport = true;
  await ui.click('确认升级');
  assert.ok(ui.button('核对升级结果'));
  ui.options.outcome = { state: 'succeeded', result: { name: 'example-skill', root: '/workspace/skills' } };
  await ui.click('核对升级结果');
  assert.ok(ui.body().includes('已确认 example-skill 升级完成'));
  assert.equal(ui.refreshed, 1);

  // Legacy record without seriesId degrades to version unknown and refuses blind upgrade
  ui.data.items = [{
    name: 'example-skill',
    description: 'Example',
    version: '2.0.0',
    namespaceId: 'public',
    downloadCount: 10,
    installations: [{ state: 'legacy', versionUnknown: true }],
  }];
  await ui.click(refreshButton);
  assert.ok(ui.body().includes('版本未知 · 全局技能'));
  await ui.click('查看详情');
  await ui.click('全局技能');
  assert.ok(ui.body().includes('检测到旧版企业库安装记录（版本未知）'));
  assert.equal(ui.button('查看变更并升级'), undefined);
  assert.equal(ui.button('下载到本地').props.disabled, true);
  assert.ok(!ui.body().includes('下载后自动启用') && !ui.body().includes('下载后需手动启用'), 'legacy dialog must not show download enable hints');
  assert.ok(ui.button('前往全局技能'));
});

test('企业技能库安装默认优先选中当前会话所在工作区，无匹配退回首个可用工作区，无可用工作区回退全局', async t => {
  const workspaces = [
    { name: 'Ghost', path: '/work/ghost', available: false, registeredPaths: ['/work/ghost'], skillCount: 0 },
    { name: 'Alpha', path: '/work/alpha', available: true, registeredPaths: ['/work/alpha'], skillCount: 0 },
    { name: 'Beta', path: '/work/beta', available: true, registeredPaths: ['/work/beta'], skillCount: 0 },
  ];

  // 1) 当前会话位于 Beta 子目录：打开详情默认项目级并选中 Beta，按钮顺序项目在前、全局在后。
  const matched = await harness(t, { workspaces, sessionDirectory: '/work/beta/packages/web' });
  await matched.click('查看详情');
  const scopeGroup = matched.renderer.root.findByProps({ className: 'dssm-nacos-scope' });
  assert.deepEqual(scopeGroup.findAllByType('button').map(node => text(node)), ['项目技能', '全局技能']);
  assert.equal(matched.button('项目技能').props['aria-pressed'], true);
  assert.equal(matched.renderer.root.findByType('select').props.value, '/work/beta');
  // 切到全局再切回项目，恢复默认预选工作区 Beta；手动改选 Alpha 后再点项目按钮不丢失 Alpha。
  await matched.click('全局技能');
  assert.equal(matched.renderer.root.findAllByType('select').length, 0);
  await matched.click('项目技能');
  assert.equal(matched.renderer.root.findByType('select').props.value, '/work/beta');
  await matched.event(() => matched.renderer.root.findByType('select').props.onChange({ target: { value: '/work/alpha' } }));
  await matched.click('项目技能');
  assert.equal(matched.renderer.root.findByType('select').props.value, '/work/alpha');

  // 2) 会话目录未匹配时跳过不可用项，退回首个可用工作区 Alpha；若随后异步到达会话目录 Beta，未手动修改前自动更新，手动修改后不覆盖。
  const asyncSession = await harness(t, { workspaces, sessionDirectory: '' });
  await asyncSession.click('查看详情');
  assert.equal(asyncSession.renderer.root.findByType('select').props.value, '/work/alpha');
  await asyncSession.setSessionDirectory('/work/beta/src');
  assert.equal(asyncSession.renderer.root.findByType('select').props.value, '/work/beta');
  await asyncSession.click('全局技能');
  await asyncSession.setSessionDirectory('/work/alpha/src');
  assert.equal(asyncSession.button('全局技能').props['aria-pressed'], true, '用户手动切到全局后，会话目录变化不得覆盖选择');

  // 3) 所有工作区不可用时默认回退到全局技能；手动切到项目技能时下载按钮禁用。
  const unavailable = await harness(t, { workspaces: [workspaces[0]], sessionDirectory: '/work/ghost' });
  await unavailable.click('查看详情');
  assert.equal(unavailable.button('全局技能').props['aria-pressed'], true);
  assert.equal(unavailable.button('下载到本地').props.disabled, false);
  await unavailable.click('项目技能');
  assert.equal(unavailable.button('下载到本地').props.disabled, true);
});

test('存在版本更新时点击详情自动定位到可升级副本并直接显示「查看变更并升级」', async t => {
  const workspaces = [
    { name: 'Alpha', path: '/work/alpha', projectRoot: '/work/alpha', available: true, registeredPaths: ['/work/alpha'], skillCount: 0 },
    { name: 'Beta', path: '/work/beta', projectRoot: '/work/beta', available: true, registeredPaths: ['/work/beta'], skillCount: 0 },
  ];

  // 1) 仅全局副本有版本更新、当前会话在 Alpha 项目：打开详情自动定位全局并直接显示「查看变更并升级」，会话目录变化不覆盖。
  const globalUpdate = await harness(t, { workspaces, sessionDirectory: '/work/alpha' });
  globalUpdate.data.items = [{
    name: 'example-skill', description: 'Example', version: '1.1.0', namespaceId: 'public', downloadCount: 12,
    installations: [{ state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } }],
  }];
  await globalUpdate.click(refreshButton);
  await globalUpdate.click('查看详情');
  assert.equal(globalUpdate.button('全局技能').props['aria-pressed'], true);
  assert.ok(globalUpdate.button('查看变更并升级'));
  await globalUpdate.setSessionDirectory('/work/beta');
  assert.equal(globalUpdate.button('全局技能').props['aria-pressed'], true);
  assert.ok(globalUpdate.button('查看变更并升级'));
  // 用户仍可手动切到项目技能以在项目中安装新副本
  await globalUpdate.click('项目技能');
  assert.equal(globalUpdate.button('项目技能').props['aria-pressed'], true);
  assert.equal(globalUpdate.button('查看变更并升级'), undefined);
  assert.ok(globalUpdate.button('下载到本地'));

  // 2) 仅非当前会话项目 Beta 有版本更新（当前会话在 Alpha）：打开详情自动定位到 Beta 并直接显示「查看变更并升级」。
  const otherProjectUpdate = await harness(t, { workspaces, sessionDirectory: '/work/alpha' });
  otherProjectUpdate.data.items = [{
    name: 'example-skill', description: 'Example', version: '1.1.0', namespaceId: 'public', downloadCount: 12,
    installations: [{ workspace: '/work/beta', state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } }],
  }];
  await otherProjectUpdate.click(refreshButton);
  await otherProjectUpdate.click('查看详情');
  assert.equal(otherProjectUpdate.button('项目技能').props['aria-pressed'], true);
  assert.equal(otherProjectUpdate.renderer.root.findByType('select').props.value, '/work/beta');
  assert.ok(otherProjectUpdate.button('查看变更并升级'));

  // 3) 当前会话项目 Alpha 与全局均有更新：优先保持当前会话项目 Alpha 并直接显示「查看变更并升级」。
  const bothUpdate = await harness(t, { workspaces, sessionDirectory: '/work/alpha/packages/web' });
  bothUpdate.data.items = [{
    name: 'example-skill', description: 'Example', version: '1.1.0', namespaceId: 'public', downloadCount: 12,
    installations: [
      { state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
      { workspace: '/work/alpha', state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } },
    ],
  }];
  await bothUpdate.click(refreshButton);
  await bothUpdate.click('查看详情');
  assert.equal(bothUpdate.button('项目技能').props['aria-pressed'], true);
  assert.equal(bothUpdate.renderer.root.findByType('select').props.value, '/work/alpha');
  assert.ok(bothUpdate.button('查看变更并升级'));
});

test('升级进入待确认后返回或重开详情仍展示「核对升级结果」，并可在详情弹窗核对收敛', async t => {
  const workspaces = [
    { name: 'Alpha', path: '/work/alpha', projectRoot: '/work/alpha', available: true, registeredPaths: ['/work/alpha'], skillCount: 0 },
    { name: 'Beta', path: '/work/beta', projectRoot: '/work/beta', available: true, registeredPaths: ['/work/beta'], skillCount: 0 },
  ];
  const ui = await harness(t, {
    workspaces,
    sessionDirectory: '/work/alpha',
    failUpgradeTransport: true,
    outcome: { state: 'rejected', code: 'error.repo.state', error: '升级未完成，已保留原版本' },
  });
  ui.data.items = [{
    name: 'example-skill',
    description: 'Example',
    version: '1.1.0',
    namespaceId: 'public',
    downloadCount: 15,
    installations: [{ workspace: '/work/alpha', state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } }],
  }];
  await ui.click(refreshButton);
  await ui.click('查看详情');
  await ui.click('查看变更并升级');
  await ui.click('确认升级');
  assert.ok(ui.button('核对升级结果'), '升级弹窗中处于待确认态');

  // 服务端随后表现为 state: "pending"（无 updateAvailable）；关闭并重开详情后仍必须能核对升级结果
  ui.data.items[0].installations = [{ workspace: '/work/alpha', state: 'pending' }];
  await ui.click('关闭');
  await ui.click('查看详情');
  assert.equal(ui.button('查看变更并升级'), undefined, 'pending 态不再提供重复升级入口');
  assert.ok(ui.body().includes('升级待确认'), '状态文案应区分升级待确认与下载待确认');
  assert.ok(ui.body().includes('升级结果尚待确认'), '详情弹窗顶部保留待确认提示');
  assert.ok(ui.button('核对升级结果'), '关闭重开详情后仍提供核对升级结果入口');

  // 会话目录变化不得把正在待确认的目标工作区切走
  await ui.setSessionDirectory('/work/beta');
  assert.equal(ui.renderer.root.findByType('select').props.value, '/work/alpha');

  // 核对返回明确拒绝后，解除 pending 并原地刷新详情恢复「查看变更并升级」
  ui.data.items[0].installations = [{ workspace: '/work/alpha', state: 'update', updateAvailable: { from: '1.0.0', to: '1.1.0', localModified: false } }];
  await ui.click('核对升级结果');
  assert.equal(ui.button('核对升级结果'), undefined, '明确拒绝后清除待确认按钮');
  assert.ok(ui.body().includes('error.repo.state'), '详情弹窗展示经 translateError 翻译的拒绝原因');
  assert.ok(ui.button('查看变更并升级'), '刷新详情后恢复升级入口');
});
