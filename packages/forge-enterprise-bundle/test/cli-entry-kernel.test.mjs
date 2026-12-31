/**
 * `@heluo/forge-enterprise-bundle` 共享 CLI 入口解析与自检内核单测（issue #758 PR 1）。
 *
 * 覆盖：
 *   1. `./cli-entry` 聚合出口与 `./cli-entry/{path,form,resolve}` 符号等价；
 *   2. 入口形态与保存/启动双谓词矩阵（win32 / POSIX）；
 *   3. npm shim 解析、显式路径、别名与安全边界（超界、路径穿越、无原生程序）；
 *   4. `./cli-selfcheck` 公共自检内核（固定 `--version`、`includeState`/`includeContract` 兼容、零子进程守门）；
 *   5. 四个内核源文件的纯函数与零 `child_process` 静态纪律。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import * as entryBarrel from '@heluo/forge-enterprise-bundle/cli-entry';
import * as entryPath from '@heluo/forge-enterprise-bundle/cli-entry/path';
import * as entryForm from '@heluo/forge-enterprise-bundle/cli-entry/form';
import * as entryResolve from '@heluo/forge-enterprise-bundle/cli-entry/resolve';
import {
  SELFCHECK_ARGS,
  SELFCHECK_CONTRACT,
  SELFCHECK_OUTPUT_LIMIT,
  SELFCHECK_PURPOSE,
  SELFCHECK_REASONS,
  SELFCHECK_STATES,
  SELFCHECK_TIMEOUT_MS,
  createSelfCheck,
  describeSelfCheck,
  summarizeSelfCheckOutput,
} from '@heluo/forge-enterprise-bundle/cli-selfcheck';

const WIN = 'win32';
const POSIX = 'linux';
const WIN_USERS = ['C:', 'Users'].join('\\');
const PREFIX = `${WIN_USERS}\\ci\\AppData\\Roaming\\npm`;
const PKG_DIR = `${PREFIX}\\node_modules\\@cli-tools\\dop`;
const NATIVE_EXE = `${PKG_DIR}\\bin\\dop.exe`;
const SHIM_SH = `${PREFIX}\\dop`;
const SHIM_CMD = `${PREFIX}\\dop.cmd`;

function fakeFs({ files = {}, dirs = [], modes = {} } = {}) {
  const norm = (value) => String(value).toLowerCase().replace(/\\/gu, '/');
  const fileMap = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]));
  const dirSet = new Set(dirs.map(norm));
  const modeMap = new Map(Object.entries(modes).map(([k, v]) => [norm(k), v]));
  return {
    statSync(target) {
      const key = norm(target);
      if (fileMap.has(key)) {
        return { isFile: () => true, isDirectory: () => false, size: fileMap.get(key).length, mode: modeMap.get(key) ?? 0o755 };
      }
      if (dirSet.has(key)) {
        return { isFile: () => false, isDirectory: () => true, size: 0, mode: 0o755 };
      }
      const err = new Error(`ENOENT: ${target}`);
      err.code = 'ENOENT';
      throw err;
    },
    readFileSync(target) {
      const key = norm(target);
      if (!fileMap.has(key)) {
        const err = new Error(`ENOENT: ${target}`);
        err.code = 'ENOENT';
        throw err;
      }
      return fileMap.get(key);
    },
    readdirSync(dir) {
      const key = norm(dir);
      const out = new Set();
      for (const candidate of fileMap.keys()) {
        if (candidate.slice(0, candidate.lastIndexOf('/')) === key) {
          out.add(candidate.slice(candidate.lastIndexOf('/') + 1));
        }
      }
      if (out.size === 0) {
        const err = new Error(`ENOENT: ${dir}`);
        err.code = 'ENOENT';
        throw err;
      }
      return [...out];
    },
  };
}

test('cli-entry 聚合导出与子路径引用完全一致', () => {
  for (const mod of [entryPath, entryForm, entryResolve]) {
    for (const [key, value] of Object.entries(mod)) {
      assert.equal(entryBarrel[key], value, `barrel 必须原样导出 ${key}`);
    }
  }
  assert.equal('isDirectlyExecutable' in entryForm, false, '已淘汰的单布尔谓词不得重新出现');
});

test('entry-path / entry-form：双平台候选名表与保存/启动双谓词', () => {
  assert.deepEqual(entryPath.candidateExecutableNames('dop', WIN), ['dop.exe', 'dop', 'dop.cmd', 'dop.ps1', 'dop.bat', 'dop.com']);
  assert.deepEqual(entryPath.candidateExecutableNames('dop', POSIX), ['dop']);
  const stat = { isFile: () => true, mode: 0o755 };
  assert.equal(entryForm.isStorableEntry({ path: SHIM_CMD, platform: WIN, stat }), true);
  assert.equal(entryForm.isSpawnableEntry({ path: SHIM_CMD, platform: WIN, stat }), false);
  assert.equal(entryForm.isSpawnableEntry({ path: NATIVE_EXE, platform: WIN, stat }), true);
  assert.equal(entryForm.isSpawnableEntry({ path: '/usr/local/bin/dop', platform: POSIX, stat }), true);
  assert.equal(entryForm.isSpawnableEntry({ path: '/usr/local/bin/dop', platform: POSIX, stat: { isFile: () => true, mode: 0o644 } }), false);
});

test('entry-resolve：npm shim 解析、安全超界与穿越拦截', () => {
  const fs = fakeFs({
    files: {
      [SHIM_SH]: 'exec node "$basedir/node_modules/@cli-tools/dop/bin/run.js" "$@"\n',
      [SHIM_CMD]: '@ECHO off\r\nnode "%~dp0\\node_modules\\@cli-tools\\dop\\bin\\run.js" %*\r\n',
      [NATIVE_EXE]: 'MZ...',
    },
    dirs: [PREFIX, `${PREFIX}\\node_modules`, `${PREFIX}\\node_modules\\@cli-tools`, PKG_DIR, `${PKG_DIR}\\bin`],
  });
  const res = entryResolve.resolveCommandEntry({
    tool: 'dop',
    value: 'dop',
    platform: WIN,
    env: { Path: PREFIX },
    fs,
  });
  assert.equal(res.ok, true);
  assert.equal(res.path, NATIVE_EXE);
  assert.equal(res.resolvedFrom, SHIM_SH);

  // 超出 SHIM_READ_LIMIT 拒绝解析
  const hugeFs = fakeFs({
    files: { [SHIM_CMD]: 'x'.repeat(entryResolve.SHIM_READ_LIMIT + 10) },
    dirs: [PREFIX],
  });
  const tooLarge = entryResolve.resolveNpmShim({ path: SHIM_CMD, platform: WIN, fs: hugeFs });
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.reason, entryResolve.RESOLVE_REASONS.TOO_LARGE);

  // 含 .. 路径穿越片段直接拒收
  assert.equal(entryResolve.shimTargetOf('node_modules/@cli-tools/../evil/run.js'), null);
});

test('cli-selfcheck：固定 --version、支持 includeState / includeContract 双契约与摘要清洗', async () => {
  const calls = [];
  const run = async (req) => {
    calls.push(req);
    return { exitCode: 0, stdout: '\n  tool\t1.0.0\u001b[0m\nsecond line', stderr: '', durationMs: 7.9 };
  };
  assert.deepEqual([...SELFCHECK_ARGS], ['--version']);
  assert.equal(SELFCHECK_CONTRACT, 1);
  assert.equal(SELFCHECK_PURPOSE, 'selfcheck');
  assert.equal(SELFCHECK_TIMEOUT_MS, 8000);
  assert.equal(SELFCHECK_OUTPUT_LIMIT, 200);

  const withState = createSelfCheck({ run, now: () => 1000, includeState: true });
  const r1 = await withState.check({ bin: '/opt/bin/dop', form: 'native' });
  assert.equal(r1.state, SELFCHECK_STATES.PASS);
  assert.equal(r1.ok, true);
  assert.equal(r1.output, 'tool 1.0.0 [0m');
  assert.deepEqual(calls, [{ bin: '/opt/bin/dop', args: ['--version'], purpose: 'selfcheck' }]);

  const withoutState = createSelfCheck({ run, now: () => 1000, includeState: false });
  const r2 = await withoutState.check({ bin: '/opt/bin/gh', form: 'native' });
  assert.equal('state' in r2, false);
  assert.equal(r2.ok, true);

  const d1 = describeSelfCheck(r1, { includeState: true, includeContract: false });
  assert.deepEqual(Object.keys(d1).sort(), ['argv', 'durationMs', 'exitCode', 'form', 'ok', 'output', 'reason', 'started', 'state']);
  const d2 = describeSelfCheck(r2, { includeState: false, includeContract: true });
  assert.deepEqual(Object.keys(d2).sort(), ['argv', 'contract', 'durationMs', 'exitCode', 'form', 'ok', 'output', 'reason', 'started']);

  // 无入口与不可启动不触达 run
  const prevCalls = calls.length;
  const noEntry = await withState.check({ bin: '' });
  const notSpawnable = await withState.check({ bin: SHIM_CMD, spawnable: false, form: 'wrapper' });
  assert.equal(noEntry.reason, SELFCHECK_REASONS.NO_ENTRY);
  assert.equal(notSpawnable.reason, SELFCHECK_REASONS.NOT_SPAWNABLE);
  assert.equal(calls.length, prevCalls);
  assert.equal(summarizeSelfCheckOutput('a'.repeat(SELFCHECK_OUTPUT_LIMIT + 5)).length, SELFCHECK_OUTPUT_LIMIT + 1);
});

test('内核源码纪律：零 child_process、零 node:fs、零 process.env', () => {
  const files = ['entry-path.mjs', 'entry-form.mjs', 'entry-resolve.mjs', 'selfcheck.mjs'];
  const stripComments = (source) => source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
  for (const name of files) {
    const code = stripComments(readFileSync(new URL(`../src/cli-entry/${name}`, import.meta.url), 'utf8'));
    assert.doesNotMatch(code, /from\s+['"](?:node:)?child_process['"]/u, `${name} 不得依赖 child_process`);
    assert.doesNotMatch(code, /\b(?:execSync|execFile|spawn|spawnSync)\s*\(/u, `${name} 不得直接启动子进程`);
    assert.doesNotMatch(code, /from\s+['"]node:fs['"]/u, `${name} 不得直接 import node:fs`);
    assert.doesNotMatch(code, /\bprocess\.env\b/u, `${name} 不得读取 process.env`);
    assert.doesNotMatch(code, /shell\s*:\s*true/u, `${name} 不得出现 shell:true`);
  }
  const formText = readFileSync(new URL('../src/cli-entry/entry-form.mjs', import.meta.url), 'utf8');
  const formImports = [...formText.matchAll(/from\s+'([^']+)'/gu)].map((match) => match[1]);
  assert.deepEqual(formImports, ['node:path'], 'entry-form 只能依赖 node:path');
});
