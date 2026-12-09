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
  const dir = await mkdtemp(join(tmpdir(), 'forge-gitee-profile-'));
  await mkdir(join(dir, 'node_modules', '.bin'), { recursive: true });
  const bin = join(dir, 'node_modules', '.bin', 'gh');
  await writeFile(bin, '#!/bin/sh\nexit 0\n', 'utf8');
  await chmod(bin, 0o755);
  return { dir, bin };
}

function mountWith(profileDir, config = {}) {
  const host = createFakeHost();
  host.ctx.provide('profileContext', { profile: { dir: profileDir } });
  host.ctx.provide('policy', { decide: () => ({ action: 'allow' }), executeAction: async () => ({ status: 'allow' }) });
  const mounted = host.mount(apply, config, '@heluo/forge-plugin-gitee');
  return { host, mounted };
}

test('profile 工具链：PATH 没有 gh 时才回落到 profile 副本', async () => {
  const { dir, bin } = await makeProfile();
  const previous = process.env.PATH;
  process.env.PATH = '';
  try {
    const { host, mounted } = mountWith(dir);
    assert.equal(mounted.ok, true, mounted.error?.message);
    const snapshot = host.services.get('gitee').configSnapshot();
    assert.equal(snapshot.entries.cliPath.origin, 'default');
    assert.equal(snapshot.entries.cliPath.bin, bin, 'PATH 没有可用 gh 时应回落到 profile');
  } finally {
    process.env.PATH = previous;
    await rm(dir, { recursive: true, force: true });
  }
});

test('profile 工具链：PATH 已有可用 gh 时优先 PATH', async () => {
  const { dir } = await makeProfile();
  const pathDir = await mkdtemp(join(tmpdir(), 'forge-gitee-path-'));
  const pathBin = join(pathDir, 'gh');
  await writeFile(pathBin, '#!/bin/sh\nexit 0\n', 'utf8');
  await chmod(pathBin, 0o755);
  const previous = process.env.PATH;
  process.env.PATH = pathDir;
  try {
    const { host, mounted } = mountWith(dir);
    assert.equal(mounted.ok, true, mounted.error?.message);
    const snapshot = host.services.get('gitee').configSnapshot();
    assert.equal(snapshot.entries.cliPath.bin, pathBin, 'PATH 命中时不得被 profile 副本抢走');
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
