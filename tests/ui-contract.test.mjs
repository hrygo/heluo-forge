// r15 企业 IAM UI 的跨包契约（TECHNICAL §4.1/§10）。
//
// 浏览器半不经过打包器，两端各写一份常量，最容易悄悄漂移：改了一侧的端点、
// 忘了另一侧，页面就会 404 而单元测试全绿。这里把"必须逐字一致"的几处钉死：
//   1. 两个浏览器半都能被 Loader 装进页面（真执行，见 scripts/check-client-module.mjs）；
//   2. 分区 id/order 唯一且与设计表一致（无容器：`devops-readiness` 29 / `gitee` 50 / `devops` 60；
//      装容器：`forge-engineering` 30，DevOps/Gitee 各一个子条目 10/20）；
//   3. 挂载一律两段式 `slots.inject('settings.section', ...)`，name 逐字；
//   4. 客户端端点/请求头常量与各自 `src/http.mjs` 的导出逐字一致；
//   5. `?refresh=1` 只有一处拼法，且只在 devops 客户端（Gitee 分区不发探测请求）。

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

import { CLI_ROUTE_PATH, CLI_REQUEST_HEADER } from '../packages/forge-plugin-devops/src/http.mjs';
import { GITEE_CONFIG_ROUTE, GITEE_REQUEST_HEADER } from '../packages/forge-plugin-gitee/src/http.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (relative) => readFileSync(join(root, relative), 'utf8');
const CLIENTS = ['packages/forge-plugin-gitee/client.js', 'packages/forge-plugin-devops/client.js'];

test('Coremail retries the current session announcement and releases a superseded Client load', { timeout: 2_000 }, async () => {
  const firstPoll = Promise.withResolvers();
  const path = (id) => `/api/dsh-mail/managed-client/${id.repeat(48)}.js`;
  const firstLoad = Promise.withResolvers();
  const mounted = Promise.withResolvers();
  const announced = [];
  let hostSelection;
  let selected = 'a';
  let notify;
  let dispose;
  let applied;
  let registered;
  const fibers = new Set();
  function finish(script) {
    if (script.ownerDocument !== document) return;
    registered = script.src;
    script.onload?.();
  }
  const document = {
    createElement: () => ({ ownerDocument: document, remove() {} }),
    head: { append(script) { if (script.src === path('a')) firstLoad.resolve(script); else finish(script); } },
    implementation: { createHTMLDocument: () => ({ adoptNode(script) { script.ownerDocument = this; } }) },
  };
  runInNewContext(read('scripts/lib/coremail-host/client.js'), {
    window: { __ModuleLoader__: { load({ factory }) { applied = factory(() => ({})); } } },
    AbortController, AbortSignal, URLSearchParams, document,
    setTimeout(callback) { firstPoll.resolve(callback); },
    clearTimeout() {},
    fetch(url, { method }) {
      const id = new URL(url, 'https://forge.corp.example').searchParams.get('session');
      if (method === 'POST') {
        announced.push(id);
        if (announced.length === 1) throw new DOMException('Selection was not received', 'TimeoutError');
        hostSelection = id;
      }
      if (id !== hostSelection) return new Response(null, { status: 204 });
      return Response.json({ url: path(id) });
    },
  });
  applied.apply({
    uiSession: { adapter: { current: {
      getSnapshot: () => ({ key: selected }), subscribe(listener) { notify = listener; return () => {}; },
    } } },
    slots: { inject: () => () => {} }, modules: {
      manifest: { modules: [] }, import: () => ({ inject: [] }), invalidate() { registered = undefined; },
    },
    registry: fibers,
    logger: { warn: assert.fail }, effect(callback) { dispose = callback(); },
    plugin(plugin) {
      fibers.add(plugin);
      mounted.resolve();
      return { await() {}, dispose() { fibers.delete(plugin); } };
    },
  });
  const retry = await firstPoll.promise;
  retry();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(announced, ['a', 'a']);
  const stale = await firstLoad.promise;
  selected = 'b';
  notify();
  retry();
  await mounted.promise;
  assert.deepEqual(announced, ['a', 'a', 'b']);
  finish(stale);
  assert.equal(registered, path('b'));
  await dispose();
  assert.equal(registered, undefined);
});

