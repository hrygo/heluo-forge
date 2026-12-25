import assert from 'node:assert/strict';
import test from 'node:test';
import { mountPanel } from './support/client-panel.mjs';

const immediate = () => new Promise(setImmediate);
const fixture = {
  empty: false, overview: { messages: 12, sessions: 2, processingMs: 32900, skillKinds: 2 },
  tasks: { completed: 7, turns: 8, cancelled: 1, durationMs: 4700 },
  usage: { tools: 17, skills: 3, experts: 1 }, models: [],
};
const summary = {
  updatedAt: '2026-12-16T16:01:00Z', last7Days: fixture,
  today: { ...fixture, overview: { sessions: 1, messages: 3, processingMs: 750, skillKinds: 1 },
    tasks: { ...fixture.tasks, completed: 1, durationMs: 750 } },
  last30Days: { ...fixture, empty: true, overview: { sessions: 0, messages: 0, processingMs: 0, skillKinds: 0 } },
};

function find(node, type, className) {
  if (node?.type === type && (!className || node.props.className === className)) return node;
  for (const item of node?.children ?? []) {
    const result = find(item, type, className);
    if (result) return result;
  }
}

async function mount(t, month = '2026-12') {
  let view = { state: 'ready', signedIn: true, sessionBinding: 'login-a', personalStats: true };
  const requests = [];
  const today = month + '-15';
  const day = { input: 1000, output: 300, cacheRead: 200 };
  let answer = () => Response.json({ ...summary, localActivity: { today, days: { [today]: day, [month + '-14']: day } } });
  const panel = await mountPanel((path, options) => {
    if (path === '/api/forge-iam/view') return Promise.resolve(Response.json(view));
    assert.equal(path, '/api/forge-telemetry/me/summary');
    requests.push(options);
    return Promise.resolve(answer(options.signal));
  }, {
    componentId: 'forge-iam-launcher',
    clientModules: { '@deepseek-ai/dsh-client-ui-primitives': { SegmentedControl: 'segments', Tooltip: 'hint' } },
  });
  assert.equal(requests.length, 0, 'no ES reads while registering the launcher');
  await panel.switchComponent('forge-my-stats');
  t.after(() => { if (!closed) panel.close(); });
  let closed = false;
  return {
    calendar: () => find(panel.render(), 'div', 'fiam-stat-grid').children,
    tokens: () => find(panel.render(), 'dl', 'fiam-stat-card fiam-stat-tokens').children,
    requests, advance: panel.advanceTime, text: () => panel.text(panel.render()), refresh: () => find(panel.render(), 'button').props.onClick(),
    period: value => find(panel.render(), 'segments').props.onChange(value),
    setAnswer: fn => { answer = fn; },
    async change(next) { view = next; await panel.tick(); await immediate(); },
    close() { panel.close(); closed = true; },
    updates: () => panel.lateUpdates,
  };
}

test('one query per entry or refresh, all periods and IAM updates reuse the same snapshot', async t => {
  const p = await mount(t);
  assert.equal(p.requests.length, 1);
  assert.equal(p.requests[0].headers['x-forge-session-binding'], 'login-a');
  assert.match(p.text(), /完成轮次7/);
  assert.match(p.text(), /工具与技能/);
  assert.match(p.text(), /更新于 12-17 00:01/);
  assert.doesNotMatch(p.text(), /全部设备|北京时间|能力使用|累计完成/);
  p.period('today');
  assert.match(p.text(), /完成轮次1/);
  assert.doesNotMatch(p.text(), /今天，你|轮对话/);
  p.period('last30Days');
  assert.match(p.text(), /暂无|还没有收到使用记录/);
  await p.change({ state: 'ready', signedIn: true, sessionBinding: 'login-a' });
  assert.equal(p.requests.length, 1);
  const pending = Promise.withResolvers();
  p.setAnswer(() => pending.promise);
  const fetch = p.refresh();
  await p.refresh();
  assert.equal(p.requests.length, 2);
  p.period('last7Days');
  pending.resolve(Response.json({}, { status: 503 }));
  await fetch;
  assert.match(p.text(), /刷新失败/);
  assert.match(p.text(), /完成轮次7/);
  p.setAnswer(signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))));
  const timeout = p.refresh();
  p.advance(5000);
  await timeout;
  assert.ok(p.requests[2].signal.aborted);
  assert.match(p.text(), /刷新失败/);
  assert.equal(p.requests.length, 3);
});

