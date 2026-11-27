/**
 * Installer configuration tests (CORP-DSH-PLAN-026 §4.3-7).
 *
 * Every identity-bearing field of the electron-builder configuration must
 * come from the employee package's app-identity.json truth — and that truth
 * itself must equal the release lane's APP_IDENTITY, so the OS-level app and
 * the plugin brand can never drift apart.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { APP_IDENTITY } from '../scripts/release-delivery.mjs';
import { afterPack, KEEP_MAC_LPROJ, pruneMacLocales } from '../scripts/lib/desktop-after-pack.mjs';
import { ASAR_UNPACK, isPackaged, isUnpacked, payloadFilter, resourcesFilter, summarizeResources } from '../scripts/lib/desktop-payload.mjs';
import { builderConfig, builderEntry, builderLaunch, installerReceiptPath, normalizeVersion, parseArguments, readAppIdentity, resolveTargetArch, stagedInsideAppDir } from '../scripts/build-desktop-installer.mjs';
import { adaptInstallSection, archiveFileCount, checkStockTemplates, countArchiveFiles, countFilesScript, countGuard, directExtractMacro, InstallerLayoutError, installDirectExtraction, parseArchiveFiles, readInstallerReceipt, readStockTemplates, TemplateChangedError, withDirectExtraction, writeInstallerReceipt } from '../scripts/lib/desktop-nsis-direct-extract.mjs';
import { runCountFunction, SimulationError } from './support/nsis-count-simulator.mjs';
import { writeAsar } from './support/asar-fixture.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BRAND_DIR = join(REPO_ROOT, 'docs', 'assets', 'branding', 'cyber-long');
/** The magic number of a 64-bit Mach-O: a native library, to any reader of its first bytes. */
const MACHO = Buffer.from('cffaedfe000000020000000000000000', 'hex');

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-installer-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** electron-builder 自己的库所在的清单，未安装时为 null：它的匹配器与遍历器是规则的另一方证词。 */
function appBuilderPackage() {
  const nested = join(REPO_ROOT, 'services', 'forge-desktop', 'node_modules', 'electron-builder', 'node_modules', 'app-builder-lib', 'package.json');
  const pnpm = join(REPO_ROOT, 'node_modules', '.pnpm', 'app-builder-lib@26.0.12_dmg-builder@26.0.12_electron-builder-squirrel-windows@26.0.12_supports-color@7.2.0', 'node_modules', 'app-builder-lib', 'package.json');
  return existsSync(nested) ? nested : existsSync(pnpm) ? pnpm : null;
}

function identityFile(root, overrides = {}) {
  const path = join(root, 'app-identity.json');
  writeFileSync(path, `${JSON.stringify({ schema: 'heluo-app-identity/1', ...APP_IDENTITY, version: '1.2.3-corp.1', brandManifest: 'test', ...overrides })}\n`);
  return path;
}

test('身份读取：schema 与五元组必填，缺字段即拒', (t) => {
  const root = temp(t);
  assert.equal(readAppIdentity(identityFile(root)).appId, APP_IDENTITY.appId);
  assert.throws(() => readAppIdentity(identityFile(root, { appId: '' })), (error) => error.code === 'IDENTITY_INVALID');
  assert.throws(() => readAppIdentity(identityFile(root, { schema: 'other/1' })), (error) => error.code === 'IDENTITY_INVALID');
});

