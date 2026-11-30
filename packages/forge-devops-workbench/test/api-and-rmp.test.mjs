import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { validateConfig } from '../src/shared/config.mjs';
import { createDopClient } from '../src/shared/dop-client.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';
import { createPreferencesStore } from '../src/shared/preferences.mjs';
import { createRmpClient, extractTkCookie } from '../src/shared/rmp-sso.mjs';
import { sanitizeTrustedPortalUrl } from '../src/shared/url-safety.mjs';
import { createOverviewApi } from '../src/domains/overview/api.mjs';
import { createWorkbenchService } from '../src/service.mjs';

const MOCK_SERVER_SCRIPT = resolve(
  fileURLToPath(new URL('../../../scripts/probe/mock-dop-server.mjs', import.meta.url)),
);

async function startMockServerProcess(t, envOverrides = {}) {
  const child = spawn(process.execPath, [MOCK_SERVER_SCRIPT], {
    env: {
      ...process.execPath ? process.env : {},
      ...process.env,
      MOCK_DOP_PORT: '0',
      MOCK_DOP_TOKEN: 'mock-dop-token,mock-refreshed-token',
      ...envOverrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(() => {
    if (!child.killed) child.kill();
  });

  const baseUrl = await new Promise((resolveUrl, reject) => {
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Mock server startup timeout: ${stderr}`)), 8000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
      const m = /(http:\/\/127\.0\.0\.1:\d+)/u.exec(stdout);
      if (m) {
        clearTimeout(timer);
        resolveUrl(m[1]);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Mock server exited prematurely (${code}): ${stderr}`));
    });
  });

  return baseUrl;
}

test('DOP adapter sends bare Authorization header, projects myProfile, and refreshes once on 403', async (t) => {
  const baseUrl = await startMockServerProcess(t);

  let tokenCalls = 0;
  const dop = createDopClient({
    apiBaseUrl: baseUrl,
    requestTimeoutMs: 5000,
    async getToken({ forceRefresh }) {
      tokenCalls += 1;
      if (tokenCalls === 1 && !forceRefresh) return 'expired-token-triggers-403';
      return 'mock-dop-token';
    },
  });

  const profile = await dop.getMyProfile();
  assert.equal(tokenCalls, 2);
  assert.ok(profile.loginCode);
  assert.ok(profile.name);
  // 确保 4.77 MB 全量 teams 等未投影键被彻底剔除
  assert.equal('teams' in profile, false);

  // IAM 刷新 1 次后仍 403 -> UPSTREAM_AUTH_DENIED
  let failRefreshCalls = 0;
  const alwaysDeniedClient = createDopClient({
    apiBaseUrl: baseUrl,
    requestTimeoutMs: 5000,
    async getToken() {
      failRefreshCalls += 1;
      return 'always-denied-token';
    },
  });
  const alwaysDeniedOverview = createOverviewApi(() => alwaysDeniedClient);
  await assert.rejects(
    () => alwaysDeniedOverview.getTodoList(),
    (err) => err.code === ERROR_CODES.UPSTREAM_AUTH_DENIED && err.httpStatus === 403,
  );
  assert.equal(failRefreshCalls, 2);
});

test('RMP client exchanges _tk once, caches it, sends form-urlencoded for getOutlineTree, and re-exchanges on 401', async (t) => {
  const baseUrl = await startMockServerProcess(t);

  const realFetch = globalThis.fetch;
  let ssoHits = 0;
  let forceNext401 = false;
  const wrappedFetch = async (url, init) => {
    const u = String(url);
    if (u.includes('/rms/api/sso')) ssoHits += 1;
    if (forceNext401 && u.includes('listAllNewVerDoc')) {
      forceNext401 = false;
      return new Response('', { status: 401 });
    }
    return realFetch(url, init);
  };

  const rmp = createRmpClient({
    apiBaseUrl: baseUrl,
    requestTimeoutMs: 5000,
    getSsoToken: async () => 'mock-dop-token',
    fetchImpl: wrappedFetch,
  });

  const docs1 = await rmp.listAllVerDoc({ sessionKey: 'u1', quickSearch: '' });
  assert.equal(docs1.infocode, 'VP000000');
  assert.equal(ssoHits, 1);

  // 第二次调用命中内存缓存，不应再次打 /sso
  const outline = await rmp.getOutlineTree({ sessionKey: 'u1', docId: 'DOC-MOCK-1001' });
  assert.ok(Array.isArray(outline.nodes ?? outline.data));
  assert.equal(ssoHits, 1);

  // 注入 401 空响应体，验证缓存淘汰 + 重换 _tk 重试 1 次成功
  forceNext401 = true;
  const docs2 = await rmp.listAllNewVerDoc({ sessionKey: 'u1' });
  assert.equal(docs2.infocode, 'VP000000');
  assert.equal(ssoHits, 2);

  // 空正文识别
  const nodata = await rmp.getTabContent({ sessionKey: 'u1', iid: 'sec-1', emptyContent: '1' });
  assert.equal(nodata?.data?.html, '<p class="nodata"></p>');
});

