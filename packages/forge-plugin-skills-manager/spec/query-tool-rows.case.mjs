// 对话查询在会话里的两处呈现：思考过程里的只读工具行，以及回答下方带入口的卡片；入口发起的定位由 manager-navigation 换算。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { readFile } from 'node:fs/promises';
import { rowsModule } from './fixtures/query-rows-module.mjs';
import { QUERY_TOOL_NAMES, queryRowMeta } from '../lib/query-tools.js';
import { buildUpgradeConfirmDetail } from '../lib/upgrade-confirm.js';

const {
  QueryToolRow, queryRowModel, QueryTurnEntry, queryTurnModel, queryTurnDefinition, mergeQuerySkills, setupQueryToolViews,
  QUERY_ROW_TOOL_NAMES, QUERY_TURN_KEY, UPGRADE_CONFIRM_QUESTION_ID, queryRowLocales,
  selectEnterpriseUpgradeQuestion, parseUpgradeConfirmDetail, EnterpriseUpgradeConfirmCard,
  createManagerNavigation, navigationPlan, locateExpansionKeys, matchWorkspaceRow, sessionWorkingDirectory, chooseWorkspaceSelection,
} = rowsModule;
const h = React.createElement;
const BASE = { 'status.enabled': '已启用', 'status.disabled': '已停用' };
const translate = dict => (key, params = {}) => String(dict[key] ?? BASE[key] ?? key).replace(/\{(\w+)\}/g, (_, name) => String(params[name] ?? `{${name}}`));
const zh = translate(queryRowLocales.zh), en = translate(queryRowLocales.en);
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : !node || typeof node !== 'object' ? '' : Array.isArray(node) ? node.map(text).join('') : text(node.children);
const buttons = renderer => renderer.root.findAllByType('button');
const click = async node => { await act(async () => { node.props.onClick(); }); };

const hit = (name, source, sourceLabel, extra = {}) => ({
  name, source, sourceLabel, scope: 'user', project: null, workspace: null, sourceEnabled: true, enabled: true, modelInvocable: true,
  userInvocable: true, loadedByHost: false, category: null, note: null, description: `关于 ${name}`, issues: [], path: `/s/${name}/SKILL.md`, ...extra,
});
const enterprise = (name, version) => ({ name, source: 'enterprise', version, namespaceId: 'public', downloadCount: 3, description: `About ${name}` });
const localScope = (items, total = items.length) => ({ scope: 'local', total, returned: items.length, truncated: false, warnings: [], items });
const enterpriseScope = items => ({ scope: 'enterprise', page: 1, pageSize: 20, total: items.length, returned: items.length, truncated: false, items });
const searchValue = {
  ok: true, query: '周报', next: 'guide',
  scopes: [localScope([hit('weekly-report', 'dsh', 'DSH', { enabled: false, modelInvocable: false, userInvocable: false }), hit('report-tool', 'codex', 'Codex')]), enterpriseScope([enterprise('weekly-report', '1.0.0')])],
};
const detailValue = (extra = {}) => ({ ok: true, next: 'guide', name: 'weekly-report', source: 'dsh', sourceLabel: 'DSH', scope: 'user', workspace: null, description: '生成项目周报', enabled: false, ...extra });
/** 已落盘的工具结果：模型侧文本与展示投影分别存在，行只读投影。 */
const settled = (tool, args, value, extra = {}) => ({
  kind: 'tool-result', callId: 'call-1', name: tool, args, call: { name: tool, argsRaw: JSON.stringify(args) },
  content: [{ type: 'text', text: 'MODEL-FACING-TEXT' }], isError: value?.ok === false, meta: queryRowMeta(tool, value), ...extra,
});
const turnWith = value => ({ data: { get: key => (key === QUERY_TURN_KEY ? value : undefined) } });

/* ───────────── 工具行 ───────────── */

test('对话行的工具名与 Host 注册的两个工具一致，中英文词条成对且都有使用处', async () => {
  assert.deepEqual([...QUERY_ROW_TOOL_NAMES], [...QUERY_TOOL_NAMES]);
  assert.deepEqual(Object.keys(queryRowLocales.zh).sort(), Object.keys(queryRowLocales.en).sort());
  for (const key of Object.keys(queryRowLocales.zh)) assert.ok(queryRowLocales.zh[key] && queryRowLocales.en[key], key);
  const source = await readFile(new URL('../src/query-tool-rows.ts', import.meta.url), 'utf8');
  for (const key of Object.keys(queryRowLocales.zh)) assert.ok(source.includes(`"${key}"`), `词条 ${key} 定义了却没有用到`);
});

test('行模型：准备与进行中只显示标题和状态，主题来自调用参数', () => {
  assert.deepEqual(queryRowModel('skills_search', 'preparing', { argsRaw: '{"query":"周报"}' }, zh), { state: 'preparing', title: '搜索技能「周报」', status: '准备查询' });
  assert.deepEqual(queryRowModel('skills_search', 'start', { argsRaw: '{"query":"周报"}' }, en), { state: 'running', title: 'Search skills “周报”', status: 'Searching' });
  assert.equal(queryRowModel('skills_detail', 'start', { argsRaw: '{"name":"demo-skill"}' }, zh).title, '读取技能「demo-skill」');
  for (const block of [undefined, null, 'text', {}, { argsRaw: 'not json' }, { argsRaw: '[1]' }, { argsRaw: '{"page":2}' }, { call: { argsRaw: '' }, argsRaw: '{"query":"x"}' }, { call: { argsRaw: '{"query":"x"}' }, argsRaw: '' }]) {
    const model = queryRowModel('skills_search', 'start', block, zh);
    assert.equal(model.state, 'running');
    assert.ok(['搜索技能', '搜索技能「x」'].includes(model.title), JSON.stringify(block));
  }
});

test('搜索结果行：摘要与条目来自 Host 投影，企业库命中优先，不含任何入口', () => {
  const model = queryRowModel('skills_search', 'result', settled('skills_search', { query: '周报' }, searchValue), zh);
  assert.deepEqual(model, {
    state: 'ok', title: '搜索技能「周报」', summary: '找到 3 个技能',
    items: [
      { key: 'enterprise::weekly-report', name: 'weekly-report', detail: '企业技能库 · 1.0.0', state: null },
      { key: 'local:dsh:weekly-report', name: 'weekly-report', detail: 'DSH · 已停用', state: 'disabled' },
      { key: 'local:codex:report-tool', name: 'report-tool', detail: 'Codex · 已启用', state: 'enabled' },
    ],
    more: 0, notes: [], description: '',
  });
  assert.equal('actions' in model, false, '回到技能管理的入口不放在思考过程里');
  assert.equal(queryRowModel('skills_search', 'result', settled('skills_search', { query: 'x' }, searchValue), en).summary, '3 skills found');

  const mixed = queryRowMeta('skills_search', { ok: true, next: 'g', scopes: [localScope([hit('a', 'dsh', 'DSH')]), { scope: 'enterprise', ok: false, reason: 'error.nacos.timeout', detail: 'x' }] });
  const noted = queryRowModel('skills_search', 'result', settled('skills_search', {}, null, { meta: mixed }), zh);
  assert.deepEqual([noted.summary, noted.notes], ['找到 1 个技能', ['企业技能库暂时无法查询']]);
  const empty = queryRowModel('skills_search', 'result', settled('skills_search', {}, { ok: true, scopes: [localScope([]), { scope: 'local', ok: false, reason: 'x' }] }), en);
  assert.deepEqual([empty.summary, empty.notes], ['No matching skills', ['Local skills could not be reached']]);
  const truncated = queryRowModel('skills_search', 'result', settled('skills_search', {}, null, { meta: { kind: 'search', query: '', total: 12, items: [hit('a', 'dsh', 'DSH')], failed: [] } }), zh);
  assert.deepEqual([truncated.items.length, truncated.more], [1, 11]);
});

