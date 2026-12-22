/**
 * 装配冒烟：用假 ctx 走一遍 `apply`，把"装配期才炸"的问题挡在内网之前。
 *
 * 真实宿主里 `apply` 抛异常等于整条 entry 消失，插件与 6 个工具一起不见，
 * `--dump-config` 也看不出来。所以这一层要覆盖的是：**配置缺失时也别炸**。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { apply, name, inject } from '../src/index.mjs';
import { createDocsApi, toNodeRoute } from '../src/http.mjs';

const GOOD_CONFIG = {
  ksoBaseUrl: 'http://kso.example.com',
  appId: 'app-1',
};

function fakeCredentials(initial) {
  let record = initial;
  return {
    async readRecord() {
      return record;
    },
    async modifyRecord(_key, mutate) {
      record = await mutate(record);
      return record;
    },
    async deleteRecord() {
      record = undefined;
    },
    /** 直接塞一条授权记录：用于"已经登录、但缺密钥"这类要先过 token 闸门的用例。 */
    async _seed(next) {
      record = next;
    },
    // 密钥引用名 → 值。CS 下线后这个 seam 唯一的用途就是取 APPKEY。
    async resolve(refName) {
      return { value: refName === 'docs_appKey' ? 'unit-key-test' : '', source: 'env' };
    },
  };
}

function fakeCtx(services = {}) {
  const tools = [];
  const routes = [];
  const effects = [];
  return {
    logger: { info() {}, warn() {}, error() {} },
    get: (key) => services[key] ?? null,
    inject: (deps, callback) => {
      const list = Array.isArray(deps) ? deps : [deps];
      if (!list.every((dep) => services[dep])) return () => {};
      const dispose = callback(Object.fromEntries(list.map((dep) => [dep, services[dep]])));
      return typeof dispose === 'function' ? dispose : () => {};
    },
    effect: (fn) => {
      const dispose = fn();
      if (typeof dispose === 'function') effects.push(dispose);
      return dispose;
    },
    provide() {},
    _tools: tools,
    _routes: routes,
    _effects: effects,
  };
}

function services(overrides = {}) {
  return {
    credentials: fakeCredentials(undefined),
    tools: {
      register(def) {
        servicesRef.tools.push(def);
        return () => {};
      },
    },
    webServer: {
      register(options) {
        servicesRef.routes.push(options);
        return () => {};
      },
    },
    ...overrides,
  };
}

// 让 register 的闭包能写到同两个数组里
const servicesRef = { tools: [], routes: [] };

function fakeConnection() {
  return {
    admit(req) {
      return req.headers['x-test-rejection']
        ? { rejection: Number(req.headers['x-test-rejection']) }
        : { peer: { principal: { kind: 'owner' } } };
    },
  };
}

function freshServices() {
  const tools = [];
  const routes = [];
  servicesRef.tools = tools;
  servicesRef.routes = routes;
  return {
    credentials: fakeCredentials(undefined),
    tools: { register: (def) => { tools.push(def); return () => {}; } },
    webServer: { register: (options) => { routes.push(options); return () => {}; } },
    connection: fakeConnection(),
    'connection.authentication': { authenticate: () => null },
    _tools: tools,
    _routes: routes,
  };
}

test('导出形状符合 Cordis 插件约定', () => {
  assert.equal(name, 'forge-wps');
  assert.deepEqual(inject, [], 'inject 必须为空，依赖全走动态绑定');
  assert.equal(typeof apply, 'function');
});

test('配置完整时注册 6 个工具并挂载数据端点', () => {
  const svc = freshServices();
  const ctx = fakeCtx(svc);
  const api = apply(ctx, GOOD_CONFIG);

  assert.equal(svc._tools.length, 6);
  assert.deepEqual(svc._tools.map((d) => d.name).sort(), [
    'forge_docs_download',
    'forge_docs_list',
    'forge_docs_meta',
    'forge_docs_search',
    'forge_docs_upload',
    'forge_docs_whoami',
  ]);
  assert.equal(svc._routes.length, 1);
  assert.equal(svc._routes[0].kind, 'prefix');
  assert.equal(svc._routes[0].path, '/api/forge-docs');
  assert.equal(svc._routes[0].auth, 'anonymous', '处理器自行经 connection.admit 校验，需显式声明 anonymous 才不会被宿主提前拦截');
  assert.equal(typeof svc._routes[0].handler, 'function');
  assert.equal(api, undefined, 'apply 不得返回业务对象：Cordis 会把返回值当 effect 校验，普通对象导致整条 entry 启动失败');
});