test('service aggregates 7-channel todos, 3 boards (incl. null avgDays), exclusive views, and partial fault degradation', async (t) => {
  const baseUrl = await startMockServerProcess(t);
  const config = validateConfig({
    enabled: true,
    apiBaseUrl: baseUrl,
    authMode: 'iam',
    requestTimeoutMs: 5000,
  });

  const realFetch = globalThis.fetch;
  let failItsm = false;
  const faultAwareFetch = async (url, init) => {
    const u = String(url);
    if (failItsm && u.includes('/odo/api/online/process/list')) {
      return realFetch(url, {
        ...init,
        headers: { ...(init?.headers ?? {}), 'x-mock-fault': '503' },
      });
    }
    return realFetch(url, init);
  };

  const svc = createWorkbenchService({
    config,
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
    fetchImpl: faultAwareFetch,
  });
  t.after(() => svc.dispose());

  const boot = await svc.getBootstrap();
  assert.equal(boot.ok, true);
  assert.equal(boot.ready, true);
  assert.equal(boot.isLoopbackEndpoint, true);
  assert.equal('teams' in boot.profile, false);

  // 正常视角：reqView=business 时两个 average*Days 为 null
  const summaryBiz = await svc.getSummary({
    reqView: 'business',
    implView: 'participate',
    projView: 'participant',
  });
  assert.equal(summaryBiz.ok, true);
  assert.equal(Object.keys(summaryBiz.todos.categories).length, 7);
  assert.equal(summaryBiz.partialErrors.length, 0);
  assert.equal(summaryBiz.boards.requirement.progress.averageAcceptDays, null);
  assert.equal(summaryBiz.boards.requirement.progress.averageAnalyzeDays, null);

  // 验证真实纯数组公告报文与三大进展板精准路由映射（不可点指标返回空串）
  assert.ok(summaryBiz.todos.categories.announcements.count >= 1);
  assert.ok(summaryBiz.todos.categories.announcements.items[0].title);
  assert.equal(summaryBiz.boards.requirement.links.total, '');
  assert.equal(
    summaryBiz.boards.requirement.links.inOperation,
    `${baseUrl}/dop/asd/listmode?stageId=in_operation&from=dashboard&businessOwnerUserId=000001`,
  );
  assert.equal(
    summaryBiz.boards.implementation.links.release.delayed,
    `${baseUrl}/dop/asd/relManage?progressStatusId=delay&personnelId=3&personnelValue=participate&activeName=person`,
  );
  assert.equal(
    summaryBiz.boards.implementation.links.story.normal,
    `${baseUrl}/dop/asd/story?paramName=progressState&paramValue=normal&personnelId=3&personnelValue=participate&activeName=person`,
  );
  assert.equal(summaryBiz.boards.project.links.delay, '');
  assert.equal(
    summaryBiz.boards.project.links.newCreate,
    `${baseUrl}/dop/asd/projectManage?stageId=new_create&tabName=participant`,
  );

  // ITSM 工单实时换票外链解析
  const itsmOpen = await svc.resolveItsmPortalUrl({ wjbiid: 'WJBI-MOCK-001' });
  assert.equal(itsmOpen.ok, true);
  assert.ok(itsmOpen.url.includes('/backstage/workflow/serviceApply/applyCopyView?wjbiid=WJBI-MOCK-001'));

  // 局部 503 故障注入：ITSM 局部降级，其余 6 路待办与三大看板仍完整可用
  failItsm = true;
  const summaryDegraded = await svc.getSummary({ refresh: true });
  assert.equal(summaryDegraded.ok, true);
  assert.equal(summaryDegraded.todos.categories.itsm.degraded, true);
  assert.equal(summaryDegraded.partialErrors.length, 1);
  assert.equal(summaryDegraded.partialErrors[0].routeKey, 'todo.itsm');
  assert.ok(summaryDegraded.boards.project.progress);

  // 4 互斥需求视角校验与查询
  const managed = await svc.getRequirements({ view: 'managedByMe' });
  assert.equal(managed.ok, true);
  assert.ok(Array.isArray(managed.requirements.items));

  const participant = await svc.getRequirements({ view: 'participantHasMe' });
  assert.equal(participant.ok, true);

  await assert.rejects(
    () => svc.getRequirements({ view: 'invalidView' }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );

  // 运行时 3 层内网切换：env (HELUO_DOP_BASE_URL) -> local-override (https://dop.corp.example) -> resetToDefault 回退到 env
  const svcFromEnv = createWorkbenchService({
    baseConfig: validateConfig({}),
    envConfig: { apiBaseUrl: baseUrl, matchedEnvKey: 'HELUO_DOP_BASE_URL' },
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
    fetchImpl: faultAwareFetch,
  });
  t.after(() => svcFromEnv.dispose());

  const envCfgInit = svcFromEnv.getRuntimeConfig();
  assert.equal(envCfgInit.configSource, 'env');
  assert.equal(envCfgInit.inheritedEnvKey, 'HELUO_DOP_BASE_URL');
  assert.equal(envCfgInit.config.apiBaseUrl, baseUrl);

  const updatedCfg = await svcFromEnv.updateRuntimeConfig({ apiBaseUrl: 'https://dop.corp.example' });
  assert.equal(updatedCfg.hasOverride, true);
  assert.equal(updatedCfg.configSource, 'local-override');
  assert.equal(svcFromEnv.isLoopbackEndpoint, false);
  assert.equal(svcFromEnv.endpointKind, 'enterprise');

  const resetCfg = await svcFromEnv.updateRuntimeConfig({ resetToDefault: true });
  const itsmOpenRes = await svcFromEnv.resolveItsmPortalUrl({ wjbiid: 'WJBI-MOCK-002' });
  assert.equal(itsmOpenRes.ok, true);

  assert.equal(resetCfg.hasOverride, false);
  assert.equal(resetCfg.configSource, 'env');
  assert.equal(resetCfg.config.apiBaseUrl, baseUrl);
  assert.equal(svcFromEnv.isLoopbackEndpoint, true);
  assert.equal(svcFromEnv.endpointKind, 'local-loopback');
});

test('url-safety: sanitizeTrustedPortalUrl allows same-origin/allowlisted/ITSM paths and blocks open redirects', () => {
  const base = 'https://dop.corp.example';
  assert.equal(
    sanitizeTrustedPortalUrl('https://dop.corp.example/backstage/workflow/x?id=1', base),
    'https://dop.corp.example/backstage/workflow/x?id=1',
  );
  assert.equal(
    sanitizeTrustedPortalUrl('https://itsm.corp.example/ssologin?ticket=1', base, {
      allowedCrossOriginPathPrefixes: ['/ssologin', '/backstage/workflow/'],
    }),
    'https://itsm.corp.example/ssologin?ticket=1',
  );
  assert.equal(
    sanitizeTrustedPortalUrl('https://evil.example/phish?next=dop', base, {
      allowedCrossOriginPathPrefixes: ['/ssologin', '/backstage/workflow/'],
    }),
    '',
  );
  assert.equal(sanitizeTrustedPortalUrl('javascript:alert(1)', base), '');
});

test('rmp-sso: parses Set-Cookie with Expires comma and dedupes concurrent forceRefresh exchanges', async () => {
  assert.equal(
    extractTkCookie({
      'set-cookie': 'foo=bar; Expires=Wed, 21 Oct 2030 07:28:00 GMT, _tk=tk-comma-safe; Path=/; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Max-Age=600',
    }),
    'tk-comma-safe',
  );

  let ssoCount = 0;
  let forceFlagSeen = [];
  const rmp = createRmpClient({
    apiBaseUrl: 'https://dop.corp.example',
    getSsoToken: async ({ forceRefresh }) => {
      forceFlagSeen.push(Boolean(forceRefresh));
      return forceRefresh ? 'sso-new' : 'sso-init';
    },
    fetchImpl: async (url, init) => {
      if (url.includes('/rms/api/sso')) {
        ssoCount += 1;
        await new Promise((r) => setTimeout(r, 20));
        return {
          ok: false,
          status: 302,
          headers: {
            getSetCookie: () => [
              'Path=/; Expires=Wed, 21 Oct 2030 07:28:00 GMT',
              `_tk=tk-round-${ssoCount}; Expires=Wed, 21 Oct 2030 07:28:00 GMT; Max-Age=120`,
            ],
            get: () => '',
          },
          text: async () => '',
        };
      }
      const auth = init?.headers?.authorization ?? '';
      if (auth === 'Bearer tk-round-1') {
        return { ok: false, status: 401, headers: { get: () => 'application/json' }, text: async () => '' };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ ok: true, auth }),
      };
    },
  });

  // 先填充 tk-round-1，然后并发触发两条带 401 强制刷新的请求，应合并成一次 forceRefresh 换票
  await rmp.exchangeTk({ sessionKey: 'u1' });
  const [r1, r2] = await Promise.all([
    rmp.getTabContent({ iid: 'iid-1', sessionKey: 'u1' }),
    rmp.getTabContent({ iid: 'iid-2', sessionKey: 'u1' }),
  ]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(ssoCount, 2, '两次并发 401 刷新应合并为单次 sso 换票');
  assert.deepEqual(forceFlagSeen, [false, true]);
});

