/**
 * Package shape tests for @heluo/forge-desktop.
 *
 * The shell is not an npm artifact: its deliverable is the packaged app, and
 * the two Electron toolchain dependencies are build-time only. That is why
 * they live in devDependencies and why their versions are pinned exactly:
 * the dsh native loader's Electron fingerprint allowlist (43.0.0, 44.0.0,
 * 44.7.0, 44.11.5, 45.0.0-alpha.6 for node-addon-require-builtin@0.1.10)
 * makes a floating Electron a different, unverified runtime (plan §4.5-2).
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(here, '..');

/** Electron fingerprint allowlist of dsh 0.3.0-rc.2's node-addon-require-builtin@0.1.10. */
export const ELECTRON_FINGERPRINT_ALLOWLIST = new Set(['43.0.0', '44.0.0', '44.7.0', '44.11.5', '45.0.0-alpha.6']);

/** Pinned inside the dsh fingerprint allowlist; ships Node 24.22.3, the repository floor. */
export const ELECTRON_PIN = '44.11.5';
export const ELECTRON_BUILDER_PIN = '26.0.12';

/** Rule kept pure so the mutation cases below prove it fails. */
export function pinnedProblems(manifest) {
  const problems = [];
  const dev = manifest.devDependencies ?? {};
  const electron = dev.electron;
  if (electron !== ELECTRON_PIN) {
    problems.push(`devDependencies.electron must be exactly "${ELECTRON_PIN}", got ${JSON.stringify(electron)}`);
  }
  const builder = dev['electron-builder'];
  if (builder !== ELECTRON_BUILDER_PIN) {
    problems.push(`devDependencies["electron-builder"] must be exactly "${ELECTRON_BUILDER_PIN}", got ${JSON.stringify(builder)}`);
  }
  for (const [name, range] of Object.entries(dev)) {
    if (/^[~^]| \|\| /u.test(range)) problems.push(`devDependencies.${name} uses a floating range: ${range}`);
  }
  if (Object.keys(manifest.dependencies ?? {}).length > 0) {
    problems.push('the shell ships no runtime dependencies; the toolchain belongs in devDependencies');
  }
  return problems;
}

test('清单形态：钉版 devDependencies、零运行时依赖、files 闭包不夹带工具链', async () => {
  const manifest = JSON.parse(await readFile(join(PKG_ROOT, 'package.json'), 'utf8'));
  assert.ok(ELECTRON_FINGERPRINT_ALLOWLIST.has(ELECTRON_PIN), 'the locked Electron must be accepted by the dsh native loader fingerprint allowlist');
  assert.deepEqual(pinnedProblems(manifest), []);
  assert.deepEqual(manifest.files, ['src', 'README.md']);
  assert.ok(manifest.engines.dsh);
  assert.equal(manifest.private, true);
});

test('钉版反向：浮动范围、未知版本与运行时依赖各自被拒（变异证明）', async () => {
  const manifest = JSON.parse(await readFile(join(PKG_ROOT, 'package.json'), 'utf8'));
  const variants = [
    [{ ...manifest, devDependencies: { ...manifest.devDependencies, electron: '^44.11.5' } }, /electron.*exactly/],
    [{ ...manifest, devDependencies: { ...manifest.devDependencies, electron: '44.11.5' , 'electron-builder': '~26.0.12' } }, /electron-builder.*exactly/],
    [{ ...manifest, devDependencies: { ...manifest.devDependencies, electron: '44.12.2' } }, /exactly/],
    [{ ...manifest, dependencies: { electron: '44.11.5' } }, /no runtime dependencies/],
    [{ ...manifest, devDependencies: { ...manifest.devDependencies, foo: '^1.0.0' } }, /floating range/],
  ];
  for (const [variant, pattern] of variants) {
    const problems = pinnedProblems(variant);
    assert.ok(problems.length > 0, 'a mutated manifest must produce at least one problem');
    assert.match(problems.join('\n'), pattern);
  }
});

/**
 * The profile the shell owns, and how it is started. `main.mjs` is not run
 * offline (it needs Electron), so the entry is read as text, the same way the
 * entry checks below read it. Kept pure so the mutation cases prove each guard
 * fails.
 *
 * The name is checked by what it must not be rather than by its spelling: `web`
 * is the terminal CLI's profile and `desktop` is reserved by the dsh command
 * line for the official Desktop. Whether the installer accepts the name is the
 * repository's contract test, which knows the installer's own rule.
 *
 * The port is checked the same way (see `portProblem`): the entry must declare
 * one, and it must pass it to the profile.
 */
