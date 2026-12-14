import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { DOP_PACKAGE_NAME, classifyFailure, createCliInstaller, profileDirOf, resolveInstallPlan } from '../src/cli-install.mjs';
import { CLI_INSTALL_PATH, CLI_REQUEST_HEADER, createCliApi, toNodeRoute } from '../src/http.mjs';

const CLIENT_FILE = fileURLToPath(new URL('../client.js', import.meta.url));
const CLIENT_SOURCE = readFileSync(CLIENT_FILE, 'utf8');

function createUiRunner() {
  const frames = new Map();
  let currentFrame = null;
  let dirty = false;
  const ensureFrame = (key) => {
    let frame = frames.get(key);
    if (!frame) {
      frame = { slots: [], cursor: 0 };
      frames.set(key, frame);
    }
    return frame;
  };
  const react = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    Fragment: 'Fragment',
    useState(initial) {
      const frame = currentFrame;
      const index = frame.cursor++;
      if (!frame.slots[index]) frame.slots[index] = { value: typeof initial === 'function' ? initial() : initial };
      const slot = frame.slots[index];
      return [
        slot.value,
        (next) => {
          const value = typeof next === 'function' ? next(slot.value) : next;
          if (Object.is(value, slot.value)) return;
          slot.value = value;
          dirty = true;
        },
      ];
    },
    useRef(initial) {
      const frame = currentFrame;
      const index = frame.cursor++;
      if (!frame.slots[index]) frame.slots[index] = { ref: { current: initial } };
      return frame.slots[index].ref;
    },
    useEffect(fn, deps) {
      const frame = currentFrame;
      const index = frame.cursor++;
      const slot = frame.slots[index] ?? (frame.slots[index] = {});
      slot.fn = fn;
      const same = Array.isArray(deps) && Array.isArray(slot.deps) && deps.length === slot.deps.length && deps.every((d, i) => Object.is(d, slot.deps[i]));
      if (!slot.ran || !same) slot.pending = true;
      slot.deps = deps;
      slot.ran = true;
    },
    useCallback(fn, deps) {
      const frame = currentFrame;
      const index = frame.cursor++;
      const slot = frame.slots[index];
      const same = slot && Array.isArray(deps) && Array.isArray(slot.deps) && deps.length === slot.deps.length && deps.every((d, i) => Object.is(d, slot.deps[i]));
      if (same) return slot.fn;
      frame.slots[index] = { fn, deps };
      return fn;
    },
  };

  let definition = null;
  const dictionaries = {};
  const window = { __ModuleLoader__: { load: (def) => { definition = def; } } };
  new Function('window', 'require', CLIENT_SOURCE)(window, () => react);
  const mod = definition.factory(() => react);
  const t = (key, params) => {
    const raw = dictionaries.devops?.zh?.[key] ?? key;
    return typeof raw === 'string'
      ? raw.replace(/\{(\w+)\}/gu, (m, k) => (params && k in params ? String(params[k]) : m))
      : raw;
  };
  mod.apply({
    locale: { bind: () => t, register: (ns, dict) => { dictionaries[ns] = dict; } },
    slots: { inject: (_id, fn) => fn(), register: () => {} },
    effect: (fn) => fn(),
    get: () => null,
  });

  const expand = (node, path = 'root', index = 0) => {
    if (node === null || node === undefined || node === false) return null;
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map((c, i) => expand(c, path, i)).filter((c) => c !== null);
    if (typeof node.type === 'function') {
      const childKey = `${path}/${node.type.name || 'fn'}#${String(node.props?.key ?? index)}`;
      const prev = currentFrame;
      const frame = ensureFrame(childKey);
      frame.cursor = 0;
      currentFrame = frame;
      let out;
      try {
        out = node.type({ ...node.props, children: node.children });
      } finally {
        currentFrame = prev;
      }
      return expand(out, childKey, 0);
    }
    return {
      type: node.type,
      props: node.props,
      children: (node.children ?? []).map((c, i) => expand(c, path, i)).filter((c) => c !== null),
    };
  };

  let tree = null;
  const settle = async () => {
    for (let pass = 0; pass < 40; pass += 1) {
      currentFrame = ensureFrame('root');
      currentFrame.cursor = 0;
      dirty = false;
      tree = expand(mod.DevopsSection({ t }));
      for (const frame of frames.values()) {
        for (const slot of frame.slots) {
          if (slot?.pending) {
            slot.pending = false;
            slot.fn();
          }
        }
      }
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      if (!dirty) break;
    }
    return tree;
  };

  return { settle, tree: () => tree };
}

