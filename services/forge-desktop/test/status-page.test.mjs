import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

/** The startup and recovery page, run as the shell shows it: one load, then what the shell tells it. */
function renderStatus(params, overrides = {}) {
  const page = readFileSync(new URL('../resources/status.html', import.meta.url), 'utf8');
  const script = /<script>([\s\S]+)<\/script>/u.exec(page)[1];
  const elements = new Map();
  const signals = [];
  const element = () => {
    const listeners = new Map();
    const classes = new Set();
    return {
      hidden: false, disabled: false, src: '', textContent: '', style: {}, dataset: {}, children: [],
      attributes: new Map(),
      classes,
      classList: {
        toggle(name, force) {
          if (force === undefined) {
            if (classes.has(name)) classes.delete(name); else classes.add(name);
          } else if (force) {
            classes.add(name);
          } else {
            classes.delete(name);
          }
        },
      },
      setAttribute(name, value) { this.attributes.set(name, value); },
      removeAttribute(name) { this.attributes.delete(name); },
      addEventListener(type, listener) { listeners.set(type, listener); },
      click() { listeners.get('click')?.({}); },
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
      select() {},
      set innerHTML(_) { assert.fail('The page renders as text'); },
    };
  };
  for (const [, id, attributes] of page.matchAll(/ id="([\w-]+)"([^>]*)>/gu)) {
    elements.set(id, Object.assign(element(), { hidden: /\bhidden\b/u.test(attributes) }));
  }
  const search = `?${new URLSearchParams(params)}`;
  const location = {
    pathname: '/brand/status.html',
    search,
    _hash: '',
    get hash() { return this._hash; },
    set hash(hash) { this._hash = hash; signals.push(hash); },
  };
  const document = {
    activeElement: null,
    getElementById: (id) => elements.get(id),
    querySelectorAll: () => [],
    createElement: element,
  };
  const window = { ...(overrides.window ?? {}) };
  runInNewContext(script, {
    document,
    location,
    history: { replaceState() {} },
    URL,
    URLSearchParams,
    window,
    setTimeout: overrides.setTimeout ?? setTimeout,
    clearTimeout: overrides.clearTimeout ?? clearTimeout,
  });
  return { elements, signals, window };
}

const required = (params) => renderStatus({ state: 'failed', code: 'UPDATE_REQUIRED', updateVersion: '0.3.0', ...params });

test('a required update being downloaded says where it is, told in place, and offers nothing to act on until it is', () => {
  const { elements, window, signals } = required({ updatePhase: 'downloading' });
  const progress = elements.get('update-progress');
  const track = elements.get('update-track');
  assert.equal(elements.get('title').textContent, '正在下载更新 v0.3.0');
  assert.equal(elements.get('detail').textContent, '下载完成后将自动继续，请保持网络连接。');
  assert.equal(progress.hidden, false);
  assert.equal(elements.get('update-progress-detail').textContent, '正在连接更新源…');
  assert.equal(elements.get('retry-btn').hidden, true);
  assert.equal(elements.get('locate-update').hidden, true);
  elements.get('retry-btn').click();
  assert.deepEqual(signals, []);

  window.__heluoSetProgress({ percent: 45.4, transferredBytes: 61_030_400, totalBytes: 135_266_304, bytesPerSecond: 12_884_901.9 });
  assert.equal(elements.get('update-progress-detail').textContent, '已下载 45% · 58.2 MB / 129.0 MB · 12.3 MB/s');
  assert.equal(elements.get('update-fill').style.width, '45.4%');
  assert.equal(track.attributes.get('aria-valuenow'), '45.4');
  assert.equal(track.attributes.get('aria-valuetext'), '已下载 45% · 58.2 MB / 129.0 MB · 12.3 MB/s');
  assert.equal(progress.attributes.has('indeterminate'), false);
  assert.equal(elements.get('title').textContent, '正在下载更新 v0.3.0', 'a report moves nothing else on the page');

  // A download whose length is not known moves a bar that claims no distance.
  window.__heluoSetProgress({ percent: null, transferredBytes: 300_000, totalBytes: null, bytesPerSecond: 0 });
  assert.equal(elements.get('update-progress-detail').textContent, '已下载 293 KB');
  assert.equal(progress.attributes.has('indeterminate'), true);
  assert.equal(elements.get('update-fill').style.width, '');
  assert.equal(track.attributes.has('aria-valuenow'), false);

  assert.equal(required({ updatePhase: 'downloading', updateVersion: '' }).elements.get('title').textContent, '正在下载更新');
});

