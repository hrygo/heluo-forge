/**
 * Download site layout and update feed tests (CORP-DSH-PLAN-026 §4.0).
 *
 * The site package is unzipped at the root of the intranet download site, so
 * every path these functions produce is a path a terminal or a browser then
 * requests. The manifests are read back by the shell's own parser: the build
 * side and the updater must agree on names, fields and digests, and a test that
 * only compared strings would prove neither.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  ARCHIVE_ROLES,
  CHANNEL_RE,
  debArchOf,
  INSTALLER_ROLES,
  installerName,
  manifestNameFor,
  OPTIONAL_ROLES,
  planSite,
  renderLinuxManifest,
  renderSiteIndex,
  renderSums,
  renderYamlManifest,
  SITE_INSTALLER_ROLES,
  siteArchiveName,
  versionOfTag,
} from '../scripts/lib/desktop-update-feed.mjs';
import { parseUpdateManifest } from '../services/forge-desktop/src/updater.mjs';
import { ASSET_NAME } from '../scripts/upload-draft-release.mjs';

const VERSION = '0.1.25';
const RELEASE_DATE = '2026-12-02T03:04:05.000Z';
const sha512Of = (text) => createHash('sha512').update(text).digest('base64');

test('versionOfTag：只认 v 前缀的严格 SemVer 2.0.0，其余一律 null', () => {
  assert.equal(versionOfTag('v0.1.25'), VERSION);
  assert.equal(versionOfTag('v1.2.3-rc.1'), '1.2.3-rc.1');
  // 构建元数据不是发布 tag：与员工包构建用的是同一条严格规则。
  assert.equal(versionOfTag('v1.2.3+build.5'), null);
  for (const tag of ['0.1.25', 'vv1.2.3', 'v1.2', 'v1.2.3.4', 'v01.2.3', 'v1.2.3-', 'v1.2.3 ', 'V1.2.3', '', undefined, null]) {
    assert.equal(versionOfTag(tag), null, `tag=${JSON.stringify(tag)}`);
  }
});

test('installerName：每种产物的文件名都是流水线搬进上传目录的那些 glob 能接住的', () => {
  const names = {
    exe: installerName('exe', { version: VERSION }),
    blockmap: installerName('blockmap', { version: VERSION }),
    dmg: installerName('dmg', { version: VERSION }),
    'deb-amd64': installerName('deb-amd64', { version: VERSION }),
    'deb-arm64': installerName('deb-arm64', { version: VERSION }),
  };
  assert.deepEqual(names, {
    exe: 'heluo-forge-enterprise-0.1.25-setup-x64.exe',
    blockmap: 'heluo-forge-enterprise-0.1.25-setup-x64.exe.blockmap',
    dmg: 'heluo-forge-enterprise-0.1.25-arm64.dmg',
    'deb-amd64': 'heluo-forge-enterprise-0.1.25-amd64.deb',
    'deb-arm64': 'heluo-forge-enterprise-0.1.25-arm64.deb',
  });
  // The workflow moves files by glob; a name a glob does not take never reaches the draft.
  for (const name of [names.exe, names.blockmap, names.dmg, names['deb-amd64'], names['deb-arm64']]) {
    assert.equal(ASSET_NAME.test(name), true, `${name} is a safe asset name`);
  }
  for (const [kind, version] of [['exe', '1.2.3'], ['exe', '1.2.3-rc.1'], ['dmg', '1.2.3']]) {
    assert.equal(installerName(kind, { version }).includes(version), true);
  }
  assert.throws(() => installerName('exe', { version: '0.1.25\n' }), /version/u);
  assert.throws(() => installerName('no-such-kind', { version: VERSION }), /kind/u);
});

test('debArchOf：x64 对应 amd64、arm64 对应 arm64，其余没有对应的 deb', () => {
  assert.equal(debArchOf('x64'), 'amd64');
  assert.equal(debArchOf('arm64'), 'arm64');
  assert.equal(debArchOf('ia32'), null);
  assert.equal(debArchOf(undefined), null);
});

test('siteArchiveName 与通道名：都是上传与路径两处都接受的安全名字', () => {
  assert.equal(siteArchiveName('v0.1.25'), 'heluo-forge-site-v0.1.25.zip');
  assert.equal(ASSET_NAME.test(siteArchiveName('v0.1.25-rc.1')), true);
  assert.throws(() => siteArchiveName('0.1.25'), /tag/u);
  assert.equal(CHANNEL_RE.test('stable'), true);
  assert.equal(CHANNEL_RE.test('canary-2'), true);
  for (const channel of ['Stable', '../stable', 'sta ble', '', '-stable']) assert.equal(CHANNEL_RE.test(channel), false, channel);
  assert.deepEqual(
    ['win32', 'darwin', 'linux'].map((platform) => manifestNameFor(platform)),
    ['latest.yml', 'latest-mac.yml', 'latest-linux.json'],
  );
});

test('renderYamlManifest：壳的解析器读回版本、文件名、SHA-512 与大小（Windows 与 macOS）', () => {
  const exe = Buffer.from('fake windows installer');
  const dmg = Buffer.from('fake macOS image');
  const win = renderYamlManifest({ version: VERSION, fileName: installerName('exe', { version: VERSION }), sha512: sha512Of(exe), size: exe.length, releaseDate: RELEASE_DATE });
  const mac = renderYamlManifest({ version: VERSION, fileName: installerName('dmg', { version: VERSION }), sha512: sha512Of(dmg), size: dmg.length, releaseDate: RELEASE_DATE });
  const parsedWin = parseUpdateManifest(win, 'win32');
  assert.equal(parsedWin.version, VERSION);
  assert.equal(parsedWin.path, 'heluo-forge-enterprise-0.1.25-setup-x64.exe');
  assert.equal(parsedWin.sha512, sha512Of(exe));
  assert.equal(parsedWin.size, exe.length);
  assert.equal(parsedWin.forceUpdate, false);
  assert.equal(parsedWin.minSupportedVersion, null);
  const parsedMac = parseUpdateManifest(mac, 'darwin');
  assert.equal(parsedMac.version, VERSION);
  assert.equal(parsedMac.path, 'heluo-forge-enterprise-0.1.25-arm64.dmg');
  assert.equal(parsedMac.sha512, sha512Of(dmg));
  // electron-builder 的清单形态：顶层 path/sha512 与 files 首项一致，releaseDate 带引号。
  assert.match(win, /^version: 0\.1\.25\nfiles:\n  - url: [^\n]+\n    sha512: [^\n]+\n    size: \d+\npath: [^\n]+\nsha512: [^\n]+\nreleaseDate: '[^']+'\n$/u);
  assert.match(win, new RegExp(`releaseDate: '${RELEASE_DATE}'`, 'u'));
  // 日期先验后引：不合规的日期不进清单，引号也救不了它。
  const valid = { version: VERSION, fileName: installerName('exe', { version: VERSION }), sha512: sha512Of(exe), size: exe.length };
  assert.throws(() => renderYamlManifest({ ...valid, releaseDate: 'not a date' }), /releaseDate/u);
  assert.throws(() => renderYamlManifest({ ...valid, releaseDate: 20261202 }), /releaseDate/u);
});

test('renderLinuxManifest：壳按本机架构读回对应的 deb，两个架构各有自己的文件名与摘要', () => {
  const amd64 = Buffer.from('fake amd64 deb');
  const arm64 = Buffer.from('fake arm64 deb, other bytes');
  const text = renderLinuxManifest({
    version: VERSION,
    releaseDate: RELEASE_DATE,
    files: {
      amd64: { fileName: installerName('deb-amd64', { version: VERSION }), sha512: sha512Of(amd64), size: amd64.length },
      arm64: { fileName: installerName('deb-arm64', { version: VERSION }), sha512: sha512Of(arm64), size: arm64.length },
    },
  });
  const x64 = parseUpdateManifest(text, 'linux', 'x64');
  assert.equal(x64.version, VERSION);
  assert.equal(x64.path, 'heluo-forge-enterprise-0.1.25-amd64.deb');
  assert.equal(x64.sha512, sha512Of(amd64));
  assert.equal(x64.size, amd64.length);
  const aarch64 = parseUpdateManifest(text, 'linux', 'arm64');
  assert.equal(aarch64.path, 'heluo-forge-enterprise-0.1.25-arm64.deb');
  assert.equal(aarch64.sha512, sha512Of(arm64));
  // 两个架构都要给：少一个是残缺的清单，不生成。
  assert.throws(() => renderLinuxManifest({ version: VERSION, releaseDate: RELEASE_DATE, files: { amd64: { fileName: 'a.deb', sha512: 'a==', size: 1 } } }), /arm64/u);
  assert.throws(() => renderLinuxManifest({ version: VERSION, releaseDate: RELEASE_DATE, files: { amd64: { fileName: '../a.deb', sha512: 'a==', size: 1 }, arm64: { fileName: 'b.deb', sha512: 'b==', size: 1 } } }), /fileName/u);
  // JSON 里的日期就是日期本身：引号只是 YAML 清单的需要，带进 JSON 就成了值的一部分。
  assert.equal(JSON.parse(text).releaseDate, RELEASE_DATE);
  assert.deepEqual(Object.keys(JSON.parse(text).files), ['amd64', 'arm64']);
  assert.throws(() => renderLinuxManifest({ version: VERSION, releaseDate: 'not a date', files: { amd64: { fileName: 'a.deb', sha512: 'a==', size: 1 }, arm64: { fileName: 'b.deb', sha512: 'b==', size: 1 } } }), /releaseDate/u);
});

test('planSite：四端安装包共用通道目录，只有 Windows 更新清单', () => {
  const withFeed = planSite({ version: VERSION, channel: 'stable' });
  assert.equal(withFeed.archiveDir, 'v0.1.25');
  assert.equal(withFeed.feedDir, 'stable');
  assert.equal(withFeed.installersDir, 'stable');
  assert.deepEqual(withFeed.manifests, ['stable/latest.yml']);
  assert.deepEqual(withFeed.feed, ['exe', 'blockmap', 'dmg', 'deb-amd64', 'deb-arm64']);
  assert.deepEqual(withFeed.archive, []);
  assert.equal(withFeed.feed.includes('employee'), false, 'the employee package is not an update artifact');
  for (const role of SITE_INSTALLER_ROLES) assert.equal(withFeed.archive.includes(role), false, `${role} is not stored twice`);

  const withoutFeed = planSite({ version: VERSION, channel: null });
  assert.equal(withoutFeed.feedDir, null);
  assert.equal(withoutFeed.feed.length, 0);
  assert.equal(withoutFeed.manifests.length, 0);
  // 没有更新源时安装包仍要能人工下载：放进版本目录。
  assert.equal(withoutFeed.installersDir, 'v0.1.25');
  assert.deepEqual(withoutFeed.archive, withFeed.archive);
  assert.throws(() => planSite({ version: VERSION, channel: 'Bad Channel' }), /channel/u);
  assert.throws(() => planSite({ version: '0.01.25', channel: 'stable' }), /version/u);
});

test('OPTIONAL_ROLES 都在归档目录里；必需角色缺一个就不是一份完整的发布', () => {
  for (const role of OPTIONAL_ROLES) assert.equal(ARCHIVE_ROLES.includes(role), true, role);
  assert.equal(OPTIONAL_ROLES.includes('blockmap'), false, 'the Windows blockmap is required: the updater diffs against it');
  for (const role of INSTALLER_ROLES) assert.equal(ARCHIVE_ROLES.includes(role), false, `${role} is an installer, not a version-directory asset`);
  assert.equal(OPTIONAL_ROLES.includes('deb-arm64'), false);
});

test('renderSums：sha256sum 能直接核对的两空格格式，按路径排序，自身不在清单里', () => {
  // 输入顺序故意与路径顺序相反：排序是清单自己的事。
  const text = renderSums([
    { path: 'v0.1.25/heluo-forge-employee-assets.zip', sha256: 'a'.repeat(64) },
    { path: 'stable/latest.yml', sha256: 'b'.repeat(64) },
  ]);
  assert.equal(text, `${'b'.repeat(64)}  stable/latest.yml\n${'a'.repeat(64)}  v0.1.25/heluo-forge-employee-assets.zip\n`);
  assert.throws(() => renderSums([{ path: 'SHA256SUMS', sha256: 'a'.repeat(64) }]), /SHA256SUMS/u);
  assert.throws(() => renderSums([{ path: '../escape', sha256: 'a'.repeat(64) }]), /path/u);
  assert.throws(() => renderSums([{ path: 'stable/./x', sha256: 'a'.repeat(64) }]), /path/u);
  assert.throws(() => renderSums([{ path: 'stable//x', sha256: 'a'.repeat(64) }]), /path/u);
  assert.throws(() => renderSums([{ path: '/absolute', sha256: 'a'.repeat(64) }]), /path/u);
  // Windows 写法的分隔符与父目录：在 Linux 上不是一个越界的路径，也不该悄悄变成一个文件名。
  assert.throws(() => renderSums([{ path: 'stable\\..\\x', sha256: 'a'.repeat(64) }]), /path/u);
  assert.throws(() => renderSums([{ path: '', sha256: 'a'.repeat(64) }]), /path/u);
  assert.throws(() => renderSums([{ path: 'ok.txt', sha256: 'zz' }]), /sha256/u);
});

const downloads = [
  { role: 'exe', platform: 'Windows x64', mib: 246, hex: 'a' },
  { role: 'dmg', platform: 'macOS arm64', mib: 313, hex: 'b' },
  { role: 'deb-amd64', platform: 'Linux x64', mib: 230, hex: 'c' },
  { role: 'deb-arm64', platform: 'Linux arm64', mib: 221, hex: 'd' },
];

function downloadFiles(directory) {
  return downloads.map(({ role, mib, hex }) => ({
    role,
    path: `${directory}/${installerName(role, { version: VERSION })}`,
    bytes: mib * 1024 ** 2,
    sha256: hex.repeat(64),
  }));
}

test('renderSiteIndex：按系统与架构选择安装包，下载地址使用 /heluo-forge/ 前缀', () => {
  const icon = readFileSync(new URL('../docs/assets/branding/cyber-long/sizes/app-icon-32.png', import.meta.url));
  const iconHref = `data:image/png;base64,${icon.toString('base64')}`;
  const iconLink = `<link rel="icon" type="image/png" sizes="32x32" href="${iconHref}">`;
  for (const channel of ['stable', null]) {
    const files = downloadFiles(channel ?? `v${VERSION}`);
    const html = renderSiteIndex({ version: VERSION, files, channel, feed: channel !== null, releaseDate: RELEASE_DATE });
    assert.ok(html.includes(iconLink), '浏览器标签页使用内嵌的小原 Work 品牌图标');
    const hrefs = [...html.matchAll(/href="([^"#][^"]*)"/gu)].map(([, href]) => href);
    assert.deepEqual(new Set(hrefs), new Set([
      iconHref,
      ...files.map(({ path }) => `/heluo-forge/${path}`),
      '/heluo-forge/SHA256SUMS',
    ]));
    assert.match(html, /<legend>操作系统<\/legend>/u);
    assert.match(html, /<legend>Linux 处理器架构<\/legend>/u);
    assert.equal([...html.matchAll(/<summary>文件名与 SHA-256<\/summary>/gu)].length, files.length);
    assert.match(html, /<a href="#guide">安装与校验<\/a>/u);
    for (const [index, { path, sha256 }] of files.entries()) {
      assert.ok(html.includes(`href="/heluo-forge/${path}" download`), path);
      assert.ok(html.includes(path.split('/').at(-1)));
      assert.ok(html.includes(`${downloads[index].mib} MiB`));
      assert.ok(html.includes(downloads[index].platform));
      assert.ok(html.includes(sha256));
    }
    assert.match(html, /Get-FileHash\s+\.\\heluo-forge-enterprise-0\.1\.25-setup-x64\.exe\s+-Algorithm\s+SHA256/u);
    assert.match(html, /shasum -a 256/u);
    assert.match(html, /sha256sum /u);
    assert.match(html, /2026-12-02/u);
    assert.match(html, /各平台均支持应用内检查更新，使用终端配置的更新源/u);
    if (channel === null) assert.doesNotMatch(html, /本站通道/u);
    else assert.match(html, /本站通道为 stable/u);
    assert.match(html, /小原.*Work/u);
    assert.match(html, /XiaoYuan Work/u);
    assert.match(html, /小原 Code 核心能力/u);
    assert.match(html, /DOP 工作台/u);
    assert.match(html, /变更上下文/u);
    assert.match(html, /Gitee 协同/u);
    assert.match(html, /Issue 交付/u);
    assert.match(html, /小原工坊/u);
    assert.match(html, /小原守护/u);
    assert.doesNotMatch(html.replace(iconLink, ''), /小芳办公|<script|<link|<iframe|https?:\/\/|\son[a-z]+\s*=/iu);
  }
});

test('renderSiteIndex：拒绝缺项、重复角色、错架构、越界路径与无效元数据', () => {
  const files = downloadFiles(`v${VERSION}`);
  const render = (options) => renderSiteIndex({ version: VERSION, files, ...options });
  const replace = (entry) => [entry, ...files.slice(1)];

  for (const path of [
    '../escape.exe',
    '/abs.exe',
    'v0.1.25/../x.exe',
    'v0.1.25/" onmouseover="x.exe',
    'v0.1.25//x.exe',
    'v0.1.25/./x.exe',
    'v0.1.25/heluo-forge-enterprise-0.1.25-win-x64.zip',
    'stable/heluo-forge-enterprise-0.1.25-setup-x64.exe.blockmap',
  ]) {
    assert.throws(() => render({ files: replace({ ...files[0], path }) }), /site path/u, path);
  }

  for (const role of ['win-zip', 'employee', 'enterprise-plugin', 'engineering-plugin', 'blockmap', 'no-such-role']) {
    assert.throws(() => render({ files: replace({ ...files[0], role }) }), /role/u, role);
  }
  assert.throws(() => render({ files: files.slice(1) }), /exactly one/u);
  assert.throws(() => render({ files: replace(files[1]) }), /role/u);
  assert.throws(() => render({ files: [...files.slice(0, -1), { ...files.at(-1), path: files[2].path }] }), /site path/u);
  assert.throws(() => render({ files: replace({ ...files[0], bytes: -1 }) }), /bytes/u);
  for (const sha256 of [undefined, 'not-hex']) {
    assert.throws(() => render({ files: replace({ ...files[0], sha256 }) }), /sha256/u);
  }
  assert.throws(() => render({ channel: '../bad' }), /channel/u);
  assert.throws(() => render({ releaseDate: 'not-a-date' }), /releaseDate/u);
});