function collectNodes(node, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNodes(item, out);
    return out;
  }
  out.push(node);
  if (Array.isArray(node.children)) collectNodes(node.children, out);
  return out;
}

function textOf(node) {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return Array.isArray(node.children) ? node.children.map(textOf).join('') : '';
}

test('profileDirOf 同时兼容扁平 profileContext.dir 与嵌套 profileContext.profile.dir', () => {
  assert.equal(profileDirOf({ get: () => ({ dir: '/tmp/web-profile' }) }), '/tmp/web-profile');
  assert.equal(profileDirOf({ get: () => ({ profile: { dir: '/tmp/nested' } }) }), '/tmp/nested');
  assert.equal(profileDirOf({ get: () => null }), null);
});

test('resolveInstallPlan 沿用 profileContext.packageManager 安装 @zyfp-cli/dop', () => {
  const ctx = {
    get: (key) => (key === 'profileContext'
      ? {
          dir: '/tmp/dsh/profiles/web',
          name: 'web',
          packageManager: { command: process.execPath, args: ['/opt/dsh/pnpm.cjs'], env: { CUSTOM_ENV: '1' } },
        }
      : undefined),
  };
  const plan = resolveInstallPlan({ ctx, env: { PATH: '/usr/bin' } });
  assert.equal(plan.mode, 'profile-pm');
  assert.equal(plan.cwd, '/tmp/dsh/profiles/web');
  assert.equal(plan.bin, process.execPath);
  assert.deepEqual(plan.args, ['/opt/dsh/pnpm.cjs', 'add', `--allow-build=${DOP_PACKAGE_NAME}`, DOP_PACKAGE_NAME]);
  assert.equal(plan.env.CUSTOM_ENV, '1');
});

test('resolveInstallPlan 在仅有 profileContext.dir 时用 pnpm add，无 profile 时回落 npm install -g', () => {
  const withDir = resolveInstallPlan({ ctx: { get: () => ({ dir: '/tmp/web' }) }, env: {} });
  assert.equal(withDir.mode, 'profile-pnpm');
  assert.equal(withDir.cwd, '/tmp/web');
  assert.ok(withDir.args.join(' ').includes(`--allow-build=${DOP_PACKAGE_NAME}`));

  const standalone = resolveInstallPlan({ ctx: null, env: {} });
  assert.equal(standalone.mode, 'npm-global');
  assert.equal(standalone.cwd, undefined);
  assert.ok(standalone.args.join(' ').includes(DOP_PACKAGE_NAME));
});

test('classifyFailure 不会把日志里的普通数字 401/403 误判为认证失败', () => {
  const msg = classifyFailure({ code: 2, stderr: 'downloaded 4012 bytes on port 4030, unexpected EOF', stdout: '' });
  assert.ok(!msg.includes('认证失败'), `不应误判为认证失败，实际：${msg}`);
  assert.ok(msg.includes('退出码 2'));

  const authMsg = classifyFailure({ code: 1, stderr: 'ERR_PNPM_FETCH_401 HTTP 401 Unauthorized', stdout: '' });
  assert.ok(authMsg.includes('认证失败'));
});

test('createCliInstaller 成功时刷新快照并校验 ready 与 selfcheck，失败时脱敏且允许重试', async () => {
  let attempt = 0;
  const install = createCliInstaller({
    ctx: { get: () => ({ dir: '/tmp/web', packageManager: { command: process.execPath, args: ['pnpm.cjs'] } }) },
    exec: async () => {
      attempt += 1;
      if (attempt === 1) return { code: 1, stderr: 'ERR_PNPM_FETCH_401 unauthorized at /secret/path', stdout: '' };
      return { code: 0, stdout: 'added @zyfp-cli/dop', stderr: '' };
    },
    onInstalled: () => ({
      snapshot: { ready: true, entries: { dopBin: { origin: 'discovered', path: '/tmp/web/node_modules/.bin/dop' } } },
      selfcheck: { ok: attempt > 2 },
    }),
  });

  const failed = await install();
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'CLI_INSTALL_FAILED');
  assert.ok(!failed.message.includes('/secret/path'), '错误消息不得泄漏本机路径');

  const incomplete = await install();
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.code, 'CLI_INSTALL_INCOMPLETE');

  const succeeded = await install();
  assert.equal(succeeded.ok, true);
  assert.equal(succeeded.snapshot.ready, true);
});

test('createCliInstaller 并发调用时阻止重复安装', async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const install = createCliInstaller({
    exec: async () => {
      await gate;
      return { code: 0, stdout: '', stderr: '' };
    },
    onInstalled: () => ({ ready: true }),
  });

  const first = install();
  const second = await install();
  assert.equal(second.ok, false);
  assert.equal(second.code, 'INSTALL_IN_PROGRESS');
  release();
  const firstResult = await first;
  assert.equal(firstResult.ok, true);
});

