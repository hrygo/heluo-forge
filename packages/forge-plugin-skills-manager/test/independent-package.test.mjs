import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('the package owns its mount row and has no enterprise or IAM package dependency', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const patch = await readFile(join(root, 'cordis.patch.yml'), 'utf8');
  const source = await readFile(join(root, 'src', 'index.ts'), 'utf8');

  assert.equal(manifest.name, '@heluo/forge-plugin-skills-manager');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(manifest.dependencies, undefined);
  assert.match(patch, /id: heluo-skills-manager\n\s+name: '@heluo\/forge-plugin-skills-manager'/u);
  assert.match(source, /export const inject = \['connection', 'skills', 'sessions', 'tools'\]/u);
  assert.doesNotMatch(source, /forge-enterprise|forge-iam/u);
});

// 插件管理里点开本插件时展示的是 meta.detail 指向的文档。中文介绍曾指向整份 README（开发手册，约 24 KB），
// 这里要求两种语言都使用专门的简短介绍，结构与企业底座一致，并且只使用界面上真实存在的名称。
test('plugin details are short introductions in both languages, not the developer README', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const { UI_LOCATIONS } = await import('../lib/ui-labels.js');
  const sections = { zh: ['## 主要功能', '## 使用方式'], en: ['## Features', '## Usage'] };
  for (const language of ['zh', 'en']) {
    const { meta } = JSON.parse(await readFile(join(root, 'locale', `${language}.json`), 'utf8'));
    assert.match(meta.detail, /^docs\/DETAIL(\.zh)?\.md$/u, `${language} details must use the dedicated introduction document`);
    assert.ok(manifest.files.includes(meta.detail), `${meta.detail} must ship in the package`);
    const text = await readFile(join(root, meta.detail), 'utf8');
    assert.ok(Buffer.byteLength(text) <= 2048, `${meta.detail} must stay a short introduction`);
    const [heading] = text.split(/\r?\n/u, 1);
    assert.equal(heading, `# ${meta.title}`);
    for (const section of sections[language]) assert.ok(text.includes(section), `${meta.detail} is missing "${section}"`);
    for (const { zh, en } of UI_LOCATIONS) {
      assert.ok(text.includes(language === 'zh' ? zh : en), `${meta.detail} does not name the interface label ${language === 'zh' ? zh : en}`);
    }
  }
});
