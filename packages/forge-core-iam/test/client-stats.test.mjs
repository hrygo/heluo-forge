import assert from 'node:assert/strict';
import test from 'node:test';
import { mountPanel } from './support/client-panel.mjs';

const immediate = () => new Promise(setImmediate);
const fixture = {
  empty: false, overview: { activeDays: 3, messages: 12, sessions: 2 },
  tasks: { completed: 7, turns: 8, cancelled: 1, durationMs: 4700 },
  usage: { tools: 17, skills: 3, experts: 1 }, models: [],
};
const summary = {
  updatedAt: '2026-12-16T16:01:00Z', last7Days: fixture, today: { ...fixture, tasks: { ...fixture.tasks, completed: 1 } },
  last30Days: { ...fixture, empty: true },
};

function find(node, type) {
  if (node?.type === type) return node;
  for (const item of node?.children ?? []) {
    const result = find(item, type);
    if (result) return result;
  }
}

async function mount(t, budget = { total: 50000, used: 17320, remaining: 32680 }, month = '2026-12') {
  let view = { state: 'ready', signedIn: true, sessionBinding: 'login-a' };
  const requests = [];
  const today = month + '-15';
  let answer = () => Response.json({ ...summary, localActivity: { today, totals: { [today]: 1300, [month + '-14']: 1300 } } });
  const panel = await mountPanel((path, options) => {
    if (path === '/api/forge-iam/view') return Promise.resolve(Response.json(view));
    assert.equal(path, '/api/forge-telemetry/me/summary');
    requests.push(options);
    return Promise.resolve(answer(options.signal));
  }, {
    componentId: 'forge-my-stats',
    clientModules: { '@deepseek-ai/dsh-client-ui-primitives': { SegmentedControl: 'segments', Tooltip: 'hint' } },
    ctxExtras: {
      inject(keys, use) { if (keys.includes('forgeStatsPreview')) use(this); },
      forgeStatsPreview: { sample: () => ({
        days: Array.from({ length: 15 }, (_, n) => ({ date: month + '-' + String(n + 1).padStart(2, '0'), input: 10, output: 5 })),
        budget,
      }) },
    },
  });
  t.after(() => { if (!closed) panel.close(); });
  let closed = false;
  return {
    calendar: () => find(panel.render(), 'section').children[1].children[0].children,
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
  assert.match(p.text(), /Token 消耗105/);
  p.period('today');
  assert.match(p.text(), /完成轮次1/);
  assert.doesNotMatch(p.text(), /今天，你|轮对话/);
  assert.match(p.text(), /Token 消耗15/);
  p.period('last30Days');
  assert.match(p.text(), /暂无|还没有收到使用记录/);
  assert.match(p.text(), /¥326.80/);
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
  assert.doesNotMatch(p.text(), /完成轮次|¥326/);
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

test('zero budget, warning, exhausted and unavailable are distinct', async t => {
  for (const [budget, message] of [
    [null, '未设置本月预算'], [{}, '预算暂不可用'], [{ total: 0, used: 0, remaining: 0 }, '预算为零'],
    [{ total: 100, used: 80, remaining: 20 }, '预算即将用完'],
    [{ total: 100, used: 90, remaining: 10 }, '剩余额度较少'],
    [{ total: 100, used: 100, remaining: 0 }, '本月预算已用完'],
  ]) assert.ok((await mount(t, budget)).text().includes(message), message);
});

test('the model table compares call shares and keeps unknown success and response values distinct from zero', async t => {
  const p = await mount(t);
  assert.match(p.text(), /暂无模型调用记录/);
  assert.match(p.text(), /已用34\.6%/);
  const models = [
    { id: 'deepseek-v4-pro', calls: 3, successful: 2, failed: 1, firstResponseMs: 1200 },
    { id: 'other', calls: 1, successful: 0, failed: 0, firstResponseMs: null },
  ];
  p.setAnswer(() => Response.json({ ...summary, last7Days: { ...fixture, models } }));
  await p.refresh();
  assert.match(p.text(), /模型使用调用占比调用次数成功率平均首响/);
  assert.match(p.text(), /DeepSeek V4 Pro75\.0%366\.7%1\.2 秒其他模型25\.0%1——/);
  p.period('today');
  assert.match(p.text(), /暂无模型调用记录/);
  assert.doesNotMatch(p.text(), /DeepSeek V4 Pro/);
  assert.equal(p.requests.length, 2);
});

test('normal client has no personal statistics section or menu entry', async t => {
  const launcher = await mountPanel(async path => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json({ state: 'ready', signedIn: true, sessionBinding: 'a' });
  }, { componentId: 'forge-iam-launcher', componentProps: { wide: true, openSettings() {} } });
  t.after(() => launcher.close());
  find(launcher.render(), 'button').props.onClick({ stopPropagation() {} });
  const menu = launcher.render().children.find(c => c?.type?.name === 'IamLauncherMenu');
  assert.ok(menu);
  assert.doesNotMatch(launcher.text(menu.type(menu.props)), /我的统计/);
});

test('full calendar keeps identical styling for today and past days in every period', async t => {
  for (const [month, count] of [['2024-02', 29], ['2026-02', 28], ['2026-12', 31]]) {
    const p = await mount(t, null, month);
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
    assert.match(p.text(), /Token 消耗105/);
    assert.equal(p.requests.length, 1);
  }
});

test('local activity survives ES failure and never falls back to the sample or zeros on a read error', async t => {
  const p = await mount(t);
  const todayLabel = () => p.calendar().find(c => c.children?.[0]?.props['aria-current'])?.props.label;
  assert.match(todayLabel(), /1,300 Token/);
  p.setAnswer(() => Response.json({
    localActivity: { today: '2026-12-15', totals: { '2026-12-15': 37 } },
  }, { status: 503 }));
  await p.refresh();
  assert.match(todayLabel(), /\n37 Token$/);
  assert.match(p.text(), /概览刷新失败/);
  p.setAnswer(() => Response.json({ ...summary, localActivity: null }));
  await p.refresh();
  assert.match(p.text(), /暂时无法读取本机记录/);
  assert.match(p.text(), /完成轮次7/);
  p.setAnswer(() => Response.json({ ...summary, localActivity: { today: '2026-12-15', totals: {} } }));
  await p.refresh();
  assert.match(todayLabel(), /\n0 Token$/);
  await p.change({ state: 'ready', signedIn: true, sessionBinding: 'login-b' });
  assert.match(p.text(), /账号状态已变化/);
  assert.doesNotMatch(p.text(), /完成轮次7/);
});