test('HTTP /cli/install 门禁：只接受 POST + 同源头，GET 返回 405', async () => {
  const api = createCliApi({
    access: { snapshot: () => ({ ready: true }), save: async () => ({}) },
    install: async () => ({ ok: true, snapshot: { ready: true } }),
  });
  const route = toNodeRoute(api);

  const getRes = {};
  await route({ method: 'GET', url: CLI_INSTALL_PATH, headers: {} }, getRes);
  assert.equal(getRes.status, 405);

  const noHeaderRes = {};
  await route({ method: 'POST', url: CLI_INSTALL_PATH, headers: {}, body: '{}' }, noHeaderRes);
  assert.equal(noHeaderRes.status, 400);

  const okRes = {};
  await route({ method: 'POST', url: CLI_INSTALL_PATH, headers: { [CLI_REQUEST_HEADER]: '1' }, body: '{}' }, okRes);
  assert.equal(okRes.status, 200);
  assert.equal(JSON.parse(okRes.body).ok, true);
});

test('DevOps UI：缺失 dop 显示「安装」→ 安装中显示进度 → 失败可重试 → 成功后隐藏按钮并更新状态', async () => {
  const ui = createUiRunner();
  const missingSnapshot = {
    revision: 'rev-1',
    ready: false,
    writable: { ok: true },
    entries: {
      dopBin: { origin: 'missing', path: null, candidates: [], rejected: [] },
      timeoutMs: { origin: 'default', value: 20000 },
    },
  };
  const readySnapshot = {
    revision: 'rev-2',
    ready: true,
    writable: { ok: true },
    entries: {
      dopBin: { origin: 'discovered', path: '/profile/node_modules/.bin/dop', candidates: [{ path: '/profile/node_modules/.bin/dop' }], rejected: [] },
      timeoutMs: { origin: 'default', value: 20000 },
    },
  };

  let releaseInstall = null;
  let installAttempt = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith('/api/forge-iam/')) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    if (String(url) === '/api/forge-devops/cli/install' && init.method === 'POST') {
      installAttempt += 1;
      if (installAttempt === 1) {
        return await new Promise((resolve) => {
          releaseInstall = () => resolve({
            ok: true,
            status: 200,
            json: async () => ({ ok: false, code: 'CLI_INSTALL_FAILED', message: '无法连接企业内网源，请重试' }),
          });
        });
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, snapshot: readySnapshot }) };
    }
    return { ok: true, status: 200, json: async () => missingSnapshot };
  };

  try {
    let tree = await ui.settle();
    assert.ok(textOf(tree).includes('未找到 dop'));
    const installBtn = collectNodes(tree).find((n) => n.type === 'button' && textOf(n) === '安装');
    assert.ok(installBtn, '缺失 dop 时应在状态行旁显示「安装」按钮');

    // 点击安装：进入安装中进度态
    installBtn.props.onClick();
    tree = await ui.settle();
    assert.ok(textOf(tree).includes('正在安装 @zyfp-cli/dop…'));
    const busyBtn = collectNodes(tree).find((n) => n.type === 'button' && textOf(n) === '安装中…');
    assert.equal(busyBtn?.props?.disabled, true);

    // 首次安装失败：展示原因并允许重试
    releaseInstall();
    tree = await ui.settle();
    assert.ok(textOf(tree).includes('无法连接企业内网源，请重试'));
    const retryBtn = collectNodes(tree).find((n) => n.type === 'button' && textOf(n) === '重试');
    assert.ok(retryBtn, '失败后应显示「重试」按钮');

    // 点击重试并成功：原地更新为已自动找到并隐藏按钮
    retryBtn.props.onClick();
    tree = await ui.settle();
    assert.ok(textOf(tree).includes('dop 已自动找到'));
    assert.equal(collectNodes(tree).some((n) => n.type === 'button' && ['安装', '重试', '安装中…'].includes(textOf(n))), false);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('DevOps UI：手动指定路径缺失（origin=config）时不展示「安装」按钮', async () => {
  const ui = createUiRunner();
  const configMissing = {
    revision: 'rev-1',
    ready: false,
    writable: { ok: true },
    entries: {
      dopBin: { origin: 'config', path: '/custom/missing/dop', candidates: [], rejected: [] },
      timeoutMs: { origin: 'default', value: 20000 },
    },
  };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('/api/forge-iam/')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => configMissing };
  };
  try {
    const tree = await ui.settle();
    assert.equal(collectNodes(tree).some((n) => n.type === 'button' && textOf(n) === '安装'), false);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