test('配置逐字段来自身份真源：appId/GUID/productName/可执行名/产物名/卸载展示名', (t) => {
  const root = temp(t);
  const identity = readAppIdentity(identityFile(root));
  const config = builderConfig({ identity, version: '1.2.3', resourcesDir: join(root, 'resources'), iconsDir: join(BRAND_DIR, 'icons'), appDir: join(REPO_ROOT, 'services', 'forge-desktop'), outputDir: join(root, 'dist') });
  assert.equal(config.appId, APP_IDENTITY.appId);
  assert.equal(config.productName, APP_IDENTITY.productName);
  assert.equal(config.executableName, APP_IDENTITY.executableName);
  assert.equal(config.nsis.guid, APP_IDENTITY.upgradeGuid);
  assert.equal(config.nsis.uninstallDisplayName, `${APP_IDENTITY.displayName} \${version}`);
  assert.equal(config.nsis.oneClick, false);
  assert.equal(config.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(config.nsis.perMachine, false);
  assert.equal(config.nsis.deleteAppDataOnUninstall, false);
  assert.equal(config.artifactName, 'heluo-forge-enterprise-${version}-${arch}.${ext}');
  assert.equal(config.nsis.artifactName, 'heluo-forge-enterprise-${version}-setup-${arch}.${ext}');
  assert.equal(config.extraMetadata.version, '1.2.3');
  assert.deepEqual(config.win.target, [{ target: 'nsis', arch: ['x64'] }]);
  assert.equal(config.extraResources.length, 1);
  assert.equal(existsSync(config.win.icon), true, 'the referenced .ico must exist in the brand suite');
  assert.equal(existsSync(config.mac.icon), true, 'the referenced .icns must exist in the brand suite');
});

test('配置反向：换掉身份任一字段，配置随之偏离真源（判据会失败）', (t) => {
  const root = temp(t);
  const real = builderConfig({ identity: readAppIdentity(identityFile(root)), version: '1', resourcesDir: 'r', iconsDir: 'i', appDir: 'a', outputDir: 'o' });
  for (const field of ['appId', 'upgradeGuid', 'productName', 'executableName', 'displayName']) {
    const doctored = builderConfig({ identity: readAppIdentity(identityFile(root, { [field]: 'doctored' })), version: '1', resourcesDir: 'r', iconsDir: 'i', appDir: 'a', outputDir: 'o' });
    const differs = real.appId !== doctored.appId || real.nsis.guid !== doctored.nsis.guid || real.nsis.uninstallDisplayName !== doctored.nsis.uninstallDisplayName || real.productName !== doctored.productName || real.executableName !== doctored.executableName || real.artifactName !== doctored.artifactName;
    assert.equal(differs, true, `tampering ${field} must change the configuration`);
  }
});

test('安装包内容：运行时不读取的文件类型与第三方文档测试不进包，台账钉定的制品、内置运行时、@deepseek-ai 文档与许可原样保留', () => {
  // 规则只认文件类型与目录归属：同一个 .d.ts，在制品目录内留下，在闭包里裁掉。
  assert.equal(isPackaged('dsh/node_modules/@deepseek-ai/dsh/lib/types/bin.d.ts'), true);
  assert.equal(isPackaged('dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/index.d.ts'), false);
  // 反向：被裁的类型换成 .js 就必须留下，否则规则裁掉了整个目录而不只是无用文件。
  for (const excluded of ['core/index.ts', 'api/index.d.cts', 'api/index.d.mts', 'index.js.map', 'prebuilds/win32-x64/conpty.pdb']) {
    assert.equal(isPackaged(`dsh/node_modules/pkg/lib/${excluded}`), false, excluded);
  }
  assert.equal(isPackaged('dsh/node_modules/pkg/lib/index.js'), true);
  // 第三方包（非 @deepseek-ai）里的测试、示例、docs、CHANGELOG 与非许可 markdown 一并裁掉。
  for (const excluded of [
    'dsh/node_modules/openai/README.md',
    'dsh/node_modules/pkg/CHANGELOG.md',
    'dsh/node_modules/pkg/HISTORY.txt',
    'dsh/node_modules/pkg/test/foo.js',
    'dsh/node_modules/pkg/tests/bar.js',
    'dsh/node_modules/pkg/__tests__/baz.js',
    'dsh/node_modules/@scope/pkg/docs/guide.md',
    'dsh/node_modules/@scope/pkg/example/demo.js',
    'dsh/node_modules/@scope/pkg/examples/demo.js',
    'dsh/node_modules/pkg/.github/workflows/ci.yml',
    'dsh/node_modules/pkg/fixtures/sample.json',
    'dsh/node_modules/pkg/src/native.c',
    'dsh/node_modules/pkg/include/native.h',
    'dsh/node_modules/pkg/binding.gyp',
    'dsh/node_modules/pkg/Makefile',
    'dsh/node_modules/pkg/tsconfig.json',
    'dsh/node_modules/pkg/.eslintrc.json',
    'dsh/node_modules/pkg/.DS_Store',
    // 文档扩展名与 CHANGELOG / HISTORY 前缀不分大小写：换一种写法照样裁掉。
    'dsh/node_modules/pkg/README.MD',
    'dsh/node_modules/pkg/notes.MarkDown',
    'dsh/node_modules/pkg/Changelog.rst',
    'dsh/node_modules/pkg/history.txt',
    // 第三方包不论嵌在哪都按第三方过滤：一方包自己嵌的依赖，以及一方包共享后放在作用域 node_modules 下的那一份。
    'dsh/node_modules/@deepseek-ai/node_modules/zod/README.md',
    'dsh/node_modules/@deepseek-ai/node_modules/zod/test/x.js',
    'dsh/node_modules/@deepseek-ai/node_modules/zod/Changelog.rst',
    'dsh/node_modules/@deepseek-ai/dsh-llm/node_modules/dep/docs/guide.md',
    'dsh/node_modules/@deepseek-ai/dsh-llm/node_modules/dep/tsconfig.json',
    // npm 安装后留在闭包根目录的隐藏锁文件：只有 npm 读它，运行时的包操作走的是 pnpm。
    'dsh/node_modules/.package-lock.json',
  ]) {
    assert.equal(isPackaged(excluded), false, excluded);
  }
  // 第三方包的许可证文件与 @deepseek-ai 作用域下的文档/技能文本必须保留；嵌在作用域里的第三方代码本身照常进包。
  for (const kept of [
    'dsh/node_modules/zod/LICENSE.md',
    'dsh/node_modules/pkg/license.txt',
    'dsh/node_modules/pkg/NOTICE',
    'dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js',
    'dsh/node_modules/@deepseek-ai/dsh-llm/README.md',
    'dsh/node_modules/@deepseek-ai/dsh-llm/docs/prompt.md',
    'dsh/node_modules/@deepseek-ai/node_modules/zod/index.js',
    'dsh/node_modules/@deepseek-ai/node_modules/zod/LICENSE.md',
    'dsh/node_modules/@deepseek-ai/dsh-llm/node_modules/dep/index.js',
    'dsh/node_modules/@deepseek-ai/dsh-llm/node_modules/dep/NOTICE',
    // 嵌在谁下面的都算：一方包嵌的一方包，它的技能文本仍是一方包的资源。
    'dsh/node_modules/@deepseek-ai/node_modules/@deepseek-ai/dsh-skill-office/assets/office/SKILL.md',
    'brand/tray.png',
    'brand/status.html',
    'enterprise-assets/employee-manifest.json',
    'enterprise-assets/INSTALL.md',
  ]) {
    assert.equal(isPackaged(kept), true, kept);
  }
  // 内置运行时是暂存后检查过、并按文件数与字节数记入构建记录的那棵树：进包的必须就是它。
  assert.equal(isPackaged('primary-runtime/dependencies/pnpm/dist/node_modules/fdir/dist/index.d.mts'), true);
  assert.equal(isPackaged('primary-runtime/dependencies/python/lib/python3.12/site-packages/numpy/tests.map'), true);
  // 归档之外的资源原样随包：运行时不读的文件类型只在归档里的运行时闭包内被裁掉，放在别处照常交付。
  for (const beside of ['pnpm/dist/node_modules/fdir/dist/index.d.mts', 'primary-runtime-other/lib/index.d.ts', 'brand/app.js.map', 'enterprise-assets/types.d.ts']) {
    assert.equal(isPackaged(beside), true, beside);
  }
  // 名字像许可证不是许可证：类型与映射图运行时永不读取，叫 notice 也一样。
  for (const excluded of ['dsh/node_modules/@deepseek-ai/dsh-spill-policy/lib/types/notice.d.ts', 'dsh/node_modules/@deepseek-ai/dsh-spill-policy/lib/types/notice.js.map', 'dsh/node_modules/pkg/lib/copying.d.ts', 'dsh/node_modules/pkg/LICENSE.ts']) {
    assert.equal(isPackaged(excluded), false, excluded);
  }
  // 许可证文件始终保留，哪怕躺在本该裁掉的 test 或 docs 目录里。
  for (const kept of ['dsh/node_modules/pkg/test/LICENSE', 'dsh/node_modules/@scope/pkg/docs/NOTICE.md', 'dsh/node_modules/pkg/examples/LICENSE.md']) {
    assert.equal(isPackaged(kept), true, kept);
  }

  // 若本机已安装 app-builder-lib，则直接用 electron-builder 自己的匹配器核对三组模式与规则逐项一致。
  const resolvedPkg = appBuilderPackage();
  if (resolvedPkg !== null) {
    const req = createRequire(resolvedPkg);
    const { createFilter } = req('./out/util/filter.js');
    const { Minimatch } = req('minimatch');
    const matcher = (src, patterns) => createFilter(src, patterns.map((pattern) => new Minimatch(pattern, { dot: true })));
    const file = { isDirectory: () => false };
    const directory = { isDirectory: () => true };
    // 归档与归档旁的松散文件：两组模式的源目录都是暂存的资源，路径从那里数起。
    const packed = matcher('/res', payloadFilter());
    const loose = matcher('/res', resourcesFilter());
    // 解包：electron-builder 从应用目录起数路径，暂存的资源位于其中，路径里没有向上回溯的段。
    const unpacked = matcher('/app', ASAR_UNPACK);
    for (const rel of [
      'dsh/node_modules/@deepseek-ai/dsh/lib/types/bin.d.ts',
      'dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/index.d.ts',
      'dsh/node_modules/@deepseek-ai/dsh-llm/README.md',
      'dsh/node_modules/@deepseek-ai/dsh-llm/docs/prompt.md',
      'dsh/node_modules/openai/README.md',
      'dsh/node_modules/zod/LICENSE.md',
      'dsh/node_modules/pkg/license.txt',
      'dsh/node_modules/pkg/NOTICE',
      'dsh/node_modules/pkg/test/foo.js',
      'dsh/node_modules/@scope/pkg/docs/guide.md',
      'dsh/node_modules/pkg/src/native.c',
      'dsh/node_modules/pkg/binding.gyp',
      'dsh/node_modules/pkg/tsconfig.json',
      'dsh/node_modules/pkg/.github/workflows/ci.yml',
      'dsh/node_modules/@scope/pkg/docs/NOTICE.md',
      'dsh/node_modules/pkg/README.MD',
      'dsh/node_modules/pkg/notes.MarkDown',
      'dsh/node_modules/pkg/Changelog.rst',
      'dsh/node_modules/pkg/history.txt',
      'dsh/node_modules/@deepseek-ai/dsh-spill-policy/lib/types/notice.d.ts',
      'dsh/node_modules/@deepseek-ai/dsh-spill-policy/lib/types/notice.js.map',
      'dsh/node_modules/@deepseek-ai/node_modules/zod/README.md',
      'dsh/node_modules/@deepseek-ai/node_modules/zod/index.js',
      'dsh/node_modules/@deepseek-ai/node_modules/zod/LICENSE.md',
      'dsh/node_modules/@deepseek-ai/node_modules/zod/test/x.js',
      'dsh/node_modules/@deepseek-ai/dsh-llm/node_modules/dep/docs/guide.md',
      'dsh/node_modules/@deepseek-ai/dsh-llm/node_modules/dep/index.js',
      'dsh/node_modules/@deepseek-ai/node_modules/@deepseek-ai/dsh-skill-office/assets/office/SKILL.md',
      'dsh/node_modules/.package-lock.json',
      'dsh/package.json',
      'primary-runtime/dependencies/pnpm/dist/node_modules/fdir/dist/index.d.mts',
      'brand/app.js.map',
      'enterprise-assets/types.d.ts',
      'enterprise-assets/INSTALL.md',
      'brand/tray.png',
    ]) {
      const inArchive = rel.startsWith('dsh/');
      assert.equal(packed(`/res/${rel}`, file), inArchive && isPackaged(rel), `archive filter parity for ${rel}`);
      assert.equal(loose(`/res/${rel}`, file), !inArchive, `loose filter parity for ${rel}`);
    }
    for (const rel of [
      'dsh/node_modules/node-addon-system-darwin-arm64/bin/system.node',
      'dsh/node_modules/@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.42.dylib',
      'dsh/node_modules/node-pty/prebuilds/win32-x64/conpty.node',
      'dsh/node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper',
      'dsh/node_modules/@vscode/ripgrep-darwin-arm64/bin/rg',
      'dsh/node_modules/@vscode/ripgrep-win32-x64/bin/rg.exe',
      'dsh/node_modules/@vscode/ripgrep-darwin-arm64/lib/index.js',
      'dsh/node_modules/@deepseek-ai/libreoffice-kit-darwin-arm64/bin/dsoffice',
      'dsh/node_modules/@deepseek-ai/libreoffice-kit-win32-x64/program/types/rdb.xcd',
      'dsh/node_modules/@deepseek-ai/libreoffice-kit/lib/index.js',
      'dsh/node_modules/@deepseek-ai/dsh-experimental-cua-macos/native/bin/darwin-arm64/abc/DSH Computer Use.app/Contents/MacOS/dsh-cua-native',
      'dsh/node_modules/@deepseek-ai/dsh-experimental-cua-macos/lib/index.js',
      'dsh/node_modules/open/xdg-open',
      'dsh/node_modules/open/index.js',
      'dsh/node_modules/x/lib/libfoo.so.1.2.3',
      'dsh/node_modules/x/lib/person.so.js',
      'dsh/node_modules/@deepseek-ai/dsh/lib/bin.js',
      'primary-runtime/dependencies/node/bin/node',
      'brand/tray.png',
    ]) {
      assert.equal(unpacked(`/app/.staged/resources/${rel}`, file), isUnpacked(rel), `unpack pattern parity for ${rel}`);
    }
    // 目录决定会不会被走到：归档里的 node_modules 要走到，归档旁的 dsh 整棵不走到；一方包共享依赖所在的目录也要走到。
    assert.equal(packed('/res/dsh/node_modules', directory), true);
    assert.equal(packed('/res/dsh/node_modules/pkg/node_modules', directory), true);
    assert.equal(packed('/res/dsh/node_modules/@deepseek-ai/node_modules', directory), true);
    assert.equal(packed('/res/dsh/node_modules/@deepseek-ai/node_modules/zod', directory), true);
    assert.equal(packed('/res/primary-runtime', directory), false);
    assert.equal(loose('/res/dsh', directory), false);
    assert.equal(loose('/res/primary-runtime', directory), true);
  }
});

test('安装包内容（真实目录树）：electron-builder 的遍历器对目录也按模式裁决——被裁目录里的许可证照收，同目录的普通文件不收，与规则逐项一致', { skip: appBuilderPackage() === null ? 'electron-builder is not installed' : false }, async (t) => {
  // 逐文件的匹配看不到目录剪枝：遍历器拿同一组模式去问每个目录，被拒绝的目录不会被进入。
  const req = createRequire(appBuilderPackage());
  const { FileMatcher } = req('./out/fileMatcher.js');
  const { AppFileWalker } = req('./out/util/AppFileWalker.js');
  const { walk } = req('builder-util/out/fs');
  const resources = temp(t);
  const planted = [
    'dsh/node_modules/pkg/index.js',
    'dsh/node_modules/pkg/test/foo.js',
    'dsh/node_modules/pkg/test/LICENSE',
    'dsh/node_modules/pkg/docs/guide.md',
    'dsh/node_modules/@scope/pkg/docs/NOTICE.md',
    'dsh/node_modules/pkg/examples/COPYING',
    'dsh/node_modules/pkg/.github/workflows/ci.yml',
    'dsh/node_modules/pkg/fixtures/LICENSE',
    'dsh/node_modules/pkg/README.MD',
    'dsh/node_modules/pkg/Changelog.rst',
    'dsh/node_modules/pkg/history.txt',
    'dsh/node_modules/open/README.md',
    'dsh/node_modules/.package-lock.json',
    'dsh/node_modules/@deepseek-ai/node_modules/zod/index.js',
    'dsh/node_modules/@deepseek-ai/node_modules/zod/README.md',
    'dsh/node_modules/@deepseek-ai/node_modules/zod/LICENSE',
    'dsh/node_modules/@deepseek-ai/node_modules/zod/test/x.js',
    'dsh/node_modules/@deepseek-ai/dsh-llm/node_modules/dep/index.js',
    'dsh/node_modules/@deepseek-ai/dsh-llm/node_modules/dep/README.md',
    'primary-runtime/dependencies/node/bin/node',
  ];
  for (const rel of planted) {
    mkdirSync(dirname(join(resources, rel)), { recursive: true });
    writeFileSync(join(resources, rel), 'x');
  }
  // electron-builder 收集应用文件的方式：过滤器逐文件裁决，遍历器逐目录裁决。
  const matcher = new FileMatcher(resources, resources, (pattern) => pattern, payloadFilter());
  const walker = new AppFileWalker(matcher, { areNodeModulesHandledExternally: false });
  const collected = (await walk(resources, walker.filter, walker)).map((file) => relative(resources, file).split(sep).join('/')).sort();
  assert.deepEqual(collected, planted.filter((rel) => rel.startsWith('dsh/') && isPackaged(rel)).sort());
});

test('解包规则：交给操作系统的才是真实文件——原生库与可执行、按名字指定的程序、原生进程要读的整棵目录', () => {
  const N = 'dsh/node_modules/';
  for (const unpacked of [
    '@deepseek-ai/node-addon-system-darwin-arm64/bin/system.node',
    '@deepseek-ai/node-addon-system-linux-x64/bin/landlock-run',
    '@deepseek-ai/node-addon-system-linux-arm64/bin/landlock-run',
    '@img/sharp-darwin-arm64/lib/sharp-darwin-arm64.node',
    '@img/sharp-libvips-darwin-arm64/lib/libvips-cpp.42.dylib',
    'sherpa-onnx-darwin-arm64/libsherpa-onnx-c-api.dylib',
    'node-pty/prebuilds/darwin-arm64/pty.node',
    'node-pty/prebuilds/win32-x64/conpty.node',
    'node-pty/prebuilds/darwin-arm64/spawn-helper',
    '@vscode/ripgrep-darwin-arm64/bin/rg',
    '@vscode/ripgrep-win32-x64/bin/rg.exe',
    'open/xdg-open',
    '@deepseek-ai/libreoffice-kit-darwin-arm64/bin/dsoffice',
    '@deepseek-ai/libreoffice-kit-win32-x64/program/soffice.bin',
    '@deepseek-ai/dsh-experimental-cua-macos/native/bin/darwin-arm64/abc/DSH Computer Use.app/Contents/Info.plist',
  ]) {
    assert.equal(isUnpacked(N + unpacked), true, unpacked);
  }
  // 反向：只被运行时自己读的留在归档里——JS、技能文本、由 JS 读进内存的 wasm、清单，以及名字相同但不在那个位置的文件。
  for (const packed of [
    '@deepseek-ai/dsh/lib/bin.js',
    '@deepseek-ai/dsh/lib/types/bin.d.ts',
    '@deepseek-ai/libreoffice-kit/lib/index.js',
    '@deepseek-ai/libreoffice-kit-wasm/lib/x.wasm',
    '@deepseek-ai/dsh-experimental-cua-macos/lib/index.js',
    '@deepseek-ai/dsh-experimental-cua-macos/native/manifest.json',
    '@deepseek-ai/dsh-skill-office/assets/office/SKILL.md',
    'open/index.js',
    'nested/deep/xdg-open',
    '@vscode/ripgrep-darwin-arm64/lib/index.js',
    '@other-scope/ripgrep-darwin-arm64/bin/rg',
    '@other-scope/node-addon-system-linux-x64/bin/landlock-run',
    'x/lib/person.so.js',
    'x/lib/is-also.js',
  ]) {
    assert.equal(isUnpacked(N + packed), false, packed);
  }
  // 归档之外的资源本来就是真实文件，不在这条规则的话下。
  assert.equal(isUnpacked('primary-runtime/dependencies/node/bin/node'), false);
  assert.equal(isUnpacked('brand/tray.png'), false);
});

test('打包配置：内嵌运行时整棵进归档，其余资源原样随包，解包清单是规则的那一份；maximum 压缩、关闭差分包、afterPack 钩子与中英文语言包', (t) => {
  const root = temp(t);
  const resourcesDir = join(root, 'resources');
  const config = builderConfig({ identity: readAppIdentity(identityFile(root)), version: '1.2.3', resourcesDir, iconsDir: join(BRAND_DIR, 'icons'), appDir: join(REPO_ROOT, 'services', 'forge-desktop'), outputDir: join(root, 'dist') });
  // 壳自己的代码，加上暂存资源里的 `dsh/` 一棵：归档里只有这两样。
  assert.deepEqual(config.files.slice(0, -1), ['src/**/*', 'package.json', 'runtime-lock.json']);
  assert.deepEqual(config.files.at(-1), { from: resolve(resourcesDir), to: '.', filter: payloadFilter() });
  // 顺序就是规则：第三方开发用件先排除，许可证重新纳入，运行时不读的类型与映射图随后排除，制品目录原样保留，整棵解包的目录最后让出。
  const filter = payloadFilter();
  const verbatim = filter.indexOf('dsh/node_modules/@deepseek-ai/dsh/**');
  assert.deepEqual(filter.slice(verbatim), [
    'dsh/node_modules/@deepseek-ai/dsh/**',
    '!dsh/node_modules/@deepseek-ai/libreoffice-kit-{darwin,win32,linux}-*/{,/**}',
    '!dsh/node_modules/@deepseek-ai/dsh-experimental-cua-macos/native/bin/{,/**}',
  ]);
  assert.ok(filter.indexOf('dsh/node_modules/**/[Nn][Oo][Tt][Ii][Cc][Ee]*') < filter.indexOf('!dsh/**/*.ts'), 'license files are re-included before types are excluded');
  assert.equal(config.asar, true);
  // 归档旁：同一份暂存资源去掉 `dsh/`——内置运行时、品牌与员工包原样随包。
  assert.deepEqual(config.extraResources, [{ from: resolve(resourcesDir), to: '.', filter: resourcesFilter() }]);
  assert.deepEqual(resourcesFilter(), ['**/*', '!dsh{,/**}']);
  // 解包清单与 `isUnpacked` 是同一条规则的两种说法，一致性由上面的对照用例守住。
  assert.deepEqual(config.asarUnpack, ASAR_UNPACK);
  assert.equal(new Set(ASAR_UNPACK).size, ASAR_UNPACK.length);
  assert.equal(config.compression, 'maximum');
  assert.equal(config.dmg.writeUpdateInfo, false);
  assert.equal(existsSync(config.afterPack), true, 'afterPack hook script must exist');
  // 本应用不建自动更新 feed，差分形式的归档比 solid 归档大三分之一。
  assert.equal(config.nsis.differentialPackage, false);
  // 两种拼写各对应一种平台的语言文件名：macOS 用 en / zh_CN / zh_TW，Windows 与 Linux 用 en-US / zh-CN / zh-TW，无重复项。
  assert.deepEqual(config.electronLanguages, ['en', 'en-US', 'zh-CN', 'zh-TW', 'zh_CN', 'zh_TW']);
  assert.equal(new Set(config.electronLanguages).size, config.electronLanguages.length);
  assert.equal(config.nsis.deleteAppDataOnUninstall, false);
});

test('目标与架构矩阵：macOS 只产压缩 dmg，x64 与麒麟 linux arm64/x64 各自对齐并拒绝不支持的组合', (t) => {
  const root = temp(t);
  const identity = readAppIdentity(identityFile(root));
  const common = { identity, version: '1.2.3', resourcesDir: join(root, 'resources'), iconsDir: join(BRAND_DIR, 'icons'), appDir: join(REPO_ROOT, 'services', 'forge-desktop'), outputDir: join(root, 'dist') };
  const macX64 = builderConfig({ ...common, target: 'mac', arch: 'x64' });
  assert.deepEqual(macX64.mac.target, [{ target: 'dmg', arch: ['x64'] }]);
  const linuxArm = builderConfig({ ...common, target: 'linux', arch: 'arm64' });
  assert.deepEqual(linuxArm.linux.target, [{ target: 'deb', arch: ['arm64'] }]);
  assert.equal(linuxArm.linux.icon.endsWith('app-icon-512.png'), true);
  assert.equal(linuxArm.linux.maintainer.includes('@'), true);
  const desktopPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'services', 'forge-desktop', 'package.json'), 'utf8'));
  assert.match(desktopPkg.homepage, /^https:\/\//);
  assert.equal(resolveTargetArch('linux'), 'x64');
  assert.equal(resolveTargetArch('win'), 'x64');
  assert.throws(() => resolveTargetArch('win', 'arm64'), (error) => error.code === 'BAD_ARGUMENT');
  assert.throws(() => resolveTargetArch('linux', 'universal'), (error) => error.code === 'BAD_ARGUMENT');
});

