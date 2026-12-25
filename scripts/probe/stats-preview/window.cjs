// Runs only against the fresh loopback profile started by the ES probe.
const { app, BrowserWindow, nativeTheme } = require('electron');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { writeFileSync } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');

async function start() {
  const [{ launch, issuer, smoke, screenshots }] = await once(process, 'message');
  await app.whenReady();
  const origin = new URL(launch).origin;
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const window = new BrowserWindow({ width: 1080, height: 920, show: !smoke,
    webPreferences: { partition: 'stats-preview', backgroundThrottling: !smoke } });
  const web = window.webContents;
  const session = web.session;
  let queries = 0;
  session.webRequest.onBeforeRequest({ urls: [origin + '/api/forge-telemetry/*'] }, (_, next) => {
    queries++;
    next({});
  });
  const boot = await session.fetch(launch);
  await boot.body?.cancel();
  const signIn = await session.fetch(origin + '/api/forge-iam/sign-in', {
    method: 'POST', headers: { 'x-forge-iam-request': '1', 'x-forge-iam-desktop': '1', 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(signIn.status, 200);
  const { authorizationUrl } = await signIn.json();
  assert.equal(new URL(authorizationUrl).origin, issuer);
  const callback = await fetch(authorizationUrl);
  assert.equal(callback.status, 200);
  await callback.body?.cancel();
  // Keep the mandatory credential step inside the same synthetic session.
  const saved = await session.fetch(origin + '/api/forge-iam/credential', {
    method: 'PUT', headers: { 'x-forge-iam-request': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ key: require('node:crypto').randomUUID(), baseURL: issuer + '/v1' }),
  });
  assert.equal(saved.status, 200);
  await saved.body?.cancel();
  await window.loadURL(origin);
  const run = script => web.executeJavaScript(script);
  async function until(condition) {
    for (let step = 0; step < 100; step++) {
      if (await run(condition)) return;
      await delay(100);
    }
    throw new Error('Preview missing ' + condition);
  }
  const click = async selector => {
    const element = 'document.querySelector(' + JSON.stringify(selector) + ')';
    await until('!!' + element);
    await run(element + '.click()');
  };
  await until("!!document.querySelector('.fiam-launcher-btn[aria-haspopup]')");
  const finish = "[...document.querySelectorAll('button')].find(b => ['稍后设置', '完成'].includes(b.textContent))";
  await until('!!' + finish);
  await run(finish + '.click()');

  await click('.fiam-launcher-btn');
  const menu = "[...document.querySelectorAll('.fiam-launcher-menu-item')].find(b=>b.textContent==='使用统计')";
  await until('!!' + menu);
  assert.equal(queries, 0);
  await run(menu + '.click()');
  await until("!!document.querySelector('.fiam-stat-heading time')");
  assert.equal(queries, 1);
  assert.equal(await run("document.querySelector('.fiam-stat-heading h2').textContent"), '使用统计');
  assert.doesNotMatch(await run("document.querySelector('.fiam-stats').innerText"), /Token 消耗|预算|输入占比|示例/);
  const usage = () => run("[...document.querySelectorAll('.fiam-stat-tokens dd')].map(el => el.textContent)");
  assert.deepEqual(await usage(), ['0', '0', '0', '—']);
  if (!smoke) return;
  const capture = async name => {
    await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    await delay(300);
    const fits = await run("(() => { const root = document.querySelector('.fiam-stats'); return root.scrollWidth <= root.clientWidth; })()");
    assert.ok(fits, 'statistics should fit the settings column');
    if (screenshots) writeFileSync(join(screenshots, name + '.png'), (await web.capturePage()).toPNG());
  };
  const layout = await run(`(() => {
    const [overview, chart] = document.querySelectorAll('.fiam-stat-glance section');
    const grid = chart.querySelector('.fiam-stat-grid');
    const cells = grid.querySelectorAll('.fiam-stat-day');
    const today = grid.querySelector('[aria-current]').getAttribute('aria-label').match(/[0-9]+/g).slice(0, 3).map(Number);
    const count = (Date.UTC(today[0], today[1], 1) - Date.UTC(today[0], today[1] - 3, 1)) / 86400000;
    const dates = [...grid.querySelectorAll('button')];
    const title = document.querySelector('.fiam-stat-heading h2').getBoundingClientRect();
    const updated = document.querySelector('.fiam-stat-heading time').getBoundingClientRect();
    const { height, left } = grid.getBoundingClientRect();
    const rows = [...overview.querySelectorAll('dd')].map(el => el.getBoundingClientRect());
    const toolsSize = getComputedStyle(document.querySelector('.fiam-stat-details section:last-child dd')).fontSize;
    return { height, beside: overview.getBoundingClientRect().right < left,
      sameSize: [...overview.querySelectorAll('dd')].every(el => getComputedStyle(el).fontSize === toolsSize),
      aligned: chart.offsetTop === overview.offsetTop && rows.length === 4 && rows.every((row, i) =>
        Math.abs(row.right - rows[0].right) < 1 && (!i || rows[i - 1].bottom < row.top)),
      complete: cells.length % 7 === 0 && dates.length === count && dates.every(day =>
        day.dataset.level === '0' && day.getAttribute('aria-label').endsWith('\\n0 Token')),
      timestamp: updated.left > title.right && updated.top < title.bottom, summary: Boolean(overview.querySelector('p')) };
  })()`);
  assert.ok(layout.complete, 'full weeks through the last day of the month');
  assert.ok(await run("document.querySelector('.fiam-stat-details').textContent.includes('team/推理-32B:chat')"));
  assert.deepEqual(await run("[...document.querySelectorAll('.fiam-stat-models tr > :last-child')].map(el => el.textContent)"),
    ['平均输出速度', '33.3 tok/s', '—']);
  assert.ok(layout.beside && layout.height <= 145, 'compact calendar should sit to the right of the overview');
  assert.ok(layout.aligned, 'overview should align with the calendar and list four right-aligned values');
  assert.ok(layout.sameSize, 'overview and tools should use the same number size');
  assert.ok(layout.timestamp && !layout.summary, 'timestamp beside title, metrics without summary');
  const checkOverview = async (values) => {
    await until("document.querySelector('.fiam-stat-glance dd')?.textContent === " + JSON.stringify(values[0]));
    assert.deepEqual(await run("[...document.querySelectorAll('.fiam-stat-glance dt')].map(el => el.textContent)"),
      ['新建会话', '发送消息', '处理总时长', '技能数']);
    assert.deepEqual(await run("[...document.querySelectorAll('.fiam-stat-glance dd')].map(el => el.textContent)"), values);
    assert.equal(await run("document.querySelector('.fiam-stat-glance section:first-child [title]') === null"), true);
  };
  await checkOverview(['21', '126', '33 分 36 秒', '6']);
  for (const mode of ['light', 'dark']) {
    nativeTheme.themeSource = mode;
    await until("matchMedia('(prefers-color-scheme: " + mode + ")').matches");
    await capture(mode);
  }
  await click('#fiam-period-today');
  await checkOverview(['3', '18', '4 分 48 秒', '2']);
  assert.ok(await run(`(() => {
    const current = document.querySelector('.fiam-stat-day[aria-current]');
    const style = getComputedStyle(current);
    return style.outlineStyle === 'none' && style.boxShadow === 'none';
  })()`), 'today should not be singled out');
  await click('.fiam-stat-day[aria-current]');
  await until("!!document.querySelector('[role=tooltip]')");
  assert.match(await run("document.querySelector('[role=tooltip]').textContent"), /日\s*0 Token$/u);
  await capture('day');
  await click('.fiam-stat-day[aria-current]');
  await until("!document.querySelector('[role=tooltip]')");
  await click('#fiam-period-last30Days');
  await checkOverview(['90', '540', '2 小时 24 分', '6']);
  await run("document.querySelector('.fiam-stat-details').scrollIntoView({ block: 'end' })");
  await capture('report');
  assert.equal(queries, 1);
  const recordedEvent = once(process, 'message', { signal: AbortSignal.timeout(10000) });
  process.send({ type: 'stats-probe-turn' });
  assert.equal((await recordedEvent)[0].type, 'stats-probe-recorded');
  await click('.fiam-stat-refresh');
  await until("document.querySelector('.fiam-stat-refresh')?.disabled === false");
  const recorded = "document.querySelector('.fiam-stat-day[aria-current]')?.getAttribute('aria-label').endsWith('1.03亿 Token')";
  await until(recorded);
  const expectedUsage = ['1.03亿', '1亿', '300万', '20.0%'];
  assert.deepEqual(await usage(), expectedUsage);
  assert.equal(await run("!!document.querySelector('.fiam-stat-tokens :is(button, [title])')"), false);
  await click('.fiam-stat-day[aria-current]');
  await until("document.querySelector('[role=tooltip]')?.textContent.endsWith('1.03亿 Token')");
  await capture('activity');
  await click('.fiam-stat-day[aria-current]');
  await until("!document.querySelector('[role=tooltip]')");
  assert.equal(queries, 2);
  const section = label => "[...document.querySelectorAll('button')].find(b=>b.textContent===" + JSON.stringify(label) + ")";
  await run(section('企业账号') + '.click()');
  await until("!document.querySelector('.fiam-stats')");
  assert.equal(queries, 2);
  await run(section('使用统计') + '.click()');
  await until("!!document.querySelector('.fiam-stat-heading time')");
  await until(recorded);
  assert.deepEqual(await usage(), expectedUsage);
  assert.equal(queries, 3);
  window.setSize(960, 640);
  await capture('compact');
  // Exercise the component's stacked layout independently of the host's minimum window size.
  await run("document.querySelector('.fiam-stats').style.maxWidth = '380px'");
  await capture('narrow');
  assert.ok(await run(`(() => {
    const [overview, chart] = document.querySelectorAll('.fiam-stat-glance section');
    return overview.getBoundingClientRect().bottom < chart.getBoundingClientRect().top;
  })()`), 'a narrow container should stack the calendar below the overview');
  await run("document.querySelector('.fiam-stat-models').scrollIntoView({ block: 'center' })");
  await capture('narrow-models');
  assert.ok(await run("document.querySelector('.fiam-stat-models table').scrollWidth <= document.querySelector('.fiam-stat-models').clientWidth"));
  assert.equal(queries, 3);
  console.log('Desktop stats: 1 query per entry, 0 on date/period changes, 1 on refresh');
  app.exit(0);
}
process.once('disconnect', () => app.exit(1));
start().catch(error => { console.error(error.message); app.exit(1); });
