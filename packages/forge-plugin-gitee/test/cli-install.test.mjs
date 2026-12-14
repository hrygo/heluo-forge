import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { GH_PACKAGE_NAME, classifyFailure, createCliInstaller, resolveInstallPlan } from '../src/cli-install.mjs';
import { GITEE_CONFIG_ROUTE, GITEE_INSTALL_ROUTE, GITEE_REQUEST_HEADER, createGiteeApi, toNodeRoute } from '../src/http.mjs';
import { SELFCHECK_REASONS, createSelfCheck, isGitHubCliOutput } from '../src/selfcheck.mjs';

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
    const raw = dictionaries.gitee?.zh?.[key] ?? key;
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
      tree = expand(mod.GiteeSection({ t }));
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

  return { settle };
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

test('resolveInstallPlan 使用 @zyfp-cli/gh 与 --allow-build', () => {
  const ctx = {
    get: (key) => (key === 'profileContext'
      ? {
          dir: '/tmp/dsh/profiles/web',
          packageManager: { command: process.execPath, args: ['/opt/dsh/pnpm.cjs'] },
        }
      : undefined),
  };
  const plan = resolveInstallPlan({ ctx, env: {} });
  assert.equal(plan.mode, 'profile-pm');
  assert.deepEqual(plan.args, ['/opt/dsh/pnpm.cjs', 'add', `--allow-build=${GH_PACKAGE_NAME}`, GH_PACKAGE_NAME]);
});

test('classifyFailure 不会把日志里的普通数字 401/403 误判为认证失败', () => {
  const msg = classifyFailure({ code: 2, stderr: 'received 4010 bytes from 4032ms ago', stdout: '' });
  assert.ok(!msg.includes('认证失败'), `不应误判为认证失败，实际：${msg}`);
  assert.ok(msg.includes('退出码 2'));

  const authMsg = classifyFailure({ code: 1, stderr: 'HTTP 403 Forbidden', stdout: '' });
  assert.ok(authMsg.includes('认证失败'));
});

test('isGitHubCliOutput 区分 GitHub CLI 与 Gitee CLI', () => {
  assert.equal(isGitHubCliOutput('gh version 2.106.0 (2026-11-25)\nhttps://github.com/cli/cli/releases/tag/v2.106.0'), true);
  assert.equal(isGitHubCliOutput('gh version gitee-cli 1.0.6'), false);
});

test('selfcheck 命中 GitHub CLI 时判为 not-gitee-cli', async () => {
  const checker = createSelfCheck({
    run: async () => ({
      exitCode: 0,
      stdout: 'gh version 2.106.0 (2026-11-25)\nhttps://github.com/cli/cli/releases/tag/v2.106.0\n',
      stderr: '',
      durationMs: 5,
    }),
  });
  const report = await checker.check({ bin: '/opt/homebrew/bin/gh', form: 'native', spawnable: true });
  assert.equal(report.ok, false);
  assert.equal(report.reason, SELFCHECK_REASONS.NOT_GITEE_CLI);
});

test('createCliInstaller 安装 @zyfp-cli/gh 后同时检查 spawnable 与 selfcheck.ok', async () => {
  let step = 0;
  const install = createCliInstaller({
    ctx: { get: () => ({ dir: '/tmp/web' }) },
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    onInstalled: () => {
      step += 1;
      if (step === 1) {
        return {
          snapshot: { entries: { cliPath: { origin: 'default', spawnable: false } } },
          selfcheck: { ok: false, reason: 'no-entry' },
        };
      }
      if (step === 2) {
        return {
          snapshot: { entries: { cliPath: { origin: 'default', spawnable: true } } },
          selfcheck: { ok: false, reason: SELFCHECK_REASONS.NOT_GITEE_CLI },
        };
      }
      return {
        snapshot: { entries: { cliPath: { origin: 'default', spawnable: true } } },
        selfcheck: { ok: true, reason: SELFCHECK_REASONS.OK },
      };
    },
  });

  const notSpawnable = await install();
  assert.equal(notSpawnable.ok, false);
  assert.equal(notSpawnable.code, 'GITEE_INSTALL_INCOMPLETE');

  const wrongCli = await install();
  assert.equal(wrongCli.ok, false);
  assert.equal(wrongCli.code, 'GITEE_INSTALL_INCOMPLETE');

  const ready = await install();
  assert.equal(ready.ok, true);
  assert.equal(ready.snapshot.entries.cliPath.spawnable, true);
});