test('preferences & service: aborts preference overwrite on read failure and isolates profileCache by sessionKey', async () => {
  const brokenStore = createPreferencesStore({
    storage: {
      async get() {
        throw new Error('disk io err');
      },
      async set() {
        throw new Error('should not write');
      },
    },
  });
  await assert.rejects(
    () => brokenStore.save('user-a', { rolePreset: 'dev_owner' }),
    (err) => err.code === ERROR_CODES.UNAVAILABLE,
  );

  let currentSubject = 'user-a';
  let profileFetchCount = 0;
  const svc = createWorkbenchService({
    config: { enabled: true, apiBaseUrl: 'https://dop.corp.example', authMode: 'iam', requestTimeoutMs: 5000 },
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { issuer: 'https://iam.corp.example', subject: currentSubject } }),
      getAccessToken: async () => `tok-${currentSubject}`,
    }),
    fetchImpl: async (url) => {
      if (url.includes('/uam/api/user/myProfile')) {
        profileFetchCount += 1;
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ name: `Name-${currentSubject}`, loginCode: currentSubject }),
        };
      }
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => '{}' };
    },
  });

  const bootA = await svc.getBootstrap();
  assert.equal(bootA.profile.loginCode, 'user-a');
  currentSubject = 'user-b';
  const bootB = await svc.getBootstrap();
  assert.equal(bootB.profile.loginCode, 'user-b');
  assert.equal(profileFetchCount, 2);
  svc.dispose();
});

