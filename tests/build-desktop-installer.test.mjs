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
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { APP_IDENTITY } from '../scripts/release-delivery.mjs';
import { ALL_PNG_SIZES, buildIcns, buildIco, ICNS_ENTRIES, ICO_SIZES, readManifest, verifyAsset } from '../scripts/derive-brand-icons.mjs';
import { adHocSignMacApp, afterPack, KEEP_MAC_LPROJ, pruneMacLocales } from '../scripts/lib/desktop-after-pack.mjs';
import { ASAR_UNPACK, isPackaged, isUnpacked, payloadFilter, resourcesFilter, summarizeResources, treeFilter, unpackedTrees } from '../scripts/lib/desktop-payload.mjs';
import { isLicenceDocument } from '../scripts/lib/licence-documents.mjs';
import { PULSAR_SDK_FILES } from '../scripts/lib/pulsar-sdk.mjs';
import { builderConfig, builderEntry, builderLaunch, installerReceiptPath, normalizeVersion, parseArguments, readAppIdentity, resolveTargetArch, stagedInsideAppDir } from '../scripts/build-desktop-installer.mjs';
import { adaptInstallerHelpers, adaptInstallSection, archiveWriteMacros, checkStockTemplates, directExtractMacro, InstallerLayoutError, installDirectExtraction, processCheckMacro, readInstallerReceipt, readStockTemplates, resolveWindowsSevenZip, sevenZipGuard, TemplateChangedError, withDirectExtraction, writeInstallerReceipt } from '../scripts/lib/desktop-nsis-direct-extract.mjs';
import { cliLayout } from '../scripts/lib/cli-registration.mjs';
import { TRAY_ICON_2X_PARTS } from '../services/forge-desktop/src/layout.mjs';
import { CLIENT_SECRET_CIPHER, encryptDeliverySecret, SECRETS_DELIVERY_FILE, SECRETS_DELIVERY_SCHEMA, SECRETS_DIRECTORY } from '../scripts/init-enterprise-plugin.mjs';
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

test('身份读取：schema 与必要字段保持兼容，可选英文展示字段须为非空字符串', (t) => {
  const root = temp(t);
  assert.equal(readAppIdentity(identityFile(root)).appId, APP_IDENTITY.appId);
  assert.throws(() => readAppIdentity(identityFile(root, { appId: '' })), (error) => error.code === 'IDENTITY_INVALID');
  assert.throws(() => readAppIdentity(identityFile(root, { displayNameEn: '' })), (error) => error.code === 'IDENTITY_INVALID');
  assert.equal(readAppIdentity(identityFile(root, { displayNameEn: undefined })).displayNameEn, undefined);
  assert.throws(() => readAppIdentity(identityFile(root, { schema: 'other/1' })), (error) => error.code === 'IDENTITY_INVALID');
});

test('配置逐字段来自身份真源：appId/GUID/productName/可执行名/产物名/卸载展示名', (t) => {
  const root = temp(t);
  const identity = readAppIdentity(identityFile(root));
  const config = builderConfig({ identity, version: '1.2.3', resourcesDir: join(root, 'resources'), iconsDir: join(BRAND_DIR, 'icons'), appDir: join(REPO_ROOT, 'services', 'forge-desktop'), outputDir: join(root, 'dist') });
  assert.equal(config.appId, 'com.heluo.forge.enterprise');
  assert.equal(config.productName, 'Heluo Forge Enterprise');
  assert.equal(config.executableName, 'heluo-forge-enterprise');
  assert.equal(config.nsis.guid, '3fa730a8-e95c-45dc-9724-c525f3654136');
  assert.equal(config.nsis.uninstallDisplayName, '小原 Work ${version}');
  assert.equal(config.nsis.shortcutName, '小原 Work');
  assert.equal(config.extraMetadata.heluoDisplayName, '小原 Work');
  assert.equal(config.extraMetadata.heluoDisplayNameEn, 'XiaoYuan Work');
  assert.equal(config.extraMetadata.heluoUpgradeGuid, config.nsis.guid);
  assert.deepEqual(config.linux.desktop.entry, { Name: '小原 Work' });
  assert.deepEqual(config.linux.executableArgs, ['--no-sandbox']);
  assert.equal(config.nsis.oneClick, false);
  assert.equal(config.nsis.allowToChangeInstallationDirectory, true);
  assert.equal(config.nsis.perMachine, false);
  assert.equal(config.nsis.deleteAppDataOnUninstall, false);
  assert.equal(config.artifactName, 'heluo-forge-enterprise-${version}-${arch}.${ext}');
  assert.equal(config.nsis.artifactName, 'heluo-forge-enterprise-${version}-setup-${arch}.${ext}');
  assert.equal(config.extraMetadata.version, '1.2.3');
  assert.equal(config.extraMetadata.description, '');
  const desktopPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'services', 'forge-desktop', 'package.json'), 'utf8'));
  assert.doesNotMatch(desktopPkg.description, /\b(electron|dsh|heluo-desktop|--profile)\b/i);
  assert.deepEqual(config.win.target, [{ target: 'nsis', arch: ['x64'] }]);
  assert.equal(config.extraResources.length, 1);
  assert.equal(config.win.icon, join(BRAND_DIR, 'icons', 'app-icon.ico'));
  assert.equal(config.mac.icon, join(BRAND_DIR, 'icons', 'app-icon.icns'));
});

test('Windows 卸载使用随应用交付的 CLI 清理助手，清理失败时保留应用文件', (t) => {
  const root = temp(t);
  const config = builderConfig({
    identity: readAppIdentity(identityFile(root)), version: '1.2.3', resourcesDir: 'r', iconsDir: 'i', appDir: 'a', outputDir: 'o', target: 'win',
  });
  const maintenance = config.extraResources.find(({ to }) => to === 'cli-maintenance');
  assert.ok(maintenance, 'the Windows build carries cleanup code even without employee assets');
  assert.deepEqual(maintenance.filter, ['cli-registration.mjs', 'desktop-cli-unregister.mjs']);
  for (const file of maintenance.filter) assert.equal(statSync(join(maintenance.from, file)).isFile(), true);
  const include = readFileSync(config.nsis.include, 'utf8');
  assert.doesNotMatch(include, /\$\{FileExists\}/u, 'missing cleanup files must take the failure path');
  assert.match(include, /nsExec::Exec '[^\n]+resources\\cli-maintenance\\desktop-cli-unregister\.mjs[^\n]+'\s+Pop \$R0/u);
  const failure = include.match(/\$\{If\} \$R0 != "0"([^]*?)\$\{EndIf\}/u);
  assert.ok(failure, 'both launch failure and a nonzero child status suspend uninstall');
  assert.match(failure[1], /卸载没能完成。请关闭正在使用命令行工具的终端，再试一次。/u);
  assert.match(failure[1], /MessageBox[^\n]+\/SD IDOK/u);
  assert.match(failure[1], /SetErrorLevel 2\s+Quit/u);
  const pkg = appBuilderPackage();
  if (pkg !== null) {
    const template = readFileSync(join(dirname(pkg), 'templates', 'nsis', 'uninstaller.nsh'), 'utf8');
    const hook = template.indexOf('!insertmacro customUnInstall');
    assert.ok(hook >= 0 && hook < template.indexOf('RMDir /r $INSTDIR'));
  }
});

