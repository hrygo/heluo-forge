/**
 * 下载基线的状态文件存储（V0.5）：原子写、LRU、仅当前用户权限、缺 profile/损坏降级。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createFileBaselineStore, baselinePathOf, DEFAULT_BASELINE_LIMIT } from '../src/baselines.mjs';

test('baselinePathOf：home 优先，回退 dir，缺两者返回 null', () => {
  assert.equal(baselinePathOf({ home: '/h', dir: '/d' }), join('/h', 'forge-docs', 'baselines.json'));
  assert.equal(baselinePathOf({ dir: '/d' }), join('/d', 'forge-docs', 'baselines.json'));
  assert.equal(baselinePathOf({}), null);
  assert.equal(baselinePathOf(null), null);
});

test('写后读往返：状态文件是 JSON，文件权限 0600', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-docs-baseline-'));
  try {
    const unavailable = [];
    const store = createFileBaselineStore({
      profileContext: { dir: root },
      onUnavailable: (r) => unavailable.push(r),
    });
    await store.set('f1', { version: 3, mtime: '2026-12-01', sha256: 'abc' });
    assert.deepEqual(unavailable, []);
    const item = await store.get('f1');
    assert.equal(item.version, 3);
    assert.equal(item.sha256, 'abc');
    assert.ok(item.at > 0);

    const raw = JSON.parse(await readFile(store.path, 'utf8'));
    assert.equal(raw.items.f1.version, 3);
    const info = await stat(store.path);
    assert.equal(info.mode & 0o777, 0o600, '基线文件仅当前用户可读写');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('remove 删除指定条目，不影响其余', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-docs-baseline-'));
  try {
    const store = createFileBaselineStore({ profileContext: { dir: root } });
    await store.set('f1', { version: 1 });
    await store.set('f2', { version: 2 });
    await store.remove('f1');
    assert.equal(await store.get('f1'), null);
    assert.equal((await store.get('f2')).version, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('超过上限按最近使用时间 LRU 淘汰', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-docs-baseline-'));
  try {
    const limit = 3;
    const store = createFileBaselineStore({ profileContext: { dir: root }, limit });
    // 用显式 at 控制时间，避免测试内 sleep
    await store.set('a', { version: 1, at: 100 });
    await store.set('b', { version: 2, at: 200 });
    await store.set('c', { version: 3, at: 300 });
    await store.set('d', { version: 4, at: 400 }); // a 最旧，应被淘汰
    assert.equal(await store.get('a'), null);
    assert.equal((await store.get('b')).version, 2);
    assert.equal((await store.get('d')).version, 4);
    assert.equal(DEFAULT_BASELINE_LIMIT, 200);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('缺 profileContext → get 返回 null，记一次 no-profile，不阻断', async () => {
  const reasons = [];
  const store = createFileBaselineStore({
    profileContext: null,
    onUnavailable: (r) => reasons.push(r),
  });
  assert.equal(store.path, null);
  assert.equal(await store.get('f1'), null);
  await store.set('f1', { version: 1 }); // 不抛
  assert.deepEqual(reasons, ['no-profile']);
  await store.get('f2');
  assert.equal(reasons.length, 1, '降级只记一次');
});

test('状态文件损坏 → 降级为无基线，记一次 corrupt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-docs-baseline-'));
  try {
    const reasons = [];
    const store = createFileBaselineStore({
      profileContext: { dir: root },
      onUnavailable: (r) => reasons.push(r),
    });
    // 先写一份合法文件，再破坏它
    await store.set('f1', { version: 1 });
    await writeFile(store.path, '{not-json', 'utf8');
    // 新建 store 实例，避免 warned 去重影响断言
    const store2 = createFileBaselineStore({
      profileContext: { dir: root },
      onUnavailable: (r) => reasons.push(r),
    });
    assert.equal(await store2.get('f1'), null);
    assert.deepEqual(reasons, ['corrupt']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
