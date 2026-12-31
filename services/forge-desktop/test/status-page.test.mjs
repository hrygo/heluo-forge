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
      addEventListener(type, listener) {
        const list = listeners.get(type) ?? [];
        list.push(listener);
        listeners.set(type, list);
      },
      dispatch(type, event = {}) {
        for (const fn of listeners.get(type) ?? []) fn(event);
      },
      click() {
        for (const fn of listeners.get('click') ?? []) fn({});
      },
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
      select() {},
      set innerHTML(_) { assert.fail('The page renders as text'); },
    };
  };
  for (const [, id, attributes] of page.matchAll(/ id="([\w-]+)"([^>]*)>/gu)) {
    elements.set(id, Object.assign(element(), { hidden: /\bhidden\b/u.test(attributes) }));
  }
  if (overrides.canvasContext && elements.has('game-canvas')) {
    elements.get('game-canvas').getContext = () => overrides.canvasContext;
  }
  const search = `?${new URLSearchParams(params)}`;
  const location = {
    pathname: '/brand/status.html',
    search,
    _hash: '',
    get hash() { return this._hash; },
    set hash(hash) {
      if (this._hash === hash) return;
      this._hash = hash;
      signals.push(hash);
    },
  };
  const document = {
    activeElement: null,
    documentElement: {},
    getElementById: (id) => elements.get(id),
    querySelectorAll: () => [],
    createElement: element,
  };
  const window = { ...(overrides.window ?? {}) };
  const context = {
    document,
    location,
    history: {
      replaceState(_state, _title, url) {
        if (typeof url === 'string' && !url.includes('#')) location._hash = '';
      },
    },
    URL,
    URLSearchParams,
    window,
    setTimeout: overrides.setTimeout ?? setTimeout,
    clearTimeout: overrides.clearTimeout ?? clearTimeout,
  };
  if (overrides.requestAnimationFrame) context.requestAnimationFrame = overrides.requestAnimationFrame;
  if (overrides.cancelAnimationFrame) context.cancelAnimationFrame = overrides.cancelAnimationFrame;
  if (overrides.getComputedStyle) context.getComputedStyle = overrides.getComputedStyle;
  if (overrides.Math) context.Math = overrides.Math;
  runInNewContext(script, context);
  return { elements, signals, window, document };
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