test('a status page shows a report only while its download is under way, within reach, and never as anything but numbers', () => {
  const shown = required({ updatePhase: 'downloading' });
  const detail = shown.elements.get('update-progress-detail');
  const report = shown.window.__heluoSetProgress;
  for (const meaningless of [null, undefined, '50', 7, {}, { percent: '45' }]) report(meaningless);
  assert.equal(detail.textContent, '正在连接更新源…');
  report({ percent: 140, transferredBytes: -5, totalBytes: 2 * 1024 ** 3, bytesPerSecond: 5 * 1024 ** 3 });
  assert.equal(detail.textContent, '已下载 100% · 0 KB / 2.00 GB · 5.00 GB/s');
  assert.equal(shown.elements.get('update-fill').style.width, '100%');

  // Once it is downloaded the page has an action again, and nothing more to hear of the download.
  const ready = required({ updatePhase: 'ready', updatePrimary: 'exit', action: 'apply-update' });
  assert.equal(ready.elements.get('update-progress').hidden, true);
  ready.elements.get('retry-btn').click();
  assert.deepEqual(ready.signals, ['#heluo-exit-update']);
  const before = ready.elements.get('title').textContent;
  ready.window.__heluoSetProgress({ percent: 50, transferredBytes: 1, totalBytes: 2, bytesPerSecond: 3 });
  assert.equal(ready.elements.get('update-fill').style.width, undefined, 'the bar of a page that is not downloading stays untouched');
  assert.equal(ready.elements.get('title').textContent, before);
  for (const [state, updatePhase] of [['starting', 'downloading'], ['failed', 'download-error']]) {
    const other = renderStatus({ state, code: 'UPDATE_REQUIRED', updateVersion: '0.3.0', updatePhase });
    assert.equal(other.elements.get('update-progress').hidden, true, `${state}/${updatePhase}`);
  }
});

test('initializing state shows active shimmer, hint, and safe closed setup stages', () => {
  const init = renderStatus({ state: 'initializing', step: '1' });
  assert.equal(init.elements.get('shimmer').hidden, false);
  assert.equal(init.elements.get('setup-hint').hidden, false);
  assert.match(init.elements.get('setup-hint').textContent, /首次准备仅需一次/u);

  const expected = [
    ['verify-assets', /校验安装包/u],
    ['host', /本地运行环境/u],
    ['network', /企业网络环境/u],
    ['install', /装配企业底座与小原插件/u],
    ['verify', /核验安全配置/u],
    ['provision', /企业认证服务/u],
    ['workspace', /启动本地工作台/u],
  ];
  for (const [stage, pattern] of expected) {
    init.window.__heluoSetSetupStage(stage);
    assert.match(init.elements.get('detail').textContent, pattern);
  }
  const stable = init.elements.get('detail').textContent;
  for (const ignored of ['unknown-stage', null, 123, '<script>']) {
    init.window.__heluoSetSetupStage(ignored);
    assert.equal(init.elements.get('detail').textContent, stable);
  }

  const daily = renderStatus({ state: 'starting' });
  daily.window.__heluoSetSetupStage('install');
  assert.equal(daily.elements.get('setup-hint').hidden, true);
});

test('waiting-iam and NETWORK_ZONE_UNDETERMINED present plain-language recovery guidance', () => {
  const waiting = renderStatus({ state: 'waiting-iam', action: 'retry-setup', code: 'IAM_DISCOVERY_FAILED', diagnose: '1' });
  assert.equal(waiting.elements.get('shimmer').hidden, true);
  assert.equal(waiting.elements.get('title').textContent, '安装完成，等待企业网络');
  assert.match(waiting.elements.get('detail').textContent, /自动检测并继续/u);
  assert.equal(waiting.elements.get('retry-btn').hidden, false);

  const net = renderStatus({ state: 'failed', action: 'select-network-zone', installer: 'NETWORK_ZONE_UNDETERMINED' });
  assert.equal(net.elements.get('zone-office-btn').hidden, false);
  assert.equal(net.elements.get('zone-dev-btn').hidden, false);
  assert.match(net.elements.get('detail').textContent, /办公 Wi-Fi 请选「我在办公网」.*研发测试环境请选「我在开发测试网」/u);
});

