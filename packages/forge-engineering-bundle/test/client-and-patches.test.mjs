import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = join(PKG_ROOT, '..', '..');

function loadClientModule(windowOverrides = {}) {
  const code = readFileSync(join(PKG_ROOT, 'client.js'), 'utf8');
  let loaded = null;
  const fakeWindow = {
    __ModuleLoader__: {
      load(spec) {
        loaded = spec;
      },
    },
  };
  Object.assign(fakeWindow, windowOverrides);
  const fn = new Function('window', code);
  fn(fakeWindow);
  assert.ok(loaded && typeof loaded.factory === 'function', 'client.js must call window.__ModuleLoader__.load');

  const fakeReact = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children };
    },
    // 卡片里的复制控件与横幅使用 hook；单测直接调用组件函数，需要最小实现。
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: (initial) => ({ current: initial }),
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
  };

  const exports = loaded.factory((id) => {
    if (id === 'react') return fakeReact;
    throw new Error(`unexpected require(${id})`);
  });
  return { id: loaded.id, exports };
}

/** 深度遍历 createElement 产物，便于断言文案与可访问性属性。 */
function walkTree(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walkTree(child, visit);
    return;
  }
  visit(node);
  if (Array.isArray(node.children)) walkTree(node.children, visit);
}

function applyToFakeClient(exports, overrides = {}) {
  const registered = [];
  const effects = [];
  const ctx = {
    locale: {
      bind: () => (k) => k,
      register: () => () => {},
    },
    slots: {
      inject: (slot, cb) => {
        cb();
        return () => {};
      },
      register: (meta, component) => {
        registered.push({ meta, component });
        return () => {};
      },
    },
    effect: (fn, label) => {
      effects.push(label);
      fn();
    },
    ...overrides,
  };
  exports.apply(ctx);
  return { registered, effects };
}

const read = (relative) => readFileSync(join(PKG_ROOT, relative), 'utf8');

test('bundle manifest declares only R&D members and a required base peer', () => {
  const manifest = JSON.parse(read('package.json'));
  assert.equal(manifest.name, '@heluo/forge-engineering-bundle');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  assert.ok(manifest.files.includes('cordis.patch.yml'));
  assert.ok(manifest.files.includes('client.js'));
  assert.ok(manifest.files.includes('skills'));
  assert.ok(manifest.files.includes('docs'));
  assert.ok(manifest.files.includes('locale'));
  assert.ok(manifest.files.includes('icon.svg'));
  assert.deepEqual(
    Object.keys(manifest.dependencies ?? {}).sort(),
    ['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee'],
  );
  assert.equal(manifest.peerDependencies['@heluo/forge-enterprise-bundle'], 'workspace:*');
  assert.notEqual(manifest.peerDependenciesMeta?.['@heluo/forge-enterprise-bundle']?.optional, true);
  assert.deepEqual(manifest.bundledDependencies, ['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee']);
  assert.equal(manifest.dependencies['@heluo/forge-core-iam'], undefined);
  assert.equal(manifest.dependencies['@heluo/forge-core-credentials-keychain'], undefined);
});

// Match only the product's insert stanzas, retaining the children belonging to each group.
const groupsIn = (text) => new Map([...text.matchAll(/^ {4}- id: (\S+)\n((?: {6}[^\n]*\n?)+)/gmu)]
  .map(([, id, body]) => [id, body]));
const packagePatch = (name) => readFileSync(join(REPO_ROOT, 'packages', name, 'cordis.patch.yml'), 'utf8');
const childrenOf = (group) => [...group.matchAll(/^ {8}- id: (\S+)\n {10}name: '([^']+)'$/gmu)]
  .map(([, id, name]) => [id, name]);

test('engineering UI, skill, DevOps and Gitee are nested under matching base gates', () => {
  const patch = read('cordis.patch.yml');
  const groups = groupsIn(patch);
  const expected = new Map([
    ['heluo-engineering-gate', [
      ['heluo-engineering-ui', '@heluo/forge-engineering-bundle'],
      ['heluo-issue-delivery-skill', '@heluo/forge-engineering-bundle/issue-delivery-skill'],
      ['heluo-browser-automation-skill', '@heluo/forge-engineering-bundle/browser-automation-skill'],
    ]],
    ['heluo-devops-gate', [['forge-devops', '@heluo/forge-plugin-devops']]],
    ['heluo-gitee-gate', [['heluo-gitee', '@heluo/forge-plugin-gitee']]],
  ]);
  assert.deepEqual([...patch.matchAll(/^ {4}- id: (\S+)$/gmu)].map(([, id]) => id), [...expected.keys()]);
  const baseVersion = JSON.parse(readFileSync(join(REPO_ROOT, 'packages', 'forge-enterprise-bundle', 'package.json'), 'utf8')).version;
  for (const [id, children] of expected) {
    const group = groups.get(id);
    assert.ok(group, id);
    assert.match(group, /^ {6}name: cordis:group\n {6}group: true\n/mu);
    assert.ok(group.includes(`inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@${baseVersion}': true }`), id);
    assert.deepEqual(childrenOf(group), children);
  }
  assert.doesNotMatch(patch, /heluo-policy|heluo-iam|heluo-credentials-keychain|disabled:\s*true/u);
  assert.doesNotMatch(patch, /^\s*isolate:/mu);
});