test('随应用的清理助手独立于员工资产，并核对桌面登记的运行时归属', (t) => {
  const root = temp(t);
  const resourcesDir = join(root, 'resources');
  const config = builderConfig({
    identity: readAppIdentity(identityFile(root)), version: '1.2.3', resourcesDir, iconsDir: 'i', appDir: root, outputDir: 'o', target: 'win',
  });
  const { from, to, filter } = config.extraResources.find(({ to }) => to === 'cli-maintenance');
  const program = join(resourcesDir, to, 'desktop-cli-unregister.mjs');
  mkdirSync(dirname(program), { recursive: true });
  for (const file of filter) copyFileSync(join(from, file), join(dirname(program), file));

  const home = join(root, 'home');
  const env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'appdata'), PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
  const clean = () => {
    const run = spawnSync(process.execPath, [program], { env, encoding: 'utf8', timeout: 5000 });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
  };
  mkdirSync(home);
  clean();

  const legacy = join(resourcesDir, 'enterprise-assets', 'installer', 'init-enterprise-plugin.mjs');
  mkdirSync(dirname(legacy), { recursive: true });
  writeFileSync(legacy, 'process.exitCode = 64;');
  const dshHome = join(home, '.dsh');
  const profile = join(dshHome, 'profiles', 'heluo-desktop');
  mkdirSync(profile, { recursive: true });
  const { dev, ino } = lstatSync(dshHome, { bigint: true });
  const { root: registry } = cliLayout(env, home);
  const records = [join(registry, 'desktop.json'), join(profile, '.heluo-iam-cli-target.json')];
  const registration = {
    schema: 2, session: 'desktop', profileDir: realpathSync.native(profile),
    profileRootIdentity: `${BigInt.asUintN(64, dev)}:${BigInt.asUintN(64, ino)}`,
  };
  const seed = (node) => {
    const data = JSON.stringify({ ...registration, node });
    for (const path of records) writeFileSync(path, data);
    return data;
  };
  const other = seed(join(home, 'other-runtime', 'node.exe'));
  clean();
  assert.deepEqual(records.map((path) => readFileSync(path, 'utf8')), [other, other]);
  seed(realpathSync(process.execPath));
  clean();
  assert.deepEqual(records.map(existsSync), [false, false]);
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

test('安装包内容：运行时不读取的文件类型、第三方文档测试与许可声明文件不进包，台账钉定的制品、内置运行时与 @deepseek-ai 文档原样保留', () => {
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
  // @deepseek-ai 作用域下的文档/技能文本必须保留；嵌在作用域里的第三方代码本身照常进包。
  for (const kept of [
    'dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js',
    'dsh/node_modules/@deepseek-ai/dsh-llm/README.md',
    'dsh/node_modules/@deepseek-ai/dsh-llm/docs/prompt.md',
    'dsh/node_modules/@deepseek-ai/node_modules/zod/index.js',
    'dsh/node_modules/@deepseek-ai/dsh-llm/node_modules/dep/index.js',
    // 嵌在谁下面的都算：一方包嵌的一方包，它的技能文本仍是一方包的资源。
    'dsh/node_modules/@deepseek-ai/node_modules/@deepseek-ai/dsh-skill-office/assets/office/SKILL.md',
    'brand/tray.png',
    'brand/xiaoyuan.png',
    'brand/xiaoyuan-failed.png',
    'brand/status.html',
    'brand/update.html',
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
  // 许可与声明文件不随包，不分谁的包、躺在哪：一方的也在内，内置运行时里的也在内。按文件名判定，只认文档。
  for (const gone of [
    'dsh/node_modules/zod/LICENSE.md',
    'dsh/node_modules/pkg/license.txt',
    'dsh/node_modules/pkg/NOTICE',
    'dsh/node_modules/@deepseek-ai/node_modules/zod/LICENSE.md',
    'dsh/node_modules/@deepseek-ai/dsh-llm/node_modules/dep/NOTICE',
    'dsh/node_modules/@deepseek-ai/dsh/LICENSE',
    'dsh/node_modules/@deepseek-ai/node_modules/tslib/CopyrightNotice.txt',
    'dsh/node_modules/pkg/license-cc0',
    'dsh/node_modules/pkg/test/LICENSE',
    'dsh/node_modules/@scope/pkg/docs/NOTICE.md',
    'dsh/node_modules/@scope/pkg/licenses/src/dep/LICENSE.APACHE',
    'dsh/node_modules/@img/sharp-win32-x64/LICENSE',
    // 命名不规则的也在内：名为 notices 的目录下不带扩展名的声明文件。
    'dsh/node_modules/@earendil-works/pi-schema/THIRD_PARTY_NOTICES/typebox-LICENSE',
    'primary-runtime/dependencies/node/LICENSE',
    'primary-runtime/dependencies/python/LICENSE.txt',
    'primary-runtime/dependencies/pnpm/LICENSE',
    'primary-runtime/dependencies/python/Lib/site-packages/pip/_vendor/packaging/LICENSE.BSD',
    'primary-runtime/dependencies/python/Lib/site-packages/et_xmlfile-2.0.0.dist-info/LICENCE.python',
    'primary-runtime/dependencies/python/Lib/site-packages/numpy-2.3.5.dist-info/licenses/LICENSE.txt',
  ]) {
    assert.equal(isPackaged(gone), false, gone);
  }
  // 名字像许可文件的不是许可文件：代码不动，名字带着 licence 的目录下的代码也不动。
  for (const kept of [
    'dsh/node_modules/@deepseek-ai/dsh-spill-policy/lib/types/notice.js',
    'dsh/node_modules/@deepseek-ai/dsh-spill-policy/lib/notice.js',
    'primary-runtime/dependencies/python/Lib/site-packages/pip/_vendor/packaging/licenses/__init__.py',
    'primary-runtime/dependencies/python/Lib/site-packages/pip/_vendor/packaging/licenses/_spdx.py',
    'dsh/node_modules/spdx-license-ids/index.json',
    'dsh/node_modules/@deepseek-ai/dsh-client-ui-chat/src/client/chat/license.png',
    // 链接器的延迟导入库名字以 .LICENSE 结尾，它不是许可文件。
    'dsh/node_modules/@deepseek-ai/libreoffice-kit/frame-forwarding/src/win-delay-load.LICENSE',
  ]) {
    assert.equal(isPackaged(kept), true, kept);
  }
  // 品牌与员工包按清单原样交付，不在许可规则的话下。
  for (const handed of ['brand/NOTICE', 'enterprise-assets/LICENSE']) {
    assert.equal(isPackaged(handed), true, handed);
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
      'dsh/node_modules/pkg/test/foo.js',
      'dsh/node_modules/@scope/pkg/docs/guide.md',
      'dsh/node_modules/pkg/src/native.c',
      'dsh/node_modules/pkg/binding.gyp',
      'dsh/node_modules/pkg/tsconfig.json',
      'dsh/node_modules/pkg/.github/workflows/ci.yml',
      'dsh/node_modules/pkg/README.MD',
      'dsh/node_modules/pkg/notes.MarkDown',
      'dsh/node_modules/pkg/Changelog.rst',
      'dsh/node_modules/pkg/history.txt',
      'dsh/node_modules/@deepseek-ai/dsh-spill-policy/lib/types/notice.d.ts',
      'dsh/node_modules/@deepseek-ai/dsh-spill-policy/lib/types/notice.js.map',
      'dsh/node_modules/@deepseek-ai/node_modules/zod/README.md',
      'dsh/node_modules/@deepseek-ai/node_modules/zod/index.js',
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
      'brand/xiaoyuan.png',
      'brand/xiaoyuan-failed.png',
      TRAY_ICON_2X_PARTS.join('/'),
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
      'dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/current.json',
      'dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/34d73eda7a98f952774fa4a1c46c315eb54947406dd00122bf3f1b14b4c13792/DSH Computer Use.app/Contents/MacOS/dsh-cua-native',
      'dsh/node_modules/@deepseek-ai/dsh-cua-macos/lib/index.js',
      'dsh/node_modules/@deepseek-ai/dsh-cua-animations/native/bin/darwin-arm64/WindowBorder.metal',
      'dsh/node_modules/@deepseek-ai/dsh-cua-animations/native/bin/darwin-arm64/dsh-cua-animator',
      'dsh/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/win-x64/cua-helper.json',
      'dsh/node_modules/@deepseek-ai/dsh-cua-windows/lib/index.js',
      'dsh/node_modules/open/xdg-open',
      'dsh/node_modules/open/index.js',
      'dsh/node_modules/x/lib/libfoo.so.1.2.3',
      'dsh/node_modules/x/lib/person.so.js',
      'dsh/node_modules/@deepseek-ai/dsh/lib/bin.js',
      'primary-runtime/dependencies/node/bin/node',
      'brand/tray.png',
      'brand/xiaoyuan.png',
      'brand/xiaoyuan-failed.png',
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
    // 许可与声明文件不是过滤模式的事：叫得出 LICENSE 的模式同样叫得出同名的目录，而遍历器会把它整棵剪掉。所以模式对它不作声——
    // 带文档扩展名的顺带被文档规则裁掉，不带扩展名的会通过；暂存阶段把它们删掉，打包后的核对拒绝任何残留。
    assert.equal(packed('/res/dsh/node_modules/zod/LICENSE.md', file), false, 'a licence with a document extension goes with the document rule');
    assert.equal(packed('/res/dsh/node_modules/@deepseek-ai/node_modules/zod/LICENSE', file), true, 'a licence without one passes the filters: staging is what removes it');
    assert.equal(loose('/res/primary-runtime/dependencies/node/LICENSE', file), true, 'the same beside the archive');
  }
});

test('安装包内容（真实目录树）：electron-builder 的遍历器对目录也按模式裁决——被裁目录不走到，名字像许可的目录不被剪；过滤模式只多收不带扩展名的许可文件，那是暂存删的', { skip: appBuilderPackage() === null ? 'electron-builder is not installed' : false }, async (t) => {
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
    'dsh/node_modules/pkg/packaging/licenses/__init__.py',
    'dsh/node_modules/pkg/NOTICE/helper.js',
    'dsh/node_modules/pkg/license.json',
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
  const rule = planted.filter((rel) => rel.startsWith('dsh/') && isPackaged(rel)).sort();
  // 遍历器收的就是规则放行的，只多一样：不带文档扩展名的许可文件，模式叫不出它。名字像许可的目录照常走到，里面的代码进包。
  assert.deepEqual(collected.filter((rel) => !isLicenceDocument(rel)), rule.filter((rel) => !isLicenceDocument(rel)));
  assert.deepEqual(collected.filter(isLicenceDocument), ['dsh/node_modules/@deepseek-ai/node_modules/zod/LICENSE']);
  for (const code of ['dsh/node_modules/pkg/packaging/licenses/__init__.py', 'dsh/node_modules/pkg/NOTICE/helper.js', 'dsh/node_modules/pkg/license.json']) {
    assert.equal(collected.includes(code), true, `${code} is code under a name a licence pattern would have pruned`);
  }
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
    '@deepseek-ai/dsh-cua-macos/native/bin/darwin-arm64/34d73eda7a98f952774fa4a1c46c315eb54947406dd00122bf3f1b14b4c13792/DSH Computer Use.app/Contents/Info.plist',
    '@deepseek-ai/dsh-cua-animations/native/bin/darwin-arm64/WindowBorder.metal',
    '@deepseek-ai/dsh-cua-windows/native/bin/win-x64/cua-helper.json',
  ]) {
    assert.equal(isUnpacked(N + unpacked), true, unpacked);
  }
  // 反向：只被运行时自己读的留在归档里——JS、技能文本、由 JS 读进内存的 wasm、清单，以及名字相同但不在那个位置的文件。
  for (const packed of [
    '@deepseek-ai/dsh/lib/bin.js',
    '@deepseek-ai/dsh/lib/types/bin.d.ts',
    '@deepseek-ai/libreoffice-kit/lib/index.js',
    '@deepseek-ai/libreoffice-kit-wasm/lib/x.wasm',
    '@deepseek-ai/dsh-cua-macos/lib/index.js',
    '@deepseek-ai/dsh-cua-macos/native/upstream.json',
    '@deepseek-ai/dsh-cua-animations/lib/index.js',
    '@deepseek-ai/dsh-cua-animations/native/macos/WindowBorder.swift',
    '@deepseek-ai/dsh-cua-windows/lib/index.js',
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
  assert.equal(isUnpacked('brand/xiaoyuan.png'), false);
  assert.equal(isUnpacked('brand/xiaoyuan-failed.png'), false);
});

test('0.3.0-rc.2 的 CUA 原生包按真实包名整棵 native/bin 解包，包内其余文件仍进归档', () => {
  const N = 'dsh/node_modules/@deepseek-ai/';
  // dsh-cua-macos 的哈希目录取自按 0.3.0-rc.2 暂存的 native/bin；另两者的原生目录取自各自上游包。
  for (const unpacked of [
    'dsh-cua-macos/native/bin/darwin-arm64/current.json',
    'dsh-cua-macos/native/bin/darwin-arm64/34d73eda7a98f952774fa4a1c46c315eb54947406dd00122bf3f1b14b4c13792/DSH Computer Use.app/Contents/Info.plist',
    'dsh-cua-animations/native/bin/darwin-arm64/WindowBorder.metal',
    'dsh-cua-animations/native/bin/darwin-arm64/dsh-cua-animator.json',
    'dsh-cua-windows/native/bin/win-x64/cua-helper.json',
    'dsh-cua-windows/native/bin/win-x64/dsh-cua-windows.exe.config',
  ]) {
    assert.equal(isUnpacked(N + unpacked), true, unpacked);
  }
  for (const packed of [
    'dsh-cua-macos/lib/index.js',
    'dsh-cua-macos/cua-helper.json',
    'dsh-cua-macos/native/upstream.json',
    'dsh-cua-animations/lib/index.js',
    'dsh-cua-animations/native/macos/WindowBorder.swift',
    'dsh-cua-windows/lib/index.js',
    'dsh-cua-windows/package.json',
    'other-scope/dsh-cua-macos/native/bin/darwin-arm64/current.json',
  ]) {
    assert.equal(isUnpacked(N + packed), false, packed);
  }
});

test('0.3.0-rc.2 的 CUA 原生包以 native/bin 整棵文件集交给 electron-builder', (t) => {
  const resourcesDir = temp(t);
  const trees = ['dsh-cua-macos', 'dsh-cua-animations', 'dsh-cua-windows'];
  for (const name of trees) {
    const file = join(resourcesDir, `dsh/node_modules/@deepseek-ai/${name}/native/bin`, 'x', 'file');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'x');
  }
  assert.deepEqual(unpackedTrees(resourcesDir).map((tree) => tree.to), trees.map((name) => `dsh/node_modules/@deepseek-ai/${name}/native/bin`));
  const slices = unpackedTrees(resourcesDir).map((tree) => resolve(tree.from));
  assert.deepEqual(slices, trees.map((name) => resolve(resourcesDir, `dsh/node_modules/@deepseek-ai/${name}/native/bin`)));
  // 0.3.0-rc.2 的 npm 包不自带生成后的动画原生目录；没有树时让出文件集，但有树时规则仍然生效。
  rmSync(join(resourcesDir, 'dsh/node_modules/@deepseek-ai/dsh-cua-animations/native/bin'), { recursive: true });
  assert.deepEqual(unpackedTrees(resourcesDir).map((tree) => tree.to), [
    'dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin',
    'dsh/node_modules/@deepseek-ai/dsh-cua-windows/native/bin',
  ]);
});

test('打包配置：内嵌运行时整棵进归档，其余资源原样随包，解包清单是规则的那一份；maximum 压缩、关闭差分包、afterPack 钩子与中英文语言包', (t) => {
  const root = temp(t);
  const resourcesDir = join(root, 'resources');
  const identity = readAppIdentity(identityFile(root));
  const config = builderConfig({ identity, version: '1.2.3', resourcesDir, iconsDir: join(BRAND_DIR, 'icons'), appDir: join(REPO_ROOT, 'services', 'forge-desktop'), outputDir: join(root, 'dist') });
  // 壳代码、当前版本的同源核验器和暂存资源里的 `dsh/` 都进 ASAR。
  assert.deepEqual(config.files.slice(0, -1), [
    'src/**/*', 'package.json', 'runtime-lock.json',
    { from: resolve(REPO_ROOT, 'scripts'), to: 'src', filter: ['init-enterprise-plugin.mjs'] },
    { from: resolve(REPO_ROOT, 'packages/forge-enterprise-bundle/src/telemetry'), to: 'src/telemetry', filter: ['schema.mjs'] },
  ]);
  assert.deepEqual(config.files.at(-1), { from: resolve(resourcesDir), to: '.', filter: payloadFilter() });
  // 顺序就是规则：第三方开发用件先排除，许可证重新纳入，运行时不读的类型与映射图随后排除，制品目录原样保留，整棵解包的目录最后让出。
  const filter = payloadFilter();
  const verbatim = filter.indexOf('dsh/node_modules/@deepseek-ai/dsh/**');
  assert.deepEqual(filter.slice(verbatim), [
    'dsh/node_modules/@deepseek-ai/dsh/**',
    '!dsh/node_modules/@deepseek-ai/libreoffice-kit-{darwin,win32,linux}-*/{,/**}',
    '!dsh/node_modules/@deepseek-ai/dsh-cua-macos/native/bin/{,/**}',
    '!dsh/node_modules/@deepseek-ai/dsh-cua-animations/native/bin/{,/**}',
    '!dsh/node_modules/@deepseek-ai/dsh-cua-windows/native/bin/{,/**}',
  ]);
  // 模式里没有许可文件的位置：暂存阶段已经删掉，模式叫得出 LICENSE 就叫得出同名的目录。
  assert.equal([...filter, ...resourcesFilter(), ...treeFilter()].some((pattern) => /LICEN[Ss][Ee]|NOTICE|COPYING/u.test(pattern)), false);
  assert.equal(config.asar, true);
  // 归档旁：同一份暂存资源去掉 `dsh/`——内置运行时、品牌与员工包原样随包。
  assert.deepEqual(config.extraResources, [{ from: resolve(resourcesDir), to: '.', filter: resourcesFilter() }]);
  assert.deepEqual(resourcesFilter(), ['**/*', '!dsh{,/**}']);
  // 解包清单与 `isUnpacked` 是同一条规则的两种说法，一致性由上面的对照用例守住。
  assert.deepEqual(config.asarUnpack, ASAR_UNPACK);
  assert.equal(new Set(ASAR_UNPACK).size, ASAR_UNPACK.length);
  assert.equal(config.compression, 'maximum');
  const winConfig = builderConfig({ identity, version: '1.2.3', resourcesDir, iconsDir: join(BRAND_DIR, 'icons'), appDir: REPO_ROOT, outputDir: join(root, 'dist'), target: 'win', arch: 'x64' });
  assert.equal(winConfig.compression, 'normal');
  assert.equal(config.dmg.writeUpdateInfo, true);
  assert.equal(existsSync(config.afterPack), true, 'afterPack hook script must exist');
  // 开启差分归档与 blockmap 元数据以支持内网块级增量升级。
  assert.equal(config.nsis.differentialPackage, true);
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
function packedApp(t, electronPlatformName, { displayName = APP_IDENTITY.displayName, productFilename = APP_IDENTITY.executableName } = {}) {
  const root = temp(t);
  const resourcesDir = join(root, 'app', '.staged', 'resources');
  const appOutDir = join(root, electronPlatformName === 'darwin' ? 'mac-arm64' : 'win-unpacked');
  const appBundle = join(appOutDir, `${productFilename}.app`);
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
    { path: 'src/telemetry/schema.mjs', content: readFileSync(join(REPO_ROOT, 'packages/forge-enterprise-bundle/src/telemetry/schema.mjs')) },
    { path: 'src/foundation-web.patch.yml', content: readFileSync(join(REPO_ROOT, 'services', 'forge-desktop', 'src', 'foundation-web.patch.yml')) },
    { path: 'src/init-enterprise-plugin.mjs', content: readFileSync(join(REPO_ROOT, 'scripts', 'init-enterprise-plugin.mjs')) },
    { path: MODULE, content: 'entry' },
    { path: NATIVE, content: MACHO, unpacked: true },
  ];
  writeAsar(archivePath, entries);
  if (electronPlatformName === 'darwin') {
    writeFileSync(join(appBundle, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Heluo Forge Enterprise</string>
  <key>CFBundleDisplayName</key><string>Heluo Forge Enterprise</string>
  <key>CFBundleIdentifier</key><string>com.heluo.forge.enterprise</string>
</dict></plist>
`);
  }
  const config = builderConfig({ identity: { ...APP_IDENTITY, displayName }, version: '1.2.3', resourcesDir, appDir: root, iconsDir: root, outputDir: appOutDir });
  const context = { electronPlatformName, appOutDir, packager: { appInfo: { productFilename }, config } };
  return { appBundle, appOutDir, archivePath, context, entries, resourcesDir };
}

/** What Electron ships beside its executable: its licence, and Chromium's notices. */
const ELECTRON_LICENCES = ['LICENSES.chromium.html', 'LICENSE.electron.txt'];
const resourcesOf = (app, electronPlatformName) => (electronPlatformName === 'darwin' ? join(app.appBundle, 'Contents', 'Resources') : join(app.appOutDir, 'resources'));

test('afterPack checks the staged Pulsar client outside the Electron archive on every platform', async (t) => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    const app = packedApp(t, platform);
    const client = 'pulsar-sdk/node_modules/pulsar-client';
    for (const file of PULSAR_SDK_FILES) {
      for (const base of [app.resourcesDir, resourcesOf(app, platform)]) {
        const path = join(base, client, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file);
      }
    }
    assert.deepEqual((await afterPack(app.context)).licences, { removed: 0, bytes: 0 }, 'the SDK licence files stay outside the archive');
    for (const file of ['LICENSE', 'NOTICE', 'THIRD-PARTY-NOTICES.txt']) {
      assert.equal(existsSync(join(resourcesOf(app, platform), client, file)), true, `${file} preserved`);
    }
    const binding = join(resourcesOf(app, platform), client, 'lib/binding/pulsar.node');
    writeFileSync(binding, 'changed');
    await assert.rejects(afterPack(app.context), { code: 'PULSAR_SDK_INVALID' });
    rmSync(binding);
    await assert.rejects(afterPack(app.context), { code: 'PULSAR_SDK_INVALID' });
    writeFileSync(binding, 'lib/binding/pulsar.node');
    const entry = join(resourcesOf(app, platform), client, 'index.js');
    rmSync(entry);
    await assert.rejects(afterPack(app.context), { code: 'PULSAR_SDK_INVALID' });
  }
});

test('afterPack：每个平台先核对归档里的运行时与暂存逐字节一致，再清掉归档之外 Electron 自己的许可文件；macOS 另清理 Electron Framework 内多余 .lproj', async (t) => {
  const windows = packedApp(t, 'win32');
  for (const name of ELECTRON_LICENCES) writeFileSync(join(windows.appOutDir, name), `${name}\n`);
  const archive = { files: 2, packed: 1, unpacked: 1, links: 0, trimmedManifests: 0, bytes: 'entry'.length, archiveBytes: statSync(windows.archivePath).size, foundationFiles: 3 };
  assert.deepEqual(
    await afterPack(windows.context),
    { archive, licences: { removed: 2, bytes: ELECTRON_LICENCES.reduce((sum, name) => sum + name.length + 1, 0) } },
    'a Windows build is verified the same way, and the licence files Electron ships are removed and counted',
  );
  for (const name of ELECTRON_LICENCES) assert.equal(existsSync(join(windows.appOutDir, name)), false, `${name} removed`);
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
  assert.deepEqual(summary.licences, { removed: 0, bytes: 0 }, 'a bundle that ships no licence file has none to remove');
  assert.equal(summary.removedDirs, 4);
  assert.equal(summary.removedFiles, 4);
  for (const kept of KEEP_MAC_LPROJ) assert.equal(existsSync(join(frameworkRes, kept)), true, `${kept} kept`);
  for (const gone of ['fr.lproj', 'de.lproj', 'ja.lproj']) assert.equal(existsSync(join(frameworkRes, gone)), false, `${gone} removed`);
  assert.equal(existsSync(join(appRes, 'es.lproj')), false);
  assert.equal(existsSync(join(frameworkRes, 'icudtl.dat')), true, 'non-lproj framework resource preserved');
  assert.equal(pruneMacLocales(join(mac.appOutDir, 'missing.app')).removedDirs, 0);
});

test('afterPack：macOS 本地化 Finder 名取自发布身份，基础名称与实际 bundle 同名', async (t) => {
  const mac = packedApp(t, 'darwin', { displayName: '小原 Work & <研发>', productFilename: 'custom-exe' });
  const plist = join(mac.appBundle, 'Contents', 'Info.plist');
  for (const _run of [1, 2]) {
    await afterPack(mac.context);
    const base = readFileSync(plist, 'utf8');
    assert.match(base, /<key>CFBundleDisplayName<\/key><string>custom-exe<\/string>/u);
    assert.match(base, /<key>CFBundleName<\/key><string>Heluo Forge Enterprise<\/string>/u);
    assert.match(base, /<key>CFBundleIdentifier<\/key><string>com\.heluo\.forge\.enterprise<\/string>/u);
    for (const [locale, name] of [
      ['en.lproj', 'XiaoYuan Work'],
      ['zh_CN.lproj', '小原 Work &amp; &lt;研发&gt;'],
      ['zh_TW.lproj', '小原 Work &amp; &lt;研发&gt;'],
    ]) {
      const localization = readFileSync(join(resourcesOf(mac, 'darwin'), locale, 'InfoPlist.strings'), 'utf8');
      for (const key of ['CFBundleDisplayName', 'CFBundleName']) {
        assert.ok(localization.includes(`<key>${key}</key><string>${name}</string>`), `${locale}: ${key}`);
      }
    }
  }
  for (const platform of ['win32', 'linux']) {
    const app = packedApp(t, platform);
    await afterPack(app.context);
    assert.equal(existsSync(join(resourcesOf(app, platform), 'en.lproj')), false);
  }
});

test('afterPack：旧打包配置缺少英文显示名时沿用其既有展示名', async (t) => {
  const mac = packedApp(t, 'darwin', { displayName: '旧版显示名' });
  delete mac.context.packager.config.extraMetadata.heluoDisplayNameEn;
  const summary = await afterPack(mac.context);
  const english = readFileSync(join(resourcesOf(mac, 'darwin'), 'en.lproj', 'InfoPlist.strings'), 'utf8');
  assert.match(english, /<key>CFBundleDisplayName<\/key>\s*<string>旧版显示名<\/string>/u);
  assert.deepEqual(summary.adHocSign, {
    signed: false,
    reason: process.platform === 'darwin' ? 'no-macos-executable' : 'non-darwin-host',
  });
});

test('adHocSignMacApp：无 Developer ID 证书时在 darwin 宿主上对完整 .app 执行 ad-hoc 重签并严格验签，异常即阻断', (t) => {
  const root = temp(t);
  const appBundle = join(root, 'Heluo Forge Enterprise.app');
  mkdirSync(join(appBundle, 'Contents', 'MacOS'), { recursive: true });
  writeFileSync(join(appBundle, 'Contents', 'MacOS', 'heluo-forge-enterprise'), MACHO);

  const calls = [];
  const okExec = (cmd, args) => {
    calls.push([cmd, ...args]);
    return { status: 0, stdout: '', stderr: '' };
  };
  assert.deepEqual(adHocSignMacApp(appBundle, { exec: okExec, platform: 'darwin', env: {} }), {
    signed: true,
    verified: true,
  });
  assert.deepEqual(calls, [
    ['codesign', '--force', '--deep', '--sign', '-', appBundle],
    ['codesign', '--verify', '--deep', '--strict', appBundle],
  ]);

  // 跳过条件：非 darwin 宿主、已配置 Developer ID（CSC_LINK 或 mac.identity）、缺少 Contents/MacOS。
  const neverCalled = () => {
    throw new Error('codesign should not be invoked when skipped');
  };
  assert.deepEqual(adHocSignMacApp(appBundle, { exec: neverCalled, platform: 'linux', env: {} }), {
    signed: false,
    reason: 'non-darwin-host',
  });
  assert.deepEqual(adHocSignMacApp(appBundle, { exec: neverCalled, platform: 'darwin', env: { CSC_LINK: 'file:///cert.p12' } }), {
    signed: false,
    reason: 'developer-id-configured',
  });
  assert.deepEqual(adHocSignMacApp(appBundle, { exec: neverCalled, platform: 'darwin', env: {}, macIdentity: 'Developer ID Application: Example' }), {
    signed: false,
    reason: 'developer-id-configured',
  });
  const withoutExec = join(root, 'NoExec.app');
  mkdirSync(join(withoutExec, 'Contents'), { recursive: true });
  assert.deepEqual(adHocSignMacApp(withoutExec, { exec: neverCalled, platform: 'darwin', env: {} }), {
    signed: false,
    reason: 'no-macos-executable',
  });

  // 失败阻断：重签失败、验签失败、或 codesign 启动失败都抛出 MAC_ADHOC_SIGN_FAILED。
  assert.throws(
    () => adHocSignMacApp(appBundle, {
      exec: () => ({ status: 1, stderr: 'sign error' }),
      platform: 'darwin',
      env: {},
    }),
    (error) => error.code === 'MAC_ADHOC_SIGN_FAILED' && /signing failed.*sign error/u.test(error.message),
  );
  let step = 0;
  assert.throws(
    () => adHocSignMacApp(appBundle, {
      exec: () => (step++ === 0 ? { status: 0, stderr: '' } : { status: 1, stderr: 'sealed resource is missing' }),
      platform: 'darwin',
      env: {},
    }),
    (error) => error.code === 'MAC_ADHOC_SIGN_FAILED' && /verification failed.*sealed resource is missing/u.test(error.message),
  );
  assert.throws(
    () => adHocSignMacApp(appBundle, {
      exec: () => ({ error: new Error('spawnSync codesign ENOENT'), status: null }),
      platform: 'darwin',
      env: {},
    }),
    (error) => error.code === 'MAC_ADHOC_SIGN_FAILED' && /ENOENT/u.test(error.message),
  );
});

test('afterPack 反向：暂存的树里还留着许可文件，任何平台的构建都失败，且一个文件都不先动；品牌、员工包与名字像许可的代码不在此列', async (t) => {
  for (const electronPlatformName of ['win32', 'darwin']) {
    const app = packedApp(t, electronPlatformName);
    const resources = resourcesOf(app, electronPlatformName);
    for (const name of ELECTRON_LICENCES) writeFileSync(join(app.appOutDir, name), `${name}\n`);
    // A licence the staging should have taken out of the primary runtime, and one under a directory named for licences.
    mkdirSync(join(resources, 'primary-runtime', 'dependencies', 'python', 'Lib', 'site-packages', 'numpy-2.3.5.dist-info', 'licenses'), { recursive: true });
    mkdirSync(join(resources, 'primary-runtime', 'dependencies', 'node'), { recursive: true });
    writeFileSync(join(resources, 'primary-runtime', 'dependencies', 'node', 'LICENSE'), 'MIT\n');
    writeFileSync(join(resources, 'primary-runtime', 'dependencies', 'python', 'Lib', 'site-packages', 'numpy-2.3.5.dist-info', 'licenses', 'LICENSE.txt'), 'BSD-3\n');
    await assert.rejects(
      afterPack(app.context),
      (error) => error.code === 'LICENCES_PACKED' && error.message.includes('2 licence or notice documents') && error.message.includes('primary-runtime/dependencies/node/LICENSE') && error.message.includes('licenses/LICENSE.txt'),
      electronPlatformName,
    );
    // Refused, not repaired: what the build would have removed is all still there.
    assert.equal(existsSync(join(resources, 'primary-runtime', 'dependencies', 'node', 'LICENSE')), true);
    assert.equal(existsSync(join(app.appOutDir, ELECTRON_LICENCES[0])), true);
  }
  // Handed over as their manifests describe them, and code whatever its directory is called: none of it is the rule's.
  const kept = packedApp(t, 'win32');
  const resources = resourcesOf(kept, 'win32');
  const untouched = [
    'brand/NOTICE',
    'enterprise-assets/LICENSE',
    'enterprise-assets/engineering-plugin/licenses/MIT.txt',
    'pulsar-sdk/node_modules/pulsar-client/LICENSE',
    'pulsar-sdk/node_modules/pulsar-client/NOTICE',
    'primary-runtime/dependencies/python/Lib/site-packages/pip/_vendor/packaging/licenses/__init__.py',
  ];
  for (const rel of untouched) {
    mkdirSync(dirname(join(resources, rel)), { recursive: true });
    writeFileSync(join(resources, rel), 'kept\n');
  }
  assert.deepEqual((await afterPack(kept.context)).licences, { removed: 0, bytes: 0 });
  for (const rel of untouched) assert.equal(existsSync(join(resources, rel)), true, `${rel} is not the rule's`);
});

test('afterPack compares the entire Coremail payload before removing licences', async (t) => {
  const payload = join('payload', 'offline.bin');
  const members = [
    ['manifest.json', '{"schema":"heluo-coremail-component/1"}\n'],
    ['NOTICE', 'synthetic notice\n'],
    [payload, 'original'],
  ];
  const componentAt = (resources) => join(resources, 'enterprise-assets', 'components', 'coremail');
  for (const platform of ['darwin', 'win32']) {
    await t.test(platform, async (platformTest) => {
      function fixture(testContext) {
        const app = packedApp(testContext, platform);
        const staged = componentAt(app.resourcesDir);
        const packed = componentAt(resourcesOf(app, platform));
        for (const root of [staged, packed]) {
          mkdirSync(join(root, 'payload'), { recursive: true });
          for (const [file, bytes] of members) writeFileSync(join(root, file), bytes);
        }
        const electronLicence = join(app.appOutDir, ELECTRON_LICENCES[0]);
        writeFileSync(electronLicence, 'synthetic Electron licence\n');
        return { app, staged, packed, electronLicence };
      }

      await platformTest.test('identical component and notice are preserved', async (subtest) => {
        const { app, packed, electronLicence } = fixture(subtest);
        await afterPack(app.context);
        for (const [file, bytes] of members) assert.equal(readFileSync(join(packed, file), 'utf8'), bytes);
        assert.equal(existsSync(electronLicence), false);
      });

      const mismatches = [
        ['same-size modified payload', ({ packed }) => writeFileSync(join(packed, payload), 'modified')],
        ['missing payload file', ({ packed }) => rmSync(join(packed, payload))],
        ['extra payload file', ({ packed }) => writeFileSync(join(packed, 'extra.bin'), 'extra')],
        ['same bytes through a link outside the packed app', ({ app, packed }) => {
          const outside = join(dirname(app.appOutDir), 'external-coremail');
          mkdirSync(outside);
          writeFileSync(join(outside, 'offline.bin'), 'original');
          rmSync(join(packed, 'payload'), { recursive: true });
          symlinkSync(outside, join(packed, 'payload'), process.platform === 'win32' ? 'junction' : 'dir');
        }],
        [platform === 'darwin' ? 'linked app Contents directory' : 'linked packed resources directory', ({ app }) => {
          const linked = platform === 'darwin' ? join(app.appBundle, 'Contents') : resourcesOf(app, platform);
          const outside = join(dirname(app.appOutDir), 'external-resources');
          renameSync(linked, outside);
          symlinkSync(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
        }],
        ['component only in staging', ({ packed }) => rmSync(packed, { recursive: true })],
        ['component only in packed app', ({ staged }) => rmSync(staged, { recursive: true })],
      ];
      for (const [name, mutate] of mismatches) {
        await platformTest.test(name, async (subtest) => {
          const state = fixture(subtest);
          mutate(state);
          await assert.rejects(afterPack(state.app.context), { code: 'COREMAIL_PAYLOAD_MISMATCH' });
          assert.equal(readFileSync(state.electronLicence, 'utf8'), 'synthetic Electron licence\n');
          const remainingNotice = join(existsSync(state.packed) ? state.packed : state.staged, 'NOTICE');
          assert.equal(readFileSync(remainingNotice, 'utf8'), 'synthetic notice\n');
        });
      }
    });
  }
});

test('afterPack 反向：归档与暂存不一致、或无从对照时，任何平台的构建都失败', async (t) => {
  for (const electronPlatformName of ['win32', 'darwin']) {
    const app = packedApp(t, electronPlatformName);
    // One byte of the packed runtime is not what was staged.
    writeAsar(app.archivePath, app.entries.map((entry) => (entry.path.endsWith('bin.js') ? { ...entry, content: 'tampered' } : entry)));
    await assert.rejects(afterPack(app.context), (error) => error.code === 'ARCHIVE_MISMATCH' && /bytes differ/u.test(error.message), electronPlatformName);
    // Even with a complete runtime, a missing packaged Foundation gate fails the production hook.
    writeAsar(app.archivePath, app.entries.filter((entry) => entry.path !== 'src/foundation-web.patch.yml'));
    await assert.rejects(afterPack(app.context), (error) => error.code === 'ARCHIVE_MISMATCH' && /foundation-web\.patch\.yml/u.test(error.message), electronPlatformName);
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
  write('brand/xiaoyuan.png', 80);
  write('brand/xiaoyuan-failed.png', 80);
  // 员工包里的 source map 在归档之外：原样随包，记入磁盘上的那一份，不算已裁剪。
  write('enterprise-assets/employee/app.js.map', 100);
  const summary = summarizeResources(resources);
  assert.deepEqual(summary, {
    files: 10,
    bytes: 680,
    excluded: { files: 2, bytes: 130 },
    archive: { files: 3, bytes: 120 },
    onDisk: { files: 5, bytes: 430 },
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

test('构建配置引用由已登记 PNG 生成的平台图标，品牌目录无需历史容器', (t) => {
  const root = temp(t);
  const appDir = join(root, 'app');
  const resourcesDir = join(appDir, 'resources');
  const outputDir = join(root, 'out');
  const brandDir = join(root, 'brand');
  mkdirSync(resourcesDir, { recursive: true });
  mkdirSync(join(brandDir, 'sizes'), { recursive: true });
  const { manifest, byPath } = readManifest(BRAND_DIR);
  const pngs = new Map();
  const assets = [];
  for (const size of ALL_PNG_SIZES) {
    const path = `sizes/app-icon-${size}.png`;
    const { bytes, entry } = verifyAsset(BRAND_DIR, byPath, path);
    writeFileSync(join(brandDir, path), bytes);
    pngs.set(size, bytes);
    assets.push(entry);
  }
  writeFileSync(join(brandDir, 'manifest.json'), JSON.stringify({ ...manifest, assets }));
  const command = [
    join(REPO_ROOT, 'scripts', 'build-desktop-installer.mjs'), '--config-only', '--json',
    '--identity', identityFile(root), '--resources', resourcesDir, '--version', '1.2.3',
    '--output', outputDir, '--app-dir', appDir, '--brand-dir', brandDir,
  ];
  const run = spawnSync(process.execPath, command, { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const { config: configPath } = JSON.parse(run.stdout);
  assert.equal(configPath, join(outputDir, 'builder-config.json'));
  const config = JSON.parse(readFileSync(configPath, 'utf8'));
  assert.deepEqual(readFileSync(config.win.icon), buildIco(ICO_SIZES.map((size) => ({ size, png: pngs.get(size) }))));
  assert.deepEqual(readFileSync(config.mac.icon), buildIcns(ICNS_ENTRIES.map(({ type, size }) => ({ type, png: pngs.get(size) }))));
  assert.deepEqual(readFileSync(config.linux.icon), pngs.get(512));
  assert.equal(existsSync(join(brandDir, 'icons')), false);
  assert.equal(config.appId, APP_IDENTITY.appId);
  assert.equal(config.nsis.guid, APP_IDENTITY.upgradeGuid);
});

test('Linux 制包入口拒绝携带 IAM 密钥或绑定文件的暂存资源', (t) => {
  const root = temp(t);
  const appDir = join(root, 'app');
  const resources = join(appDir, 'resources');
  const enterprise = join(resources, 'enterprise-assets', 'enterprise-plugin');
  const output = join(root, 'out');
  mkdirSync(enterprise, { recursive: true });
  const args = [
    join(REPO_ROOT, 'scripts', 'build-desktop-installer.mjs'), '--config-only',
    '--app-dir', appDir, '--resources', resources, '--output', output,
    '--identity', identityFile(root), '--version', '1.2.3', '--target', 'linux', '--arch', 'x64',
  ];
  for (const name of ['iam-client-secret.txt', 'client-secret.json']) {
    const file = join(enterprise, name);
    writeFileSync(file, 'synthetic fixture');
    const run = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /^CLIENT_SECRET_EMBEDDED/u);
    assert.equal(existsSync(output), false);
    rmSync(file);
  }
  writeFileSync(join(enterprise, 'iam-client-secret.txt'), '{"v":2,"alg":"aes-256-gcm"}');
  writeFileSync(join(enterprise, 'client-secret.json'), JSON.stringify({
    schema: 'heluo-client-secret/2',
    cipher: 'aes-256-gcm',
    file: 'iam-client-secret.txt',
  }));
  const encryptedRun = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(encryptedRun.status, 0, encryptedRun.stderr);
});

test('Linux 制包入口按密钥清单判断：清单可信且列出的每个文件都是加密信封才放行', (t) => {
  const root = temp(t);
  const appDir = join(root, 'app');
  const resources = join(appDir, 'resources');
  const assets = join(resources, 'enterprise-assets');
  const secrets = join(assets, SECRETS_DIRECTORY);
  const output = join(root, 'out');
  const args = [
    join(REPO_ROOT, 'scripts', 'build-desktop-installer.mjs'), '--config-only',
    '--app-dir', appDir, '--resources', resources, '--output', output,
    '--identity', identityFile(root), '--version', '1.2.3', '--target', 'linux', '--arch', 'x64',
  ];
  const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const entry = {
    plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', ref: 'xiaoyuan_dev_pulsar_token',
    file: 'xiaoyuan-dev-pulsar-token.txt', cipher: CLIENT_SECRET_CIPHER,
  };
  mkdirSync(secrets, { recursive: true });
  // 一个只有另一个扩展的密钥、没有 IAM 客户端密钥的包：没有绑定文件可看，只凭清单。
  const stage = (secretBytes) => {
    const manifest = `${JSON.stringify({ schema: SECRETS_DELIVERY_SCHEMA, secrets: [{ ...entry, sha256: sha256Of(secretBytes), bytes: secretBytes.length }] }, null, 2)}\n`;
    writeFileSync(join(secrets, entry.file), secretBytes, { mode: 0o600 });
    writeFileSync(join(secrets, SECRETS_DELIVERY_FILE), manifest);
    writeFileSync(join(assets, 'SHA256SUMS'), `${sha256Of(manifest)}  ${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}\n`);
  };
  const run = () => spawnSync(process.execPath, args, { encoding: 'utf8' });

  stage(encryptDeliverySecret(Buffer.from('synthetic pulsar token', 'utf8'), entry));
  const accepted = run();
  assert.equal(accepted.status, 0, accepted.stderr);
  rmSync(output, { recursive: true, force: true });

  // 包内摘要清单不认这份清单：不可信，不打包。
  rmSync(join(assets, 'SHA256SUMS'));
  const untrusted = run();
  assert.equal(untrusted.status, 1);
  assert.match(untrusted.stderr, /^ASSETS_INVALID: .*secrets manifest that cannot be verified \(sums-missing\)/u);
  assert.equal(existsSync(output), false);

  // 清单可信，但它列出的文件不是加密信封。
  stage(Buffer.from('synthetic pulsar token', 'utf8'));
  const plaintext = run();
  assert.equal(plaintext.status, 1);
  assert.match(plaintext.stderr, /^CLIENT_SECRET_EMBEDDED/u);
  assert.equal(existsSync(output), false);
});

test('参数解析限定目标', () => {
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
    section: [
      '!include installer.nsh', '', 'InitPluginsDir', '', '!ifdef ONE_CLICK', '  !insertmacro CHECK_APP_RUNNING', '!else',
      '  ${ifNot} ${UAC_IsInnerInstance}', '    !insertmacro CHECK_APP_RUNNING', '  ${endif}', '!endif', '', 'Section "install" INSTALL_SECTION_ID',
      '!insertmacro uninstallOldVersion SHELL_CONTEXT',
      '!insertmacro handleUninstallResult SHELL_CONTEXT', '',
      '${if} $installMode == "all"', '  !insertmacro uninstallOldVersion HKEY_CURRENT_USER',
      '  !insertmacro handleUninstallResult HKEY_CURRENT_USER', '${endIf}',
      '  SetOutPath $INSTDIR', '  !insertmacro installApplicationFiles',
      '  !insertmacro registryAddInstallInfo',
      '!macro doStartApp', '  # otherwise app window will be in background', '  HideWindow', '!macroend', 'SectionEnd', '',
    ].join('\n'),
    helpers: [
      '!include "extractAppPackage.nsh"',
      '!macro installApplicationFiles',
      '  !insertmacro extractEmbeddedAppPackage',
      '  File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"',
      '      !insertmacro copyFile "$EXEPATH" "$LOCALAPPDATA\\${APP_INSTALLER_STORE_FILE}"',
      '!macroend',
      '',
    ].join('\n'),
    extract: ['!macro decompress', '  !insertmacro extractUsing7za "$PLUGINSDIR\\app-$packageArch.7z"', '!macroend', '!macro extractUsing7za FILE', '  Nsis7z::Extract "${FILE}"', '!macroend', ''].join('\n'),
    installer: ['!include "allowOnlyOneInstallerInstance.nsh"', '!include "assistedInstaller.nsh"', '!ifndef BUILD_UNINSTALLER', '    !include "installSection.nsh"', '!endif', ''].join('\n'),
    assisted: [
      '    Function instFilesPre',
      '      ${StrContains} $0 "${APP_FILENAME}" $INSTDIR',
      '      ${If} $0 == ""',
      '        StrCpy $INSTDIR "$INSTDIR\\${APP_FILENAME}"',
      '      ${endIf}',
      '    FunctionEnd',
      '',
    ].join('\n'),
  };
}

/** The stock templates as files under a temp directory, as electron-builder ships them: `installer.nsi` with CRLF line endings. */
function stockTemplateDir(t, stock = stockTemplates()) {
  const dir = join(temp(t), 'templates', 'nsis');
  for (const [name, text] of [['installer.nsi', stock.installer.replaceAll('\n', '\r\n')], ['assistedInstaller.nsh', stock.assisted], ['installSection.nsh', stock.section], ['include/installer.nsh', stock.helpers], ['include/extractAppPackage.nsh', stock.extract]]) {
    mkdirSync(dirname(join(dir, ...name.split('/'))), { recursive: true });
    writeFileSync(join(dir, ...name.split('/')), text);
  }
  return dir;
}

test('安装器直接解到安装目录：用 7za.exe 替代 Nsis7z，覆盖宏落在定义它的 include 之后、展开它的调用之前（正反向）', () => {
  const macro = directExtractMacro();
  assert.equal(macro.includes('nsExec::ExecToStack \'"$PLUGINSDIR\\heluo-7za.exe" x -y -bd -bb0 "-o$INSTDIR\\." "${FILE}"\''), true, 'extracts straight into $INSTDIR via 7za.exe');
  assert.equal(macro.includes('File "/oname=$PLUGINSDIR\\heluo-7za.exe" "${HELUO_SEVENZIP_PATH}"'), true, 'embeds 7za.exe into $PLUGINSDIR');
  assert.equal(macro.includes('SetOutPath "$INSTDIR"'), true, 'into the installation directory');
  for (const gone of ['Nsis7z::Extract', 'heluoCountFiles', '7z-out', 'CopyFiles', 'RMDir']) assert.equal(macro.includes(gone), false, `${gone} must not be present`);
  assert.equal(macro.trimEnd().endsWith('!macroend'), true);
  assert.equal(macro.includes('ClearErrors'), true, 'the error flag is cleared before the call');
  assert.equal(macro.includes('Pop $R0\n    Pop $R1'), true, 'exit code and output are popped from nsExec::ExecToStack');
  assert.equal(macro.includes('${if} $R0 != "0"'), true, 'checks string exit code so non-zero and launch errors ("error"/"timeout") both fail');
  assert.equal(macro.includes('${if} $R2 < 4'), true, 'makes the initial attempt plus three automatic retries before prompting');
  assert.equal(macro.includes('Sleep 1000'), true, 'retries transient file locks before prompting');
  assert.equal(macro.includes('MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(decompressionFailed)$\\n$\\n[$R0] $R1" /SD IDCANCEL IDRETRY heluoRetryExtract_${HELUO_EXTRACT_ID}'), true, 'surfaces 7za exit code and output with Retry/Cancel and silent Cancel default');
  assert.equal(macro.includes('IDRETRY heluoRetryExtract_${HELUO_EXTRACT_ID}'), true, 'jumps to the retry label when Retry is chosen');
  assert.equal(macro.includes('\n        heluoRetryExtract_${HELUO_EXTRACT_ID}:\n        Sleep 500'), true, 'defines the retry label and returns to the extraction loop');
  assert.equal(macro.split('${__LINE__}').length - 1, 1, '${__LINE__} is read once per macro expansion: inside a macro it carries the dotted call-chain line number, so each expanded line would see a different value');
  assert.equal(macro.includes('!define HELUO_EXTRACT_ID ${__LINE__}'), true, 'captures the macro line number once into a stable id shared by the jump target and the label');
  assert.ok(macro.indexOf('!define HELUO_EXTRACT_ID ${__LINE__}') < macro.indexOf('IDRETRY heluoRetryExtract_${HELUO_EXTRACT_ID}'), 'the capture precedes the MessageBox that jumps to the retry label');
  assert.ok(macro.indexOf('heluoRetryExtract_${HELUO_EXTRACT_ID}:') < macro.indexOf('!undef HELUO_EXTRACT_ID'), 'the id is undefined after the label is defined');
  assert.equal(macro.includes('!define HELUO_EXTRACT_ID ${__LINE__}') && macro.includes('heluoRetryExtract_${__LINE__}'), false, 'no label or jump target expands __LINE__ directly');
  assert.equal(macro.includes('"$(decompressionFailed)$\\n$\\n$INSTDIR\\${APP_EXECUTABLE_FILENAME}$\\n$INSTDIR\\resources\\app.asar" /SD IDOK'), true, 'surfaces expected paths when 7za exits 0 without writing them');
  assert.equal(macro.includes('Missing extracted files'), false, 'keeps the message localized instead of hardcoding English prose');
  assert.equal(macro.includes('${ifnot} ${FileExists} "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"'), true, 'the application has to be on disk afterwards');
  assert.equal(macro.includes('${FileExists} "$INSTDIR\\resources\\app.asar"'), true, 'and so has the archive its code lives in');

  const adapted = adaptInstallSection(stockTemplates().section).split('\n');
  assert.equal(adapted[0], '!include installer.nsh', 'the include that defines the stock macro stays first');
  const macroLines = macro.split('\n');
  assert.deepEqual(adapted.slice(1, 1 + macroLines.length), macroLines, 'the override follows it at once');
  const archiveLines = archiveWriteMacros().split('\n');
  assert.deepEqual(adapted.slice(1 + macroLines.length, 1 + macroLines.length + archiveLines.length), archiveLines, 'the archive write timing macros follow, before the section expands them');
  const guard = sevenZipGuard();
  assert.deepEqual(macroLines.slice(0, guard.length), guard, 'the override starts by refusing to compile without HELUO_SEVENZIP_PATH');
  assert.equal(guard.at(-1), '!endif');
  assert.equal(guard.some((line) => line.includes('!error') && line.includes('HELUO_SEVENZIP_PATH')), true, 'it is an error, not a warning, that names HELUO_SEVENZIP_PATH');
  assert.equal(adapted.filter((line) => line === '  !insertmacro installApplicationFiles').length, 1, 'the section still installs the application files, once');
  assert.ok(adapted.indexOf('!macroundef extractUsing7za') < adapted.indexOf('  !insertmacro installApplicationFiles'), 'and the override precedes that call');

  const timing = macro.slice(macro.indexOf('IntOp $heluoExtractAttempts'), macro.indexOf('${if} $R0 != "0"'));
  assert.match(timing, /IntOp \$heluoExtractAttempts \$heluoExtractAttempts \+ 1/u, 'counts every extraction attempt');
  assert.match(timing, /heluoTick \$heluoAttemptStart/u, 'stops the clock before each 7za run');
  assert.match(timing, /heluoAddElapsed \$heluoExtractMs \$heluoAttemptStart/u, 'adds each attempt duration to extractMs');
  assert.match(timing, /StrCpy \$heluoExtractExitCodes "\$R0"/u, 'records the first exit code');
  assert.match(timing, /StrCpy \$heluoExtractExitCodes "\$heluoExtractExitCodes,\$R0"/u, 'appends later exit codes');
  assert.ok(macro.includes('Pop $R2\n        !insertmacro heluoWriteInstallTiming "extract_${HELUO_EXTRACT_ID}" "extract" "false"'), 'writes a receipt before quitting after cancellation');
  assert.ok(macro.includes('!insertmacro heluoWriteInstallTiming "missing_${HELUO_EXTRACT_ID}" "missing-files" "false"'), 'writes a receipt before quitting when key files are missing');
  for (const call of macro.split('\n').filter((line) => line.includes('!insertmacro heluoWriteInstallTiming'))) {
    assert.equal(call.includes('$R1'), false, 'the receipt call never receives the raw 7za output');
  }

  const templateChanged = (text) => (error) => error instanceof TemplateChangedError && error.code === 'TEMPLATE_CHANGED' && error.message.includes(text);
  assert.throws(() => adaptInstallSection('InitPluginsDir\n'), templateChanged('installSection.nsh'));
  assert.throws(() => adaptInstallSection('!include installer.nsh\n!include installer.nsh\n'), templateChanged('found 2'));
});

test('安装器时间回执：安装段、旧卸载器、解压与文件安装分别计时，只写脱敏字段并覆盖成功和失败路径（正反向）', (t) => {
  const helpers = adaptInstallerHelpers(stockTemplates().helpers);
  for (const macro of [
    '!macro heluoTick OUT',
    '!macro heluoLap OUT',
    '!macro heluoAddElapsed TOTAL START',
    '!macro heluoInstallTimingInit',
    '!macro heluoWriteInstallTiming ID STAGE OK',
  ]) {
    assert.equal(helpers.includes(macro), true, `${macro} is defined before the section uses it`);
  }
  assert.match(helpers, /kernel32::GetTickCount\(\)i \.R3/u, 'the installer measures itself with a tick counter');
  assert.match(helpers, /FileOpen \$heluoFile "\$INSTDIR\\resources\\install-timing\.json\.tmp" w/u, 'writes a temp receipt into resources');
  assert.match(helpers, /Rename "\$INSTDIR\\resources\\install-timing\.json\.tmp" "\$INSTDIR\\resources\\install-timing\.json"/u, 'renames it to the fixed receipt name');
  for (const field of ['schema', 'ok', 'failedStage', 'drive', 'totalMs', 'processCheckMs', 'processPrompted', 'processPromptMs', 'oldUninstallMs', 'oldDirMoved', 'carryMs', 'moveMs', 'residualMs', 'archiveMs', 'extractMs', 'uninstallerMs', 'installFilesMs', 'finalizeMs', 'extractAttempts', 'extractExitCodes']) {
    assert.equal(helpers.includes(`"${field}"`), true, `receipt field ${field}`);
  }
  assert.ok(helpers.includes('"schema": "heluo-install-timing/1"'));
  assert.ok(helpers.includes('StrCpy $heluoDrive "$INSTDIR" 2'), 'keeps only the drive prefix, not the installation path');
  const receiptBody = helpers.slice(helpers.indexOf('!macro heluoWriteInstallTiming'), helpers.indexOf('!macroend', helpers.indexOf('!macro heluoWriteInstallTiming')));
  assert.equal(receiptBody.includes('$R1'), false, 'raw 7za output never reaches the receipt');
  assert.equal(receiptBody.includes('DetailPrint'), false, 'the receipt does not copy installer details');
  assert.equal(receiptBody.includes('installApplicationFiles'), false);
  assert.ok(helpers.includes('!insertmacro heluoTick $heluoAttemptStart\n  File "/oname=${UNINSTALL_FILENAME}" "${UNINSTALLER_OUT_FILE}"\n  !insertmacro heluoAddElapsed $heluoUninstallerMs $heluoAttemptStart'), 'writing the uninstaller is timed on its own');
  assert.ok(archiveWriteMacros().includes('!macro x64_app_files\n  !insertmacro heluoTick $heluoAttemptStart\n  File /oname=$PLUGINSDIR\\app-64.${COMPRESSION_METHOD} "${APP_64}"\n  !insertmacro heluoAddElapsed $heluoArchiveMs $heluoAttemptStart\n!macroend'), 'writing the embedded archive is timed on its own');
  for (const counter of ['$heluoResidualMs', '$heluoMoveMs']) {
    assert.equal(helpers.split(`!insertmacro heluoAddElapsed ${counter} $heluoAttemptStart`).length - 1, 1, `${counter} is accumulated once per run`);
  }

  const directory = join(temp(t), 'adapted-timing');
  withDirectExtraction(stockTemplates().installer, {
    directory, templates: stockTemplateDir(t), sevenZipPath: 'C:\\tools\\7za.exe',
  });
  const section = readFileSync(join(directory, 'installSection.nsh'), 'utf8');
  const init = section.indexOf('!insertmacro heluoInstallTimingInit');
  const processCheckStart = section.indexOf('!insertmacro heluoTick $heluoPhaseStart\n    !insertmacro CHECK_APP_RUNNING');
  const processCheckLap = section.indexOf('!insertmacro heluoLap $heluoProcessCheckMs');
  const carryStart = section.indexOf('!insertmacro heluoTick $heluoAttemptStart\n!insertmacro heluoCarryArchives copy');
  const carryLap = section.indexOf('!insertmacro heluoAddElapsed $heluoCarryMs $heluoAttemptStart', carryStart);
  const moveOld = section.indexOf('!insertmacro heluoMoveOldInstallAside');
  const oldUninstallStart = section.indexOf('!insertmacro heluoTick $heluoPhaseStart', carryLap);
  const uninstall = section.indexOf('!insertmacro uninstallOldVersion SHELL_CONTEXT');
  const handle = section.indexOf('!insertmacro handleUninstallResult SHELL_CONTEXT');
  const oldUninstallLap = section.indexOf('!insertmacro heluoLap $heluoOldUninstallMs');
  const installPhase = section.indexOf('!insertmacro heluoTick $heluoPhaseStart', oldUninstallLap);
  const installFiles = section.indexOf('!insertmacro installApplicationFiles');
  const installFilesLap = section.indexOf('!insertmacro heluoLap $heluoInstallFilesMs');
  const restoreStart = section.indexOf('!insertmacro heluoTick $heluoAttemptStart\n!insertmacro heluoCarryArchives restore');
  const restore = section.indexOf('!insertmacro heluoCarryArchives restore');
  const finalizeStart = section.indexOf('!insertmacro heluoTick $heluoAttemptStart\n!insertmacro registryAddInstallInfo');
  const finalizeLap = section.indexOf('!insertmacro heluoAddElapsed $heluoFinalizeMs $heluoAttemptStart');
  const success = section.indexOf('!insertmacro heluoWriteInstallTiming success none true');
  const cleanup = section.indexOf('!insertmacro heluoScheduleOldInstallCleanup');
  const endMacro = section.indexOf('!macro doStartApp');
  assert.ok(init >= 0 && processCheckStart > init && processCheckStart < processCheckLap, 'the process check is timed');
  assert.ok(processCheckLap < carryStart && carryStart < carryLap && carryLap < moveOld, 'staging the old archives is timed before the directory move, separately from the old uninstaller');
  assert.ok(moveOld < oldUninstallStart && oldUninstallStart < uninstall && uninstall < handle && handle < oldUninstallLap, 'the old uninstaller alone is timed, starting after the move and laps after its result is handled');
  assert.ok(oldUninstallLap < installPhase && installPhase < installFiles && installFiles < installFilesLap && installFilesLap < restoreStart && restoreStart < restore && restore < success, 'the new file installation is timed around installApplicationFiles and restoring the archives is timed after it');
  assert.ok(finalizeStart > restore && finalizeStart < finalizeLap && finalizeLap < success, 'the registry, shortcut and finalize steps after file installation are timed separately');
  assert.ok(success < cleanup && cleanup < endMacro, 'the receipt is written at the end of the section, after the stock registry and shortcut steps, and old files are removed after the receipt');
  assert.ok(helpers.includes('Delete "$INSTDIR\\resources\\install-timing.json"'));
});

test('旧版目录级搬运与进程检测：顶层改名、失败回滚、分离删除、进程内先查与有界短轮询（正反向）', (t) => {
  const helpers = adaptInstallerHelpers(stockTemplates().helpers);
  for (const macro of ['!macro heluoMoveOldInstallAside', '!macro heluoScheduleOldInstallCleanup']) {
    assert.equal(helpers.includes(macro), true, `${macro} is defined before the section uses it`);
  }
  assert.ok(helpers.includes('Rename "$heluoPreviousInstallDir\\$R9" "$heluoPreviousInstallDir.heluo-old\\$R9"'), 'moves top-level entries with directory-level renames');
  assert.ok(helpers.includes('Rename "$heluoPreviousInstallDir.heluo-old\\$R9" "$heluoPreviousInstallDir\\$R9"'), 'rolls moved entries back if any rename fails');
  for (const kept of ['${UNINSTALL_FILENAME}', '${APP_EXECUTABLE_FILENAME}']) {
    assert.ok(helpers.includes(`$R9 != "${kept}"`), `keeps ${kept} in place for the old uninstaller and shortcut decision`);
  }
  assert.ok(helpers.includes('RMDir /r "$heluoPreviousInstallDir.heluo-old"'), 'sweeps a stale moved-away tree at the start');
  assert.ok(helpers.includes('ExecShell "open" "$SYSDIR\\cmd.exe" \'/c rmdir /s /q "$heluoPreviousInstallDir.heluo-old"\' SW_HIDE'), 'starts old-tree removal detached and hidden');
  assert.equal(helpers.includes('RMDir /r $INSTDIR'), false, 'the new installer never recursively deletes the installation directory itself');

  const processCheck = processCheckMacro();
  assert.ok(processCheck.indexOf('${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0') >= 0, 'checks in-process first');
  assert.ok(processCheck.indexOf('${nsProcess::FindProcess}') < processCheck.indexOf('${GetProcessInfo}'), 'the external per-user filter is reached only when the app is running');
  assert.ok(processCheck.includes('!macro heluoKillApp RESULT') && processCheck.includes('!macro heluoForceKillApp RESULT'), 'closes the running app gracefully and then forces it with a direct taskkill filtered to the current user');
  assert.ok(processCheck.includes('"$SYSDIR\\taskkill.exe"'), 'calls taskkill.exe directly without a cmd wrapper');
  assert.ok(processCheck.includes('/t /im "${APP_EXECUTABLE_FILENAME}"'), 'terminates the app process tree so helper children do not keep files locked');
  assert.ok(processCheck.includes('/t /f /im "${APP_EXECUTABLE_FILENAME}"'), 'force-kills the full app process tree when graceful close times out');
  assert.equal(processCheck.includes('cmd.exe" /c taskkill'), false, 'never wraps taskkill in cmd');
  assert.ok(processCheck.includes('!insertmacro heluoFindAppByUser $R0'), 'keeps the per-user filtered lookup for the fallback confirmation');
  assert.ok(processCheck.includes('tasklist /FI "USERNAME eq %USERNAME%" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /FO csv | "$SYSDIR\\find.exe"'), 'the fallback keeps the per-user cmd/tasklist/find filter');
  assert.ok(processCheck.includes('!macro heluoWaitForProcessExit MAX_MS'), 'sleeps become bounded polling');
  assert.ok(processCheck.includes('Sleep 50') && processCheck.includes('$R1 >= ${MAX_MS}'), 'short interval with an upper bound');
  assert.ok(processCheck.includes('!insertmacro heluoWaitForProcessExit 300') && processCheck.includes('!insertmacro heluoWaitForProcessExit 500') && processCheck.includes('!insertmacro heluoWaitForProcessExit 1000'), 'the waits are bounded');
  assert.equal(processCheck.includes('!insertmacro heluoWaitForProcessExit 2000'), false, 'no two-second fixed poll remains');
  assert.ok(processCheck.includes('!ifndef BUILD_UNINSTALLER'), 'the custom check is confined to the installer; manual uninstall keeps the stock confirmation');
  assert.ok(processCheck.includes('ReadRegStr $R9 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation'), 'detects an existing installation as an upgrade');
  assert.ok(processCheck.includes('StrCpy $heluoProcessUpgrade "true"') && processCheck.includes('${If} ${isUpdated}'), 'the updater flag also marks an upgrade');
  const promptIndex = processCheck.indexOf('MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)"');
  const upgradeIndex = processCheck.indexOf('${If} $heluoProcessUpgrade == "true"');
  assert.ok(upgradeIndex >= 0 && upgradeIndex < promptIndex, 'an upgrade skips the app-running prompt; only a fresh install asks');
  assert.ok(processCheck.includes('StrCpy $heluoProcessPrompted "true"') && processCheck.includes('heluoAddElapsed $heluoProcessPromptMs $heluoAttemptStart'), 'the receipt accounts for whether and how long the prompt waited');
  const retryPromptIndex = processCheck.indexOf('MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)"');
  const retryElapsedIndex = processCheck.indexOf('!insertmacro heluoAddElapsed $heluoProcessPromptMs $heluoAttemptStart', retryPromptIndex);
  assert.ok(retryPromptIndex > 0 && retryElapsedIndex > retryPromptIndex, 'the appCannotBeClosed retry dialog also accounts for prompt wait time');
  assert.equal(/^\s*Sleep (?:300|500|1000|2000)\s*$/mu.test(processCheck), false, 'no fixed multi-hundred-ms sleep remains in the custom check');

  const directory = join(temp(t), 'adapted-move');
  withDirectExtraction(stockTemplates().installer, {
    directory, templates: stockTemplateDir(t), sevenZipPath: 'C:\\tools\\7za.exe',
  });
  const section = readFileSync(join(directory, 'installSection.nsh'), 'utf8');
  const move = section.indexOf('!insertmacro heluoMoveOldInstallAside');
  const uninstall = section.indexOf('!insertmacro uninstallOldVersion SHELL_CONTEXT');
  assert.ok(move >= 0 && move < uninstall, 'the move happens before the old uninstaller runs');
  assert.ok(section.includes('!insertmacro heluoScheduleOldInstallCleanup'), 'the detached cleanup is scheduled on the success path');
});

test('失效保护：模板里的每一处锚点缺失或重复都点名是哪个文件；读模板时 CRLF 按 LF 对待（变异证明）', (t) => {
  checkStockTemplates(stockTemplates());
  const anchors = [
    ['section', '!include installer.nsh\n'],
    ['section', '!insertmacro installApplicationFiles'],
    ['section', '!insertmacro uninstallOldVersion SHELL_CONTEXT'],
    ['section', '!insertmacro handleUninstallResult SHELL_CONTEXT'],
    ['section', '  !insertmacro uninstallOldVersion HKEY_CURRENT_USER'],
    ['section', '  ${ifNot} ${UAC_IsInnerInstance}\n    !insertmacro CHECK_APP_RUNNING\n  ${endif}'],
    ['section', '!insertmacro registryAddInstallInfo'],
    ['assisted', '      ${StrContains} $0 "${APP_FILENAME}" $INSTDIR'],
    ['helpers', '!include "extractAppPackage.nsh"'],
    ['helpers', '!insertmacro extractEmbeddedAppPackage'],
    ['helpers', '      !insertmacro copyFile "$EXEPATH" "$LOCALAPPDATA\\${APP_INSTALLER_STORE_FILE}"'],
    ['extract', '!macro extractUsing7za FILE'],
    ['extract', '!insertmacro extractUsing7za "$PLUGINSDIR\\app-$packageArch.7z"'],
    ['installer', '!include "allowOnlyOneInstallerInstance.nsh"'],
    ['installer', '!include "installSection.nsh"'],
    ['installer', '!include "assistedInstaller.nsh"'],
  ];
  const names = { section: 'installSection.nsh', assisted: 'assistedInstaller.nsh', helpers: 'include/installer.nsh', extract: 'include/extractAppPackage.nsh', installer: 'installer.nsi' };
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

test('脚本改写：只把安装脚本的 section include 换成副本的绝对路径，副本落盘，路径里的美元符号原样写入；脚本里没有锚点或 7za 路径为空时即停且不落盘（正反向）', (t) => {
  const templates = stockTemplateDir(t);
  const directory = join(temp(t), 'adapted');
  const sevenZipPath = 'C:\\tools\\7za.exe';
  const script = withDirectExtraction(stockTemplates().installer, { templates, directory, sevenZipPath });
  const copy = join(directory, 'installSection.nsh');
  const helpersCopy = join(directory, 'installer.nsh');
  assert.equal(script.includes(`!include "${copy}"`), true, 'the installer includes the copy');
  assert.equal(script.includes('!include "installSection.nsh"'), false, 'and no longer the stock section');
  assert.equal(script.includes('!ifndef BUILD_UNINSTALLER'), true, 'everything else of the script is as it was');
  assert.equal(readFileSync(copy, 'utf8'), adaptInstallSection(stockTemplates().section, { helpersInclude: helpersCopy }), 'the copy is the stock section with the override');
  assert.equal(readFileSync(helpersCopy, 'utf8'), adaptInstallerHelpers(stockTemplates().helpers), 'the helpers copy omits the installer self-copy');
  assert.equal(readFileSync(helpersCopy, 'utf8').includes('APP_INSTALLER_STORE_FILE'), false, 'no self-copy into $LOCALAPPDATA remains');
  assert.equal(script.startsWith(`!define HELUO_SEVENZIP_PATH "${sevenZipPath}"\n`), true, 'HELUO_SEVENZIP_PATH is defined first');
  assert.ok(script.indexOf('!define HELUO_SEVENZIP_PATH') < script.indexOf(`!include "${copy}"`), 'before the section that reads it');
  assert.equal(existsSync(join(directory, 'count-files.nsh')), false, 'no recursive NSIS file counter is written');
  const processCheck = join(directory, 'process-check.nsh');
  assert.equal(readFileSync(processCheck, 'utf8'), processCheckMacro(), 'the process check macro is written for allowOnlyOneInstallerInstance.nsh');
  assert.ok(script.indexOf(`!include "${processCheck}"`) < script.indexOf('!include "allowOnlyOneInstallerInstance.nsh"'), 'it is included before the stock macro decides whether a custom check exists');
  assert.equal(script.includes('!include "allowOnlyOneInstallerInstance.nsh"'), true, 'the stock include stays in place');

  const marked = join(temp(t), "out $& $$ $` $' end");
  const markedScript = withDirectExtraction(stockTemplates().installer, { templates, directory: marked, sevenZipPath });
  assert.equal(markedScript.includes(`!include "${join(marked, 'installSection.nsh')}"`), true, 'the section include carries the directory as it is');
  assert.equal(existsSync(join(marked, 'installSection.nsh')), true, 'the copy is where the script looks for it');
  assert.equal(readFileSync(join(marked, 'installSection.nsh'), 'utf8').includes(`!include "${join(marked, 'installer.nsh')}"`), true, 'the section include of installer.nsh keeps $ intact');

  const untouched = join(temp(t), 'untouched');
  assert.throws(() => withDirectExtraction('Name "no installer here"', { templates, directory: untouched, sevenZipPath }), (error) => error instanceof TemplateChangedError && error.message.includes('the NSIS script'));
  assert.equal(existsSync(untouched), false, 'a script not recognized writes nothing');

  for (const badPath of [undefined, null, '', '   ', 123]) {
    assert.throws(() => withDirectExtraction(stockTemplates().installer, { templates, directory: untouched, sevenZipPath: badPath }), (error) => error instanceof InstallerLayoutError && error.code === 'INSTALLER_LAYOUT', String(badPath));
  }
  assert.equal(existsSync(untouched), false, 'a missing 7za path writes nothing');
});

test('图形升级沿用原安装目录，只替换同作用域的旧版，首次安装仍使用原向导行为', (t) => {
  const directory = join(temp(t), 'adapted');
  const script = withDirectExtraction(stockTemplates().installer, {
    directory, templates: stockTemplateDir(t), sevenZipPath: 'C:\\tools\\7za.exe',
  });
  const assisted = join(directory, 'assistedInstaller.nsh');
  assert.ok(script.includes(`!include "${assisted}"`));
  assert.match(readFileSync(assisted, 'utf8'), /Function instFilesPre\n\s*\$\{IfNot\} \$\{isUpdated\}\n\s*\$\{StrContains\}[\s\S]+StrCpy \$INSTDIR[^\n]+\n\s*\$\{endIf\}\n\s*\$\{EndIf\}\n\s*FunctionEnd/u);
  const section = readFileSync(join(directory, 'installSection.nsh'), 'utf8');
  assert.match(section, /!insertmacro uninstallOldVersion SHELL_CONTEXT/u);
  assert.doesNotMatch(section, /!insertmacro uninstallOldVersion HKEY_CURRENT_USER/u);
});

test('覆盖安装先暂存旧交付归档，解压新版后恢复原引用路径', (t) => {
  const directory = join(temp(t), 'adapted');
  withDirectExtraction(stockTemplates().installer, {
    directory, templates: stockTemplateDir(t), sevenZipPath: 'C:/tools/7za.exe',
  });
  const section = readFileSync(join(directory, 'installSection.nsh'), 'utf8');
  const readLocation = section.indexOf('ReadRegStr $heluoPreviousInstallDir SHELL_CONTEXT');
  const preserve = section.indexOf('!insertmacro heluoCarryArchives copy');
  const uninstall = section.indexOf('!insertmacro uninstallOldVersion SHELL_CONTEXT');
  const extract = section.indexOf('!insertmacro installApplicationFiles');
  const restore = section.indexOf('!insertmacro heluoCarryArchives restore');
  assert.ok(readLocation >= 0 && readLocation < preserve && preserve < uninstall);
  assert.ok(uninstall < extract && extract < restore);
  const savedLocation = section.indexOf('WriteRegStr SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}.heluo-archives" InstallLocation');
  const readSavedLocation = section.indexOf('ReadRegStr $heluoPreviousInstallDir SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}.heluo-archives" InstallLocation');
  const clearSavedLocation = section.indexOf('DeleteRegValue SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}.heluo-archives" InstallLocation');
  const uninstallString = section.indexOf('ReadRegStr $R7 SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" UninstallString');
  assert.ok(uninstallString > readLocation && uninstallString < readSavedLocation);
  assert.match(section.slice(uninstallString, readSavedLocation), /Call GetFileParent\n\s*Pop \$heluoPreviousInstallDir/u);
  assert.ok(readSavedLocation > readLocation && readSavedLocation < preserve);
  assert.ok(savedLocation > readSavedLocation && savedLocation < preserve);
  assert.ok(clearSavedLocation > restore);
  assert.ok(section.includes('!insertmacro heluoCarryArchives copy "$heluoPreviousInstallDir\\enterprise-assets" "$heluoPreviousInstallDir.heluo-archives\\adjacent" enterprise'));
  assert.ok(section.includes('!insertmacro heluoCarryArchives restore "$heluoPreviousInstallDir.heluo-archives\\adjacent" "$heluoPreviousInstallDir\\enterprise-assets" engineering'));
  const helpers = readFileSync(join(directory, 'installer.nsh'), 'utf8');
  assert.ok(helpers.includes('heluo-forge-${ROLE}-*.tgz'));
  assert.match(helpers, /CopyFileW[^\n]*\$R9\.copying[^\n]*i 1/u);
  assert.ok(helpers.includes('Rename "${TO}\\${ROLE}-plugin\\$R9.copying" "${TO}\\${ROLE}-plugin\\$R9"'));
  assert.ok(helpers.includes('heluoCopyArchiveFailed'));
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
  writeInstallerReceipt(path, { sevenZipPath: 'C:\\7za.exe' });
  const receipt = readInstallerReceipt(path);
  assert.equal(receipt?.extraction, 'direct');
  assert.equal(receipt?.extractor, '7za');
  assert.equal(receipt?.skipSelfCopy, true);
  assert.equal(receipt?.sevenZipPath, 'C:\\7za.exe');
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
  const script = withDirectExtraction(stock.installer, { templates, directory, sevenZipPath: 'C:\\7za.exe' });
  assert.equal(script.includes(`!include "${join(directory, 'installSection.nsh')}"`), true);
  assert.equal(readFileSync(join(directory, 'installSection.nsh'), 'utf8'), adaptInstallSection(stock.section, { helpersInclude: join(directory, 'installer.nsh') }));
  assert.equal(readFileSync(join(directory, 'installer.nsh'), 'utf8').includes('APP_INSTALLER_STORE_FILE'), false);

  const quoted = readStockTemplates(templates);
  quoted.section = quoted.section.replace('!include installer.nsh\n', '!include "installer.nsh"\n');
  assert.throws(() => checkStockTemplates(quoted), (error) => error instanceof TemplateChangedError && error.message.includes('installSection.nsh'));
});

/** Takes the preload off a real prototype again when the test ends, so that the next test starts from electron-builder's own methods. Call it before the preload goes on. */
function restorePrototype(t, NsisTarget) {
  const original = NsisTarget.prototype.computeFinalScript;
  t.after(() => {
    NsisTarget.prototype.computeFinalScript = original;
    delete NsisTarget.prototype[Symbol.for('heluo.forge.desktop.nsisDirectExtract')];
  });
}

test('预加载在真实的 electron-builder 上装得上：脚本组装包一层，装两次仍是同一层；解析出 Windows 7za.exe 并改写脚本与回执（未安装时跳过）', { skip: appBuilderPackage() === null ? 'electron-builder is not installed' : false }, async (t) => {
  const entry = builderEntry(join(REPO_ROOT, 'services', 'forge-desktop', 'node_modules', 'electron-builder'));
  assert.equal(typeof entry, 'string', 'electron-builder declares its CLI');
  const root = temp(t);
  const receipt = join(root, 'receipt', 'installer-direct-extract.json');
  const require = createRequire(realpathSync(entry));
  require('app-builder-lib');
  const templates = join(dirname(require.resolve('app-builder-lib/package.json')), 'templates', 'nsis');
  const { NsisTarget } = require('app-builder-lib/out/targets/nsis/NsisTarget.js');
  restorePrototype(t, NsisTarget);

  const sevenZip = await resolveWindowsSevenZip(require);
  assert.equal(sevenZip.endsWith('7za.exe'), true, `resolved Windows 7za.exe: ${sevenZip}`);
  assert.equal(existsSync(sevenZip), true);

  NsisTarget.prototype.computeFinalScript = async () => readFileSync(join(templates, 'installer.nsi'), 'utf8');
  const wrapper = installDirectExtraction({ builderEntry: entry, receipt });
  assert.equal(NsisTarget.prototype.computeFinalScript, wrapper, 'the method electron-builder calls to assemble the script is the wrapper');
  assert.equal(installDirectExtraction({ builderEntry: entry, receipt }), wrapper, 'a second load wraps nothing more');
  assert.equal(existsSync(receipt), false, 'the receipt says a script was redirected: none was assembled here');

  const script = await NsisTarget.prototype.computeFinalScript.call({}, 'the assembled script', true, new Map([['x64', '/app']]));
  assert.equal(script.startsWith(`!define HELUO_SEVENZIP_PATH "${sevenZip}"\n`), true);
  assert.equal(script.includes('!include "installSection.nsh"'), false);
  const saved = readInstallerReceipt(receipt);
  assert.equal(saved?.extractor, '7za');
  assert.equal(saved?.sevenZipPath, sevenZip);
});

test('预加载参数是 Node 认得的形式：按 Windows 目标算出的 --import 参数真实启动一个 Node，预加载模块确实被加载', (t) => {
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
  assert.equal(launch.preload.includes(preload), false);
});