test('a changed login cancels pending work and never adopts the previous response', async t => {
  const p = await mount(t);
  const late = Promise.withResolvers();
  p.setAnswer(() => late.promise);
  const task = p.refresh();
  await p.change({ state: 'ready', signedIn: true, sessionBinding: 'login-b' });
  assert.ok(p.requests[1].signal.aborted);
  late.resolve(Response.json(summary));
  await task;
  assert.doesNotMatch(p.text(), /完成轮次/);
  assert.equal(p.requests.length, 2);
  p.setAnswer(() => Response.json(summary));
  await p.refresh();
  assert.equal(p.requests[2].headers['x-forge-session-binding'], 'login-b');
  await p.change({ state: 'signed-out', signedIn: false });
  assert.doesNotMatch(p.text(), /完成轮次|Token 活动/);
  assert.equal(p.requests.length, 3);
});

test('unmount cancels refresh and a late response cannot update the panel', async t => {
  const p = await mount(t);
  const late = Promise.withResolvers();
  p.setAnswer(() => late.promise);
  const task = p.refresh();
  p.close();
  assert.ok(p.requests[1].signal.aborted);
  late.resolve(Response.json(summary));
  await task;
  assert.equal(p.updates(), 0);
});

test('usage statistics keeps four overview metrics for every period and omits gateway estimates', async t => {
  const p = await mount(t);
  for (const period of ['last7Days', 'today', 'last30Days']) {
    p.period(period);
    assert.match(p.text(), /使用统计更新于/);
    assert.match(p.text(), period === 'today'
      ? /本机 Token 用量1,300输入1,000输出300缓存命中率20\.0%/
      : /本机 Token 用量2,600输入2,000输出600缓存命中率20\.0%/);
    const overview = p.text().split('使用概览').at(-1).split('Token 活动')[0];
    assert.match(overview, /新建会话.*发送消息.*处理总时长.*技能数/);
    assert.doesNotMatch(overview, /完成轮次|工具调用|技能触发|NaN/);
    if (period === 'today') assert.match(overview, /处理总时长不足 1 秒技能数1/);
    if (period === 'last7Days') assert.match(overview, /处理总时长32 秒技能数2/);
    if (period === 'last30Days') assert.match(overview, /处理总时长0 秒技能数0/);
    assert.match(p.text(), /使用概览.*Token 活动本机 · 近三个月/);
    assert.doesNotMatch(p.text(), /Token 消耗|预算|输入占比|示例|¥/);
  }
  assert.equal(p.requests.length, 1);
});

test('large token counts are static compact text and the calendar uses the same units', async t => {
  const p = await mount(t);
  p.setAnswer(() => Response.json({ ...summary, localActivity: {
    today: '2026-12-15', days: { '2026-12-15': { input: 123456789, output: 123456, cacheRead: 98765432 } },
  } }));
  await p.refresh();
  assert.match(p.text(), /本机 Token 用量1\.24亿输入1\.23亿输出12\.3万缓存命中率80\.0%/);
  for (const cell of p.tokens()) {
    const value = find(cell, 'dd');
    assert.equal(typeof value.children[0], 'string');
    assert.equal(value.props.title, undefined);
    assert.equal(value.props.onClick, undefined);
  }
  const today = p.calendar().find(c => c.children?.[0]?.props['aria-current']);
  assert.equal(today.props.label, '2026年12月15日\n1.24亿 Token');
  assert.equal(today.children[0].props['aria-label'], today.props.label);
});

test('cache hit rate uses the period sums, including all input, and distinguishes zero hits from zero input', async t => {
  const p = await mount(t);
  p.setAnswer(() => Response.json({ ...summary, localActivity: {
    today: '2026-12-15', days: {
      '2026-12-14': { input: 30000, output: 0, cacheRead: 30000 },
      '2026-12-15': { input: 10000, output: 9999, cacheRead: 0 },
    },
  } }));
  await p.refresh();
  assert.match(p.text(), /本机 Token 用量5万输入4万输出9,999缓存命中率75\.0%/);
  p.period('today');
  assert.match(p.text(), /本机 Token 用量2万输入1万输出9,999缓存命中率0\.0%/);
  assert.equal(p.requests.length, 2);
});