test('initializing wait game opts in after 8s, emits active/idle signals, hands off on workspace ready, and aborts silently', () => {
  const timers = [];
  const cleared = new Set();
  const fakeSetTimeout = (fn, ms) => {
    const id = timers.length + 1;
    timers.push({ id, fn, ms });
    return { id, unref() {} };
  };
  const fakeClearTimeout = (handle) => {
    if (handle && typeof handle === 'object') cleared.add(handle.id);
    else cleared.add(handle);
  };
  const fireTimer = (ms) => {
    const entry = timers.find((t) => t.ms === ms && !cleared.has(t.id));
    assert.ok(entry, `expected active timer for ${ms}ms`);
    cleared.add(entry.id);
    entry.fn();
  };

  const page = renderStatus({ state: 'initializing', step: '1' }, { setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
  assert.equal(page.elements.get('game-invite').hidden, true);
  assert.equal(page.elements.get('game-stage').hidden, true);
  assert.equal(page.elements.get('ready-banner').hidden, true);

  fireTimer(8_000);
  assert.equal(page.elements.get('game-invite').hidden, false);

  page.elements.get('open-game-btn').click();
  assert.equal(page.elements.get('game-invite').hidden, true);
  assert.equal(page.elements.get('game-stage').hidden, false);
  assert.equal(page.elements.get('status-card').classes.has('is-playing'), true);
  assert.deepEqual(page.signals, ['#heluo-game-active']);

  page.elements.get('close-game-btn').click();
  assert.equal(page.elements.get('game-stage').hidden, true);
  assert.equal(page.elements.get('game-invite').hidden, false);
  assert.deepEqual(page.signals, ['#heluo-game-active', '#heluo-game-idle']);

  // Re-open and transition to ready-handoff.
  page.elements.get('open-game-btn').click();
  page.window.__heluoSetWorkspaceReady();
  assert.equal(page.elements.get('title').textContent, '小原 Work 已就绪');
  assert.equal(page.elements.get('shimmer').hidden, true);
  assert.equal(page.elements.get('ready-banner').hidden, false);
  assert.equal(page.elements.get('hud-ready').hidden, false);

  page.elements.get('enter-workspace-btn').click();
  assert.equal(page.elements.get('game-stage').hidden, true);
  assert.equal(page.signals.at(-1), '#heluo-enter-workspace');

  // Abort clears UI silently without emitting #heluo-game-idle.
  const abortPage = renderStatus({ state: 'initializing', step: '1' }, { setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
  abortPage.elements.get('open-game-btn').click();
  const beforeAbort = abortPage.signals.length;
  abortPage.window.__heluoAbortGame();
  assert.equal(abortPage.elements.get('game-stage').hidden, true);
  assert.equal(abortPage.elements.get('game-invite').hidden, true);
  assert.equal(abortPage.signals.length, beforeAbort);
});

test('wait game respects game=0 kill-switch, prefers-reduced-motion, and stays hidden outside initializing', () => {
  const timers = [];
  const fakeSetTimeout = (fn, ms) => {
    const id = timers.length + 1;
    timers.push({ id, fn, ms });
    return { id, unref() {} };
  };

  const disabled = renderStatus({ state: 'initializing', step: '1', game: '0' }, { setTimeout: fakeSetTimeout, clearTimeout() {} });
  assert.equal(timers.some((t) => t.ms === 8_000), false, 'game=0 schedules no invite timer');
  disabled.elements.get('open-game-btn').click();
  assert.equal(disabled.elements.get('game-stage').hidden, true);
  assert.deepEqual(disabled.signals, []);

  timers.length = 0;
  const reduced = renderStatus(
    { state: 'initializing', step: '1' },
    { setTimeout: fakeSetTimeout, clearTimeout() {}, window: { matchMedia: () => ({ matches: true }) } },
  );
  assert.equal(timers.some((t) => t.ms === 8_000), false, 'prefers-reduced-motion schedules no invite timer');
  reduced.elements.get('open-game-btn').click();
  assert.equal(reduced.elements.get('game-stage').hidden, true);
  assert.deepEqual(reduced.signals, []);

  for (const state of ['starting', 'finishing-setup', 'failed', 'waiting-iam']) {
    const other = renderStatus({ state });
    assert.equal(other.elements.get('game-invite').hidden, true, `${state} keeps invite hidden`);
    assert.equal(other.elements.get('game-stage').hidden, true, `${state} keeps stage hidden`);
    other.window.__heluoSetWorkspaceReady();
    other.window.__heluoAbortGame();
    assert.deepEqual(other.signals, []);
  }
});