test('every inserted package exists, is private, and resolves within the repo', () => {
  const patch = read('cordis.patch.yml');
  const names = [...patch.matchAll(/^\s*name:\s*'([^']+)'$/gmu)].map((m) => m[1]);
  assert.equal(names.length, 5);
  for (const name of names) {
    const embedded = /^\.\/node_modules\/(.+)\/src\/index\.mjs$/u.exec(name);
    const segments = (embedded?.[1] ?? name).split('/');
    const packageName = segments.slice(0, 2).join('/');
    const dir = join(REPO_ROOT, 'packages', segments[1]);
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    assert.equal(manifest.name, packageName);
    assert.equal(manifest.private, true);
    assert.ok(manifest.engines?.dsh);
    if (embedded) assert.equal(manifest.main, './src/index.mjs');
    if (segments.length > 2) {
      const subpath = `./${segments.slice(2).join('/')}`;
      assert.equal(typeof manifest.exports?.[subpath], 'string');
    }
  }
});

test('suite and standalone share IDs, bare member names and pins; only the base assembles policy', () => {
  const suite = read('cordis.patch.yml');
  const devops = packagePatch('forge-plugin-devops');
  const gitee = packagePatch('forge-plugin-gitee');
  // 成员固定不写在补丁层：套件与独立包装配同一行，安装器用 link 依赖把解析钉在套件副本上。
  for (const [id, patch] of [['heluo-devops-gate', devops], ['heluo-gitee-gate', gitee]]) {
    const standalone = groupsIn(patch).get(id);
    assert.ok(standalone, id);
    assert.equal(groupsIn(suite).get(id), standalone, `${id} 与独立包同一形态`);
  }
  for (const patch of [suite, devops, gitee]) assert.doesNotMatch(patch, /heluo-policy|@heluo\/forge-core-policy|^\s*catalog:/mu);
  const enterprise = packagePatch('forge-enterprise-bundle');
  assert.equal([...enterprise.matchAll(/^ {6}name: '@heluo\/forge-core-policy'$/gmu)].length, 1);
  assert.equal([...enterprise.matchAll(/^ {10}- \{ action: /gmu)].length, 8);
});

test('client.js registers the section with a declared child slot, an icon, and no host-side leakage', () => {
  const raw = read('client.js');
  assert.doesNotMatch(raw, /^\s*import\s+.*src\//m);
  assert.doesNotMatch(raw, /DEEPSEEK_API_KEY|DEVOPS_API_KEY|GITEE_TOKEN|dangerouslySetInnerHTML|innerHTML/);

  const { id, exports } = loadClientModule();
  assert.equal(id, '@heluo/forge-engineering-bundle');
  assert.deepEqual(exports.inject, ['slots', 'locale']);
  assert.equal(exports.SECTION_ID, 'forge-engineering');
  assert.equal(exports.SECTION_ORDER, 30);
  assert.equal(exports.ENGINEERING_TAB_SLOT, 'heluo.engineering.tab');
  assert.equal(exports.ICON_SLOT, 'settings.section.icon');

  const { registered, effects } = applyToFakeClient(exports);
  assert.deepEqual(
    registered.map((entry) => entry.meta.name),
    ['settings.section', 'settings.section.icon', 'shell.overlay'],
  );

  const [section, icon, banner] = registered;
  assert.equal(section.meta.id, 'forge-engineering');
  assert.equal(section.meta.order, 30);
  assert.deepEqual(section.meta.children, { 'heluo.engineering.tab': { kind: 'list', scope: 'root' } });
  assert.equal('slots' in section.meta, false);
  assert.equal('icon' in section.meta, false);
  assert.equal(icon.meta.id, 'forge-engineering');
  assert.equal(banner.meta.name, 'shell.overlay');
  assert.equal(banner.meta.id, 'forge-engineering-teamflow');
  assert.equal(banner.component, exports.Banner);
  const injected = banner.meta.inject?.();
  assert.equal(typeof injected?.t, 'function', '横幅必须拿到 locale 绑定，不能只显示中文字典');

  assert.deepEqual(effects, [
    'forge-engineering: copy',
    'forge-engineering: section',
    'forge-engineering: icon',
    'forge-engineering: banner',
  ]);
});

test('the section renders the child slot through the props face and omits diagnostics block', () => {
  const { exports } = loadClientModule();

  const outlet = (entries) => ({ needsRender: true, props: { entries } });
  const tree = exports.EngineeringSection({
    t: (key) => key,
    renderSlot: (slot, owner, opts = {}) => {
      assert.equal(slot, 'heluo.engineering.tab');
      assert.deepEqual(owner, {});
      assert.equal(typeof opts.fallback, 'object', '空态必须经 fallback 传入');
      return outlet([{ id: 'devops' }]);
    },
  });
  const serialized = JSON.stringify(tree);
  assert.match(serialized, /"needsRender":true/);
  assert.match(serialized, /"id":"devops"/);
  assert.doesNotMatch(serialized, /diagSummary/);
  assert.doesNotMatch(serialized, /heluo-engineering-diagnostics/);

  const empty = exports.EngineeringSection({
    t: (key) => key,
    renderSlot: (_slot, _owner, opts = {}) => opts.fallback,
  });
  assert.match(JSON.stringify(empty), /heluo-engineering-empty/);
  assert.doesNotMatch(JSON.stringify(empty), /heluo-engineering-tabs/);

  const bare = exports.EngineeringSection({ t: (key) => key });
  assert.match(JSON.stringify(bare), /heluo-engineering-empty/);
});

const teamflowT = (key) => key;

const findButtons = (tree) => {
  const buttons = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const child of node) visit(child); return; }
    if (typeof node.type === 'function') { visit(node.type(node.props)); return; }
    if (node.type === 'button') buttons.push(node);
    if (Array.isArray(node.children)) visit(node.children);
  };
  visit(tree);
  return buttons;
};

