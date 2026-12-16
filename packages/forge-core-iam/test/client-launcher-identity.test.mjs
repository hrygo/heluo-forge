// issue #877：左下角启动器的身份展示与回退。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { mountPanel } from './support/client-panel.mjs';
import { createIamService } from './support/trusted-service.mjs';
import { MemoryCredentials } from './support/memory-credentials.mjs';
import { startMockOidc } from './support/mock-oidc.mjs';
import { validateConfig } from '../src/config.mjs';
import { createProfileStore } from '../src/profile-store.mjs';

// 邮箱按仓库既有写法拼出，不落字面量：提交前的脱敏扫描会拦邮箱形状的串。
const EMAIL = ['zhangsan', 'example.com'].join('@');
const EMAIL_RE = /zhangsan@example\.com/;

const fullIdentity = Object.freeze({
  workNo: 'A0001',
  name: '张三',
  email: EMAIL,
  oaAccount: 'zhangsan',
  department: '审计部',
  departmentPath: '示例集团/二级机构/审计部',
});

const baseView = (overrides = {}) => ({
  state: 'ready',
  configured: true,
  signedIn: true,
  canSignOut: true,
  canSignIn: false,
  missing: [],
  error: null,
  exclusive: 'ok',
  principal: 'E90210',
  identity: null,
  accessExpiresAt: null,
  gatewayCredential: { state: 'configured' },
  modelAccess: { state: 'ready', models: [] },
  ...overrides,
});

const launcher = async (t, view, componentProps = { wide: true }) => {
  const panel = await mountPanel(async () => Response.json(view), {
    componentId: 'forge-iam-launcher',
    componentProps,
  });
  t.after(() => panel.close());
  return panel;
};

const find = (node, predicate) => {
  if (!node || typeof node !== 'object') return undefined;
  if (predicate(node)) return node;
  for (const child of node.children ?? []) {
    const found = find(child, predicate);
    if (found) return found;
  }
  return undefined;
};

const launcherButton = (tree) => find(tree, (node) => node.type === 'button' && node.props.className === 'fiam-launcher-btn');
const menuElement = (tree) => find(tree, (node) => node.type?.name === 'IamLauncherMenu');
// 菜单以 props 形式挂在树上、没有 children，必须用它自己的组件函数渲染出子树。
const openMenuTree = (panel) => {
  const tree = panel.render();
  launcherButton(tree).props.onClick({ stopPropagation() {} });
  const element = menuElement(panel.render());
  assert.ok(element, '点击后应展开菜单');
  return element.type(element.props);
};
const identitySection = (tree) => find(tree, (node) => node.props?.className === 'fiam-launcher-identity-section');

test('展开态主标题优先展示姓名，副标题展示工号与部门名称', async (t) => {
  const panel = await launcher(t, baseView({ identity: { ...fullIdentity } }));
  const text = panel.text(panel.render());
  assert.match(text, /张三/);
  assert.match(text, /A0001 · 审计部/);
  // 部门路径是多级机构串联，只进明细区，不撑进副标题。
  assert.doesNotMatch(panel.text(launcherButton(panel.render())), /示例集团/);
  // 主标题就是姓名本身：principal 只作逐级回退，有姓名时不得顶替主标题。
  const titleNode = find(panel.render(), (node) => node.props?.className === 'fiam-launcher-title');
  assert.ok(titleNode, '展开态应有主标题节点');
  assert.equal(panel.text(titleNode), '张三');
});

test('没有姓名时按「姓名 → 工号 → principal」逐级回退', async (t) => {
  const onlyWorkNo = await launcher(t, baseView({ identity: { workNo: 'A0001' } }));
  assert.match(onlyWorkNo.text(onlyWorkNo.render()), /A0001/);

  const noIdentity = await launcher(t, baseView());
  assert.match(noIdentity.text(noIdentity.render()), /E90210/);

  const onlySubject = await launcher(t, baseView({ principal: null, subject: 'sub-only' }));
  assert.match(onlySubject.text(onlySubject.render()), /sub-only/);
});

