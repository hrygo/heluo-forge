import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

import {
  DEFAULT_BRAND_PROFILE,
  DEFAULT_BRAND_UI_LABELS,
  createBrandProfileClient,
  getPublicBrandSummary,
  parseBrandProfileResponse,
} from '../src/shared/brand-profile.mjs';
import { validateConfig } from '../src/shared/config.mjs';
import { createDopClient, projectMyProfile } from '../src/shared/dop-client.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';
import { createPreferencesStore, validatePreferencesPatch } from '../src/shared/preferences.mjs';
import { createRmpClient, extractTkCookie, extractUInfoMeta, extractUInfoUserId } from '../src/shared/rmp-sso.mjs';
import { createWorkbenchHttpApi } from '../src/http.mjs';
import { sanitizeTrustedPortalUrl } from '../src/shared/url-safety.mjs';
import { createOverviewApi } from '../src/domains/overview/api.mjs';
import { createWorkbenchService } from '../src/service.mjs';
import { buildWorkbenchTools } from '../src/tools.mjs';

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
  // 保留轻量化 teams 投影与默认分队标识，并彻底剥离 roles/permissions 等重型嵌套权限数据
  assert.equal(Array.isArray(profile.teams), true);
  assert.equal(profile.teams.length, 2);
  assert.equal(profile.defaultTeamId, 'team-mock-001');
  for (const team of profile.teams) {
    assert.equal('roles' in team, false);
    assert.equal('permissions' in team, false);
  }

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
    () => alwaysDeniedOverview.getBizFlowTasks(),
    (err) => err.code === ERROR_CODES.UPSTREAM_AUTH_DENIED && err.httpStatus === 403,
  );
  assert.equal(failRefreshCalls, 2);
});