export function profileProblems(main) {
  const problems = [];
  const declared = /^const PROFILE = '([^']+)';$/mu.exec(main);
  if (declared === null) {
    problems.push("main.mjs must name the profile it owns: `const PROFILE = '<name>'`");
  } else if (declared[1] === 'web' || declared[1] === 'desktop') {
    problems.push(`the shell must own its profile: "${declared[1]}" is the terminal CLI's or the official Desktop's`);
  }
  const port = /^const PORT = '([^']+)';$/mu.exec(main);
  if (port === null) {
    problems.push("main.mjs must name the port it listens on: `const PORT = '<port>'`");
  } else {
    const problem = portProblem(port[1]);
    if (problem !== null) problems.push(`the shell needs a fixed port of its own: ${problem}`);
  }
  // The profile starts on the loopback host, on the shell's own port, and opens no browser.
  if (!/'--profile', PROFILE, \.\.\.guard, '--host', BIND_HOST, '--port', PORT, '--no-open'/u.test(main)) {
    problems.push('the profile must start with --host BIND_HOST, --port PORT and --no-open');
  }
  if (!/const guard = foundation \? \['--patch', FOUNDATION_WEB_PATCH\] : \[\]/u.test(main)
    || !/runtimePatch: FOUNDATION_WEB_PATCH/u.test(main)
    || !/spawnProfile: \(foundation, onHostLoaded\) => spawnProfile\(requireResolvedEnv\(\)\)\(foundation, onHostLoaded\)/u.test(main)) {
    problems.push('the verified desktop Foundation must use the same launch-only patch before the Web flags');
  }
  return problems;
}

/** The terminal's default port (`dsh web`): the shell must not listen on it, the two run at once. */
export const TERMINAL_WEB_PORT = 3080;

/**
 * Why `value` cannot be the shell's port, or null when it can. The port must be
 * fixed, above the privileged range, below the lowest default ephemeral range
 * (Linux starts at 32768), and not the terminal's default. `0` is refused: the
 * system then hands out a port on every start, and the window, whose storage is
 * keyed by origin, changes origin each time.
 *
 * @param {string} value
 * @returns {string|null}
 */
export function portProblem(value) {
  if (!/^\d{1,5}$/u.test(value)) return `not a port number: "${value}"`;
  const port = Number(value);
  if (port === 0) return '0 has the system pick a port, so the window changes origin on every start';
  if (port < 1024 || port > 32767) return `${value} is outside 1024–32767`;
  if (port === TERMINAL_WEB_PORT) return `${value} is the terminal's default (dsh web)`;
  return null;
}

const pairedVerifier = (main) => /await import\('\.\/init-enterprise-plugin\.mjs'\)/u.test(main)
  && /\bverifyInstalledFoundation\(\{ \.\.\.input, pairedProbe: true, signal, onTiming \}\)/u.test(main);

test('桌面入口从 ASAR 固定相对路径延迟加载同源核验器', async () => {
  const main = await readFile(join(PKG_ROOT, 'src', 'main.mjs'), 'utf8');
  assert.equal(pairedVerifier(main), true);
  assert.equal(pairedVerifier(main.replaceAll("'./init-enterprise-plugin.mjs'", 'assets.installerPath')), false);
  assert.equal(pairedVerifier(main.replace('pairedProbe: true', 'pairedProbe: false')), false);
});

/** Loaded where each is first used — a sign-in, a trusted open or a screen to choose asked for, a diagnosis run, an updater at hand — and never on the way to the window. */
export const ON_DEMAND_MODULES = ['iam-login.mjs', 'auth-frame.mjs', 'trusted-open.mjs', 'iam-window-size.mjs', 'iam-probe.mjs', 'updater.mjs', 'update-notice-state.mjs', 'embedded-cli.mjs', 'profile-template.mjs', 'office-engine.mjs', 'physical-paths.mjs', 'display-picker.mjs'];

