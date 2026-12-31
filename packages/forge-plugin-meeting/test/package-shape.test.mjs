import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const pkgDir = dirname(dirname(fileURLToPath(import.meta.url)));
const PACKAGE_ID = '@heluo/forge-plugin-meeting';
const read = (...parts) => readFileSync(join(pkgDir, ...parts), 'utf8');
const manifest = JSON.parse(read('package.json'));
const patchText = read('cordis.patch.yml');
const locale = Object.fromEntries(['zh', 'en'].map((language) => [language, JSON.parse(read('locale', `${language}.json`))]));
const bundle = read('lib', 'client.js');

function checkManifest(pkg) {
  assert.equal(pkg.name, PACKAGE_ID);
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/u);
  assert.match(pkg.description ?? '', /XiaoYuan Work/u, 'the description names the product the way the brand rules spell it');
  assert.match(pkg.engines?.dsh ?? '', /^>=\d+\.\d+\.\d+/u);
  for (const script of ['preinstall', 'install', 'postinstall', 'prepare']) {
    assert.equal(pkg.scripts?.[script], undefined, `must not declare install-time script ${script}`);
  }
  // The two libraries the client needs are bundled at build time; the package ships no runtime dependency of its own.
  assert.equal(pkg.dependencies, undefined, 'runtime dependencies would be installed where the plugin runs');
  for (const [name, version] of [['mediasoup-client', '3.18.3'], ['socket.io-client', '4.8.1']]) {
    assert.equal(pkg.devDependencies?.[name], version, `${name} is pinned to the version the web client locks`);
  }
  // The interface is written on the repository's UI framework, which is inlined at build and ships inside the bundle.
  assert.equal(pkg.devDependencies?.['@heluo/forge-ui'], 'workspace:*', 'the UI framework is a build-time dependency of the workspace');
  assert.equal(pkg.main, './src/index.mjs');
  assert.equal(pkg.icon, './icon.svg');
  assert.deepEqual(pkg.dsh, {
    manifestVersion: 1,
    bundle: { patch: './cordis.patch.yml' },
    client: { platform: 'web', immediately: true, inject: ['slots', 'locale'] },
  });
  assert.deepEqual(pkg.files, ['src', 'lib', 'locale', 'docs/DETAIL.md', 'docs/DETAIL.zh.md', 'icon.svg', 'cordis.patch.yml', 'README.md']);
  checkShipped(pkg.files);
  const exported = ['.'].concat(Object.keys(pkg.exports));
  for (const target of Object.values(pkg.exports)) assert.ok(existsSync(join(pkgDir, target.replace(/\/\*.*$/u, ''))), `export target ${target} must exist`);
  assert.deepEqual(exported, ['.', '.', './client', './config', './errors', './package.json', './locale/*.json', './icon']);
  assert.equal(pkg.exports['./client'], './lib/client.js');
  const peers = pkg.peerDependencies ?? {};
  assert.deepEqual(Object.keys(peers).sort(), ['@heluo/forge-enterprise-bundle', 'react']);
  assert.equal(peers['@heluo/forge-enterprise-bundle'], 'workspace:*');
  assert.notEqual(pkg.peerDependenciesMeta?.['@heluo/forge-enterprise-bundle']?.optional, true);
  assert.equal(pkg.peerDependenciesMeta?.react?.optional, true);
}

/** Nothing but the declared files travels with the package: each declared entry exists, and the tree's other folders stay home. */
function checkShipped(files) {
  for (const required of files) assert.ok(existsSync(join(pkgDir, required)), `declared file ${required} must exist`);
  for (const shipped of ['lib/client.js', 'lib/THIRD-PARTY-NOTICES.txt', 'src/client', 'test', 'scripts', 'tsconfig.json', 'package.json']) {
    const covered = ['package.json', ...files].some((item) => shipped === item || shipped.startsWith(`${item}/`));
    assert.equal(covered, !['scripts', 'test', 'tsconfig.json'].includes(shipped), `${shipped} ${covered ? 'ships' : 'does not ship'}`);
  }
}

