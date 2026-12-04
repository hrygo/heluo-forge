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
  };

  const exports = loaded.factory((id) => {
    if (id === 'react') return fakeReact;
    throw new Error(`unexpected require(${id})`);
  });
  return { id: loaded.id, exports };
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
    ['heluo-devops-gate', [['forge-devops', './node_modules/@heluo/forge-plugin-devops/src/index.mjs']]],
    ['heluo-gitee-gate', [['heluo-gitee', './node_modules/@heluo/forge-plugin-gitee/src/index.mjs']]],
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

test('suite and standalone share IDs and pins but preserve member origin; only the base assembles policy', () => {
  const suite = read('cordis.patch.yml');
  const devops = packagePatch('forge-plugin-devops');
  const gitee = packagePatch('forge-plugin-gitee');
  for (const [id, patch, name] of [['heluo-devops-gate', devops, '@heluo/forge-plugin-devops'], ['heluo-gitee-gate', gitee, '@heluo/forge-plugin-gitee']]) {
    const standalone = groupsIn(patch).get(id);
    assert.ok(standalone, id);
    assert.equal(groupsIn(suite).get(id), standalone.replace(`'${name}'`, `'./node_modules/${name}/src/index.mjs'`), `${id} only differs in origin`);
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
  assert.deepEqual(registered.map((entry) => entry.meta.name), ['settings.section', 'settings.section.icon']);

  const [section, icon] = registered;
  assert.equal(section.meta.id, 'forge-engineering');
  assert.equal(section.meta.order, 30);
  assert.deepEqual(section.meta.children, { 'heluo.engineering.tab': { kind: 'list', scope: 'root' } });
  assert.equal('slots' in section.meta, false);
  assert.equal('icon' in section.meta, false);
  assert.equal(icon.meta.id, 'forge-engineering');

  assert.deepEqual(effects, [
    'forge-engineering: copy',
    'forge-engineering: section',
    'forge-engineering: icon',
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