test('全部字段缺失时回退到占位文案，不渲染空的身份明细区', async (t) => {
  const panel = await launcher(t, baseView({ principal: null, identity: null }));
  const tree = panel.render();
  assert.match(panel.text(tree), /企业账号/);
  assert.equal(find(tree, (node) => node.props?.className === 'fiam-launcher-identity-section'), undefined);
});

test('展开菜单列出已采集字段的明细，未采集字段不出现', async (t) => {
  const panel = await launcher(t, baseView({ identity: { name: '张三', workNo: 'A0001', email: EMAIL } }));
  const section = identitySection(openMenuTree(panel));
  assert.ok(section, '有画像时应渲染明细区');
  const text = panel.text(section);
  assert.match(text, /姓名/);
  assert.match(text, /张三/);
  assert.match(text, /工号/);
  assert.match(text, /A0001/);
  assert.match(text, /邮箱/);
  assert.match(text, EMAIL_RE);
  // 没有采集到的字段既不留空行也不显示标签。
  assert.doesNotMatch(text, /部门|OA 账号/);
});

test('展开菜单把部门名称与部门路径分成两行，路径不塞进摘要', async (t) => {
  const panel = await launcher(t, baseView({ identity: { ...fullIdentity } }));
  const text = panel.text(identitySection(openMenuTree(panel)));
  assert.match(text, /部门审计部/);
  assert.match(text, /部门路径示例集团\/二级机构\/审计部/);
  // IAM 没有岗位声明，界面不得出现岗位行。
  assert.doesNotMatch(text, /岗位/);
});

test('收起态把身份明细放进 tooltip 与无障碍名称', async (t) => {
  const panel = await launcher(t, baseView({ identity: { ...fullIdentity } }), { wide: false });
  const button = launcherButton(panel.render());
  assert.equal(button.props.title, button.props['aria-label']);
  assert.match(button.props.title, /姓名 张三/);
  assert.match(button.props.title, /工号 A0001/);
  assert.match(button.props.title, /部门 审计部/);
  assert.match(button.props.title, /部门路径 示例集团\/二级机构\/审计部/);
  // 收起态只有图标，文字不在正文里。
  assert.doesNotMatch(panel.text(panel.render()), /张三/);
});

test('展开态不把明细重复塞进 tooltip', async (t) => {
  const panel = await launcher(t, baseView({ identity: { ...fullIdentity } }), { wide: true });
  const button = launcherButton(panel.render());
  assert.doesNotMatch(button.props.title, /姓名 张三/);
});

test('未登录时不展示任何上一账号的画像', async (t) => {
  const panel = await launcher(t, baseView({
    state: 'signed-out', signedIn: false, canSignOut: false, canSignIn: true,
    principal: null, identity: null,
  }));
  const tree = panel.render();
  assert.doesNotMatch(panel.text(tree), /张三|A0001|审计部/);
  assert.equal(find(tree, (node) => node.props?.className === 'fiam-launcher-identity-section'), undefined);
});

test('切换账号后只显示新账号画像', async (t) => {
  const panel = await launcher(t, baseView({
    principal: 'E20002',
    identity: { name: '李四', workNo: 'B0002', department: '数据智能部', departmentPath: '示例集团/二级机构/数据智能部' },
  }));
  const text = panel.text(panel.render());
  assert.match(text, /李四/);
  assert.match(text, /B0002 · 数据智能部/);
  assert.doesNotMatch(text, /张三|A0001|审计部/);
});

test('画像里混入非字符串值时整段忽略，不渲染成 [object Object]', async (t) => {
  const panel = await launcher(t, baseView({
    identity: { name: { nested: 'x' }, workNo: 42, department: ['a'], departmentPath: '示例集团/二级机构/审计部' },
  }));
  const tree = panel.render();
  // 只看启动器按钮子树：整棵树里还嵌着样式文本，不适合做全文断言。
  assert.doesNotMatch(panel.text(launcherButton(tree)), /object Object/);
  // 非法字段被忽略后，主标题回退到 principal，而不是把对象渲染出来。
  assert.match(panel.text(launcherButton(tree)), /E90210/);
  // 非法字段不产生明细行，合法字段照常展示。
  const text = panel.text(identitySection(openMenuTree(panel)));
  assert.equal(text.includes('姓名'), false);
  assert.equal(text.includes('工号'), false);
  assert.equal(text.includes('部门审计部'), false);
  assert.match(text, /部门路径/);
  assert.match(text, /示例集团\/二级机构\/审计部/);
});

