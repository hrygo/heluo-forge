import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { apply } from '@heluo/forge-plugin-wps';
import { createCloudPublisher, createFileDelivery } from '../packages/forge-plugin-xiaoyuan/src/file-delivery.mjs';

const site = 'https://docs.corp.example';
const url = site + '/view/report';
const file = { display: '报告.md', url };

async function fixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'xiaoyuan-wps-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'report.md');
  await writeFile(path, '# Report');
  const principal = { issuer: 'https://iam.corp.example', subject: 'svc-ci' };
  const session = { signedIn: true, principal };
  const grant = {
    v: 1, site, appId: 'sample', exUserId: principal.subject, status: 'ok',
    accessToken: 'synthetic', expiresAt: Date.now() + 3600_000,
  };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    const stage = new URL(target).pathname.split('/').pop();
    calls.push(stage);
    const reply = (data) => Response.json({ code: 0, data });
    if (stage === 'drives') return reply({ items: [{ id: 'd1', allotee_type: options.drive ?? 'user' }] });
    if (stage === 'search' || stage === 'children') {
      return reply({
        items: options.existing ? [{ id: 'f1', name: 'report.md' }] : [],
        next_page_token: options.truncated ? 'more' : '',
      });
    }
    if (stage === 'request_upload') {
      assert.equal(JSON.parse(init.body).on_name_conflict, 'fail');
      if (options.race) return Response.json({ code: 400008007 });
      return reply({ id: 'up1', store_request: { url: site + '/store', method: 'PUT' } });
    }
    if (stage === 'store') {
      assert.equal(Buffer.from(init.body).toString(), '# Report');
      return options.store?.(init.signal) ?? new Response('');
    }
    if (stage === 'commit_upload') return reply({ id: 'f1', name: file.display, link_url: options.url ?? url });
    if (stage === 'f1') return reply({ id: 'f1', name: file.display, link_url: options.url ?? url });
    throw new Error('Unexpected request ' + stage);
  });

  const tools = new Map();
  const services = {
    iam: options.withoutIam ? undefined : { getSession: () => session },
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name); } },
    credentials: {
      readRecord: async key => key === 'forge-docs/session' && !options.withoutGrant ? { kind: 'grant', payload: grant } : undefined,
      modifyRecord: async (_key, fn) => fn(undefined),
      deleteRecord: async () => {},
      resolve: async () => ({ value: 'synthetic' }),
    },
  };
  apply({
    get: key => services[key],
    provide(key, value) { services[key] = value; },
    effect(fn) { t.after(fn()); },
    inject(deps, fn) {
      if (deps.every(key => services[key])) {
        const dispose = fn(services);
        if (dispose) t.after(dispose);
      }
      return () => {};
    },
  }, { ksoBaseUrl: site, appId: 'sample' });
  assert.equal(tools.size, 6);
  assert.deepEqual(calls, []);
  const delivery = createFileDelivery({
    publish: createCloudPublisher(() => services.forgeCloudDocs), report: () => {},
  });
  t.after(() => delivery.close());
  const agent = { ctx: { tools: services.tools, systemPrompt: { section: () => () => {} } } };
  const signal = new AbortController().signal;
  const turn = delivery.begin(agent, { root, signal, authorize: async () => true, mark() {} });
  return {
    turn, calls, session, grant, path, root, services,
    deliver: () => tools.get('deliver_file').execute({ path }, { agent, signal }),
    upload: args => tools.get('forge_docs_upload').execute({ filePath: path, ...args }, { agent: { session: { header: { cwd: root } } }, signal }),
  };
}

for (const mode of ['deliver_file', 'present']) {
  test('小原通过 WPS 交付成品并去重 ' + mode, async t => {
    const { turn, deliver, calls } = await fixture(t);
    if (mode === 'deliver_file') await Promise.all([deliver(), deliver()]);
    turn.declare('report.md');
    turn.close();
    assert.deepEqual(await turn.finish({ text: '完成' }), { text: '完成', files: [file] });
    assert.deepEqual(calls, ['drives', 'children', 'request_upload', 'store', 'commit_upload']);
  });
}

test('WPS 工具的真实上传结果可直接用于小原交付，不再访问上传接口', async t => {
  const { turn, calls, path, upload, deliver } = await fixture(t);
  const first = await upload();
  assert.equal(first.status, 'ready');
  assert.deepEqual(calls, ['drives', 'search']);
  turn.uploadResult(path, first);
  const result = await upload({ resolution: 'create', decisionToken: first.decisionToken });
  assert.equal(result.status, 'uploaded');
  turn.uploadResult(path, result);
  assert.deepEqual(await deliver(), { uploaded: true, ...file });
  turn.declare('report.md');
  assert.deepEqual(await turn.finish({ text: '完成' }), { text: '完成', files: [file] });
  assert.deepEqual(calls, ['drives', 'search', 'search', 'request_upload', 'store', 'commit_upload']);
});

test('仅预检的文件等待用户确认，deliver_file 和 present 都不能代替确认', async t => {
  const { turn, calls, path, upload, deliver } = await fixture(t);
  const ready = await upload();
  assert.equal(ready.status, 'ready');
  turn.uploadResult(path, ready);
  await assert.rejects(deliver(), /确认/u);
  turn.declare('report.md');
  const outcome = await turn.finish({});
  assert.match(outcome.error, /确认/u);
  assert.equal(outcome.files, undefined);
  assert.deepEqual(calls, ['drives', 'search']);
});

