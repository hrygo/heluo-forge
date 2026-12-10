import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = join(PKG_ROOT, '..', '..');

function loadClientModule() {
  const code = readFileSync(join(PKG_ROOT, 'client.js'), 'utf8');
  let loaded = null;
  const fakeWindow = {
    __ModuleLoader__: {
      load(spec) {
        loaded = spec;
      },
    },
  };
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
  assert.equal(names.length, 4);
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
  assert.equal([...enterprise.matchAll(/^ {10}- \{ action: /gmu)].length, 6);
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

test('the section renders the child slot through the props face and keeps diagnostics collapsed', () => {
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
  assert.match(serialized, /diagSummary/);
  assert.match(serialized, /"type":"details"/);

  const empty = exports.EngineeringSection({
    t: (key) => key,
    renderSlot: (_slot, _owner, opts = {}) => opts.fallback,
  });
  assert.match(JSON.stringify(empty), /heluo-engineering-empty/);
  assert.doesNotMatch(JSON.stringify(empty), /heluo-engineering-tabs/);

  const bare = exports.EngineeringSection({ t: (key) => key });
  assert.match(JSON.stringify(bare), /heluo-engineering-empty/);
});

test('detectTeamflow reports present only from a recognizable module list', () => {
  const { exports } = loadClientModule();
  assert.equal(exports.TEAMFLOW_PACKAGE, 'dsh-plugin-teamflow');
  assert.equal(exports.TEAMFLOW_VERSION, '0.3.5');
  assert.equal(exports.TEAMFLOW_COMMAND, 'dsh plugin add dsh-plugin-teamflow@0.3.5');

  // unknown：没有 boot，或 boot 没有可识别清单。
  assert.equal(exports.detectTeamflow(undefined), 'unknown');
  assert.equal(exports.detectTeamflow(null), 'unknown');
  assert.equal(exports.detectTeamflow({}), 'unknown');
  assert.equal(exports.detectTeamflow({ modules: 'dsh-plugin-teamflow' }), 'unknown');
  assert.equal(exports.detectTeamflow({ profile: { bundles: 'dsh-plugin-teamflow' } }), 'unknown');
  assert.equal(exports.detectTeamflow({ get modules() { throw new Error('boom'); } }), 'unknown');

  // present：任一可识别清单里出现目标包（字符串或对象条目、带版本/子路径均可）。
  assert.equal(exports.detectTeamflow({ modules: ['dsh-plugin-teamflow'] }), 'present');
  assert.equal(exports.detectTeamflow({ modules: ['dsh-plugin-teamflow@0.3.5'] }), 'present');
  assert.equal(exports.detectTeamflow({ modules: [{ name: 'dsh-plugin-teamflow' }] }), 'present');
  assert.equal(exports.detectTeamflow({ bundles: ['other', { id: 'dsh-plugin-teamflow' }] }), 'present');
  assert.equal(exports.detectTeamflow({ clientModules: ['dsh-plugin-teamflow/lib/client.js'] }), 'present');
  assert.equal(exports.detectTeamflow({ profile: { bundles: ['dsh-plugin-teamflow'] } }), 'present');

  // missing：清单可识别，但里面没有目标包。
  assert.equal(exports.detectTeamflow({ modules: [] }), 'missing');
  assert.equal(exports.detectTeamflow({ modules: ['dsh-plugin-teamflow-extra'] }), 'missing');
  assert.equal(exports.detectTeamflow({ bundles: ['@heluo/forge-engineering'] }), 'missing');
});

test('the guide command comes from the same companion declaration the installer reads', () => {
  const { exports } = loadClientModule();
  const manifest = JSON.parse(readFileSync(join(PKG_ROOT, 'package.json'), 'utf8'));
  const declared = manifest.heluo?.companions ?? [];
  assert.equal(declared.length, 1, 'the suite declares exactly one companion');
  const [companion] = declared;
  assert.equal(companion.name, exports.TEAMFLOW_PACKAGE);
  assert.equal(companion.version, exports.TEAMFLOW_VERSION);
  assert.equal(companion.required ?? false, false);
  assert.equal(exports.TEAMFLOW_COMMAND, `dsh plugin add ${companion.name}@${companion.version}`);
});

test('the teamflow banner shows only for a missing dependency and keeps a11y hooks', () => {
  const { exports } = loadClientModule();
  const t = (key) => key;

  assert.equal(exports.Banner({ t, teamflowState: 'unknown' }), null, 'unknown 不得误报为缺失');
  assert.equal(exports.Banner({ t, teamflowState: 'present' }), null, 'present 不得再提示安装');

  const banner = exports.Banner({ t, teamflowState: 'missing' });
  assert.ok(banner, 'missing 时横幅必须渲染');
  assert.equal(banner.type, 'div');
  assert.equal(banner.props.style.position, 'fixed');
  assert.equal(banner.props.style.top, 12);
  assert.equal(banner.props.style.left, '50%');
  assert.equal(banner.props.style.transform, 'translateX(-50%)');
  assert.equal(banner.props.style.zIndex, 20);
  assert.equal(banner.props.style.pointerEvents, 'auto', 'shell.overlay 默认点击穿透，横幅必须 opt-in');

  const serialized = JSON.stringify(banner);
  for (const key of ['teamflowTitle', 'teamflowRestartHint', 'teamflowCopy', 'teamflowBannerAck', 'teamflowBannerDismiss']) {
    assert.match(serialized, new RegExp(key), `横幅缺少文案 ${key}`);
  }
  assert.match(serialized, /dsh plugin add dsh-plugin-teamflow@0\.3\.5/);

  const statusNodes = [];
  walkTree(banner, (node) => {
    if (node.props?.role === 'status') statusNodes.push(node);
  });
  assert.ok(statusNodes.length > 0, '复制结果必须通过 role="status" 容器播报');
  assert.equal(statusNodes[0].props['aria-live'], 'polite');
});

test('the section renders the always-on teamflow card before the child slot', () => {
  const { exports } = loadClientModule();
  const tree = exports.EngineeringSection({ t: (key) => key });

  const serialized = JSON.stringify(tree);
  assert.match(serialized, /teamflowTitle/);
  assert.match(serialized, /teamflowRestartHint/);
  assert.match(serialized, /dsh plugin add dsh-plugin-teamflow@0\.3\.5/);
  assert.match(serialized, /teamflowStateUnknown/, '无 boot 时状态文案必须是 unknown，而不是 missing');

  const classes = tree.children.map((child) => child?.props?.className ?? '');
  const cardIndex = classes.indexOf('heluo-engineering-teamflow');
  const slotIndex = classes.indexOf('heluo-engineering-slot');
  assert.ok(cardIndex >= 0, '卡片必须渲染');
  assert.equal(slotIndex, cardIndex + 1, '卡片必须位于子槽位之前');

  const controls = [];
  walkTree(tree, (node) => {
    if (node.type === exports.TeamflowCopyControl) controls.push(node);
  });
  assert.equal(controls.length, 1, '卡片必须包含一个复制控件');
  const control = exports.TeamflowCopyControl({ t: (key) => key });
  assert.equal(control.children[0].type, 'button');
  assert.equal(control.children[0].children[0], 'teamflowCopy');
  assert.equal(control.children[0].props['aria-label'], 'teamflowCopy');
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
