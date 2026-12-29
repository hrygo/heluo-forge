import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFile(join(here, file), 'utf8');

test('the client entry is a ModuleLoader plugin with the package id', async () => {
  const client = await read('client.js');
  assert.match(client, /__ModuleLoader__\.load/);
  assert.match(client, /id: '@heluo\/forge-core-iam'/);
  assert.match(client, /inject: \['slots'\]/);
  assert.match(client, /settings\.section/);
  assert.match(client, /id: 'forge-iam'/);
});

test('the client only targets the IAM routes and sends the CSRF header', async () => {
  const client = await read('client.js');
  const fetches = [...client.matchAll(/fetch\('([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(fetches)].sort(), ['/api/forge-iam/credential', '/api/forge-iam/view']);
  assert.match(client, /fetch\('\/api\/forge-iam\/credential',\s*\{\s*method: 'PUT', headers: REQUEST_HEADERS/);
  assert.match(client, /postJson\('\/api\/forge-iam\/cancel'\)/);
  assert.match(client, /postJson\('\/api\/forge-iam\/sign-out'\)/);
  assert.match(client, /x-forge-iam-request/);
  // 登录即导航：sign-in 只由桌面壳发起，客户端只把工作区引到壳登录路由。
  assert.match(client, /window\.location\.assign\('\/__heluo_desktop_iam__\/sign-in'\)/);
  assert.doesNotMatch(client, /\/api\/forge-iam\/sign-in/);
  assert.doesNotMatch(client, /window\.open/);
});

test('the client registers the settings sections, icons, launcher, signed-out banner and a three-step onboarding overlay', async () => {
  const client = await read('client.js');
  assert.match(client, /settings\.launcher/);
  assert.match(client, /settings\.section\.icon/);
  assert.match(client, /id: 'forge-models'/);
  assert.match(client, /order: -10/);
  assert.match(client, /order: 10/);
  assert.match(client, /forge-iam-launcher/);
  assert.match(client, /shell\.overlay/);
  assert.match(client, /尚未登录企业账号/);
  assert.match(client, /forge-iam-banner/);
  assert.match(client, /forge-iam\.onboarding\.v1/);
  assert.match(client, /步骤 \$\{state\.step \+ 1\} \/ 3/);
  assert.doesNotMatch(client, /步骤 .*\/ 4/);
  assert.doesNotMatch(client, /已绑定企业 OIDC 身份/);
  for (const title of ['登录企业账号', '启用 AI 服务', '准备就绪']) {
    assert.match(client, new RegExp(title));
  }
  assert.match(client, /close\('skipped'\)/);
  // Steps 1 and 2 are mandatory (no "稍后配置" skip); Step 3 offers "稍后设置".
  assert.match(client, /\/api\/forge-iam\/credential/);
  assert.doesNotMatch(client, /稍后配置/);
  assert.match(client, /稍后设置/);
});

test('the client distinguishes an unconfigured model credential from sign-out', async () => {
  const client = await read('client.js');
  // 内嵌头像 PNG 按 104 字符一段拼成 base64 字符串，先剔除这些段落，避免正文断言被字节里的偶然字母串误伤。
  const prose = client.replace(/'[A-Za-z0-9+/]{80,}={0,2}'/g, "''");
  assert.match(prose, /尚未保存个人访问凭证。/);
  assert.doesNotMatch(prose, /UAG/, 'user-facing client copy should use a familiar credential name');
  assert.match(prose, /gatewayCredential/);
  // The credential value is submitted once and never rendered back.
  assert.match(prose, /type: 'password'/);
});

test('the client does not render tokens or set authorization headers', async () => {
  const client = await read('client.js');
  assert.doesNotMatch(client, /access_token|refresh_token|id_token|Authorization:/);
});

test('the manifest declares the client entry and the file exists', async () => {
  const manifest = JSON.parse(await read('package.json'));
  assert.equal(manifest.dsh.client.platform, 'web');
  assert.equal(manifest.exports['./client'], './client.js');
  await access(join(here, 'client.js'));
});
test('the overlay opts back into pointer events under the click-through shell layer', async () => {
  const client = await read('client.js');
  // shell.overlay is a pointer-events:none layer: the dialog must opt in or
  // every click falls through to the application underneath.
  const overlay = client.slice(client.indexOf('const overlay = {'), client.indexOf('const card = {'));
  assert.match(overlay, /pointerEvents: 'auto'/);
});

test('the banner polls for the component lifetime instead of while visible', async () => {
  const client = await read('client.js');
  assert.match(client, /useSessionPoll\(true,/);
  assert.doesNotMatch(client, /useSessionPoll\(state\.visible/);
});

test('the activation banner aligns to the host chat region with a viewport fallback', async () => {
  const client = await read('client.js');
  assert.match(client, /\.fiam-banner \{[^}]*left: 50%;[^}]*max-width: calc\(100vw - 24px\);/);
  assert.match(client, /@supports \(left: anchor\(--forge-iam-conversation center, 50%\)\)/);
  assert.match(client, /\[data-conversation-content\]\[data-conversation-region="chat"\] \{\s*anchor-name: --forge-iam-conversation;/);
  assert.match(client, /\.fiam-banner \{\s*left: anchor\(--forge-iam-conversation center, 50%\);[^}]*anchor-size\(--forge-iam-conversation width, 100vw\)/);
});

test('the client follows host theme tokens instead of private fallbacks', async () => {
  const client = await read('client.js');
  assert.doesNotMatch(client, /--dsh-surface|--dsh-text/);
  assert.match(client, /--dsw-alias-bg-layer-1/);
  assert.match(client, /--dsw-alias-label-primary/);
});

test('the package ships plugin display metadata and an icon', async () => {
  const manifest = JSON.parse(await read('package.json'));
  assert.equal(manifest.exports['./icon'], './icon.svg');
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json');
  assert.ok(manifest.files.includes('icon.svg'));
  assert.ok(manifest.files.includes('locale'));
  for (const locale of ['en', 'zh']) {
    const meta = JSON.parse(await read(`locale/${locale}.json`));
    assert.ok(meta.meta.title);
    assert.ok(meta.meta.description);
  }
});

test('embedded assistant avatar stays byte-identical to the official brand asset', async () => {
  const client = await read('client.js');
  const asset = await readFile(join(here, '../../docs/assets/branding/cyber-long/sizes/app-icon-32.png'));
  const expectedBase64 = asset.toString('base64');
  const match = client.match(/const ASSISTANT_AVATAR = 'data:image\/png;base64,'([\s\S]*?);/);
  assert.ok(match, 'ASSISTANT_AVATAR data URI must exist in client.js');
  const embeddedBase64 = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).join('');
  assert.equal(embeddedBase64, expectedBase64);
  assert.match(client, /src: ASSISTANT_AVATAR/);
});

test('the bottom-left launcher uses 12 cute zodiac SVG avatars and 设置头像 copy without mosaic text', async () => {
  const client = await read('client.js');
  assert.match(client, /const MOSAIC_AVATAR_PRESETS = Object\.freeze\(/);
  assert.match(client, /function UserMosaicAvatar\(/);
  assert.match(client, /fiam-mosaic-avatar/);
  assert.match(client, /'设置头像'/);
  assert.doesNotMatch(client, /更换用户头像/);
  assert.doesNotMatch(client, /随机马赛克|预设马赛克/);
  assert.match(client, /上传自定义图片/);
  assert.match(client, /fiam-custom-avatar/);
  assert.doesNotMatch(client, /fiam-launcher-zodiac-pill/);
  assert.doesNotMatch(client, /小原守护 ·/);
  assert.doesNotMatch(client, /复制排障诊断信息/);
  assert.doesNotMatch(client, /const GUARD_AVATAR\b/);
  assert.doesNotMatch(client, /fiam-launcher-menu-avatar/);
});
