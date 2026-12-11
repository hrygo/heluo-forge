#!/usr/bin/env node
/**
 * #246 建包前宿主预检探针（docs/design/plugins/forge-experts.md §5.1–§5.2）。
 *
 * 在独立临时工作区生成仅供取证的 `@heluo/forge-experts` Host + Client 夹具，
 * 由真实构建器产出中性企业底座及精确匹配其版本的夹具 peer，在隔离的 DSH profile 离线安装并验证组合。
 * 路由与 SSE、Client 单 bundle、storageDomain 重启回读是独立 SDK 接缝检查，不代表完整企业 Host 激活。
 *
 * 环境变量：
 *   DSH_BIN               目标 DSH CLI 路径（默认 `dsh`）
 *   FORGE_EXPERTS_TARGET  目标终端：`web`（默认）或 `desktop`
 *   DSH_APP               `FORGE_EXPERTS_TARGET=desktop` 时的桌面发行物路径
 *   FORGE_EXPERTS_PROFILE 目标 profile 覆盖（默认与 target 一致）
 *   DSH_NODE_MODULES      可选：显式指定已安装 DSH SDK 的 node_modules 目录
 *
 * 退出码：
 *   0  全部必要预检项 PASS
 *   1  至少一项预检项 FAIL
 *   2  目标启动器、终端或前置证据缺失（BLOCKED / NOT RUN）
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { auditReleaseClosure, npmLaunch } from '../lib/bundle-rules.mjs';
import { ENTERPRISE_BASE } from '../lib/forge-dependency-rules.mjs';
import { enterpriseGroupErrors } from '../lib/forge-gate-rules.mjs';
import { parsePatchBlocks } from '../lib/patch-layer-blocks.mjs';
import { resolveDshProbeHost } from '../lib/dsh-probe-runtime.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const buildNode = process.env.FORGE_EXPERTS_PROBE_NODE ?? process.execPath;
const builderScript = resolve(repo, 'scripts/build-enterprise-bundle.mjs');
const targetVersion = readFileSync(join(repo, '.dsh-version'), 'utf8').trim();
const EXPERTS = '@heluo/forge-experts';
const GATE = 'heluo-experts-preflight-gate';
const CHILD = 'forge-experts-preflight';
const readManifest = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
const baseVersion = readManifest(join(repo, 'packages', 'forge-enterprise')).version;
const baseVersionKey = `forgeEnterpriseBase@${baseVersion}`;

const VALID_TARGETS = new Set(['web', 'desktop']);
const target = (process.env.FORGE_EXPERTS_TARGET ?? 'web').trim().toLowerCase();
const dshBin = process.env.DSH_BIN ?? 'dsh';
const dshApp = process.env.DSH_APP ?? '';
const profile = (process.env.FORGE_EXPERTS_PROFILE ?? target).trim();

const workDir = mkdtempSync(join(resolve(tmpdir()), 'forge-experts-preflight-'));
const fixtureRoot = join(workDir, 'fixture-workspace');
const artifactDir = join(workDir, 'artifacts');
const installDir = join(workDir, 'installed-profile');
const dshHome = join(workDir, 'dsh-home');
const storageRoot = join(workDir, 'storage-root');
const evidencePath = join(tmpdir(), `forge-experts-host-preflight-${process.pid}-${Date.now()}.json`);

const isolatedEnv = {
  PATH: process.env.PATH,
  ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec } : {}),
  HOME: dshHome,
  USERPROFILE: dshHome,
  DSH_HOME: dshHome,
  DSH_TELEMETRY_DISABLED: '1',
  TMPDIR: workDir,
  TMP: workDir,
  TEMP: workDir,
  XDG_CONFIG_HOME: join(workDir, 'config'),
  XDG_CACHE_HOME: join(workDir, 'cache'),
  XDG_DATA_HOME: join(workDir, 'data'),
  npm_config_cache: join(workDir, 'npm-cache'),
  npm_config_userconfig: join(workDir, 'empty-npmrc'),
  npm_config_registry: 'http://127.0.0.1:9',
  pnpm_config_store_dir: join(workDir, 'pnpm-store'),
};

const evidence = {
  probe: 'forge-experts-host-preflight',
  issue: '#246',
  startedAt: new Date().toISOString(),
  scope: 'real neutral base + synthetic Experts archive/profile composition; isolated SDK seam with substituted connection, web route and base services; NOT full enterprise Host or Delegra auth evidence',
  env: {
    target,
    profile,
    dshBin,
    dshApp: dshApp || null,
    targetVersion,
    platform: `${process.platform}-${process.arch}`,
    node: process.version,
  },
  artifact: null,
  checks: [],
};

function record(id, status, detail = {}) {
  evidence.checks.push({ id, status, detail });
  const tag = status.padEnd(7, ' ');
  console.log(`${tag} ${id}${status === 'PASS' ? '' : ` ${JSON.stringify(detail)}`}`);
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function writeFixtureWorkspace() {
  const pkgDir = join(fixtureRoot, 'packages', 'forge-experts');
  mkdirSync(join(pkgDir, 'src'), { recursive: true });
  mkdirSync(join(pkgDir, 'locale'), { recursive: true });

  const manifest = {
    name: EXPERTS,
    version: '0.0.0-preflight.1',
    private: true,
    type: 'module',
    icon: './icon.svg',
    description: 'Preflight fixture for Forge Experts DSH host verification (#246)',
    engines: { dsh: `>=${targetVersion}` },
    main: './src/index.mjs',
    exports: {
      '.': './src/index.mjs',
      './package.json': './package.json',
      './client': './client.js',
      './locale/*.json': './locale/*.json',
      './icon': './icon.svg',
    },
    files: ['src', 'client.js', 'locale', 'icon.svg', 'cordis.patch.yml', 'README.md'],
    peerDependencies: { [ENTERPRISE_BASE]: 'workspace:*', react: '>=18' },
    peerDependenciesMeta: { react: { optional: true } },
    dsh: {
      client: { platform: 'web', immediately: true, inject: [] },
      bundle: { patch: './cordis.patch.yml' },
    },
  };

  // The fixture builder only reads the base's source pin here. The base archive
  // itself is built separately from the repository, never from this metadata stub.
  const baseDir = join(fixtureRoot, 'packages', 'forge-enterprise');
  mkdirSync(baseDir, { recursive: true });
  writeFileSync(join(baseDir, 'package.json'), JSON.stringify({ name: ENTERPRISE_BASE, version: baseVersion }));
  writeFileSync(join(pkgDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(
    join(pkgDir, 'cordis.patch.yml'),
    [
      '# Preflight-only patch layer for @heluo/forge-experts (#246).',
      '- insert:',
      `    - id: ${GATE}`,
      '      name: cordis:group',
      '      group: true',
      `      inject: { forgeEnterpriseBase: true, '${baseVersionKey}': true }`,
      '      config:',
      `        - id: ${CHILD}`,
      `          name: '${EXPERTS}'`,
      '          config: {}',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(pkgDir, 'locale', 'en.json'),
    `${JSON.stringify({ meta: { title: 'Expert Agents (Preflight)', description: 'Host preflight fixture' } }, null, 2)}\n`,
  );
  writeFileSync(
    join(pkgDir, 'locale', 'zh.json'),
    `${JSON.stringify({ meta: { title: '专家智能体（预检）', description: '宿主预检夹具' } }, null, 2)}\n`,
  );
  writeFileSync(
    join(pkgDir, 'icon.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="currentColor"/></svg>\n',
  );
  writeFileSync(
    join(pkgDir, 'README.md'),
    '# @heluo/forge-experts (preflight fixture)\n\nTemporary preflight artifact generated by `scripts/probe/run-forge-experts-host-preflight.mjs`.\n',
  );

  // Host module: probes webServer, connection, storageDomain, SSE, and clean disposal.
  const hostSource = `import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const name = 'forge-experts-preflight';
export const inject = ['webServer', 'connection'];

const API_PREFIX = '/api/forge-experts-preflight';
const REQUEST_HEADER = 'x-forge-experts-preflight';

function prefKey({ instanceId, orgId, issuer, subject, expertId }) {
  return createHash('sha256')
    .update(JSON.stringify([instanceId, orgId, issuer, subject, expertId]))
    .digest('hex');
}

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function createFallbackJsonStore(dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'forge_experts_v1.json');
  const readAll = () => {
    if (!existsSync(file)) return {};
    try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }
  };
  return {
    source: 'fallback-atomic-json',
    file,
    async get(key) { return readAll()[key] ?? null; },
    async set(key, value) {
      const next = { ...readAll(), [key]: value };
      const tmp = join(dir, \`.forge_experts_v1.\${process.pid}.\${Date.now()}.tmp\`);
      writeFileSync(tmp, JSON.stringify(next, null, 2));
      renameSync(tmp, file);
      return value;
    },
    async close() {},
  };
}

export async function apply(ctx, config = {}) {
  const scopeEpoch = 1;
  let viewVersion = 1;
  const sseClients = new Set();
  const storageDir = config.storageDir ?? process.env.FORGE_EXPERTS_PREFLIGHT_STORAGE_DIR ?? null;

  let store = null;
  let storageKind = 'none';
  const hostStorage = typeof ctx.get === 'function' ? ctx.get('storageDomain') : ctx.storageDomain;
  if (hostStorage && typeof hostStorage.open === 'function') {
    // Real DSH contract: open(DomainSpec) -> Domain, records via domain.table().
    const domain = await hostStorage.open({
      name: 'forge_experts',
      version: 1,
      tables: { preferences: { valueSchema: { parse: (value) => value } } },
    });
    const table = typeof domain?.table === 'function' ? domain.table('preferences') : null;
    if (table) {
      storageKind = domain.source === 'fixture-domain-adapter' ? 'fixture-domain-adapter' : 'host-storageDomain';
      store = {
        source: storageKind,
        async get(key) { return table.get(key) ?? null; },
        async set(key, value) {
          await table.put(key, value);
          return value;
        },
        async close() { await domain.close?.(); },
      };
    }
  }
  if (!store && storageDir) {
    store = createFallbackJsonStore(storageDir);
    storageKind = store.source;
  }

  const broadcast = (event) => {
    const frame = \`data: \${JSON.stringify(event)}\\n\\n\`;
    for (const res of sseClients) {
      try { res.write(frame); } catch { sseClients.delete(res); }
    }
  };

  const checkConnection = (req) => {
    const conn = typeof ctx.get === 'function' ? ctx.get('connection') : ctx.connection;
    if (!conn || typeof conn.requestRejection !== 'function') return undefined;
    return conn.requestRejection({ headers: req?.headers ?? {} });
  };

  const handler = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (!url.pathname.startsWith(API_PREFIX)) return false;

    const rejected = checkConnection(req);
    if (rejected) {
      sendJson(res, rejected, { error: { code: 'EXPERT_UNAUTHENTICATED' } });
      return true;
    }

    if (url.pathname === \`\${API_PREFIX}/health\` && req.method === 'GET') {
      sendJson(res, 200, { ok: true, scopeEpoch, viewVersion, storageKind });
      return true;
    }

    if (url.pathname === \`\${API_PREFIX}/events\` && req.method === 'GET') {
      res.statusCode = 200;
      res.setHeader('content-type', 'text/event-stream; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      sseClients.add(res);
      res.write(\`data: \${JSON.stringify({ type: 'ready', scopeEpoch, viewVersion })}\\n\\n\`);
      req.on?.('close', () => sseClients.delete(res));
      return true;
    }

    if (url.pathname.startsWith(\`\${API_PREFIX}/preferences/\`)) {
      const expertId = decodeURIComponent(url.pathname.slice(\`\${API_PREFIX}/preferences/\`.length));
      const key = prefKey({
        instanceId: 'preflight-instance',
        orgId: 'preflight-org',
        issuer: 'https://iam.preflight.example',
        subject: 'preflight-user',
        expertId,
      });
      if (req.method === 'GET') {
        const record = store ? await store.get(key) : null;
        sendJson(res, 200, {
          expertId,
          enabled: record?.enabled ?? false,
          revision: record?.revision ?? 0,
          viewVersion,
          storageKind,
        });
        return true;
      }
      if (req.method === 'PUT') {
        if (req.headers?.[REQUEST_HEADER] !== '1') {
          sendJson(res, 403, { error: { code: 'EXPERT_REQUEST_HEADER_REQUIRED' } });
          return true;
        }
        if (!store) {
          sendJson(res, 503, { error: { code: 'EXPERT_STORAGE_UNAVAILABLE' } });
          return true;
        }
        const body = await readJsonBody(req);
        const current = await store.get(key);
        const next = {
          enabled: Boolean(body?.enabled),
          revision: (current?.revision ?? 0) + 1,
          updatedAt: new Date().toISOString(),
        };
        await store.set(key, next);
        viewVersion += 1;
        broadcast({ type: 'preference-updated', expertId, scopeEpoch, viewVersion });
        sendJson(res, 200, { expertId, ...next, viewVersion, storageKind });
        return true;
      }
    }

    sendJson(res, 404, { error: { code: 'EXPERT_NOT_FOUND' } });
    return true;
  };

  let unregisterRoute = null;
  const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : ctx.webServer;
  if (webServer && typeof webServer.register === 'function') {
    // DSH webServer.register takes one WebRoute ({ kind, path, handler }).
    unregisterRoute = webServer.register({ kind: 'prefix', path: API_PREFIX, handler });
  }

  const service = {
    name,
    storageKind,
    handleRequest: handler,
    getState: () => ({ scopeEpoch, viewVersion, storageKind, sseClientCount: sseClients.size }),
  };
  ctx.provide?.('forgeExpertsPreflight', service);

  // Cordis collects cleanup through ctx.effect; it does not emit a 'dispose' event.
  ctx.effect?.(() => async () => {
    if (typeof unregisterRoute === 'function') unregisterRoute();
    for (const res of sseClients) {
      try { res.end(); } catch { /* closing */ }
    }
    sseClients.clear();
    if (store) await store.close();
  });
}
`;
  writeFileSync(join(pkgDir, 'src', 'index.mjs'), hostSource);

  // Client single bundle (P1): registers settings.section and optional inputTriggers source.
  const clientSource = `window.__ModuleLoader__.load({
  id: '@heluo/forge-experts',
  factory(require) {
    // §1 包装与常量
    const React = require('react');
    const h = React.createElement;
    const SECTION_ID = 'forge-experts-preflight';

    // §2 视图
    function ExpertsPreflightPanel() {
      return h('div', { 'data-testid': 'forge-experts-preflight-panel' }, 'Forge Experts Preflight');
    }

    // §3 出口
    return {
      inject: ['slots'],
      apply(ctx) {
        const disposers = [];
        if (ctx.slots && typeof ctx.slots.inject === 'function') {
          const disposeSection = ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: SECTION_ID,
            order: 25,
            label: () => '专家智能体',
          }, ExpertsPreflightPanel));
          if (typeof disposeSection === 'function') disposers.push(disposeSection);
        }
        const triggers = typeof ctx.get === 'function' ? ctx.get('inputTriggers') : ctx.inputTriggers;
        if (triggers && typeof triggers.registerSource === 'function') {
          const disposeTrigger = triggers.registerSource({
            id: 'forge-experts-preflight-mentions',
            trigger: '@',
            label: '专家智能体',
            query: async () => [],
          });
          if (typeof disposeTrigger === 'function') disposers.push(disposeTrigger);
        }
        ctx.effect?.(() => () => {
          for (const dispose of disposers.splice(0)) {
            try { dispose(); } catch { /* best effort */ }
          }
        });
      },
    };
  },
});
`;
  writeFileSync(join(pkgDir, 'client.js'), clientSource);
}

function buildPreflightTarball(id, entry, source) {
  const destination = join(artifactDir, entry.split('/')[1]);
  const run = spawnSync(
    buildNode,
    [builderScript, '--root', source, '--entry', entry, destination],
    { cwd: workDir, env: { ...isolatedEnv, ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, encoding: 'utf8', timeout: 60_000 },
  );
  if (run.status !== 0) {
    record(id, 'FAIL', {
      exitCode: run.status,
      error: run.error?.message,
      stderr: (run.stderr ?? '').trim(),
      stdout: (run.stdout ?? '').trim(),
    });
    return null;
  }
  let built;
  try {
    built = JSON.parse(run.stdout);
  } catch (error) {
    record(id, 'FAIL', { error: `invalid builder JSON: ${error.message}` });
    return null;
  }
  const ok = [built.manifest, built.sums, built.tarball].every((path) => typeof path === 'string' && existsSync(path))
    && sha256File(built.tarball) === built.sha256;
  record(id, ok ? 'PASS' : 'FAIL', { version: built.version, files: built.files, sha256: built.sha256 });
  return ok ? built : null;
}

function buildPreflightPair() {
  writeFixtureWorkspace();
  writeFileSync(join(workDir, 'empty-npmrc'), '');
  mkdirSync(dshHome, { recursive: true });
  const enterpriseBase = buildPreflightTarball('build-enterprise-base-tarball', ENTERPRISE_BASE, repo);
  if (!enterpriseBase) return null;
  const experts = buildPreflightTarball('build-standalone-tarball', EXPERTS, fixtureRoot);
  if (!experts) return null;
  evidence.artifact = { ...experts, enterpriseBase };
  return { experts, enterpriseBase };
}

function installTarballsOffline({ experts, enterpriseBase }) {
  mkdirSync(installDir, { recursive: true });
  writeFileSync(join(installDir, 'package.json'), '{"name":"forge-experts-preflight-profile","private":true}\n');
  try {
    const { command, prefix } = npmLaunch(buildNode);
    execFileSync(command,
      [...prefix, '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error', 'install', enterpriseBase.tarball, experts.tarball],
      { cwd: installDir, env: isolatedEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 },
    );
  } catch (error) {
    record('offline-tarball-install', 'FAIL', { error: error.message });
    return null;
  }
  const expertsDir = join(installDir, 'node_modules', EXPERTS);
  const baseDir = join(installDir, 'node_modules', ENTERPRISE_BASE);
  const installed = [baseDir, expertsDir].every((dir) => existsSync(join(dir, 'package.json')));
  const closureErrors = installed ? [baseDir, expertsDir].flatMap((dir) => auditReleaseClosure(dir, { allowInstalledBinLinks: true })) : [];
  const base = installed ? readManifest(baseDir) : null;
  const expert = installed ? readManifest(expertsDir) : null;
  const exactBase = installed && base.name === ENTERPRISE_BASE && base.forgeEnterprise?.contractVersion === 1
    && base.version === enterpriseBase.version && expert.name === EXPERTS && expert.version === experts.version
    && expert.peerDependencies?.[ENTERPRISE_BASE] === base.version
    && expert.peerDependenciesMeta?.[ENTERPRISE_BASE]?.optional !== true;
  const gateErrors = installed
    ? enterpriseGroupErrors(EXPERTS, readFileSync(join(expertsDir, 'cordis.patch.yml'), 'utf8'), base.version)
    : [];
  const ok = exactBase && closureErrors.length === 0 && gateErrors.length === 0;
  record('offline-tarball-install', ok ? 'PASS' : 'FAIL', { installed, exactBase, closureErrors, gateErrors });
  return ok ? expertsDir : null;
}

async function verifyClientSingleBundleContract(installedPkgDir) {
  const clientPath = join(installedPkgDir, 'client.js');
  const source = readFileSync(clientPath, 'utf8');
  const importsSrc = /\bimport\s+.*src\//u.test(source) || /require\(['"]\.\/src\//u.test(source);
  let loadedDef = null;
  const slotsRegistered = [];
  const triggersRegistered = [];
  let triggerDisposed = false;
  const previousWindow = globalThis.window;
  try {
    globalThis.window = {
      __ModuleLoader__: {
        load(def) { loadedDef = def; },
      },
    };
    const runner = new Function(source);
    runner();
    const exported = loadedDef?.factory((dep) => {
      if (dep === 'react') return { createElement: (type, props, ...children) => ({ type, props, children }) };
      throw new Error(`unexpected client require: ${dep}`);
    });
    const disposeHandlers = [];
    const fakeCtx = {
      slots: {
        inject(slotName, fn) {
          fn();
          return () => {};
        },
        register(meta, component) {
          slotsRegistered.push({ ...meta, hasComponent: typeof component === 'function' });
          return () => {};
        },
      },
      inputTriggers: {
        registerSource(spec) {
          triggersRegistered.push(spec);
          return () => { triggerDisposed = true; };
        },
      },
      effect(register) {
        const disposer = register();
        if (typeof disposer === 'function') disposeHandlers.push(disposer);
      },
    };
    exported?.apply?.(fakeCtx);
    for (const fn of disposeHandlers) fn();
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
  const ok = !importsSrc
    && loadedDef?.id === '@heluo/forge-experts'
    && slotsRegistered.some((item) => item.name === 'settings.section' && item.id === 'forge-experts-preflight')
    && triggersRegistered.some((item) => item.trigger === '@' && item.id === 'forge-experts-preflight-mentions')
    && triggerDisposed;
  record('client-bundle-slot-and-trigger-contract', ok ? 'PASS' : 'FAIL', {
    importsSrc,
    moduleId: loadedDef?.id ?? null,
    slots: slotsRegistered.map((item) => ({ name: item.name, id: item.id })),
    triggers: triggersRegistered.map((item) => ({ id: item.id, trigger: item.trigger })),
    triggerDisposed,
  });
}

function invokeMockHttp(handler, { method, url, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const reqHandlers = new Map();
    const req = {
      method,
      url,
      headers,
      on(event, fn) { reqHandlers.set(event, fn); },
    };
    const resHeaders = {};
    const chunks = [];
    const res = {
      statusCode: 200,
      setHeader(k, v) { resHeaders[k.toLowerCase()] = v; },
      write(chunk) { chunks.push(String(chunk)); },
      end(chunk = '') {
        if (chunk) chunks.push(String(chunk));
        resolve({ statusCode: res.statusCode, headers: resHeaders, body: chunks.join('') });
      },
    };
    Promise.resolve(handler(req, res))
      .then(() => {
        if (method === 'GET' && url.endsWith('/events')) {
          resolve({ statusCode: res.statusCode, headers: resHeaders, body: chunks.join(''), close: () => reqHandlers.get('close')?.() });
        }
      })
      .catch(reject);
    if (body !== null) {
      queueMicrotask(() => {
        reqHandlers.get('data')?.(Buffer.from(JSON.stringify(body)));
        reqHandlers.get('end')?.();
      });
    }
  });
}

/**
 * An npm-installed CLI resolves its SDK from the real package directory: with a
 * pnpm store the `.bin` entry is a symlink and its dependencies live beside the
 * real `@deepseek-ai/dsh` package, so requiring from the emplacement itself
 * yields nothing.
 */
function sdkAnchor(location) {
  if (location.kind !== 'node-cli') return location.anchor;
  const cliDirectory = dirname(realpathSync(location.anchor));
  // A package manager shim sits in `.bin`; the SDK's dependencies are siblings of
  // the real package, so prefer that manifest over the shim path.
  for (const candidate of [
    join(cliDirectory, '..', '@deepseek-ai', 'dsh', 'package.json'),
    join(cliDirectory, '@deepseek-ai', 'dsh', 'package.json'),
  ]) {
    if (existsSync(candidate)) return realpathSync(candidate);
  }
  let directory = cliDirectory;
  for (let depth = 0; depth < 8; depth += 1) {
    const manifest = join(directory, 'package.json');
    if (existsSync(manifest)) {
      try {
        if (JSON.parse(readFileSync(manifest, 'utf8')).name === '@deepseek-ai/dsh') return manifest;
      } catch { /* keep walking */ }
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return location.anchor;
}

async function verifyTargetHostActivation(installedPkgDir, hostLocation) {
  const hostRequire = createRequire(pathToFileURL(sdkAnchor(hostLocation)));
  const load = (name) => import(pathToFileURL(hostRequire.resolve(name)).href);

  // 1. Check SDK package resolution sources (storageDomain / zod / cordis)
  const resolvedSources = {};
  for (const pkgName of ['@deepseek-ai/cordis', '@deepseek-ai/cordis-plugin-loader', '@deepseek-ai/dsh-app-boot', '@deepseek-ai/dsh-storage-domain', 'zod']) {
    try {
      resolvedSources[pkgName] = relative(dirname(hostLocation.anchor), hostRequire.resolve(pkgName));
    } catch {
      resolvedSources[pkgName] = null;
    }
  }
  const hasCoreSdk = Boolean(resolvedSources['@deepseek-ai/cordis'] && resolvedSources['@deepseek-ai/cordis-plugin-loader'] && resolvedSources['@deepseek-ai/dsh-app-boot']);
  record('host-sdk-export-resolution', hasCoreSdk ? 'PASS' : 'BLOCKED', {
    sdkLayout: hostLocation.kind,
    resolvedSources,
  });
  if (!hasCoreSdk) {
    record('host-runtime-routes-sse-and-unload', 'NOT RUN', { reason: 'core DSH SDK exports unavailable' });
    record('host-storage-domain-restart-readback', 'NOT RUN', { reason: 'core DSH SDK exports unavailable' });
    return;
  }

  const [
    { Context },
    { default: Loader, Group },
    { PluginPackages, createRuntimeResolution },
    storageHubModule,
    storageJsonModule,
    storageDomainModule,
  ] = await Promise.all([
    load('@deepseek-ai/cordis'),
    load('@deepseek-ai/cordis-plugin-loader'),
    load('@deepseek-ai/dsh-app-boot'),
    load('@deepseek-ai/dsh-storage'),
    load('@deepseek-ai/dsh-storage-json'),
    load('@deepseek-ai/dsh-storage-domain'),
  ]);
  // These packages export `{ Config, apply, inject, name }` without a default
  // for the backends, and a class as default for the hub; Cordis accepts either
  // a function or an object carrying `apply`.
  const asPlugin = (module) => (typeof module.default === 'function' || typeof module.default?.apply === 'function'
    ? module.default
    : module);

  const installedRealPath = realpathSync(installedPkgDir);
  const sdkRequire = createRequire(hostRequire.resolve('@deepseek-ai/dsh-app-boot'));
  const patch = sdkRequire('js-yaml').load(readFileSync(join(installedRealPath, 'cordis.patch.yml'), 'utf8'));
  const gate = patch[0]?.insert?.find(({ id }) => id === GATE);
  if (gate?.config?.length !== 1 || gate.config[0].id !== CHILD || gate.config[0].name !== EXPERTS) {
    throw new Error('the installed fixture must carry its single real gated child');
  }
  const pkgRequire = createRequire(pathToFileURL(join(installedRealPath, 'package.json')));
  const entryPath = pkgRequire.resolve(EXPERTS);
  const escaped = relative(installedRealPath, entryPath).startsWith('..') || isAbsolute(relative(installedRealPath, entryPath));

  // Two isolated SDK contexts reopen the shipped JSON domain at the same storageRoot.
  const openHostOnce = async () => {
    const ctx = new Context();
    const registeredRoutes = new Map();
    const resolution = await createRuntimeResolution({
      installAnchor: hostRequire.resolve('@deepseek-ai/dsh/package.json'),
      home: dshHome,
      profile: {
        dir: installDir,
        layers: [{ packageName: EXPERTS, packageDir: installedRealPath }],
        skippedBundles: [],
      },
    });
    await ctx.plugin(PluginPackages, { resolution }).await();
    await ctx.plugin(Loader, { baseUrl: pathToFileURL(join(installedRealPath, 'cordis.patch.yml')).href }).await();
    ctx.loader.builtins.group = Group;
    // The SDK harness uses substitutes for routes, connection and base readiness.
    // The enterprise runtime itself is not booted here.
    ctx.provide('webServer', {
      register(route) {
        if (!route || typeof route.path !== 'string' || typeof route.handler !== 'function') {
          throw new TypeError('fixture webServer: register(route) needs { kind, path, handler }');
        }
        registeredRoutes.set(route.path, route.handler);
        return () => registeredRoutes.delete(route.path);
      },
    });
    ctx.provide('connection', {
      requestRejection(request) {
        if (request?.headers?.['x-dsh-test-auth'] !== 'ok') return 401;
        return undefined;
      },
    });
    mkdirSync(storageRoot, { recursive: true });
    // Real storage seam: the shipped hub, JSON backend and domain facility are
    // mounted as-is, so DomainSpec validation, KvTable semantics and the
    // single-open rule come from the host implementation rather than a stub.
    mkdirSync(join(storageRoot, 'json'), { recursive: true });
    await ctx.plugin(asPlugin(storageHubModule), {}).await();
    await ctx.plugin(asPlugin(storageJsonModule), { root: join(storageRoot, 'json') }).await();
    await ctx.plugin(asPlugin(storageDomainModule), { backend: 'json' }).await();

    const options = structuredClone(gate);
    options.config[0].config = { ...options.config[0].config, storageDir: storageRoot };
    const stubBase = Object.freeze({ contractVersion: 1, version: baseVersion });
    ctx.provide('forgeEnterpriseBase', stubBase);
    await ctx.loader.create(options);
    await ctx.loader.await();
    const waitedForExactBase = ctx.get('forgeExpertsPreflight') === undefined && registeredRoutes.size === 0
      && ![...ctx.loader.entries()].some((entry) => entry.options.id === CHILD);
    ctx.provide(baseVersionKey, stubBase);
    await ctx.loader.await();
    return { ctx, registeredRoutes, waitedForExactBase };
  };

  let host1;
  let host2;
  try {
    host1 = await openHostOnce();
    const handler = host1.registeredRoutes.get('/api/forge-experts-preflight');
    const unauth = await invokeMockHttp(handler, { method: 'GET', url: '/api/forge-experts-preflight/health' });
    const health = await invokeMockHttp(handler, { method: 'GET', url: '/api/forge-experts-preflight/health', headers: { 'x-dsh-test-auth': 'ok' } });
    const sse = await invokeMockHttp(handler, { method: 'GET', url: '/api/forge-experts-preflight/events', headers: { 'x-dsh-test-auth': 'ok' } });
    const putNoHeader = await invokeMockHttp(handler, {
      method: 'PUT',
      url: '/api/forge-experts-preflight/preferences/exp-001',
      headers: { 'x-dsh-test-auth': 'ok' },
      body: { enabled: true },
    });
    const putOk = await invokeMockHttp(handler, {
      method: 'PUT',
      url: '/api/forge-experts-preflight/preferences/exp-001',
      headers: { 'x-dsh-test-auth': 'ok', 'x-forge-experts-preflight': '1' },
      body: { enabled: true },
    });
    sse.close?.();

    // Removed rows no longer appear in Loader.await(); drain their fibers explicitly.
    const gateFiber = host1.ctx.loader.resolve(GATE).fiber;
    const childFiber = host1.ctx.loader.resolve(CHILD).fiber;
    host1.ctx.loader.remove(GATE);
    await gateFiber.await();
    await childFiber.await();
    await host1.ctx.loader.await();
    const unloadedCleanly = host1.registeredRoutes.size === 0 && host1.ctx.get('forgeExpertsPreflight') === undefined;
    await host1.ctx.fiber.dispose();
    const host1Waited = host1.waitedForExactBase;
    host1 = null;

    // Boot fresh host2 pointing to the exact same storageRoot to prove restart readback.
    host2 = await openHostOnce();
    const handler2 = host2.registeredRoutes.get('/api/forge-experts-preflight');
    const readback = await invokeMockHttp(handler2, {
      method: 'GET',
      url: '/api/forge-experts-preflight/preferences/exp-001',
      headers: { 'x-dsh-test-auth': 'ok' },
    });
    const parsedPut = JSON.parse(putOk.body);
    const parsedReadback = JSON.parse(readback.body);
    const routesOk = !escaped && host1Waited && host2.waitedForExactBase
      && unauth.statusCode === 401
      && health.statusCode === 200
      && sse.statusCode === 200
      && sse.body.includes('"type":"ready"')
      && putNoHeader.statusCode === 403
      && putOk.statusCode === 200
      && parsedPut.enabled === true
      && parsedPut.revision === 1
      && unloadedCleanly;

    record('host-runtime-routes-sse-and-unload', routesOk ? 'PASS' : 'FAIL', {
      scope: 'native SDK group with stand-ins for enterprise services, routes, and connection',
      waitedForExactBase: host1Waited && host2.waitedForExactBase,
      unauthStatus: unauth.statusCode,
      healthStatus: health.statusCode,
      sseReadyFrame: sse.body.includes('"type":"ready"'),
      putNoHeaderStatus: putNoHeader.statusCode,
      putRevision: parsedPut.revision,
      unloadedCleanly,
      entryEscaped: escaped,
      hint: routesOk ? undefined : 'inspect the loader entry state and registeredRoutes keys above; a non-activating fixture shows up as handler is not a function',
    });

    const hostStorageSeam = parsedReadback.storageKind === 'host-storageDomain';
    const readbackOk = readback.statusCode === 200 && parsedReadback.enabled === true && parsedReadback.revision === 1;
    if (hostStorageSeam) {
      record('host-storage-domain-restart-readback', readbackOk ? 'PASS' : 'FAIL', {
        scope: 'sequential SDK fixture contexts in one process, not a full DSH restart',
        restartReadback: { enabled: parsedReadback.enabled, revision: parsedReadback.revision },
      });
    } else {
      record('host-storage-domain-restart-readback', 'NOT RUN', {
        reason: 'the harness supplies a contract-shaped fixture storage adapter, not the host storageDomain; the DomainSpec/KvTable shape is exercised but the host seam is unproven',
        storageKind: parsedReadback.storageKind,
        fixtureReadback: { enabled: parsedReadback.enabled, revision: parsedReadback.revision, expected: readbackOk },
      });
    }
  } catch (error) {
    record('host-runtime-routes-sse-and-unload', 'FAIL', { error: error?.stack ?? String(error) });
    record('host-storage-domain-restart-readback', 'NOT RUN', { reason: 'host activation did not complete' });
  } finally {
    if (host1) await host1.ctx.fiber.dispose().catch(() => {});
    if (host2) await host2.ctx.fiber.dispose().catch(() => {});
  }
}

function recordWorkingTree(statusAtStart) {
  if (!statusAtStart?.ok) {
    record('repository-working-tree-untouched', 'NOT RUN', { reason: 'git status unavailable in current worktree environment' });
    return;
  }
  const statusAtEnd = readGitStatus();
  record('repository-working-tree-untouched', statusAtEnd.ok && statusAtStart.output === statusAtEnd.output ? 'PASS' : 'FAIL');
}

function readGitStatus() {
  try {
    return { ok: true, output: execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
  } catch (error) {
    return { ok: false, error: error?.message ?? String(error) };
  }
}

function runTargetCli(args, timeout) {
  let desktop;
  try {
    desktop = resolveDshProbeHost({ dsh: dshBin });
  } catch {
    desktop = null;
  }
  const useElectron = Boolean(desktop?.cliEntry);
  return spawnSync(useElectron ? desktop.runtime : dshBin, useElectron ? ['--expose-internals', desktop.cliEntry, ...args] : args, {
    cwd: workDir,
    env: useElectron ? { ...isolatedEnv, ELECTRON_RUN_AS_NODE: '1' } : isolatedEnv,
    encoding: 'utf8',
    timeout,
  });
}

function composeTargetProfile({ experts, enterpriseBase }) {
  const run = (...args) => runTargetCli(args, 60_000);
  const succeeded = (stage, result) => {
    if (result.status === 0) return true;
    record(stage, 'FAIL', { exitCode: result.status, error: result.error?.message, stderr: result.stderr?.trim() });
    return false;
  };
  const template = profile === 'web' ? [] : ['--from-default-profile', 'web'];
  if (!succeeded('target-profile-dump-config', run('--profile', profile, ...template, '--dump-config'))) return;
  const dir = join(dshHome, 'profiles', profile);
  const official = readManifest(dir).dsh?.profile?.bundles;
  if (!Array.isArray(official) || official.length === 0 || official.some((name) => [ENTERPRISE_BASE, EXPERTS].includes(name))) {
    record('target-profile-dump-config', 'FAIL', { reason: 'expected a fresh native template before installing Forge' });
    return;
  }
  if (!succeeded('target-profile-offline-install', run('plugin', '--profile', profile, 'add', enterpriseBase.tarball, experts.tarball, '--offline', '--ignore-scripts'))) return;
  const resolvedBaseVersion = readManifest(join(dir, 'node_modules', ENTERPRISE_BASE)).version;
  const resolvedPeer = readManifest(join(dir, 'node_modules', EXPERTS)).peerDependencies?.[ENTERPRISE_BASE];
  const exactBase = resolvedBaseVersion === enterpriseBase.version && resolvedPeer === resolvedBaseVersion;
  record('target-profile-offline-install', exactBase ? 'PASS' : 'FAIL', { resolvedBaseVersion, resolvedPeer });
  if (!exactBase) return;
  const selected = readManifest(dir);
  const bundles = [...official, ENTERPRISE_BASE, EXPERTS];
  selected.dsh.profile.bundles = bundles;
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(selected, null, 2)}\n`);
  const result = run('--profile', profile, '--dump-config');
  if (!succeeded('target-profile-dump-config', result)) return;

  const text = result.stdout;
  const tree = parsePatchBlocks(text);
  const gates = tree.blocks.filter(({ id }) => id === GATE);
  const [gate] = gates;
  const gateText = gate ? tree.lines.slice(gate.start + 1, gate.end).join('\n') : '';
  const children = parsePatchBlocks(gateText).blocks;
  const gateComposed = gates.length === 1 && gate.name === 'cordis:group'
    && gateText.includes('forgeEnterpriseBase: true') && gateText.includes(`${baseVersionKey}: true`)
    && children.length === 1 && children[0].id === CHILD && children[0].name === EXPERTS
    && !tree.blocks.some(({ id, name }) => id === CHILD || name === EXPERTS);
  const baseComposed = tree.blocks.filter(({ id, name }) => id === 'heluo-enterprise-base' && name === ENTERPRISE_BASE).length === 1
    && tree.blocks.filter(({ id, name }) => id === 'heluo-policy' && name === '@heluo/forge-policy').length === 1
    && tree.blocks.filter(({ id, name }) => id === 'heluo-iam' && name === '@heluo/forge-iam').length === 1;
  const observedHostServices = {
    webServer: /dsh-host-webserver|^\s*- id: webserver$/mu.test(text),
    connection: /dsh-client-connection|dsh-host-connection/u.test(text),
    storageDomain: /dsh-storage-domain|dsh-storage-json/u.test(text),
    uiSettings: /dsh-client-ui-settings/u.test(text),
    uiInputTrigger: /dsh-client-ui-input-trigger/u.test(text),
  };
  const missingServices = Object.keys(observedHostServices).filter((name) => !observedHostServices[name]);
  record('target-profile-dump-config', !gateComposed || !baseComposed ? 'FAIL' : missingServices.length > 0 ? 'BLOCKED' : 'PASS', {
    scope: 'native CLI composition only; rows are not live services',
    bundles,
    gateComposed,
    baseComposed,
    observedHostServices,
    missingServices,
    stderr: result.stderr?.trim().slice(0, 500) || undefined,
  });
}