/** A packed app as afterPack finds it: staged resources inside the app directory, and the archive with its unpacked tree. */
function packedApp(t, electronPlatformName) {
  const root = temp(t);
  const resourcesDir = join(root, 'app', '.staged', 'resources');
  const appOutDir = join(root, electronPlatformName === 'darwin' ? 'mac-arm64' : 'win-unpacked');
  const appBundle = join(appOutDir, 'Heluo Forge Enterprise.app');
  const resources = electronPlatformName === 'darwin' ? join(appBundle, 'Contents', 'Resources') : join(appOutDir, 'resources');
  const staged = (rel, content) => {
    mkdirSync(dirname(join(resourcesDir, rel)), { recursive: true });
    writeFileSync(join(resourcesDir, rel), content);
  };
  const MODULE = 'dsh/node_modules/@deepseek-ai/dsh/lib/bin.js';
  const NATIVE = 'dsh/node_modules/node-pty/prebuilds/darwin-arm64/pty.node';
  staged(MODULE, 'entry');
  staged(NATIVE, MACHO);
  const archivePath = join(resources, 'app.asar');
  const entries = [
    { path: 'src/main.mjs', content: 'the shell' },
    { path: MODULE, content: 'entry' },
    { path: NATIVE, content: MACHO, unpacked: true },
  ];
  writeAsar(archivePath, entries);
  const context = { electronPlatformName, appOutDir, packager: { appInfo: { productFilename: 'Heluo Forge Enterprise' }, config: { extraResources: [{ from: resourcesDir, to: '.', filter: [] }] } } };
  return { appBundle, appOutDir, archivePath, context, entries, resourcesDir };
}