test('teamflow view models every host status without guessing missing from unknown', () => {
  const { exports } = loadClientModule();
  const view = (state, extra = {}) => exports.teamflowView(teamflowT, { state, ...extra });

  assert.equal(exports.TEAMFLOW_PACKAGE, 'dsh-plugin-teamflow');
  assert.equal(exports.TEAMFLOW_API, '/api/forge-engineering/teamflow');
  assert.equal(view({ status: 'not-installed' }).canInstall, true);
  assert.equal(view({ status: 'not-installed' }).showBanner, false, 'not-installed 仅在设置页卡片与按需流程提示，不弹全局横幅');
  assert.equal(view({ status: 'installed', installedVersion: '0.3.7' }).title, 'teamflowInstalledLabel 0.3.7');
  assert.equal(view({ status: 'installed', installedVersion: '0.3.7' }).canInstall, false);
  assert.equal(view({ status: 'installed', installedVersion: '0.3.7' }).version, '0.3.7');
  assert.equal(view({ status: 'disabled', installedVersion: '0.3.7' }).canInstall, false);
  assert.equal(view({ status: 'disabled', installedVersion: '0.3.7' }).errorText, '');
  assert.equal(view({ status: 'incompatible', installedVersion: '0.4.0' }).canInstall, false);
  assert.equal(view({ status: 'incompatible', installedVersion: '0.4.0' }).errorText, '');
  assert.equal(view({ status: 'unknown' }).canInstall, false);
  assert.equal(view({ status: 'unknown' }).showBanner, false);
  assert.equal(view({ status: 'unknown' }).errorText, 'teamflowUnknownDetail');
  assert.equal(view({ status: 'loading' }).showBanner, false);
  assert.equal(view({ status: 'installing' }).installing, true);
  assert.equal(view({ status: 'installing' }).canInstall, false);
  assert.equal(view({ status: 'not-installed' }, { pending: true }).title, 'teamflowInstallingLabel');

  const failed = view({ status: 'failed', resolvedVersion: '0.3.7', error: { code: 'registry-unavailable', detail: '连接超时', retryable: true }, retryable: true });
  assert.equal(failed.canInstall, true);
  assert.equal(failed.installLabel, 'teamflowRetry');
  assert.equal(failed.version, '0.3.7');
  assert.match(failed.errorText, /^teamflowErrorRegistry: 连接超时$/u);
  const notRetryable = view({ status: 'failed', error: { code: 'invalid-package', retryable: false }, retryable: false });
  assert.equal(notRetryable.canInstall, false);
  assert.equal(notRetryable.errorText, 'teamflowErrorInvalid');
  assert.equal(notRetryable.showBanner, true, '不可重试的失败仍需在应用内可见，但不显示重试按钮');
  assert.equal(view({ status: 'failed', error: { code: 'no-matching-version' } }).errorText, 'teamflowErrorNoVersion');
  assert.equal(view({ status: 'failed', error: { code: 'verification-failed' } }).errorText, 'teamflowErrorInstall');
  assert.equal(view({ status: 'failed', error: { code: 'unsupported-platform' } }).errorText, 'teamflowErrorUnsupported');
  for (const code of ['registry-auth', 'registry-query-failed']) {
    assert.equal(view({ status: 'failed', error: { code } }).errorText, 'teamflowErrorRegistry', code);
  }
  for (const code of ['invalid-package-metadata', 'invalid-spec']) {
    assert.equal(view({ status: 'failed', error: { code } }).errorText, 'teamflowErrorInvalid', code);
  }

  const restart = view({ status: 'installed', installedVersion: '0.3.7' }, { restartRequired: true });
  assert.equal(restart.showRestart, true);
  assert.equal(restart.showBanner, true);
  assert.equal(view({ status: 'installed', installedVersion: '0.3.7' }).showRestart, false);
});