test('period totals include the first Beijing date and exclude older days across the new year', async t => {
  const p = await mount(t);
  const day = { input: 10, output: 2, cacheRead: 6 };
  p.setAnswer(() => Response.json({ ...summary, localActivity: {
    today: '2027-01-02', days: {
      '2026-12-03': day, '2026-12-04': day, '2026-12-26': day, '2026-12-27': day, '2027-01-02': day,
    },
  } }));
  await p.refresh();
  assert.match(p.text(), /本机 Token 用量24输入20输出4缓存命中率60\.0%/);
  p.period('today');
  assert.match(p.text(), /本机 Token 用量12输入10输出2缓存命中率60\.0%/);
  p.period('last30Days');
  assert.match(p.text(), /本机 Token 用量48输入40输出8缓存命中率60\.0%/);
  assert.equal(p.requests.length, 2);
});

test('the model table compares call shares and keeps unknown success and response values distinct from zero', async t => {
  const p = await mount(t);
  assert.match(p.text(), /暂无模型调用记录/);
  const models = [
    { id: 'deepseek-v4-pro', calls: 3, successful: 2, failed: 1, firstResponseMs: 1200, outputTokensPerSecond: 400 / 12 },
    { id: null, calls: 1, successful: 0, failed: 0, firstResponseMs: null },
  ];
  p.setAnswer(() => Response.json({ ...summary, last7Days: { ...fixture, models } }));
  await p.refresh();
  assert.match(p.text(), /模型使用调用占比调用次数成功率平均首响平均输出速度/);
  assert.match(p.text(), /DeepSeek V4 Pro75\.0%366\.7%1\.2 秒33\.3 tok\/s其他模型25\.0%1———/);
  models[0].id = 'team/模型-32B';
  models[0].outputTokensPerSecond = null;
  models[1].id = 'constructor';
  await p.refresh();
  assert.match(p.text(), /team\/模型-32B75\.0%366\.7%1\.2 秒—constructor25\.0%1———/);
  p.period('today');
  assert.match(p.text(), /暂无模型调用记录/);
  assert.doesNotMatch(p.text(), /DeepSeek V4 Pro|team\/模型-32B/);
  assert.equal(p.requests.length, 3);
});

test('a client without a registered Host summary has no personal statistics section or menu entry', async t => {
  const launcher = await mountPanel(async path => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json({ state: 'ready', signedIn: true, sessionBinding: 'a' });
  }, { componentId: 'forge-iam-launcher', componentProps: { wide: true, openSettings() {} } });
  t.after(() => launcher.close());
  find(launcher.render(), 'button').props.onClick({ stopPropagation() {} });
  const menu = launcher.render().children.find(c => c?.type?.name === 'IamLauncherMenu');
  assert.ok(menu);
  assert.equal(launcher.hasComponent('forge-my-stats'), false);
  assert.doesNotMatch(launcher.text(menu.type(menu.props)), /使用统计/);
});

test('full calendar keeps identical styling for today and past days in every period', async t => {
  for (const [month, count] of [['2024-02', 29], ['2026-02', 28], ['2026-12', 31]]) {
    const p = await mount(t, month);
    const cells = p.calendar();
    assert.equal(cells.length % 7, 0);
    const dates = cells.filter(cell => cell.type === 'hint').map(cell => cell.children[0].props);
    const first = new Date(month + '-01');
    first.setUTCMonth(first.getUTCMonth() - 2);
    const before = (Date.parse(month + '-01') - first.getTime()) / 86400000;
    assert.equal(dates.length, before + count);
    assert.equal(dates[before + 14]['aria-current'], 'date');
    assert.equal(dates[before + 14]['data-level'], dates[before + 13]['data-level']);
    assert.match(dates[before + 14]['aria-label'], /1,300 Token$/);
    assert.ok(dates.every(d => d.className === 'fiam-stat-day'));
    p.period('today');
    assert.deepEqual(p.calendar().filter(cell => cell.type === 'hint').map(cell => cell.children[0].props.className), dates.map(d => d.className));
    p.period('last7Days');
    for (const d of [...dates.slice(0, before + 13), ...dates.slice(before + 15)]) {
      assert.equal(d['data-level'], 0);
      assert.match(d['aria-label'], /\n0 Token$/);
      assert.doesNotMatch(d['aria-label'], /尚未到来|暂无/);
      assert.doesNotMatch(d.className, /selected/);
    }
    assert.equal(p.requests.length, 1);
  }
});