function checkPatchLayer(text) {
  assert.match(text, /- id: heluo-meeting-gate\n {6}name: cordis:group\n {6}group: true\n {6}inject: \{ forgeEnterpriseBase: true, 'forgeEnterpriseBase@0\.1\.0': true \}/u);
  assert.match(text, /- id: heluo-meeting\n {10}name: '@heluo\/forge-plugin-meeting'\n {10}config: \{\}\s*$/u, 'the row in the source tree is neutral: no address and nothing enabled in it');
  assert.doesNotMatch(text, /^\s+isolate:/mu);
  assert.doesNotMatch(text, /^\s+(permission|sandbox):/mu);
  assert.equal(text.trim().split('\n').filter((line) => /^\s+- id:/.test(line)).length, 2, 'one gate and one row');
}

test('the manifest is a downstream plugin of the enterprise base that ships its bundle and no runtime dependency', () => {
  checkManifest(manifest);
});

test('the patch layer gates the plugin on the enterprise base and keeps the row neutral', () => {
  checkPatchLayer(patchText);
});

test('the plugin lists itself under its title in both languages, with a detail page that ships', () => {
  assert.deepEqual(Object.keys(locale.zh.meta).sort(), ['description', 'detail', 'title']);
  assert.deepEqual(Object.keys(locale.en.meta).sort(), ['description', 'detail', 'title']);
  assert.equal(locale.zh.meta.title, '小原会议');
  assert.equal(locale.en.meta.title, 'XiaoYuan Meeting');
  assert.match(locale.en.meta.description, /XiaoYuan Work/u, 'the description names the product as the brand rules spell it');
  for (const language of ['zh', 'en']) {
    const { meta } = locale[language];
    assert.ok(manifest.files.some((file) => meta.detail === file || meta.detail.startsWith(`${file}/`)), `${meta.detail} must ship`);
    const [heading] = read(...meta.detail.split('/')).split(/\r?\n/u, 1);
    assert.equal(heading, `# ${meta.title}`);
    for (const word of Object.values(meta)) assert.doesNotMatch(word, /小芳|小原Work|小原办公/u);
  }
});