test('teamflow banner shows real states, never raw install commands, and exposes actions', () => {
  const { exports } = loadClientModule();
  let installs = 0;
  let restarts = 0;
  const controller = (state, extra = {}) => ({
    state,
    pending: false,
    restartRequired: false,
    install: () => { installs += 1; },
    restart: () => { restarts += 1; },
    ...extra,
  });

  assert.equal(exports.renderTeamflowBanner(teamflowT, controller({ status: 'unknown' }), () => {}), null, 'unknown 不得误报为缺失');
  assert.equal(exports.renderTeamflowBanner(teamflowT, controller({ status: 'not-installed' }), () => {}), null, 'not-installed 不弹全局横幅打扰用户');
  assert.equal(exports.renderTeamflowBanner(teamflowT, controller({ status: 'installed', installedVersion: '0.3.7' }), () => {}), null);
  assert.equal(exports.renderTeamflowBanner(teamflowT, controller({ status: 'disabled', installedVersion: '0.3.7' }), () => {}), null);
  assert.equal(exports.renderTeamflowBanner(teamflowT, controller({ status: 'incompatible', installedVersion: '0.4.0' }), () => {}), null);

  const failedBanner = exports.renderTeamflowBanner(teamflowT, controller({
    status: 'failed',
    error: { code: 'registry-unavailable', detail: '401 Unauthorized', retryable: true },
  }), () => {});
  assert.ok(failedBanner, 'failed 时横幅必须渲染');
  assert.equal(failedBanner.type, 'div');
  assert.equal(failedBanner.props.style.pointerEvents, 'auto', 'shell.overlay 默认点击穿透，横幅必须 opt-in');
  assert.equal(failedBanner.props.role, 'region');
  assert.equal(failedBanner.props['aria-label'], 'teamflowBannerAria');
  const failedText = JSON.stringify(failedBanner);
  assert.match(failedText, /teamflowTitle/);
  assert.match(failedText, /teamflowErrorRegistry: 401 Unauthorized/);
  assert.match(failedText, /teamflowRetry/);
  assert.doesNotMatch(failedText, /dsh plugin add|teamflowCopy|teamflowCommand|teamflowRestartHint/);
  const retryButton = findButtons(failedBanner).find((button) => JSON.stringify(button.children).includes('teamflowRetry'));
  assert.ok(retryButton);
  retryButton.props.onClick();
  assert.equal(installs, 1);
  const alertNodes = [];
  walkTree(failedBanner, (node) => { if (node.props?.role === 'alert') alertNodes.push(node); });
  assert.equal(alertNodes.length, 1);

  assert.equal(
    exports.renderTeamflowBanner(teamflowT, controller({ status: 'installing' }), () => {}),
    null,
    '宿主启动后的后台静默安装（pending: false）不弹全局横幅打扰',
  );
  const installingBanner = exports.renderTeamflowBanner(teamflowT, controller({ status: 'installing' }, { pending: true }), () => {});
  assert.ok(installingBanner, '用户主动触发安装时横幅保持可见并禁用按钮');
  assert.equal(installingBanner.children[0]?.type, 'style', '横幅自带样式表，未打开设置页时也能正确定位');
  const installingButtons = findButtons(installingBanner);
  assert.equal(installingButtons.find((button) => JSON.stringify(button.children).includes('teamflowInstallingAction')).props.disabled, true);
  installingButtons.find((button) => JSON.stringify(button.children).includes('teamflowInstallingAction')).props.onClick();
  assert.equal(installs, 1, '安装中按钮必须禁用，不重复提交');

  const restartBanner = exports.renderTeamflowBanner(teamflowT, controller(
    { status: 'installed', installedVersion: '0.3.7' },
    { restartRequired: true },
  ), () => {});
  const restartButton = findButtons(restartBanner).find((button) => JSON.stringify(button.children).includes('teamflowRestart'));
  assert.ok(restartButton);
  restartButton.props.onClick();
  assert.equal(restarts, 1);

  const rawCss = read('client.js');
  assert.match(
    rawCss,
    /\.heluo-engineering-teamflow-banner\{[^}]*top:auto;bottom:56px;right:16px;left:auto;transform:none;/,
    'Teamflow 横幅不得占用 top:12px;left:50% 与 IAM 横幅或小原邮件顶栏重叠',
  );
});

