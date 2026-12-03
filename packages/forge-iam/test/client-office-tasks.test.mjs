import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mountPage } from './support/client-page.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const clientPath = join(here, '..', 'client.js');

const ready = {
  state: 'ready', signedIn: true, configured: true, principal: 'synthetic-person',
  gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gateway.corp.example/v1' },
  modelAccess: { state: 'ready', defaultModelId: 'alpha', models: [{ id: 'alpha', enabled: true, streaming: true }] },
};

test('新会话主页不再向 conversation.hero.options 注册「写通知」「整理待办」按钮', async (t) => {
  const hostServices = {
    sessions: { currentId: 'session-new', isEmpty: () => true },
    conversation: { getCurrentSessionId: () => 'session-new', isHero: () => true },
    composer: { setText() {}, submit() {} },
  };
  const page = await mountPage(async (path) => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(ready);
  }, { services: hostServices });
  t.after(() => page.close());
  await page.settled();
  assert.throws(
    () => page.mount('forge-iam-office-tasks', { sessionId: 'session-new' }),
    /unknown component: forge-iam-office-tasks/u,
    '即使企业能力就绪且宿主提供会话与输入服务，也不应注册 forge-iam-office-tasks 槽位',
  );
});

test('forge-iam/client.js 不包含主页办公示例入口残留', async () => {
  const source = await readFile(clientPath, 'utf8');
  assert.doesNotMatch(source, /conversation\.hero\.options/u);
  assert.doesNotMatch(source, /forge-iam-office-tasks/u);
  assert.doesNotMatch(source, /fiam-office-tasks/u);
});