for (const failure of ['synchronous', 'asynchronous', 'unconfirmed']) {
  test(`Coremail checks the old Client after ${failure} cleanup failure`, { timeout: 2_000 }, async () => {
    const moduleId = 'dsh-coremail';
    const path = (id) => `/api/dsh-mail/managed-client/${id.repeat(48)}.js`;
    const active = new Set();
    const mounts = [];
    const warnings = [];
    const cleanup = Promise.withResolvers();
    let nextPoll = Promise.withResolvers();
    let applied;
    let selected = 'a';
    let notify;
    let dispose;
    let oldSlot;
    let attempts = 0;
    const error = new Error('synthetic cleanup failure');
    const React = { useSyncExternalStore: (_subscribe, snapshot) => snapshot(), createElement: () => 'mail slot' };
    runInNewContext(read('scripts/lib/coremail-host/client.js'), {
      window: { __ModuleLoader__: { load({ factory }) { applied = factory(() => React); } } },
      AbortController, AbortSignal, URLSearchParams,
      document: { createElement: () => ({ remove() {} }), head: { append(script) { script.onload(); } } },
      setTimeout(callback) { nextPoll.resolve(callback); },
      clearTimeout() {},
      fetch(url) {
        const id = new URL(url, 'https://forge.corp.example').searchParams.get('session');
        return Response.json({ url: path(id) });
      },
    });
    applied.apply({
      uiSession: { adapter: { current: {
        getSnapshot: () => ({ key: selected }), subscribe(listener) { notify = listener; return () => {}; },
      } } },
      slots: { inject: () => () => {} },
      modules: {
        manifest: { modules: [] },
        import: () => ({ apply({ slots }) { slots.register({ name: 'conversation.input.left' }, () => null); } }),
        invalidate(id) { assert.equal(id, moduleId); assert.equal(active.size, 0); },
      },
      registry: active,
      logger: { warn(message) { warnings.push(message); } },
      effect(callback) { dispose = callback(); },
      plugin(plugin) {
        assert.equal(active.size, 0, 'a new Client cannot mount while another is registered');
        active.add(plugin);
        mounts.push(selected);
        const initial = mounts.length === 1;
        plugin.apply({ effect() {}, slots: {
          inject() {}, register(_options, component) { if (initial) oldSlot = component; },
        } });
        let settled;
        return {
          await: () => settled,
          dispose() {
            if (!initial) { active.delete(plugin); return; }
            attempts += 1;
            if (failure === 'synchronous' && attempts === 1) throw error;
            if (failure === 'synchronous') { active.delete(plugin); return; }
            if (attempts > 1) return; // Cordis effect disposal is single-shot.
            active.delete(plugin); // Cordis unregisters the fiber before the effects finish.
            settled = cleanup.promise;
            return cleanup.promise.then(() => { throw error; });
          },
        };
      },
    });

    await nextPoll.promise;
    assert.equal(oldSlot({ sessionId: 'a' }), 'mail slot');
    nextPoll = Promise.withResolvers();
    selected = 'b';
    notify();
    await new Promise(setImmediate);
    if (failure !== 'synchronous') {
      assert.deepEqual(mounts, ['a']);
      if (failure === 'unconfirmed') cleanup.reject(error);
      else cleanup.resolve();
    }
    const retry = await nextPoll.promise;
    nextPoll = Promise.withResolvers();
    retry();
    await nextPoll.promise;
    assert.ok(warnings.length > 0);
    if (failure === 'unconfirmed') {
      selected = 'a';
      notify();
      assert.equal(oldSlot({ sessionId: 'a' }), null, 'the retired slot stays closed on return to its session');
      assert.deepEqual(mounts, ['a']);
      await assert.rejects(dispose(), error);
    } else {
      assert.deepEqual(mounts, ['a', 'b']);
      assert.equal(attempts, failure === 'synchronous' ? 2 : 1);
      await dispose();
    }
  });
}

test('Coremail mounts sidebar.panellist + main panel, omits conversation.input.left, and recovers on action POST failure', { timeout: 2_000 }, async () => {
  let nextPoll = Promise.withResolvers();
  let postCount = 0;
  const registrations = [];
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {},
    useSyncExternalStore(_subscribe, getSnapshot) {
      return getSnapshot();
    },
  };
  let applied;
  runInNewContext(read('scripts/lib/coremail-host/client.js'), {
    window: { __ModuleLoader__: { load({ factory }) { applied = factory((name) => (name === 'react' ? React : {})); } } },
    AbortController, AbortSignal, URLSearchParams, document: { createElement: () => ({}), head: {}, implementation: { createHTMLDocument: () => ({}) } },
    setTimeout(callback) { nextPoll.resolve(callback); return 1; },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval: () => {},
    fetch(_url, { method }) {
      if (method === 'POST') {
        postCount += 1;
        // 1st POST: session announcement (204); 2nd POST: action submit (503 failure).
        return Promise.resolve(new Response(null, { status: postCount === 1 ? 204 : 503 }));
      }
      return Promise.resolve(Response.json({ setup: true, kind: 'ready' }));
    },
  });
  let dispose;
  applied.apply({
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 's1' }), subscribe: () => () => {} } } },
    slots: {
      inject(_name, factory) { const disposer = factory(); return () => { disposer?.(); }; },
      register(meta, component) {
        const entry = { meta, component, disposed: false };
        registrations.push(entry);
        return () => { entry.disposed = true; };
      },
    },
    modules: { manifest: { modules: [] }, invalidate() {} },
    logger: { warn: assert.fail },
    locale: { getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} },
    effect(callback) { dispose = callback(); },
  });
  await nextPoll.promise;
  nextPoll = Promise.withResolvers();

  assert.equal(registrations.some((r) => r.meta.name === 'conversation.input.left'), false);
  const onboardingEntry = registrations.find((r) => r.meta.name === 'forge-iam.onboarding.step3' && r.meta.id === 'coremail-onboarding-connect');
  assert.ok(onboardingEntry);
  const panellistEntry = registrations.find((r) => r.meta.name === 'sidebar.panellist' && r.meta.id === 'coremail-host');
  assert.equal(panellistEntry?.meta?.order, 5);
  assert.equal(panellistEntry?.meta?.label?.(), '邮件');
  const mainEntry = registrations.find((r) => r.meta.name === 'main' && r.meta.panelId === 'coremail-host');
  assert.ok(mainEntry);

  const findNodes = (node, pred) => {
    if (!node || typeof node !== 'object') return [];
    const hit = pred(node) ? [node] : [];
    return hit.concat((node.children ?? []).flatMap((c) => findNodes(c, pred)));
  };
  const initialTree = mainEntry.component();
  const [connectButton] = findNodes(initialTree, (n) => n.type === 'button');
  assert.ok(connectButton);
  connectButton.props.onClick();
  const pendingTree = mainEntry.component();
  assert.equal(findNodes(pendingTree, (n) => n.props?.role === 'status').length, 1);

  const poll = await nextPoll.promise;
  nextPoll = Promise.withResolvers();
  // Next poll runs refresh (GET -> ready), no longer stuck in pending.
  poll();
  await nextPoll.promise;
  const recoveredTree = mainEntry.component();
  const [recoveredButton] = findNodes(recoveredTree, (n) => n.type === 'button');
  assert.ok(recoveredButton);
  await dispose();
  assert.equal(panellistEntry.disposed, true);
  assert.equal(mainEntry.disposed, true);
});