test('endpoint-resolver integration: races base vs +bg domain, switches API & portalLinks to winning 200 endpoint, falls back cleanly on unmatched refresh, and never caches fallback', async () => {
  let activeHost = 'devopsbg.corp.example';
  let rootStatus = 200;
  let apiHits = [];

  const svc = createWorkbenchService({
    baseConfig: validateConfig({}),
    envConfig: { apiBaseUrl: 'https://devops.corp.example', matchedEnvKey: 'HELUO_DOP_BASE_URL' },
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname !== activeHost) {
        throw new Error(`ENOTFOUND ${parsed.hostname}`);
      }
      if (parsed.pathname === '/') {
        return { ok: rootStatus === 200, status: rootStatus, headers: { get: () => 'text/html' }, text: async () => '<html>OK</html>' };
      }
      apiHits.push(`${parsed.origin}${parsed.pathname}`);
      if (parsed.pathname === '/uam/api/user/myProfile') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ loginCode: '000001', name: '示例用户' }),
        };
      }
      if (parsed.pathname === '/asd/api/dashboard/requirement/inProgress') {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          text: async () => JSON.stringify({ pending: 1, inOperation: 2 }),
        };
      }
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => '{}' };
    },
  });

  // 1. 当前处于办公网（仅 devopsbg.corp.example 返回 200），自动切换有效域名至 +bg
  const bootBg = await svc.getBootstrap();
  assert.equal(bootBg.ready, true);
  assert.equal(bootBg.apiBaseUrl, 'https://devopsbg.corp.example');
  const cfgBg = svc.getRuntimeConfig();
  assert.equal(cfgBg.config.apiBaseUrl, 'https://devops.corp.example');
  assert.equal(cfgBg.effectiveApiBaseUrl, 'https://devopsbg.corp.example');

  const summaryBg = await svc.getSummary();
  assert.equal(
    summaryBg.boards.requirement.links.inOperation,
    'https://devopsbg.corp.example/dop/asd/listmode?stageId=in_operation&from=dashboard&managerUserId=000001',
  );
  assert.ok(apiHits.every((hit) => hit.startsWith('https://devopsbg.corp.example/')));

  // 2. 切回测试网且原地址根路径返回 302（探测全未返回 200），但业务 API 可用：
  //    refresh=true 必须将客户端与外链恢复回原配置地址，且不缓存未匹配结果
  apiHits = [];
  activeHost = 'devops.corp.example';
  rootStatus = 302;
  const bootFallback = await svc.getBootstrap({ refresh: true });
  assert.equal(bootFallback.ready, true);
  assert.equal(bootFallback.apiBaseUrl, 'https://devops.corp.example');
  const summaryFallback = await svc.getSummary();
  assert.equal(
    summaryFallback.boards.requirement.links.inOperation,
    'https://devops.corp.example/dop/asd/listmode?stageId=in_operation&from=dashboard&managerUserId=000001',
  );
  assert.ok(apiHits.length > 0 && apiHits.every((hit) => hit.startsWith('https://devops.corp.example/')));

  // 3. 上一步未缓存未匹配结果，后续切回办公网返回 200 时（无需再次 reset 配置）仍可重新选通 +bg
  apiHits = [];
  activeHost = 'devopsbg.corp.example';
  rootStatus = 200;
  const summaryReBg = await svc.getSummary();
  assert.equal(
    summaryReBg.boards.requirement.links.inOperation,
    'https://devopsbg.corp.example/dop/asd/listmode?stageId=in_operation&from=dashboard&managerUserId=000001',
  );
  assert.ok(apiHits.length > 0 && apiHits.every((hit) => hit.startsWith('https://devopsbg.corp.example/')));

  // 4. 切回测试网并根路径返回 200，调用 refresh=true 再次显式切回
  activeHost = 'devops.corp.example';
  rootStatus = 200;
  const bootTest = await svc.getBootstrap({ refresh: true });
  assert.equal(bootTest.ready, true);
  assert.equal(bootTest.apiBaseUrl, 'https://devops.corp.example');
  svc.dispose();
});

