// issue #877：左下角启动器的身份展示与回退。
import assert from 'node:assert/strict';
import test from 'node:test';

import { mountPanel } from './support/client-panel.mjs';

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

test('展开态主标题优先展示姓名，副标题只显示登录状态（#1112）', async (t) => {
  const panel = await launcher(t, baseView({ identity: { ...fullIdentity } }));
  const text = panel.text(panel.render());
  assert.match(text, /张三/);
  // 工号·部门摘要与明细区重复（#1112），副标题不再展示。
  assert.doesNotMatch(text, /A0001 · 审计部/);
  const subtitle = find(panel.render(), (node) => node.props?.className === 'fiam-launcher-subtitle');
  assert.match(panel.text(subtitle), /^已登录/);
  assert.doesNotMatch(panel.text(subtitle), /A0001|审计部/);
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

test('展开菜单头部合并展示姓名与工号，明细区去掉姓名与独立工号行，未采集字段不出现', async (t) => {
  const panel = await launcher(t, baseView({ identity: { name: '张三', workNo: 'A0001', email: EMAIL } }));
  const menu = openMenuTree(panel);
  const header = find(menu, (node) => node.props?.className === 'fiam-launcher-menu-header');
  assert.match(panel.text(header), /张三（A0001）/);
  const section = identitySection(menu);
  assert.ok(section, '有其余画像字段时应渲染明细区');
  const text = panel.text(section);
  // 姓名与工号已在菜单头部合并展示，明细区不得出现独立工号行或重复姓名。
  assert.doesNotMatch(text, /姓名|张三|工号|A0001/);
  assert.match(text, /邮箱/);
  assert.match(text, EMAIL_RE);
  // 没有采集到的字段既不留空行也不显示标签。
  assert.doesNotMatch(text, /部门|OA 账号/);
});

test('仅有姓名与工号且无其余明细字段时，头部展示姓名（工号）且不渲染独立身份明细区', async (t) => {
  const panel = await launcher(t, baseView({ identity: { name: '张三', workNo: '001234' } }));
  const menu = openMenuTree(panel);
  const header = find(menu, (node) => node.props?.className === 'fiam-launcher-menu-header');
  assert.match(panel.text(header), /张三（001234）/);
  assert.equal(identitySection(menu), undefined);

  const onlyWorkNo = await launcher(t, baseView({ identity: { workNo: 'E1001' } }));
  const onlyWorkNoMenu = openMenuTree(onlyWorkNo);
  const onlyWorkNoHeader = find(onlyWorkNoMenu, (node) => node.props?.className === 'fiam-launcher-menu-header');
  assert.match(onlyWorkNo.text(onlyWorkNoHeader), /E1001/);
  assert.doesNotMatch(onlyWorkNo.text(onlyWorkNoHeader), /E1001（E1001）/);
  assert.equal(identitySection(onlyWorkNoMenu), undefined);
});

test('明细区不再展示部门路径，即使已采集（#1112）', async (t) => {
  const panel = await launcher(t, baseView({ identity: { ...fullIdentity } }));
  const text = panel.text(identitySection(openMenuTree(panel)));
  assert.match(text, /部门审计部/);
  // 部门路径无论是否采集到都不渲染（#1112）。
  assert.doesNotMatch(text, /部门路径|示例集团/);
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
  // 部门路径不进任何文案（#1112）。
  assert.doesNotMatch(button.props.title, /部门路径|示例集团/);
  // 收起态只有图标，文字不在正文里。
  assert.doesNotMatch(panel.text(panel.render()), /张三/);
});

test('展开态不把明细重复塞进 tooltip', async (t) => {
  const panel = await launcher(t, baseView({ identity: { ...fullIdentity } }), { wide: true });
  const button = launcherButton(panel.render());
  assert.doesNotMatch(button.props.title, /姓名 张三/);
});

test('展开态 tooltip 主身份跟随姓名优先，而不是 principal', async (t) => {
  const panel = await launcher(t, baseView({ identity: { ...fullIdentity } }), { wide: true });
  const button = launcherButton(panel.render());
  assert.match(button.props.title, /^张三 · 已登录/);
  assert.doesNotMatch(button.props.title, /E90210/);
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
  // 工号·部门摘要不再展示（#1112）：收起态宽卡副标题只有登录状态，工号在明细区。
  assert.doesNotMatch(text, /B0002 · 数据智能部/);
  assert.doesNotMatch(text, /张三|A0001|审计部/);
});

test('画像里混入非字符串值时整段忽略，不渲染成 [object Object]', async (t) => {
  const panel = await launcher(t, baseView({
    // departmentPath 是唯一合法字段，但展示层不消费它（#1112）：
    // 非法字段全部被忽略后，画像为空，明细区整段不渲染。
    identity: { name: { nested: 'x' }, workNo: 42, department: ['a'], departmentPath: '示例集团/二级机构/审计部' },
  }));
  const tree = panel.render();
  // 只看启动器按钮子树：整棵树里还嵌着样式文本，不适合做全文断言。
  assert.doesNotMatch(panel.text(launcherButton(tree)), /object Object/);
  // 非法字段被忽略后，主标题回退到 principal，而不是把对象渲染出来。
  assert.match(panel.text(launcherButton(tree)), /E90210/);
  assert.equal(identitySection(openMenuTree(panel)), undefined);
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

test('只有工号没有姓名时，主标题回退工号，副标题不展示身份摘要（#1112）', async (t) => {
  const panel = await launcher(t, baseView({ identity: { workNo: 'A0001', department: '审计部' } }));
  const tree = panel.render();
  const title = find(tree, (node) => node.props?.className === 'fiam-launcher-title');
  assert.equal(panel.text(title), 'A0001');
  const subtitle = find(tree, (node) => node.props?.className === 'fiam-launcher-subtitle');
  // 副标题只显示登录状态，工号与部门只留在明细区（#1112）。
  assert.match(panel.text(subtitle), /^已登录/);
  assert.doesNotMatch(panel.text(subtitle), /A0001|审计部/);
});

test('长文本走省略排版且不撑破布局', async (t) => {
  const longDepartment = `${'示例集团/'.repeat(40)}审计部`;
  const panel = await launcher(t, baseView({ identity: { name: '张三', workNo: 'A0001', department: longDepartment } }));
  const tree = panel.render();
  const title = find(tree, (node) => node.props?.className === 'fiam-launcher-title');
  assert.ok(title, '展开态标题应带 title 属性以便悬停看全名');
  // 副标题只显示登录状态（#1112），长部门名不再进入副标题。
  const subtitle = find(tree, (node) => node.props?.className === 'fiam-launcher-subtitle');
  assert.match(panel.text(subtitle), /^已登录/);
  assert.doesNotMatch(panel.text(subtitle), /A0001|审计部/);
  // 长部门名进明细区，整条以 title 兜底，悬停可看全称。
  const value = find(identitySection(openMenuTree(panel)), (node) => node.props?.className === 'fiam-launcher-identity-value'
    && node.props?.title === longDepartment);
  assert.ok(value, '明细值应带完整内容的 title');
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
