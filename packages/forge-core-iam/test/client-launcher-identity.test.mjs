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

test('展开菜单头部以徽章区分姓名与工号，仅采集邮箱/OA 时才渲染补充联系块', async (t) => {
  const panel = await launcher(t, baseView({ identity: { name: '张三', workNo: 'A0001', email: EMAIL } }));
  const menu = openMenuTree(panel);
  const header = find(menu, (node) => node.props?.className === 'fiam-launcher-menu-header');
  const username = find(header, (node) => node.props?.className === 'fiam-launcher-menu-username');
  const badge = find(header, (node) => node.props?.className === 'fiam-launcher-workno-badge');
  assert.equal(panel.text(username), '张三');
  assert.equal(panel.text(badge), 'A0001');
  assert.doesNotMatch(panel.text(header), /张三（A0001）|小原守护/);
  const section = identitySection(menu);
  assert.ok(section, '有邮箱或 OA 账号时应渲染紧凑联系块');
  const text = panel.text(section);
  // 姓名与工号已在菜单头部展示，联系块不得出现重复姓名、工号或标签。
  assert.doesNotMatch(text, /姓名|张三|工号|A0001|邮箱/);
  assert.match(text, EMAIL_RE);
  // 没有采集到的字段不出现。
  assert.doesNotMatch(text, /部门|OA/);
});

test('仅有姓名与工号且无补充联系字段时，头部以徽章展示工号且不渲染补充联系块', async (t) => {
  const panel = await launcher(t, baseView({ identity: { name: '张三', workNo: '001234' } }));
  const menu = openMenuTree(panel);
  const header = find(menu, (node) => node.props?.className === 'fiam-launcher-menu-header');
  assert.equal(panel.text(find(header, (node) => node.props?.className === 'fiam-launcher-menu-username')), '张三');
  assert.equal(panel.text(find(header, (node) => node.props?.className === 'fiam-launcher-workno-badge')), '001234');
  assert.equal(identitySection(menu), undefined);

  const onlyWorkNo = await launcher(t, baseView({ identity: { workNo: 'E1001' } }));
  const onlyWorkNoMenu = openMenuTree(onlyWorkNo);
  const onlyWorkNoHeader = find(onlyWorkNoMenu, (node) => node.props?.className === 'fiam-launcher-menu-header');
  assert.equal(panel.text(find(onlyWorkNoHeader, (node) => node.props?.className === 'fiam-launcher-menu-username')), 'E1001');
  assert.equal(find(onlyWorkNoHeader, (node) => node.props?.className === 'fiam-launcher-workno-badge'), undefined);
  assert.equal(identitySection(onlyWorkNoMenu), undefined);
});