test('afterPack：每个平台先核对归档里的运行时与暂存逐字节一致；macOS 另清理 Electron Framework 内多余 .lproj', async (t) => {
  const windows = packedApp(t, 'win32');
  const archive = { files: 2, packed: 1, unpacked: 1, links: 0, trimmedManifests: 0, bytes: 'entry'.length, archiveBytes: statSync(windows.archivePath).size };
  assert.deepEqual(await afterPack(windows.context), { archive }, 'a Windows build is verified the same way');
  assert.equal(existsSync(join(windows.archivePath, '..', 'app.asar.unpacked', 'dsh', 'node_modules', 'node-pty', 'prebuilds', 'darwin-arm64', 'pty.node')), true);

  const mac = packedApp(t, 'darwin');
  const frameworkRes = join(mac.appBundle, 'Contents', 'Frameworks', 'Electron Framework.framework', 'Versions', 'A', 'Resources');
  const appRes = join(mac.appBundle, 'Contents', 'Resources');
  for (const locale of [...KEEP_MAC_LPROJ, 'fr.lproj', 'de.lproj', 'ja.lproj']) {
    mkdirSync(join(frameworkRes, locale), { recursive: true });
    writeFileSync(join(frameworkRes, locale, 'locale.pak'), 'data');
  }
  mkdirSync(join(appRes, 'es.lproj'), { recursive: true });
  writeFileSync(join(appRes, 'es.lproj', 'InfoPlist.strings'), 'es');
  writeFileSync(join(frameworkRes, 'icudtl.dat'), 'icu');

  const summary = await afterPack(mac.context);
  assert.deepEqual(summary.archive, archive);
  assert.equal(summary.removedDirs, 4);
  assert.equal(summary.removedFiles, 4);
  for (const kept of KEEP_MAC_LPROJ) assert.equal(existsSync(join(frameworkRes, kept)), true, `${kept} kept`);
  for (const gone of ['fr.lproj', 'de.lproj', 'ja.lproj']) assert.equal(existsSync(join(frameworkRes, gone)), false, `${gone} removed`);
  assert.equal(existsSync(join(appRes, 'es.lproj')), false);
  assert.equal(existsSync(join(frameworkRes, 'icudtl.dat')), true, 'non-lproj framework resource preserved');
  assert.equal(pruneMacLocales(join(mac.appOutDir, 'missing.app')).removedDirs, 0);
});

test('afterPack 反向：归档与暂存不一致、或无从对照时，任何平台的构建都失败', async (t) => {
  for (const electronPlatformName of ['win32', 'darwin']) {
    const app = packedApp(t, electronPlatformName);
    // One byte of the packed runtime is not what was staged.
    writeAsar(app.archivePath, app.entries.map((entry) => (entry.path.endsWith('bin.js') ? { ...entry, content: 'tampered' } : entry)));
    await assert.rejects(afterPack(app.context), (error) => error.code === 'ARCHIVE_MISMATCH' && /bytes differ/u.test(error.message), electronPlatformName);
    // The native library left inside the archive.
    writeAsar(app.archivePath, app.entries.map((entry) => ({ ...entry, unpacked: false })));
    await assert.rejects(afterPack(app.context), (error) => error.code === 'NATIVE_PACKED', electronPlatformName);
    // Nothing staged to compare against is not a pass.
    writeAsar(app.archivePath, app.entries);
    await assert.rejects(afterPack({ ...app.context, packager: { appInfo: { productFilename: 'Heluo Forge Enterprise' } } }), (error) => error.code === 'ARCHIVE_UNVERIFIED', electronPlatformName);
  }
});

test('体积摘要：逐文件分类，数字取自真实文件；进安装器后只有归档之外的与解包的才是真实文件', (t) => {
  const root = temp(t);
  const resources = join(root, 'resources');
  const write = (rel, bytes) => {
    mkdirSync(dirname(join(resources, rel)), { recursive: true });
    writeFileSync(join(resources, rel), Buffer.alloc(bytes));
  };
  write('dsh/node_modules/@deepseek-ai/dsh/lib/bin.js', 30);
  write('dsh/node_modules/@deepseek-ai/dsh/lib/types/bin.d.ts', 40);
  write('dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js', 50);
  write('dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js.map', 60);
  write('dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/index.d.ts', 70);
  write('dsh/node_modules/node-pty/prebuilds/darwin-arm64/pty.node', 90);
  write('brand/tray.png', 80);
  // 员工包里的 source map 在归档之外：原样随包，记入磁盘上的那一份，不算已裁剪。
  write('enterprise-assets/employee/app.js.map', 100);
  const summary = summarizeResources(resources);
  assert.deepEqual(summary, {
    files: 8,
    bytes: 520,
    excluded: { files: 2, bytes: 130 },
    archive: { files: 3, bytes: 120 },
    onDisk: { files: 3, bytes: 270 },
  });
  // 归档里的与磁盘上的加起来，就是进包的那些。
  assert.equal(summary.archive.files + summary.onDisk.files, summary.files - summary.excluded.files);
  assert.equal(summary.archive.bytes + summary.onDisk.bytes, summary.bytes - summary.excluded.bytes);
});

test('暂存的资源必须位于应用目录之内：electron-builder 从应用目录起数路径，目录之外、或经链接指向别处的树都被拒', (t) => {
  const root = temp(t);
  const appDir = join(root, 'services', 'forge-desktop');
  const inside = join(appDir, '.staged', 'resources');
  mkdirSync(inside, { recursive: true });
  // Both come back as where they really are, and go to electron-builder that way.
  assert.deepEqual(stagedInsideAppDir(appDir, inside), { appDir: realpathSync(appDir), resourcesDir: realpathSync(inside) });
  // An app directory reached through a link is followed: what counts is where things are.
  const link = join(root, 'link-to-app');
  symlinkSync(appDir, link, 'dir');
  assert.deepEqual(stagedInsideAppDir(link, join(link, '.staged', 'resources')), { appDir: realpathSync(appDir), resourcesDir: realpathSync(inside) });

  const outside = join(root, 'elsewhere', 'resources');
  mkdirSync(outside, { recursive: true });
  const refused = (error) => error.code === 'RESOURCES_OUTSIDE_APP_DIR' && /inside the app directory/u.test(error.message);
  assert.throws(() => stagedInsideAppDir(appDir, outside), refused);
  // Inside by name only: a link under the app directory that leads somewhere else.
  const throughLink = join(appDir, '.staged', 'linked');
  symlinkSync(outside, throughLink, 'dir');
  assert.throws(() => stagedInsideAppDir(appDir, throughLink), refused);
  // A sibling whose name merely starts the same.
  const sibling = join(root, 'services', 'forge-desktop-other');
  mkdirSync(join(sibling, 'resources'), { recursive: true });
  assert.throws(() => stagedInsideAppDir(appDir, join(sibling, 'resources')), refused);
});