test('配置缺失时仍然注册 6 个工具——否则插件会从宿主里整条消失', async () => {
  const svc = freshServices();
  const ctx = fakeCtx(svc);
  apply(ctx, { ksoBaseUrl: 'http://kso.example.com' });

  assert.equal(svc._tools.length, 6, '工具必须照常注册');
  const search = svc._tools.find((d) => d.name === 'forge_docs_search');
  const value = await search.execute({ keyword: 'x' });
  assert.equal(value.ok, false);
  assert.equal(value.code, 'DOCS_CONFIG_INCOMPLETE');
  assert.match(value.message, /appId/u);
});

test('缺凭据服务时工具仍可用可报错，不抛装配异常', async () => {
  const svc = freshServices();
  const ctx = fakeCtx({ tools: svc.tools, webServer: svc.webServer });
  apply(ctx, GOOD_CONFIG);

  assert.equal(svc._tools.length, 6);
  const who = svc._tools.find((d) => d.name === 'forge_docs_whoami');
  const value = await who.execute({});
  assert.equal(value.ok, false);
  assert.equal(value.reason, 'CREDENTIALS_UNAVAILABLE');
});

test('单个工具注册失败不影响其余几个', () => {
  let calls = 0;
  const tools = [];
  const ctx = fakeCtx({
    credentials: fakeCredentials(undefined),
    tools: {
      register(def) {
        calls += 1;
        if (calls === 2) throw new Error('该工具名被占用');
        tools.push(def);
        return () => {};
      },
    },
    webServer: { register: () => () => {} },
  });
  apply(ctx, GOOD_CONFIG);
  // 6 个工具里第 2 个注册失败，其余 5 个必须照常挂上。
  assert.equal(tools.length, 5);
});

test('卸载只关回环与缓存，不清 token', () => {
  const svc = freshServices();
  const ctx = fakeCtx(svc);
  apply(ctx, GOOD_CONFIG);
  // effect 收集到的 disposer 逐个调用，不应抛异常
  for (const dispose of ctx._effects) {
    assert.doesNotThrow(() => dispose());
  }
});

test('数据端点：status 在未登录时给 disconnected，而不是报错', async () => {
  const svc = freshServices();
  const ctx = fakeCtx(svc);
  apply(ctx, GOOD_CONFIG);

  const route = svc._routes[0];
  let payload = null;
  const req = { method: 'GET', url: '/api/forge-docs/status', headers: {} };
  const res = {
    writeHead() {},
    end(text) {
      payload = JSON.parse(text);
    },
  };
  await route.handler(req, res);
  assert.equal(payload.ok, true);
  assert.equal(payload.value.connected, false);
  assert.equal(payload.value.state, 'disconnected');
  assert.equal(payload.value.site, GOOD_CONFIG.ksoBaseUrl);
});

test('数据端点：只允许本机所有者，其余按 connection.admit 回 401/403/503', async () => {
  const call = async ({ withoutConnection = false, admit = null, headers = {} } = {}) => {
    const svc = freshServices();
    if (withoutConnection) {
      delete svc.connection;
      delete svc['connection.authentication'];
    }
    if (admit) svc.connection = { admit };
    const ctx = fakeCtx(svc);
    apply(ctx, GOOD_CONFIG);
    let status = 0;
    let payload = null;
    await svc._routes[0].handler(
      { method: 'GET', url: '/api/forge-docs/status', headers },
      { writeHead(s) { status = s; }, end(text) { payload = JSON.parse(text); } },
    );
    return { status, payload };
  };

  const other = await call({ admit: () => ({ peer: { principal: { kind: 'user' } } }) });
  assert.equal(other.status, 403);
  assert.equal(other.payload.ok, false);
  assert.equal(other.payload.error.code, 'DOCS_FORBIDDEN');

  const unauthenticated = await call({ admit: () => ({ rejection: 401 }) });
  assert.equal(unauthenticated.status, 401);
  assert.equal(unauthenticated.payload.error.code, 'DOCS_AUTH_REQUIRED');

  const asyncAdmit = await call({ admit: async () => ({ peer: { principal: { kind: 'owner' } } }) });
  assert.equal(asyncAdmit.status, 503, 'admit 返回 Promise 视为不可用，fail closed');

  const missing = await call({ withoutConnection: true });
  assert.equal(missing.status, 503, '没有 connection 服务时不得退化成只看凭据');
  assert.equal(missing.payload.error.code, 'DOCS_HOST_UNAVAILABLE');
  assert.equal(JSON.stringify(missing.payload).includes(GOOD_CONFIG.appId), false);
});

test('数据端点：未知路由回 404 而不是 200 空对象', async () => {
  const api = createDocsApi({
    config: GOOD_CONFIG,
    broker: { async status() { return {}; }, async disconnect() {} },
    login: { async begin() { return {}; }, result: () => null, isPending: () => false },
    oauth: { async probe() { return { keyPresent: true }; } },
  });
  const out = await api.dispatch({ method: 'GET', pathname: '/api/forge-docs/nope' });
  assert.equal(out.status, 404);
  assert.equal(out.body.ok, false);
});