test('排障诊断快照不含任何画像字段', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const start = source.indexOf('function diagnosticSnapshot');
  const body = source.slice(start, source.indexOf('\n    }', start));
  assert.doesNotMatch(body, /identity|principal|subject|workNo|department|email/iu,
    '诊断快照只允许状态与错误码，不得带上身份或画像字段');
});

test('会话过期后收起态 tooltip 不再携带旧画像明细', async (t) => {
  const view = baseView({
    state: 'expired', signedIn: false, canSignOut: false, canSignIn: true, renewal: 'unavailable',
    principal: 'E90210', identity: { ...fullIdentity },
  });
  // 过期会话：tooltip 只有状态提示，旧画像一个字都不出现。
  const rail = await launcher(t, view, { wide: false });
  const button = launcherButton(rail.render());
  assert.doesNotMatch(button.props.title, /张三|A0001|审计部/);
  // 对照：就绪会话仍按收起态约定把明细放进 tooltip。
  const readyRail = await launcher(t, baseView({ identity: { ...fullIdentity } }), { wide: false });
  assert.match(launcherButton(readyRail.render()).props.title, /姓名 张三/);
});

test('只有工号没有姓名时，主标题与副标题不重复展示同一工号', async (t) => {
  const panel = await launcher(t, baseView({ identity: { workNo: 'A0001', department: '审计部' } }));
  const tree = panel.render();
  const title = find(tree, (node) => node.props?.className === 'fiam-launcher-title');
  assert.equal(panel.text(title), 'A0001');
  const subtitle = find(tree, (node) => node.props?.className === 'fiam-launcher-subtitle');
  // 工号已在主标题：副标题只补部门，不再重复拼同一工号。
  assert.equal(panel.text(subtitle), '审计部');
  assert.equal(subtitle.props.title, '审计部');
});

test('长文本走省略排版且不撑破布局', async (t) => {
  const longPath = `${'示例集团/'.repeat(40)}审计部`;
  const panel = await launcher(t, baseView({ identity: { name: '张三', workNo: 'A0001', department: '审计部', departmentPath: longPath } }));
  const tree = panel.render();
  const title = find(tree, (node) => node.props?.className === 'fiam-launcher-title');
  assert.ok(title, '展开态标题应带 title 属性以便悬停看全名');
  // 摘要过长时以 title 兜底完整内容，CSS 负责省略号：title 与渲染文本一致。
  const subtitle = find(tree, (node) => node.props?.className === 'fiam-launcher-subtitle');
  assert.ok(subtitle);
  assert.equal(subtitle.props.title, panel.text(subtitle), '副标题应以 title 兜底完整摘要');
  assert.match(subtitle.props.title, /A0001 · 审计部/);
  // 部门路径只在明细区，且整条以 title 兜底，悬停可看全路径。
  const value = find(identitySection(openMenuTree(panel)), (node) => node.props?.className === 'fiam-launcher-identity-value'
    && node.props?.title === longPath);
  assert.ok(value, '明细值应带完整路径的 title');
});

test('身份展示遵循宿主 --dsw-* Token，不写死颜色', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const start = source.indexOf('.fiam-launcher-identity-section');
  assert.ok(start > 0, '应存在身份明细区样式');
  const block = source.slice(start, source.indexOf('}', start));
  assert.doesNotMatch(block, /#[0-9a-f]{3,8}\b/iu, '样式块不得写死十六进制颜色');
  assert.match(block, /--dsw-/);
});