test('图标与品牌 manifest 账本一致；参数解析限定目标', () => {
  const manifest = JSON.parse(readFileSync(join(BRAND_DIR, 'manifest.json'), 'utf8'));
  const byName = new Map(manifest.assets.map((asset) => [asset.path, asset]));
  for (const rel of ['icons/app-icon.ico', 'icons/app-icon.icns']) {
    const entry = byName.get(rel);
    const bytes = readFileSync(join(BRAND_DIR, rel));
    assert.equal(bytes.length, entry.bytes, rel);
  }
  assert.deepEqual(parseArguments(['--identity', 'i', '--resources', 'r', '--version', 'v', '--output', 'o']), {
    identity: 'i',
    resources: 'r',
    version: 'v',
    output: 'o',
    appDir: undefined,
    brandDir: undefined,
    target: 'dir',
    arch: 'arm64',
    configOnly: false,
    json: false,
  });
  assert.equal(parseArguments(['--identity', 'i', '--resources', 'r', '--version', 'v', '--output', 'o', '--target', 'win']).arch, 'x64');
  assert.equal(parseArguments(['--identity', 'i', '--resources', 'r', '--version', 'v', '--output', 'o', '--target', 'mac', '--arch', 'x64']).arch, 'x64');
  assert.equal(parseArguments(['--identity', 'i', '--resources', 'r', '--version', 'v', '--output', 'o', '--target', 'linux', '--arch', 'arm64']).arch, 'arm64');
  assert.throws(() => parseArguments(['--identity', 'i', '--resources', 'r', '--version', 'v', '--output', 'o', '--target', 'win', '--arch', 'arm64']), (error) => error.code === 'BAD_ARGUMENT');
  assert.throws(() => parseArguments(['--identity', 'i', '--resources', 'r', '--version', 'v', '--output', 'o', '--target', 'zip']), (error) => error.code === 'BAD_ARGUMENT');
  assert.throws(() => parseArguments(['--identity', 'i']), (error) => error.code === 'BAD_ARGUMENT');
});

test('版本号接受 tag 形式：前导 v 统一去掉，其余一律拒绝', () => {
  // 发布 lane 交来的是 tag 本身；NSIS 从应用版本推导 Windows 数字版本，带 v 会被拒
  // （"Invalid major number"），而 macOS 的 dir 目标从不检查——两端必须走同一处规范化。
  assert.equal(normalizeVersion('v1.2.3'), '1.2.3');
  assert.equal(normalizeVersion('1.2.3'), '1.2.3');
  assert.equal(normalizeVersion('v0.1.10'), '0.1.10');
  assert.equal(normalizeVersion('v1.2.3-rc.1'), '1.2.3-rc.1');
  for (const bad of ['v1.2', '1.2', 'v1.2.3+build', 'vv1.2.3', 'main', '', undefined]) {
    assert.throws(() => normalizeVersion(bad), (error) => error.code === 'BAD_ARGUMENT', `${bad} must be refused`);
  }
});

test('构建器入口取自包自身声明的 bin：任何平台都由当前 Node 直接执行，不经 .cmd 或 sh 垫片', (t) => {
  const root = temp(t);
  const builderDir = join(root, 'node_modules', 'electron-builder');
  // 未安装：目录、清单、bin 字段、入口文件任一缺失都报 null，由调用方给出 BUILDER_MISSING。
  assert.equal(builderEntry(builderDir), null, 'no package at all');
  mkdirSync(builderDir, { recursive: true });
  assert.equal(builderEntry(builderDir), null, 'no manifest');
  writeFileSync(join(builderDir, 'package.json'), 'not json');
  assert.equal(builderEntry(builderDir), null, 'unreadable manifest');
  writeFileSync(join(builderDir, 'package.json'), JSON.stringify({ name: 'electron-builder', version: '0.0.0' }));
  assert.equal(builderEntry(builderDir), null, 'no bin declared');
  writeFileSync(join(builderDir, 'package.json'), JSON.stringify({ name: 'electron-builder', bin: { 'electron-builder': './cli.js' } }));
  assert.equal(builderEntry(builderDir), null, 'declared entry file is missing');
  writeFileSync(join(builderDir, 'cli.js'), '#!/usr/bin/env node\n');
  assert.equal(builderEntry(builderDir), join(builderDir, 'cli.js'), 'object bin form resolves the declared entry');
  writeFileSync(join(builderDir, 'package.json'), JSON.stringify({ name: 'electron-builder', bin: './cli.js' }));
  assert.equal(builderEntry(builderDir), join(builderDir, 'cli.js'), 'string bin form resolves too');

  // 真实安装布局：pnpm 把包链到 app 的 node_modules 下，入口仍是包内相对路径。
  const installed = join(REPO_ROOT, 'services', 'forge-desktop', 'node_modules', 'electron-builder');
  if (existsSync(join(installed, 'package.json'))) {
    assert.equal(existsSync(builderEntry(installed) ?? ''), true);
  }
});

/** The stock NSIS templates, reduced to the lines the redirected extraction is anchored to. */
function stockTemplates() {
  return {
    section: ['!include installer.nsh', '', 'InitPluginsDir', '', 'Section "install" INSTALL_SECTION_ID', '  SetOutPath $INSTDIR', '  !insertmacro installApplicationFiles', 'SectionEnd', ''].join('\n'),
    helpers: ['!include "extractAppPackage.nsh"', '!macro installApplicationFiles', '  !insertmacro extractEmbeddedAppPackage', '!macroend', ''].join('\n'),
    extract: ['!macro decompress', '  !insertmacro extractUsing7za "$PLUGINSDIR\\app-$packageArch.7z"', '!macroend', '!macro extractUsing7za FILE', '  Nsis7z::Extract "${FILE}"', '!macroend', ''].join('\n'),
    installer: ['!ifndef BUILD_UNINSTALLER', '    !include "installSection.nsh"', '!endif', ''].join('\n'),
  };
}

/** The stock templates as files under a temp directory, as electron-builder ships them: `installer.nsi` with CRLF line endings. */
function stockTemplateDir(t, stock = stockTemplates()) {
  const dir = join(temp(t), 'templates', 'nsis');
  for (const [name, text] of [['installer.nsi', stock.installer.replaceAll('\n', '\r\n')], ['installSection.nsh', stock.section], ['include/installer.nsh', stock.helpers], ['include/extractAppPackage.nsh', stock.extract]]) {
    mkdirSync(dirname(join(dir, ...name.split('/'))), { recursive: true });
    writeFileSync(join(dir, ...name.split('/')), text);
  }
  return dir;
}

test('安装器直接解到安装目录：覆盖宏落在定义它的 include 之后、展开它的调用之前，宏里只剩一次解压（正反向）', () => {
  const macro = directExtractMacro();
  assert.equal(macro.includes('Nsis7z::Extract "${FILE}"'), true, 'the package is extracted, by the plugin the stock macro uses');
  assert.equal(macro.includes('SetOutPath "$INSTDIR"'), true, 'into the installation directory');
  for (const gone of ['7z-out', 'CopyFiles', 'RMDir']) assert.equal(macro.includes(gone), false, `${gone} is the stock way: extract beside, then copy`);
  assert.equal(macro.trimEnd().endsWith('!macroend'), true);
  // The plugin reports nothing: it pushes no result and sets no error flag, so nothing is read off the stack. A Pop would take an
  // unrelated value. The error flag is read as the stock macro reads it, and the outcome is what tells.
  assert.equal(macro.includes('  Nsis7z::Extract "${FILE}"' + '\n  Pop'), false, 'nothing is popped right after the plugin call: the count is taken off the stack later, after the call that counts');
  assert.equal(macro.includes('ClearErrors'), true, 'the error flag is cleared before the call');
  assert.equal(macro.includes('${if} ${Errors}'), true, 'and read after it');
  assert.equal(macro.includes('${ifnot} ${FileExists} "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"'), true, 'the application has to be on disk afterwards');
  assert.equal(macro.includes('${FileExists} "$INSTDIR\\resources\\app.asar"'), true, 'and so has the archive its code lives in');
  // And all of it: the files on disk are counted and compared from below with the package's file count, a constant of the script.
  assert.equal(macro.includes('Call heluoCountFiles'), true, 'the installation directory is counted');
  assert.equal(macro.includes('${if} $R0 < ${HELUO_ARCHIVE_FILES}'), true, 'from below against the package, never for equality: whatever else lies in the directory can only add to the count');
  assert.equal(macro.includes('Push "\\\\?\\$INSTDIR"'), true, 'through the long-path prefix');

  const adapted = adaptInstallSection(stockTemplates().section).split('\n');
  assert.equal(adapted[0], '!include installer.nsh', 'the include that defines the stock macro stays first');
  const macroLines = macro.split('\n');
  assert.deepEqual(adapted.slice(1, 1 + macroLines.length), macroLines, 'the override follows it at once');
  // The file count has to be defined by the time the macro is compiled: NSIS takes one that is not for an empty one and only warns.
  const guard = countGuard();
  assert.deepEqual(macroLines.slice(0, guard.length), guard, 'the override starts by refusing to compile without the count');
  assert.equal(guard.at(-1), '!endif');
  assert.equal(guard.some((line) => line.includes('!error') && line.includes('HELUO_ARCHIVE_FILES')), true, 'it is an error, not a warning, that names the count');
  assert.equal(adapted.filter((line) => line === '  !insertmacro installApplicationFiles').length, 1, 'the section still installs the application files, once');
  assert.ok(adapted.indexOf('!macroundef extractUsing7za') < adapted.indexOf('  !insertmacro installApplicationFiles'), 'and the override precedes that call');

  // Reverse: a section that does not include the helpers where it did, or includes them twice, is not the section this change is anchored to.
  const templateChanged = (text) => (error) => error instanceof TemplateChangedError && error.code === 'TEMPLATE_CHANGED' && error.message.includes(text);
  assert.throws(() => adaptInstallSection('InitPluginsDir\n'), templateChanged('installSection.nsh'));
  assert.throws(() => adaptInstallSection('!include installer.nsh\n!include installer.nsh\n'), templateChanged('found 2'));
});

