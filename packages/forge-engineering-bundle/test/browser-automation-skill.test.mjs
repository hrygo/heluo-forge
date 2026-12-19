/**
 * 随包浏览器自动化 Skill 的注册契约（issue #1149）。
 *
 * 只证明发现面与按需正文：provider 挂载、摘要不带正文、get 取正文、dispose 只撤自己、
 * 无 skills 服务时安静跳过。真实宿主装配与目标机网络/浏览器验收另由 Host 探针与实机负责。
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  DESCRIPTION,
  INVOCATION,
  PROVIDER_NAME,
  RESOURCE_BASE,
  SKILL_NAME,
  SKILL_PATH,
  WHEN_TO_USE,
  apply,
  inject,
  name,
} from '../src/browser-automation-skill.mjs';

function fakeHost({ withProvider = true, withRegister = true } = {}) {
  const providers = new Map();
  const entries = [];
  const effects = [];
  const ctx = { effect: (fn) => { effects.push(fn); } };
  if (withProvider || withRegister) {
    ctx.skills = {};
    if (withProvider) {
      ctx.skills.registerProvider = (create) => {
        const provider = create();
        providers.set(provider.name, provider);
        return () => providers.delete(provider.name);
      };
    }
    if (withRegister) {
      ctx.skills.register = (entry) => {
        entries.push(entry);
        return () => {
          const at = entries.indexOf(entry);
          if (at >= 0) entries.splice(at, 1);
        };
      };
    }
  }
  return { ctx, providers, entries, effects };
}

test('装载形状：name/inject/apply 与 Skill 常量一致，且声明 skills 依赖', () => {
  assert.equal(name, 'enterprise-browser-automation');
  assert.deepEqual([...inject], ['skills']);
  assert.equal(typeof apply, 'function');
  assert.equal(SKILL_NAME, 'enterprise-browser-automation');
  assert.equal(PROVIDER_NAME, 'enterprise-browser-automation');
  assert.deepEqual({ ...INVOCATION }, { modelInvocable: true, userInvocable: true });
  assert.equal(Object.isFrozen(INVOCATION), true);
});

test('发现面只有摘要：provider、来源、优先级与按需读取都符合宿主契约', async () => {
  const host = fakeHost();
  const teardown = apply(host.ctx);
  assert.equal(typeof teardown, 'function');
  assert.deepEqual([...host.providers.keys()], [PROVIDER_NAME]);
  const provider = host.providers.get(PROVIDER_NAME);
  const list = await provider.list();
  assert.equal(list.length, 1);
  const [summary] = list;
  assert.equal(summary.name, SKILL_NAME);
  assert.equal(summary.provider, PROVIDER_NAME);
  assert.equal(summary.source, 'bundled');
  assert.equal(summary.rank, 600);
  assert.equal(summary.invocation.modelInvocable, true);
  assert.equal(summary.invocation.userInvocable, true);
  assert.equal(summary.description, DESCRIPTION);
  assert.equal(summary.whenToUse, WHEN_TO_USE);
  assert.match(summary.whenToUse, /需用户明确确认/u);
  assert.match(summary.description, /playwright-core/u);
  assert.match(summary.description, /Windows、macOS 或 Linux/u);
  assert.equal(summary.content, undefined, '发现面不得展开正文');
  assert.ok(JSON.stringify(summary).length < 1600, '摘要有界');
  assert.deepEqual(summary.locator, { skill: 'browser-automation' });
  assert.equal(summary.resourceBase.kind, 'directory');
  assert.equal(summary.resourceBase.path, RESOURCE_BASE);
  assert.equal(summary.path, SKILL_PATH);
  assert.equal(existsSync(summary.path), true);
  for (const preset of ['windows.md', 'macos.md', 'linux.md']) {
    assert.equal(existsSync(join(RESOURCE_BASE, 'references', preset)), true, `缺少平台预设 ${preset}`);
  }

  const full = await provider.get(summary);
  const byName = await provider.get(SKILL_NAME);
  assert.equal(typeof full.content, 'string');
  assert.equal(full.content, byName.content);
  assert.equal(full.content.startsWith('# 内网浏览器自动化'), true);
  assert.equal(/^---/mu.test(full.content), false, '正文不带 frontmatter');
  assert.equal(await provider.get('enterprise-unknown'), undefined);
  assert.equal(await provider.get({ name: 'enterprise-unknown' }), undefined);
});

test('随包资源覆盖 registry 前置、锁定安装、系统浏览器与安全边界', () => {
  const text = readFileSync(SKILL_PATH, 'utf8');
  for (const needle of [
    'DSH_PRIMARY_RUNTIME',
    'pnpm config get registry',
    'pnpm config set registry',
    'playwright-core',
    '--ignore-scripts',
    'launchPersistentContext',
    'channel',
    '不复用',
    'references/windows.md',
    'references/macos.md',
    'references/linux.md',
  ]) {
    assert.equal(text.includes(needle), true, `SKILL.md 必须包含 ${needle}`);
  }
  for (const platform of ['Windows', 'macOS', 'Linux']) {
    assert.equal(text.includes(platform), true, `SKILL.md 必须给出 ${platform} 平台预设`);
  }
  assert.match(text, /不要.*playwright install|不要.*playwright.*install/u);
  assert.match(text, /不要向用户索要 token/u);
  assert.match(text, /已配置企业 npm 源|企业源/u);
  assert.equal(text.includes('registry.npmjs.org'), true, '要识别并停下公网默认源');
  assert.equal(text.includes('textContent()'), true, '冒烟脚本必须实际读取 DOM 文本');
  assert.match(text, /heading !== 'ok'/u);
  const reference = readFileSync(join(RESOURCE_BASE, 'references', 'windows.md'), 'utf8');
  assert.match(reference, /E401/u);
});

test('三平台预设分别给出运行时、registry、浏览器与冒烟命令', () => {
  const preset = (name) => readFileSync(join(RESOURCE_BASE, 'references', name), 'utf8');
  const presets = { windows: preset('windows.md'), macos: preset('macos.md'), linux: preset('linux.md') };
  assert.match(presets.windows, /^# Windows 预设/u);
  assert.match(presets.macos, /^# macOS 预设/u);
  assert.match(presets.linux, /^# Linux 预设/u);
  for (const [platform, text] of Object.entries(presets)) {
    assert.equal(text.includes('DSH_PRIMARY_RUNTIME'), true, `${platform}: 运行时变量`);
    assert.equal(text.includes('config get registry'), true, `${platform}: registry 前置`);
    assert.equal(text.includes('--save-exact'), true, `${platform}: 精确锁定`);
    assert.equal(text.includes('--ignore-scripts'), true, `${platform}: 忽略生命周期脚本`);
    assert.equal(text.includes('smoke.mjs'), true, `${platform}: 冒烟入口`);
    assert.equal(text.includes('playwright-core'), true, `${platform}: 唯一包链`);
  }
  assert.match(presets.windows, /node\.exe/u);
  assert.match(presets.windows, /PowerShell/u);
  assert.equal(presets.windows.includes('LOCALAPPDATA'), true, 'Windows 使用专用 LOCALAPPDATA 目录');
  assert.match(presets.macos, /dependencies\/node\/bin\/node/u);
  assert.match(presets.macos, /Library\/Application Support\/heluo-forge\/browser-automation/u);
  assert.match(presets.macos, /Microsoft Edge\.app/u);
  assert.match(presets.macos, /Google Chrome\.app/u);
  assert.match(presets.linux, /XDG_STATE_HOME/u);
  assert.match(presets.linux, /google-chrome/u);
  assert.match(presets.linux, /chromium/u);
  assert.match(presets.linux, /microsoft-edge/u);
  assert.match(presets.linux, /--no-sandbox/u);
  assert.equal(presets.linux.includes('node.exe'), false, 'Linux 不得沿用 Windows 的 node.exe');
  assert.equal(presets.macos.includes('node.exe'), false, 'macOS 不得沿用 Windows 的 node.exe');
  assert.equal(presets.windows.includes('XDG_STATE_HOME'), false, 'Windows 不得沿用 Linux 的 XDG 路径');
});

test('三平台 registry 检查、view 与安装都使用同一专用目录', () => {
  const preset = (name) => readFileSync(join(RESOURCE_BASE, 'references', name), 'utf8');
  const windows = preset('windows.md');
  const macos = preset('macos.md');
  const linux = preset('linux.md');
  const windowsDir = windows.indexOf('Push-Location $dir');
  assert.ok(windowsDir >= 0 && windowsDir < windows.indexOf('& $node $pnpm config get registry'), 'Windows 必须先进入专用目录再检查 registry');
  assert.ok(windowsDir < windows.indexOf('& $node $pnpm view playwright-core'), 'Windows view 必须留在专用目录');
  assert.ok(windowsDir < windows.indexOf('& $node $pnpm add playwright-core'), 'Windows add 必须留在专用目录');
  for (const [platform, text] of [['macOS', macos], ['Linux', linux]]) {
    for (const command of ['config get registry', 'view playwright-core', 'add playwright-core']) {
      assert.equal(text.includes(`( cd "$dir" && "$node" "$pnpm" ${command}`), true, `${platform}: ${command} 必须在专用目录执行`);
    }
  }
});

test('重复 apply 幂等，dispose 撤掉自己的 provider 后可重新装配', async () => {
  const host = fakeHost();
  const first = apply(host.ctx);
  const second = apply(host.ctx);
  assert.equal(second, first);
  assert.equal(host.providers.size, 1);
  assert.equal(host.effects.length, 1);
  second();
  assert.equal(host.providers.size, 0);
  const third = apply(host.ctx);
  assert.notEqual(third, first);
  assert.equal(host.providers.size, 1);
  third();
  third();
  assert.equal(host.providers.size, 0);
});

test('没有 skills 服务时安静跳过；只有 register 时退回直接注册', async () => {
  const none = fakeHost({ withProvider: false, withRegister: false });
  assert.equal(apply(none.ctx), undefined);
  assert.equal(apply(undefined), undefined);

  const direct = fakeHost({ withProvider: false, withRegister: true });
  apply(direct.ctx);
  assert.equal(direct.providers.size, 0);
  assert.equal(direct.entries.length, 1);
  assert.equal(direct.entries[0].name, SKILL_NAME);
  assert.equal(direct.entries[0].source, 'custom');
  assert.match(direct.entries[0].content, /内网浏览器自动化/u);
});

test('注册入口不执行安装：源码不含子进程或网络 API', () => {
  const source = readFileSync(new URL('../src/browser-automation-skill.mjs', import.meta.url), 'utf8');
  for (const forbidden of ['child_process', 'execFile(', 'spawn(', 'writeFileSync', 'fetch(', 'http.request']) {
    assert.equal(source.includes(forbidden), false, `注册入口不该出现 ${forbidden}`);
  }
});