test('the section renders the status-driven teamflow card before the child slot with no command UI', () => {
  const { exports } = loadClientModule();
  const tree = exports.EngineeringSection({ t: teamflowT });
  const serialized = JSON.stringify(tree);
  assert.doesNotMatch(serialized, /dsh plugin add|teamflowCopy|teamflowCommand|teamflowRestartHint|stateUnknown/u);

  const classes = tree.children.map((child) => child?.props?.className ?? '');
  const cardIndex = classes.indexOf('heluo-engineering-teamflow');
  const slotIndex = classes.indexOf('heluo-engineering-slot');
  assert.equal(cardIndex, -1, '卡片是独立组件单元，由 React 渲染而非把组件函数结果混入 slot 列表');
  const cardNode = tree.children.find((child) => child?.type === exports.TeamflowCard);
  assert.ok(cardNode, '状态卡片必须渲染');
  assert.ok(tree.children.indexOf(cardNode) < tree.children.findIndex((child) => child?.props?.className === 'heluo-engineering-slot'), '卡片必须位于子槽位之前');
  assert.equal(exports.teamflowView(teamflowT, cardNode.props.controller).title, 'teamflowLoadingLabel');

  let installs = 0;
  const failedCard = exports.TeamflowCard({
    t: teamflowT,
    controller: {
      state: { status: 'failed', error: { code: 'registry-unavailable', detail: 'ECONNREFUSED', retryable: true } },
      pending: false,
      install: () => { installs += 1; },
    },
  });
  const failedButtons = findButtons(failedCard);
  assert.equal(failedButtons.length, 1);
  assert.equal(failedButtons[0].props.disabled, false);
  failedButtons[0].props.onClick();
  assert.equal(installs, 1);
  assert.match(JSON.stringify(failedCard), /teamflowErrorRegistry: ECONNREFUSED/);

  const installedCard = exports.TeamflowCard({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7' },
      pending: false,
      restartRequired: true,
      restart: () => {},
    },
  });
  const installedTree = JSON.stringify(installedCard);
  assert.match(installedTree, /0\.3\.7/);
  const statusNodes = [];
  walkTree(installedCard, (node) => { if (node.props?.className === 'heluo-engineering-teamflow-status') statusNodes.push(node); });
  assert.equal(statusNodes.length, 1);
  assert.deepEqual(statusNodes[0].children, ['teamflowInstalledLabel 0.3.7'], '版本只在安装状态标题展示一次');
  assert.match(installedTree, /teamflowRestartRequired/);
  assert.doesNotMatch(installedTree, /heluo-engineering-teamflow-body|teamflowBody/, '设置卡片不展示首次安装/失败重试说明段');
  assert.doesNotMatch(installedTree, /heluo-engineering-teamflow-version|teamflowVersionLabel/, '设置卡片不再单独展示版本文案');
  assert.ok(findButtons(installedCard).some((button) => JSON.stringify(button.children).includes('teamflowRestart')));

  const disabledCard = exports.TeamflowCard({
    t: teamflowT,
    controller: { state: { status: 'disabled', installedVersion: '0.3.7' }, pending: false },
  });
  assert.equal(findButtons(disabledCard).length, 0, '用户停用时不得提供覆盖安装按钮');

  const installingCard = exports.TeamflowCard({
    t: teamflowT,
    controller: { state: { status: 'installing' }, pending: false, install: () => { installs += 1; } },
  });
  const busyButtons = findButtons(installingCard);
  assert.equal(busyButtons.length, 1);
  assert.equal(busyButtons[0].props.disabled, true);
  busyButtons[0].props.onClick();
  assert.equal(installs, 1);
});

test('the teamflow companion declaration remains a range without any client-side package command', () => {
  const { exports } = loadClientModule();
  const manifest = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
  const raw = read('client.js');
  const declared = manifest.heluo?.companions ?? [];
  assert.deepEqual(declared, [{ name: 'dsh-plugin-teamflow', version: '^0.3.5' }]);
  assert.equal(declared.length, 1, 'the suite declares exactly one companion');
  assert.equal(declared[0].name, exports.TEAMFLOW_PACKAGE);
  assert.doesNotMatch(raw, /dsh plugin add|TEAMFLOW_COMMAND|TEAMFLOW_VERSION|TeamflowCopyControl|detectTeamflow/u);
  assert.doesNotMatch(JSON.stringify(exports), /TEAMFLOW_VERSION|TEAMFLOW_COMMAND/);
});

test('the navigation icon is a sized vector that follows the active state', () => {
  const { exports } = loadClientModule();
  const idle = exports.EngineeringIcon({ size: 16, active: false });
  const active = exports.EngineeringIcon({ size: 22, active: true });
  assert.equal(idle.type, 'svg');
  assert.equal(idle.props.width, 16);
  assert.equal(active.props.width, 22);
  assert.equal(active.props.strokeWidth, 1.9);
  assert.notEqual(idle.props.strokeWidth, active.props.strokeWidth);
  assert.equal(idle.props['aria-hidden'], 'true');
});