test('失效保护：模板里的每一处锚点缺失或重复都点名是哪个文件；读模板时 CRLF 按 LF 对待（变异证明）', (t) => {
  checkStockTemplates(stockTemplates());
  const anchors = [
    ['section', '!include installer.nsh\n'],
    ['section', '!insertmacro installApplicationFiles'],
    ['helpers', '!include "extractAppPackage.nsh"'],
    ['helpers', '!insertmacro extractEmbeddedAppPackage'],
    ['extract', '!macro extractUsing7za FILE'],
    ['extract', '!insertmacro extractUsing7za "$PLUGINSDIR\\app-$packageArch.7z"'],
    ['installer', '!include "installSection.nsh"'],
  ];
  const names = { section: 'installSection.nsh', helpers: 'include/installer.nsh', extract: 'include/extractAppPackage.nsh', installer: 'installer.nsi' };
  for (const [file, anchor] of anchors) {
    for (const [how, text] of [['missing', (stock) => stock[file].replace(anchor, '')], ['repeated', (stock) => stock[file].replace(anchor, anchor + anchor)]]) {
      const stock = stockTemplates();
      stock[file] = text(stock);
      assert.throws(() => checkStockTemplates(stock), (error) => error instanceof TemplateChangedError && error.message.includes(names[file]), `${names[file]}: ${how} ${JSON.stringify(anchor)}`);
    }
  }
  const read = readStockTemplates(stockTemplateDir(t));
  assert.equal(read.installer.includes('\r'), false, 'CRLF is read as LF');
  assert.deepEqual(read, stockTemplates());
});

test('脚本改写：只把安装脚本的 section include 换成副本的绝对路径，副本落盘，路径里的美元符号原样写入；脚本里没有锚点时即停且不落盘（正反向）', (t) => {
  const templates = stockTemplateDir(t);
  const directory = join(temp(t), 'adapted');
  const script = withDirectExtraction(stockTemplates().installer, { templates, directory, archiveFiles: 5850 });
  const copy = join(directory, 'installSection.nsh');
  assert.equal(script.includes(`!include "${copy}"`), true, 'the installer includes the copy');
  assert.equal(script.includes('!include "installSection.nsh"'), false, 'and no longer the stock section');
  assert.equal(script.includes('!ifndef BUILD_UNINSTALLER'), true, 'everything else of the script is as it was');
  assert.equal(readFileSync(copy, 'utf8'), adaptInstallSection(stockTemplates().section), 'the copy is the stock section with the override');
  // The package's file count is a constant before the section that compares against it; the function that counts is defined at the end.
  assert.equal(script.startsWith('!define HELUO_ARCHIVE_FILES 5850\n'), true, 'the count is defined first');
  assert.ok(script.indexOf('!define HELUO_ARCHIVE_FILES 5850') < script.indexOf(`!include "${copy}"`), 'before the section that reads it');
  const counter = join(directory, 'count-files.nsh');
  assert.equal(script.endsWith(`!ifndef BUILD_UNINSTALLER\n!include "${counter}"\n!endif\n`), true, 'the function is included at the end, for the installer only');
  assert.equal(readFileSync(counter, 'utf8'), countFilesScript(), 'as this module writes it');

  // The path reaches the script as it is: a directory whose name carries what `String.replace` reads as a
  // replacement marker (`$&`, `$$`, `` $` ``, `$'`) must arrive unchanged, in both of the includes.
  const marked = join(temp(t), "out $& $$ $` $' end");
  const markedScript = withDirectExtraction(stockTemplates().installer, { templates, directory: marked, archiveFiles: 5850 });
  assert.equal(markedScript.includes(`!include "${join(marked, 'installSection.nsh')}"`), true, 'the section include carries the directory as it is');
  assert.equal(markedScript.endsWith(`!ifndef BUILD_UNINSTALLER\n!include "${join(marked, 'count-files.nsh')}"\n!endif\n`), true, 'and so does the include of the function');
  assert.equal(existsSync(join(marked, 'installSection.nsh')), true, 'the copy is where the script looks for it');

  const untouched = join(temp(t), 'untouched');
  assert.throws(() => withDirectExtraction('Name "no installer here"', { templates, directory: untouched, archiveFiles: 5850 }), (error) => error instanceof TemplateChangedError && error.message.includes('the NSIS script'));
  assert.equal(existsSync(untouched), false, 'a script not recognized writes nothing');

  // Reverse: without a count to compare against there is no check, so nothing is written.
  for (const archiveFiles of [undefined, 0, -1, 1.5, '5850']) {
    assert.throws(() => withDirectExtraction(stockTemplates().installer, { templates, directory: untouched, archiveFiles }), (error) => error instanceof InstallerLayoutError && error.code === 'INSTALLER_LAYOUT', String(archiveFiles));
  }
  assert.equal(existsSync(untouched), false, 'a count that is not a positive integer writes nothing');
});

test('启动方式：只有 Windows 目标预加载改写模块、钉住 BCJ 过滤器并指定回执路径，其他目标原样启动，传入的环境不被修改', () => {
  const environment = { PATH: '/usr/bin' };
  assert.deepEqual(builderLaunch('win', '/out', environment, '/preload.mjs'), {
    env: { PATH: '/usr/bin', ELECTRON_BUILDER_7Z_FILTER: 'BCJ', HELUO_NSIS_DIRECT_EXTRACT: installerReceiptPath('/out') },
    preload: ['--import', pathToFileURL('/preload.mjs').href],
  });
  assert.equal(installerReceiptPath('/out'), '/out/installer-direct-extract.json');
  assert.deepEqual(environment, { PATH: '/usr/bin' }, 'the environment it starts from is not modified');
  for (const target of ['dir', 'mac', 'linux']) {
    const launch = builderLaunch(target, '/out', environment, '/preload.mjs');
    assert.equal(launch.env, environment, `${target} keeps the environment as it is`);
    assert.deepEqual(launch.preload, [], `${target} is started without the preload`);
  }
});

test('回执：只有写着直接解压的回执才算数，缺失、读不出或内容不符都返回 null（反向）', (t) => {
  const path = join(temp(t), 'out', 'installer-direct-extract.json');
  assert.equal(readInstallerReceipt(path), null, 'no receipt yet');
  writeInstallerReceipt(path, { archiveFiles: 5850 });
  assert.equal(readInstallerReceipt(path)?.extraction, 'direct');
  assert.equal(readInstallerReceipt(path)?.archiveFiles, 5850, 'the receipt says what the installed directory is compared with');
  for (const text of ['{ not json', '{}', JSON.stringify({ schema: 'other', extraction: 'direct' }), JSON.stringify({ schema: 'heluo-nsis-direct-extract/1', extraction: 'temp-then-copy' })]) {
    writeFileSync(path, text);
    assert.equal(readInstallerReceipt(path), null, text);
  }
});

test('钉住的 electron-builder：真实的 NSIS 模板带着全部锚点，真实的安装脚本经改写指向副本；模板换一种写法即停', { skip: appBuilderPackage() === null ? 'electron-builder is not installed' : false }, (t) => {
  const templates = join(dirname(appBuilderPackage()), 'templates', 'nsis');
  const stock = readStockTemplates(templates);
  checkStockTemplates(stock);
  const directory = join(temp(t), 'adapted');
  const script = withDirectExtraction(stock.installer, { templates, directory, archiveFiles: 5850 });
  assert.equal(script.includes(`!include "${join(directory, 'installSection.nsh')}"`), true);
  assert.equal(readFileSync(join(directory, 'installSection.nsh'), 'utf8'), adaptInstallSection(stock.section));

  // The pinned templates written another way: the anchor is no longer there.
  const quoted = readStockTemplates(templates);
  quoted.section = quoted.section.replace('!include installer.nsh\n', '!include "installer.nsh"\n');
  assert.throws(() => checkStockTemplates(quoted), (error) => error instanceof TemplateChangedError && error.message.includes('installSection.nsh'));
});

/** Takes the preload off a real prototype again when the test ends, so that the next test starts from electron-builder's own methods. Call it before the preload goes on. */
function restorePrototype(t, NsisTarget) {
  const originals = { computeFinalScript: NsisTarget.prototype.computeFinalScript, buildAppPackage: NsisTarget.prototype.buildAppPackage };
  t.after(() => {
    NsisTarget.prototype.computeFinalScript = originals.computeFinalScript;
    NsisTarget.prototype.buildAppPackage = originals.buildAppPackage;
    delete NsisTarget.prototype[Symbol.for('heluo.forge.desktop.nsisDirectExtract')];
  });
}