test('Coremail onboarding step 3 card fetches status when sessionReady, triggers connect and cancel, and hides when unreachable', async () => {
  const registrations = [];
  let stateCells = [];
  let effectFns = [];
  let cursor = 0;
  const expectedAccountHint = ['lisi', 'corp.example'].join('@');
  let statusPayload = { available: true, reachable: true, state: 'unconnected', accountHint: expectedAccountHint };
  const requests = [];
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState(init) {
      const idx = cursor++;
      if (!(idx in stateCells)) stateCells[idx] = typeof init === 'function' ? init() : init;
      return [stateCells[idx], (v) => { stateCells[idx] = typeof v === 'function' ? v(stateCells[idx]) : v; }];
    },
    useEffect(fn, deps) {
      const idx = cursor++;
      const prev = stateCells[idx];
      if (!prev || JSON.stringify(prev.deps) !== JSON.stringify(deps)) {
        prev?.cleanup?.();
        const cleanup = fn();
        stateCells[idx] = { deps, cleanup };
        effectFns.push(fn);
      }
    },
    useSyncExternalStore: (_sub, get) => get(),
  };
  let applied;
  runInNewContext(read('scripts/lib/coremail-host/client.js'), {
    window: { __ModuleLoader__: { load({ factory }) { applied = factory((n) => (n === 'react' ? React : {})); } } },
    AbortController, AbortSignal, URLSearchParams,
    document: { createElement: () => ({}), head: {}, implementation: { createHTMLDocument: () => ({}) } },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    fetch(url, init) {
      requests.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined });
      if (url.startsWith('/api/forge-coremail/status')) return Promise.resolve(Response.json(statusPayload));
      if (url === '/api/forge-coremail/connect') return Promise.resolve(Response.json({ ok: true, state: 'connecting' }, { status: 202 }));
      return Promise.resolve(new Response(null, { status: 204 }));
    },
  });
  let dispose;
  applied.apply({
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 's1' }), subscribe: () => () => {} } } },
    slots: {
      inject(_name, factory) { const d = factory(); return () => d?.(); },
      register(meta, component) { registrations.push({ meta, component }); return () => {}; },
    },
    modules: { manifest: { modules: [] }, invalidate() {} },
    logger: { warn: () => {} },
    locale: { getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} },
    effect(cb) { dispose = cb(); },
  });
  const cardComp = registrations.find((r) => r.meta.name === 'forge-iam.onboarding.step3')?.component;
  assert.ok(cardComp);
  const renderCard = (props) => { cursor = 0; return cardComp(props); };
  const findNodes = (node, pred) => !node || typeof node !== 'object'
    ? []
    : (pred(node) ? [node] : []).concat((node.children ?? []).flatMap((c) => findNodes(c, pred)));
  const textOf = (node) => typeof node === 'string' ? node : (node?.children ?? []).map(textOf).join('');

  // Not ready -> renders null without fetching /status
  assert.equal(renderCard({ sessionReady: false }), null);
  assert.equal(requests.some((r) => r.url.includes('/api/forge-coremail/status')), false);

  // Ready & reachable -> loads status and renders connect card with hint
  assert.equal(renderCard({ sessionReady: true }), null);
  await new Promise(setImmediate);
  const tree = renderCard({ sessionReady: true });
  assert.ok(tree);
  assert.match(textOf(tree), /检测到企业邮箱可访问，是否同时连接邮件系统？/);
  assert.ok(textOf(tree).includes(expectedAccountHint));
  const [connectBtn] = findNodes(tree, (n) => n.type === 'button');
  await connectBtn.props.onClick();
  assert.equal(requests.at(-1).url, '/api/forge-coremail/connect');
  assert.deepEqual(requests.at(-1).body, { action: 'connect' });

  const connectingTree = renderCard({ sessionReady: true });
  assert.match(textOf(connectingTree), /连接中…/);
  const [cancelBtn] = findNodes(connectingTree, (n) => n.type === 'button');
  statusPayload = { available: true, reachable: false, state: 'unreachable' };
  await cancelBtn.props.onClick();
  assert.equal(renderCard({ sessionReady: true }), null);

  await dispose();
});