test('initializing wait game is immediately ready on open, activates on interaction, hands off on workspace ready, and aborts silently', () => {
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

  const page = renderStatus({ state: 'initializing', step: '1' }, { setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
  assert.equal(page.elements.get('game-stage').hidden, false, 'game stage is visible immediately on open');
  assert.equal(page.elements.get('game-invite').hidden, true);
  assert.equal(page.elements.get('ready-banner').hidden, true);
  assert.equal(page.elements.get('status-card').classes.has('is-playing'), true);
  assert.equal(timers.some((t) => t.ms === 8_000), false, 'no 8s delay timer is scheduled');
  assert.deepEqual(page.signals, [], 'standby stage does not defer workspace handoff before user plays');

  // First canvas tap activates the game immediately.
  page.elements.get('game-canvas').dispatch('pointerdown');
  assert.deepEqual(page.signals, ['#heluo-game-active']);

  page.elements.get('close-game-btn').click();
  assert.equal(page.elements.get('game-stage').hidden, true);
  assert.equal(page.elements.get('game-invite').hidden, false);
  assert.deepEqual(page.signals, ['#heluo-game-active', '#heluo-game-idle']);

  // Re-open and transition to ready-handoff (banner stays hidden during active play to avoid layout shift; HUD ready button shows).
  page.elements.get('open-game-btn').click();
  assert.equal(page.window.__heluoSetWorkspaceReady(), true);
  assert.equal(page.elements.get('title').textContent, '小原 Work 已就绪');
  assert.equal(page.elements.get('shimmer').hidden, true);
  assert.equal(page.elements.get('ready-banner').hidden, true);
  assert.equal(page.elements.get('hud-ready').hidden, false);

  page.elements.get('enter-workspace-btn').click();
  assert.equal(page.elements.get('game-stage').hidden, true);
  assert.equal(page.signals.at(-1), '#heluo-enter-workspace');

  // Untouched standby stage hands off immediately when workspace becomes ready.
  const untouched = renderStatus({ state: 'initializing', step: '1' }, { setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
  untouched.window.__heluoSetWorkspaceReady();
  assert.equal(untouched.elements.get('game-stage').hidden, true);
  assert.deepEqual(untouched.signals, ['#heluo-enter-workspace']);

  // Abort clears UI silently without emitting #heluo-game-idle.
  const abortPage = renderStatus({ state: 'initializing', step: '1' }, { setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
  abortPage.elements.get('game-canvas').dispatch('pointerdown');
  const beforeAbort = abortPage.signals.length;
  abortPage.window.__heluoAbortGame();
  assert.equal(abortPage.elements.get('game-stage').hidden, true);
  assert.equal(abortPage.elements.get('game-invite').hidden, true);
  assert.equal(abortPage.signals.length, beforeAbort);
});

function gameCanvasContext(overrides = {}) {
  return {
    setTransform() {}, fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {},
    quadraticCurveTo() {}, closePath() {}, stroke() {}, arc() {}, fill() {},
    ...overrides,
  };
}

for (const state of ['initializing', 'starting']) {
  test(`wait game shows a static, playable standby with reduced motion during ${state}`, () => {
    const listeners = new Map();
    let draws = 0;
    let frame = null;
    const matchMedia = (q) => ({ matches: q === '(prefers-reduced-motion: reduce)' });
    const page = renderStatus({ state }, {
      window: {
        matchMedia,
        addEventListener(type, fn) { listeners.set(type, fn); },
      },
      canvasContext: gameCanvasContext({ fillRect() { draws += 1; } }),
      requestAnimationFrame(cb) { frame = cb; return 1; },
      cancelAnimationFrame() { frame = null; },
    });
    assert.equal(page.elements.get('game-stage').hidden, false);
    assert.equal(page.elements.get('game-invite').hidden, true);
    assert.ok(draws > 0, 'draws the standby frame');
    assert.equal(frame, null, 'no animation loop before user input');
    assert.deepEqual(page.signals, [], 'standby does not delay workspace entry');

    const untouched = renderStatus({ state }, { window: { matchMedia } });
    untouched.window.__heluoSetWorkspaceReady();
    assert.deepEqual(untouched.signals, ['#heluo-enter-workspace']);

    if (state === 'initializing') page.elements.get('game-canvas').dispatch('pointerdown');
    else listeners.get('keydown')({ code: 'Space' });
    assert.equal(typeof frame, 'function');
    assert.deepEqual(page.signals, ['#heluo-game-active']);
    const standbyDraws = draws;
    frame(100);
    assert.ok(draws > standbyDraws, 'the game renders after user input');
    page.elements.get('close-game-btn').click();
    assert.equal(frame, null);
    assert.equal(page.elements.get('game-invite').hidden, false);
    page.elements.get('open-game-btn').click();
    assert.deepEqual(page.signals, ['#heluo-game-active', '#heluo-game-idle', '#heluo-game-active']);
  });
}

test('wait game respects game=0 kill-switch, allows starting, and stays hidden in non-wait states', () => {
  const disabled = renderStatus({ state: 'initializing', step: '1', game: '0' });
  assert.equal(disabled.elements.get('game-stage').hidden, true, 'game=0 keeps stage hidden');
  assert.equal(disabled.elements.get('game-invite').hidden, true, 'game=0 keeps invite hidden');
  disabled.elements.get('game-canvas').dispatch('pointerdown');
  disabled.elements.get('open-game-btn').click();
  assert.equal(disabled.elements.get('game-stage').hidden, true);
  assert.deepEqual(disabled.signals, []);

  // Reinstall / normal startup (state=starting) also renders the standby game immediately.
  const starting = renderStatus({ state: 'starting' });
  assert.equal(starting.elements.get('game-stage').hidden, false, 'starting shows standby stage immediately');
  assert.equal(starting.elements.get('game-invite').hidden, true);
  assert.deepEqual(starting.signals, [], 'starting standby does not defer workspace handoff');
  starting.elements.get('game-canvas').dispatch('pointerdown');
  assert.deepEqual(starting.signals, ['#heluo-game-active']);
  assert.equal(starting.window.__heluoSetWorkspaceReady(), true);
  assert.equal(starting.elements.get('detail').hidden, false);
  assert.equal(starting.elements.get('ready-banner').hidden, true);
  assert.equal(starting.elements.get('hud-ready').hidden, false);

  for (const state of ['finishing-setup', 'failed', 'waiting-iam']) {
    const other = renderStatus({ state });
    assert.equal(other.elements.get('game-invite').hidden, true, `${state} keeps invite hidden`);
    assert.equal(other.elements.get('game-stage').hidden, true, `${state} keeps stage hidden`);
    other.window.__heluoSetWorkspaceReady();
    other.window.__heluoAbortGame();
    assert.deepEqual(other.signals, []);
  }
});

test('wait game preserves Space on focused buttons, scales Retina canvas backing store, and redraws standby on theme change', () => {
  const windowListeners = new Map();
  let themeChangeListener = null;
  let drawCalls = 0;
  let lastTransform = null;
  const fakeCtx = gameCanvasContext({
    setTransform(...args) { lastTransform = args; },
    fillRect() { drawCalls += 1; },
  });

  const page = renderStatus(
    { state: 'initializing', step: '1' },
    {
      canvasContext: fakeCtx,
      window: {
        devicePixelRatio: 2,
        addEventListener(type, fn) { windowListeners.set(type, fn); },
        matchMedia(q) {
          if (q === '(prefers-color-scheme: dark)') {
            return {
              matches: false,
              addEventListener(type, fn) { if (type === 'change') themeChangeListener = fn; },
            };
          }
          return { matches: false };
        },
      },
    },
  );

  const canvas = page.elements.get('game-canvas');
  assert.ok(typeof themeChangeListener === 'function', 'subscribes to prefers-color-scheme changes');
  themeChangeListener();
  assert.equal(canvas.width, 960, 'scales canvas width by 2x DPR');
  assert.equal(canvas.height, 280, 'scales canvas height by 2x DPR');
  assert.deepEqual(lastTransform, [2, 0, 0, 2, 0, 0], 'applies DPR transform for logical 480x140 coords');
  assert.ok(drawCalls > 0, 'redraws standby frame on theme change');

  // Space / ArrowUp on focused interactive elements and modifier/repeat chords are NOT hijacked.
  let prevented = false;
  for (const chord of [
    { code: 'Space', target: { tagName: 'BUTTON' } },
    { code: 'ArrowUp', target: { tagName: 'SUMMARY' } },
    { code: 'Space', ctrlKey: true, target: { tagName: 'BODY' } },
    { code: 'Space', metaKey: true, target: { tagName: 'BODY' } },
    { code: 'Space', altKey: true, target: { tagName: 'BODY' } },
    { code: 'Space', repeat: true, target: { tagName: 'BODY' } },
  ]) {
    windowListeners.get('keydown')({ ...chord, preventDefault() { prevented = true; } });
  }
  page.elements.get('game-canvas').dispatch('pointerdown', { button: 2 });
  assert.equal(prevented, false, 'does not preventDefault Space/ArrowUp on interactive controls or modifier chords');
  assert.deepEqual(page.signals, [], 'does not activate game on interactive controls, modifier chords, or right-click');

  // Space outside interactive controls activates the game immediately.
  windowListeners.get('keydown')({
    code: 'Space',
    target: { tagName: 'BODY' },
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.deepEqual(page.signals, ['#heluo-game-active']);
});

test('wait game couples with setup stage milestones, archive-rebuild detail, standby badge, and ready portal toast', () => {
  const timers = [];
  const fakeSetTimeout = (fn, ms) => {
    const id = timers.length + 1;
    timers.push({ id, fn, ms });
    return { id, unref() {} };
  };

  const page = renderStatus({ state: 'initializing', step: '1' }, { setTimeout: fakeSetTimeout, clearTimeout() {} });
  // Standby toast carries breathing-prompt class and inviting label.
  assert.equal(page.elements.get('game-toast').classes.has('is-standby'), true);
  assert.match(page.elements.get('game-toast').textContent, /边等边玩/u);
  assert.match(page.elements.get('hud-score').textContent, /🛡 得分 0/u);

  // archive-rebuild updates detail text cleanly.
  page.window.__heluoSetSetupStage('archive-rebuild');
  assert.match(page.elements.get('detail').textContent, /归档旧版本环境/u);

  // Start playing and advance a setup stage -> awards +20 milestone bonus and shows milestone toast.
  page.elements.get('game-canvas').dispatch('pointerdown');
  assert.equal(page.elements.get('game-toast').classes.has('is-standby'), false);
  page.window.__heluoSetSetupStage('verify');
  assert.match(page.elements.get('hud-score').textContent, /得分 20/u);
  assert.match(page.elements.get('game-toast').textContent, /正在核验安全配置.*奖励 \+20 星能/u);

  // Duplicate or out-of-order earlier stage callbacks do not double-award bonus.
  page.window.__heluoSetSetupStage('verify');
  page.window.__heluoSetSetupStage('host');
  assert.match(page.elements.get('hud-score').textContent, /得分 20/u);

  // Workspace ready during active play spawns portal prompt and ignores late stages.
  assert.equal(page.window.__heluoSetWorkspaceReady(), true);
  assert.match(page.elements.get('game-toast').textContent, /传送门/u);
  page.window.__heluoSetSetupStage('workspace');
  assert.match(page.elements.get('game-toast').textContent, /传送门/u);

  // Closing the game after workspaceReady immediately enters the workspace instead of stranding on status page.
  page.elements.get('close-game-btn').click();
  assert.equal(page.signals.at(-1), '#heluo-enter-workspace');
});

test('wait game loop verifies shield absorption, round-end rAF stop, portal entry input lock, and workspace handoff', () => {
  const timers = [];
  const fakeSetTimeout = (fn, ms) => {
    const entry = { id: timers.length + 1, fn, ms, cleared: false };
    timers.push(entry);
    return { id: entry.id, unref() {} };
  };
  const fakeClearTimeout = (handle) => {
    const id = typeof handle === 'object' ? handle?.id : handle;
    const entry = timers.find((t) => t.id === id);
    if (entry) entry.cleared = true;
  };
  let nextRaf = null;
  let rafCount = 0;
  const deterministicMath = Object.create(Math);
  deterministicMath.random = () => 0;

  const page = renderStatus(
    { state: 'initializing', step: '1' },
    {
      canvasContext: gameCanvasContext(),
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      requestAnimationFrame: (cb) => { rafCount += 1; nextRaf = cb; return rafCount; },
      cancelAnimationFrame: () => { nextRaf = null; },
      Math: deterministicMath,
    },
  );

  // Start playing; first obstacle spawns at t=1.15s and hits the grounded player around t~3.9s.
  page.elements.get('game-canvas').dispatch('pointerdown', { button: 0 });
  assert.deepEqual(page.signals, ['#heluo-game-active']);
  let now = 1000;
  const stepFrames = (count) => {
    for (let i = 0; i < count && nextRaf; i += 1) {
      const cb = nextRaf;
      nextRaf = null;
      now += 40;
      cb(now);
    }
  };

  // Step until first shield absorption occurs (player stays grounded).
  let shieldAbsorbed = false;
  for (let i = 0; i < 160 && nextRaf; i += 1) {
    stepFrames(1);
    if (page.elements.get('game-toast').textContent.includes('星盾抵挡一次碰撞')) {
      shieldAbsorbed = true;
      break;
    }
  }
  assert.equal(shieldAbsorbed, true, 'first obstacle collision is absorbed by shield');
  assert.equal(page.elements.get('hud-score').textContent.includes('🛡'), false, 'HUD removes shield badge after absorption');

  // Continue grounded until second obstacle ends the round and stops the rAF loop.
  let roundEndedSeen = false;
  for (let i = 0; i < 200 && nextRaf; i += 1) {
    stepFrames(1);
    if (page.elements.get('game-toast').textContent.includes('再来一局')) {
      roundEndedSeen = true;
      break;
    }
  }
  assert.equal(roundEndedSeen, true, 'second collision without shield ends the round');
  assert.equal(nextRaf, null, 'rAF loop stops cleanly once the round ends');

  // Restart round, mark workspace ready, step until player enters the ready portal.
  page.elements.get('game-canvas').dispatch('pointerdown', { button: 0 });
  assert.ok(nextRaf !== null, 'restarting the round resumes the rAF loop');
  assert.equal(page.window.__heluoSetWorkspaceReady(), true);
  let enteredPortal = false;
  for (let i = 0; i < 200 && nextRaf; i += 1) {
    stepFrames(1);
    if (page.elements.get('game-toast').textContent.includes('正在进入小原 Work 工作台')) {
      enteredPortal = true;
      break;
    }
  }
  assert.equal(enteredPortal, true, 'player reaches ready portal');

  // Pressing pointerdown during the 350ms portal transition must NOT cancel portalTimer or reset the round.
  const portalEntry = timers.find((t) => !t.cleared && t.ms === 350);
  assert.ok(portalEntry, 'schedules 350ms portal entry timer');
  page.elements.get('game-canvas').dispatch('pointerdown', { button: 0 });
  assert.equal(portalEntry.cleared, false, 'input during portal transition does not cancel portalTimer');
  portalEntry.fn();
  assert.equal(page.signals.at(-1), '#heluo-enter-workspace', 'portal timer completes workspace handoff');
});

test('stale seq __heluoAbortGame and __heluoSetWorkspaceReady calls do not kill a newly loaded status page', () => {
  const page = renderStatus({ state: 'initializing', step: '1', seq: '2' });
  assert.equal(page.elements.get('game-stage').hidden, false);

  // Stale abort/ready calls from previous status page (seq=1) must be ignored.
  page.window.__heluoAbortGame(1);
  assert.equal(page.elements.get('game-stage').hidden, false, 'stale seq abort leaves game stage visible');
  assert.equal(page.window.__heluoSetWorkspaceReady(1), false, 'stale seq ready is rejected');
  assert.deepEqual(page.signals, []);

  // User can still activate the game and hand off with the matching seq (2).
  page.elements.get('game-canvas').dispatch('pointerdown');
  assert.deepEqual(page.signals, ['#heluo-game-active']);
  assert.equal(page.window.__heluoSetWorkspaceReady(2), true, 'matching seq ready is accepted');
  assert.equal(page.elements.get('hud-ready').hidden, false);

  // Matching seq abort still hides the game cleanly.
  page.window.__heluoAbortGame(2);
  assert.equal(page.elements.get('game-stage').hidden, true);
  assert.equal(page.elements.get('game-invite').hidden, true);
});

test('UPGRADE_STATE_FAILED first-run retry-setup still explains that state data has not been migrated', () => {
  const page = renderStatus({
    state: 'failed',
    code: 'UPGRADE_STATE_FAILED',
    action: 'retry-setup',
    reason: '升级前状态备份空间不足（数据尚未迁移）',
    remedy: '升级前未能备份本地工作区与定时任务状态，原有数据尚未迁移。请清理磁盘可用空间后点「重试」。',
  });
  assert.equal(page.elements.get('retry-btn').hidden, false);
  assert.match(page.elements.get('title').textContent, /数据尚未迁移/u);
  assert.match(page.elements.get('detail').textContent, /数据尚未迁移/u);
  page.elements.get('retry-btn').click();
  assert.deepEqual(page.signals, ['#heluo-retry']);
});

test('UPGRADE_STATE_FAILED retryable status page explicitly informs the user that state data has not been migrated', () => {
  const page = renderStatus({
    state: 'failed',
    code: 'UPGRADE_STATE_FAILED',
    action: 'retry-workspace',
    reason: '升级前状态备份空间不足（数据尚未迁移）',
    remedy: '升级前未能备份本地工作区与定时任务状态，原有数据尚未迁移。请清理磁盘可用空间后点「重试」。',
  });
  assert.equal(page.elements.get('retry-btn').hidden, false);
  assert.equal(page.elements.get('retry-btn').textContent, '重试');
  assert.equal(page.elements.get('reset-btn').hidden, true);
  assert.match(page.elements.get('title').textContent, /数据尚未迁移/u);
  assert.match(page.elements.get('detail').textContent, /数据尚未迁移/u);
  page.elements.get('retry-btn').click();
  assert.deepEqual(page.signals, ['#heluo-retry']);
});

