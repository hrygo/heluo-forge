/**
 * 结构性约束的静态断言：这类规则靠 code review 守不住，只能靠测试。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

/** 允许发起出站请求的两个模块，其余一律不许。 */
const EGRESS_ALLOWED = new Set(['kso-client.mjs', 'oauth.mjs']);

test('网络出口唯一：除 kso-client / oauth 外，src 里不出现 fetch(', async () => {
  const files = (await readdir(SRC)).filter((f) => f.endsWith('.mjs'));
  const offenders = [];
  for (const file of files) {
    if (EGRESS_ALLOWED.has(file)) continue;
    const text = await readFile(join(SRC, file), 'utf8');
    // 匹配 fetch( 调用，但放过注释里的说明文字
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('*') || trimmed.startsWith('//')) return;
      if (/\bfetch\s*\(/u.test(line)) offenders.push(`${file}:${index + 1}`);
    });
  }
  assert.deepEqual(offenders, [], `这些位置直接发了请求：${offenders.join(', ')}`);
});

test('客户端单文件里没有 import/export：它被单独下发给渲染进程，没有 node_modules', async () => {
  const text = await readFile(join(ROOT, 'client.js'), 'utf8');
  assert.equal(/^\s*import\s/mu.test(text), false);
  assert.equal(/^\s*export\s/mu.test(text), false);
  assert.equal(text.includes('window.__ModuleLoader__.load'), true);
});

test('客户端不引用任何密钥名：它是明文 JS，会随安装包发到每台终端', async () => {
  const text = await readFile(join(ROOT, 'client.js'), 'utf8');
  for (const word of ['appKey', 'APPKEY', 'client_secret', 'clientSecret']) {
    assert.equal(text.includes(word), false, `客户端出现 ${word}`);
  }
});

test('包清单：dsh.bundle 指向补丁、dsh.client 不声明 entry、files 含 cordis.patch.yml', async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.name, '@heluo/forge-plugin-wps');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal('entry' in pkg.dsh.client, false);
  assert.deepEqual(pkg.dsh.client.inject, ['slots', 'locale']);
  assert.equal(pkg.files.includes('cordis.patch.yml'), true);
  assert.equal(pkg.main, './src/index.mjs');
  assert.equal(pkg.exports['./client'], './client.js');
});

test('补丁层必须是中性模板：显式 config: {}，不带任何预置值', async () => {
  const text = await readFile(join(ROOT, 'cordis.patch.yml'), 'utf8');
  // 正式配置只经发布配置文档与统一构建进入员工包；源码树的补丁层只保留装配门，
  // `config: {}` 既显式（缺席会让整条 entry 失活），又不夹带任何站点或应用值。
  assert.match(text, /^\s*config:\s*\{\s*\}\s*$/mu);
  for (const line of text.split('\n')) {
    if (line.trim().startsWith('#')) continue;
    assert.equal(/^\s*(ksoBaseUrl|appId|scopes|testAppKey|appKey)\s*:/u.test(line), false, `补丁层不得预置配置：${line.trim()}`);
  }
  assert.match(text, /name:\s*cordis:group/u);
  assert.match(text, /group:\s*true/u);
  assert.match(text, /inject:\s*\{ forgeEnterpriseBase: true, 'forgeEnterpriseBase@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?': true \}/u);
  assert.match(text, /name:\s*'@heluo\/forge-plugin-wps'/u);
  assert.match(text, /id:\s*heluo-wps-gate/u);
  assert.match(text, /id:\s*heluo-wps/u);
});

test('包内不带打包渲染脚本：scripts 只剩 test，包根没有 scripts/ 目录', async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg.scripts ?? {}), ['test'], 'prepack/configure 等脚本不得存在：统一构建不执行插件脚本');
  const entries = await readdir(ROOT);
  assert.equal(entries.includes('scripts'), false, '独立打包渲染能力（configure.mjs --pack/--test-app-key）已移除');
});

test('示例配置同样不得出现密钥键（注释里说明可以）', async () => {
  const text = await readFile(join(ROOT, 'config', 'cordis.example.yml'), 'utf8');
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    assert.equal(/^(testAppKey|appKey|dev|office)\s*:/u.test(trimmed), false, `示例配置不得出现密钥/企业命名空间键：${trimmed}`);
  }
});

test('补丁层暂不插入 heluo-policy：上传分类尚未在 forge-policy 登记（发布前置）', async () => {
  const text = await readFile(join(ROOT, 'cordis.patch.yml'), 'utf8');
  assert.equal(/id:\s*heluo-policy/u.test(text), false);
});

test('日志禁止项：代码里不存在把 token 写进日志的调用', async () => {
  const files = (await readdir(SRC)).filter((f) => f.endsWith('.mjs'));
  for (const file of files) {
    const text = await readFile(join(SRC, file), 'utf8');
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      if (!/log(ger)?\??\.\(|logger\?|log\('/u.test(line)) return;
      assert.equal(/accessToken\s*[,}]/u.test(line) && line.includes("'"), false, `${file}:${index + 1} 可能把 token 写进日志`);
    });
  }
});

test('日志禁止项：appKey 可以进内存，但绝不进日志（日志会落盘）', async () => {
  const files = (await readdir(SRC)).filter((f) => f.endsWith('.mjs'));
  for (const file of files) {
    const text = await readFile(join(SRC, file), 'utf8');
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      if (!/log(ger)?\??\.\(|logger\?|log\('/u.test(line)) return;
      // `sources: out.sources` 这类只带来源（cs/local/unavailable）的写法是允许的；
      // 禁止的是把 `appKey: <值>` 直接塞进日志字段。
      assert.equal(/appKey\s*:\s*(?!'|")/u.test(line), false, `${file}:${index + 1} 可能把 appKey 写进日志`);
    });
  }
});


// P10：插件列表里展示的详情页必须是随包的独立用户文档，不能拿 README 充当，且首行标题与语言包一致。
test('P10 详情页：meta.detail 指向随包独立文档、首行匹配标题、不引用包外相对路径', async () => {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
  for (const lang of ['zh', 'en']) {
    const locale = JSON.parse(await readFile(join(ROOT, 'locale', `${lang}.json`), 'utf8'));
    const detail = locale.meta?.detail;
    assert.ok(typeof detail === 'string' && detail.length > 0, `${lang} 缺 meta.detail`);
    assert.equal(detail.includes('README'), false, `${lang} meta.detail 不得指向 README`);
    assert.ok(pkg.files.includes(detail), `package.json files 必须显式包含详情页：${detail}`);
    const text = await readFile(join(ROOT, detail), 'utf8');
    assert.equal(text.split(/\r?\n/u)[0], `# ${locale.meta.title}`);
    assert.equal(text.includes('../'), false, `${lang} 详情页含越出包目录的相对路径`);
  }
});