test('预加载在真实的 electron-builder 上装得上：脚本组装与打包各包一层，装两次仍是同一层（未安装时跳过）', { skip: appBuilderPackage() === null ? 'electron-builder is not installed' : false }, (t) => {
  const entry = builderEntry(join(REPO_ROOT, 'services', 'forge-desktop', 'node_modules', 'electron-builder'));
  assert.equal(typeof entry, 'string', 'electron-builder declares its CLI');
  const receipt = join(temp(t), 'receipt.json');
  const require = createRequire(realpathSync(entry));
  require('app-builder-lib');
  const { NsisTarget } = require('app-builder-lib/out/targets/nsis/NsisTarget.js');
  restorePrototype(t, NsisTarget);
  const own = { computeFinalScript: NsisTarget.prototype.computeFinalScript, buildAppPackage: NsisTarget.prototype.buildAppPackage };
  const wrapper = installDirectExtraction({ builderEntry: entry, receipt });
  assert.equal(NsisTarget.prototype.computeFinalScript, wrapper, 'the method electron-builder calls to assemble the script is the wrapper');
  const packer = NsisTarget.prototype.buildAppPackage;
  assert.notEqual(packer, own.buildAppPackage, 'the packer is wrapped too: it is where the archive the installer embeds is learned');
  assert.equal(installDirectExtraction({ builderEntry: entry, receipt }), wrapper, 'a second load wraps nothing more');
  assert.equal(NsisTarget.prototype.buildAppPackage, packer, 'and the packer is not wrapped a second time either');
  assert.equal(existsSync(receipt), false, 'the receipt says a script was redirected: none was assembled here');
});

test('交给安装脚本的常数取自安装器内嵌的那个归档，不取自应用目录：留在归档外、解压之后才写的文件不算进去（真实原型上打包与组装换成桩，归档由 electron-builder 的 7-Zip 按它的排除规则打出；正反向）', { skip: appBuilderPackage() === null ? 'electron-builder is not installed' : false }, async (t) => {
  const entry = builderEntry(join(REPO_ROOT, 'services', 'forge-desktop', 'node_modules', 'electron-builder'));
  const require = createRequire(realpathSync(entry));
  require('app-builder-lib');
  const { NsisTarget } = require('app-builder-lib/out/targets/nsis/NsisTarget.js');
  const templates = join(dirname(require.resolve('app-builder-lib/package.json')), 'templates', 'nsis');
  const sevenZip = await require('builder-util').getPath7za();
  restorePrototype(t, NsisTarget);

  // An application directory, packed the way `buildAppPackage` packs it: with electron-builder's own masks for what is
  // already compressed. Its default list is read off the target, not copied here.
  const root = temp(t);
  const app = join(root, 'win-unpacked');
  const inTheArchive = ['heluo-forge-enterprise.exe', 'resources/app.asar', 'resources/primary-runtime/dependencies/node/node.exe', 'resources/primary-runtime/dependencies/node/LICENSE'];
  // The first of these the installer writes after the extraction; the other two it drops altogether.
  const leftOut = ['resources/intro.mp4', 'resources/dsh/node_modules/x/sample.webm', 'outside.mov'];
  for (const file of [...inTheArchive, ...leftOut]) {
    mkdirSync(dirname(join(app, ...file.split('/'))), { recursive: true });
    writeFileSync(join(app, ...file.split('/')), 'x');
  }
  mkdirSync(join(app, 'resources', 'empty'), { recursive: true });
  const out = join(root, 'out');
  mkdirSync(out);
  const masks = new NsisTarget({ config: {}, info: { metadata: {} } }, out, 'nsis', { refCount: 0 }).getPreCompressedFileExtensions().map((extension) => `-xr!*${extension}`);
  const archive = join(out, 'app-1.0.0-x64.nsis.7z');
  const packed = spawnSync(sevenZip, ['a', '-mx=1', archive, '.', ...masks], { cwd: app, encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);

  // The two steps the preload wraps are replaced by stands: the packer hands back the archive it is told to, the assembly hands back the stock installer script.
  let handedBack = archive;
  NsisTarget.prototype.buildAppPackage = async () => ({ path: handedBack, size: 0, sha512: '' });
  NsisTarget.prototype.computeFinalScript = async () => readFileSync(join(templates, 'installer.nsi'), 'utf8');
  const receipt = join(root, 'receipt', 'installer-direct-extract.json');
  installDirectExtraction({ builderEntry: entry, receipt });
  assert.deepEqual(await NsisTarget.prototype.buildAppPackage(app, 1), { path: archive, size: 0, sha512: '' }, 'the packer hands back what it handed back');

  // The directory holds seven files and the archive four: a complete extraction puts four on disk where the count is taken.
  const archs = new Map([[1, app]]);
  const constant = (script) => script.split('\n')[0];
  const script = await NsisTarget.prototype.computeFinalScript.call({}, 'the assembled script', true, archs);
  assert.equal(constant(script), '!define HELUO_ARCHIVE_FILES 4', 'the constant is what the archive holds, not what the application directory holds');
  assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).archiveFiles, 4, 'and the receipt says the same');
  assert.equal(script.includes('!include "installSection.nsh"'), false, 'the rest of the redirection is as it was');
  // The uninstaller's script is assembled against the same package.
  assert.equal(constant(await NsisTarget.prototype.computeFinalScript.call({}, 'the assembled script', false, archs)), '!define HELUO_ARCHIVE_FILES 4');

  // Reverse: a directory the installer was assembled for without having been packed has no archive to count.
  const neverPacked = join(root, 'never-packed');
  mkdirSync(neverPacked);
  const assembledFor = new Map([[1, neverPacked]]);
  const refused = (text) => (error) => error instanceof InstallerLayoutError && error.code === 'INSTALLER_LAYOUT' && error.message.includes(text);
  await assert.rejects(NsisTarget.prototype.computeFinalScript.call({}, 'the assembled script', true, assembledFor), refused('archive'));
  assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).archiveFiles, 4, 'the assembly that was refused writes no receipt: the one before it stands');

  // Reverse: what 7-Zip cannot list as an archive is not read as a package of any size.
  handedBack = join(app, 'resources', 'app.asar');
  await NsisTarget.prototype.buildAppPackage(neverPacked, 1);
  await assert.rejects(NsisTarget.prototype.computeFinalScript.call({}, 'the assembled script', true, assembledFor), refused('list'));
  assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).archiveFiles, 4, 'nor does this one');
});