test('restart calls only the desktop bridge and reports when no real restart is available', () => {
  let restarts = 0;
  const bridged = loadClientModule({
    heluoDesktop: { restartWorkspace: () => { restarts += 1; } },
  });
  assert.equal(bridged.exports.restartTeamflowHost(), true);
  assert.equal(restarts, 1);

  let reloads = 0;
  const browserOnly = loadClientModule({
    location: { reload: () => { reloads += 1; } },
  });
  assert.equal(browserOnly.exports.restartTeamflowHost(), false);
  assert.equal(reloads, 0, 'refreshing the page does not restart the host');

  const unavailable = browserOnly.exports.TeamflowCard({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7' },
      pending: false,
      restartRequired: true,
      restartFailed: true,
    },
  });
  assert.match(JSON.stringify(unavailable), /teamflowRestartUnavailable/);
  const raw = read('client.js');
  assert.doesNotMatch(raw, /location\.reload\s*\(/u, 'the client never presents a page reload as a host restart');
});

test('UpdateBar covers all 5 states, default-on auto-update switch, and header recheck event', () => {
  const dispatched = [];
  const { exports } = loadClientModule({
    dispatchEvent: (event) => { dispatched.push(event?.type ?? event); return true; },
  });

  // 1. up-to-date + default-on auto-update switch
  let toggledTo = null;
  let checkedCount = 0;
  const upToDate = exports.UpdateBar({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7', autoUpdate: true, updateAvailable: false },
      updatePhase: 'up-to-date',
      autoUpdate: true,
      toggleAutoUpdate: (val) => { toggledTo = val; },
      checkUpdate: () => { checkedCount += 1; },
    },
  });
  assert.equal(upToDate.props['data-update-state'], 'up-to-date');
  const upButtons = findButtons(upToDate);
  const switchBtn = upButtons.find((btn) => btn.props?.role === 'switch');
  assert.ok(switchBtn, '自动更新开关必须存在');
  assert.equal(switchBtn.props['aria-checked'], 'true', '自动更新默认开启');
  switchBtn.props.onClick();
  assert.equal(toggledTo, false);
  const checkBtn = upButtons.find((btn) => JSON.stringify(btn.children).includes('updateCheckAction'));
  assert.ok(checkBtn);
  checkBtn.props.onClick();
  assert.equal(checkedCount, 1);

  // 2. checking
  const checking = exports.UpdateBar({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7', autoUpdate: true },
      updatePhase: 'checking',
      autoUpdate: true,
    },
  });
  assert.equal(checking.props['data-update-state'], 'checking');
  const checkingBtn = findButtons(checking).find((btn) => JSON.stringify(btn.children).includes('updateCheckingAction'));
  assert.equal(checkingBtn.props.disabled, true);

  // 3. update-available
  let updatedCount = 0;
  const available = exports.UpdateBar({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7', latestVersion: '0.3.8', updateAvailable: true },
      updatePhase: 'update-available',
      autoUpdate: true,
      runUpdate: () => { updatedCount += 1; },
    },
  });
  assert.equal(available.props['data-update-state'], 'update-available');
  assert.match(JSON.stringify(available), /v0\.3\.8/);
  const updateBtn = findButtons(available).find((btn) => JSON.stringify(btn.children).includes('updateNowAction'));
  assert.ok(updateBtn);
  updateBtn.props.onClick();
  assert.equal(updatedCount, 1);

  // 4. updating (with progressbar)
  const updating = exports.UpdateBar({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7', latestVersion: '0.3.8' },
      updatePhase: 'updating',
      autoUpdate: true,
    },
  });
  assert.equal(updating.props['data-update-state'], 'updating');
  const progressBars = [];
  walkTree(updating, (node) => { if (node.props?.role === 'progressbar') progressBars.push(node); });
  assert.equal(progressBars.length, 1, '更新中必须展示进度反馈');

  // 5. error (with retry + collapsible details)
  let retried = 0;
  const failed = exports.UpdateBar({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7' },
      updatePhase: 'error',
      updateError: { code: 'registry-unavailable', detail: 'timeout' },
      autoUpdate: true,
      checkUpdate: () => { retried += 1; },
    },
  });
  assert.equal(failed.props['data-update-state'], 'error');
  assert.match(JSON.stringify(failed), /"type":"details"/);
  const retryBtn = findButtons(failed).find((btn) => JSON.stringify(btn.children).includes('updateRetryAction'));
  assert.ok(retryBtn);
  retryBtn.props.onClick();
  assert.equal(retried, 1);

  // Header recheck button dispatches heluo:engineering:recheck
  const section = exports.EngineeringSection({ t: teamflowT });
  const recheckBtn = findButtons(section).find((btn) => btn.props?.className === 'heluo-engineering-recheck');
  assert.ok(recheckBtn, '页首必须有轻量重新检测入口');
  recheckBtn.props.onClick();
  assert.deepEqual(dispatched, [exports.RECHECK_EVENT]);
});