test('HTTP GET /config 支持异步快照校验（剔除 GitHub CLI 后返回缺失状态）与 /config/install 门禁', async () => {
  const api = createGiteeApi({
    access: { snapshot: () => ({ entries: { cliPath: { origin: 'default', spawnable: true } } }), save: async () => ({}) },
    snapshot: async () => ({
      entries: { cliPath: { origin: 'default', tool: 'gh', spawnable: false, bin: null, reason: 'not-found' } },
    }),
    install: async () => ({ ok: true, snapshot: { entries: { cliPath: { origin: 'default', spawnable: true } } } }),
  });
  const route = toNodeRoute(api);

  const cfgRes = {};
  await route({ method: 'GET', url: GITEE_CONFIG_ROUTE, headers: {} }, cfgRes);
  assert.equal(cfgRes.status, 200);
  const cfgBody = JSON.parse(cfgRes.body);
  assert.equal(cfgBody.entries.cliPath.spawnable, false);
  assert.equal(cfgBody.entries.cliPath.reason, 'not-found');

  const getRes = {};
  await route({ method: 'GET', url: GITEE_INSTALL_ROUTE, headers: {} }, getRes);
  assert.equal(getRes.status, 405);

  const noHeaderRes = {};
  await route({ method: 'POST', url: GITEE_INSTALL_ROUTE, headers: {}, body: '{}' }, noHeaderRes);
  assert.equal(noHeaderRes.status, 400);

  const okRes = {};
  await route({ method: 'POST', url: GITEE_INSTALL_ROUTE, headers: { [GITEE_REQUEST_HEADER]: '1' }, body: '{}' }, okRes);
  assert.equal(okRes.status, 200);
  assert.equal(JSON.parse(okRes.body).ok, true);
});

test('Gitee UI：缺失 gh 只显示「未找到 gh」及安装入口（不误报已自动找到/入口不存在）→ 失败可重试 → 成功原地更新', async () => {
  const ui = createUiRunner();
  const missingSnapshot = {
    revision: 'rev-1',
    writable: { ok: true },
    entries: {
      cliPath: {
        origin: 'default',
        tool: 'gh',
        value: 'gh',
        override: null,
        inherited: null,
        spawnable: false,
        bin: null,
        reason: 'not-found',
      },
      timeoutMs: { origin: 'default', value: 20000, override: null, inherited: null },
    },
  };
  const readySnapshot = {
    revision: 'rev-2',
    writable: { ok: true },
    entries: {
      cliPath: {
        origin: 'default',
        tool: 'gh',
        value: 'gh',
        override: null,
        inherited: null,
        spawnable: true,
        bin: '/profile/node_modules/@zyfp-cli/gh/bin/gh.exe',
        reason: null,
      },
      timeoutMs: { origin: 'default', value: 20000, override: null, inherited: null },
    },
  };

  let releaseInstall = null;
  let installAttempt = 0;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith('/api/forge-iam/')) return { ok: false, status: 404, json: async () => ({}) };
    if (String(url) === '/api/forge-gitee/config/install' && init.method === 'POST') {
      installAttempt += 1;
      if (installAttempt === 1) {
        return await new Promise((resolve) => {
          releaseInstall = () => resolve({
            ok: true,
            status: 200,
            json: async () => ({ ok: false, code: 'GITEE_INSTALL_FAILED', message: '无法连接企业内网源，请重试' }),
          });
        });
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, snapshot: readySnapshot }) };
    }
    return { ok: true, status: 200, json: async () => missingSnapshot };
  };

  try {
    let tree = await ui.settle();
    const initialText = textOf(tree);
    assert.ok(initialText.includes('未找到 gh'), '缺失 Gitee CLI 时应显示「未找到 gh」');
    assert.equal(initialText.includes('已自动找到 gh'), false, '缺失时不得显示「已自动找到 gh」');
    assert.equal(initialText.includes('入口不存在'), false, '默认缺失态不得再叠加显示「入口不存在」');
    const installBtn = collectNodes(tree).find((n) => n.type === 'button' && textOf(n) === '安装');
    assert.ok(installBtn, '应显示「安装」按钮');

    // 点击安装：显示进度并锁定操作
    installBtn.props.onClick();
    tree = await ui.settle();
    assert.ok(textOf(tree).includes('正在安装 @zyfp-cli/gh…'));
    const busyBtn = collectNodes(tree).find((n) => n.type === 'button' && textOf(n) === '安装中…');
    assert.equal(busyBtn?.props?.disabled, true);

    // 首次安装失败：展示原因并允许重试
    releaseInstall();
    tree = await ui.settle();
    assert.ok(textOf(tree).includes('无法连接企业内网源，请重试'));
    const retryBtn = collectNodes(tree).find((n) => n.type === 'button' && textOf(n) === '重试');
    assert.ok(retryBtn, '失败后应显示「重试」按钮');

    // 点击重试并成功：原地更新为已自动找到 gh 并隐藏按钮
    retryBtn.props.onClick();
    tree = await ui.settle();
    assert.ok(textOf(tree).includes('已自动找到 gh'));
    assert.equal(collectNodes(tree).some((n) => n.type === 'button' && ['安装', '重试', '安装中…'].includes(textOf(n))), false);
  } finally {
    globalThis.fetch = previousFetch;
  }
});