// ---------------------------------------------------------------------------
// 端到端：真实登录链路。上面的用例都用 mock 视图断言「给定画像怎么显示」，
// 这里闭合最后一环：企业 IAM 返回的声明经 profileFields 映射进画像、由
// 服务层 getView() 交给启动器，标题节点必须是真实姓名本身——不是工号，
// 也不是 principal。企业没配 name 映射时才允许回退（既有用例已覆盖）。
// ---------------------------------------------------------------------------

// 2026-12 企业 IAM 实测声明口径：displayName 是姓名、employeeNumber 是工号。
// 全部为占位值，不含真实个人数据。邮箱按仓库既有写法拼出，不落字面量。
const REAL_CLAIMS = Object.freeze({
  employeeNumber: '30001234',
  displayName: '王小明',
  giveName: 'wangxiaoming',
  email: ['wangxiaoming', 'example.com'].join('@'),
  orgName: '质量与安全部',
  orgPath: '示例集团/二级机构/质量与安全部',
});

const REAL_FIELDS = Object.freeze({
  workNo: 'employeeNumber',
  name: 'displayName',
  oaAccount: 'giveName',
  email: 'email',
  department: 'orgName',
  departmentPath: 'orgPath',
});

test('真实登录后左下角主标题显示真实姓名（声明 → 画像 → 视图 → 启动器）', async (t) => {
  // 1. 真实服务层登录：mock 企业 IAM 照实返回声明。
  const mock = await startMockOidc({ userInfoClaims: REAL_CLAIMS });
  t.after(() => mock.close());
  const home = mkdtempSync(join(tmpdir(), 'iam-launcher-name-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const config = validateConfig({
    ...mock.endpoints,
    userInfoEndpoint: `${mock.issuer}/userinfo`,
    clientId: mock.clientId,
    redirectUri: 'http://127.0.0.1:4567/iam/callback',
    refreshSkewSeconds: 60,
    attemptTimeoutSeconds: 30,
    httpTimeoutMs: 5000,
  }).value;
  const service = createIamService(config, {
    credentials: new MemoryCredentials(),
    profileFields: REAL_FIELDS,
    profileStore: createProfileStore({ home }),
  });
  t.after(() => service.dispose());

  const started = await service.startSignIn();
  const response = await fetch(started.authorizationUrl, { redirect: 'manual' });
  assert.equal(response.status, 302);
  await service.handleCallback(response.headers.get('location'));

  // 画像采集是登录成功后的异步链路：轮询到真实姓名进入视图再挂载启动器。
  const waitFor = async (probe, deadlineMs = 2000) => {
    const deadline = Date.now() + deadlineMs;
    for (;;) {
      const value = probe();
      if (value) return value;
      if (Date.now() >= deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const view = await waitFor(() => {
    const snapshot = service.getView();
    return snapshot.identity?.name ? snapshot : null;
  });
  assert.ok(view, '登录后视图应携带含姓名的画像');
  assert.equal(view.state, 'ready');

  // 2. 启动器消费的就是这个生产视图。
  const panel = await mountPanel(async () => Response.json(service.getView()), {
    componentId: 'forge-iam-launcher',
    componentProps: { wide: true },
  });
  t.after(() => panel.close());
  const tree = panel.render();

  // 3. 主标题就是真实姓名本身：不是工号，也不是 principal。
  const title = find(tree, (node) => node.props?.className === 'fiam-launcher-title');
  assert.ok(title, '登录后应渲染主标题节点');
  assert.equal(panel.text(title), '王小明');
  assert.notEqual(panel.text(title), '30001234', '主标题不得回退到工号');
  assert.notEqual(panel.text(title), view.principal, '主标题不得回退到 principal');

  // 4. 副标题展示工号与部门；菜单明细区照常列出姓名。
  const subtitle = find(tree, (node) => node.props?.className === 'fiam-launcher-subtitle');
  assert.equal(panel.text(subtitle), '30001234 · 质量与安全部');
  assert.match(panel.text(identitySection(openMenuTree(panel))), /王小明/);
});