test('local activity survives ES failure and never falls back to zeros on a read error', async t => {
  const p = await mount(t);
  const todayLabel = () => p.calendar().find(c => c.children?.[0]?.props['aria-current'])?.props.label;
  assert.match(todayLabel(), /1,300 Token/);
  p.setAnswer(() => Response.json({
    localActivity: { today: '2026-12-15', days: { '2026-12-15': { input: 30, output: 7, cacheRead: 15 } } },
  }, { status: 503 }));
  await p.refresh();
  assert.match(todayLabel(), /\n37 Token$/);
  assert.match(p.text(), /概览刷新失败/);
  assert.match(p.text(), /本机 Token 用量37输入30输出7缓存命中率50\.0%/);
  p.setAnswer(() => Response.json({ ...summary, localActivity: null }));
  await p.refresh();
  assert.match(p.text(), /暂时无法读取本机记录/);
  assert.match(p.text(), /本机 Token 用量—输入—输出—缓存命中率—/);
  assert.match(p.text(), /完成轮次7/);
  p.setAnswer(() => Response.json({ ...summary, localActivity: { today: '2026-12-15', days: {} } }));
  await p.refresh();
  assert.match(todayLabel(), /\n0 Token$/);
  assert.match(p.text(), /本机 Token 用量0输入0输出0缓存命中率—/);
  await p.change({ state: 'ready', signedIn: true, sessionBinding: 'login-b' });
  assert.match(p.text(), /账号状态已变化/);
  assert.doesNotMatch(p.text(), /完成轮次7/);
});

test('the managed desktop advertises both entries only for the signed-in session and never preloads stats', async t => {
  let view = { state: 'ready', signedIn: true, sessionBinding: 'login-a', personalStats: true };
  const opened = [];
  const launcher = await mountPanel(async path => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(view);
  }, { componentId: 'forge-iam-launcher', componentProps: { wide: true, openSettings: id => opened.push(id) } });
  t.after(() => launcher.close());
  assert.equal(launcher.hasComponent('forge-my-stats'), true);
  find(launcher.render(), 'button').props.onClick({ stopPropagation() {} });
  const menu = launcher.render().children.find(c => c?.type?.name === 'IamLauncherMenu');
  launcher.findButton(menu.type(menu.props), '使用统计').props.onClick();
  assert.deepEqual(opened, ['forge-my-stats']);
  view = { state: 'signed-out', signedIn: false };
  await launcher.tick();
  await immediate();
  assert.equal(launcher.hasComponent('forge-my-stats'), false);
});

test('an ES read denial explains the missing overview and keeps local Tokens', async t => {
  const p = await mount(t);
  await p.change({ state: 'ready', signedIn: true, sessionBinding: 'next' });
  p.setAnswer(() => Response.json({
    error: { code: 'STATS_READ_DENIED' },
    localActivity: { today: '2026-12-15', days: { '2026-12-15': { input: 20, output: 10, cacheRead: 1 } } },
  }, { status: 503 }));
  await p.refresh();
  assert.match(p.text(), /统计账号没有查询权限/);
  assert.match(p.text(), /本机 Token 用量30输入20输出10缓存命中率5\.0%/);
  p.setAnswer(() => Response.json({
    error: { code: 'STATS_INDEX_UNAVAILABLE' },
    localActivity: { today: '2026-12-15', days: { '2026-12-15': { input: 20, output: 10, cacheRead: 1 } } },
  }, { status: 503 }));
  await p.refresh();
  assert.match(p.text(), /请联系管理员检查统计索引和读取权限/);
  assert.match(p.text(), /本机 Token 用量30输入20输出10缓存命中率5\.0%/);
  assert.doesNotMatch(p.text(), /完成轮次7/);
});