test('projectMyProfile retains full team list beyond 100 items, resolves preferred/belongTo at tail, and pins them first', () => {
  const rawTeams = Array.from({ length: 343 }, (_, idx) => ({
    id: `team-${String(idx + 1).padStart(3, '0')}`,
    name: `示例分队${idx + 1}`,
    parent: { id: `grp-${idx % 12}`, name: `示例小组${idx % 12}` },
    preferred: idx === 298,
    belongTo: idx === 298,
    asd: idx % 5 !== 0,
    pcm: idx % 5 !== 0,
    roles: [{ id: 'team_developer', permissions: [{ code: 'p_access' }] }],
  }));
  // 插入一条重复 id 与一条仅 belongTo=true 的尾部项，验证去重与置顶优先级
  rawTeams.push({ ...rawTeams[10] });
  rawTeams.push({
    id: 'team-belong-only',
    name: '示例归属分队',
    parent: { id: 'grp-belong', name: '示例归属小组' },
    preferred: false,
    belongTo: true,
    asd: true,
    pcm: true,
    roles: [{ id: 'team_user', permissions: [] }],
  });

  const profile = projectMyProfile({
    loginCode: '000001',
    name: '示例用户',
    teams: rawTeams,
  });

  assert.equal(profile.teams.length, 344, '必须全量保留去重后的分队，不得在 100 项处截断');
  assert.equal(profile.defaultTeamId, 'team-299', '位于第 299 位的 preferred 分队必须被识别为 defaultTeamId');
  assert.equal(profile.teams[0].id, 'team-299', 'preferred+belongTo 分队必须置顶至第 0 位');
  assert.equal(profile.teams[0].parentName, '示例小组10');
  assert.equal(profile.teams[0].preferred, true);
  assert.equal(profile.teams[0].belongTo, true);
  assert.equal(profile.teams[1].id, 'team-belong-only', '仅 belongTo 分队紧随 preferred 之后置顶');
  assert.equal(profile.teams[2].id, 'team-001', '其余普通分队保持后端原始相对顺序');
  assert.equal(profile.teams[343].id, 'team-343', '尾部普通分队不得被丢弃');
  for (const team of profile.teams) {
    assert.equal('roles' in team, false);
    assert.equal('permissions' in team, false);
  }

  // 当全部项均无 preferred / belongTo 时，defaultTeamId 回退首项且不伪造标记
  const fallbackProfile = projectMyProfile({
    loginCode: '000002',
    name: '示例用户2',
    teams: [
      { id: 't-a', name: '示例分队A', parent: { name: '示例小组A' }, preferred: false, belongTo: false },
      { id: 't-b', name: '示例分队B', parent: { name: '示例小组B' }, preferred: false, belongTo: false },
    ],
  });
  assert.equal(fallbackProfile.defaultTeamId, 't-a');
  assert.equal(fallbackProfile.teams[0].preferred, false);
  assert.equal(fallbackProfile.teams[0].belongTo, false);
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
  assert.equal(Array.isArray(boot.profile.teams), true);
  assert.equal(boot.profile.teams.length, 2);
  assert.equal(boot.profile.defaultTeamId, 'team-mock-001');
  assert.equal(boot.activeTeam?.id, 'team-mock-001');
  assert.equal(boot.brand?.orgShortName, '示例企业');
  assert.equal(boot.brand?.hasLogoPng, true);
  assert.equal('pngBase64' in (boot.brand ?? {}), false);
  assert.equal('pngBuffer' in (boot.brand ?? {}), false);

  await svc.savePreferences({ activeTeamId: 'team-mock-002' });
  const bootSwitched = await svc.getBootstrap();
  assert.equal(bootSwitched.activeTeam?.id, 'team-mock-002');
  assert.equal(bootSwitched.preferences?.activeTeamId, 'team-mock-002');

  // 正常视角：reqView=business 时两个 average*Days 为 null；待处理流程按 5 tab 汇总（15+15+12+10+15=67）
  const summaryBiz = await svc.getSummary({
    reqView: 'business',
    implView: 'participate',
    projView: 'participant',
  });
  assert.equal(summaryBiz.ok, true);
  assert.deepEqual(Object.keys(summaryBiz.todos.categories), ['oldFlow', 'newFlow', 'rmp', 'tmpFlow', 'itsm']);
  assert.equal(summaryBiz.todos.totalCount, 67);
  assert.equal(summaryBiz.todos.categories.oldFlow.count, 15);
  assert.equal(summaryBiz.todos.categories.newFlow.count, 15);
  assert.equal(summaryBiz.todos.categories.rmp.count, 12);
  assert.equal(summaryBiz.todos.categories.tmpFlow.count, 10);
  assert.equal(summaryBiz.todos.categories.itsm.count, 15);
  assert.equal(summaryBiz.todos.categories.oldFlow.items.length, 10);
  assert.equal(summaryBiz.todos.categories.oldFlow.hasMore, true);
  assert.equal(summaryBiz.todos.categories.tmpFlow.hasMore, false);
  assert.equal(summaryBiz.partialErrors.length, 0);
  assert.equal(summaryBiz.boards.requirement.progress.averageAcceptDays, null);
  assert.equal(summaryBiz.boards.requirement.progress.averageAnalyzeDays, null);

  // 验证三大进展板精准路由映射（不可点指标返回空串）
  assert.ok(summaryBiz.todos.categories.newFlow.items[0].title);
  assert.ok(summaryBiz.todos.categories.rmp.items[0].title);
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

  // 运行时 3 层内网切换：env (FORGE_DEVOPS_DOP_ENDPOINT) -> local-override (https://dop.corp.example) -> resetToDefault 回退到 env
  const svcFromEnv = createWorkbenchService({
    baseConfig: validateConfig({}),
    envConfig: { apiBaseUrl: baseUrl, matchedEnvKey: 'FORGE_DEVOPS_DOP_ENDPOINT' },
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
    fetchImpl: faultAwareFetch,
  });
  t.after(() => svcFromEnv.dispose());

  const envCfgInit = svcFromEnv.getRuntimeConfig();
  assert.equal(envCfgInit.configSource, 'env');
  assert.equal(envCfgInit.inheritedEnvKey, 'FORGE_DEVOPS_DOP_ENDPOINT');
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
  assert.equal(await rmp.exchangeTk({ sessionKey: 'u1' }), 'tk-round-2');
  assert.equal(ssoCount, 2, '并发 401 刷新后的新 _tk 应正常写入缓存，后续请求不再重复换票');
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

test('issue #748: rmp-sso decodes caller abort signals independently and prevents stale in-flight tk write-back on clearCache/dispose', async () => {
  let round = 0;
  /** @type {Array<{ round: number, signal: AbortSignal | undefined, resolve: Function, reject: Function }>} */
  const pendingSso = [];

  const rmp = createRmpClient({
    apiBaseUrl: 'https://dop.corp.example',
    requestTimeoutMs: 5000,
    getSsoToken: async () => 'sso-tok',
    fetchImpl: async (url, init) => {
      if (url.includes('/rms/api/sso')) {
        round += 1;
        const curRound = round;
        return new Promise((resolve, reject) => {
          pendingSso.push({ round: curRound, signal: init?.signal, resolve, reject });
        });
      }
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => '{}' };
    },
  });

  // 1. 首个调用方 A 的 AbortSignal 取消不影响并发调用方 B，且 B 自行 abort 也立即返回 CONFLICT_BUSY
  const acA = new AbortController();
  const acB = new AbortController();
  const acC = new AbortController();
  const pA = rmp.exchangeTk({ sessionKey: 'u-abort', signal: acA.signal, requestId: 'req-a' });
  const pB = rmp.exchangeTk({ sessionKey: 'u-abort', signal: acB.signal, requestId: 'req-b' });
  const pC = rmp.exchangeTk({ sessionKey: 'u-abort', signal: acC.signal, requestId: 'req-c' });

  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pendingSso.length, 1, '三路并发同 sessionKey 应复用单条共享 flight');

  acA.abort();
  await assert.rejects(() => pA, (err) => err.code === ERROR_CODES.CONFLICT_BUSY);
  assert.equal(pendingSso[0].signal.aborted, false, '调用方 A 取消不得中止共享 flight');

  acB.abort();
  await assert.rejects(() => pB, (err) => err.code === ERROR_CODES.CONFLICT_BUSY);

  pendingSso[0].resolve({
    ok: false,
    status: 302,
    headers: { getSetCookie: () => ['_tk=tk-survivor; Max-Age=120'], get: () => '' },
    text: async () => '',
  });
  assert.equal(await pC, 'tk-survivor', '未取消的调用方 C 仍应正常取得 _tk');

  // 2. 换票在途时调用 clearCache(sessionKey) 或 clearCache()：旧换票完成时不得回写污染 tkCache
  const pOld = rmp.exchangeTk({ sessionKey: 'u-epoch', requestId: 'req-old' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pendingSso.length, 2);

  rmp.clearCache('u-epoch');

  // 清缓存后立即发起的新请求必须开启第 3 次 /sso，而不是复用被作废的旧 flight
  const pNew = rmp.exchangeTk({ sessionKey: 'u-epoch', requestId: 'req-new' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pendingSso.length, 3);

  // 让第 3 次（新请求）先成功写入 tk-fresh，随后第 2 次（旧在途请求）才慢速返回 tk-stale
  pendingSso[2].resolve({
    ok: false,
    status: 302,
    headers: { getSetCookie: () => ['_tk=tk-fresh; Max-Age=120'], get: () => '' },
    text: async () => '',
  });
  assert.equal(await pNew, 'tk-fresh');

  pendingSso[1].resolve({
    ok: false,
    status: 302,
    headers: { getSetCookie: () => ['_tk=tk-stale; Max-Age=120'], get: () => '' },
    text: async () => '',
  });
  assert.equal(await pOld, 'tk-stale');

  // 缓存中必须依然是 tk-fresh，绝不能被慢速旧响应覆盖成 tk-stale
  assert.equal(await rmp.exchangeTk({ sessionKey: 'u-epoch' }), 'tk-fresh');

  // 全局 clearCache() 在途时同样拒绝旧响应写入缓存
  const pGlobalOld = rmp.exchangeTk({ sessionKey: 'u-global', requestId: 'req-g1' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pendingSso.length, 4);
  rmp.clearCache();
  pendingSso[3].resolve({
    ok: false,
    status: 302,
    headers: { getSetCookie: () => ['_tk=tk-global-stale; Max-Age=120'], get: () => '' },
    text: async () => '',
  });
  await pGlobalOld;
  const pGlobalAfter = rmp.exchangeTk({ sessionKey: 'u-global', requestId: 'req-g2' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pendingSso.length, 5, '全局 clearCache 后旧在途换票不得写入 tkCache，须重新发起 /sso');
  pendingSso[4].resolve({
    ok: false,
    status: 302,
    headers: { getSetCookie: () => ['_tk=tk-global-fresh; Max-Age=120'], get: () => '' },
    text: async () => '',
  });
  assert.equal(await pGlobalAfter, 'tk-global-fresh');

  // 2.5 先单会话 clearCache('u-mix')，再在途时触发全局 clearCache()：代次仍严格递增，不碰撞回退
  rmp.clearCache('u-mix');
  const pMixOld = rmp.exchangeTk({ sessionKey: 'u-mix', requestId: 'req-mix-1' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pendingSso.length, 6);
  rmp.clearCache();
  pendingSso[5].resolve({
    ok: false,
    status: 302,
    headers: { getSetCookie: () => ['_tk=tk-mix-stale; Max-Age=120'], get: () => '' },
    text: async () => '',
  });
  await pMixOld;
  const pMixFresh = rmp.exchangeTk({ sessionKey: 'u-mix', requestId: 'req-mix-2' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pendingSso.length, 7, '先单会话清理再全局清理后，旧响应绝不能命中代次并污染 tkCache');
  pendingSso[6].resolve({
    ok: false,
    status: 302,
    headers: { getSetCookie: () => ['_tk=tk-mix-fresh; Max-Age=120'], get: () => '' },
    text: async () => '',
  });
  assert.equal(await pMixFresh, 'tk-mix-fresh');

  // 3. dispose() 应立刻中止在途共享换票并拒绝写入缓存（支持 fetch 对 abort signal 抛出 AbortError）
  let disposedSawAbort = false;
  const rmp2 = createRmpClient({
    apiBaseUrl: 'https://dop.corp.example',
    requestTimeoutMs: 5000,
    getSsoToken: async () => 'sso-tok',
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        disposedSawAbort = true;
        reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      }, { once: true });
    }),
  });
  const pDisposed = rmp2.exchangeTk({ sessionKey: 'u-dispose', requestId: 'req-disp' });
  await new Promise((r) => setTimeout(r, 10));
  rmp2.dispose();
  assert.equal(disposedSawAbort, true, 'dispose() 应中止在途共享换票请求');
  await assert.rejects(() => pDisposed, (err) => err.code === ERROR_CODES.UNAVAILABLE);

  // 4. PR #872 P1 竞态回归：慢速普通换票（inFlightExchange）绝不可覆写 401 强刷（inFlightForceExchange）写入的新 _tk，
  // 且两个并发 401 仍共享同一条 inFlightForceExchange
  let fakeNow = 10_000;
  const seqPending = [];
  const bizHold = [];
  const rmpExact = createRmpClient({
    apiBaseUrl: 'https://dop.corp.example',
    requestTimeoutMs: 5000,
    now: () => fakeNow,
    getSsoToken: async () => 'sso-tok',
    fetchImpl: async (url, init) => {
      if (url.includes('/rms/api/sso')) {
        return new Promise((resolve) => {
          seqPending.push({ url, resolve });
        });
      }
      const auth = init?.headers?.authorization ?? '';
      if (auth === 'Bearer tk-seed') {
        return new Promise((resolve) => {
          bizHold.push(() => resolve({ ok: false, status: 401, headers: { get: () => 'application/json' }, text: async () => '' }));
        });
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({ code: 200, data: { auth } }),
      };
    },
  });

  const pExactSeed = rmpExact.exchangeTk({ sessionKey: 'u-race' });
  await new Promise((r) => setTimeout(r, 10));
  seqPending.pop().resolve({
    ok: false,
    status: 302,
    headers: { getSetCookie: () => ['_tk=tk-seed; Max-Age=2'], get: () => '' },
    text: async () => '',
  });
  assert.equal(await pExactSeed, 'tk-seed');

  // R1、R2 在有效期内拿到 tk-seed 并发出业务请求（挂在网络上）
  const pR1 = rmpExact.request({ path: '/rdp/vpgatway/vrmprovider/rms/api/selectArtInfo', sessionKey: 'u-race' });
  const pR2 = rmpExact.request({ path: '/rdp/vpgatway/vrmprovider/rms/api/selectArtInfo', sessionKey: 'u-race' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(bizHold.length, 2);

  // 时间推进 5 秒导致 tk-seed 过期；T0：另一普通请求发起慢速普通换票并挂起在 /sso
  fakeNow += 5000;
  const pSlowStale = rmpExact.exchangeTk({ sessionKey: 'u-race', requestId: 'slow-normal' });
  await new Promise((r) => setTimeout(r, 10));
  const slowSsoEntry = seqPending.pop();
  assert.ok(slowSsoEntry);

  // T1：R1、R2 同时收到 401，清理 inFlightExchange 并发起共享 401 强刷
  const ssoBefore401 = seqPending.length;
  bizHold[0]();
  bizHold[1]();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(seqPending.length - ssoBefore401, 1, '并发 401 应只触发 1 次共享 inFlightForceExchange');
  const forceSsoEntry = seqPending.pop();

  // T2：强刷先返回 tk-fresh（覆盖 R1/R2 重试并写入缓存）
  forceSsoEntry.resolve({
    ok: false,
    status: 302,
    headers: { getSetCookie: () => ['_tk=tk-fresh; Max-Age=120'], get: () => '' },
    text: async () => '',
  });
  const [resR1, resR2] = await Promise.all([pR1, pR2]);
  assert.equal(resR1.data.auth, 'Bearer tk-fresh');
  assert.equal(resR2.data.auth, 'Bearer tk-fresh');

  // T3：早先 T0 的慢速普通换票终于返回 tk-stale；绝不可覆写 tkCache 中的 tk-fresh
  slowSsoEntry.resolve({
    ok: false,
    status: 302,
    headers: { getSetCookie: () => ['_tk=tk-stale; Max-Age=120'], get: () => '' },
    text: async () => '',
  });
  assert.equal(await pSlowStale, 'tk-stale');
  assert.equal(await rmpExact.exchangeTk({ sessionKey: 'u-race' }), 'tk-fresh', '慢速普通换票绝不能将缓存覆写回 tk-stale');

  // 5. PR #872 P2 回归：未传 signal 的在途 requestRmp 在 dispose() 时立即收到 abort 并拒绝为 UNAVAILABLE；
  // 且已 dispose() 后调用 requestRmp 直接拒绝 UNAVAILABLE（不发起网络请求）
  let reqSawAbort = false;
  let bizFetchCalls = 0;
  const rmpBizDispose = createRmpClient({
    apiBaseUrl: 'https://dop.corp.example',
    requestTimeoutMs: 5000,
    getSsoToken: async () => 'sso-tok',
    fetchImpl: (url, init) => {
      if (url.includes('/rms/api/sso')) {
        return Promise.resolve({
          ok: false,
          status: 302,
          headers: { getSetCookie: () => ['_tk=tk-biz; Max-Age=120'], get: () => '' },
          text: async () => '',
        });
      }
      bizFetchCalls += 1;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reqSawAbort = true;
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
    },
  });
  const pBiz = rmpBizDispose.request({ path: '/rdp/vpgatway/vrmprovider/rms/api/selectArtInfo', sessionKey: 'u-biz-disp' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(bizFetchCalls, 1);
  rmpBizDispose.dispose();
  assert.equal(reqSawAbort, true, 'dispose() 必须立即中止未传 signal 的在途 requestRmp 请求');
  await assert.rejects(() => pBiz, (err) => err.code === ERROR_CODES.UNAVAILABLE);

  await assert.rejects(
    () => rmpBizDispose.request({ path: '/rdp/vpgatway/vrmprovider/rms/api/selectArtInfo', sessionKey: 'u-biz-disp' }),
    (err) => err.code === ERROR_CODES.UNAVAILABLE,
  );
  assert.equal(bizFetchCalls, 1, '已 dispose() 后调用 requestRmp 不得再发起网络请求');
});

test('preferences: accepts activeTeamId and continues rejecting squadId/activeSquadId/teamId', () => {
  const accepted = validatePreferencesPatch({ activeTeamId: 'team-mock-002' });
  assert.equal(accepted.activeTeamId, 'team-mock-002');

  for (const badKey of ['squadId', 'activeSquadId', 'teamId']) {
    assert.throws(
      () => validatePreferencesPatch({ [badKey]: 'team-mock-001' }),
      (err) => err.code === ERROR_CODES.BAD_REQUEST,
    );
  }
  assert.throws(
    () => validatePreferencesPatch({ activeTeamId: 'bad\nid' }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
});

function buildTestPngBuffer() {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type, data) => {
    const tBuf = Buffer.from(type, 'ascii');
    const len = Buffer.allocUnsafe(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.allocUnsafe(4);
    crc.writeUInt32BE(crc32(Buffer.concat([tBuf, data])) >>> 0, 0);
    return Buffer.concat([len, tBuf, data, crc]);
  };
  const ihdr = Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 2, 0, 0, 0]);
  const raw = Buffer.from([0, 1, 2, 3, 4, 5, 6, 0, 7, 8, 9, 10, 11, 12]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('brand-profile: parses code 200/0, verifies PNG SHA-256, degrades silently on tamper/fault, and strips binaries', async () => {
  const validPng = buildTestPngBuffer();
  const validSha = createHash('sha256').update(validPng).digest('hex');

  const parsed200 = parseBrandProfileResponse({
    code: 200,
    data: {
      profileVersion: 'v2',
      orgName: '测试企业全称',
      orgShortName: '测试企',
      techDeptName: '测试研发中心',
      uiLabels: { workbenchTitle: '测试工作台', dopPlatformName: 'TDOP', rdpPlatformName: 'TRDP' },
      logo: { pngBase64: validPng.toString('base64'), sha256: validSha, widthPx: 204, heightPx: 48 },
    },
  });
  assert.equal(parsed200.source, 'aic');
  assert.equal(parsed200.orgShortName, '测试企');
  assert.equal(parsed200.techDeptName, '测试研发中心');
  assert.equal(parsed200.uiLabels.rdpPlatformName, 'TRDP');
  assert.equal(parsed200.logo.pngBuffer?.equals(validPng), true);

  const summary = getPublicBrandSummary(parsed200);
  assert.equal(summary.hasLogoPng, true);
  assert.equal('pngBase64' in summary, false);
  assert.equal('pngBuffer' in summary, false);
  assert.equal('logo' in summary, false);

  const parsedZero = parseBrandProfileResponse({
    code: '0',
    data: { orgShortName: '零码企业', logo: { pngBase64: validPng.toString('base64'), sha256: validSha } },
  });
  assert.equal(parsedZero.source, 'aic');
  assert.equal(parsedZero.orgShortName, '零码企业');

  // 篡改 sha256 或非 PNG 头部：保留合法文字但丢弃非法 pngBuffer
  const tamperedSha = parseBrandProfileResponse({
    code: 200,
    data: {
      orgShortName: '篡改企',
      logo: { pngBase64: validPng.toString('base64'), sha256: '0'.repeat(64) },
    },
  });
  assert.equal(tamperedSha.logo.pngBuffer, null);
  assert.equal(tamperedSha.orgShortName, '篡改企');

  const fakePng = parseBrandProfileResponse({
    code: 200,
    data: {
      orgShortName: '非图企',
      logo: { pngBase64: Buffer.from('not-a-png-payload-1234567890').toString('base64') },
    },
  });
  assert.equal(fakePng.logo.pngBuffer, null);

  // 客户端网络异常 / 503 时静默降级至 DEFAULT_BRAND_PROFILE
  const errClient = createBrandProfileClient({
    getApiBaseUrl: () => 'http://127.0.0.1:5610',
    fetchImpl: async () => ({ ok: false, status: 503, text: async () => 'unavailable' }),
  });
  const degraded = await errClient.loadBrandProfile();
  assert.equal(degraded, DEFAULT_BRAND_PROFILE);
  assert.deepEqual({ ...degraded.uiLabels }, { ...DEFAULT_BRAND_UI_LABELS });
});

test('rmp-sso: extractUInfoUserId parses base64 _u_info cookie, handles URL-encoding/quotes, and ignores empty extraInfo', () => {
  const mkB64 = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
  const valid = mkB64({
    userid: '9000000001',
    username: '000001',
    extraInfo: { userid: null },
  });
  assert.equal(
    extractUInfoUserId({
      getSetCookie: () => [
        '_tk=tk-opaque-token; Path=/; HttpOnly',
        `_u_info=${valid}; Path=/`,
      ],
    }),
    '9000000001',
  );
  // 单串合并 + 引号 + URL 编码
  assert.equal(
    extractUInfoUserId({
      'set-cookie': `_tk=tk-abc; Expires=Wed, 21 Oct 2026 07:28:00 GMT, _u_info="${encodeURIComponent(valid)}"; Path=/`,
    }),
    '9000000001',
  );
  // 顶层无 userid（仅 extraInfo 或非数字）必须返回空串
  assert.equal(
    extractUInfoUserId({
      getSetCookie: () => [`_u_info=${mkB64({ extraInfo: { userid: '9000000001' } })}; Path=/`],
    }),
    '',
  );
  assert.equal(
    extractUInfoUserId({
      getSetCookie: () => [`_u_info=${mkB64({ userid: 'not-a-numeric-id' })}; Path=/`],
    }),
    '',
  );
});

test('my-req-docs: end-to-end mine/assigned/all scopes, search, pagination, _u_info Fail-Closed, and HTTP route', async (t) => {
  const baseUrl = await startMockServerProcess(t);
  const config = validateConfig({
    enabled: true,
    apiBaseUrl: baseUrl,
    authMode: 'iam',
    requestTimeoutMs: 5000,
  });

  const svc = createWorkbenchService({
    config,
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
  });
  t.after(() => svc.dispose());

  // 1. 禁止传入 expression:"like"（本地先防踩 500 坑）
  await assert.rejects(
    () => svc._internal.rmpClient.listReqDocsPage({
      sessionKey: '000001',
      conditions: [{ field_name: 'sname', field_value: 'test', expression: 'like' }],
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );

  // 2. 「我负责的」自动从 _u_info 提取 19 位 userid 传 inamerole
  const mine = await svc.listMyReqDocs({ scope: 'mine', currentPage: 1, numPerPage: 10 });
  assert.equal(mine.ok, true);
  assert.equal(mine.scope, 'mine');
  assert.equal(mine.totalRows, 4);
  assert.equal(mine.items.length, 4);
  assert.equal(mine.hasMore, false);
  assert.equal(mine.portalUrl, `${baseUrl}/rdp/#/createRequirement`);
  assert.equal(mine.items[0].docId, 'ID-MOCK-3012');
  assert.equal(mine.items[0].version, '0.2.1');
  assert.equal(mine.items[0].departmentName, '示例部门1');
  assert.equal(mine.items[0].statusName, '编写中');
  assert.equal(mine.items[0].docType, '业务需求说明书');
  assert.equal(mine.items[0].writingTask, true);
  assert.equal(mine.items[0].portalUrl, `${baseUrl}/rdp/#/createRequirement/detail?docId=ID-MOCK-3012`);
  assert.equal(mine.items[1].writingTask, false);

  // 3. 「我负责的」+ 关键词叠加（含前后空格自动 trim）
  const mineSearch = await svc.listMyReqDocs({ scope: 'mine', search: '  test  ', currentPage: 1, numPerPage: 10 });
  assert.equal(mineSearch.totalRows, 2);
  assert.equal(mineSearch.items.length, 2);

  // 4. 「全部」分页：第 1 页 10 条 hasMore=true，第 2 页 2 条 hasMore=false
  const allP1 = await svc.listMyReqDocs({ scope: 'all', currentPage: 1, numPerPage: 10 });
  assert.equal(allP1.totalRows, 12);
  assert.equal(allP1.totalPages, 2);
  assert.equal(allP1.items.length, 10);
  assert.equal(allP1.hasMore, true);
  assert.equal(allP1.nextPage, 2);

  const allP2 = await svc.listMyReqDocs({ scope: 'all', currentPage: 2, numPerPage: 10 });
  assert.equal(allP2.items.length, 2);
  assert.equal(allP2.hasMore, false);
  assert.equal(allP2.nextPage, null);

  // 5. 「分给我的」严格按 _writingtask === "1" 过滤，含跨负责人协同文档
  const assigned = await svc.listMyReqDocs({ scope: 'assigned' });
  assert.equal(assigned.ok, true);
  assert.equal(assigned.items.length, 2);
  assert.deepEqual(
    assigned.items.map((it) => it.docId),
    ['ID-MOCK-3012', 'ID-MOCK-3009'],
  );
  assert.equal(assigned.hasMore, false);

  // 6. 无结果空态正常返回
  const empty = await svc.listMyReqDocs({ scope: 'all', search: '不存在的文档关键词XYZ' });
  assert.equal(empty.ok, true);
  assert.equal(empty.totalRows, 0);
  assert.equal(empty.items.length, 0);
  assert.equal(empty.hasMore, false);

  // 7. 非法 scope 拒绝
  await assert.rejects(
    () => svc.listMyReqDocs({ scope: 'invalid_scope' }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );

  // 8. 同源 HTTP 路由 GET /api/forge-devops-workbench/rmp/my-docs
  const httpApi = createWorkbenchHttpApi(svc, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });
  const res = await httpApi.dispatch({
    method: 'GET',
    pathname: '/api/forge-devops-workbench/rmp/my-docs',
    params: new URLSearchParams({ scope: 'mine', search: 'test', currentPage: '1', numPerPage: '10' }),
    headers: { 'x-forge-workbench-request': '1' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.totalRows, 2);

  // 9. 当 SSO 响应缺失 _u_info Cookie 时，「我负责的」必须 Fail-Closed 报错而非误返全量
  const noUInfoSvc = createWorkbenchService({
    config,
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000099' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
    fetchImpl: async (url, init) => {
      if (String(url).includes('/rms/api/sso')) {
        return new Response('', {
          status: 302,
          headers: { location: '/rdp/vpgatway/home', 'set-cookie': '_tk=tk-no-uinfo; Path=/' },
        });
      }
      return globalThis.fetch(url, init);
    },
  });
  t.after(() => noUInfoSvc.dispose());
  await assert.rejects(
    () => noUInfoSvc.listMyReqDocs({ scope: 'mine' }),
    (err) => err.code === ERROR_CODES.UPSTREAM_SCHEMA_DRIFT,
  );
});

test('OA审批链路：_u_info 元数据提取、listReqDoc 标注、req.oa.propose 提示词、强确认门禁、两步提交与失败续传 busReqId', async (t) => {
  const baseUrl = await startMockServerProcess(t);
  const config = validateConfig({ enabled: true, apiBaseUrl: baseUrl, authMode: 'iam', requestTimeoutMs: 5000 });

  // 1. extractUInfoMeta 提取顶层 userid / username / nickName，忽略 extraInfo
  const encoded = Buffer.from(
    JSON.stringify({
      userid: '9000000001',
      username: '000001',
      nickName: '示例用户000001',
      extraInfo: { userid: '9999999999', username: '999999' },
    }),
    'utf8',
  ).toString('base64');
  const metaHeaders = new Headers();
  metaHeaders.append('set-cookie', `_u_info=${encoded}; Path=/`);
  assert.deepEqual(extractUInfoMeta(metaHeaders), {
    rdpUserId: '9000000001',
    userName: '000001',
    nickName: '示例用户000001',
  });

  const svc = createWorkbenchService({
    config,
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
  });
  t.after(() => svc.dispose());

  // 2. listMyReqDocs 并联 listReqDoc，准确标注已发版未提出文档的 oaProposable、OA未提出/OA已提出 与 发版状态（不展示已入库）
  const mine = await svc.listMyReqDocs({ scope: 'mine', currentPage: 1, numPerPage: 10 });
  assert.equal(mine.oaStatusResolved, true);
  const draftDoc = mine.items.find((it) => it.docId === 'ID-MOCK-3012');
  const stockedDoc = mine.items.find((it) => it.docId === 'ID-MOCK-3004');
  const pubDocs = mine.items.filter((it) => it.oaProposable);
  assert.equal(draftDoc?.oaProposable, false, '编写中文档不应允许直接发起 OA审批');
  assert.ok(pubDocs.length >= 2, '我负责的列表中应至少包含 2 份已发版未提出文档');
  assert.equal(pubDocs[0].oaStateLabel, 'OA未提出');
  assert.equal(pubDocs[0].publishStatusLabel, '已发版');
  assert.equal(stockedDoc?.publishStatusLabel, '已发版', '已入库但已有发布版本的文档应归一为「已发版」而非「已入库」');
  assert.equal(stockedDoc?.oaStateLabel, 'OA已提出', '已发版且不在未提出清单中的文档应标注为「OA已提出」');

  // 3. req.oa.propose 提示词构造（支持单文档/多文档，空列表拒绝）
  await assert.rejects(
    () => svc.buildPrompt({ actionKey: 'req.oa.propose', docs: [] }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  const promptRes = await svc.buildPrompt({
    actionKey: 'req.oa.propose',
    docs: pubDocs.slice(0, 2),
  });
  assert.equal(promptRes.ok, true);
  assert.equal(promptRes.meta.promptKind, 'req.oa.propose');
  assert.equal(promptRes.meta.docCount, 2);
  assert.ok(promptRes.prompt.includes('forge_workbench_oa_req_propose'));
  assert.ok(promptRes.prompt.includes('confirmed: true'));
  assert.ok(promptRes.prompt.includes('领导审批'));
  assert.ok(promptRes.prompt.includes('严禁在正文中出现任何文档章节编号'));
  assert.ok(promptRes.prompt.includes('严禁暴露内部编写或审稿过程'));
  assert.ok(promptRes.prompt.includes(pubDocs[0].docId));
  assert.ok(promptRes.prompt.includes(pubDocs[1].docId));

  const tools = buildWorkbenchTools(svc);
  const listTool = tools.find((item) => item.name === 'forge_workbench_oa_req_docs_list');
  const proposeTool = tools.find((item) => item.name === 'forge_workbench_oa_req_propose');
  assert.ok(listTool && proposeTool);
  const parseToolJson = (res) => JSON.parse(res.content[0].text);

  // 4. 只读工具 forge_workbench_oa_req_docs_list 返回当前用户未提出文档
  const listOut = parseToolJson(await listTool.execute({}));
  assert.equal(listOut.ok, true);
  assert.ok(listOut.total >= 2);
  assert.ok(listOut.items.some((d) => d.docId === pubDocs[0].docId));

  // 5. 未确认门禁：默认 submit 模式下 confirmed !== true 必须拒绝且不修改服务端状态
  const unconfirmed = parseToolJson(await proposeTool.execute({
    confirmed: false,
    docs: [{ docId: pubDocs[0].docId, name: pubDocs[0].name }],
    requirementName: '示例OA需求',
    demandBackground: '示例背景',
    description: '示例概述',
  }));
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.code, ERROR_CODES.BAD_REQUEST);

  // 5.5 只读草稿模式：mode="draft" + confirmed=false 不触发上游写接口，返回 oaDraft 供会话内渲染交互式审批单
  const draftRes = parseToolJson(await proposeTool.execute({
    mode: 'draft',
    confirmed: false,
    docs: pubDocs.slice(0, 2),
    requirementName: '示例统一对账与清分联合改造需求',
    demandBackground: '基于两份已发版需求文档背景：解决多渠道人工核对耗时问题。',
    description: '建设自动化对账任务调度并扩展清分统计报表导出能力。',
    assignDate: '2026-12-23',
  }));
  assert.equal(draftRes.ok, true);
  assert.equal(draftRes.mode, 'draft');
  assert.ok(draftRes.oaDraft?.draftId?.startsWith('oa_draft_'));
  assert.equal(draftRes.oaDraft.docs.length, 2);
  assert.equal(draftRes.oaDraft.requirementName, '示例统一对账与清分联合改造需求');
  assert.equal(draftRes.oaDraft.assignDate, '2026-12-23');
  // 确认草稿模式零副作用：两份文档仍在未提出清单中
  const stillProposable = parseToolJson(await listTool.execute({}));
  assert.equal(stillProposable.items.some((d) => d.docId === pubDocs[0].docId), true);
  assert.equal(stillProposable.items.some((d) => d.docId === pubDocs[1].docId), true);

  // 6. 确认提交（多文档合并提 OA）：执行 createBusinessTask + demandSynchronization 成功
  const proposed = parseToolJson(await proposeTool.execute({
    confirmed: true,
    docs: pubDocs.slice(0, 2),
    requirementName: '示例统一对账与清分联合改造需求',
    demandBackground: '基于两份已发版需求文档背景：解决多渠道人工核对耗时问题。',
    description: '建设自动化对账任务调度并扩展清分统计报表导出能力。',
    assignDate: '2026-12-23',
  }));
  assert.equal(proposed.ok, true);
  assert.ok(proposed.busReqId.startsWith('9100000'));
  assert.equal(proposed.docCount, 2);
  assert.equal(proposed.flag, true);
  assert.equal(proposed.reusedBusReqId, false);
  assert.equal(proposed.assignTime, '2026-12-23 00:00:00');

  // 提交成功后，这两份文档变为已提出（1002235），不再出现在 listReqDoc 未提出清单中
  const afterSubmit = parseToolJson(await listTool.execute({}));
  assert.equal(afterSubmit.items.some((d) => d.docId === pubDocs[0].docId), false);
  assert.equal(afterSubmit.items.some((d) => d.docId === pubDocs[1].docId), false);

  // 经 OA 回调 invalid 回退 1002234 后，文档重新恢复可提状态
  const invalidCb = await (await fetch(`${baseUrl}/rdp/vpgatway/vrmprovider/rms/api/syncOAReqStatus`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phase: 'invalid', docIds: pubDocs[0].docId }),
  })).json();
  assert.equal(invalidCb.infocode, 'VP000000');
  const afterInvalid = parseToolJson(await listTool.execute({}));
  assert.equal(afterInvalid.items.some((d) => d.docId === pubDocs[0].docId), true);

  // 7. 第一步建单成功但第二步同步失败时，必须安全回传 busReqId；随后传 busReqId 仅重试第二步直接成功
  let failSyncOnce = true;
  let createCallCount = 0;
  let syncCallCount = 0;
  const retrySvc = createWorkbenchService({
    config,
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
    fetchImpl: async (url, init) => {
      const urlStr = String(url);
      if (urlStr.includes('/vrm/business/createBusinessTask')) {
        createCallCount += 1;
        assert.ok(init?.body instanceof FormData, 'createBusinessTask 必须使用 FormData (multipart/form-data)');
        const sparam = JSON.parse(String(init.body.get('sparam') ?? '{}'));
        assert.equal(sparam.rbrproposerperson, '9000000001');
        assert.equal(sparam.sfileinifo, '');
        assert.ok(sparam.sbussinessname);
      }
      if (urlStr.includes('/rms/dataSync/demandSynchronization')) {
        syncCallCount += 1;
        assert.ok(init?.body instanceof FormData, 'demandSynchronization 必须使用 FormData (multipart/form-data)');
        if (failSyncOnce) {
          failSyncOnce = false;
          const headers = new Headers(init?.headers ?? {});
          headers.set('x-mock-oa-fail', '1');
          return globalThis.fetch(url, { ...init, headers });
        }
      }
      return globalThis.fetch(url, init);
    },
  });
  t.after(() => retrySvc.dispose());
  const retryProposeTool = buildWorkbenchTools(retrySvc).find((item) => item.name === 'forge_workbench_oa_req_propose');

  const firstAttempt = parseToolJson(await retryProposeTool.execute({
    confirmed: true,
    docs: [{ docId: pubDocs[0].docId, name: pubDocs[0].name }],
    requirementName: '示例重试链路需求',
    demandBackground: '示例重试背景',
    description: '示例重试概述',
  }));
  assert.equal(firstAttempt.ok, false);
  assert.ok(firstAttempt.busReqId, '第一步成功第二步失败时必须回传已创建的 busReqId');
  assert.equal(firstAttempt.failedStep, 'demandSynchronization');
  assert.equal(createCallCount, 1);
  assert.equal(syncCallCount, 1);

  const secondAttempt = parseToolJson(await retryProposeTool.execute({
    confirmed: true,
    busReqId: firstAttempt.busReqId,
    docs: [{ docId: pubDocs[0].docId, name: pubDocs[0].name }],
  }));
  assert.equal(secondAttempt.ok, true);
  assert.equal(secondAttempt.busReqId, firstAttempt.busReqId);
  assert.equal(secondAttempt.reusedBusReqId, true);
  assert.equal(createCallCount, 1, '携带 busReqId 重试第二步时绝不得重复调用 createBusinessTask');
  assert.equal(syncCallCount, 2);
});

test('业务需求文档上传链路：目录树与限额解析、useAuth=2 校验、本地上传与交付物 ai_doc_flag=1 上传、VP203 报错透传及列表可见', async (t) => {
  const baseUrl = await startMockServerProcess(t);
  const config = validateConfig({ enabled: true, apiBaseUrl: baseUrl, authMode: 'iam', requestTimeoutMs: 5000 });

  const capturedSaveParams = [];
  const svc = createWorkbenchService({
    config,
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
    fetchImpl: async (url, init) => {
      if (String(url).includes('/vrm/doc/saveDoc') && init?.body instanceof FormData) {
        capturedSaveParams.push(JSON.parse(String(init.body.get('sparam') ?? '{}')));
      }
      return globalThis.fetch(url, init);
    },
  });
  t.after(() => svc.dispose());

  // 1. 拉取目录树与上传限额，自动定位默认目录 /业务需求文档（零硬编码 ID）
  const meta = await svc.getRmpUploadMeta();
  assert.equal(meta.ok, true);
  assert.equal(meta.docType.value, '1');
  assert.equal(meta.maxFileSizeMb, 100);
  assert.equal(meta.defaultFolder.path, '/业务需求文档');
  assert.equal(meta.defaultFolder.id, 'ID-FOLDER-BIZ-001');
  const bizLineNode = meta.folderTree.childFolders[0].childFolders[0];
  assert.equal(bizLineNode.useAuth, 0);
  assert.equal(bizLineNode.selectable, false, 'useAuth !== 2 的分组目录不可点选');
  assert.equal(bizLineNode.childFolders[0].selectable, true, 'useAuth === 2 的部门子目录可选');

  // 2. 非法扩展名与无权目录（useAuth !== 2）拦截
  await assert.rejects(
    () => svc.uploadBusinessReqDoc({ fileBuffer: Buffer.from('hello'), fileName: 'readme.pdf' }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  await assert.rejects(
    () => svc.uploadBusinessReqDoc({
      fileBuffer: Buffer.from('PK\x03\x04dummy'),
      fileName: '示例业务需求.docx',
      folderId: 'ID-FOLDER-BIZ-002',
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('useAuth=2'),
  );

  // 3. 常规本地上传（默认 /业务需求文档，不设 ai_doc_flag）
  const localOut = await svc.uploadBusinessReqDoc({
    fileBuffer: Buffer.from('PK\x03\x04local-docx-content'),
    fileName: '示例本地上传业务需求说明书.docx',
  });
  assert.equal(localOut.ok, true);
  assert.ok(localOut.docId.startsWith('ID-MOCK-UP-'));
  assert.equal(localOut.aiDocFlag, false);
  assert.equal(localOut.folder.id, 'ID-FOLDER-BIZ-001');
  assert.equal(localOut.portalUrl, `${baseUrl}/rdp/#/createRequirement/detail?docId=${localOut.docId}`);
  assert.equal(capturedSaveParams[0].idoc_type, '1');
  assert.equal(capturedSaveParams[0].ai_doc_flag, undefined);
  assert.equal(capturedSaveParams[0].rfolder, 'ID-FOLDER-BIZ-001');
  assert.equal(capturedSaveParams[0].screaterequirementcp.file_label, '示例本地上传业务需求说明书.docx');

  // 上传成功后在「我的需求文档」列表中立刻可见
  const mineAfterUpload = await svc.listMyReqDocs({ scope: 'mine', currentPage: 1, numPerPage: 10 });
  assert.equal(mineAfterUpload.items[0].docId, localOut.docId);

  // 4. 需求澄清交付卡片场景（aiDocFlag=true + 用户改选子目录 ID-FOLDER-BIZ-003，不传 aidoctplDocId）
  const aiOut = await svc.uploadBusinessReqDoc({
    fileBuffer: Buffer.from('PK\x03\x04ai-docx-content'),
    fileName: '示例AI生成业务需求说明书.docx',
    folderId: 'ID-FOLDER-BIZ-003',
    aiDocFlag: true,
    docTitle: '示例AI生成业务需求说明书',
  });
  assert.equal(aiOut.ok, true);
  assert.equal(aiOut.aiDocFlag, true);
  assert.equal(aiOut.folder.path, '/业务需求文档/示例业务线1/示例部门1');
  assert.equal(capturedSaveParams[1].ai_doc_flag, '1');
  assert.equal(capturedSaveParams[1].icreate_type, '3');
  assert.equal(capturedSaveParams[1].idoc_type, '1');
  assert.equal(capturedSaveParams[1].rfolder, 'ID-FOLDER-BIZ-003');
  assert.equal('aidoctplDocId' in capturedSaveParams[1], false);

  // 5. 上游 VP203 修订模式业务错误（HTTP 500 + JSON 壳）必须精准透传中文提示
  await assert.rejects(
    () => svc.uploadBusinessReqDoc({
      fileBuffer: Buffer.from('PK\x03\x04revise'),
      fileName: '示例_REVISE_ERR_需求说明书.docx',
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('修订模式') && err.message.includes('VP203'),
  );

  // 6. 同源 HTTP 路由 GET /rmp/upload-meta 与 POST /rmp/docs/upload 二进制上传
  const httpApi = createWorkbenchHttpApi(svc, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });
  const metaRes = await httpApi.dispatch({
    method: 'GET',
    pathname: '/api/forge-devops-workbench/rmp/upload-meta',
    headers: { 'x-forge-workbench-request': '1' },
  });
  assert.equal(metaRes.status, 200);
  assert.equal(metaRes.body.defaultFolder.path, '/业务需求文档');

  const uploadHttpRes = await httpApi.dispatch({
    method: 'POST',
    pathname: '/api/forge-devops-workbench/rmp/docs/upload',
    params: new URLSearchParams({ fileName: 'HTTP上传测试.docx', folderId: 'ID-FOLDER-BIZ-004' }),
    headers: { 'x-forge-workbench-request': '1', 'content-type': 'application/octet-stream' },
    rawBody: Buffer.from('PK\x03\x04http-upload-bytes'),
  });
  assert.equal(uploadHttpRes.status, 200);
  assert.equal(uploadHttpRes.body.ok, true);
  assert.equal(uploadHttpRes.body.folder.id, 'ID-FOLDER-BIZ-004');
});
