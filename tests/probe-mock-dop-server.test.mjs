import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import http from 'node:http';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { HOST_PATH, SECRETS } from '../scripts/lib/sensitive-patterns.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES_DIR = join(REPO, 'scripts', 'probe', 'fixtures', 'dop-workbench');
const SCRIPT = join(REPO, 'scripts', 'probe', 'mock-dop-server.mjs');
const TOKEN = 'mock-dop-token';

function freePort() {
  return new Promise((resolvePort, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolvePort(port));
    });
  });
}

async function waitForHealth(baseUrl, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/__mock/health`);
      if (res.ok) return res.json();
    } catch {
      // 等待挡板监听就绪
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`mock-dop-server 未在 ${timeoutMs}ms 内就绪`);
}

function collectJsonFixtures(dir, relPrefix = '') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectJsonFixtures(full, rel));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      out.push(rel);
    }
  }
  return out.sort();
}

test('DOP 工作台离线夹具全部二次脱敏且结构合法、体积可控', () => {
  const files = collectJsonFixtures(FIXTURES_DIR);
  assert.ok(files.includes('manifest.json'));
  assert.ok(files.length >= 30);

  const manifest = JSON.parse(readFileSync(join(FIXTURES_DIR, 'manifest.json'), 'utf8'));
  const listed = new Set(manifest.map((entry) => entry.file));
  for (const f of files) {
    if (f !== 'manifest.json') assert.ok(listed.has(f), `${f} 应在 manifest.json 中登记`);
  }

  for (const f of files) {
    const full = join(FIXTURES_DIR, f);
    const sz = statSync(full).size;
    assert.ok(sz < 32 * 1024, `${f} 体积 (${sz}B) 超过 32 KiB 裁薄上限`);
    const txt = readFileSync(full, 'utf8');
    JSON.parse(txt);

    for (const line of txt.split('\n')) {
      const clean = line.replace(/\r$/, '');
      assert.equal(/[ \t]+$/.test(clean), false, `${f} 存在行尾空白`);
      assert.equal(HOST_PATH.test(clean), false, `${f} 含宿主机绝对路径`);
      for (const [re, label] of SECRETS) {
        assert.equal(re.test(clean), false, `${f} 命中敏感模式 ${label}`);
      }
    }

    const phones = txt.match(/\b1[3-9]\d{9}\b/gu) ?? [];
    assert.equal(phones.length, 0, `${f} 含 11 位手机号格式`);
    const privateIps = txt.match(/\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/gu);
    assert.equal(privateIps, null, `${f} 含内网私网 IP`);

    const nonLoopbackIps = (txt.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/gu) ?? []).filter((ip) => ip !== '127.0.0.1');
    assert.equal(nonLoopbackIps.length, 0, `${f} 含非 127.0.0.1 的 IPv4 地址: ${nonLoopbackIps.join(', ')}`);

    for (const match of txt.matchAll(/https?:\/\/([A-Za-z0-9.-]+)(?::\d+)?/gu)) {
      const host = match[1].toLowerCase();
      assert.ok(
        host === '127.0.0.1' || host === 'localhost' || host.endsWith('.example'),
        `${f} 含非占位/回环 URL 主机: ${host}`,
      );
    }

    const emails = txt.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu) ?? [];
    assert.equal(emails.length, 0, `${f} 含邮箱地址格式，请使用 [at] 占位`);
  }

  const profile = JSON.parse(readFileSync(join(FIXTURES_DIR, 'uam_myProfile.json'), 'utf8'));
  for (const key of ['loginCode', 'name', 'dashboardId', 'simulating', 'firstOrg', 'secondOrg', 'roles', 'teams']) {
    assert.ok(key in profile, `uam_myProfile.json 缺少键 ${key}`);
  }
  assert.equal(profile.loginCode, '000001', 'uam_myProfile.json 应使用占位工号 000001');
  assert.ok(String(profile.name).startsWith('示例'), 'uam_myProfile.json 姓名应为示例占位');
  assert.ok(String(profile.firstOrg?.code ?? '').startsWith('ORG-MOCK-'), 'uam_myProfile.json firstOrg.code 应使用 MOCK 占位');
  assert.ok(String(profile.secondOrg?.code ?? '').startsWith('ORG-MOCK-'), 'uam_myProfile.json secondOrg.code 应使用 MOCK 占位');
  assert.ok(profile.teams.length <= 2, 'myProfile.teams 应裁薄至代表样本');
});

test('mock-dop-server 完整仿真 DOP 双轨鉴权、7 路待办、三大进展板、需求/RMP 表单及故障注入', { timeout: 30_000 }, async (t) => {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [SCRIPT], {
    env: {
      ...process.env,
      MOCK_DOP_PORT: String(port),
      MOCK_DOP_TOKEN: TOKEN,
      MOCK_DOP_ACCEPT_AT_PREFIX: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGKILL'));

  const health = await waitForHealth(base);
  assert.equal(health.ok, true);
  assert.ok(health.fixtures >= 30);

  // 1. DOP 鉴权护栏：无头、Bearer 前缀均返回 403
  const noAuth = await fetch(`${base}/uam/api/user/myProfile`);
  assert.equal(noAuth.status, 403);
  assert.equal((await noAuth.json()).message, 'Access Denied');

  const noAuthText = await fetch(`${base}/uam/api/user/myProfile`, {
    headers: { 'x-mock-dop-error-mode': 'text' },
  });
  assert.equal(noAuthText.status, 403);
  assert.equal(await noAuthText.text(), 'Access Denied');

  const wrongBearer = await fetch(`${base}/uam/api/user/myProfile`, {
    headers: { authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(wrongBearer.status, 403);

  // 2. DOP 正常裸头（及模拟 IAM 的 at-* 令牌）
  const dopHeaders = { authorization: TOKEN };
  const profileRes = await fetch(`${base}/uam/api/user/myProfile`, { headers: dopHeaders });
  assert.equal(profileRes.status, 200);
  const profile = await profileRes.json();
  assert.equal(profile.loginCode, '000001');

  assert.deepEqual(await (await fetch(`${base}/uam/api/team/list`, { headers: dopHeaders })).json(), []);

  // 3. 6 路 DOP 待办 + 3 大进展板视角切换
  for (const [method, path, body] of [
    ['GET', '/asd/api/todo/list?pageNum=1&pageSize=10'],
    ['GET', '/asd/api/issue/myIssue/list?pageNum=1&pageSize=10&typeIds=main_story,assistance_story'],
    ['GET', '/odo/api/bizFlow/myTasks?pageNum=1&pageSize=5'],
    ['POST', '/tmp/api/app/defect/myDefect/query', JSON.stringify({ pageNum: 1, pageSize: 5 })],
    ['GET', '/odo/api/procalmation/list?page=1&size=10'],
    ['GET', '/odo/api/online/process/list?page=1&size=10&type=1'],
  ]) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body ? { ...dopHeaders, 'content-type': 'application/json' } : dopHeaders,
      body,
    });
    assert.equal(res.status, 200, `${method} ${path} 应返回 200`);
  }

  const reqMgr = await (await fetch(`${base}/asd/api/dashboard/requirement/progress?type=manager`, { headers: dopHeaders })).json();
  const reqBiz = await (await fetch(`${base}/asd/api/dashboard/requirement/progress?type=business`, { headers: dopHeaders })).json();
  assert.equal(typeof reqMgr.averageAcceptDays, 'number');
  assert.equal(reqBiz.averageAcceptDays, null);

  const relCreator = await (await fetch(`${base}/asd/api/release/progress?personnel=creator`, { headers: dopHeaders })).json();
  assert.ok('waitReleasingNum' in relCreator);
  const storyPart = await (await fetch(`${base}/asd/api/story/progress?personnel=participate`, { headers: dopHeaders })).json();
  assert.ok('normalNum' in storyPart);
  const projPart = await (await fetch(`${base}/ppm/api/project/progress?qType=participant`, { headers: dopHeaders })).json();
  assert.ok('releaseNum' in projPart && 'delayNum' in projPart);

  // 4. 我的需求互斥参数拦截 + 详情 + 故事 + 迭代桩
  const clash = await fetch(`${base}/asd/api/commonDashboard/requirement/query?managedByMe=true&participantHasMe=true`, {
    headers: dopHeaders,
  });
  assert.equal(clash.status, 400);

  const myReqs = await (
    await fetch(`${base}/asd/api/commonDashboard/requirement/query?managedByMe=true&pageNum=1&pageSize=10`, {
      headers: dopHeaders,
    })
  ).json();
  assert.ok(myReqs.items.length > 0);

  const storyOne = await (await fetch(`${base}/asd/api/story/one/2`, { headers: dopHeaders })).json();
  assert.equal(storyOne.sprint, undefined);
  assert.equal(storyOne.priority, null);
  assert.equal(storyOne.storyPoint, null);
  assert.ok(storyOne.requirement?.no);

  const storyNope = await fetch(`${base}/asd/api/story/one/NOPE`, { headers: dopHeaders });
  assert.equal(storyNope.status, 400);

  const procRes = await (await fetch(`${base}/odo/api/procalmation/list?page=1&size=10`, { headers: dopHeaders })).json();
  assert.ok(Array.isArray(procRes.data), 'procalmation.data 应为纯数组');
  assert.equal(typeof procRes.total, 'number');

  const itsmUrlRes = await (
    await fetch(`${base}/odo/api/online/process/url?wjbiid=WJBI-MOCK-01`, { headers: dopHeaders })
  ).json();
  assert.equal(itsmUrlRes.code, 0);
  assert.ok(itsmUrlRes.data.includes('/backstage/workflow/serviceApply/applyCopyView?wjbiid=WJBI-MOCK-01'));

  const sprintStub = await (await fetch(`${base}/asd/api/sprint/SPR-MOCK-001/issue/list`, { headers: dopHeaders })).json();
  assert.ok(Array.isArray(sprintStub.items) && sprintStub.items.length > 0);
  const oldSprint404 = await fetch(`${base}/asd/api/sprint/issue/list?storyId=2`, { headers: dopHeaders });
  assert.equal(oldSprint404.status, 404);

  // 5. RMP 双轨：直透返回 401 空体；/sso 换 _tk 后 Bearer 通过；getOutlineTree 拒绝 JSON、接受 form
  const directRmp = await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/api/listAllTodoTask`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ currentPage: 1, numPerPage: 10 }),
  });
  assert.equal(directRmp.status, 401);
  assert.equal(await directRmp.text(), '');

  const badSso = await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/api/sso?page=createRequirement`, { redirect: 'manual' });
  assert.equal(badSso.status, 401);

  const ssoRes = await fetch(
    `${base}/rdp/vpgatway/vrmprovider/rms/api/sso?page=createRequirement&token=${encodeURIComponent('at-iam-bridge-sample-12345')}`,
    { redirect: 'manual' },
  );
  assert.equal(ssoRes.status, 302);
  const cookie = ssoRes.headers.get('set-cookie') ?? '';
  const m = /_tk=([^;]+)/u.exec(cookie);
  assert.ok(m, 'SSO 应签发 _tk cookie');
  const rmpHeaders = { authorization: `Bearer ${m[1]}` };

  const docsRes = await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/api/listAllVerDoc`, {
    method: 'POST',
    headers: { ...rmpHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ quickSearch: '示例', currentPage: 1, numPerPage: 10 }),
  });
  assert.equal(docsRes.status, 200);
  assert.equal((await docsRes.json()).infocode, 'VP000000');

  const outlineWrongType = await fetch(`${base}/rdp/vpgatway/vrmprovider/vrm/docArt/getOutlineTree`, {
    method: 'POST',
    headers: { ...rmpHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({ docId: '1' }),
  });
  assert.equal(outlineWrongType.status, 400);

  const outlineOk = await fetch(`${base}/rdp/vpgatway/vrmprovider/vrm/docArt/getOutlineTree`, {
    method: 'POST',
    headers: { ...rmpHeaders, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ selectType: '1', docId: '90001001', currentPage: '1', numPerPage: '50' }),
  });
  assert.equal(outlineOk.status, 200);
  assert.ok((await outlineOk.json()).data.length > 0);

  const tabEmpty = await fetch(
    `${base}/rdp/vpgatway/vrmprovider/vrm/docArt/getTabContent?entityid=56&iid=1&emptyContent=1`,
    { headers: rmpHeaders },
  );
  assert.equal((await tabEmpty.json()).data.html, '<p class="nodata"></p>');

  const tabNode3Empty = await fetch(
    `${base}/rdp/vpgatway/vrmprovider/vrm/docArt/getTabContent?entityid=56&iid=90002003`,
    { headers: rmpHeaders },
  );
  assert.equal((await tabNode3Empty.json()).data.html, '<p class="nodata"></p>');

  // 5.1 仿真 DOP HTML 页面（含根路径 / 200 连通探测及外链/进展板路由示意）
  for (const pagePath of [
    '/',
    '/dop/asd/requirement?id=a6524d93122e4aab96022254da0c05cf',
    '/dop/asd/storyDetail?id=STORY-MOCK-1004',
    '/backstage/workflow/serviceApply/applyCopyView?wjbiid=WJBI-MOCK-01',
    '/dop/asd/dashboard',
    '/dop/asd/listmode?stageId=in_operation&from=dashboard',
    '/dop/asd/relManage?processStateId=approved&activeName=person',
    '/dop/asd/story?paramName=progressState&paramValue=normal',
    '/dop/asd/projectManage?stageId=new_create&tabName=responsible',
    '/rdp/',
  ]) {
    const htmlRes = await fetch(`${base}${pagePath}`);
    assert.equal(htmlRes.status, 200, `${pagePath} 应返回 200`);
    assert.match(htmlRes.headers.get('content-type') ?? '', /text\/html/u);
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(htmlRes.headers.get('cache-control'), 'no-store');
    const bodyText = await htmlRes.text();
    assert.ok(bodyText.includes('外网独立挡板示意页'), `${pagePath} 应含挡板提示`);
    assert.match(bodyText, /<meta name="color-scheme" content="light dark">/u, `${pagePath} 应声明深浅色 meta`);
    assert.match(bodyText, /color-scheme:\s*light dark;/u, `${pagePath} 应声明 color-scheme`);
    assert.match(bodyText, /@media \(prefers-color-scheme: dark\)/u, `${pagePath} 应含暗色媒体查询回退`);
    assert.match(bodyText, /light-dark\(/u, `${pagePath} 应含 light-dark() 映射`);
  }

  const rmpViewDocRes = await fetch(
    `${base}/rdp/vpgatway/vrmprovider/rms/api/viewDocContent?docId=90001001`,
    { redirect: 'manual' },
  );
  assert.equal(rmpViewDocRes.status, 302);
  assert.match(rmpViewDocRes.headers.get('location') ?? '', /^\/rdp\/#\/sso_login\?/u);

  // 6. 故障与空态注入
  const emptyIssues = await fetch(`${base}/asd/api/issue/myIssue/list?pageNum=1`, {
    headers: { ...dopHeaders, 'x-mock-scenario': 'empty' },
  });
  assert.deepEqual((await emptyIssues.json()).items, []);

  const rateLimited = await fetch(`${base}/asd/api/todo/list`, {
    headers: { ...dopHeaders, 'x-mock-fault': '429' },
  });
  assert.equal(rateLimited.status, 429);
  assert.equal(rateLimited.headers.get('retry-after'), '2');

  // 7. P0 需求澄清扩展路由（RAG 搜索 / 知识库 status=2 / 模板 137 / downloadDoc / 故事分页 / 附件下载）
  const ragEmpty = await fetch(`${base}/rdp/vpgatway/aiprovider/api/llm/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ search: 'NOMATCH' }),
  });
  assert.equal(ragEmpty.status, 200);
  assert.equal(await ragEmpty.text(), '');

  const ragMissingParam = await fetch(`${base}/rdp/vpgatway/aiprovider/api/llm/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(ragMissingParam.status, 200);
  assert.equal(await ragMissingParam.text(), '');

  const ragHitRaw = await fetch(`${base}/rdp/vpgatway/aiprovider/api/llm/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-mock-rag-shape': 'array' },
    body: JSON.stringify({ search: '组织结算' }),
  });
  assert.equal(ragHitRaw.status, 200);
  const ragHitText = await ragHitRaw.text();
  assert.ok(ragHitText.includes('"pageId":900719925474099311'), '挡板应输出裸18位整型以便真测字符串化解析');

  const rag404 = await fetch(`${base}/rdp/vpgatway/aiprovider/api/llm/searchX`, { method: 'POST' });
  assert.equal(rag404.status, 404);

  const kbStatus2Res = await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/newService/listPageByDocVer`, {
    method: 'POST',
    headers: { ...rmpHeaders, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ knowledgeBaseStatus: '2', currentPage: '1', numPerPage: '10' }),
  });
  assert.equal(kbStatus2Res.status, 200);
  const kbStatus2Json = await kbStatus2Res.json();
  assert.equal(kbStatus2Json.data.resultList.length, 2);
  assert.ok(kbStatus2Json.data.resultList.every((row) => row.status === '上架成功' && !('analysis' in row)));

  const tpl137Res = await fetch(`${base}/rdp/vpgatway/vrmprovider/api/all/pageData?entityid=137`, {
    method: 'POST',
    headers: { ...rmpHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(tpl137Res.status, 200);
  const tpl137Json = await tpl137Res.json();
  assert.equal(tpl137Json.data.resultList.length, 4);

  const downloadTplRes = await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/api/downloadDoc?docId=ID-MOCK-7593`, {
    headers: rmpHeaders,
  });
  assert.equal(downloadTplRes.status, 200);
  const downloadTplBuf = Buffer.from(await downloadTplRes.arrayBuffer());
  assert.equal(downloadTplBuf.subarray(0, 4).toString('hex'), '504b0304');

  const downloadInitTplRes = await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/api/downloadDoc?docId=ID-MOCK-7600`, {
    headers: rmpHeaders,
  });
  assert.equal(downloadInitTplRes.status, 200);
  const downloadInitTplBuf = Buffer.from(await downloadInitTplRes.arrayBuffer());
  assert.equal(downloadInitTplBuf.subarray(0, 4).toString('hex'), '504b0304');

  const storiesPaged = await (
    await fetch(`${base}/asd/api/requirement/a6524d93122e4aab96022254da0c05cf/story/paged?pageSize=20`, { headers: dopHeaders })
  ).json();
  assert.equal(storiesPaged.data.items.length, 2);
  assert.equal(storiesPaged.data.totalItems, 5);

  const req1009Res = await (
    await fetch(`${base}/asd/api/requirement/one/a6524d93122e4aab96022254da0c05cf`, { headers: dopHeaders })
  ).json();
  assert.equal(req1009Res.no, 'REQ-MOCK-1009');

  const req1005ById = await (
    await fetch(`${base}/asd/api/requirement/one/dc2cb51273ff489cada9fe06f7a9bb17`, { headers: dopHeaders })
  ).json();
  assert.equal(req1005ById.id, 'dc2cb51273ff489cada9fe06f7a9bb17');
  assert.equal(req1005ById.no, 'REQ-MOCK-1005');
  assert.notEqual(req1005ById.name, req1009Res.name);
  assert.notEqual(req1005ById.backGround, req1009Res.backGround);

  const req1005ByNo = await (
    await fetch(`${base}/asd/api/requirement/one/REQ-MOCK-1005`, { headers: dopHeaders })
  ).json();
  assert.equal(req1005ByNo.id, 'dc2cb51273ff489cada9fe06f7a9bb17');
  assert.equal(req1005ByNo.no, 'REQ-MOCK-1005');

  const req1006Res = await (
    await fetch(`${base}/asd/api/requirement/one/4ad274004f5e4a84a5218cca3b43571f`, { headers: dopHeaders })
  ).json();
  assert.equal(req1006Res.id, '4ad274004f5e4a84a5218cca3b43571f');
  assert.equal(req1006Res.no, 'REQ-MOCK-1006');

  const req1007Res = await (
    await fetch(`${base}/asd/api/requirement/one/2166ff03c7124b459b8ea96d6bbd22f6`, { headers: dopHeaders })
  ).json();
  assert.equal(req1007Res.id, '2166ff03c7124b459b8ea96d6bbd22f6');
  assert.equal(req1007Res.no, 'REQ-MOCK-1007');

  const reqUnknownRes = await fetch(`${base}/asd/api/requirement/one/REQ-NONEXISTENT-9999`, { headers: dopHeaders });
  assert.equal(reqUnknownRes.status, 400);

  const attList = await (
    await fetch(`${base}/asd/api/requirement/a6524d93122e4aab96022254da0c05cf/attachment`, { headers: dopHeaders })
  ).json();
  assert.equal(attList.length, 2);

  const att1005List = await (
    await fetch(`${base}/asd/api/requirement/dc2cb51273ff489cada9fe06f7a9bb17/attachment`, { headers: dopHeaders })
  ).json();
  assert.equal(att1005List.length, 2);
  assert.equal(att1005List[0].requirementId, 'dc2cb51273ff489cada9fe06f7a9bb17');

  const attUnknownRes = await fetch(`${base}/asd/api/requirement/REQ-NONEXISTENT-9999/attachment`, { headers: dopHeaders });
  assert.equal(attUnknownRes.status, 400);

  const attDocRes = await fetch(`${base}/asd/api/requirement/${attList[0].id}/attachment/download`, { headers: dopHeaders });
  assert.equal(attDocRes.status, 200);
  assert.match(attDocRes.headers.get('content-disposition') ?? '', /^attachment;filename=/u);
  const attDocBuf = Buffer.from(await attDocRes.arrayBuffer());
  assert.equal(attDocBuf.subarray(0, 8).toString('hex'), 'd0cf11e0a1b11ae1');

  const attNopeRes = await fetch(`${base}/asd/api/requirement/NOPE/attachment/download`, { headers: dopHeaders });
  assert.equal(attNopeRes.status, 400);
  assert.equal((await attNopeRes.json()).message, '附件不存在');

  // 8. EKB 直连向量检索挡板接口校验（免 _tk、缺 ipPort 错、无效库 code 99、18 位大整数、NOMATCH 低分切片）
  const ekbHitRes = await fetch(`${base}/ekb/api/openapi/ai/v1/vector/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      appId: 'AIH-MOCK',
      userId: 'svc-mock',
      tenantId: '700000000000000100',
      ipPort: '127.0.0.1:80',
      query: '结算审批',
      knowledgeIdList: ['700000000000000101'],
    }),
  });
  assert.equal(ekbHitRes.status, 200);
  const ekbHitText = await ekbHitRes.text();
  assert.ok(ekbHitText.includes('"pageId":900719925474099311'));
  const ekbHitParsed = JSON.parse(ekbHitText);
  assert.equal(ekbHitParsed.code, '1');
  assert.equal(ekbHitParsed.data.length, 3);

  const ekbBadKb = await (await fetch(`${base}/ekb/api/openapi/ai/v1/vector/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      appId: 'AIH-MOCK',
      userId: 'svc-mock',
      tenantId: '700000000000000100',
      ipPort: '127.0.0.1:80',
      query: '结算',
      knowledgeList: ['700000000000000100-700000000000000101'],
    }),
  })).json();
  assert.equal(ekbBadKb.code, '99');

  const ekbNoIp = await (await fetch(`${base}/ekb/api/openapi/ai/v1/vector/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      appId: 'AIH-MOCK',
      userId: 'svc-mock',
      tenantId: '700000000000000100',
      query: '结算',
      knowledgeIdList: ['700000000000000101'],
    }),
  })).json();
  assert.equal(ekbNoIp.code, '0');

  const ekbLowOnly = await (await fetch(`${base}/ekb/api/openapi/ai/v1/vector/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      appId: 'AIH-MOCK',
      userId: 'svc-mock',
      tenantId: '700000000000000100',
      ipPort: '127.0.0.1:80',
      query: 'NOMATCH',
      knowledgeIdList: ['700000000000000101'],
    }),
  })).json();
  assert.equal(ekbLowOnly.code, '1');
  assert.equal(ekbLowOnly.data.length, 1);
  assert.ok(ekbLowOnly.data[0].score.value < 0.05);

  const ekbDefaultReq = await (await fetch(`${base}/ekb/api/openapi/ai/v1/vector/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      appId: 'AIH',
      userId: 'heluo-forge',
      tenantId: '741322260231425739',
      ipPort: '127.0.0.1:80',
      query: '结算审批',
      knowledgeIdList: ['782631951489780631'],
    }),
  })).json();
  assert.equal(ekbDefaultReq.code, '1');
  assert.equal(ekbDefaultReq.data.length, 3);

  const ekbDefaultArch = await (await fetch(`${base}/ekb/api/openapi/ai/v1/vector/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      appId: 'AIH',
      userId: 'heluo-forge',
      tenantId: '741322260231425739',
      ipPort: '127.0.0.1:80',
      query: '接口规范',
      knowledgeIdList: ['794513712233657097'],
    }),
  })).json();
  assert.equal(ekbDefaultArch.code, '1');
  assert.equal(ekbDefaultArch.data.length, 2);

  // 9. 企业文档品牌接口（免鉴权 200、PNG + SHA-256 一致、uiLabels、templates 及 x-mock-brand-labels 覆盖）
  const brandRes = await fetch(`${base}/aic/api/workbench/doc-brand-profile`);
  assert.equal(brandRes.status, 200);
  const brandJson = await brandRes.json();
  assert.equal(brandJson.code, 200);
  assert.equal(brandJson.data?.orgShortName, '示例企业');
  assert.deepEqual(brandJson.data?.uiLabels, {
    workbenchTitle: 'DOP 工作台',
    dopPlatformName: 'DOP',
    rdpPlatformName: 'RDP',
  });
  const logoBuf = Buffer.from(brandJson.data?.logo?.pngBase64 ?? '', 'base64');
  assert.equal(logoBuf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(createHash('sha256').update(logoBuf).digest('hex'), brandJson.data?.logo?.sha256);
  assert.ok(brandJson.data?.templates?.['business-req-v1.6']);
  assert.ok(brandJson.data?.templates?.['business-req-initiation-v1.6']);

  const asciiBrandHeader = JSON.stringify({
    orgShortName: '覆写企业',
    uiLabels: { workbenchTitle: '自定义工作台', dopPlatformName: 'DOP2', rdpPlatformName: 'RDP2' },
  }).replace(/[^\x00-\x7f]/gu, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

  const overrideRes = await fetch(`${base}/aic/api/workbench/doc-brand-profile`, {
    headers: {
      'x-mock-brand-labels': asciiBrandHeader,
    },
  });
  assert.equal(overrideRes.status, 200);
  const overrideJson = await overrideRes.json();
  assert.equal(overrideJson.data?.orgShortName, '覆写企业');
  assert.equal(overrideJson.data?.uiLabels?.workbenchTitle, '自定义工作台');
  assert.equal(overrideJson.data?.uiLabels?.rdpPlatformName, 'RDP2');

  // 10. 研发域 7 端点（四角色故事 7/7/1/4、并集 11、系统变更 45 + 翻页、故事下多/单/空三形态、详情/简要/模式字典、外链 HTML）
  const devAuth = { Authorization: TOKEN };
  const roleExpect = [
    ['assignedToMe', 7],
    ['managedByMe', 7],
    ['acceptanceByMe', 1],
    ['createdByMe', 4],
  ];
  for (const [role, expectedTotal] of roleExpect) {
    const r = await fetch(`${base}/asd/api/issue/myIssue/list?typeIds=main_story,assistance_story&${role}=true&pageNum=1&pageSize=10`, {
      headers: devAuth,
    });
    assert.equal(r.status, 200);
    const body = await r.json();
    assert.equal(body.totalItems, expectedTotal, `角色 ${role} 故事数应为 ${expectedTotal}`);
  }
  const conflictRole = await fetch(`${base}/asd/api/issue/myIssue/list?typeIds=main_story,assistance_story&assignedToMe=true&managedByMe=true`, {
    headers: devAuth,
  });
  assert.equal(conflictRole.status, 400);

  const kpiStory = await (await fetch(`${base}/asd/api/issue/myIssue/list?typeIds=main_story,assistance_story&pageNum=1&pageSize=10`, {
    headers: devAuth,
  })).json();
  assert.equal(kpiStory.totalItems, 11);

  const chgPage1 = await (await fetch(`${base}/asd/api/issue/myIssue/list?typeIds=system_change&pageNum=1&pageSize=10`, {
    headers: devAuth,
  })).json();
  assert.equal(chgPage1.totalItems, 45);
  assert.equal(chgPage1.pageNum, 1);

  const chgPage2 = await (await fetch(`${base}/asd/api/issue/myIssue/list?typeIds=system_change&pageNum=2&pageSize=10`, {
    headers: devAuth,
  })).json();
  assert.equal(chgPage2.pageNum, 2);

  const chgMulti = await (await fetch(`${base}/asd/api/story/a1b482d506b44a1bad233e210e9df2c7/systemChange/list`, { headers: devAuth })).json();
  assert.ok(Array.isArray(chgMulti) && chgMulti.length === 4);

  const chgSingle = await (await fetch(`${base}/asd/api/story/e30e39cddd8148689cddf92f1255bfe2/systemChange/list`, { headers: devAuth })).json();
  assert.ok(Array.isArray(chgSingle) && chgSingle.length === 1);

  const chgEmpty = await (await fetch(`${base}/asd/api/story/00000000000000000000000000000000/systemChange/list`, { headers: devAuth })).json();
  assert.ok(Array.isArray(chgEmpty) && chgEmpty.length === 0);

  const chgDetail = await (await fetch(`${base}/asd/api/systemChange/one/239b25060a1e4e48b6b0795139018e04`, { headers: devAuth })).json();
  assert.equal(chgDetail.code, 'CHG-MOCK-1002');
  assert.equal(chgDetail.mode?.id, 'code_development');

  const chgBrief = await (await fetch(`${base}/asd/api/systemChange/code/CHG-MOCK-1001/brief`, { headers: devAuth })).json();
  assert.equal(chgBrief.code, 'CHG-MOCK-1001');
  assert.ok(Array.isArray(chgBrief.state?.nextStates) && chgBrief.state.nextStates.length > 0);

  const chgModes = await (await fetch(`${base}/asd/api/systemChange/mode/all`, { headers: devAuth })).json();
  assert.ok(Array.isArray(chgModes) && chgModes.length === 4);

  const chgHtml = await fetch(`${base}/dop/asd/systemChange?id=239b25060a1e4e48b6b0795139018e04`);
  assert.equal(chgHtml.status, 200);
  assert.ok((await chgHtml.text()).includes('CHG-MOCK-1002'));

  const assistHtml = await fetch(`${base}/dop/asd/assisStoryDetail?id=e30e39cddd8148689cddf92f1255bfe2`);
  assert.equal(assistHtml.status, 200);
  assert.ok((await assistHtml.text()).includes('辅办'));

  // 11. RDP SSO _u_info Cookie + POST /rdp/vpgatway/vrmprovider/vrm/doc/listPage 协议仿真
  const docSsoRes = await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/api/sso?page=createRequirement&token=${TOKEN}`, {
    redirect: 'manual',
  });
  assert.equal(docSsoRes.status, 302);
  const ssoCookies = docSsoRes.headers.getSetCookie();
  const docTkCookie = ssoCookies.find((c) => c.startsWith('_tk=')) ?? '';
  const docUInfoCookie = ssoCookies.find((c) => c.startsWith('_u_info=')) ?? '';
  assert.ok(docTkCookie.startsWith('_tk=tk-'));
  assert.ok(docUInfoCookie.startsWith('_u_info='));
  const docTkVal = docTkCookie.split(';')[0].slice(4);
  const uInfoObj = JSON.parse(Buffer.from(docUInfoCookie.split(';')[0].slice(8), 'base64').toString('utf8'));
  assert.equal(uInfoObj.userid, '9000000001');

  const docRmpBearer = { authorization: `Bearer ${docTkVal}` };

  // 10a. form-encoded 传 19 位 inamerole 命中 4 条；传工号或姓名命中 0 条
  const listPageUrl = `${base}/rdp/vpgatway/vrmprovider/vrm/doc/listPage`;
  const mineForm = await (await fetch(listPageUrl, {
    method: 'POST',
    headers: { ...docRmpBearer, 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: new URLSearchParams({
      currentPage: '1',
      numPerPage: '10',
      condition: JSON.stringify([{ field_name: 'inamerole', field_value: uInfoObj.userid }]),
    }).toString(),
  })).json();
  assert.equal(mineForm.infocode, 'VP000000');
  assert.equal(mineForm.data.totalRows, 4);
  assert.equal(mineForm.data.resultList[0]._writingtask, '1');

  const empNoForm = await (await fetch(listPageUrl, {
    method: 'POST',
    headers: { ...docRmpBearer, 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: new URLSearchParams({
      currentPage: '1',
      numPerPage: '10',
      condition: JSON.stringify([{ field_name: 'inamerole', field_value: '000001' }]),
    }).toString(),
  })).json();
  assert.equal(empNoForm.data.totalRows, 0, 'inamerole 传 6 位工号必须返回 0 条');

  // 10b. JSON body 传参被静默忽略（返回全量 12 条）
  const ignoredJsonBody = await (await fetch(listPageUrl, {
    method: 'POST',
    headers: { ...docRmpBearer, 'content-type': 'application/json' },
    body: JSON.stringify({
      currentPage: 1,
      numPerPage: 10,
      condition: JSON.stringify([{ field_name: 'inamerole', field_value: uInfoObj.userid }]),
    }),
  })).json();
  assert.equal(ignoredJsonBody.data.totalRows, 12, 'JSON body 传参应按实测被静默忽略并返回全量');

  // 10c. condition 含 expression:"like" 必须模拟后端 VP302503 500 错误
  const likeErr = await (await fetch(listPageUrl, {
    method: 'POST',
    headers: { ...docRmpBearer, 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body: new URLSearchParams({
      currentPage: '1',
      numPerPage: '10',
      condition: JSON.stringify([{ field_name: 'sname', field_value: 'test', expression: 'like' }]),
    }).toString(),
  })).json();
  assert.equal(likeErr.infocode, 'VP302503');
  assert.equal(likeErr.status, 500);

  // 12. OA审批两步写链路与提出状态机仿真（listReqDoc -> createBusinessTask -> demandSynchronization -> syncOAReqStatus）
  const unproposedRes = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/api/listReqDoc`, {
    method: 'POST',
    headers: { ...docRmpBearer, 'content-type': 'application/json' },
    body: JSON.stringify({ userId: uInfoObj.username }),
  })).json();
  assert.equal(unproposedRes.infocode, 'VP000000');
  assert.ok(Array.isArray(unproposedRes.data) && unproposedRes.data.length >= 2);
  const targetDoc = unproposedRes.data[0];

  // 非 multipart/form-data 或缺失拼写字段被拒
  const badCreate = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/vrm/business/createBusinessTask`, {
    method: 'POST',
    headers: { ...docRmpBearer, 'content-type': 'application/json' },
    body: JSON.stringify({ sparam: '{}' }),
  })).json();
  assert.equal(badCreate.infocode, 'VP400002');

  const createFd = new FormData();
  createFd.append('sparam', JSON.stringify({
    sbussinessname: '挡板测试OA需求',
    rbrproposerperson: uInfoObj.userid,
    tbr_assign_time: '2026-12-23 00:00:00',
    sdemandbackground: '挡板测试背景',
    sdescription: '挡板测试概述',
    sfileinifo: '',
  }));
  const createdTask = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/vrm/business/createBusinessTask`, {
    method: 'POST',
    headers: docRmpBearer,
    body: createFd,
  })).json();
  assert.equal(createdTask.infocode, 'VP000000');
  assert.ok(createdTask.data?.iid);

  // 可控同步失败头 x-mock-oa-fail: 1
  const syncFdFail = new FormData();
  syncFdFail.append('busReqId', createdTask.data.iid);
  syncFdFail.append('filesStr', JSON.stringify([{ docid: targetDoc.docId }]));
  const syncFailRes = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/dataSync/demandSynchronization`, {
    method: 'POST',
    headers: { ...docRmpBearer, 'x-mock-oa-fail': '1' },
    body: syncFdFail,
  })).json();
  assert.equal(syncFailRes.infocode, 'VP500001');
  assert.equal(syncFailRes.data.flag, false);

  // 正常同步成功，文档状态切为 1002235（已提出）并从 listReqDoc 消失
  const syncFdOk = new FormData();
  syncFdOk.append('busReqId', createdTask.data.iid);
  syncFdOk.append('filesStr', JSON.stringify([{ docid: targetDoc.docId }]));
  const syncOkRes = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/dataSync/demandSynchronization`, {
    method: 'POST',
    headers: docRmpBearer,
    body: syncFdOk,
  })).json();
  assert.equal(syncOkRes.infocode, 'VP000000');
  assert.equal(syncOkRes.data.flag, true);

  const afterSync = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/api/listReqDoc`, {
    method: 'POST',
    headers: { ...docRmpBearer, 'content-type': 'application/json' },
    body: JSON.stringify({ userId: uInfoObj.username }),
  })).json();
  assert.equal(afterSync.data.some((d) => d.docId === targetDoc.docId), false);

  // OA 回调 invalid 回退 1002234 后重新出现；finished 置 1002236
  const cbInvalid = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/api/syncOAReqStatus`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phase: 'invalid', docIds: targetDoc.docId }),
  })).json();
  assert.equal(cbInvalid.data.stateCode, 1002234);
  const afterRollback = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/rms/api/listReqDoc`, {
    method: 'POST',
    headers: { ...docRmpBearer, 'content-type': 'application/json' },
    body: JSON.stringify({ userId: uInfoObj.username }),
  })).json();
  assert.equal(afterRollback.data.some((d) => d.docId === targetDoc.docId), true);

  // 13. 业务需求文档上传仿真（getFolderTreeData -> getUploadFileSize -> vrm/upload -> saveDoc 含 VP203 修订错误）
  const treeRes = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/vrm/documentfolder/getFolderTreeData?authTree=true`, {
    headers: docRmpBearer,
  })).json();
  assert.equal(treeRes.infocode, 'VP000000');
  assert.equal(treeRes.data.resultList.childFolders[0].path, '/业务需求文档');
  assert.equal(treeRes.data.resultList.childFolders[0].useAuth, 2);

  // getUploadFileSize 传 JSON body 必报 HTTP 500 VP300500，form-urlencoded 返回 "100"
  const badSizeRes = await fetch(`${base}/rdp/vpgatway/vrmprovider/vrm/doc/getUploadFileSize`, {
    method: 'POST',
    headers: { ...docRmpBearer, 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'file_size' }),
  });
  assert.equal(badSizeRes.status, 500);
  const okSizeJson = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/vrm/doc/getUploadFileSize`, {
    method: 'POST',
    headers: { ...docRmpBearer, 'content-type': 'application/x-www-form-urlencoded' },
    body: 'code=file_size',
  })).json();
  assert.equal(okSizeJson.data, '100');

  // 上传文件 + 保存文档 + 修订模式 VP203 校验
  const upFd = new FormData();
  upFd.append('file', new Blob([Buffer.from('PK\x03\x04mock-docx')], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), '挡板测试业务需求.docx');
  const upJson = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/vrm/upload`, {
    method: 'POST',
    headers: docRmpBearer,
    body: upFd,
  })).json();
  assert.equal(upJson.infocode, 'VP000000');
  assert.ok(upJson.data.fileid.startsWith('20261224/'));

  const saveFd = new FormData();
  saveFd.append('entityid', '55');
  saveFd.append('viewcode', 'all');
  saveFd.append('sparam', JSON.stringify({
    idoc_type: '1',
    screaterequirementcp: { file: upJson.data.fileid, file_label: upJson.data.filename },
    rfolder: 'ID-FOLDER-BIZ-001',
    rbelong_sys: '',
    icreate_type: '1',
    sdoc_source: '1',
  }));
  const saveJson = await (await fetch(`${base}/rdp/vpgatway/vrmprovider/vrm/doc/saveDoc`, {
    method: 'POST',
    headers: docRmpBearer,
    body: saveFd,
  })).json();
  assert.equal(saveJson.infocode, 'VP000000');
  assert.ok(saveJson.data.docId.startsWith('ID-MOCK-UP-'));

  const reviseFd = new FormData();
  reviseFd.append('entityid', '55');
  reviseFd.append('viewcode', 'all');
  reviseFd.append('sparam', JSON.stringify({
    idoc_type: '1',
    screaterequirementcp: { file: upJson.data.fileid, file_label: 'REVISE_ERR_文档.docx' },
    rfolder: 'ID-FOLDER-BIZ-001',
  }));
  const reviseRes = await fetch(`${base}/rdp/vpgatway/vrmprovider/vrm/doc/saveDoc`, {
    method: 'POST',
    headers: docRmpBearer,
    body: reviseFd,
  });
  assert.equal(reviseRes.status, 500);
  const reviseJson = await reviseRes.json();
  assert.equal(reviseJson.infocode, 'VP203');
  assert.ok(reviseJson.msg.includes('修订模式'));
});
