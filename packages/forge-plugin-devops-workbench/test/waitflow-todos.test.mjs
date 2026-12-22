import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildPortalLinks } from '../src/portal-links.mjs';
import { createWorkbenchService } from '../src/service.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const MOCK_SERVER = join(REPO, 'scripts', 'probe', 'mock-dop-server.mjs');
const VALID_TOKEN = 'mock-dop-token';

async function freePort() {
  return new Promise((resolvePort, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolvePort(port));
    });
  });
}

async function startMockServer(t) {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [MOCK_SERVER], {
    env: { ...process.env, MOCK_DOP_PORT: String(port), MOCK_DOP_TOKEN: VALID_TOKEN },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill('SIGTERM'));
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/__mock/health`);
      if (res.ok) return baseUrl;
    } catch {
      // wait
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error('mock-dop-server did not start');
}

test('waitflow links: 覆盖 5 个 tab 跳转规则且绝不附加明文 token', () => {
  const links = buildPortalLinks('https://dop.corp.example');

  // 旧版流程：FDOP* 走 /dop/asd/{flowId}，其余走 /dop/odo/pages/content/pms/{flowId}/{flowId}
  assert.equal(
    links.oldFlowUrl('FDOP3501', 'task-old-001', 'wi-old-001'),
    'https://dop.corp.example/dop/asd/FDOP3501?flowId=FDOP3501&taskId=task-old-001&workitemId=wi-old-001',
  );
  assert.equal(
    links.oldFlowUrl('PMS9001', 'task-pms-1', 'wi-pms-1'),
    'https://dop.corp.example/dop/odo/pages/content/pms/PMS9001/PMS9001?flowId=PMS9001&taskId=task-pms-1&workitemId=wi-pms-1',
  );

  // 新版流程：/dop/asd/{definition.key}?taskId={task.id}
  assert.equal(
    links.bizFlowUrl('P008V1', 'task-new-001'),
    'https://dop.corp.example/dop/asd/P008V1?taskId=task-new-001',
  );

  // 需求平台：白名单字段序列化 params，绝不带 token=
  const rmpUrl = links.rmpTodoTaskUrl({
    iid: '1000000000000000007',
    sname: '示例需求条目_01',
    istatusid: '处理中',
    istatusidval: 'status_01',
    istatusidcode: 'S01',
    idoc_id: '2000000000000000011',
    rtaskidvpval: 'task-rdp-001',
    rrel_req_docvpval: 'DOC-MOCK-1002',
    itask_typevpval: 'tasktype_01',
    ientityid: 56,
    secretShouldBeIgnored: 'must-not-appear',
  });
  assert.ok(rmpUrl.startsWith('https://dop.corp.example/rdp/vpgatway/vrmprovider/rms/api/handleTask?params='));
  assert.equal(rmpUrl.includes('token='), false);
  assert.equal(rmpUrl.includes('secretShouldBeIgnored'), false);

  // 测试平台：flowTypeId 映射 tabKey（支持 FTMP 前缀与裸编号，未知回退原值），绝不带 token=
  assert.equal(
    links.tmpFlowUrl('FTMP01008', 'flow-tmp-001'),
    'https://dop.corp.example/tmp/tms/flowPlanDetail?from=n-dop&module=tms&flowTypeId=FTMP01008&flowId=flow-tmp-001',
  );
  assert.equal(
    links.tmpFlowUrl('FTMP01014', 'flow-tmp-002'),
    'https://dop.corp.example/tmp/tms/flowBugDetail?from=n-dop&module=tms&flowTypeId=FTMP01014&flowId=flow-tmp-002',
  );
  assert.equal(
    links.tmpFlowUrl('01026', 'flow-tmp-026'),
    'https://dop.corp.example/tmp/tms/djzStoryTestResultInfo?from=n-dop&module=tms&flowTypeId=01026&flowId=flow-tmp-026',
  );
  assert.equal(
    links.tmpFlowUrl('FTMP99999', 'flow-tmp-999'),
    'https://dop.corp.example/tmp/tms/FTMP99999?from=n-dop&module=tms&flowTypeId=FTMP99999&flowId=flow-tmp-999',
  );
});

test('waitflow 5-tab: 汇总 67 项、逐 tab 分页加载更多、关键字与流程类型筛选及空态合法处理', async (t) => {
  const baseUrl = await startMockServer(t);
  const svc = createWorkbenchService({
    config: { enabled: true, apiBaseUrl: baseUrl, authMode: 'iam', requestTimeoutMs: 5000 },
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { issuer: 'https://iam.corp.example', subject: '000001' } }),
      getAccessToken: async () => VALID_TOKEN,
    }),
  });
  t.after(() => svc.dispose());

  // 1. 首屏汇总：5 个 tab 总数 15+15+12+10+15 = 67
  const sum = await svc.getSummary();
  assert.equal(sum.todos.totalCount, 67);
  assert.equal(sum.todos.categories.oldFlow.items[0].title, '示例流程标题_01');
  assert.equal(sum.todos.categories.oldFlow.items[0].nodeName, '信息填写');
  assert.equal(sum.todos.categories.newFlow.items[0].title, '示例新版流程标题_01');
  assert.equal(sum.todos.categories.newFlow.items[0].code, 'P008V1');
  assert.equal(sum.todos.categories.rmp.items[0].title, '示例需求条目_01');
  assert.equal(sum.todos.categories.rmp.items[0].code, 'DOC-MOCK-1002');
  assert.equal(sum.todos.categories.tmpFlow.items[0].title, '示例测试流程标题_01');
  assert.equal(sum.todos.categories.tmpFlow.items[0].flowName, '测试计划审批');
  assert.equal(sum.todos.categories.itsm.items[0].title, '示例ITSM工单主题_01');
  assert.equal(sum.todos.categories.itsm.items[0].wjbiid, 'wjbiid-itsm-001');

  // 2. 分页加载更多（每个多页 tab 第 2 页独立请求）
  const rmpP2 = await svc.listTodos({ tab: 'rmp', page: 2, pageSize: 10 });
  assert.equal(rmpP2.count, 12);
  assert.equal(rmpP2.items.length, 2);
  assert.equal(rmpP2.hasMore, false);

  const newP2 = await svc.listTodos({ tab: 'newFlow', page: 2, pageSize: 10 });
  assert.equal(newP2.count, 15);
  assert.equal(newP2.items.length, 5);
  assert.equal(newP2.hasMore, false);

  const itsmP2 = await svc.listTodos({ tab: 'itsm', page: 2, pageSize: 10 });
  assert.equal(itsmP2.count, 15);
  assert.equal(itsmP2.items.length, 5);
  assert.equal(itsmP2.hasMore, false);

  // 3. 搜索与新版流程类型筛选
  const oldSearch = await svc.listTodos({ tab: 'oldFlow', page: 1, search: '标题_12' });
  assert.equal(oldSearch.count, 1);
  assert.equal(oldSearch.items[0].title, '示例流程标题_12');

  const newByDef = await svc.listTodos({ tab: 'newFlow', page: 1, definitionKey: 'P008V1' });
  assert.equal(newByDef.count, 5);
  assert.ok(newByDef.items.every((it) => it.code === 'P008V1'));

  const itsmSearch = await svc.listTodos({ tab: 'itsm', page: 1, search: '工单主题_02' });
  assert.equal(itsmSearch.count, 1);
  assert.equal(itsmSearch.items[0].wjbiid, 'wjbiid-itsm-002');

  // 4. 新版流程类型下拉
  const cfgs = await svc.listProcessConfigs();
  assert.equal(cfgs.ok, true);
  assert.deepEqual(cfgs.items.map((c) => c.key), ['P008V1', 'P009V3', 'P021V1']);

  // 5. 空态合法返回 0 不报错 & 非法 tab 拒绝
  const emptySearch = await svc.listTodos({ tab: 'oldFlow', page: 1, search: '不存在的流程关键字' });
  assert.equal(emptySearch.count, 0);
  assert.deepEqual(emptySearch.items, []);
  assert.equal(emptySearch.hasMore, false);

  await assert.rejects(
    () => svc.listTodos({ tab: 'invalidTab' }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
});