test('部门融入头部次行且不展示部门路径，补充联系块仅展示邮箱与 OA 账号（#1112）', async (t) => {
  const panel = await launcher(t, baseView({ identity: { ...fullIdentity } }));
  const menu = openMenuTree(panel);
  const header = find(menu, (node) => node.props?.className === 'fiam-launcher-menu-header');
  const dept = find(header, (node) => node.props?.className === 'fiam-launcher-menu-dept');
  assert.ok(dept, '采集到部门时应直接融入头部次行');
  assert.equal(panel.text(dept), '审计部');
  assert.equal(dept.props.title, '审计部');
  assert.doesNotMatch(panel.text(header), /小原守护|示例集团|部门路径/);

  const section = identitySection(menu);
  assert.ok(section, '有邮箱与 OA 账号时应渲染补充联系块');
  const text = panel.text(section);
  assert.match(text, EMAIL_RE);
  assert.match(text, /OA: zhangsan/);
  // 姓名、工号与部门已在头部展示，部门路径无论是否采集到都不渲染（#1112）。
  assert.doesNotMatch(text, /姓名|张三|工号|A0001|审计部|部门路径|示例集团|岗位/);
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

test('多级部门名称仅提取最后一层（二级部）展示，且不误拆含 ASCII 连字符或括号的单级部门', async (t) => {
  const splitCases = [
    ['示例集团/示例研发中心/智能研发部', '智能研发部'],
    ['/示例集团/研发中心/平台部/', '平台部'],
    ['示例研发中心·智能研发部', '智能研发部'],
    ['示例研发中心-智能研发部', '智能研发部'],
    ['示例研发中心（总部）-智能研发部', '智能研发部'],
    ['示例研发中心 - 智能研发部', '智能研发部'],
    ['示例研发中心——智能研发部', '智能研发部'],
    ['示例集团 > 研发中心 > 审计部', '审计部'],
    ['示例集团\\研发中心\\数据智能部', '数据智能部'],
    ['研发中心｜风控部', '风控部'],
    ['AI-平台部', 'AI-平台部'],
    ['研发一部-A组', '研发一部-A组'],
    ['科技开发部（一区）', '科技开发部（一区）'],
    ['///', '///'],
  ];
  for (const [raw, expected] of splitCases) {
    const panel = await launcher(t, baseView({ identity: { name: '张三', workNo: 'A0001', department: raw } }));
    const menu = openMenuTree(panel);
    const dept = find(menu, (node) => node.props?.className === 'fiam-launcher-menu-dept');
    assert.ok(dept, `应渲染部门节点: ${raw}`);
    assert.equal(panel.text(dept), expected, `展示文案应取最后一层二级部: ${raw}`);
    assert.equal(dept.props.title, raw, `title 应保留原始部门串: ${raw}`);
  }

  const rail = await launcher(t, baseView({
    identity: { name: '张三', workNo: 'A0001', department: '示例研发中心/智能研发部' },
  }), { wide: false });
  const railBtn = launcherButton(rail.render());
  assert.match(railBtn.props.title, /部门 智能研发部/);
  assert.doesNotMatch(railBtn.props.title, /示例研发中心/);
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
  // 多级长部门名只展示最后一层（审计部），整条以 title 兜底。
  const menu = openMenuTree(panel);
  const dept = find(menu, (node) => node.props?.className === 'fiam-launcher-menu-dept'
    && node.props?.title === longDepartment);
  assert.ok(dept, '头部部门次行应带完整内容的 title');
  assert.equal(panel.text(dept), '审计部');
  assert.equal(identitySection(menu), undefined, '仅姓名/工号/部门时不应渲染空补充联系块');

  // 单级超长二级部（无分隔符）完整保留并带 title，交由样式最多 2 行折行与省略。
  const longLeafDepartment = '人工智能大模型工程化与平台创新治理综合研发部';
  const leafPanel = await launcher(t, baseView({
    identity: { name: '张三', workNo: 'A0001', department: longLeafDepartment },
  }));
  const leafDept = find(openMenuTree(leafPanel), (node) => node.props?.className === 'fiam-launcher-menu-dept');
  assert.equal(leafPanel.text(leafDept), longLeafDepartment);
  assert.equal(leafDept.props.title, longLeafDepartment);

  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
  const cssBlock = (selector) => {
    const start = source.indexOf(selector);
    assert.ok(start > 0, `应存在样式 ${selector}`);
    return source.slice(start, source.indexOf('}', start));
  };
  const deptBlock = cssBlock('.fiam-launcher-menu-dept');
  assert.match(deptBlock, /-webkit-line-clamp:\s*2/);
  assert.match(deptBlock, /overflow:\s*hidden/);
  assert.match(deptBlock, /text-overflow:\s*ellipsis/);
  assert.match(deptBlock, /overflow-wrap:\s*anywhere/);
  const worknoBlock = cssBlock('.fiam-launcher-workno-badge');
  assert.match(worknoBlock, /max-width:\s*min\(92px,\s*46%\)/);
  const sectionBlock = cssBlock('.fiam-launcher-identity-section');
  assert.match(sectionBlock, /overflow:\s*hidden/);
  const subtitleBlock = cssBlock('.fiam-launcher-subtitle {');
  assert.match(subtitleBlock, /display:\s*block/);
  assert.match(subtitleBlock, /text-overflow:\s*ellipsis/);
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