test('详情行：本地与企业库技能的摘要，失败时显示原因', () => {
  const local = queryRowModel('skills_detail', 'result', settled('skills_detail', { name: 'weekly-report' }, detailValue()), zh);
  assert.deepEqual(local, { state: 'ok', title: '读取技能「weekly-report」', summary: 'DSH · 已停用', items: [], more: 0, notes: [], description: '生成项目周报' });
  const remote = queryRowModel('skills_detail', 'result', settled('skills_detail', { name: 'weekly-report' }, {
    ok: true, next: 'g', name: 'weekly-report', source: 'enterprise', version: '1.0.0', namespaceId: 'public', description: 'Weekly', downloadCount: 3, body: '# x', files: [], digest: 'd',
  }), zh);
  assert.deepEqual([remote.summary, remote.description], ['企业技能库 · 1.0.0', 'Weekly']);

  const missing = { ok: false, reason: 'error.skill.notFound', detail: '技能不存在: missing', action: 'search-again' };
  assert.deepEqual(queryRowModel('skills_detail', 'result', settled('skills_detail', { name: 'missing' }, missing), zh),
    { state: 'error', title: '读取技能「missing」', status: '查询失败', detail: '技能不存在: missing' });
  assert.deepEqual(queryRowModel('skills_detail', 'result', { kind: 'tool-result', call: { argsRaw: '{"name":"missing"}' }, isError: true, content: [{ type: 'text', text: '技能不存在: missing\nsecond line' }] }, zh),
    { state: 'error', title: '读取技能「missing」', status: '查询失败', detail: '技能不存在: missing' }, '没有投影的旧结果退回结果正文第一行');
  for (const block of [undefined, { isError: false }, { meta: 'text' }, { meta: { kind: 'other' } }, { meta: { kind: 'detail', name: '' } }, { meta: { kind: 'search', items: 'x' } }]) {
    assert.equal(queryRowModel('skills_detail', 'result', block, zh).state, 'error', JSON.stringify(block));
  }
});

async function mountRow(t, props) {
  let renderer;
  await act(async () => { renderer = TestRenderer.create(h(QueryToolRow, { t: zh, toolName: 'skills_search', ...props })); });
  t.after(() => act(() => renderer.unmount()));
  return renderer;
}

test('工具行渲染：任何状态下都没有按钮，展开后是结果与一句去向提示', async t => {
  const running = await mountRow(t, { phase: 'start', block: { argsRaw: '{"query":"x"}' } });
  assert.deepEqual([text(running.toJSON()), buttons(running).length], ['搜索技能「x」查询中', 0]);

  const done = await mountRow(t, { phase: 'result', block: settled('skills_search', { query: '周报' }, searchValue) });
  assert.equal(buttons(done).length, 0);
  assert.equal(done.root.findAllByType('li').length, 0, '结果默认折叠在行里');
  const toggle = done.root.findByProps({ className: 'dssm-qrow-toggle' });
  assert.equal(toggle.props['aria-expanded'], false);
  await click(toggle);
  assert.equal(toggle.props['aria-expanded'], true);
  assert.deepEqual(done.root.findAllByType('li').map(node => text(node)), ['weekly-report企业技能库 · 1.0.0', 'weekly-reportDSH · 已停用', 'report-toolCodex · 已启用']);
  assert.ok(text(done.toJSON()).includes('回到技能管理的入口在回答下方。'));
  assert.equal(buttons(done).length, 0);

  const failed = await mountRow(t, { phase: 'result', toolName: 'skills_detail', block: settled('skills_detail', { name: 'missing' }, { ok: false, reason: 'error.skill.notFound', detail: '技能不存在: missing' }) });
  assert.deepEqual([failed.root.findByProps({ className: 'dssm-qrow' }).props['data-state'], text(failed.toJSON()).includes('技能不存在: missing'), buttons(failed).length], ['error', true, 0]);

  const bare = await mountRow(t, { phase: 'result', toolName: 'skills_detail', block: settled('skills_detail', { name: 'weekly-report' }, detailValue({ description: '' })) });
  const still = bare.root.findByProps({ className: 'dssm-qrow-toggle' });
  assert.deepEqual([still.props['data-expandable'], still.props.onClick, bare.root.findAllByProps({ className: 'dssm-qrow-body' }).length], [false, undefined, 0]);
});

test('工具行渲染：键盘可以展开，其他按键不干预', async t => {
  const renderer = await mountRow(t, { phase: 'result', block: settled('skills_search', {}, searchValue) });
  const row = renderer.root.findByProps({ className: 'dssm-qrow-toggle' });
  await act(async () => { row.props.onKeyDown({ key: 'a', preventDefault() { assert.fail('other keys are left alone'); } }); });
  assert.equal(renderer.root.findAllByProps({ className: 'dssm-qrow-body' }).length, 0);
  await act(async () => { row.props.onKeyDown({ key: ' ', preventDefault() {} }); });
  assert.equal(renderer.root.findAllByProps({ className: 'dssm-qrow-body' }).length, 1);
});

/* ───────────── 按轮累计查询结果 ───────────── */

