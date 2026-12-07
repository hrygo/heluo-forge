/**
 * 插件拉起 `dop` 时，子进程必须拿到宿主形态与可用的 `heluo-forge` 入口。
 *
 * 图形宿主（双击启动的小原办公、IDE 外部启动的 DSH）PATH 常常没有 `~/.local/bin`，
 * `dop`/`gh` 的 `auth` 又会按名字调用 `heluo-forge`。这里守的是装配层真的把定位结果
 * 注入了 `execFile` 的 env，而不是只在单测里验证定位函数。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createDevopsFlow } from '../src/flow.mjs';

const CHANGE = {
  id: 'ARD123456',
  title: '积分商城改造',
  status: 'in_progress',
  type: 'requirement',
  owner: 'hosea',
  description: '积分商城支持兑换券',
  acceptance_criteria: ['兑换券可抵扣'],
  created_at: '2026-10-20T00:00:00Z',
  sub_systems: [],
  user_stories: [],
};

const CONFIG = Object.freeze({
  dopBin: '/opt/fake/dop',
  dopEndpoint: 'https://dop.example.invalid',
  sourceType: 'mock',
  timeoutMs: 20000,
});

test('子进程环境带 HELUO_FORGE_SESSION 与前置后的 PATH', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'heluo-forge-env-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const launcher = path.join(directory, 'heluo-forge');
  writeFileSync(launcher, '#!/bin/sh\nexit 0\n');
  chmodSync(launcher, 0o755);

  const calls = [];
  const execFile = (_bin, args, options, callback) => {
    calls.push({ args: [...args], env: options.env });
    process.nextTick(() => callback(null, `${JSON.stringify(CHANGE)}\n`, ''));
  };
  const flow = createDevopsFlow({
    config: CONFIG,
    env: { PATH: directory, HELUO_IAM_DESKTOP: '1' },
    execFile,
  });
  await flow.startFromChange({ changeId: 'ARD123456' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].env.HELUO_FORGE_SESSION, 'desktop');
  assert.equal(calls[0].env.HELUO_FORGE_BIN, launcher);
  assert.equal(calls[0].env.PATH, directory);
});

test('显式 HELUO_FORGE_SESSION 覆盖桌面环境，找不到入口时不伪造路径', async (t) => {
  const calls = [];
  const execFile = (_bin, _args, options, callback) => {
    calls.push(options.env);
    process.nextTick(() => callback(null, `${JSON.stringify(CHANGE)}\n`, ''));
  };
  const flow = createDevopsFlow({
    config: CONFIG,
    env: { PATH: '', HELUO_IAM_DESKTOP: '1', HELUO_FORGE_SESSION: 'web' },
    execFile,
  });
  await flow.startFromChange({ changeId: 'ARD123456' });
  assert.equal(calls[0].HELUO_FORGE_SESSION, 'web');
  assert.equal(calls[0].HELUO_FORGE_BIN, undefined);
});
