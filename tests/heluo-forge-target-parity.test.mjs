/**
 * `heluo-forge` 定位模块的跨包交叉对齐。
 *
 * 两包各留一份实现（r18 裁决 C），本文件守住：文件逐字相同、同一组输入给出同一结论、
 * 会话与 PATH 前置规则一致。`dop`/`gh` 的 `auth` 都按名字调用同一个入口，任何一侧漂移都会
 * 让两个工具在同一个终端里给出不同答案。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import * as devops from '../packages/forge-devops/src/heluo-forge-target.mjs';
import * as gitee from '../packages/forge-gitee/src/heluo-forge-target.mjs';

const POSIX = 'linux';
const WIN = 'win32';

const REGULAR = { isFile: () => true, isDirectory: () => false, size: 120, mode: 0o755 };
const plainFile = { isFile: () => true, isDirectory: () => false, size: 120, mode: 0o644 };

function fakeFs(files = {}) {
  const table = new Map(Object.entries(files).map(([key, stat]) => [key, stat]));
  return {
    statSync(file) {
      if (table.has(file)) return table.get(file);
      const error = new Error(`ENOENT: ${file}`);
      error.code = 'ENOENT';
      throw error;
    },
    readdirSync() {
      const error = new Error('ENOENT');
      error.code = 'ENOENT';
      throw error;
    },
    readFileSync() {
      const error = new Error('ENOENT');
      error.code = 'ENOENT';
      throw error;
    },
  };
}

const POSIX_BIN = '/opt/forge/bin/heluo-forge';
const POSIX_HOME_BIN = '/opt/employee-home/.local/bin/heluo-forge';
const WIN_BIN = ['C:', 'Users', 'employee', 'AppData', 'Local', 'HeluoForge-CLI', 'bin', 'heluo-forge.exe'].join('\\');

test('两份实现逐字相同，避免只改一侧', () => {
  const left = readFileSync(new URL('../packages/forge-devops/src/heluo-forge-target.mjs', import.meta.url), 'utf8');
  const right = readFileSync(new URL('../packages/forge-gitee/src/heluo-forge-target.mjs', import.meta.url), 'utf8');
  assert.equal(left, right);
});

test('显式 HELUO_FORGE_BIN 优先，且必须是绝对路径与可启动文件', () => {
  const fs = fakeFs({ [POSIX_BIN]: REGULAR });
  for (const module of [devops, gitee]) {
    assert.deepEqual(
      module.resolveHeluoForgeTarget({ env: { HELUO_FORGE_BIN: POSIX_BIN, PATH: '' }, platform: POSIX, fs }),
      { ok: true, bin: POSIX_BIN, dir: '/opt/forge/bin', source: 'explicit', platform: POSIX },
    );
    assert.equal(
      module.resolveHeluoForgeTarget({ env: { HELUO_FORGE_BIN: 'relative/heluo-forge' }, platform: POSIX, fs }).reason,
      'invalid-explicit',
    );
    assert.equal(
      module.resolveHeluoForgeTarget({ env: { HELUO_FORGE_BIN: '/missing/heluo-forge' }, platform: POSIX, fs }).reason,
      'not-found',
    );
    assert.equal(
      module.resolveHeluoForgeTarget({
        env: { HELUO_FORGE_BIN: '/opt/forge/bin/heluo-forge' }, platform: POSIX, fs: fakeFs({ [POSIX_BIN]: plainFile }),
      }).reason,
      'not-spawnable',
    );
  }
});

test('PATH 命中与平台默认位置给出同一结论', () => {
  for (const module of [devops, gitee]) {
    const viaPath = module.resolveHeluoForgeTarget({
      env: { PATH: '/opt/forge/bin' }, platform: POSIX, fs: fakeFs({ [POSIX_BIN]: REGULAR }),
    });
    assert.equal(viaPath.ok, true);
    assert.equal(viaPath.bin, POSIX_BIN);
    assert.equal(viaPath.source, 'path');

    const viaHome = module.resolveHeluoForgeTarget({
      env: { PATH: '/usr/bin' }, platform: POSIX, fs: fakeFs({ [POSIX_HOME_BIN]: REGULAR }), homeDir: '/opt/employee-home',
    });
    assert.equal(viaHome.ok, true);
    assert.equal(viaHome.bin, POSIX_HOME_BIN);
    assert.equal(viaHome.source, 'default');

    const missing = module.resolveHeluoForgeTarget({ env: { PATH: '/usr/bin' }, platform: POSIX, fs: fakeFs() });
    assert.equal(missing.ok, false);
    assert.equal(missing.reason, 'not-found');
  }
});

test('Windows 默认位置与 PATH 大小写规则一致', () => {
  for (const module of [devops, gitee]) {
    const target = module.resolveHeluoForgeTarget({
      env: { LOCALAPPDATA: ['C:', 'Users', 'employee', 'AppData', 'Local'].join('\\'), Path: '' },
      platform: WIN,
      fs: fakeFs({ [WIN_BIN]: REGULAR }),
    });
    assert.equal(target.ok, true);
    assert.equal(target.bin, WIN_BIN);
    assert.equal(target.source, 'default');

    const viaPath = module.resolveHeluoForgeTarget({
      env: { Path: ['C:', 'Program Files', 'Heluo'].join('\\'), PATHEXT: '.EXE' },
      platform: WIN,
      fs: fakeFs({ [['C:', 'Program Files', 'Heluo', 'heluo-forge.exe'].join('\\')]: REGULAR }),
    });
    assert.equal(viaPath.ok, true);
  }
});

test('会话：显式变量优先，未知值返回 null，桌面环境决定默认', () => {
  for (const module of [devops, gitee]) {
    assert.equal(module.hostSessionOf({ HELUO_IAM_DESKTOP: '1' }, POSIX), 'desktop');
    assert.equal(module.hostSessionOf({}, POSIX), 'web');
    assert.equal(module.hostSessionOf({ HELUO_IAM_DESKTOP: '1', HELUO_FORGE_SESSION: 'web' }, POSIX), 'web');
    assert.equal(module.hostSessionOf({ HELUO_FORGE_SESSION: 'mobile' }, POSIX), null);
  }
});

test('环境覆盖项：会话总在，定位成功才给入口与 PATH 前置', () => {
  const target = { ok: true, bin: POSIX_BIN, dir: '/opt/forge/bin', source: 'path', platform: POSIX };
  const base = { PATH: `/usr/bin:/opt/forge/bin:/bin` };
  for (const module of [devops, gitee]) {
    assert.deepEqual(
      module.withHeluoForgeEnv({ env: base, platform: POSIX, target, session: 'desktop' }),
      {
        HELUO_FORGE_SESSION: 'desktop',
        HELUO_FORGE_BIN: POSIX_BIN,
        PATH: `/opt/forge/bin:/usr/bin:/bin`,
      },
    );
    assert.deepEqual(
      module.withHeluoForgeEnv({ env: base, platform: POSIX, target: null, session: 'web' }),
      { HELUO_FORGE_SESSION: 'web' },
    );
    assert.deepEqual(
      module.withHeluoForgeEnv({ env: base, platform: POSIX, target, session: null }),
      { HELUO_FORGE_BIN: POSIX_BIN, PATH: `/opt/forge/bin:/usr/bin:/bin` },
    );
  }
});

test('Windows 前置 PATH 时保留宿主原有键名大小写', () => {
  const env = { Path: ['C:', 'Windows'].join('\\'), LOCALAPPDATA: ['C:', 'Users', 'employee', 'AppData', 'Local'].join('\\') };
  const target = { ok: true, bin: WIN_BIN, dir: ['C:', 'Users', 'employee', 'AppData', 'Local', 'HeluoForge-CLI', 'bin'].join('\\'), source: 'default', platform: WIN };
  for (const module of [devops, gitee]) {
    const fixups = module.withHeluoForgeEnv({ env, platform: WIN, target, session: 'desktop' });
    assert.deepEqual(Object.keys(fixups).sort(), ['HELUO_FORGE_BIN', 'HELUO_FORGE_SESSION', 'Path']);
    assert.equal(fixups.Path, `${target.dir};${env.Path}`);
  }
});

test('装配期告警：定位成功不告警，失败只给原因码与产品、不含绝对路径', () => {
  for (const module of [devops, gitee]) {
    const ok = { ok: true, bin: POSIX_BIN, dir: '/opt/forge/bin', source: 'path', platform: POSIX };
    assert.equal(module.formatHeluoForgeWarning(ok, { product: 'forge-gitee', consumer: 'gh' }), null);

    const missing = module.formatHeluoForgeWarning(
      { ok: false, reason: 'not-found', source: 'default' },
      { product: 'forge-devops', consumer: 'dop' },
    );
    assert.match(missing, /^forge-devops: heluo-forge not found \(not-found\); dop auth may fail/u);
    assert.match(missing, /install the employee bundle or use the desktop tray/u);
    assert.doesNotMatch(missing, /\/(?:Users|opt|home)\//u, '告警不得带本机绝对路径');

    const invalid = module.formatHeluoForgeWarning({ ok: false, reason: 'invalid-explicit' }, { product: 'forge-gitee', consumer: 'gh' });
    assert.match(invalid, /invalid-explicit/u);
  }
});