/** The modules a source imports as it is evaluated — `import … from`, `export … from`, a bare `import '…'` — and never `import(…)`. */
export function staticImports(source) {
  return [...source.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:[^'";]*?\bfrom\s*)?['"]([^'"]+)['"]/gu)].map((match) => match[1]);
}

/** `main.mjs` and every module it reaches through static imports; `texts` stands in for what modules say. */
async function eagerModules({ texts = {} } = {}) {
  const reached = new Set();
  const visit = async (name) => {
    if (reached.has(name)) return;
    reached.add(name);
    const source = texts[name] ?? await readFile(join(PKG_ROOT, 'src', name), 'utf8');
    for (const specifier of staticImports(source)) {
      if (specifier.startsWith('.')) await visit(posix.join(posix.dirname(name), specifier));
    }
  };
  await visit('main.mjs');
  return reached;
}

test('启动前解析的模块不含按需加载的模块；变异：任一改回静态导入即算在开窗之前', async () => {
  const eager = await eagerModules();
  for (const name of ['shell.mjs', 'first-run.mjs', 'shell-env.mjs', 'window-chrome.mjs']) {
    assert.equal(eager.has(name), true, `${name} is what a start does parse before the window`);
  }
  const shell = await readFile(join(PKG_ROOT, 'src', 'shell.mjs'), 'utf8');
  for (const name of ON_DEMAND_MODULES) {
    assert.equal(eager.has(name), false, `${name} must not be parsed on the way to the window`);
    assert.equal((await eagerModules({ texts: { 'shell.mjs': `import './${name}';\n${shell}` } })).has(name), true, `${name} imported statically is on the way to the window`);
    // It is the static form that counts: a module asked for with import(…) is not loaded as its importer is evaluated.
    assert.deepEqual(staticImports(`const load = () => import('./${name}');\nawait import('./${name}');\nexport const ready = () => import('./${name}');`), []);
  }
});

/**
 * dsh is started only through the shell's own entry, which hands it the pnpm
 * of the bundled runtime; and all entry paths come from layout.mjs. Kept pure
 * so the mutation cases below prove each guard fails.
 */
export function entryProblems(main, cli, layout) {
  const problems = [];
  if (!/export const PRIMARY_RUNTIME_PNPM_PARTS/u.test(layout)) problems.push('layout.mjs must export PRIMARY_RUNTIME_PNPM_PARTS');
  if (!/export function primaryRuntimeNodeParts/u.test(layout)) problems.push('layout.mjs must export primaryRuntimeNodeParts');
  if (!/export const DSH_ENTRY_PARTS/u.test(layout)) problems.push('layout.mjs must export DSH_ENTRY_PARTS');
  // The shell's own code and the embedded runtime travel in one archive; its name is the layout's.
  if (!/export const APP_ARCHIVE_PARTS/u.test(layout)) problems.push('layout.mjs must export APP_ARCHIVE_PARTS');
  // The entry takes its resource paths from the layout, and runs as Node: no Electron in it.
  if (!/\{ APP_ARCHIVE_PARTS, DSH_ENTRY_PARTS, PRIMARY_RUNTIME_PNPM_PARTS, primaryRuntimeNodeParts \} from '\.\/layout\.mjs'/u.test(cli)) problems.push('embedded-cli.mjs must read both entries from layout.mjs');
  if (/from 'electron'|import\('electron'\)/u.test(cli)) problems.push('embedded-cli.mjs runs as Node and must not import electron');
  // main.mjs starts the entry for the profile and for the installer, never dsh's own file.
  if (!/export const EMBEDDED_ENTRY = fileURLToPath\(new URL\('\.\/embedded-cli\.mjs', import\.meta\.url\)\)/u.test(layout)) problems.push('layout.mjs must identify the shell child entry');
  if (!/spawn\(process\.execPath, \[EMBEDDED_ENTRY, /u.test(main)) problems.push('the shell profile must be started through EMBEDDED_ENTRY');
  if (!/embeddedExec\(\{ command: process\.execPath, entry: EMBEDDED_ENTRY, env \}\)/u.test(main)) problems.push('the installer executor must start EMBEDDED_ENTRY');
  if (/\[DSH_ENTRY,/u.test(main)) problems.push('dsh entry must not be started directly: it would look for pnpm on PATH');
  // The embedded runtime is loaded from inside the archive; both readers look for it there.
  if (!/dshEntry: join\(resources, \.\.\.APP_ARCHIVE_PARTS, \.\.\.DSH_ENTRY_PARTS\)/u.test(cli)) problems.push('the embedded runtime entry must be looked for inside the archive');
  if (!/const DSH_ENTRY = join\(process\.resourcesPath, \.\.\.APP_ARCHIVE_PARTS, \.\.\.DSH_ENTRY_PARTS\);/u.test(main)) problems.push('main.mjs must look for the embedded runtime entry inside the archive');
  // The entries' paths are the layout's, never spelled out here.
  if (!/\{ APP_ARCHIVE_PARTS, ASSETS_DIR, BIN_DIR, DSH_ENTRY_PARTS, DISPLAY_PICKER_PAGE_PARTS, EMBEDDED_ENTRY, PRIMARY_RUNTIME_PNPM_PARTS, STATUS_PAGE_PARTS, TRAY_ICON_PARTS, UPDATE_PAGE_PARTS, primaryRuntimeNodeParts, windowIconParts \} from '\.\/layout\.mjs'/u.test(main)) {
    problems.push('main.mjs must read the resource paths from layout.mjs');
  }
  if (/'pnpm', 'bin'|'node_modules', '@deepseek-ai'|'primary-runtime', 'dependencies'/u.test(`${main}\n${cli}`)) problems.push('resource paths must come from layout.mjs, not be inlined');
  if (/'app\.asar'/u.test(`${main}\n${cli}`)) problems.push('the archive name must come from layout.mjs, not be inlined');
  // A runtime loaded from the archive hands the operating system physical paths. That layer is
  // installed before any of dsh is linked: a builtin's named exports are bound when their
  // importer is linked, so a later install would leave dsh with the original functions.
  if (!/install = installPhysicalPaths/u.test(cli)) problems.push('the entry must install the physical path layer');
  if (!/installOfficeEngine = installLazyOfficeEngine/u.test(cli)) problems.push('the entry must install the lazy Office engine hook');
  const installAt = cli.indexOf('if (archiveRoot !== null) install({ archiveRoot });');
  const officeAt = cli.indexOf('installOfficeEngine({ resourcesPath: resolvedResources });');
  const loadAt = cli.indexOf('const entry = await load(dshEntry);');
  if (installAt === -1 || loadAt === -1 || installAt > loadAt) problems.push('the physical path layer must be installed before dsh is loaded');
  if (officeAt === -1 || loadAt === -1 || officeAt > loadAt) problems.push('the lazy Office engine hook must be installed before dsh is loaded');
  return problems;
}

test('布局契约：main.mjs 消费 layout.mjs 的导出，不内联资源路径', async () => {
  const main = await readFile(join(PKG_ROOT, 'src', 'main.mjs'), 'utf8');
  assert.match(main, /from '\.\/layout\.mjs'/u);
  assert.doesNotMatch(main, /'node_modules', '@deepseek-ai'/u, 'dsh 入口路径必须来自 layout.mjs，不得内联');
  assert.doesNotMatch(main, /'brand', 'tray\.png'/u, '托盘图标路径必须来自 layout.mjs，不得内联');
  const layout = await readFile(join(PKG_ROOT, 'src', 'layout.mjs'), 'utf8');
  assert.match(layout, /export const APP_ARCHIVE_PARTS/u);
  assert.match(layout, /export const DSH_ENTRY_PARTS/u);
  assert.match(layout, /export const TRAY_ICON_PARTS/u);
  assert.match(layout, /export const BIN_DIR/u);
  assert.match(layout, /export const ASSETS_DIR/u);
  assert.match(layout, /export const STATUS_PAGE_PARTS/u);
  assert.match(main, /STATUS_PAGE_PARTS/u, 'main.mjs must read the setup page path from layout.mjs');
  assert.match(layout, /export const UPDATE_PAGE_PARTS/u);
  assert.match(main, /updatePage: join\(process\.resourcesPath, \.\.\.UPDATE_PAGE_PARTS\)/u);
  // 屏幕选择器页面与另外两页同一条链：路径取自 layout.mjs，不内联。
  assert.match(layout, /export const DISPLAY_PICKER_PAGE_PARTS/u);
  assert.match(main, /displayPickerPage: join\(process\.resourcesPath, \.\.\.DISPLAY_PICKER_PAGE_PARTS\)/u);
});

test('入口契约：dsh 只经壳的入口启动（载荷 pnpm 由此交给 dsh），入口路径都取自 layout.mjs', async () => {
  const [main, cli, layout] = await Promise.all(['main.mjs', 'embedded-cli.mjs', 'layout.mjs'].map((name) => readFile(join(PKG_ROOT, 'src', name), 'utf8')));
  assert.deepEqual(entryProblems(main, cli, layout), []);
});

test('入口契约反向：绕过壳的入口、内联路径、入口内引用 electron 各自被拒（变异证明）', async () => {
  const [main, cli, layout] = await Promise.all(['main.mjs', 'embedded-cli.mjs', 'layout.mjs'].map((name) => readFile(join(PKG_ROOT, 'src', name), 'utf8')));
  const variants = [
    [main, cli, layout.replace("new URL('./embedded-cli.mjs'", "new URL('./wrong.mjs'"), /must identify the shell child entry/],
    [main.replace('spawn(process.execPath, [EMBEDDED_ENTRY, ', 'spawn(process.execPath, [DSH_ENTRY, '), cli, layout, /must be started through EMBEDDED_ENTRY|\[DSH_ENTRY,/],
    [main.replace('entry: EMBEDDED_ENTRY, env', 'entry: DSH_ENTRY, env'), cli, layout, /must start EMBEDDED_ENTRY/],
    [main.replace(', PRIMARY_RUNTIME_PNPM_PARTS', ''), cli, layout, /must read the resource paths from layout\.mjs/],
    [main, `import { app } from 'electron';\n${cli}`, layout, /must not import electron/],
    [main, cli.replace('{ APP_ARCHIVE_PARTS, DSH_ENTRY_PARTS, PRIMARY_RUNTIME_PNPM_PARTS, primaryRuntimeNodeParts }', '{ APP_ARCHIVE_PARTS, DSH_ENTRY_PARTS, primaryRuntimeNodeParts }'), layout, /must read both entries from layout\.mjs/],
    [main, cli.replace('join(resources, ...PRIMARY_RUNTIME_PNPM_PARTS)', "join(resources, 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs')"), layout, /not be inlined/],
    [main, cli, layout.replace('export const PRIMARY_RUNTIME_PNPM_PARTS', 'export const PACKAGE_MANAGER_PARTS'), /must export PRIMARY_RUNTIME_PNPM_PARTS/],
    [main, cli, layout.replace('export function primaryRuntimeNodeParts', 'export function runtimeNodeParts'), /must export primaryRuntimeNodeParts/],
    [main, cli.replace('join(resources, ...APP_ARCHIVE_PARTS, ...DSH_ENTRY_PARTS)', 'join(resources, ...DSH_ENTRY_PARTS)'), layout, /looked for inside the archive/],
    [main.replace('join(process.resourcesPath, ...APP_ARCHIVE_PARTS, ...DSH_ENTRY_PARTS)', 'join(process.resourcesPath, ...DSH_ENTRY_PARTS)'), cli, layout, /must look for the embedded runtime entry inside the archive/],
    [main.replace('{ APP_ARCHIVE_PARTS, ASSETS_DIR,', '{ ASSETS_DIR,'), cli, layout, /must read the resource paths from layout\.mjs/],
    [main, cli, layout.replace('export const APP_ARCHIVE_PARTS', 'export const ARCHIVE_PARTS'), /must export APP_ARCHIVE_PARTS/],
    [main.replace('join(process.resourcesPath, ...APP_ARCHIVE_PARTS, ...DSH_ENTRY_PARTS)', "join(process.resourcesPath, 'app.asar', ...DSH_ENTRY_PARTS)"), cli, layout, /not be inlined/],
    [main, cli.replace('install = installPhysicalPaths,', ''), layout, /must install the physical path layer/],
    [main, cli.replace('installOfficeEngine = installLazyOfficeEngine,', ''), layout, /must install the lazy Office engine hook/],
    [
      main,
      cli.replace('if (archiveRoot !== null) install({ archiveRoot });', '').replace('const entry = await load(dshEntry);', 'const entry = await load(dshEntry);\n  if (archiveRoot !== null) install({ archiveRoot });'),
      layout,
      /physical path layer must be installed before dsh is loaded/,
    ],
    [
      main,
      cli.replace('installOfficeEngine({ resourcesPath: resolvedResources });', '').replace('const entry = await load(dshEntry);', 'const entry = await load(dshEntry);\n  installOfficeEngine({ resourcesPath: resolvedResources });'),
      layout,
      /lazy Office engine hook must be installed before dsh is loaded/,
    ],
  ];
  for (const [variantMain, variantCli, variantLayout, pattern] of variants) {
    const problems = entryProblems(variantMain, variantCli, variantLayout);
    assert.ok(problems.length > 0, `a mutated source must produce at least one problem (expected ${pattern}): got ${JSON.stringify(problems)}`);
    assert.match(problems.join('\n'), pattern);
  }
});

test('profile 契约：壳独占自己的 profile，不与终端的 web、官方 Desktop 的 desktop 同名；监听自己的固定端口', async () => {
  const main = await readFile(join(PKG_ROOT, 'src', 'main.mjs'), 'utf8');
  assert.deepEqual(profileProblems(main), []);
});

test('端口规则：系统分配、终端默认端口、特权与临时端口范围、非数字各自被拒', () => {
  assert.equal(portProblem('30810'), null);
  assert.equal(portProblem('1024'), null);
  assert.equal(portProblem('32767'), null);
  assert.match(portProblem('0'), /changes origin on every start/u);
  assert.match(portProblem('3080'), /terminal's default/u);
  assert.match(portProblem('80'), /outside 1024–32767/u);
  assert.match(portProblem('32768'), /outside 1024–32767/u);
  assert.match(portProblem('http'), /not a port number/u);
});

test('profile 契约反向：共用 web、占用 desktop、不声明 profile、系统分配端口、终端默认端口、不声明端口、去掉启动参数各自被拒（变异证明）', async () => {
  const main = await readFile(join(PKG_ROOT, 'src', 'main.mjs'), 'utf8');
  const declared = /^const PROFILE = '([^']+)';$/mu.exec(main);
  assert.notEqual(declared, null, 'main.mjs names its profile');
  const port = /^const PORT = '([^']+)';$/mu.exec(main);
  assert.notEqual(port, null, 'main.mjs names its port');
  const variants = [
    [main.replace(declared[0], "const PROFILE = 'web';"), /must own its profile.*"web"/],
    [main.replace(declared[0], "const PROFILE = 'desktop';"), /must own its profile.*"desktop"/],
    [main.replace(declared[0], ''), /must name the profile it owns/],
    [main.replace(port[0], "const PORT = '0';"), /fixed port of its own.*changes origin on every start/],
    [main.replace(port[0], "const PORT = '3080';"), /fixed port of its own.*terminal's default/],
    [main.replace(port[0], ''), /must name the port it listens on/],
    [main.replace("'--host', BIND_HOST, '--port', PORT, '--no-open'", "'--host', BIND_HOST, '--no-open'"), /--host BIND_HOST, --port PORT/],
    [main.replace("['--patch', FOUNDATION_WEB_PATCH]", '[]'), /must use the same launch-only patch/u],
    [main.replaceAll('runtimePatch: FOUNDATION_WEB_PATCH', 'runtimePatch: undefined'), /must use the same launch-only patch/u],
    [main.replace('spawnProfile(requireResolvedEnv())(foundation, onHostLoaded)', 'spawnProfile(requireResolvedEnv())(false, onHostLoaded)'), /must use the same launch-only patch/u],
  ];
  for (const [variant, pattern] of variants) {
    const problems = profileProblems(variant);
    assert.ok(problems.length > 0, 'a mutated source must produce at least one problem');
    assert.match(problems.join('\n'), pattern);
  }
});

test('桌面入口使用随包纯 Node (RUNTIME_NODE) 执行插件凭据 CLI 且不注入 ELECTRON_RUN_AS_NODE', async () => {
  const main = await readFile(join(PKG_ROOT, 'src', 'main.mjs'), 'utf8');
  assert.match(main, /embeddedScriptExec\(\{\s*command:\s*RUNTIME_NODE,\s*profileDir:\s*profileDirectory\(env\),\s*env,\s*electronAsNode:\s*false\s*\}\)/u);
});

test('桌面入口在 node_modules/.modules.yaml 不存在时跳过 pnpmStore 探针并保持同源安装器对比', async () => {
  const main = await readFile(join(PKG_ROOT, 'src', 'main.mjs'), 'utf8');
  assert.match(main, /existsSync\(join\(cwd,\s*'node_modules',\s*'\.modules\.yaml'\)\)\)\s*return null;/u);
  assert.match(main, /installerMatchesBundled:\s*\(path\)\s*=>\s*installerMatchesBundled\(path,\s*BUNDLED_INSTALLER\)/u);
});

test('桌面入口 will-quit 仅在 app.isReady() 后注销全局快捷键且不阻断 telemetry.stop (issue #1252)', async () => {
  const main = await readFile(join(PKG_ROOT, 'src', 'main.mjs'), 'utf8');
  assert.match(
    main,
    /electron\.app\.on\('will-quit',\s*\(\)\s*=>\s*\{[\s\S]*?electron\.app\.isReady\(\)[\s\S]*?try\s*\{[\s\S]*?electron\.globalShortcut\?\.unregisterAll\?\.\(\);[\s\S]*?\}\s*catch[\s\S]*?telemetry\?\.stop\(\);[\s\S]*?\}\);/u,
  );
});
