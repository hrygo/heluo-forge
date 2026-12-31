import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateIndexText } from '../validate-index.mjs';

const URL_BASE = 'https://aihub.example/plugin-index.json';
const VALIDATE_CLI = fileURLToPath(new URL('../validate-index.mjs', import.meta.url));

test('校验合法索引并统计插件与版本', () => {
  const text = JSON.stringify({
    format: 1,
    title: { en: 'Enterprise Plugins', zh: '企业插件' },
    plugins: [
      {
        name: '@heluo/a',
        versions: [
          { version: '1.1.0', publishTimestamp: 1760000000, source: { type: 'npm', registry: 'http://npm.corp.example/' } },
          { version: '1.0.0', publishTimestamp: 1750000000, source: { type: 'npm', registry: 'http://npm.corp.example/' } },
        ],
      },
    ],
  });
  const result = validateIndexText(text, URL_BASE);
  assert.equal(result.plugins, 1);
  assert.equal(result.versions, 2);
  assert.deepEqual(result.index.plugins[0].versions.map((entry) => entry.version), ['1.1.0', '1.0.0']);
});

test('拒绝缺 en、重复版本与 git source', () => {
  const base = { format: 1, title: { en: 'X' }, plugins: [] };
  assert.throws(() => validateIndexText(JSON.stringify({ ...base, title: { zh: 'X' } }), URL_BASE), /contain en/);

  const duplicate = {
    ...base,
    plugins: [{
      name: '@heluo/a',
      versions: [
        { version: '1.0.0', publishTimestamp: 1, source: { type: 'npm' } },
        { version: '1.0.0', publishTimestamp: 2, source: { type: 'npm' } },
      ],
    }],
  };
  assert.throws(() => validateIndexText(JSON.stringify(duplicate), URL_BASE), /duplicates/);

  const git = {
    ...base,
    plugins: [{ name: '@heluo/a', versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'git', url: 'https://git.corp/a/b', commit: 'a'.repeat(40) } }] }],
  };
  assert.throws(() => validateIndexText(JSON.stringify(git), URL_BASE), /must be npm/);
});

test('CLI 透传 --strict-enterprise 与白名单参数并正确区分退出码', () => {
  const dir = mkdtempSync(join(tmpdir(), 'validate-index-strict-'));
  try {
    const file = join(dir, 'index.json');
    const doc = {
      format: 1,
      title: { en: 'Enterprise Market' },
      description: { en: 'Curated' },
      plugins: [
        {
          name: '@heluo/demo',
          description: { en: 'Demo plugin' },
          homepage: 'https://aihub.corp.example/plugins/demo',
          icon: 'data:image/png;base64,AAAA',
          extraField: true,
          versions: [
            { version: '1.0.0', publishTimestamp: 1760000000, source: { type: 'npm', registry: 'https://artifactory.corp.example/api/npm/' } },
          ],
        },
      ],
    };
    writeFileSync(file, JSON.stringify(doc), 'utf8');

    const missingList = spawnSync(process.execPath, [VALIDATE_CLI, file, '--strict-enterprise'], { encoding: 'utf8' });
    assert.equal(missingList.status, 2);

    // 白名单参数只在严格模式下有意义：不带 --strict-enterprise 时不得被静默忽略
    for (const flag of ['--registry-allowlist', '--icon-host-allowlist', '--homepage-host-allowlist']) {
      const ignored = spawnSync(process.execPath, [VALIDATE_CLI, file, flag, 'x'], { encoding: 'utf8' });
      assert.equal(ignored.status, 2, `${flag} without --strict-enterprise must fail`);
      assert.match(ignored.stderr, /--strict-enterprise/u);
    }
    const ignoredRepository = spawnSync(process.execPath, [VALIDATE_CLI, file, '--allow-repository'], { encoding: 'utf8' });
    assert.equal(ignoredRepository.status, 2);

    const pass = spawnSync(process.execPath, [
      VALIDATE_CLI,
      file,
      '--strict-enterprise',
      '--base', 'https://aihub.corp.example/index.json',
      '--registry-allowlist', 'https://artifactory.corp.example/api/npm/',
      '--homepage-host-allowlist', 'aihub.corp.example',
    ], { encoding: 'utf8' });
    assert.equal(pass.status, 0, pass.stderr);
    assert.match(pass.stderr, /INDEX_UNKNOWN_FIELD/u);
    assert.match(pass.stdout, /warnings=1/u);

    const withRepo = { ...doc, plugins: [{ ...doc.plugins[0], repository: { url: 'https://git.corp.example/a/b' } }] };
    writeFileSync(file, JSON.stringify(withRepo), 'utf8');
    const blockedRepo = spawnSync(process.execPath, [
      VALIDATE_CLI,
      file,
      '--strict-enterprise',
      '--registry-allowlist', 'https://artifactory.corp.example/api/npm/',
    ], { encoding: 'utf8' });
    assert.equal(blockedRepo.status, 1);
    assert.match(blockedRepo.stderr, /INDEX_REPOSITORY_FORBIDDEN/u);

    const allowedRepo = spawnSync(process.execPath, [
      VALIDATE_CLI,
      file,
      '--strict-enterprise',
      '--registry-allowlist', 'https://artifactory.corp.example/api/npm/',
      '--allow-repository',
    ], { encoding: 'utf8' });
    assert.equal(allowedRepo.status, 0, allowedRepo.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