const callEvent = (turn, callId, name, args) => ({ type: 'tool/call', seq: 10, data: { turn, step: 1, callId, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
const resultEvent = (turn, callId, meta, isError = false) => ({ type: 'tool/result', seq: 11, data: { turn, step: 1, message: { isError, source: { callId } }, meta } });
/** 像宿主会话引擎那样驱动节点定义：首个匹配建立状态，之后的匹配更新状态，最后发布到某一轮。 */
function assemble(events) {
  let state;
  for (const event of events) {
    const match = queryTurnDefinition.match(event);
    if (!match) continue;
    state = state ? queryTurnDefinition.update({ state }, { event, role: match.role }) : queryTurnDefinition.start({}, { event, role: match.role });
  }
  const published = queryTurnDefinition.buildLocationData({ state }, 'turn', null);
  return { state, value: published?.value, published };
}
const searchMeta = items => queryRowMeta('skills_search', { ok: true, next: 'g', scopes: [localScope(items)] });

test('节点定义只认两个查询工具的调用和全部结果事件，其他事件不匹配', () => {
  for (const event of [undefined, null, {}, { type: 'step/start', data: { turn: 4 } }, { type: 'turn/start', data: { turn: 4 } }, callEvent(4, 'c1', 'read', { path: 'x' }), callEvent(4, 'c2', 'skills_search_extra', {})]) {
    assert.equal(queryTurnDefinition.match(event), null, JSON.stringify(event));
  }
  assert.deepEqual(queryTurnDefinition.match(callEvent(4, 'c1', 'skills_search', { query: 'x' })), { id: '4', role: 'start' });
  assert.deepEqual(queryTurnDefinition.match(callEvent(4, 'c2', 'skills_detail', { name: 'x' })), { id: '4', role: 'start' });
  assert.deepEqual(queryTurnDefinition.match(resultEvent(4, 'c9', { kind: 'failure' })), { id: '4', role: 'start' }, '结果事件不带工具名，先接下再按调用号核对');
  assert.equal(queryTurnDefinition.kind, QUERY_TURN_KEY);
});

test('节点定义：在一轮里记下查询的结果，别的工具与无关结果不进入', () => {
  const metaA = searchMeta([hit('a', 'dsh', 'DSH')]), metaB = searchMeta([hit('b', 'codex', 'Codex')]);
  const missingMeta = queryRowMeta('skills_detail', { ok: false, reason: 'error.skill.notFound', detail: 'x' });
  const { state, value, published } = assemble([
    resultEvent(7, 'foreign-1', { kind: 'terminal' }),                       // 本轮更早的别的工具结果：先建立空状态
    callEvent(7, 'c1', 'read', { file_path: '/etc/hosts' }),
    resultEvent(7, 'c1', { kind: 'read' }),
    callEvent(7, 'c2', 'skills_search', { query: 'a' }),
    resultEvent(7, 'c2', metaA),
    callEvent(7, 'c3', 'skills_search', { query: 'b' }),
    resultEvent(7, 'c3', metaB),
    callEvent(7, 'c4', 'skills_detail', { name: 'a' }),
    resultEvent(7, 'c4', missingMeta, true),
    resultEvent(7, 'never-called', metaA),                                      // 调用不在已加载窗口内：忽略
    callEvent(7, 'c5', 'skills_search', 'not json'),
    resultEvent(7, 'c5', metaA),
  ]);
  assert.equal(state.turn, 7);
  assert.deepEqual(value, { results: [
    { callId: 'c2', tool: 'skills_search', args: { query: 'a' }, meta: metaA, isError: false },
    { callId: 'c3', tool: 'skills_search', args: { query: 'b' }, meta: metaB, isError: false },
    { callId: 'c4', tool: 'skills_detail', args: { name: 'a' }, meta: missingMeta, isError: true },
    { callId: 'c5', tool: 'skills_search', args: undefined, meta: metaA, isError: false },
  ] });
  assert.deepEqual(published, { kind: 'turn', turn: 7, key: QUERY_TURN_KEY, value });
  assert.equal(queryTurnDefinition.buildLocationData({ state }, 'step', null), null, '结果只挂到轮上，不挂到步上');
  assert.equal(queryTurnDefinition.buildLocationData({}, 'turn', null), null, '没有状态就没有值');
});

test('节点定义：状态是不可变的，值未变化时沿用上一次发布的对象', () => {
  const meta = searchMeta([hit('a', 'dsh', 'DSH')]);
  const first = queryTurnDefinition.start({}, { event: callEvent(2, 'c1', 'skills_search', {}), role: 'start' });
  const second = queryTurnDefinition.update({ state: first }, { event: resultEvent(2, 'c1', meta), role: 'start' });
  assert.equal(first.results.length, 0, '更新不改动旧状态');
  assert.equal(first.calls.size, 1);
  const untouched = queryTurnDefinition.update({ state: second }, { event: resultEvent(2, 'other', meta), role: 'start' });
  assert.equal(untouched, second, '无关结果原样返回状态');
  const published = queryTurnDefinition.buildLocationData({ state: second }, 'turn', null);
  assert.equal(queryTurnDefinition.buildLocationData({ state: second }, 'turn', published), published, '结果没变就不重新发布');
  const grown = queryTurnDefinition.update({ state: second }, { event: resultEvent(2, 'c1', searchMeta([hit('b', 'codex', 'Codex')])), role: 'start' });
  const republished = queryTurnDefinition.buildLocationData({ state: grown }, 'turn', published);
  assert.notEqual(republished, published, '结果变化后发布新的值');
  assert.equal(republished.value.results.length, 2);
});

test('一轮里多次查询合并成一份技能清单：按技能去重、保持顺序、保留失败的范围', () => {
  const merged = mergeQuerySkills([
    { meta: queryRowMeta('skills_search', { ok: true, scopes: [localScope([hit('a', 'dsh', 'DSH')]), { scope: 'enterprise', ok: false, reason: 'error.nacos.unconfigured' }] }) },
    { meta: queryRowMeta('skills_search', { ok: true, scopes: [localScope([hit('a', 'dsh', 'DSH'), hit('b', 'codex', 'Codex')]), enterpriseScope([enterprise('a', '1.0.0')])] }) },
    { meta: queryRowMeta('skills_detail', detailValue({ name: 'a' })) },
    { meta: null }, {}, null, 'x', { meta: { kind: 'failure', reason: 'x', detail: 'y' } }, { meta: { kind: 'search', items: [{ nope: 1 }] } },
  ]);
  assert.deepEqual(merged.skills.map(skill => [skill.key, skill.name, skill.where, skill.label, skill.source, skill.scope]), [
    ['local:dsh:a', 'a', 'local', 'DSH', 'dsh', 'user'],
    ['enterprise::a', 'a', 'enterprise', '', '', 'user'],
    ['local:codex:b', 'b', 'local', 'Codex', 'codex', 'user'],
  ]);
  assert.deepEqual(merged.failed, [{ scope: 'enterprise', reason: 'error.nacos.unconfigured' }]);
  assert.equal(merged.total, 3);
  assert.deepEqual(queryTurnModel(undefined), null);
  assert.deepEqual(queryTurnModel({}), null);
  assert.deepEqual(queryTurnModel(turnWith(undefined)), null);
  assert.deepEqual(queryTurnModel(turnWith({ results: [] })), null, '没有查到任何技能也没有失败时不出入口');
  assert.equal(queryTurnModel(turnWith({ results: [{ meta: { kind: 'failure', reason: 'x', detail: 'y' } }] })), null, '只有失败结果的一轮不出入口');
  assert.deepEqual(queryTurnModel(turnWith({ results: [{ meta: { kind: 'search', total: 0, items: [], failed: [{ scope: 'local', reason: 'x' }] } }] })), { skills: [], failed: [{ scope: 'local', reason: 'x' }], total: 0 });
  assert.equal(queryTurnModel(turnWith({ results: [{ meta: { kind: 'search', items: 'nope' } }] })), null);
});

/* ───────────── 回答下方的入口 ───────────── */

async function mountEntry(t, results, props = {}) {
  let renderer;
  const opened = [];
  await act(async () => {
    renderer = TestRenderer.create(h(QueryTurnEntry, { t: zh, turn: turnWith({ results }), openManager: target => opened.push(target), canOpen: true, ...props }));
  });
  t.after(() => act(() => renderer.unmount()));
  const entry = renderer.root.findByProps({ className: 'dssm-qentry' });
  const pills = () => entry.findAll(node => node.type === 'button' && node.props.className === 'dssm-qentry-skill');
  const openButton = () => entry.findAll(node => node.type === 'button' && node.props.className === undefined).find(node => text(node) === '打开技能管理');
  return { renderer, opened, entry, pills, openButton, body: () => text(renderer.toJSON()) };
}
const resultOf = (value, tool = 'skills_search') => ({ callId: 'c', tool, args: {}, meta: queryRowMeta(tool, value), isError: false });
const oneLocal = () => resultOf({ ok: true, scopes: [localScope([hit('weekly-report', 'dsh', 'DSH', { enabled: false })])] });

test('入口渲染：技能本身是可点的胶囊（名称加来源），「打开技能管理」单独放在标题行', async t => {
  const entry = await mountEntry(t, [oneLocal()]);
  assert.deepEqual([appTitle(entry), text(entry.pills()[0]), entry.pills()[0].props['aria-label'], entry.pills()[0].props['data-state'], entry.pills()[0].props.title], ['技能管理', 'weekly-reportDSH', '在技能管理中查看 weekly-report', 'disabled', '在技能管理中查看 weekly-report']);
  assert.ok(entry.body().includes('可在对话中确认执行安装、启停、更新或卸载'));
  assert.ok(entry.openButton(), '通用入口始终在标题行右端');
  await click(entry.pills()[0]);
  assert.deepEqual(entry.opened, [{ tab: 'local', name: 'weekly-report', source: 'dsh' }]);
  await click(entry.openButton());
  assert.deepEqual(entry.opened, [{ tab: 'local', name: 'weekly-report', source: 'dsh' }, { tab: 'panel' }], '通用入口只表达「打开面板」，不带任何技能或查询条件');
});
function appTitle(entry) { return text(entry.entry.findByProps({ className: 'dssm-qentry-title' })); }

test('入口渲染：企业库技能标出版本，项目技能带上工作区', async t => {
  const entry = await mountEntry(t, [resultOf({ ok: true, name: 'test-ai-skill', source: 'enterprise', version: '0.0.1', description: 'd' }, 'skills_detail'), resultOf({ ok: true, scopes: [localScope([hit('report-tool', 'codex', 'Codex', { scope: 'project', project: 'Demo', workspace: '/work/demo' })])] })]);
  assert.deepEqual(entry.pills().map(node => [text(node), node.props['aria-label'], node.props['data-where']]), [
    ['test-ai-skill企业技能库 · 0.0.1', '到「发现技能」查看 test-ai-skill', 'enterprise'],
    ['report-toolCodex', '在技能管理中查看 report-tool', 'local'],
  ]);
  await click(entry.pills()[0]);
  await click(entry.pills()[1]);
  assert.deepEqual(entry.opened, [{ tab: 'enterprise', name: 'test-ai-skill' }, { tab: 'local', name: 'report-tool', scope: 'project', workspace: '/work/demo', source: 'codex' }]);
});

test('入口渲染：技能再多也只列五枚胶囊并标出未列出数量，卡片不会被撑高', async t => {
  const six = await mountEntry(t, [resultOf({ ok: true, scopes: [localScope(Array.from({ length: 5 }, (_, index) => hit(`s${index}`, 'dsh', 'DSH')))] }), resultOf({ ok: true, scopes: [localScope([hit('s5', 'dsh', 'DSH')])] })]);
  assert.equal(six.pills().length, 5);
  assert.deepEqual([...six.pills().map(node => text(node)), six.entry.findByProps({ className: 'dssm-qentry-more' }) && text(six.entry.findByProps({ className: 'dssm-qentry-more' }))], ['s0DSH', 's1DSH', 's2DSH', 's3DSH', 's4DSH', '还有 1 个未列出']);

  const wide = await mountEntry(t, [resultOf({ ok: true, scopes: [localScope(Array.from({ length: 5 }, (_, index) => hit(`s${index}`, 'dsh', 'DSH')), 20)] })]);
  assert.equal(wide.pills().length, 5, 'Host 每次投影最多带五个条目');
  assert.equal(text(wide.entry.findByProps({ className: 'dssm-qentry-more' })), '还有 15 个未列出');
  assert.equal(buttons(wide.renderer).length, 6, '五枚胶囊加一个通用入口，不随命中数增加');
});

test('入口渲染：只有查询失败时留提示与通用入口；面板打不开时技能只是标签、没有按钮', async t => {
  const failed = await mountEntry(t, [resultOf({ ok: false, reason: 'error.nacos.unconfigured', detail: 'x' }), resultOf({ ok: true, scopes: [{ scope: 'enterprise', ok: false, reason: 'error.nacos.timeout', detail: 'x' }] })]);
  assert.ok(failed.body().includes('企业技能库暂时无法查询'));
  assert.deepEqual([failed.pills().length, text(failed.openButton())], [0, '打开技能管理']);

  const closed = await mountEntry(t, [oneLocal()], { canOpen: false });
  assert.deepEqual([buttons(closed.renderer).length, closed.entry.findAll(node => node.type === 'span' && node.props.className === 'dssm-qentry-skill').map(node => text(node)), closed.body().includes('从设置进入「技能管理」页面管理')], [0, ['weekly-reportDSH'], true]);
  const noHandler = await mountEntry(t, [oneLocal()], { openManager: undefined });
  assert.deepEqual([buttons(noHandler.renderer).length, noHandler.entry.findAll(node => node.type === 'span' && node.props.className === 'dssm-qentry-skill').length], [0, 1]);

  const empty = TestRenderer.create(h(QueryTurnEntry, { t: zh, canOpen: true, openManager: () => {} }));
  assert.equal(empty.toJSON(), null, '没有这一轮的数据时不出入口');
  empty.unmount();
});

/* ───────────── 装配 ───────────── */

function host() {
  const injected = [], registered = [], warnings = [], definitions = [];
  const originalWarn = console.warn;
  console.warn = (...args) => { warnings.push(args.map(String).join(' ')); };
  const ctx = {
    locale: { register: () => () => {}, bind: ns => key => `${ns}:${key}` },
    slots: {
      inject: (name, factory) => { injected.push({ name, factory }); },
      register: (options, component) => {
        if (options.id === QUERY_TURN_KEY && host.rejectTail) throw new Error('tail taken');
        if (options.key === 'skills_detail' && host.rejectRow) throw new Error('duplicate row');
        const entry = { options, component, disposed: false };
        registered.push(entry);
        return () => { entry.disposed = true; };
      },
    },
    inject: (deps, callback) => {
      if (deps.includes('uiConversation')) callback({ uiConversation: host.noEngine ? undefined : { events: { register(definition) { definitions.push(definition); return () => { host.definitionDisposed = true; }; } } } });
    },
  };
  return { ctx, injected, registered, warnings, definitions, restore: () => { console.warn = originalWarn; } };
}
const declare = h => { for (const entry of h.injected) entry.factory(); };

test('装配：三处呈现各注册一次，入口可用性每次渲染时读取，词条取自插件命名空间', async t => {
  const h1 = host();
  const release = setupQueryToolViews(h1.ctx, { ns: 'skills-manager' });
  t.after(() => { release(); h1.restore(); });
  assert.deepEqual(h1.injected.map(entry => entry.name), [
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'conversation.chat.turnTail',
    'conversation.composer',
  ]);
  assert.equal(h1.registered.length, 0, '宿主声明槽位之前不注册');
  assert.equal(h1.definitions.length, 1, '会话引擎到位即登记节点定义，不依赖槽位');
  assert.equal(h1.definitions[0], queryTurnDefinition);
  declare(h1);
  assert.deepEqual(h1.registered.map(entry => [entry.options.name, entry.options.key ?? entry.options.id, entry.options.order ?? '']), [
    ['tool.call.toolview', 'skills_search', ''],
    ['tool.call.toolview', 'skills_detail', ''],
    ['tool.call.toolview', 'skills_install', ''],
    ['tool.call.toolview', 'skills_toggle', ''],
    ['tool.call.toolview', 'skills_uninstall', ''],
    ['tool.call.toolview', 'skills_update', ''],
    ['conversation.chat.turnTail', QUERY_TURN_KEY, 30],
    ['conversation.composer', UPGRADE_CONFIRM_QUESTION_ID, ''],
  ]);

  let available = false;
  const h2 = host();
  const dispose = setupQueryToolViews(h2.ctx, { ns: 'ns', canOpenManager: () => available, openManager: () => {} });
  t.after(() => { dispose(); h2.restore(); });
  declare(h2);
  const tail = h2.registered.find(entry => entry.options.name === 'conversation.chat.turnTail').component;
  const turn = turnWith({ results: [resultOf(searchValue)] });
  let renderer;
  const settle = () => act(async () => { renderer.update(h(tail, { turn, seq: 4 })); });
  await act(async () => { renderer = TestRenderer.create(h(tail, { turn, seq: 4 })); });
  t.after(() => act(() => renderer.unmount()));
  assert.equal(buttons(renderer).length, 0, '面板打不开时入口没有按钮');
  available = true;
  await settle();
  assert.equal(buttons(renderer).length, 4, '可用时是三个技能各一枚胶囊，加一个通用入口');
  const texts = buttons(renderer).map(node => text(node));
  assert.ok(texts.includes('ns:queryEntry.open'), '通用入口使用插件命名空间的词条');
  const row = h2.registered[0].component;
  let rowRenderer;
  await act(async () => { rowRenderer = TestRenderer.create(h(row, { phase: 'start', block: { argsRaw: '{"query":"x"}' } })); });
  t.after(() => act(() => rowRenderer.unmount()));
  assert.equal(text(rowRenderer.toJSON()), 'ns:queryRow.searchTitlens:queryRow.running', '宿主不传词条函数，呈现自己绑定插件命名空间');
});

test('装配：撤销后释放全部注册，迟到的槽位声明不再注册，单处失败不影响其余，缺少宿主能力时安全返回', t => {
  host.definitionDisposed = false;
  const h1 = host();
  const release = setupQueryToolViews(h1.ctx, { ns: 'ns' });
  declare(h1);
  assert.equal(h1.registered.length, 8);
  release();
  assert.ok(h1.registered.every(entry => entry.disposed));
  assert.equal(host.definitionDisposed, true, '节点定义随呈现一起撤销');
  declare(h1);
  assert.equal(h1.registered.length, 8, '撤销之后宿主才声明的槽位不再注册');
  release();
  h1.restore();

  host.rejectRow = host.rejectTail = true;
  const h2 = host();
  const dispose = setupQueryToolViews(h2.ctx, { ns: 'ns' });
  t.after(() => { host.rejectRow = host.rejectTail = false; dispose(); h2.restore(); });
  declare(h2);
  assert.deepEqual(h2.registered.map(entry => entry.options.key ?? entry.options.id), ['skills_search', 'skills_install', 'skills_toggle', 'skills_uninstall', 'skills_update', UPGRADE_CONFIRM_QUESTION_ID]);
  assert.equal(h2.definitions.length, 1);
  host.rejectRow = host.rejectTail = false;
  assert.equal(h2.warnings.length, 2);
  assert.deepEqual(h2.warnings.sort(), ['skills-manager: register query view failed: duplicate row', 'skills-manager: register query view failed: tail taken']);

  host.noEngine = true;
  const h3 = host();
  const disposeThird = setupQueryToolViews(h3.ctx, { ns: 'ns' });
  t.after(() => { host.noEngine = false; disposeThird(); h3.restore(); });
  declare(h3);
  assert.equal(h3.definitions.length, 0);
  assert.equal(h3.registered.length, 8, '会话引擎缺席只少了入口的数据来源，八处呈现照常注册');

  for (const partial of [{ locale: { bind: () => () => '' } }, { locale: { bind: () => () => '' }, slots: { register() {} } }]) {
    assert.doesNotThrow(() => setupQueryToolViews(partial, { ns: 'ns' })());
  }
});

/* ───────────── 定位请求 ───────────── */

test('定位存储只保留最近一次请求并通知订阅者；本地定位不改筛选，企业库定位搜索一次', () => {
  const navigation = createManagerNavigation();
  assert.equal(navigation.read(), null, '第一次请求之前没有待处理的定位');
  assert.equal(navigationPlan(navigation.read()), null);
  const seen = [];
  const unsubscribe = navigation.subscribe(() => seen.push(navigation.read().seq));
  navigation.subscribe(() => seen.push('second'));
  navigation.request({ tab: 'enterprise', name: ' weekly-report ' });
  navigation.request({ tab: 'local', name: 'a', source: 'codex' });
  assert.deepEqual(seen, [1, 'second', 2, 'second']);
  assert.deepEqual(navigationPlan(navigation.read()), { tab: 'user', name: 'a', source: 'codex' }, '本地技能没有筛选条件，页面保持完整列表');
  assert.deepEqual(navigationPlan({ seq: 3, target: { tab: 'enterprise', name: ' weekly-report ' } }), { tab: 'repositories', search: { query: 'weekly-report', nonce: 3 } });
  assert.deepEqual(navigationPlan({ seq: 4, target: { tab: 'local', name: 'p', scope: 'project', workspace: '/work/demo' } }), { tab: 'project', name: 'p', source: '', workspace: '/work/demo' });
  assert.equal(navigationPlan({ seq: 5, target: { tab: 'local', name: 'p', scope: 'project' } }).tab, 'user', '项目技能缺少工作区时退回全局列表');
  assert.equal(navigationPlan({ seq: 7, target: { tab: 'local', name: '   ' } }), null);
  assert.deepEqual(navigationPlan({ seq: 9, target: { tab: 'panel' } }), { tab: 'unchanged', reset: { nonce: 9 } }, '只打开面板：不改页签，清掉查询条件');
  assert.equal(navigationPlan({ seq: 8, target: { tab: 'enterprise', name: 7 } }), null);
  const pending = navigation.read();
  assert.ok(Object.isFrozen(pending) && Object.isFrozen(pending.target), '已登记的请求不能被事后修改');
  const input = { tab: 'enterprise', name: 'before' };
  navigation.request(input);
  input.name = 'after';
  assert.equal(navigation.read().target.name, 'before', '调用方保留自己对象的所有权');
  unsubscribe(); unsubscribe();
  seen.length = 0;
  navigation.request({ tab: 'enterprise', name: 'x' });
  assert.deepEqual(seen, ['second']);
});

/* ───────────── 定位时要展开的分组 ───────────── */

const rootView = (key, skills, categories = []) => ({ key, path: `/u/${key}`, label: key, mutable: true, toggleable: true, native: false, rank: 500, scope: 'user', exists: true, truncated: false, enabled: true, categories, skills });
const withCategory = (name, categoryId) => ({ name, description: 'd', categoryId });

test('定位展开：键与页面渲染来源分组、分类分组时使用的键一致，只展开目标所在的那一组', () => {
  const roots = [
    rootView('dsh', [withCategory('a', 'c1'), withCategory('b', '')], [{ id: 'c1', name: '汇报' }, { id: 'c2', name: '工具' }]),
    rootView('codex', [{ name: 'a', description: 'd' }]),
  ];
  assert.deepEqual(locateExpansionKeys('user', '', 'dsh', 'a', roots), [
    JSON.stringify(['user', '', 'dsh', '', '', '']),
    JSON.stringify(['category', '', 'dsh', 'c1']),
  ]);
  assert.deepEqual(locateExpansionKeys('user', '', 'codex', 'a', roots), [JSON.stringify(['user', '', 'codex', '', '', ''])], '来源没有分类时不产生分类键');
  assert.deepEqual(locateExpansionKeys('user', '', 'dsh', 'b', roots), [JSON.stringify(['user', '', 'dsh', '', '', '']), JSON.stringify(['category', '', 'dsh', 'none'])], '未分类的技能落在未分类分组');
  assert.deepEqual(locateExpansionKeys('user', '', 'dsh', 'missing', roots), [], '目标不在指定来源里时不展开任何分组');
  assert.deepEqual(locateExpansionKeys('user', '', '', 'a', roots), locateExpansionKeys('user', '', 'dsh', 'a', roots), '没有来源时取第一个包含该技能的来源');
  assert.deepEqual(locateExpansionKeys('user', '', 'claude', 'a', roots), [], '明确给出来源且该来源不在这一页时不回退到其他来源的同名副本');
  assert.deepEqual(locateExpansionKeys('project', '/work/demo|', 'codex', 'a', roots), [JSON.stringify(['project', '/work/demo|', 'codex', '', '', ''])], '项目页签带工作区前缀');
  for (const empty of [[], [rootView('dsh', [])]]) assert.deepEqual(locateExpansionKeys('user', '', 'dsh', 'a', empty), [], '数据没到齐时返回空');
  assert.deepEqual(locateExpansionKeys('user', '', 'dsh', 'a', [{ ...roots[0], categories: [{ id: 'c9', name: 'x' }] }]), [JSON.stringify(['user', '', 'dsh', '', '', '']), JSON.stringify(['category', '', 'dsh', 'none'])], '技能记着的分类已不存在时归入未分类');
});

test('入口卡片订阅面板可用性变化：异步就绪或切回仅设置后无需外部重渲染即可切换按钮状态', async t => {
  let available = false;
  const listeners = new Set();
  const subscribe = listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  };
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const h1 = host();
  const release = setupQueryToolViews(h1.ctx, {
    ns: 'skills-manager',
    canOpenManager: () => available,
    subscribeCanOpenManager: subscribe,
    openManager: () => {},
  });
  t.after(() => { release(); h1.restore(); });
  declare(h1);
  const tail = h1.registered.find(entry => entry.options.name === 'conversation.chat.turnTail').component;
  const turn = turnWith({ results: [oneLocal()] });
  let renderer;
  await act(async () => { renderer = TestRenderer.create(h(tail, { turn, seq: 1 })); });
  t.after(() => act(() => renderer.unmount()));
  assert.equal(buttons(renderer).length, 0, '初始面板未就绪时无按钮');
  assert.equal(listeners.size, 1, '已订阅可用性变化');
  await act(async () => { available = true; notify(); });
  assert.equal(buttons(renderer).length, 2, '面板异步就绪后自动升级为可点按钮，无需父组件重渲染');
  await act(async () => { available = false; notify(); });
  assert.equal(buttons(renderer).length, 0, '切回仅设置后自动降级为只读标签');
});

test('定位存储支持按 seq 消费，防止重挂载重放；无效 seq 不清掉更新的请求', () => {
  const navigation = createManagerNavigation();
  const firstSeq = navigation.request({ tab: 'enterprise', name: 'first-skill' });
  assert.equal(firstSeq, 1);
  const secondSeq = navigation.request({ tab: 'local', name: 'second-skill', source: 'dsh' });
  assert.equal(secondSeq, 2);
  navigation.ack(firstSeq);
  assert.equal(navigation.read()?.seq, 2, '消费旧 seq 不影响更新的请求');
  navigation.ack(secondSeq);
  assert.equal(navigation.read(), null, '消费当前 seq 后清空待处理请求，防止重挂载重放');
  navigation.ack(secondSeq);
  assert.equal(navigation.read(), null, '重复消费是幂等的');
});

test('工作区匹配支持登记路径、projectRoot、子目录以及 Windows 大小写和分隔符', () => {
  const rows = [
    { name: 'alpha', path: '/work/alpha', projectRoot: '/work/alpha', registeredPaths: ['/work/alpha'], available: true },
    { name: 'mono', path: '/private/tmp/mono', projectRoot: '/private/tmp/mono', registeredPaths: ['/tmp/mono'], available: true },
    { name: 'nested', path: '/private/tmp/mono/packages/sub', projectRoot: '/private/tmp/mono/packages/sub', registeredPaths: ['/tmp/mono/packages/sub'], available: true },
    { name: 'win', path: 'C:\\Work\\Repo', projectRoot: 'C:\\Work\\Repo', registeredPaths: ['C:\\Work\\Repo'], available: true },
    { name: 'offline', path: '/work/offline', projectRoot: '/work/offline', registeredPaths: ['/work/offline'], available: false },
  ];
  assert.equal(matchWorkspaceRow(rows, '/tmp/mono')?.name, 'mono', '按登记路径精确匹配');
  assert.equal(matchWorkspaceRow(rows, '/private/tmp/mono')?.name, 'mono', '按 realpath 的 projectRoot 匹配');
  assert.equal(matchWorkspaceRow(rows, '/private/tmp/mono/apps/web')?.name, 'mono', '会话位于子目录时匹配所属仓库');
  assert.equal(matchWorkspaceRow(rows, '/private/tmp/mono/packages/sub/src')?.name, 'nested', '嵌套仓库优先匹配最深一层');
  assert.equal(matchWorkspaceRow(rows, 'c:/work/repo/src')?.name, 'win', 'Windows 大小写和斜杠归一匹配');
  assert.equal(matchWorkspaceRow(rows, '/work/offline'), undefined, '不可用工作区不参与匹配');
  assert.equal(matchWorkspaceRow(rows, '/work/other'), undefined);
});

test('会话工作目录依次取共享投影、列表行投影和会话头目录，取不到非空字符串时为空', () => {
  const snapshot = {
    ids: ['plain', 'row', 'shared', 'blank', 'odd'],
    byId: {
      plain: { retainedBy: { mainView: true }, cwd: ' /work/alpha ' },
      row: { retainedBy: { mainView: true }, cwd: '/work/alpha', projectionValues: { workingDirectory: '/work/beta' } },
      shared: { retainedBy: { mainView: true }, cwd: '/work/alpha', projectionValues: { workingDirectory: '/work/beta' } },
      blank: { retainedBy: { mainView: true }, cwd: '/work/alpha', projectionValues: { workingDirectory: '  ' } },
      odd: { retainedBy: { mainView: true }, cwd: 42, projectionValues: { workingDirectory: { path: '/work/alpha' } } },
    },
    projectionsBySession: { shared: { values: { workingDirectory: '/work/gamma' } }, blank: { values: { workingDirectory: '' } } },
  };
  assert.equal(sessionWorkingDirectory(snapshot, 'plain'), '/work/alpha', '只有会话头目录时取它，并去掉首尾空白');
  assert.equal(sessionWorkingDirectory(snapshot, 'row'), '/work/beta', '列表行上的投影优先于会话头目录');
  assert.equal(sessionWorkingDirectory(snapshot, 'shared'), '/work/gamma', '共享投影优先于列表行上的投影');
  assert.equal(sessionWorkingDirectory(snapshot, 'blank'), '/work/alpha', '空白投影不算目录，回落到会话头目录');
  assert.equal(sessionWorkingDirectory(snapshot, 'odd'), '', '非字符串不当作目录');
  assert.equal(sessionWorkingDirectory(snapshot, 'missing'), '', '快照里没有该会话');
  assert.equal(sessionWorkingDirectory(snapshot, undefined), '', '没有会话标识');
  assert.equal(sessionWorkingDirectory(undefined, 'plain'), '', '宿主没有给出快照');
});

test('项目页签按定位、本次面板已选项、会话目录、沿用项与首个可用登记项选择工作区', () => {
  const rows = [
    { name: 'alpha', path: '/work/alpha', projectRoot: '/work/alpha', registeredPaths: ['/work/alpha/packages/web', '/work/alpha'], available: true },
    { name: 'beta', path: '/work/beta', projectRoot: '/work/beta', registeredPaths: ['/work/beta/packages/app', '/work/beta'], available: true },
    { name: 'win', path: 'D:\\Work\\WinRepo', projectRoot: 'D:\\Work\\WinRepo', registeredPaths: ['D:\\Work\\WinRepo'], available: true },
    { name: 'ghost', path: '/work/ghost', registeredPaths: ['/work/ghost'], available: false },
  ];
  const first = '/work/alpha/packages/web';
  const betaPath = '/work/beta/packages/app';
  const winPath = 'D:\\Work\\WinRepo';
  assert.equal(chooseWorkspaceSelection(rows, {}).path, first, '没有任何线索时取首个可用登记项的首条登记路径');
  assert.equal(chooseWorkspaceSelection(rows, { current: betaPath, sessionDirectory: '/work/alpha' }).path, betaPath, '仍然可用的已选项优先');
  assert.equal(chooseWorkspaceSelection(rows, { current: '/work/ghost', sessionDirectory: '/work/beta' }).path, betaPath, '已选项失效后看当前会话所在的工作区');
  assert.equal(chooseWorkspaceSelection(rows, { sessionDirectory: '/work/beta' }).path, betaPath, '会话目录等于项目根时选中该行首条登记路径');
  assert.equal(chooseWorkspaceSelection(rows, { sessionDirectory: '/work/beta/apps/web/src' }).path, betaPath, '会话在非首行子目录时选中所属工作区，取登记路径而不是会话目录或首项兜底');
  assert.equal(chooseWorkspaceSelection(rows, { sessionDirectory: 'd:/work/winrepo/src' }).path, winPath, 'Windows 路径按大小写和斜杠归一后命中非首行工作区');
  assert.equal(chooseWorkspaceSelection(rows, { sessionDirectory: '/work/ghost' }).path, first, '会话所在的工作区不可用时跳过');
  assert.equal(chooseWorkspaceSelection(rows, { sessionDirectory: '/work/other' }).path, first, '会话目录不在登记范围内时取首个可用登记项');
  assert.equal(chooseWorkspaceSelection([{ name: 'empty', registeredPaths: [], available: true }, rows[1]], {}).path, betaPath, '登记路径为空的异常行跳过，取下一个可用行');
  assert.equal(chooseWorkspaceSelection([rows[3]], { sessionDirectory: '/work/ghost' }).path, '', '没有可用登记项时不选，也不把会话目录当作工作区');
  assert.equal(chooseWorkspaceSelection([], { sessionDirectory: '/work/alpha' }).path, '', '列表读取失败没有行时不选');

  // 移除嵌套工作区后，本次面板已选项只按工作区精确匹配，不通过祖先路径误落到父项目。
  const nestedRows = [
    { name: 'platform', path: '/work/platform', projectRoot: '/work/platform', registeredPaths: ['/work/platform'], available: true },
    { name: 'gamma', path: '/work/gamma', projectRoot: '/work/gamma', registeredPaths: ['/work/gamma'], available: true },
  ];
  assert.deepEqual(
    chooseWorkspaceSelection(nestedRows, { current: '/work/platform/subproject', sessionDirectory: '/work/gamma' }),
    { path: '/work/gamma', source: 'session' },
    '移除嵌套工作区后，失效的已选项不通过祖先匹配误选父项目，而是落到当前会话所在工作区',
  );
  assert.deepEqual(
    chooseWorkspaceSelection(nestedRows, { target: '/work/platform/apps/web', current: '/work/gamma', sessionDirectory: '/work/gamma' }),
    { path: '/work/platform', source: 'explicit' },
    '显式定位导航目标仍支持按子目录祖先匹配到所属工作区',
  );
  assert.deepEqual(
    chooseWorkspaceSelection(nestedRows, {}),
    { path: '/work/platform', source: 'fallback' },
    '没有任何会话或选择线索时标记为 fallback 来源',
  );
  assert.deepEqual(
    chooseWorkspaceSelection([], { sessionDirectory: '/work/gamma' }),
    { path: '', source: 'none' },
    '没有可用行时标记为 none 来源',
  );

  // 重读列表时，上一屏由兜底或会话命中的工作区作为沿用项（retained）：当前会话匹配不到才沿用，沿用后仍算兜底来源；沿用项只做精确匹配。
  const retainedRows = [rows[1], rows[0], rows[2]];
  assert.deepEqual(
    chooseWorkspaceSelection(retainedRows, { retained: first, sessionDirectory: '/work/elsewhere' }),
    { path: first, source: 'fallback' },
    '会话目录不在登记范围内时沿用上一屏的工作区，不换成排在更前的登记项',
  );
  assert.deepEqual(
    chooseWorkspaceSelection(retainedRows, { retained: betaPath, sessionDirectory: '/work/alpha/apps/web/src' }),
    { path: first, source: 'session' },
    '当前会话能匹配到工作区时按会话选中，不沿用上一屏的工作区',
  );
  assert.deepEqual(
    chooseWorkspaceSelection(retainedRows, { current: winPath, retained: first, sessionDirectory: '/work/elsewhere' }),
    { path: winPath, source: 'explicit' },
    '用户或定位选定的已选项优先于沿用项',
  );
  assert.deepEqual(
    chooseWorkspaceSelection([nestedRows[1], nestedRows[0]], { retained: '/work/platform/subproject', sessionDirectory: '/work/elsewhere' }),
    { path: '/work/gamma', source: 'fallback' },
    '沿用项已不可用时不通过祖先匹配误选父项目，取首个可用登记项',
  );
  assert.deepEqual(
    chooseWorkspaceSelection(retainedRows, { retained: '/work/ghost', sessionDirectory: '/work/elsewhere' }),
    { path: betaPath, source: 'fallback' },
    '沿用项不可用时取首个可用登记项',
  );
});

test('节点定义忽略无效 turn 事件，无技能查询结果的轮次不挂载空载荷，并绑定 scoped.effect 清理', () => {
  for (const bad of [
    { type: 'tool/call', data: { name: 'skills_search', callId: 'c1', arguments: '{}' } },
    { type: 'tool/call', data: { turn: 'bad', name: 'skills_search', callId: 'c1', arguments: '{}' } },
    { type: 'tool/result', data: { turn: Number.NaN, message: { source: { callId: 'c1' } } } },
  ]) {
    assert.equal(queryTurnDefinition.match(bad), null, JSON.stringify(bad));
  }
  const emptyTurn = assemble([resultEvent(9, 'other-tool', { kind: 'read' })]);
  assert.equal(emptyTurn.published, null, '没有技能查询结果的普通工具轮次不发布空对象');

  let disposed = 0, scopedCleanup;
  const ctx = {
    locale: { register: () => () => {}, bind: () => key => key },
    slots: { inject: () => {}, register: () => () => {} },
    inject: (deps, callback) => {
      if (deps.includes('uiConversation')) {
        callback({
          uiConversation: { events: { register: () => () => { disposed++; } } },
          effect(fn) { scopedCleanup = fn(); },
        });
      }
    },
  };
  const release = setupQueryToolViews(ctx, { ns: 'ns' });
  assert.equal(typeof scopedCleanup, 'function', 'uiConversation 注册应绑定到 scoped.effect');
  scopedCleanup();
  assert.equal(disposed, 1, 'uiConversation 重启时清理旧节点定义');
  release();
  assert.equal(disposed, 1, '外层释放不重复注销已释放的句柄');
});

test('写操作工具行投影（成功/取消/失败）与 git/trash 胶囊导航规划', async t => {
  const running = queryRowModel('skills_install', 'start', { argsRaw: '{"name":"example-skill"}' }, zh);
  assert.equal(running.state, 'running');
  assert.equal(running.title, '安装技能「example-skill」');
  assert.equal(running.status, '等待确认或执行中');

  const ok = queryRowModel('skills_install', 'result', {
    meta: { kind: 'action', action: 'install', status: 'succeeded', name: 'example-skill', where: 'local', source: 'dsh', label: '全局技能', enabled: true, detail: '已安装并启用技能「example-skill」' },
  }, zh);
  assert.equal(ok.state, 'ok');
  assert.equal(ok.summary, '已安装并启用技能「example-skill」');

  const cancelled = queryRowModel('skills_uninstall', 'result', {
    meta: { kind: 'action', action: 'uninstall', status: 'cancelled', name: 'demo', reason: 'error.confirm.denied', detail: '用户已取消' },
  }, zh);
  assert.equal(cancelled.state, 'ok');
  assert.equal(cancelled.summary, '已取消');

  const failed = queryRowModel('skills_update', 'result', {
    meta: { kind: 'action', action: 'update', status: 'failed', name: 'demo', reason: 'error.repo.invalid', detail: '本地文件已变化' },
  }, zh);
  assert.equal(failed.state, 'error');
  assert.equal(failed.detail, '本地文件已变化');

  // B7: skills_update 回退动作显示回退专属标题（中英文及无技能名回退）
  const rollbackStartZh = queryRowModel('skills_update', 'start', { argsRaw: '{"action":"rollback","name":"demo"}' }, zh);
  assert.equal(rollbackStartZh.title, '回退技能「demo」');
  const rollbackStartEn = queryRowModel('skills_update', 'start', { argsRaw: '{"action":"rollback","name":"demo"}' }, en);
  assert.equal(rollbackStartEn.title, 'Rollback skill “demo”');
  const rollbackBareZh = queryRowModel('skills_update', 'start', { argsRaw: '{"action":"rollback"}' }, zh);
  assert.equal(rollbackBareZh.title, '回退技能');
  const rollbackResultZh = queryRowModel('skills_update', 'result', {
    meta: { kind: 'action', action: 'rollback', status: 'succeeded', name: 'demo', detail: '已回退到上一版本' },
  }, zh);
  assert.equal(rollbackResultZh.title, '回退技能「demo」');

  // 胶囊点击：git -> git-repos，trash -> trash
  const entry = await mountEntry(t, [
    { callId: 'c1', tool: 'skills_search', args: {}, isError: false, meta: { kind: 'search', query: '', total: 1, items: [{ name: 'git-reviewer', label: 'corp/repo', where: 'git', repoId: 'r1', path: 'skills/r', state: null }], failed: [] } },
    { callId: 'c2', tool: 'skills_uninstall', args: {}, isError: false, meta: { kind: 'action', action: 'uninstall', status: 'succeeded', name: 'old-skill', where: 'trash', detail: '已移入回收站' } },
  ]);
  assert.equal(entry.pills().length, 2);
  await click(entry.pills()[0]);
  await click(entry.pills()[1]);
  assert.deepEqual(entry.opened, [{ tab: 'git', name: 'git-reviewer' }, { tab: 'trash', name: 'old-skill' }]);
  assert.deepEqual(navigationPlan({ seq: 8, target: { tab: 'git', name: 'git-reviewer' } }), { tab: 'git-repos' });
  assert.deepEqual(navigationPlan({ seq: 9, target: { tab: 'trash', name: 'old-skill' } }), { tab: 'trash' });
});

/** 与对话工具同一条组装路径生成的确认卡详情；这里只给定 Diff 与文件清单，便于断言卡片行为。 */
function upgradeDetail(localModified) {
  return buildUpgradeConfirmDetail({
    fromVersion: '0.0.4', toVersion: '0.0.5', namespaceId: 'public', targetLabel: '全局技能（小原 Work DSH）', localModified,
    locations: { page: '「技能管理」(Skills Manager)', discover: '「发现技能」(Discover skills)' },
    preview: {
      name: 'demo-skill', namespaceId: 'public', fromVersion: '0.0.4', toVersion: '0.0.5', localModified, currentlyEnabled: true,
      token: 'a'.repeat(64), remoteDigest: 'b'.repeat(64),
      fileChanges: [{ path: 'SKILL.md', kind: 'modified' }],
      skillMdDiff: {
        identical: false, addedLines: 1, removedLines: 1, contextLines: 1, truncated: false,
        hunks: [{ oldStart: 1, oldCount: 2, newStart: 1, newCount: 2, lines: [
          { kind: 'context', oldLine: 1, newLine: 1, text: 'same rule' },
          { kind: 'removed', oldLine: 2, newLine: null, text: 'old rule' },
          { kind: 'added', oldLine: null, newLine: 2, text: 'new rule' },
        ] }],
      },
    },
  });
}

function upgradeQuestion(detail, answers) {
  return {
    kind: 'question',
    key: 'q-upgrade-1',
    questions: [{
      id: UPGRADE_CONFIRM_QUESTION_ID,
      header: '升级企业技能确认',
      question: '确认将企业技能「demo-skill」从 v0.0.4 升级至 v0.0.5？',
      detail,
      options: [
        { label: '升级并保持启用（推荐）', description: '保持当前启用状态' },
        { label: '升级并安全停用', description: '转为安全停用' },
        { label: '取消', description: '取消本次升级' },
      ],
    }],
    answer: async payload => { answers.push(payload); },
  };
}

test('对话内企业技能升级确认卡：「查看版本差异」作为独立按钮展开/收起 Diff，选项区只含升级决策且默认选中推荐项', async t => {
  const answers = [];
  const detail = upgradeDetail(false);

  // 只匹配企业技能升级确认，不匹配其他问题
  assert.equal(selectEnterpriseUpgradeQuestion({ kind: 'question', questions: [{ id: 'other', question: 'hi' }], answer: async () => {} }), null);
  const matched = selectEnterpriseUpgradeQuestion(upgradeQuestion(detail, answers));
  assert.ok(matched);

  const parsed = parseUpgradeConfirmDetail(detail);
  assert.equal(parsed.meta.length, 4);
  assert.equal(parsed.meta[2].value, '+1 / -1 行', 'SKILL.md 行只写增删行数，不重复「SKILL.md 变更：」');
  assert.equal(parsed.warningIsLocalModified, false);
  assert.deepEqual(parsed.diffLines.map(line => line.text), ['@@ -1,2 +1,2 @@', ' same rule', '-old rule', '+new rule']);
  assert.deepEqual(parsed.fileChanges, [{ kind: 'modified', path: 'SKILL.md' }]);

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(h(EnterpriseUpgradeConfirmCard, { matched, t: zh }));
  });
  t.after(() => act(() => renderer.unmount()));

  // 初始状态：版本清晰展示，Diff 收起，「查看版本差异」是独立按钮而非 radio 选项
  const initialBody = text(renderer.toJSON());
  assert.ok(initialBody.includes('v0.0.4'));
  assert.ok(initialBody.includes('v0.0.5'));
  assert.ok(!initialBody.includes('-old rule'), 'Diff 默认收起');
  const radios = renderer.root.findAll(node => node.type === 'button' && node.props.role === 'radio');
  assert.equal(radios.length, 2, '选项区只保留两个升级决策，不含查看版本差异和重复取消');
  assert.equal(radios[0].props['aria-checked'], true, '默认选中第一项「升级并保持启用（推荐）」');
  assert.ok(text(radios[0]).includes('升级并保持启用'));
  assert.ok(text(radios[0]).includes('推荐'));

  // 点击「查看版本差异」按钮 -> 展开 Diff 并切换为「收起版本差异」
  const diffBtn = buttons(renderer).find(b => text(b) === '查看版本差异');
  assert.ok(diffBtn, '存在独立的「查看版本差异」按钮');
  assert.equal(diffBtn.props.role, undefined, '不是 radio 选项');
  await click(diffBtn);
  const expandedBody = text(renderer.toJSON());
  assert.ok(expandedBody.includes('-old rule'));
  assert.ok(expandedBody.includes('+new rule'));
  assert.ok(expandedBody.includes('~ SKILL.md'));
  assert.ok(buttons(renderer).some(b => text(b) === '收起版本差异'));

  // 点击「确认」提交当前默认选中的推荐项
  await click(buttons(renderer).find(b => text(b) === '确认'));
  assert.deepEqual(answers, [{ answers: [{ id: UPGRADE_CONFIRM_QUESTION_ID, selected: ['升级并保持启用（推荐）'] }] }]);
});

