/**
 * profile 工具链兜底的**装配路径**（issue #732）：`apply()` → `profileCliBinOf()` → `cli-access`。
 *
 * 为什么单独一个文件：`cli-access.test.mjs` 直接构造 `createCliAccess({ profileBin })`，
 * 绕过了把 `ctx.get('profileContext')` 变成目录的那一步。缺陷恰好在这一步——宿主给的是
 * 扁平服务（目录在 `profileContext.dir`），实现却多读了一层 `.profile?.dir`，于是真机上
 * 恒为 null；而夹具若是照着错形状写，用例仍然全绿。这里只走真实模块，用真实 fs，
 * 保证"形状写错时这条用例会红"。
 *
 * 平台：夹具是 POSIX 脚本（`#!/bin/sh` + 执行位），与 `forge-plugin-gitee` 同名用例一致；
 * Windows 上该形状不是可启动入口，故显式跳过并留说明，不用"两边都认"把契约偏差藏起来。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { apply, READ_ACTIONS, SERVICE_KEY } from '../src/index.mjs';
import { ENV_KEYS } from '../src/runtime-config.mjs';

const POSIX_ONLY = process.platform === 'win32';

/** 只登记、放行的策略桩：装配层需要 `catalog`（Map）+ `executeAction`。 */
function admitAllPolicy() {
  return {
    catalog: new Map(READ_ACTIONS.map((action) => [action, { action, kind: 'read', enabled: true }])),
    executeAction: async (ctx, action, exec, operation) => operation(),
  };
}

/** 最小宿主：只提供 `apply()` 真正会读的服务。 */
function host(providers = {}) {
  const provided = new Map();
  const ctx = {
    get: (key) => {
      if (Object.hasOwn(providers, key)) return providers[key];
      if (key === 'policy') return admitAllPolicy();
      return undefined;
    },
    provide: (key, value) => {
      provided.set(key, value);
      return () => provided.delete(key);
    },
    effect: () => {},
    inject: () => () => {},
    tools: { register: () => () => {} },
  };
  return { ctx, provided };
}

/** profile 目录 + 安装器会留下的入口（安装器装 `@cli-tools/dop` 后 pnpm 在 `.bin` 留壳）。 */
function makeProfile() {
  const dir = mkdtempSync(path.join(tmpdir(), 'forge-devops-profile-'));
  const binDir = path.join(dir, 'node_modules', '.bin');
  mkdirSync(binDir, { recursive: true });
  const bin = path.join(binDir, 'dop');
  writeFileSync(bin, '#!/bin/sh\nexit 0\n', 'utf8');
  chmodSync(bin, 0o755);
  return { dir, bin };
}

function withEnv(overrides, run) {
  const names = [...Object.values(ENV_KEYS), 'PATH', 'Path'];
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  try {
    for (const name of Object.values(ENV_KEYS)) delete process.env[name];
    for (const [name, value] of Object.entries(overrides)) process.env[name] = value;
    return run();
  } finally {
    for (const name of names) {
      const value = saved.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

test('profile 工具链：宿主扁平形状下，PATH 没有 dop 时回落到 profile 副本', { skip: POSIX_ONLY }, async () => {
  const { dir, bin } = makeProfile();
  try {
    await withEnv({ PATH: '', Path: '' }, () => {
      const { ctx, provided } = host({ profileContext: { dir } });
      apply(ctx, {});
      const snapshot = provided.get(SERVICE_KEY).cliSnapshot();
      assert.equal(snapshot.entries.dopBin.path, bin, '扁平 profileContext.dir 必须能解析出 profile 入口');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('profile 工具链：形状写错（嵌套 .profile.dir）时不得回落到 profile', { skip: POSIX_ONLY }, async () => {
  const { dir } = makeProfile();
  try {
    await withEnv({ PATH: '', Path: '' }, () => {
      const { ctx, provided } = host({ profileContext: { profile: { dir } } });
      apply(ctx, {});
      const snapshot = provided.get(SERVICE_KEY).cliSnapshot();
      assert.notEqual(snapshot.entries.dopBin.path, path.join(dir, 'node_modules', '.bin', 'dop'),
        '错误嵌套不得被当成目录：认下两种形状会把宿主契约的偏差藏起来');
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
