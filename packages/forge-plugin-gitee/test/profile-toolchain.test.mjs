/**
 * profile 工具链解析：单版本单路径——PATH（或显式配置）能提供可启动的 `gh` 时就沿用它；
 * 只有 PATH 上没有可用 `gh` 时，才回落到安装器装进 profile 的 `node_modules/.bin/gh`。
 */
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { apply } from '../src/index.mjs';
import { createFakeHost } from './helpers/fake-host.mjs';

async function makeProfile() {
  const dir = await mkdtemp(join(tmpdir(), 'forge-plugin-gitee-profile-'));
  await mkdir(join(dir, 'node_modules', '.bin'), { recursive: true });
  const bin = join(dir, 'node_modules', '.bin', 'gh');
  await writeFile(bin, '#!/bin/sh\nexit 0\n', 'utf8');
  await chmod(bin, 0o755);
  return { dir, bin };
}

/**
 * 夹具必须是**宿主真实形状**：`profileContext` 是扁平服务，目录直接在 `.dir`。
 * 曾经这里写成 `{ profile: { dir } }`，与实现犯同一个错，于是三个用例全绿、
 * 真实宿主上兜底恒为 null（issue #732）。
 */
function mountWith(profileDir, config = {}) {
  const host = createFakeHost();
  host.ctx.provide('profileContext', { dir: profileDir });
  host.ctx.provide('policy', { decide: () => ({ action: 'allow' }), executeAction: async () => ({ status: 'allow' }) });
  const mounted = host.mount(apply, config, '@heluo/forge-plugin-gitee');
  return { host, mounted };
}

test('runtime-deps 工具链：仅解析 forgeEnterpriseBase.deps，不再回落 profile .bin 或 PATH', async () => {
  const { dir, bin } = await makeProfile();
  const pathDir = await mkdtemp(join(tmpdir(), 'forge-plugin-gitee-path-'));
  const pathBin = join(pathDir, 'gh');
  await writeFile(pathBin, '#!/bin/sh\nexit 0\n', 'utf8');
  await chmod(pathBin, 0o755);
  const previous = process.env.PATH;
  process.env.PATH = pathDir;
  try {
    // 无 runtime-deps 时，即使 PATH 与 profile .bin 存在 gh 也不回落
    const noDeps = mountWith(dir);
    assert.equal(noDeps.mounted.ok, true, noDeps.mounted.error?.message);
    const missingSnapshot = noDeps.host.services.get('gitee').configSnapshot();
    assert.equal(missingSnapshot.entries.cliPath.origin, 'default');
    assert.equal(missingSnapshot.entries.cliPath.bin, null);
    assert.equal(missingSnapshot.runtimeDep.ready, false);

    // 提供 runtime-deps 时，直接解析受管入口
    const hostWithDeps = createFakeHost();
    hostWithDeps.ctx.provide('forgeEnterpriseBase', {
      deps: {
        resolve: (id) => (id === 'gitee-cli'
          ? { id: 'gitee-cli', ready: true, source: 'runtime-deps', version: '2.0.0', binPath: bin }
          : { id, ready: false, source: 'runtime-deps', version: null, binPath: null }),
      },
    });
    hostWithDeps.ctx.provide('policy', { decide: () => ({ action: 'allow' }), executeAction: async () => ({ status: 'allow' }) });
    const mountedDeps = hostWithDeps.mount(apply, {}, '@heluo/forge-plugin-gitee');
    assert.equal(mountedDeps.ok, true, mountedDeps.error?.message);
    const readySnapshot = hostWithDeps.services.get('gitee').configSnapshot();
    assert.equal(readySnapshot.entries.cliPath.bin, bin);
    assert.equal(readySnapshot.runtimeDep.ready, true);
    assert.equal(readySnapshot.runtimeDep.version, '2.0.0');
  } finally {
    process.env.PATH = previous;
    await rm(pathDir, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});

test('profile 工具链：显式 cliPath 仍压过 profile 内的 gh', async () => {
  const { dir } = await makeProfile();
  try {
    const explicit = join(dir, 'custom-gh');
    await writeFile(explicit, '#!/bin/sh\nexit 0\n', 'utf8');
    await chmod(explicit, 0o755);
    const { host, mounted } = mountWith(dir, { cliPath: explicit });
    assert.equal(mounted.ok, true, mounted.error?.message);
    const snapshot = host.services.get('gitee').configSnapshot();
    assert.equal(snapshot.entries.cliPath.origin, 'config');
    assert.equal(snapshot.entries.cliPath.path, explicit);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/**
 * 反例（issue #732）：`profileContext` 只有扁平 `.dir` 一种形状。若有人（或实现）再把目录
 * 套进 `.profile` 一层，必须**取不到**而不是"两种形状都认"——后者会把宿主契约的偏差藏起来，
 * 下次宿主真的改了形状就没人发现。
 */
test('profile 工具链：形状写错（嵌套 .profile.dir）时不得回落到 profile', async () => {
  const { dir } = await makeProfile();
  const previous = process.env.PATH;
  process.env.PATH = '';
  try {
    const host = createFakeHost();
    host.ctx.provide('profileContext', { profile: { dir } });
    host.ctx.provide('policy', { decide: () => ({ action: 'allow' }), executeAction: async () => ({ status: 'allow' }) });
    const mounted = host.mount(apply, {}, '@heluo/forge-plugin-gitee');
    assert.equal(mounted.ok, true, mounted.error?.message);
    const snapshot = host.services.get('gitee').configSnapshot();
    assert.equal(snapshot.entries.cliPath.origin, 'default');
    assert.equal(snapshot.entries.cliPath.bin, null, '错误嵌套不得被当成目录：未解析到入口时 bin 必须为 null');
  } finally {
    process.env.PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});
