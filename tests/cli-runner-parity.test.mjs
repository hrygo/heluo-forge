/**
 * 跨包同源守门（#758 PR 2）：锁定 `@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-gitee`
 * 共用 `@heluo/forge-enterprise-bundle/cli-runner` 的唯一受控执行、环境白名单与先脱敏后截断内核，
 * 防止后续单侧改动再次引发 `ENV_ALLOWLIST`（如 `HELUO_FORGE_BIN`）或截断/脱敏顺序漂移。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import * as kernel from '../packages/forge-enterprise-bundle/src/cli-runner/index.mjs';
import * as devops from '../packages/forge-plugin-devops/src/cli-runner.mjs';
import * as gitee from '../packages/forge-plugin-gitee/src/gitee-cli.mjs';

test('单源引用守门：devops 与 gitee 共用底座同一份脱敏与执行常量', () => {
  assert.equal(devops.scrubSecrets, kernel.scrubSecrets);
  assert.equal(gitee.scrubSecrets, kernel.scrubSecrets);
  assert.equal(gitee.redactionKinds, kernel.redactionKinds);
  assert.equal(devops.DEFAULT_MAX_OUTPUT_BYTES, kernel.DEFAULT_MAX_OUTPUT_BYTES);
  assert.equal(gitee.DEFAULT_MAX_OUTPUT_BYTES, kernel.DEFAULT_MAX_OUTPUT_BYTES);
  assert.equal(devops.INVOCATION_KEYS, kernel.INVOCATION_KEYS);
  assert.equal(gitee.INVOCATION_KEYS, kernel.INVOCATION_KEYS);
});

test('ENV_ALLOWLIST 跨包对齐：共同包含完整 BASE_ENV_ALLOWLIST，仅各自追加专属凭据键', () => {
  for (const key of kernel.BASE_ENV_ALLOWLIST) {
    assert.ok(devops.ENV_ALLOWLIST.includes(key), `devops 缺失基础白名单键：${key}`);
    assert.ok(gitee.ENV_ALLOWLIST.includes(key), `gitee 缺失基础白名单键：${key}`);
  }
  assert.deepEqual(
    devops.ENV_ALLOWLIST.filter((key) => !gitee.ENV_ALLOWLIST.includes(key)),
    ['DEVOPS_API_KEY'],
  );
  assert.deepEqual(
    gitee.ENV_ALLOWLIST.filter((key) => !devops.ENV_ALLOWLIST.includes(key)),
    ['GITEE_TOKEN'],
  );
});

test('跨截断边界行为对齐：devops 与 gitee 出口均严格先脱敏再截断且零前缀残留', async () => {
  const sample = ['synthetic', 'parity', 'boundary', '001'].join('-');
  const filler = 'x'.repeat(20);
  const tail = 'z'.repeat(20);
  const payload = `${filler} key=${sample} ${tail}`;
  const execFile = (_bin, _args, _options, callback) => {
    callback(null, payload, '');
    return { pid: 1 };
  };

  const devopsRes = await devops.createCliRunner({
    execFile,
    processEnv: { PATH: '/usr/bin', DEVOPS_API_KEY: sample },
    maxOutputBytes: 30,
  }).run({ bin: 'dop', args: ['--version'] });

  const giteeRes = await gitee.createGiteeRunner({
    execFile,
    env: { PATH: '/usr/bin', GITEE_TOKEN: sample },
    maxOutputBytes: 30,
  }).run({ bin: 'gh', args: ['--version'] });

  assert.equal(devopsRes.truncated, true);
  assert.equal(giteeRes.truncated, true);
  assert.equal(devopsRes.stdout, `${filler} key=*** z`);
  assert.equal(giteeRes.stdout, devopsRes.stdout);
  assert.equal(giteeRes.redacted, true);
  assert.deepEqual(giteeRes.redactionKinds, ['token']);
});