test('预加载参数是 Node 认得的形式：按 Windows 目标算出的 --import 参数真实启动一个 Node，预加载模块确实被加载', (t) => {
  // `--import` takes a specifier: a path that starts with a drive letter would read as a URL scheme, so the argument is a file URL.
  // A drive letter cannot be had on every platform; what is checked here is the form of the argument and that Node loads it.
  const root = temp(t);
  const marker = join(root, 'loaded.txt');
  const preload = join(root, 'preloads with spaces', 'preload.mjs');
  mkdirSync(dirname(preload), { recursive: true });
  writeFileSync(preload, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'loaded');\n`);
  const launch = builderLaunch('win', join(root, 'out'), {}, preload);
  assert.deepEqual(launch.preload.slice(0, 1), ['--import']);
  assert.match(launch.preload[1], /^file:/u, 'the preload is a file URL, whatever its path starts with');
  const run = spawnSync(process.execPath, [...launch.preload, '--eval', ''], { env: launch.env, encoding: 'utf8' });
  assert.equal(run.status, 0, `node starts with the preload: ${run.stderr}`);
  assert.equal(readFileSync(marker, 'utf8'), 'loaded', 'the preload module ran');
  // The launch never passes the bare path, which is what a drive letter would break on.
  assert.equal(launch.preload.includes(preload), false);
});

test('解压完整性的核对：常数读自归档的清单——钉住的 7-Zip 打出的汇总行读得出，目录条目不算文件，名字长得像汇总行的条目不误读，没有汇总行即停；不是恰好一个应用目录、没有可数的归档、归档里没有文件，都即停（正反向）', async () => {
  // What the 7-Zip electron-builder pins on a Mac (16.02 on Apple silicon, 17.03 on Intel) prints for a package of five files.
  const pinned = [
    '',
    '7-Zip (a) [64] 16.02 : Copyright (c) 1999-2016 Igor Pavlov : 2016-05-21',
    '',
    'Scanning the drive for archives:',
    '1 file, 288 bytes (1 KiB)',
    '',
    'Listing archive: /out/app.nsis.7z',
    '',
    '--',
    'Path = /out/app.nsis.7z',
    'Type = 7z',
    'Physical Size = 288',
    'Headers Size = 274',
    'Method = LZMA2:12',
    'Solid = +',
    'Blocks = 1',
    '',
    '   Date      Time    Attr         Size   Compressed  Name',
    '------------------- ----- ------------ ------------  ------------------------',
    '                    D....            0            0  resources',
    '                    D....            0            0  resources/primary-runtime',
    '                    ....A            0            0  resources/dsh/node_modules/x/empty.dll',
    '                    ....A            3           14  heluo.exe',
    '                    ....A            4               resources/app.asar',
    '                    ....A            2               resources/primary-runtime/.keep',
    '                    ....A            1               resources/primary-runtime/node.exe',
    '------------------- ----- ------------ ------------  ------------------------',
    '                                    10           14  5 files, 6 folders',
    '',
  ].join('\n');
  // 7-Zip 21, the Windows build electron-builder pins, prints the summary twice, the first under a date. An entry may be
  // named like a summary; its attribute column is what tells it from one.
  const windows = [
    '',
    '   Date      Time    Attr         Size   Compressed  Name',
    '------------------- ----- ------------ ------------  ------------------------',
    '2021-12-26 09:30:00 D....            0            0  resources',
    '2021-12-26 09:30:00 ....A     383377269    138272186  resources/app-64.7z',
    '2021-12-26 09:30:00 ....A         1085      108544  7 files, 2 folders',
    '2021-12-26 09:30:00 ....A           42          999  12 files',
    '------------------- ----- ------------ ------------  ------------------------',
    '2021-12-26 09:30:00         383378396    138372789  8078 files, 497 folders',
    '',
    '383378396    138372789  8078 files, 497 folders',
    '',
  ].join('\n');
  assert.equal(parseArchiveFiles(pinned), 5, 'directories are not files');
  assert.equal(parseArchiveFiles(windows), 8078, "the archive's summary, not an entry named like one");

  // Reverse: a listing without a summary is not read as a package of any size — not even when its entries were
  // printed, one of them named like a summary, before 7-Zip gave up.
  const technical = ['----------', 'Path = resources', 'Folder = +', 'Size = 0', '', 'Path = heluo.exe', 'Folder = -', 'Size = 3', ''].join('\n');
  const cutBeforeTheSummary = pinned.slice(0, pinned.lastIndexOf('------------------- -----')) + 'x';
  const entriesThenAnError = windows.slice(0, windows.lastIndexOf('------------------- -----')) + '\nERROR: Data Error : resources/app-64.7z\n';
  for (const [name, listing] of [['empty', ''], ['an error report', '7-Zip (a) [64] 16.02\n\nScanning the drive for archives:\n\nERROR: No more files\n'], ['cut before the summary', cutBeforeTheSummary], ['the technical listing', technical], ['entries, one named like a summary, then an error', entriesThenAnError]]) {
    assert.throws(() => parseArchiveFiles(listing), (error) => error instanceof InstallerLayoutError && error.code === 'INSTALLER_LAYOUT', name);
  }

  // The constant is the count of the archive the installer embeds for the one application directory the script is assembled for.
  const app = '/build/win-unpacked';
  const archive = '/dist/app-1.0.0-x64.nsis.7z';
  const archives = new Map([[app, archive]]);
  const listed = [];
  const count = async (path) => {
    listed.push(path);
    return 5850;
  };
  assert.equal(await archiveFileCount(new Map([['x64', app]]), { archives, count }), 5850);
  assert.deepEqual(listed, [archive], "the installer's own archive is the one listed");
  // Reverse: compared against exactly one application directory, and nothing is listed for any other shape.
  for (const archs of [undefined, new Map(), new Map([['x64', app], ['arm64', app]]), [['x64', app]], { x64: app }]) {
    await assert.rejects(archiveFileCount(archs, { archives, count }), (error) => error instanceof InstallerLayoutError && error.code === 'INSTALLER_LAYOUT', `archs ${JSON.stringify(archs)}`);
  }
  assert.deepEqual(listed, [archive], 'nothing was listed for any of them');
  // Reverse: a directory that was not packed has no archive to count, and a package without files is not compared against.
  const refused = (text) => (error) => error instanceof InstallerLayoutError && error.message.includes(text);
  await assert.rejects(archiveFileCount(new Map([['x64', '/build/never-packed']]), { archives, count }), refused('archive'));
  await assert.rejects(archiveFileCount(new Map([['x64', app]]), { archives, count: async () => 0 }), refused('no file'));
});

test('真实 7-Zip 列出的归档：文件数取自汇总行，空目录与名字长得像汇总行的文件都不添乱；7-Zip 列不了的文件不当成归档（钉住的 7-Zip，未安装 electron-builder 时跳过）', { skip: appBuilderPackage() === null ? 'electron-builder is not installed' : false }, async (t) => {
  const sevenZip = await createRequire(appBuilderPackage())('builder-util').getPath7za();
  const root = temp(t);
  const app = join(root, 'app');
  const files = ['a.exe', 'resources/app.asar', 'resources/deep/deeper/leaf.txt', 'resources/7 files, 2 folders', 'resources/10           14  5 files'];
  for (const file of files) {
    mkdirSync(dirname(join(app, ...file.split('/'))), { recursive: true });
    writeFileSync(join(app, ...file.split('/')), 'x');
  }
  mkdirSync(join(app, 'resources', 'void'));
  writeFileSync(join(app, 'zero-byte'), '');
  const archive = join(root, 'p.nsis.7z');
  const packed = spawnSync(sevenZip, ['a', '-mx=1', archive, '.'], { cwd: app, encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  assert.equal(await countArchiveFiles(archive, sevenZip), files.length + 1, 'the six files, neither the empty directory nor the look-alike names');
  // Reverse: a file 7-Zip cannot list as an archive is not a package.
  await assert.rejects(countArchiveFiles(join(app, 'a.exe'), sevenZip), (error) => error instanceof InstallerLayoutError && error.code === 'INSTALLER_LAYOUT' && error.message.includes('list'));
});

test('计数函数按它自己的文本执行：嵌套、空目录、点开头的名字、空目录与长路径前缀下数出的都是文件数，栈上只留下计数，用过的变量原样放回', () => {
  const script = countFilesScript();
  const tree = (root, entries) => ({ root, entries: new Map(Object.entries(entries)) });
  const cases = [
    ['flat', tree('C:\\app', { 'C:\\app': ['a.exe', 'b.dll'] }), 2],
    // An empty directory counts as a file: the function tells a directory by something lying below it.
    ['nested', tree('C:\\app', { 'C:\\app': ['a.exe', 'resources', 'locales'], 'C:\\app\\resources': ['app.asar', 'unpacked'], 'C:\\app\\resources\\unpacked': ['x.node', 'y.dll'], 'C:\\app\\locales': [] }), 5],
    ['deep', tree('C:\\app', { 'C:\\app': ['d1'], 'C:\\app\\d1': ['d2'], 'C:\\app\\d1\\d2': ['d3'], 'C:\\app\\d1\\d2\\d3': ['d4'], 'C:\\app\\d1\\d2\\d3\\d4': ['leaf.txt'] }), 1],
    ['names that look like this directory and the one above', tree('C:\\app', { 'C:\\app': ['.gitkeep', '..weird', 'normal'] }), 3],
    ['nothing below the directory', tree('C:\\app', { 'C:\\app': [] }), 0],
    ['the long-path prefix', tree('\\\\?\\C:\\app', { 'C:\\app': ['a', 'b'] }), 2],
  ];
  for (const [name, shape, expected] of cases) {
    const outcome = runCountFunction(script, shape);
    assert.equal(outcome.count, expected, name);
    assert.equal(outcome.stackDepth, 1, `${name}: the count alone is left on the stack`);
    for (const variable of ['HELUO_COUNT_DIR', 'HELUO_COUNT_HANDLE', 'HELUO_COUNT_NAME', 'R8']) assert.equal(outcome.variables.get(variable), '', `${name}: ${variable} is as it was`);
  }

  // Against another way of counting, over trees made at random: every name is counted but one with something below it.
  let seed = 0x5eed;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let round = 0; round < 200; round += 1) {
    const entries = new Map([['C:\\app', []]]);
    const growing = ['C:\\app'];
    while (growing.length > 0 && entries.size < 60) {
      const at = Math.floor(next() * growing.length);
      const dir = growing[at];
      for (let added = 0, wanted = Math.floor(next() * 6); added < wanted; added += 1) {
        const name = `n${Math.floor(next() * 1000)}`;
        if (entries.get(dir).includes(name)) continue;
        entries.get(dir).push(name);
        if (next() < 0.3) {
          entries.set(`${dir}\\${name}`, []);
          growing.push(`${dir}\\${name}`);
        }
      }
      if (next() < 0.5) growing.splice(at, 1);
    }
    const counted = [...entries].reduce((sum, [dir, names]) => sum + names.filter((name) => (entries.get(`${dir}\\${name}`) ?? []).length === 0).length, 0);
    assert.equal(runCountFunction(script, { root: 'C:\\app', entries }).count, counted, `random tree ${round}`);
  }

  // Reverse: a register put back out of turn either leaves the stack in a state the function does not account for, or
  // hands back a wrong count — what the simulator found in this function's first version, before it was ever run on Windows.
  const clean = (text) => {
    try {
      const outcome = runCountFunction(text, cases[1][1]);
      return outcome.count === cases[1][2] && outcome.stackDepth === 1 && ['HELUO_COUNT_DIR', 'HELUO_COUNT_HANDLE', 'HELUO_COUNT_NAME', 'R8'].every((variable) => outcome.variables.get(variable) === '');
    } catch (error) {
      if (error instanceof SimulationError) return false;
      throw error;
    }
  };
  assert.equal(clean(script), true, 'the function as written');
  for (const [name, line] of [
    ['a register not put back', '    Pop $R8\n'],
    ['the count and the directory not swapped', '    Exch\n'],
    ['the count not parked', '    StrCpy $HELUO_COUNT_HANDLE $R8\n'],
    ['the directory not given back', '    Exch $HELUO_COUNT_DIR\n'],
    ['a directory not descended into', '        Call heluoCountFiles\n'],
  ]) {
    assert.equal(script.includes(line), true, `${name}: the line is there to remove`);
    assert.equal(clean(script.replace(line, '')), false, name);
  }
});