test('the bundled icon.svg is byte-identical to the registered forge-meeting brand asset', () => {
  const actual = readFileSync(join(pkgDir, 'icon.svg'));
  const canonical = readFileSync(join(pkgDir, '..', '..', 'docs', 'assets', 'branding', 'cyber-long', 'components', 'forge-meeting-symbol-on-light.svg'));
  assert.equal(Buffer.compare(actual, canonical), 0);
  assert.match(canonical.toString('utf8'), /aria-label="forge-meeting /u);
});

/** The bundle as the Host's loader hands it over, in a page that has nothing but the loader. */
function loadClientModule({ react = null, settings = undefined, getThrows = false } = {}) {
  let definition = null;
  const previous = { window: globalThis.window, document: globalThis.document };
  globalThis.window = { __ModuleLoader__: { load(value) { definition = value; } } };
  const required = [];
  try {
    new Function('window', bundle)(globalThis.window);
  } finally {
    if (previous.window === undefined) delete globalThis.window;
    else globalThis.window = previous.window;
  }
  assert.ok(definition, 'the bundle registers itself with the module loader');
  const exported = definition.factory((id) => {
    required.push(id);
    if (id === 'react') return react ?? {
      createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    };
    throw new Error(`Unexpected client require: ${id}`);
  });
  return { definition, exported, required };
}

function clientContext({ settings, getThrows = false } = {}) {
  const state = { effects: [], injections: new Map(), registrations: [], disposers: [] };
  const ctx = {
    locale: {
      bind: (namespace) => (key) => `${namespace}:${key}`,
      register: (namespace, dictionaries) => { state.dictionaries = { namespace, ...dictionaries }; return () => { state.unregistered = true; }; },
    },
    slots: {
      inject: (name, listener) => { state.injections.set(name, listener); return () => { state.injectedOff = name; }; },
      register: (meta, component) => { state.registrations.push({ ...meta, component }); return () => { state.registrations = state.registrations.filter((one) => one.component !== component); }; },
    },
    effect: (register, label) => { const dispose = register(); state.effects.push([label, dispose]); return dispose; },
  };
  if (getThrows) ctx.get = () => { throw new TypeError('cannot get property "settings" without inject'); };
  else if (settings !== undefined) ctx.get = (name) => (name === 'settings' ? settings : undefined);
  return { ctx, state };
}

test('the client bundle registers its words, its style, the sidebar entry, the conversation entry, the bar and the main panel, and asks the Host for nothing but React', async () => {
  const { exported, required } = loadClientModule();
  // One for each file that builds elements: the plugin's three and the framework's two.
  assert.deepEqual(required.sort(), ['react', 'react', 'react', 'react', 'react']);
  assert.deepEqual(Object.keys(exported).sort(), [
    'CAPSULE_ORDER', 'Capsule', 'CloseIcon', 'ComposerEntry', 'Dot', 'InMeetingView', 'Lobby', 'LobbyView', 'MeetingIcon', 'MeetingPanel', 'MeetingTopbar', 'NAMESPACE', 'PANEL_ID', 'PLUGIN_ID',
    'Room', 'SHARE_BAR_ORDER', 'SIDEBAR_PANEL_ORDER', 'STYLE_PLUGIN_CSS', 'ShareBar', 'ShareBarLayer', 'Stage',
    'accountSettingsOpener', 'apply', 'createBarState', 'inject', 'injectMeetingStyles', 'lobbyStatus', 'meetingEngine', 'meetingPopout', 'meetingTitleOf', 'noticeBanner', 'pressCapsule', 'shareButtonState',
  ]);
  assert.deepEqual(exported.inject, ['slots', 'locale']);
  assert.equal(exported.NAMESPACE, 'forge-meeting');
  assert.equal(exported.SIDEBAR_PANEL_ORDER, 3);
  assert.equal(bundle.startsWith('window.__ModuleLoader__.load({ id: "@heluo/forge-plugin-meeting", factory: (require) => {\n'), true);
  assert.equal(bundle.endsWith('\nreturn module.exports;\n} });\n'), true);

  const { ctx, state } = clientContext();
  assert.equal(exported.apply(ctx), undefined, 'apply returns no business face');
  assert.deepEqual(state.effects.map(([label]) => label), [
    'forge-meeting: copy', 'forge-meeting: styles', 'forge-meeting: sidebar entry', 'forge-meeting: conversation entry', 'forge-meeting: share bar', 'forge-meeting: popout', 'forge-meeting: panel',
  ]);
  assert.equal(state.dictionaries.namespace, 'forge-meeting');
  assert.equal(state.dictionaries.zh.title, '小原会议');
  assert.equal(state.dictionaries.en.title, 'XiaoYuan Meeting');

  // The main panel is there at once; the sidebar entry, the conversation entry and the bar when their places are declared.
  assert.deepEqual(state.registrations.map((one) => one.name), ['main']);
  const [panel] = state.registrations;
  assert.equal(panel.key, 'meeting');
  assert.equal(panel.locale, 'forge-meeting');
  assert.deepEqual(Object.keys(panel.inject()), ['t']);
  assert.equal(panel.inject().t('title'), 'forge-meeting:title');
  assert.equal(typeof panel.component, 'function');
  assert.deepEqual([...state.injections.keys()].sort(), ['conversation.input.left', 'shell.overlay', 'sidebar.panellist']);
  const offEntry = state.injections.get('sidebar.panellist')();
  const entry = state.registrations.find((one) => one.name === 'sidebar.panellist');
  assert.deepEqual([entry.id, entry.order, entry.locale], ['meeting', 3, 'forge-meeting']);
  assert.equal(entry.label(), 'forge-meeting:title');
  assert.equal(typeof entry.component, 'function');
  const offCapsule = state.injections.get('conversation.input.left')();
  const capsule = state.registrations.find((one) => one.name === 'conversation.input.left');
  assert.deepEqual([capsule.id, capsule.order, capsule.locale], ['meeting', 26, 'forge-meeting'], 'after the mail capsule');
  assert.equal(capsule.label(), 'forge-meeting:title', 'the entry is named for the meeting plugin');
  assert.equal(typeof capsule.component, 'function');
  const offBar = state.injections.get('shell.overlay')();
  const bar = state.registrations.find((one) => one.name === 'shell.overlay');
  assert.deepEqual([bar.id, bar.order], ['meeting', 85], 'after the mail quick view');
  assert.equal('locale' in bar, false);
  assert.equal(typeof bar.component, 'function');

  // Taking the plugin down takes its registrations with it.
  for (const [, dispose] of state.effects) if (typeof dispose === 'function') dispose();
  assert.deepEqual(state.registrations.map((one) => one.name), ['sidebar.panellist', 'conversation.input.left', 'shell.overlay'], 'what a declared place holds stays until the place lets it go');
  offEntry();
  offCapsule();
  offBar();
  assert.equal(state.registrations.length, 0);
  assert.equal(state.unregistered, true);
  assert.equal(state.injectedOff, 'shell.overlay');
});

test('the registered panel and entry render with the Host\x27s React without a document', async () => {
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { exported } = loadClientModule({ react: React });
  const { ctx, state } = clientContext();
  exported.apply(ctx);
  const [panel] = state.registrations;
  const html = renderToStaticMarkup(React.createElement(panel.component, panel.inject()));
  assert.match(html, /^<div class="fui-shell fmeet-shell" data-fui-scope=""><header class="fui-topbar">/u, 'the panel stands on the page shell every panel of the Host shares');
  assert.ok(html.includes('forge-meeting:title'));
  assert.ok(html.includes('forge-meeting:lobby.checking'));
  assert.equal(html.includes('<svg'), false, 'the lobby has no picture');
  state.injections.get('sidebar.panellist')();
  const entry = state.registrations.find((one) => one.name === 'sidebar.panellist');
  const icon = renderToStaticMarkup(React.createElement(entry.component, { size: 16 }));
  assert.match(icon, /^<svg[^>]*viewBox="0 0 16 16"/u);
  // The same engine answers every render: the meeting outlives the panel.
  assert.equal(exported.meetingEngine({}), exported.meetingEngine({}));
});

test('the settings are opened through the Host\x27s settings service when there is one, and are not needed otherwise', () => {
  const opened = [];
  const viaGet = loadClientModule().exported.accountSettingsOpener(clientContext({ settings: { openSection: (id) => opened.push(['get', id]) } }).ctx);
  assert.equal(typeof viaGet, 'function');
  viaGet();
  assert.deepEqual(opened, [['get', 'forge-iam']]);
  const select = clientContext({ settings: { selectSection: (id) => opened.push(['select', id]) } }).ctx;
  select.settings = select.get('settings');
  const viaProperty = loadClientModule().exported.accountSettingsOpener({ ...select, get: undefined });
  viaProperty();
  assert.deepEqual(opened.at(-1), ['select', 'forge-iam']);
  assert.equal(loadClientModule().exported.accountSettingsOpener(clientContext().ctx), undefined, 'no settings service: no button');
  assert.equal(loadClientModule().exported.accountSettingsOpener(clientContext({ getThrows: true }).ctx), undefined, 'a strict context that throws is no settings service');
  const rejecting = loadClientModule().exported.accountSettingsOpener(clientContext({ settings: { openSection: () => { throw new Error('unknown section'); } } }).ctx);
  assert.doesNotThrow(() => rejecting(), 'opening settings is a best effort');
});

test('the bundle keeps to its boundaries: no dialog boxes, no HTML of its own, no storage of the page, no path of a machine', () => {
  // The service address is configuration: no host the documentation shows is part of the bundle.
  for (const forbidden of [
    'alert(', 'confirm(', 'prompt(', 'innerHTML', 'insertAdjacentHTML', 'outerHTML', 'document.cookie', 'sessionStorage', 'eval(', 'new Function(',
    'openExternal', 'shell.openPath', 'postMessage(', 'importScripts', 'sourceMappingURL', 'C:\\\\',
    'corp.example', 'xiaoyuan', 'heluo-forge-',
    ...new Set(read('README.md').match(/[a-z0-9-]+\.corp\.example/gu)),
  ]) {
    assert.equal(bundle.includes(forbidden), false, `bundle must not contain ${forbidden}`);
  }
  // Exactly one controlled popout call is allowed: empty `about:blank` under the shell-whitelisted frame name.
  const openCalls = bundle.match(/window\.open\([^)]*\)/gu) ?? [];
  assert.deepEqual(openCalls, ['window.open("about:blank",MEETING_POPOUT_FRAME_NAME,POPOUT_FEATURES)']);
  // A home directory of a person's machine, under either of the two roots the supported systems use.
  assert.doesNotMatch(bundle, /\/(?:Users|home)\/[A-Za-z0-9._-]+\//u);
  // The only module taken from outside is React; the two libraries and the interface framework are inside.
  assert.deepEqual([...bundle.matchAll(/require\("([^"]+)"\)/gu)].map(([, id]) => id).sort(), ['react', 'react', 'react', 'react', 'react']);
  for (const [name, version] of [['mediasoup-client', '3.18.3'], ['socket.io-client', '4.8.1']]) {
    assert.ok(read('lib', 'THIRD-PARTY-NOTICES.txt').includes(`${name}@${version}`), `the notices name ${name}`);
  }
  assert.match(read('lib', 'THIRD-PARTY-NOTICES.txt'), /^Third-party notices for code bundled in this plugin\n/u);
  // Storage of the page is read by the bundled debug library to learn whether logging was switched on, never written by the plugin.
  assert.equal((bundle.match(/localStorage/gu) ?? []).length, 1);
  // The bundle is built without whitespace; the reading of the environment is the library's guard for a page.
  assert.match(bundle, /typeof process\s*!==\s*"undefined"\s*&&\s*"env"\s*in\s*process/u);
});

test('P9 mutation proof: the shape guards fail when violated', () => {
  const withPostinstall = { ...manifest, scripts: { ...manifest.scripts, postinstall: 'node scripts/build.mjs' } };
  assert.throws(() => checkManifest(withPostinstall), /postinstall/u);
  const withRuntime = { ...manifest, dependencies: { 'socket.io-client': '4.8.1' } };
  assert.throws(() => checkManifest(withRuntime), /runtime dependencies/u);
  const pinnedFramework = { ...manifest, devDependencies: { ...manifest.devDependencies, '@heluo/forge-ui': '0.1.0' } };
  assert.throws(() => checkManifest(pinnedFramework), /build-time dependency/u);
  const withoutBundle = { ...manifest, files: manifest.files.filter((file) => file !== 'lib') };
  assert.throws(() => checkManifest(withoutBundle));
  const immediateOff = { ...manifest, dsh: { ...manifest.dsh, client: { ...manifest.dsh.client, immediately: false } } };
  assert.throws(() => checkManifest(immediateOff));
  assert.throws(() => checkShipped([...manifest.files, 'scripts']), /scripts ships/u);
  assert.throws(() => checkShipped(manifest.files.filter((file) => file !== 'lib')), /lib\/client\.js does not ship/u);
  const hoisted = { ...manifest, peerDependenciesMeta: { react: { optional: false } } };
  assert.throws(() => checkManifest(hoisted));

  assert.throws(() => checkPatchLayer(patchText.replace('config: {}', 'config: { serverUrl: "http://meeting.internal.example:3000" }')), /neutral/u);
  assert.throws(() => checkPatchLayer(patchText.replace('config: {}', 'config:\n            enabled: true')), /neutral/u);
  assert.throws(() => checkPatchLayer(`${patchText}      isolate: { policy: meeting }\n`));
  assert.throws(() => checkPatchLayer(patchText.replace("'forgeEnterpriseBase@0.1.0': true", "'forgeEnterpriseBase@0.2.0': true")));
  assert.throws(() => checkPatchLayer(patchText.replace('- id: heluo-meeting\n', '- id: heluo-meeting-extra\n      config: {}\n    - id: heluo-meeting\n')), /one gate and one row/u);

  const titled = { zh: { meta: { ...locale.zh.meta, title: '小芳会议' } } };
  assert.throws(() => {
    const { meta } = titled.zh;
    for (const word of Object.values(meta)) assert.doesNotMatch(word, /小芳|小原Work|小原办公/u);
  });
});
