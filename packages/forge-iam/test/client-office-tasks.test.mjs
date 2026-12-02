import test from 'node:test';
import assert from 'node:assert/strict';
import { mountPage } from './support/client-page.mjs';

const slotId = 'forge-iam-office-tasks';
const ready = {
  state: 'ready', signedIn: true, configured: true, principal: 'synthetic-person',
  gatewayCredential: { state: 'configured', matchesAccount: true, baseURL: 'https://gateway.corp.example/v1' },
  modelAccess: { state: 'ready', defaultModelId: 'alpha', models: [{ id: 'alpha', enabled: true, streaming: true }] },
};
const signedOut = { ...ready, state: 'signed-out', signedIn: false, principal: null };

function taskButtons(node) {
  if (!node || typeof node !== 'object') return [];
  return node.type === 'button' ? [node] : (node.children ?? []).flatMap(taskButtons);
}

async function fixture(t, view = ready, { withHost = true } = {}) {
  const state = {
    allowed: true, workspace: true, blocked: undefined, binding: { ctx: {} },
    input: { phase: 'plain', draft: '', attachmentIds: [] },
  };
  const sessionId = 'synthetic-session';
  const hostActions = [];
  const sessions = {
    binding(id) {
      assert.equal(id, sessionId);
      return state.binding;
    },
  };
  const conversation = {
    blocks: { storeFor: () => ({ getSnapshot: () => state.blocked, subscribe: () => () => {} }) },
    input: {
      requestDraftInitialization(binding, options) {
        assert.equal(binding, state.binding);
        assert.equal(options.whenDraftExists, 'keep');
        hostActions.push({ type: 'prepare', text: options.prompt });
        if (state.input.draft || state.input.attachmentIds.length) return 'preserved';
        state.input = { ...state.input, draft: options.prompt };
        return 'applied';
      },
      for(context) {
        assert.equal(context, state.binding.ctx);
        return { focus: () => hostActions.push({ type: 'focus' }) };
      },
    },
  };
  const page = await mountPage(async (path) => {
    assert.equal(path, '/api/forge-iam/view');
    return Response.json(view);
  }, { services: withHost ? { sessions, conversation } : {} });
  t.after(() => page.close());
  page.mount(slotId, {
    sessionId,
    useSession: (read) => read({ sessionId, subagent: null, removed: false }),
    useWorkspaces: (read) => read({ items: state.workspace ? [{ sessionIds: [sessionId] }] : [] }),
    useInput: (read) => read(state.input),
    useAccess(action) {
      assert.equal(action, 'session/prompt');
      return state.allowed;
    },
  });
  await page.settled();
  return { state, hostActions, buttons: () => taskButtons(page.render(slotId)) };
}

test('新会话的两个办公示例只准备当前草稿并把焦点交还宿主', async (t) => {
  const { state, hostActions, buttons } = await fixture(t);
  const [notice, actionItems] = buttons();
  assert.equal(notice.children[0], '写通知');
  assert.equal(actionItems.children[0], '整理待办');
  notice.props.onClick();
  assert.match(state.input.draft, /明天下午三点开项目例会/u);
  assert.deepEqual(hostActions.map((action) => action.type), ['prepare', 'focus']);
  assert.equal(buttons().length, 0);
  state.input = { ...state.input, draft: '' };
  buttons()[1].props.onClick();
  assert.match(state.input.draft, /小李周三前汇总测试结果/u);
});

test('原有草稿、附件及宿主的模型、工作区与权限限制均保留', async (t) => {
  const { state, hostActions, buttons } = await fixture(t);
  const click = buttons()[0].props.onClick;
  state.input = { ...state.input, draft: '现有草稿' };
  assert.equal(buttons().length, 0);
  click();
  assert.equal(state.input.draft, '现有草稿');
  assert.ok(hostActions.every((action) => action.type !== 'focus'));
  state.input = { ...state.input, draft: '', attachmentIds: ['synthetic-attachment'] };
  assert.equal(buttons().length, 0);
  state.input = { ...state.input, attachmentIds: [] };
  state.blocked = { reason: '请选择模型' };
  assert.equal(buttons().length, 0);
  const count = hostActions.length;
  click();
  assert.equal(hostActions.length, count);
  state.blocked = undefined;
  state.workspace = false;
  assert.equal(buttons().length, 0);
  state.workspace = true;
  state.allowed = false;
  assert.equal(buttons().length, 0);
  state.allowed = true;
  state.binding = { ctx: {} };
  click();
  assert.equal(hostActions.length, count);
});

test('企业能力未就绪或宿主会话接口缺失时不显示任务示例', async (t) => {
  const scenarios = [
    [signedOut, true],
    [{ ...ready, gatewayCredential: { state: 'unconfigured' } }, true],
    [{ ...ready, modelAccess: { state: 'ready', defaultModelId: null, models: [] } }, true],
    [ready, false],
  ];
  for (const [view, withHost] of scenarios) {
    const { buttons, hostActions } = await fixture(t, view, { withHost });
    assert.equal(buttons().length, 0);
    assert.deepEqual(hostActions, []);
  }
});