test('Coremail keeps sidebar.panellist visible in standby mode and triggers action=activate on click', { timeout: 2_000 }, async () => {
  let nextPoll = Promise.withResolvers();
  const registrations = [];
  const selectedPanels = [];
  const requests = [];
  let activated = false;
  const React = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {},
    useSyncExternalStore: (_sub, get) => get(),
  };
  let applied;
  runInNewContext(read('scripts/lib/coremail-host/client.js'), {
    window: { __ModuleLoader__: { load({ factory }) { applied = factory((n) => (n === 'react' ? React : {})); } } },
    AbortController, AbortSignal, URLSearchParams,
    document: { createElement: () => ({}), head: {}, implementation: { createHTMLDocument: () => ({}) } },
    setTimeout(callback) { nextPoll.resolve(callback); return 1; },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    fetch(url, init) {
      const parsed = new URL(url, 'https://forge.corp.example');
      requests.push({ method: init?.method ?? 'GET', action: parsed.searchParams.get('action') });
      if (init?.method === 'POST' && parsed.searchParams.get('action') === 'activate') {
        activated = true;
        return Promise.resolve(new Response(null, { status: 202 }));
      }
      if (init?.method === 'POST') {
        return Promise.resolve(new Response(null, { status: 204, headers: { 'x-forge-coremail-standby': '1' } }));
      }
      if (activated) {
        return Promise.resolve(Response.json({ setup: true, kind: 'ready' }));
      }
      return Promise.resolve(new Response(null, { status: 204, headers: { 'x-forge-coremail-standby': '1' } }));
    },
  });
  let dispose;
  applied.apply({
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 's1' }), subscribe: () => () => {} } } },
    layout: { selectPanel(id) { selectedPanels.push(id); } },
    slots: {
      inject(_name, factory) { const d = factory(); return () => d?.(); },
      register(meta, component) { registrations.push({ meta, component }); return () => {}; },
    },
    modules: { manifest: { modules: [] }, invalidate() {} },
    logger: { warn: assert.fail },
    locale: { getLocale: () => ({ active: 'zh-CN' }), subscribe: () => () => {} },
    effect(cb) { dispose = cb(); },
  });

  await nextPoll.promise;
  nextPoll = Promise.withResolvers();

  const panellistEntry = registrations.find((r) => r.meta.name === 'sidebar.panellist' && r.meta.id === 'coremail-host');
  const mainEntry = registrations.find((r) => r.meta.name === 'main' && r.meta.panelId === 'coremail-host');
  assert.ok(panellistEntry, 'standby mode must keep the left Mail nav button mounted');
  assert.ok(mainEntry, 'standby mode must keep the main panel slot mounted');

  const btnNode = panellistEntry.component();
  btnNode.props.onClick();
  assert.deepEqual(selectedPanels, ['coremail-host']);

  await nextPoll.promise;
  assert.equal(requests.some((r) => r.method === 'POST' && r.action === 'activate'), true);
  assert.equal(mainEntry.component()?.props?.['data-coremail-setup-panel'], '1');
  await dispose();
});

const EXPECTED_SECTIONS = [
  { id: 'devops-readiness', order: 29 },
  { id: 'gitee', order: 50 },
  { id: 'devops', order: 60 },
];

function loadClientModules() {
  const stdout = execFileSync(process.execPath, [join(root, 'scripts/check-client-module.mjs'), ...CLIENTS], {
    cwd: root,
    encoding: 'utf8',
  });
  return JSON.parse(stdout);
}

test('两个浏览器半都能被 Loader 装载：导出 apply/inject，注册 settings.section', () => {
  const report = loadClientModules();
  assert.equal(report.failed, 0, 'scripts/check-client-module.mjs 必须全部通过');
  assert.equal(report.checked.length, 2);
  for (const entry of report.checked) {
    assert.match(entry.id, /^@heluo\/forge-plugin-(gitee|devops)$/u, `${entry.file} 的 loader id 不对`);
    assert.ok(entry.sections.length >= 1, `${entry.file} 没有注册任何分区`);
    for (const section of entry.sections) {
      assert.equal(section.name, 'settings.section', `${entry.file} 必须注册到 settings.section`);
      assert.equal(section.component, true, `${section.id} 必须带组件`);
    }
  }
});

test('分区 id 与 order 与设计表逐字一致，且互不重复（AC-13）', () => {
  const report = loadClientModules();
  const sections = report.checked.flatMap((entry) => entry.sections.map((section) => ({ ...section, file: entry.file })));
  assert.deepEqual(
    sections.map(({ id, order }) => ({ id, order })).sort((left, right) => left.order - right.order),
    EXPECTED_SECTIONS,
  );
  assert.equal(new Set(sections.map((section) => section.id)).size, sections.length, '分区 id 不得重复');
  assert.equal(new Set(sections.map((section) => section.order)).size, sections.length, '分区 order 不得重复');
  // 企业身份分区属于 forge-iam（order 30），r15 不得新增第二个身份入口。
  assert.equal(sections.some((section) => section.id === 'forge-iam'), false, '不得注册第二个企业身份分区');
});