test('UAT Bug #3: UpdateBar never reports up-to-date when Teamflow is not installed, failed, unknown, or loading', () => {
  const { exports } = loadClientModule();
  const cases = [
    ['not-installed', 'teamflowNotInstalledLabel'],
    ['failed', 'teamflowFailedLabel'],
    ['unknown', 'teamflowUnknownLabel'],
    ['loading', 'teamflowLoadingLabel'],
    ['installing', 'teamflowInstallingLabel'],
  ];
  for (const [status, expectedLabel] of cases) {
    const bar = exports.UpdateBar({
      t: teamflowT,
      controller: {
        state: { status, autoUpdate: true },
        updatePhase: 'idle',
        autoUpdate: true,
      },
    });
    const text = JSON.stringify(bar);
    assert.doesNotMatch(text, /updateUpToDate/, `${status} 态不得误报「已是最新版本」`);
    assert.match(text, new RegExp(expectedLabel), `${status} 态应展示对应的真实状态标签 ${expectedLabel}`);
  }
});

test('IAM CLI 状态卡片：仅关注 runtime-deps 安装就绪（available / missing），不展示登录态或令牌', () => {
  const { exports } = loadClientModule();
  const t = (key) => key;
  const missingData = {
    state: 'missing',
    ready: false,
    version: null,
    source: 'runtime-deps',
    entry: null,
    fix: 'server-fix',
  };
  const missingView = exports.iamCliView(t, { data: missingData });
  assert.equal(missingView.state, 'missing');
  assert.equal(missingView.title, 'iam.state.missing');
  assert.equal(missingView.fix, 'iam.fix.missing');

  const availableData = {
    state: 'available',
    ready: true,
    version: '1.0.4',
    source: 'runtime-deps',
    entry: '/synthetic/dsh-home/runtime-deps/node_modules/@cli-tools/iam/bin/iam',
    fix: null,
  };
  const card = exports.IamCliCard({ t, controller: { data: availableData } });
  const serialized = JSON.stringify(card);
  assert.match(serialized, /iam\.state\.available/u);
  assert.match(serialized, /iamVersion/u);
  assert.match(serialized, /iamSource/u);
  assert.match(serialized, /iam\.source\.runtimeDeps/u);
  assert.match(serialized, /\/synthetic\/dsh-home\/runtime-deps\/node_modules\/@cli-tools\/iam\/bin\/iam/u);
  assert.equal(serialized.includes('token'), false, '状态卡片不得输出令牌');

  const available = exports.iamCliView(t, { data: availableData });
  assert.equal(available.ready, true);
  assert.equal(available.fix, null);

  const loading = exports.iamCliView(t, { loading: true, data: null });
  assert.equal(loading.state, 'loading');
  assert.equal(loading.fix, null);
});

test('UpdateBar 与 runtime-deps 联动：检查更新与自动更新开关同时驱动 Teamflow 与 runtime-deps', () => {
  const { exports } = loadClientModule();
  let tfChecked = 0;
  let depsChecked = 0;
  let tfAuto = null;
  let depsAuto = null;
  const bar = exports.UpdateBar({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7', autoUpdate: true, updateAvailable: false },
      updatePhase: 'up-to-date',
      autoUpdate: true,
      checkUpdate: () => { tfChecked += 1; },
      toggleAutoUpdate: (val) => { tfAuto = val; },
    },
    runtimeDeps: {
      checking: false,
      autoUpdateBusy: false,
      checkUpdates: () => { depsChecked += 1; },
      setAutoUpdate: (val) => { depsAuto = val; },
    },
  });
  const buttons = findButtons(bar);
  const switchBtn = buttons.find((btn) => btn.props?.role === 'switch');
  switchBtn.props.onClick();
  assert.equal(tfAuto, false);
  assert.equal(depsAuto, false);
  const checkBtn = buttons.find((btn) => JSON.stringify(btn.children).includes('updateCheckAction'));
  checkBtn.props.onClick();
  assert.equal(tfChecked, 1);
  assert.equal(depsChecked, 1);
});

