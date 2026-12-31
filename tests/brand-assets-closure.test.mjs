/**
 * End-to-end brand asset closure tests (CORP-DSH-PLAN-032).
 *
 * Ensures zero drift across:
 *   1. docs/assets/branding/cyber-long/ files <-> manifest.json SHA-256 ledger
 *   2. Active user-facing packages' bundled icons <-> registered brand assets
 *   3. cyber-long/index.html links/cards <-> manifest.json & active/retired status
 *   4. docs/assets/branding/prompts.md <-> active/reserved/retired component specs
 *   5. docs product manual embedded blueprint <-> docs/assets/product-blueprint.svg
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BRAND_DIR = join(REPO_ROOT, 'docs', 'assets', 'branding', 'cyber-long');
const MANIFEST_PATH = join(BRAND_DIR, 'manifest.json');
const PACKAGES_DIR = join(REPO_ROOT, 'packages');

function walkBrandFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkBrandFiles(full));
    } else if (entry.isFile() && entry.name !== 'manifest.json' && entry.name !== '.DS_Store') {
      out.push(relative(BRAND_DIR, full).split('\\').join('/'));
    }
  }
  return out.sort();
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function verifyPackageIconsAgainstManifest(manifestBytesMap) {
  const checked = [];
  for (const entry of readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('forge-')) continue;
    const pkgRoot = join(PACKAGES_DIR, entry.name);
    const pkgJsonPath = join(pkgRoot, 'package.json');
    if (!existsSync(pkgJsonPath)) continue;

    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    const declaredIcon = pkg.icon ?? pkg.exports?.['./icon'];
    if (!declaredIcon) continue;

    const iconRel = declaredIcon.replace(/^\.\//u, '');
    const iconFull = join(pkgRoot, iconRel);
    assert.equal(existsSync(iconFull), true, `${pkg.name} 声明的图标文件不存在：${iconRel}`);

    const filesList = Array.isArray(pkg.files) ? pkg.files : [];
    const coveredByFiles = filesList.some(
      (item) => iconRel === item || iconRel.startsWith(`${item.replace(/\/$/u, '')}/`),
    );
    assert.equal(coveredByFiles, true, `${pkg.name} 的 package.json#files 未覆盖 ${iconRel}`);

    const actualBuf = readFileSync(iconFull);
    const matched = manifestBytesMap.some(({ path: assetPath, buf }) => assetPath.endsWith('.svg') && Buffer.compare(actualBuf, buf) === 0);
    assert.equal(matched, true, `${pkg.name}/${iconRel} 必须与 cyber-long/manifest.json 中某条已登记 SVG 逐字节一致`);
    checked.push(pkg.name);
  }
  return checked.sort();
}

test('双向账本闭环：cyber-long 目录全部文件与 manifest.json 字节/SHA-256 精确一一对应', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const diskFiles = walkBrandFiles(BRAND_DIR);
  const manifestPaths = manifest.assets.map((asset) => asset.path).sort();

  assert.deepEqual(manifestPaths, diskFiles, 'manifest.json 资产条目必须与磁盘文件集合双向一致');

  for (const asset of manifest.assets) {
    const buf = readFileSync(join(BRAND_DIR, asset.path));
    assert.equal(buf.length, asset.bytes, `${asset.path} 字节长度与 manifest 不一致`);
    assert.equal(sha256Hex(buf), asset.sha256, `${asset.path} SHA-256 与 manifest 不一致`);
  }

  for (const slug of [
    'forge-skills-manager',
    'forge-devops-workbench',
    'forge-engineering',
    'forge-experts',
  ]) {
    for (const variant of [
      'symbol',
      'app-icon',
      'symbol-mono-dark',
      'symbol-mono-light',
      'symbol-outline',
      'lockup',
    ]) {
      for (const ext of ['svg', 'png']) {
        const expected = `components/${slug}-${variant}.${ext}`;
        assert.equal(manifestPaths.includes(expected), true, `缺少新组件资产记录：${expected}`);
      }
    }
  }

  for (const primaryFile of [
    'primary/wordmark-color.svg',
    'primary/wordmark-light.svg',
    'primary/wordmark-dark.svg',
    'primary/lockup-horizontal.svg',
    'primary/lockup-horizontal-light.svg',
    'primary/lockup-horizontal-dark.svg',
  ]) {
    assert.equal(manifestPaths.includes(primaryFile), true, `缺少双模式主视觉记录：${primaryFile}`);
  }
});

test('全仓扩展包图标闭环：所有声明 icon 的现役包均逐字节源自已登记苍螭 SVG（含变异反证）', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const manifestBytes = manifest.assets
    .filter((asset) => asset.path.endsWith('.svg'))
    .map((asset) => ({ path: asset.path, buf: readFileSync(join(BRAND_DIR, asset.path)) }));

  const checked = verifyPackageIconsAgainstManifest(manifestBytes);
  assert.deepEqual(checked, [
    '@heluo/forge-core-brand',
    '@heluo/forge-core-credentials-keychain',
    '@heluo/forge-core-iam',
    '@heluo/forge-core-policy',
    '@heluo/forge-engineering-bundle',
    '@heluo/forge-enterprise-bundle',
    '@heluo/forge-plugin-desktop-actions',
    '@heluo/forge-plugin-devops',
    '@heluo/forge-plugin-devops-workbench',
    '@heluo/forge-plugin-egm',
    '@heluo/forge-plugin-experts',
    '@heluo/forge-plugin-gitee',
    '@heluo/forge-plugin-mail',
    '@heluo/forge-plugin-market',
    '@heluo/forge-plugin-meeting',
    '@heluo/forge-plugin-ppt-report',
    '@heluo/forge-plugin-skills-manager',
    '@heluo/forge-plugin-wps',
    '@heluo/forge-plugin-xiaoyuan',
  ]);

  // 变异反证：任意源资产变动 1 字节，逐字节闭环判据必须失败
  const mutated = manifestBytes.map((item) =>
    item.path === 'components/forge-experts-symbol-on-light.svg'
      ? { ...item, buf: Buffer.concat([item.buf, Buffer.from(' ')]) }
      : item,
  );
  assert.throws(() => verifyPackageIconsAgainstManifest(mutated), /逐字节一致/);
});

test('产品手册内嵌的产品全景蓝图与源文件一致', () => {
  const html = readFileSync(join(REPO_ROOT, 'docs', '产品手册-让每位员工拥有自己的智能助理.html'), 'utf8');
  const embedded = html.match(/data:image\/svg\+xml;base64,([A-Za-z0-9+/=]+)/u);
  assert.ok(embedded, '产品手册应内嵌产品全景蓝图');
  assert.equal(
    Buffer.from(embedded[1], 'base64').toString('utf8'),
    readFileSync(join(REPO_ROOT, 'docs', 'assets', 'product-blueprint.svg'), 'utf8'),
  );
  assert.match(html, /<strong>小原 <span class="brand-work">Work<\/span><\/strong>/u, '产品手册页头应使用 .brand-work 样式类而非内联 style');
  assert.match(html, /\.brand-text\s*>\s*span\s*\{/u, '产品手册页头副标题 CSS 应使用直接子代选择器，避免误伤 .brand-work');
  assert.doesNotMatch(html, /\.brand-text\s+span\s*\{/u, '产品手册禁止使用后代选择器 .brand-text span');
});

test('公开品牌清单、主字标与锁标使用小原 Work 且全部转曲无活体字体依赖', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  assert.equal(manifest.brand, '小原 Work');
  assert.equal(manifest.brandEn, 'XiaoYuan Work');

  const marks = manifest.assets.filter(({ path }) => /^primary\/(?:wordmark-|lockup-).*\.svg$/u.test(path));
  assert.equal(marks.length, 8);
  for (const { path } of marks) {
    const svg = readFileSync(join(BRAND_DIR, path), 'utf8');
    assert.match(svg, /aria-label="小原 Work ·/u, path);
    assert.match(svg, /data-brand="小原 Work"/u, path);
    assert.match(svg, /data-brand-en="XiaoYuan Work"/u, path);
    assert.match(svg, /<title>小原 Work<\/title>/u, path);
    assert.match(svg, /<path\b[^>]*\bd="M/u, `${path} 必须包含转曲矢量路径`);
    assert.doesNotMatch(svg, /<text\b/u, `${path} 不应包含跨平台漂移风险的活体 <text> 节点`);
    assert.doesNotMatch(svg, /小原办公/u, path);
    assert.doesNotMatch(svg, /HELUO FORGE|河洛/u, path);
  }
});

test('小原应用图标和锁标复用同一 2K 定稿母版', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  assert.equal(manifest.productIcon.asset, 'primary/app-icon.svg');
  assert.equal(manifest.productIcon.source, '小原Work_2K_full.png');
  assert.equal(manifest.productIcon.sourceSha256, '5c8946149213bba142901c6fffc017cd870032a4c70a228d9072ecd14196ad7c');

  const mascot = (name) => {
    const svg = readFileSync(join(BRAND_DIR, 'primary', name), 'utf8');
    const match = svg.match(/<image\b[^>]*href="data:image\/png;base64,([^"]+)"/u);
    assert.ok(match, `${name} 必须嵌入定稿小原主图`);
    return Buffer.from(match[1], 'base64');
  };
  const source = mascot('app-icon.svg');
  // PNG IHDR stores square 1:1 dimensions matching the 2K master icon.
  assert.equal(source.toString('ascii', 12, 16), 'IHDR');
  const [width, height] = [source.readUInt32BE(16), source.readUInt32BE(20)];
  assert.ok(height > 0 && width / height >= 0.95 && width / height <= 1.05);
  for (const name of ['app-icon-white.svg', 'lockup-horizontal.svg', 'lockup-horizontal-light.svg',
    'lockup-horizontal-dark.svg', 'lockup-vertical.svg']) {
    assert.deepEqual(mascot(name), source, `${name} 角色必须与主图标一致`);
  }
});

test('设计语言手册 index.html 零断链且完整展示新现役组件与已退役 forge-sdd', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const registered = new Set(manifest.assets.map((asset) => asset.path));
  const html = readFileSync(join(BRAND_DIR, 'index.html'), 'utf8');

  for (const match of html.matchAll(/(?:src|href)="([^"]+)"/g)) {
    const target = match[1];
    if (target.startsWith('#') || target === 'manifest.json') continue;
    assert.equal(registered.has(target), true, `index.html 引用了未登记在 manifest.json 中的路径：${target}`);
    assert.equal(existsSync(join(BRAND_DIR, target)), true, `index.html 引用的本地文件不存在：${target}`);
  }

  for (const activePkg of [
    '@heluo/forge-plugin-skills-manager',
    '@heluo/forge-plugin-devops-workbench',
    '@heluo/forge-engineering-bundle',
    '@heluo/forge-plugin-experts',
  ]) {
    assert.equal(html.includes(`<code>${activePkg}</code>`), true, `index.html 现役展柜缺少 ${activePkg}`);
  }
  assert.match(html, /class="comp-card retired"[\s\S]*已退役归档[\s\S]*@heluo\/forge-sdd/u);

  const tagMatch = html.match(/<span class="brand-tag">([^<]+)<\/span>/u);
  assert.ok(tagMatch, 'index.html 缺少品牌版本徽标 .brand-tag');
  assert.equal(tagMatch[1].trim(), manifest.version, 'index.html 展示版本必须与 manifest.json 一致');

  const usageTxt = readFileSync(join(BRAND_DIR, 'usage.txt'), 'utf8');
  const usageVer = usageTxt.match(/资产版本：(V[0-9.]+)/u);
  assert.ok(usageVer, 'usage.txt 缺少资产版本号');
  assert.equal(usageVer[1], manifest.version, 'usage.txt 资产版本必须与 manifest.json 一致');

  const brandArch = readFileSync(join(REPO_ROOT, 'docs', 'architecture', 'product-brand-and-employee-experience.md'), 'utf8');
  const archVer = brandArch.match(/登记的\s+(V[0-9.]+)\s+资源/u);
  assert.ok(archVer, '品牌架构规范缺少登记资产版本号');
  assert.equal(archVer[1], manifest.version, '品牌架构规范登记资产版本必须与 manifest.json 一致');
});

test('小原家族 7 个产品子品牌资产完整、内联母图一致且在手册零断链', () => {
  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
  const expectedSlugs = ['code', 'mail', 'chat', 'memory', 'crew', 'hub', 'guard'];
  assert.ok(Array.isArray(manifest.subBrands), 'manifest.json 必须包含 subBrands 清单');
  assert.deepEqual(manifest.subBrands.map((b) => b.slug), expectedSlugs);

  const registered = new Set(manifest.assets.map((asset) => asset.path));
  const html = readFileSync(join(BRAND_DIR, 'index.html'), 'utf8');

  for (const sub of manifest.subBrands) {
    const slug = sub.slug;
    const expectedFiles = [
      `sub-brands/${slug}/app-icon.svg`,
      `sub-brands/${slug}/app-icon.png`,
      `sub-brands/${slug}/app-icon-512.png`,
      `sub-brands/${slug}/app-icon-192.png`,
      `sub-brands/${slug}/app-icon-128.png`,
      `sub-brands/${slug}/app-icon-64.png`,
      `sub-brands/${slug}/app-icon-32.png`,
      `sub-brands/${slug}/lockup-horizontal-light.svg`,
      `sub-brands/${slug}/lockup-horizontal-light.png`,
      `sub-brands/${slug}/lockup-horizontal-dark.svg`,
      `sub-brands/${slug}/lockup-horizontal-dark.png`,
      `sub-brands/${slug}/lockup-vertical.svg`,
      `sub-brands/${slug}/lockup-vertical.png`,
      `sub-brands/${slug}/wordmark-light.svg`,
      `sub-brands/${slug}/wordmark-light.png`,
      `sub-brands/${slug}/wordmark-dark.svg`,
      `sub-brands/${slug}/wordmark-dark.png`,
    ];
    for (const relPath of expectedFiles) {
      assert.equal(registered.has(relPath), true, `manifest.assets 缺少子品牌资产：${relPath}`);
      assert.equal(existsSync(join(BRAND_DIR, relPath)), true, `磁盘缺少子品牌资产：${relPath}`);
    }

    const extractPng = (relPath) => {
      const svg = readFileSync(join(BRAND_DIR, relPath), 'utf8');
      const m = svg.match(/<image\b[^>]*href="data:image\/png;base64,([^"]+)"/u);
      assert.ok(m, `${relPath} 必须内嵌子品牌 PNG`);
      return Buffer.from(m[1], 'base64');
    };
    const basePng = extractPng(`sub-brands/${slug}/app-icon.svg`);
    assert.equal(basePng.toString('ascii', 12, 16), 'IHDR');
    const [w, h] = [basePng.readUInt32BE(16), basePng.readUInt32BE(20)];
    assert.ok(h > 0 && w === h, `${relPath_msg(slug)} 内嵌母图应为正方形`);
    for (const lockRel of [
      `sub-brands/${slug}/lockup-horizontal-light.svg`,
      `sub-brands/${slug}/lockup-horizontal-dark.svg`,
      `sub-brands/${slug}/lockup-vertical.svg`,
    ]) {
      assert.deepEqual(extractPng(lockRel), basePng, `${lockRel} 内嵌母图应与 app-icon.svg 一致`);
    }

    if (slug === 'code') {
      assert.equal(sub.name, '小原 Code', '子品牌 code 保持「小原 Code」不变');
    } else {
      assert.match(sub.name, /^小原[\u4e00-\u9fa5]{2,}$/u, `子品牌 ${slug} 必须具备完整中文名称「小原xx」`);
    }
    assert.match(sub.nameEn, /^XiaoYuan [A-Z][a-zA-Z]+$/u, `子品牌 ${slug} 英文名必须遵循「XiaoYuan xxx」规范`);

    for (const markRel of [
      `sub-brands/${slug}/lockup-horizontal-light.svg`,
      `sub-brands/${slug}/lockup-horizontal-dark.svg`,
      `sub-brands/${slug}/lockup-vertical.svg`,
      `sub-brands/${slug}/wordmark-light.svg`,
      `sub-brands/${slug}/wordmark-dark.svg`,
    ]) {
      const svg = readFileSync(join(BRAND_DIR, markRel), 'utf8');
      assert.match(svg, new RegExp(`data-brand="${sub.name}"`, 'u'), `${markRel} 缺少 data-brand`);
      assert.match(svg, new RegExp(`data-brand-en="${sub.nameEn}"`, 'u'), `${markRel} 缺少 data-brand-en`);
      assert.match(svg, /<path\b[^>]*\bd="M/u, `${markRel} 必须包含转曲矢量路径`);
      assert.doesNotMatch(svg, /<text\b/u, `${markRel} 不应包含活体 <text> 节点`);
    }

    assert.equal(html.includes(`sub-brands/${slug}/app-icon.svg`), true, `index.html 缺少子品牌展示：${slug}`);
  }
});

function relPath_msg(slug) {
  return `sub-brands/${slug}/app-icon.svg`;
}

test('生图规范 prompts.md 与退役归档及新组件族谱同步', () => {
  const prompts = readFileSync(join(REPO_ROOT, 'docs', 'assets', 'branding', 'prompts.md'), 'utf8');
  assert.match(prompts, /06\.\s*`@heluo\/forge-sdd`[^#\n]*已退役归档/u);
  for (const spec of [
    '12. `@heluo/forge-plugin-skills-manager`',
    '13. `@heluo/forge-plugin-devops-workbench`',
    '14. `@heluo/forge-engineering-bundle`',
    '15. `@heluo/forge-plugin-experts`',
    '16. `@heluo/forge-hindsight`',
  ]) {
    assert.equal(prompts.includes(spec), true, `prompts.md 缺少规范章节：${spec}`);
  }
});

const FORBIDDEN_BRAND_PATTERN = /小芳|xiaofang|小原work|小原办公(?!网)/giu;

function findForbiddenBrandTerms(text) {
  return [...text.matchAll(FORBIDDEN_BRAND_PATTERN)].map((match) => match[0]);
}

function collectBrandCheckedFiles(root) {
  const files = [];
  const skipDirs = new Set(['node_modules', '.git', 'test', 'tests', 'spec', 'dist', 'build', 'coverage']);
  const walkText = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (skipDirs.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walkText(full);
      else if (
        entry.isFile()
        && /\.(?:mjs|cjs|js|ts|tsx|json|md|html|css)$/iu.test(entry.name)
        && !/\.(?:test|case)\./iu.test(entry.name)
      ) {
        files.push(full);
      }
    }
  };
  const pkgBase = join(root, 'packages');
  if (existsSync(pkgBase)) {
    for (const entry of readdirSync(pkgBase, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgDir = join(pkgBase, entry.name);
      const pkgManifest = join(pkgDir, 'package.json');
      if (existsSync(pkgManifest)) files.push(pkgManifest);
      walkText(join(pkgDir, 'src'));
      walkText(join(pkgDir, 'skills'));
      const clientJs = join(pkgDir, 'client.js');
      if (existsSync(clientJs)) files.push(clientJs);
      const localeDir = join(pkgDir, 'locale');
      if (existsSync(localeDir)) {
        for (const lf of readdirSync(localeDir, { withFileTypes: true })) {
          if (!lf.isFile() || !lf.name.endsWith('.json')) continue;
          const localePath = join(localeDir, lf.name);
          files.push(localePath);
          try {
            const detailRel = JSON.parse(readFileSync(localePath, 'utf8'))?.meta?.detail;
            if (typeof detailRel === 'string' && detailRel.trim()) {
              const detailPath = join(pkgDir, detailRel);
              if (existsSync(detailPath)) files.push(detailPath);
            }
          } catch {
            // Invalid JSON is reported by plugin-display-metadata.test.mjs.
          }
        }
      }
    }
  }
  const svcBase = join(root, 'services');
  if (existsSync(svcBase)) {
    for (const entry of readdirSync(svcBase, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const svcDir = join(svcBase, entry.name);
      const svcManifest = join(svcDir, 'package.json');
      if (existsSync(svcManifest)) files.push(svcManifest);
      walkText(join(svcDir, 'src'));
      const entCfg = join(svcDir, 'enterprise-config.mjs');
      if (existsSync(entCfg)) files.push(entCfg);
    }
  }
  return files.sort();
}

test('品牌称谓隔离守卫：仅根 README 保持小芳办公，随包源码/清单/技能/语言包/详情页禁用错写与扩散', () => {
  const readmeFirstLine = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8').split(/\r?\n/u, 1)[0];
  assert.equal(readmeFirstLine, '# 小芳办公（XiaoFang Work）');

  const violations = [];
  for (const file of collectBrandCheckedFiles(REPO_ROOT)) {
    const hits = findForbiddenBrandTerms(readFileSync(file, 'utf8'));
    if (hits.length > 0) {
      violations.push(`${relative(REPO_ROOT, file)}: ${[...new Set(hits)].join(', ')}`);
    }
  }
  assert.deepEqual(violations, []);

  assert.deepEqual(findForbiddenBrandTerms('小芳 小芳办公 XiaoFang xiaofang 小原work 小原Work 小原办公'), [
    '小芳',
    '小芳',
    'XiaoFang',
    'xiaofang',
    '小原work',
    '小原Work',
    '小原办公',
  ]);
  assert.deepEqual(findForbiddenBrandTerms('小原 Work XiaoYuan Work 小原办公网（OA 环境）'), []);
});