test('挂载一律两段式 slots.inject，不在 apply 里直接 register（AC-16）', () => {
  for (const file of CLIENTS) {
    const source = read(file);
    const injectsSection = source.includes("ctx.slots.inject('settings.section'") || source.includes('ctx.slots.inject(SECTION_SLOT');
    assert.ok(injectsSection, `${file} 必须两段式挂载 settings.section`);
    if (source.includes('ctx.slots.inject(SECTION_SLOT')) {
      assert.ok(source.includes("const SECTION_SLOT = 'settings.section';"), `${file} 的 SECTION_SLOT 必须逐字为 settings.section`);
    }
    assert.ok(
      source.includes("name: 'settings.section'") || source.includes('name: SECTION_SLOT'),
      `${file} 的注册项 name 必须逐字为 settings.section`,
    );
    assert.equal(/ctx\.slots\.register\(\s*['"]/u.test(source), false, `${file} 不得直接 register 槽位名`);
    assert.equal(/id:\s*['"]forge-iam['"]/u.test(source), false, `${file} 不得注册第二个企业身份入口`);
  }
});

test('客户端端点与请求头常量与各自 src/http.mjs 逐字一致（AC-11）', () => {
  const gitee = read('packages/forge-plugin-gitee/client.js');
  assert.ok(gitee.includes(`const CLI_ENDPOINT = '${GITEE_CONFIG_ROUTE}';`), 'Gitee 客户端端点必须等于 GITEE_CONFIG_ROUTE');
  assert.ok(gitee.includes(`const REQUEST_HEADER = '${GITEE_REQUEST_HEADER}';`), 'Gitee 客户端请求头必须等于 GITEE_REQUEST_HEADER');

  const devops = read('packages/forge-plugin-devops/client.js');
  assert.ok(devops.includes(`const CLI_ENDPOINT = '${CLI_ROUTE_PATH}';`), 'DevOps 客户端端点必须等于 CLI_ROUTE_PATH');
  assert.ok(devops.includes(`'${CLI_REQUEST_HEADER}': '1'`), 'DevOps 客户端请求头必须等于 CLI_REQUEST_HEADER');
});

test('?refresh=1 只有一处拼法，且只在 devops 客户端（AC-10）', () => {
  const devops = read('packages/forge-plugin-devops/client.js');
  const occurrences = devops.split('`${CLI_ENDPOINT}?refresh=1`').length - 1;
  assert.equal(occurrences, 1, '?refresh=1 只能由 refreshUrl() 一处拼出');
  assert.ok(devops.includes('const refreshUrl = () =>'), 'refreshUrl 必须是唯一入口');

  const gitee = read('packages/forge-plugin-gitee/client.js');
  assert.equal(gitee.includes('`${CLI_ENDPOINT}?refresh=1`'), false, 'Gitee 分区不得发起任何探测请求');
});

test('Gitee 客户端不读 package.json（版本由服务端快照投影）', () => {
  for (const file of CLIENTS) {
    const source = read(file);
    // 只查"真的去读文件"的写法：注释里提到 package.json 不算。
    assert.equal(/require\(\s*['"][^'"]*package\.json/u.test(source), false, `${file} 不得在浏览器半 require package.json`);
    assert.equal(/from\s+['"][^'"]*package\.json['"]/u.test(source), false, `${file} 不得在浏览器半 import package.json`);
    assert.equal(/readFileSync|node:fs/u.test(source), false, `${file} 不得在浏览器半访问文件系统`);
  }
});

// ---------------------------------------------------------------------------
// r16：就绪面板的跨层契约（AC-4/AC-6）。四层证据、来源类型、三层来源的键名
// 在 src/readiness.mjs 与浏览器半各写一份，改了一侧忘了另一侧，页面就会把
// 枚举当未知渲染——所以这里逐字比对常量，而不是只看"有没有 readiness 字样"。
// ---------------------------------------------------------------------------

import {
  EVIDENCE_LAYERS,
  EVIDENCE_REASONS,
  EVIDENCE_STATES,
  READINESS_SOURCE_TYPES,
} from '../packages/forge-plugin-devops/src/readiness.mjs';

const EVIDENCE_STATE_KEYS = ['pass', 'fail', 'notRun'];

test('r16：客户端四层证据 / 来源类型 / 证据原因与 src/readiness.mjs 常量逐字一致', () => {
  const devops = read('packages/forge-plugin-devops/client.js');
  for (const layer of EVIDENCE_LAYERS) {
    assert.ok(devops.includes(`'readiness.evidence.layer.${layer}'`), `缺四层证据文案：${layer}`);
  }
  assert.deepEqual(EVIDENCE_LAYERS, ['file', 'executable', 'target', 'readonly'], '四层顺序是契约，不得重排');
  for (const sourceType of READINESS_SOURCE_TYPES) {
    assert.ok(devops.includes(`'readiness.check.sourceType.${sourceType}'`), `缺来源类型文案：${sourceType}`);
  }
  for (const reason of Object.values(EVIDENCE_REASONS)) {
    assert.ok(devops.includes(`'readiness.evidence.reason.${reason}'`), `缺证据原因文案：${reason}`);
  }
  for (const key of EVIDENCE_STATE_KEYS) {
    assert.ok(devops.includes(`'readiness.evidence.state.${key}'`), `缺证据状态文案：${key}`);
  }
  assert.deepEqual(Object.values(EVIDENCE_STATES), ['pass', 'fail', 'not-run'], '证据状态三值固定');
});

test('r16：三层来源键名两侧同源（AC-6）', () => {
  const devops = read('packages/forge-plugin-devops/client.js');
  for (const key of ['layers.title', 'layers.inherited', 'layers.override', 'layers.effective', 'layers.origin']) {
    assert.ok(devops.includes(`'readiness.${key}'`), `缺三层来源文案：${key}`);
  }
  const access = read('packages/forge-plugin-devops/src/cli-access.mjs');
  assert.ok(access.includes('layers: projectLayers(row)'), 'DevOps 快照必须投影 layers 键名');
  assert.ok(access.includes('readAt:'), 'DevOps 快照必须带 readAt');
});

test('r16：Gitee 分区不发就绪探测，也不重复实现四项/四层（AC-4）', () => {
  const gitee = read('packages/forge-plugin-gitee/client.js');
  assert.equal(gitee.includes('readiness.evidence'), false, 'Gitee 分区不实现四层证据');
  assert.equal(gitee.includes('/api/forge-iam/view'), false, 'Gitee 分区不读企业身份');
  assert.equal(gitee.includes('检查 Gitee'), false, 'Gitee 分区没有自己的检查按钮');
});

// ---------------------------------------------------------------------------
// 研发容器子槽位（设计 §6.3）：容器在场时 devops/gitee 各注册一个条目并撤掉
// 自己的独立分区；容器缺席（ADR-0012 单包安装）时保留原有分区。检查器把
// `heluo.engineering.tab` 的两种时序各跑一遍，分别给出 sections / tabs。
// ---------------------------------------------------------------------------

const CONTAINER_CLIENTS = ['packages/forge-plugin-gitee/client.js', 'packages/forge-plugin-devops/client.js', 'packages/forge-engineering-bundle/client.js'];
const ALL_CLIENTS = ['packages/forge-core-iam/client.js', ...CONTAINER_CLIENTS];

let cachedContainerReport;
/** 检查器要真跑 `apply`（每个 client 四种声明时序），只跑一次并复用结果。 */
function loadContainerReport() {
  if (cachedContainerReport !== undefined) return cachedContainerReport;
  const stdout = execFileSync(process.execPath, [join(root, 'scripts/check-client-module.mjs'), ...CONTAINER_CLIENTS], {
    cwd: root,
    encoding: 'utf8',
  });
  cachedContainerReport = JSON.parse(stdout);
  return cachedContainerReport;
}

let cachedFullReport;
/** 运行全四端双定位检查（通用底座 + 研发叠加层），复用结果。 */
function loadFullReport() {
  if (cachedFullReport !== undefined) return cachedFullReport;
  const stdout = execFileSync(process.execPath, [join(root, 'scripts/check-client-module.mjs'), ...ALL_CLIENTS], {
    cwd: root,
    encoding: 'utf8',
  });
  cachedFullReport = JSON.parse(stdout);
  return cachedFullReport;
}

test('容器在场时：devops 与 gitee 只注册容器条目，不再各占侧栏分区', () => {
  const report = loadContainerReport();
  assert.equal(report.failed, 0, 'scripts/check-client-module.mjs 必须全部通过');
  const byId = new Map(report.checked.map((entry) => [entry.id, entry]));
  const gitee = byId.get('@heluo/forge-plugin-gitee');
  const devops = byId.get('@heluo/forge-plugin-devops');
  assert.deepEqual(gitee.containerSections, [], 'Gitee 注册容器条目后不得再注册 settings.section');
  assert.deepEqual(devops.containerSections, [], 'DevOps 注册容器条目后不得再注册 settings.section');
  assert.deepEqual(gitee.tabs.map(({ id, order }) => ({ id, order })), [{ id: 'gitee', order: 20 }]);
  // 就绪检查与配置面板合并为一个容器条目：两个独立分区收进同一个 order 10。
  assert.deepEqual(devops.tabs.map(({ id, order }) => ({ id, order })), [{ id: 'devops', order: 10 }]);
  for (const tab of [...gitee.tabs, ...devops.tabs]) {
    assert.equal(tab.name, 'heluo.engineering.tab');
    assert.ok(tab.component, `${tab.id} 容器条目必须带组件`);
  }
});

test('容器后到：独立分区先撤再挂容器条目，侧栏只留一个入口', () => {
  const report = loadContainerReport();
  assert.equal(report.failed, 0, 'scripts/check-client-module.mjs 必须全部通过');
  assert.equal(report.failed, 0, 'scripts/check-client-module.mjs 必须全部通过');
  const byId = new Map(report.checked.map((entry) => [entry.id, entry]));
  for (const id of ['@heluo/forge-plugin-gitee', '@heluo/forge-plugin-devops']) {
    const entry = byId.get(id);
    const lateSections = entry.late.filter((item) => item.name === 'settings.section');
    const lateTabs = entry.late.filter((item) => item.name === 'heluo.engineering.tab');
    assert.deepEqual(lateSections, [], `${id} 容器晚于 apply 声明时不得残留独立分区（否则侧栏两份入口）`);
    assert.equal(lateTabs.length, 1, `${id} 容器晚到时应正好注册一个容器条目`);
  }
});

test('容器运行期塌陷：独立分区补回来，入口不会整块消失', () => {
  const report = loadContainerReport();
  assert.equal(report.failed, 0, 'scripts/check-client-module.mjs 必须全部通过');
  const byId = new Map(report.checked.map((entry) => [entry.id, entry]));
  for (const id of ['@heluo/forge-plugin-gitee', '@heluo/forge-plugin-devops']) {
    const entry = byId.get(id);
    const sections = entry.collapse.filter((item) => item.name === 'settings.section');
    const tabs = entry.collapse.filter((item) => item.name === 'heluo.engineering.tab');
    assert.deepEqual(tabs, [], `${id} 容器塌陷后容器条目必须撤掉`);
    assert.ok(sections.length > 0, `${id} 容器塌陷后必须把独立分区补回来`);
  }
});

test('容器缺席时：devops/gitee 保留独立分区与 order（ADR-0012 单包可用）', () => {
  const report = loadContainerReport();
  const byId = new Map(report.checked.map((entry) => [entry.id, entry]));
  const sectionsOf = (id) => byId.get(id).sections.map(({ id: sectionId, order }) => ({ id: sectionId, order }));
  assert.deepEqual(sectionsOf('@heluo/forge-plugin-gitee'), [{ id: 'gitee', order: 50 }]);
  assert.deepEqual(sectionsOf('@heluo/forge-plugin-devops'), [
    { id: 'devops', order: 60 },
    { id: 'devops-readiness', order: 29 },
  ]);
});

test('容器塌陷后再回来：声明 epoch 重跑回调，仍只有一个容器条目', () => {
  const report = loadContainerReport();
  assert.equal(report.failed, 0, 'scripts/check-client-module.mjs 必须全部通过');
  const byId = new Map(report.checked.map((entry) => [entry.id, entry]));
  for (const id of ['@heluo/forge-plugin-gitee', '@heluo/forge-plugin-devops']) {
    const entry = byId.get(id);
    const tabs = entry.redeclare.filter((item) => item.name === 'heluo.engineering.tab');
    const sections = entry.redeclare.filter((item) => item.name === 'settings.section');
    assert.equal(tabs.length, 1, `${id} 容器回归后必须正好一个容器条目`);
    assert.deepEqual(sections, [], `${id} 容器回归后不得残留独立分区`);
  }
});

test('跨客户端分区序唯一：企业账号 -10 / 企业模型 10 / 容器 30 / Gitee 50 / DevOps 60 与子条目 10/20', () => {
  const report = loadFullReport();
  assert.equal(report.failed, 0, '全四端运行 scripts/check-client-module.mjs 必须全部通过');
  const collected = [];
  for (const entry of report.checked) {
    for (const item of entry.sections) collected.push({ slot: 'settings.section', id: item.id, order: item.order, file: entry.file });
    for (const item of entry.tabs) collected.push({ slot: 'heluo.engineering.tab', id: item.id, order: item.order, file: entry.file });
  }

  const bySlot = new Map();
  for (const row of collected) {
    if (!bySlot.has(row.slot)) bySlot.set(row.slot, []);
    bySlot.get(row.slot).push(row);
  }
  assert.deepEqual([...bySlot.keys()].sort(), ['heluo.engineering.tab', 'settings.section']);
  for (const [slot, rows] of bySlot) {
    const values = rows.map(({ order }) => order);
    assert.equal(new Set(values).size, values.length, `${slot} 的分区 order 撞号：${JSON.stringify(rows)}`);
  }
  const sectionOrders = bySlot.get('settings.section').map(({ order }) => order);
  assert.ok(sectionOrders.includes(-10), `企业账号必须排最前（-10），实际 ${JSON.stringify(sectionOrders)}`);
  assert.ok(sectionOrders.includes(10), `企业模型必须是 settings.section 的 10，实际 ${JSON.stringify(sectionOrders)}`);
  assert.ok(sectionOrders.includes(30), `研发容器必须是 settings.section 的 30，实际 ${JSON.stringify(sectionOrders)}`);
});

test('容器自身：forge-engineering（order 30）声明子槽位并注册同名图标', () => {
  const report = loadFullReport();
  const engineering = report.checked.find((entry) => entry.id === '@heluo/forge-engineering-bundle');
  assert.ok(engineering, '客户浏览器半必须能被装载');
  assert.equal(engineering.container, true, '容器必须在 children 里声明 heluo.engineering.tab');
  assert.deepEqual(engineering.sections.map(({ id, order }) => ({ id, order })), [{ id: 'forge-engineering', order: 30 }]);
  assert.deepEqual(engineering.tabs, [], '容器不得往自己的子槽位注册条目');
  assert.deepEqual(engineering.icons, ['forge-engineering'], '图标条目 id 必须与分区 id 一致');
});

test('双定位契约 1（通用助理基础配置）：仅企业账号(-10)与企业模型(10)两菜单，零研发渗漏', () => {
  const report = loadFullReport();
  const iam = report.checked.find((entry) => entry.id === '@heluo/forge-core-iam');
  assert.ok(iam, '@heluo/forge-core-iam 必须可被装载');
  assert.deepEqual(
    iam.sections.map(({ id, order, label, children }) => ({ id, order, label, children })),
    [
      { id: 'forge-iam', order: -10, label: '企业账号', children: [] },
      { id: 'forge-models', order: 10, label: '企业模型', children: [] },
    ],
  );
  assert.deepEqual([...iam.icons].sort(), ['forge-iam', 'forge-models'], '企业账号与企业模型都必须注册同名图标');
  assert.deepEqual(iam.tabs, [], '通用底座不得接入研发容器 Tab');

  const iamSource = read('packages/forge-core-iam/client.js');
  for (const forbidden of [
    /\bdevops\b/iu,
    /\bgitee\b/iu,
    /\bdop\b/u,
    /DEVOPS_API_KEY/u,
    /GITEE_TOKEN/u,
    /forge-engineering/u,
    /heluo\.engineering\.tab/u,
    /heluo\.iam\.credential-item/u,
    /企业研发工具/u,
  ]) {
    assert.equal(forbidden.test(iamSource), false, `IAM 通用底座不得包含研发符号/文案：${forbidden}`);
  }
  assert.match(iamSource, /步骤 \$\{state\.step \+ 1\} \/ 3/u, 'Onboarding 必须为 3 步通用流程');
  assert.equal(/\/ 4[`'"]/u.test(iamSource), false, 'Onboarding 不得残留旧 4 步进度文本');
});

test('双定位契约 2（研发增强配置）：三顶级菜单(-10/10/30)、双槽位(10/20)、独立凭据内嵌到研发面板、无Gitee高级区', () => {
  const report = loadFullReport();
  const overlayEntries = report.checked.flatMap((entry) => entry.overlay);
  const overlaySections = overlayEntries
    .filter((entry) => entry.name === 'settings.section')
    .map(({ id, order }) => ({ id, order }))
    .sort((a, b) => a.order - b.order);
  assert.deepEqual(overlaySections, [
    { id: 'forge-iam', order: -10 },
    { id: 'forge-models', order: 10 },
    { id: 'forge-engineering', order: 30 },
  ]);

  const overlayIcons = [...new Set(overlayEntries.filter((e) => e.name === 'settings.section.icon').map((e) => e.id))].sort();
  assert.deepEqual(overlayIcons, ['forge-engineering', 'forge-iam', 'forge-models']);

  const overlayTabs = overlayEntries
    .filter((entry) => entry.name === 'heluo.engineering.tab')
    .map(({ id, order }) => ({ id, order }))
    .sort((a, b) => a.order - b.order);
  assert.deepEqual(overlayTabs, [
    { id: 'devops', order: 10 },
    { id: 'gitee', order: 20 },
  ]);

  // DevOps / Gitee 独立 Token 卡片内嵌到各自研发面板中，不再注册退役槽位 heluo.iam.credential-item。
  const overlayCredItems = overlayEntries.filter((entry) => entry.name === 'heluo.iam.credential-item');
  assert.deepEqual(overlayCredItems, []);

  // Gitee 高级配置收敛：无 fge-advanced / authEnv / persistentToken / GITEE_TOKEN 控件，主态使用平静文案。
  const devopsSource = read('packages/forge-plugin-devops/client.js');
  assert.ok(devopsSource.includes('function DevopsCredentialItem('), 'DevOps 面板必须直接内嵌 DevopsCredentialItem');
  assert.equal(devopsSource.includes('heluo.iam.credential-item'), false, 'DevOps 不得再注册到 heluo.iam.credential-item');

  const giteeSource = read('packages/forge-plugin-gitee/client.js');
  assert.ok(giteeSource.includes('function GiteeCredentialItem('), 'Gitee 面板必须直接内嵌 GiteeCredentialItem');
  assert.equal(giteeSource.includes('heluo.iam.credential-item'), false, 'Gitee 不得再注册到 heluo.iam.credential-item');
  for (const removed of ['fge-advanced', 'field.authEnv', 'field.persistentToken', 'GITEE_TOKEN']) {
    assert.equal(giteeSource.includes(removed), false, `Gitee 前端不得保留退役控件/敏感变量名：${removed}`);
  }
  const iamSource = read('packages/forge-core-iam/client.js');
  assert.ok(iamSource.includes('AI 服务 · 已就绪'), 'IAM 就绪态必须提供平静单行折叠状态');
  assert.equal(/OIDC\s*身份|Refresh\s*Token|CAS/u.test(iamSource.replace(/\/\/[^\n]*/gu, '')), false, 'IAM 可见界面不得堆砌内部实现术语');
});