test('UpdateBar 先提示再确认下载：runtime-deps 发现更新时展示提示并在点击立即更新后调用 applyUpdates', async () => {
  const { exports } = loadClientModule();
  let tfRunUpdate = 0;
  let depsApply = 0;

  // Teamflow is already up-to-date at 0.3.7 (latestVersion === installedVersion), only devops-cli has an update
  const bar = exports.UpdateBar({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7', latestVersion: '0.3.7', autoUpdate: true, updateAvailable: false },
      updatePhase: 'up-to-date',
      autoUpdate: true,
      runUpdate: () => { tfRunUpdate += 1; },
    },
    runtimeDeps: {
      checking: false,
      updating: false,
      autoUpdateBusy: false,
      pendingUpdates: [{ id: 'devops-cli', status: 'update-available', latestVersion: '1.2.0' }],
      applyUpdates: () => { depsApply += 1; },
    },
  });

  assert.equal(bar.props['data-update-state'], 'update-available');
  const serialized = JSON.stringify(bar);
  assert.match(serialized, /updateDepsPendingHint/);
  assert.match(serialized, /devops-cli \(v1\.2\.0\)/);
  assert.doesNotMatch(serialized, /v0\.3\.7/, 'Teamflow 无更新时胶囊不得误拼接 Teamflow 当前版本号');

  // Updating only runtime-deps must also not display Teamflow's already-installed version in pill
  const updatingDepsBar = exports.UpdateBar({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7', latestVersion: '0.3.7', autoUpdate: true, updateAvailable: false },
      updatePhase: 'up-to-date',
      autoUpdate: true,
    },
    runtimeDeps: {
      checking: false,
      updating: true,
      pendingUpdates: [{ id: 'devops-cli', status: 'update-available', latestVersion: '1.2.0' }],
    },
  });
  assert.equal(updatingDepsBar.props['data-update-state'], 'updating');
  assert.doesNotMatch(JSON.stringify(updatingDepsBar), /v0\.3\.7/, '仅更新 runtime-deps 时胶囊不得误显示 Teamflow 版本号');

  const updateBtn = findButtons(bar).find((btn) => JSON.stringify(btn.children).includes('updateNowAction'));
  assert.ok(updateBtn, '发现 runtime-deps 可更新时必须展示立即更新按钮');
  updateBtn.props.onClick();
  assert.equal(depsApply, 1, '点击立即更新应触发 runtimeDeps.applyUpdates');
  assert.equal(tfRunUpdate, 0, 'Teamflow 已最新时不应误触发 Teamflow 更新');

  // Error feedback & Retry for runtime-deps install failure
  let retriedApply = 0;
  let retriedCheck = 0;
  const failedDepsBar = exports.UpdateBar({
    t: teamflowT,
    controller: {
      state: { status: 'installed', installedVersion: '0.3.7', autoUpdate: true, updateAvailable: false },
      updatePhase: 'up-to-date',
      autoUpdate: true,
      checkUpdate: () => { retriedCheck += 1; },
    },
    runtimeDeps: {
      checking: false,
      updating: false,
      updateError: 'devops-cli: 文件被占用',
      pendingUpdates: [{ id: 'devops-cli', status: 'update-available', latestVersion: '1.2.0' }],
      applyUpdates: () => { retriedApply += 1; },
      checkUpdates: () => { retriedCheck += 1; },
    },
  });
  assert.equal(failedDepsBar.props['data-update-state'], 'error');
  const failedSerialized = JSON.stringify(failedDepsBar);
  assert.match(failedSerialized, /updateDepsInstallFailed/);
  assert.match(failedSerialized, /devops-cli: 文件被占用/);
  const retryBtn = findButtons(failedDepsBar).find((btn) => JSON.stringify(btn.children).includes('updateRetryAction'));
  assert.ok(retryBtn);
  retryBtn.props.onClick();
  assert.equal(retriedApply, 1, 'runtime-deps 安装失败后点击重试应重新执行 applyUpdates');
  assert.equal(retriedCheck, 0);

  // Verify useRuntimeDepsController: checkUpdates -> failed applyUpdates returns error -> refresh prunes resolved items
  const calls = [];
  let failInstall = true;
  const ctrl = exports.useRuntimeDepsController({
    request: async (method, subpath, payload) => {
      calls.push({ method, subpath, payload });
      if (subpath === 'check') {
        return {
          ok: true,
          results: [{ id: 'devops-cli', status: 'update-available', latestVersion: '1.2.0', enqueued: false }],
          items: [],
        };
      }
      if (subpath === 'devops-cli/install') {
        if (failInstall) return { ok: false, reason: 'file-locked', message: '目标工具正在运行' };
        return { ok: true, items: [{ id: 'devops-cli', ready: true, version: '1.2.0' }] };
      }
      if (method === 'GET') {
        return { ok: true, items: [{ id: 'devops-cli', ready: true, version: '1.2.0' }] };
      }
      return { ok: true, items: [] };
    },
  });
  await ctrl.checkUpdates();
  assert.deepEqual(calls[0], {
    method: 'POST',
    subpath: 'check',
    payload: { forceCheck: true, autoEnqueue: false, priority: 'high' },
  });
  const failedRes = await ctrl.applyUpdates();
  assert.equal(failedRes.ok, false);
  assert.match(failedRes.error, /devops-cli: 目标工具正在运行/);
  assert.deepEqual(calls[1], { method: 'POST', subpath: 'devops-cli/install', payload: undefined });

  // refresh() prunes already-updated items so a subsequent applyUpdates() becomes a no-op
  await ctrl.refresh(true);
  failInstall = false;
  const afterRefresh = await ctrl.applyUpdates();
  assert.equal(afterRefresh.ok, true);
  assert.deepEqual(afterRefresh.results, []);
  assert.equal(calls.length, 3, 'refresh 清理已就绪项后不应再重复触发 install');
});