test('endpoint-resolver security: unapproved candidates never receive IAM credentials even if returning 200', async () => {
  const requests = [];
  const captureFetch = async (url, init) => {
    const parsed = new URL(url);
    requests.push({
      origin: parsed.origin,
      pathname: parsed.pathname,
      hasAuth: Boolean(init?.headers?.authorization || init?.headers?.Authorization),
    });
    if (parsed.pathname === '/') {
      return { ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => 'OK' };
    }
    if (parsed.pathname === '/uam/api/user/myProfile') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ loginCode: '000001', name: '示例用户' }),
      };
    }
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => '{}' };
  };

  // A. 两段域名（如 https://corp.example）绝不派生 https://corpbg.example，且即便注入异常竞速返回也绝不向其发送凭据
  const svcTwoLabel = createWorkbenchService({
    baseConfig: validateConfig({}),
    envConfig: { apiBaseUrl: 'https://corp.example', matchedEnvKey: 'HELUO_DOP_BASE_URL' },
    endpointRaceImpl: async () => ({ resolvedUrl: 'https://corpbg.example', probed: true, matched: true }),
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'secret-iam-token',
    }),
    fetchImpl: captureFetch,
  });
  const bootA = await svcTwoLabel.getBootstrap();
  assert.equal(bootA.apiBaseUrl, 'https://corp.example');
  assert.equal(requests.some((r) => r.origin === 'https://corpbg.example'), false);
  assert.equal(requests.some((r) => r.hasAuth && r.origin === 'https://corp.example'), true);
  svcTwoLabel.dispose();

  // B. 企业策略仅批准原域名（allowedEndpointOrigins）时，即便未授权候选在竞速中先返回 200，也绝不重建带凭据客户端指向它
  requests.length = 0;
  const svcRestricted = createWorkbenchService({
    baseConfig: validateConfig({}),
    envConfig: { apiBaseUrl: 'https://devops.corp.example', matchedEnvKey: 'HELUO_DOP_BASE_URL' },
    allowedEndpointOrigins: ['https://devops.corp.example'],
    endpointRaceImpl: async () => ({ resolvedUrl: 'https://devopsbg.corp.example', probed: true, matched: true }),
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'secret-iam-token',
    }),
    fetchImpl: captureFetch,
  });
  const bootB = await svcRestricted.getBootstrap();
  assert.equal(bootB.apiBaseUrl, 'https://devops.corp.example');
  assert.equal(requests.some((r) => r.origin === 'https://devopsbg.corp.example' && r.hasAuth), false);
  assert.equal(requests.some((r) => r.origin === 'https://devops.corp.example' && r.hasAuth), true);
  svcRestricted.dispose();
});