test('数据端点不返回 token 字段', async () => {
  const api = createDocsApi({
    config: GOOD_CONFIG,
    broker: {
      async status() {
        return { connected: true, state: 'connected', userName: '张三', expiresAt: 123, accessToken: 'MUST-NOT-LEAK' };
      },
    },
    login: { async begin() { return {}; }, result: () => null, isPending: () => false },
    oauth: { async probe() { return { keyPresent: true }; } },
  });
  const out = await api.dispatch({ method: 'GET', pathname: '/api/forge-docs/status' });
  assert.equal(JSON.stringify(out.body).includes('MUST-NOT-LEAK'), false);
});

test('toNodeRoute 对超长请求体回 413，不收下再说', async () => {
  const api = createDocsApi({
    config: GOOD_CONFIG,
    broker: { async status() { return {}; }, async disconnect() {} },
    login: { async begin() {}, result: () => null, isPending: () => false },
    oauth: { async probe() { return { keyPresent: true }; } },
  });
  const handler = toNodeRoute(api);
  const big = Buffer.alloc(9 * 1024, 0x61);
  const req = (async function* gen() {
    yield big;
  })();
  req.method = 'POST';
  req.url = '/api/forge-docs/login';
  req.headers = {};
  let status = 0;
  const res = { writeHead(s) { status = s; }, end() {} };
  await handler(req, res);
  assert.equal(status, 413);
});

// ---- 本地就绪：CS 下线后没有"向谁要配置"这一步 --------------------------------

test('/healthz 只查本地：密钥在不在，不发任何请求', async () => {
  const svc = freshServices();
  const ctx = fakeCtx(svc);
  apply(ctx, GOOD_CONFIG);

  let payload = null;
  await svc._routes[0].handler(
    { method: 'GET', url: '/api/forge-docs/healthz', headers: {} },
    { writeHead() {}, end(text) { payload = JSON.parse(text); } },
  );

  assert.equal(payload.ok, true, JSON.stringify(payload));
  assert.equal(payload.value.local.keyPresent, true);
  assert.equal(payload.value.local.site, 'http://kso.example.com');
  assert.equal(payload.value.local.appId, 'app-1');
  // 这是浏览器可读的响应：密钥只能回布尔
  assert.equal(JSON.stringify(payload).includes('unit-key-test'), false);
});

test('/healthz 在密钥缺失时明确说 keyPresent=false，而不是假装就绪', async () => {
  const svc = freshServices();
  svc.credentials = {
    ...svc.credentials,
    async resolve() { return { value: '' }; },
  };
  const ctx = fakeCtx(svc);
  apply(ctx, GOOD_CONFIG);

  let payload = null;
  await svc._routes[0].handler(
    { method: 'GET', url: '/api/forge-docs/healthz', headers: {} },
    { writeHead() {}, end(text) { payload = JSON.parse(text); } },
  );

  assert.equal(payload.ok, true, JSON.stringify(payload));
  assert.equal(payload.value.local.keyPresent, false);
});

test('缺密钥时工具报 DOCS_KEY_MISSING，并指明白可由员工包安装写入凭据库', async () => {
  const svc = freshServices();
  const seed = svc.credentials._seed;
  svc.credentials = {
    ...svc.credentials,
    async resolve() { return { value: '' }; },
    _seed: seed,
  };
  // 先让它处于"已登录"状态：否则先撞到 DOCS_NOT_LOGGED_IN，测不到签名那一步
  await svc.credentials._seed({
    kind: 'grant',
    payload: {
      v: 1, accessToken: 'at-live', refreshToken: 'rt-live', status: 'ok', expiresAt: Date.now() + 3600_000,
      site: GOOD_CONFIG.ksoBaseUrl, appId: GOOD_CONFIG.appId,
    },
  });
  const ctx = fakeCtx(svc);
  apply(ctx, GOOD_CONFIG);

  const search = svc._tools.find((d) => d.name === 'forge_docs_search');
  const value = await search.execute({ keyword: 'x' });
  assert.equal(value.ok, false);
  assert.equal(value.code, 'DOCS_KEY_MISSING');
  // 文案必须给出下一步动作，否则用户会去查网络
  assert.match(value.message, /员工包/u);
  assert.match(value.message, /凭据库/u);
});

/**
 * 装配层的 `lazy()` 代理是白名单：工具能调到哪些 kso 方法，由它逐个列出。
 * 新增一个客户端方法（比如 `listDrives`）却忘了加进代理，类型检查不报、单测也过，
 * 只有真机上第一次列目录时炸 `is not a function`。这条用例就是防这个漂移。
 */