async function main() {
  statusAtStart = { ...readGitStatus(), captured: true };

  if (!VALID_TARGETS.has(target)) {
    record('target-selection', 'FAIL', { target, expected: [...VALID_TARGETS] });
    return;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(profile)) {
    record('target-selection', 'FAIL', { reason: 'invalid profile name' });
    return;
  }

  // An Electron-based DSH keeps its SDK inside an ASAR that only the Electron
  // runtime can load. Re-enter before running any check so the parent neither
  // repeats the work nor writes a partial evidence file.
  try {
    const probeHost = resolveDshProbeHost({ dsh: dshBin, modules: process.env.DSH_NODE_MODULES });
    if (probeHost.runtime !== null && realpathSync(process.execPath) !== probeHost.runtime) {
      const child = spawnSync(
        probeHost.runtime,
        ['--expose-internals', fileURLToPath(import.meta.url), ...process.argv.slice(2)],
        { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', FORGE_EXPERTS_PROBE_NODE: buildNode }, stdio: 'inherit' },
      );
      reentered = true;
      process.exitCode = child.status ?? 2;
      return;
    }
  } catch {
    // Unresolved host SDKs are reported by host-sdk-export-resolution below.
  }

  // SDK modules loaded in this process must place their native cache in the same scratch area.
  for (const key of ['TMPDIR', 'TMP', 'TEMP']) process.env[key] = workDir;
  record('target-selection', 'PASS', { target, profile });
  if (target === 'desktop' && (!dshApp || !existsSync(dshApp))) {
    record('desktop-app-present', 'BLOCKED', {
      reason: 'FORGE_EXPERTS_TARGET=desktop requires DSH_APP pointing to an existing desktop distribution',
      dshApp: dshApp || null,
    });
    return;
  } else if (target === 'desktop') {
    record('desktop-app-present', 'PASS', { dshApp });
    // `dsh --profile desktop` is rejected by the CLI ("managed exclusively by the
    // Electron application"), and DSH_APP activation is not implemented here.
    // Recording FAIL would blame the profile for a harness gap.
    record('desktop-activation', 'BLOCKED', {
      reason: 'desktop distribution activation is not implemented by this probe; DSH_APP is only checked for presence',
      dshApp,
    });
    record('target-profile-dump-config', 'NOT RUN', { reason: 'desktop activation not implemented' });
    record('host-sdk-export-resolution', 'NOT RUN', { reason: 'desktop activation not implemented' });
    record('host-runtime-routes-sse-and-unload', 'NOT RUN', { reason: 'desktop activation not implemented' });
    record('host-storage-domain-restart-readback', 'NOT RUN', { reason: 'desktop activation not implemented' });
    const desktopBuilt = buildPreflightPair();
    if (desktopBuilt) {
      const desktopInstalled = installTarballsOffline(desktopBuilt);
      if (desktopInstalled) await verifyClientSingleBundleContract(desktopInstalled);
    }
    return;
  }

  // Step 1: Build both archives via the release builder, only Experts is synthetic.
  const built = buildPreflightPair();
  if (!built) return;

  // Step 2: Clean offline install & release closure audit
  const installedPkgDir = installTarballsOffline(built);
  if (!installedPkgDir) return;

  // Step 3: Verify Client single bundle contract (settings.section + inputTriggers.registerSource)
  await verifyClientSingleBundleContract(installedPkgDir);

  // Step 4: Locate target DSH CLI & verify profile dump-config composition
  const versionRun = runTargetCli(['--version'], 20_000);
  if (versionRun.error || versionRun.status !== 0) {
    record('dsh-cli-available', 'BLOCKED', {
      dshBin,
      error: versionRun.error?.message ?? (versionRun.stderr ?? '').trim(),
      hint: `Supply DSH_BIN=/path/to/dsh (${targetVersion}) to execute target host probes`,
    });
    record('target-profile-dump-config', 'NOT RUN', { reason: 'DSH CLI unavailable' });
    record('host-sdk-export-resolution', 'NOT RUN', { reason: 'DSH CLI unavailable' });
    record('host-runtime-routes-sse-and-unload', 'NOT RUN', { reason: 'DSH CLI unavailable' });
    record('host-storage-domain-restart-readback', 'NOT RUN', { reason: 'DSH CLI unavailable' });
    return;
  }

  const dshVersion = (versionRun.stdout ?? '').trim();
  evidence.env.dshVersion = dshVersion;
  const versionMatches = dshVersion === targetVersion;
  record('dsh-cli-available', 'PASS', {
    dshVersion,
    targetVersion,
    matchesTargetVersion: versionMatches,
  });
  // 宿主接缝与独立 profile 的行为不锁定单一宿主版本：版本不符时继续取证，只把
  // 「目标版本一致性」单列出来，避免用其它版本的 PASS 冒充目标版本证据。
  record('target-version-pin', versionMatches ? 'PASS' : 'NOT RUN', {
    dshVersion,
    targetVersion,
    matchesTargetVersion: versionMatches,
    reason: versionMatches
      ? undefined
      : `在 ${dshVersion} 上完成了同构接缝取证；目标版本 ${targetVersion} 的实机证据仍缺失`,
    hint: versionMatches ? undefined : `install ${targetVersion} or point DSH_BIN at it to close the target-version evidence gap`,
  });
  evidence.evidenceScope = versionMatches
    ? { hostVersion: dshVersion, targetVersion, matchesTarget: true }
    : {
      hostVersion: dshVersion,
      targetVersion,
      matchesTarget: false,
      note: '宿主运行时接缝与独立 profile 行为在非目标版本上取证；目标版本一致性未证，不据此宣称 §5.2 已满足。',
    };

  let hostLocation = null;
  try {
    hostLocation = resolveDshProbeHost({ dsh: dshBin, modules: process.env.DSH_NODE_MODULES });
  } catch (error) {
    record('host-sdk-export-resolution', 'BLOCKED', { error: error.message });
  }

  // Select the two actual installed bundles after all official template layers.
  composeTargetProfile(built);

  if (hostLocation) {
    await verifyTargetHostActivation(installedPkgDir, hostLocation);
  } else {
    record('host-runtime-routes-sse-and-unload', 'NOT RUN', { reason: 'host SDK location unresolved' });
    record('host-storage-domain-restart-readback', 'NOT RUN', { reason: 'host SDK location unresolved' });
  }

}

let reentered = false;
let statusAtStart = { ok: false, error: 'git status not read' };
try {
  await main();
} catch (error) {
  record('preflight-exception', 'FAIL', { error: error?.stack ?? String(error) });
} finally {
  try {
    if (!reentered) {
      // The Electron child owns evidence and exit status, including early exits.
      recordWorkingTree(statusAtStart);
      evidence.finishedAt = new Date().toISOString();
      const counts = { PASS: 0, FAIL: 0, BLOCKED: 0, 'NOT RUN': 0 };
      for (const { status } of evidence.checks) counts[status] += 1;
      evidence.summary = counts;
      writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
      console.log(`preflight: PASS=${counts.PASS} FAIL=${counts.FAIL} BLOCKED=${counts.BLOCKED} NOT_RUN=${counts['NOT RUN']}`);
      console.log(`preflight: evidence ${evidencePath}`);
      process.exitCode = counts.FAIL > 0 ? 1 : counts.BLOCKED > 0 || counts['NOT RUN'] > 0 ? 2 : 0;
    }
  } finally {
    // Each invocation owns its mkdtemp directory; the evidence lives outside it.
    rmSync(workDir, { recursive: true, force: true });
  }
}