test('自动交付在目录列举不完整时停止', async t => {
  const { services, path, root, calls } = await fixture(t, { truncated: true });
  assert.deepEqual(await services.forgeCloudDocs.publish({ root, path }), { ok: false, code: 'LISTING_TRUNCATED' });
  assert.equal(calls.includes('request_upload'), false);
});

test('自动交付在写入时出现同名文件，不改名、不重试', async t => {
  const { services, path, root, calls } = await fixture(t, { race: true });
  assert.deepEqual(await services.forgeCloudDocs.publish({ root, path }), { ok: false, code: 'NAME_CONFLICT' });
  assert.deepEqual(calls, ['drives', 'children', 'request_upload']);
});

test('自动交付遇到同名文件停下，不覆盖、不返回决策令牌', async t => {
  const { turn, calls } = await fixture(t, { existing: true });
  turn.declare('report.md');
  assert.match((await turn.finish({})).error, /同名/u);
  assert.deepEqual(calls, ['drives', 'children']);
});

test('云端已提交但没有链接时不交付卡片或重传', async t => {
  const { turn, calls, deliver } = await fixture(t, { url: '' });
  await assert.rejects(deliver(), /没有可用的查看链接/u);
  turn.declare('report.md');
  assert.match((await turn.finish({})).error, /没有可用的查看链接/u);
  assert.equal(calls.filter(stage => stage === 'commit_upload').length, 1);
});

test('没有个人云盘时不将成品上传到团队盘', async t => {
  const { turn, calls } = await fixture(t, { drive: 'group' });
  turn.declare('report.md');
  assert.match((await turn.finish({})).error, /个人云盘/u);
  assert.deepEqual(calls, ['drives']);
});

test('员工身份缺失时服务与上传工具均在联网前拒绝', async t => {
  const { deliver, upload, calls } = await fixture(t, { withoutIam: true });
  await assert.rejects(deliver(), /企业账号/u);
  assert.equal((await upload()).code, 'DOCS_IAM_REQUIRED');
  assert.deepEqual(calls, []);
});

test('云文档未授权时提示去绑定电脑的设置页操作，不发起上传', async t => {
  const { deliver, turn, calls } = await fixture(t, { withoutGrant: true });
  await assert.rejects(deliver(), {
    code: 'FILE_DELIVERY_FAILED',
    message: /1\. 打开小原 Work → 设置 → 云文档。\n2\. 点击「云文档授权」或「重新授权」。/u,
  });
  const outcome = await turn.finish({ text: '已生成报告' });
  assert.match(outcome.error, /手机上查看和下载文件.*上传到你的个人云盘/u);
  assert.match(outcome.error, /已连接.*重新发送文件/u);
  assert.equal(outcome.files, undefined);
  assert.deepEqual(calls, []);
});

test('授权过期、账号不符和受保护文件被拒绝，不读取下游接口', async t => {
  const { services, path, root, grant, calls } = await fixture(t);
  const publish = () => services.forgeCloudDocs.publish({ root, path });
  grant.status = 'need_reauth';
  assert.deepEqual(await publish(), { ok: false, code: 'WPS_AUTH_REQUIRED' });
  grant.status = 'ok';
  grant.exUserId = 'other';
  assert.deepEqual(await publish(), { ok: false, code: 'WPS_AUTH_REQUIRED' });
  grant.exUserId = 'svc-ci';
  const secret = join(root, '.env');
  await writeFile(secret, 'synthetic');
  assert.deepEqual(await services.forgeCloudDocs.publish({ root, path: secret }), { ok: false, code: 'PROTECTED_FILE' });
  assert.deepEqual(calls, []);
});

test('登录状态不明时拒绝，重新登录后可再次交付', async t => {
  const { services, calls, path, root, session } = await fixture(t);
  const publish = () => services.forgeCloudDocs.publish({ root, path });
  delete session.signedIn;
  assert.deepEqual(await publish(), { ok: false, code: 'IAM_REQUIRED' });
  assert.deepEqual(calls, []);
  session.signedIn = true;
  assert.deepEqual(await publish(), { ok: true, file });
});

test('上传中退出企业账号，阻止提交', async t => {
  const { session, deliver, calls } = await fixture(t, { store() { session.signedIn = false; } });
  await assert.rejects(deliver(), /企业账号/u);
  assert.deepEqual(calls, ['drives', 'children', 'request_upload', 'store']);
});

test('停止交办中断 WPS 传输，不再提交', { timeout: 3000 }, async t => {
  const started = Promise.withResolvers();
  const { turn, calls } = await fixture(t, {
    store(signal) {
      started.resolve(signal);
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    },
  });
  turn.declare('report.md');
  turn.close();
  const result = turn.finish({});
  const signal = await Promise.race([started.promise, result.then(() => null)]);
  assert.ok(signal);
  turn.cancel();
  assert.equal(signal.aborted, true);
  assert.ok((await result).error);
  assert.equal(calls.includes('commit_upload'), false);
});