test('装配层的 kso 代理覆盖工具实际调用的每个方法', async () => {
  const { readFile } = await import('node:fs/promises');
  const toolsSrc = await readFile(new URL('../src/tools.mjs', import.meta.url), 'utf8');
  const indexSrc = await readFile(new URL('../src/index.mjs', import.meta.url), 'utf8');

  const used = new Set(
    [...toolsSrc.matchAll(/\bkso\.([A-Za-z][A-Za-z0-9]*)\(/gu)].map((m) => m[1]),
  );
  assert.ok(used.size >= 3, '应至少解析出 whoami / listDrives / listChildren');

  const block = indexSrc.match(/lazy\('kso',\s*\[([^\]]*)\]/u);
  assert.ok(block, '找不到 kso 代理的方法列表');
  for (const method of used) {
    assert.ok(block[1].includes(`'${method}'`), `代理缺 ${method}，真机会报 is not a function`);
  }
});


test('配置里出现 testAppKey 时拒绝：密钥不进入配置，只认凭据库里的员工包密钥', async () => {
  const svc = freshServices();
  svc.credentials = {
    ...svc.credentials,
    async resolve() { return { value: '' }; },
  };
  const ctx = fakeCtx(svc);
  apply(ctx, { ...GOOD_CONFIG, testAppKey: 'unit-key-embedded-test-only' });

  assert.equal(svc._tools.length, 6, '拒绝配置也不许让工具消失');

  let payload = null;
  await svc._routes[0].handler(
    { method: 'GET', url: '/api/forge-docs/healthz', headers: {} },
    { writeHead() {}, end(text) { payload = JSON.parse(text); } },
  );
  assert.equal(payload.ok, false);
  assert.equal(payload.error.code, 'DOCS_CONFIG_INVALID');
  assert.match(payload.error.message, /testAppKey 已移除/u);
  // 密钥值本身绝不能出现在响应或错误文案里
  assert.equal(JSON.stringify(payload).includes('unit-key-embedded-test-only'), false);

  const search = svc._tools.find((d) => d.name === 'forge_docs_search');
  const value = await search.execute({ keyword: 'x' });
  assert.equal(value.ok, false);
  assert.equal(value.code, 'DOCS_CONFIG_INVALID');
});


// ---- 壳内登录会话复用（受信打开）：装配层接线 ------------------------------

async function freePort() {
  const srv = createServer();
  await new Promise((resolve, reject) => {
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', resolve);
  });
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

async function postLogin(svc) {
  let payload = null;
  const req = (async function* empty() {})();
  req.method = 'POST';
  req.url = '/api/forge-docs/login';
  req.headers = {};
  await svc._routes[0].handler(
    req,
    { writeHead() {}, end(text) { payload = JSON.parse(text); } },
  );
  return payload;
}

test('POST /login：经 ctx.iam.openTrusted 在壳内登录会话打开授权页', async () => {
  const port = await freePort();
  const asks = [];
  const svc = freshServices();
  svc.iam = {
    getSession: () => ({ signedIn: true, principal: { issuer: 'iam', subject: 'u-1' } }),
    openTrusted: async (request) => {
      asks.push(request);
      return { opened: true, origin: GOOD_CONFIG.ksoBaseUrl };
    },
  };
  const ctx = fakeCtx(svc);
  apply(ctx, {
    ...GOOD_CONFIG,
    loopbackPort: port,
    redirectUri: `http://127.0.0.1:${port}/callback`,
  });
  try {
    const payload = await postLogin(svc);
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.value.openedVia, 'trusted');
    assert.equal(payload.value.port, port);
    assert.match(payload.value.authorizeUrl, /^http:\/\/kso\.example\.com\/openapi\/oauth2\/auth\?/u);
    assert.equal(asks.length, 1);
    assert.equal(asks[0].pluginId, '@heluo/forge-plugin-wps');
    assert.equal(asks[0].url, payload.value.authorizeUrl);
    assert.ok(asks[0].reason.length > 0 && asks[0].reason.length <= 64);
  } finally {
    for (const dispose of ctx._effects) dispose();
  }
});

test('POST /login：没有 iam 或旧宿主缺 openTrusted 时回退浏览器路径', async () => {
  const port = await freePort();
  const svc = freshServices();
  const ctx = fakeCtx(svc);
  apply(ctx, {
    ...GOOD_CONFIG,
    loopbackPort: port,
    redirectUri: `http://127.0.0.1:${port}/callback`,
  });
  try {
    const payload = await postLogin(svc);
    assert.equal(payload.ok, true, JSON.stringify(payload));
    assert.equal(payload.value.openedVia, 'browser');
    assert.match(payload.value.authorizeUrl, /^http:\/\/kso\.example\.com\/openapi\/oauth2\/auth\?/u);
  } finally {
    for (const dispose of ctx._effects) dispose();
  }
});