test('对话内企业技能升级确认卡：有本地修改时不预选，必须亲自选一项后才能确认', async t => {
  const answers = [];
  const detail = upgradeDetail(true);
  assert.equal(parseUpgradeConfirmDetail(detail).warningIsLocalModified, true, '本地修改警告能从真实详情里认出来');

  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(h(EnterpriseUpgradeConfirmCard, { matched: selectEnterpriseUpgradeQuestion(upgradeQuestion(detail, answers)), t: zh }));
  });
  t.after(() => act(() => renderer.unmount()));

  assert.ok(text(renderer.toJSON()).includes('检测到本地修改'));
  const radios = renderer.root.findAll(node => node.type === 'button' && node.props.role === 'radio');
  assert.equal(radios.length, 2);
  assert.ok(radios.every(node => node.props['aria-checked'] === false), '有本地修改时不预选任何一项');
  const confirm = () => buttons(renderer).find(b => text(b) === '确认');
  assert.equal(confirm().props.disabled, true, '未选项时「确认」不可用');
  await click(confirm());
  assert.deepEqual(answers, [], '未选项时点「确认」不提交');

  await click(radios[1]);
  assert.equal(radios[1].props['aria-checked'], true);
  assert.equal(confirm().props.disabled, false);
  await click(confirm());
  assert.deepEqual(answers, [{ answers: [{ id: UPGRADE_CONFIRM_QUESTION_ID, selected: ['升级并安全停用'] }] }]);
});