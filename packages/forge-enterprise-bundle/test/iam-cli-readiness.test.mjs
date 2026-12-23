import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  IAM_CLI_PACKAGE,
  IAM_CLI_STATES,
  iamCliReadiness,
} from '../src/iam-cli-readiness.mjs';

test('IAM CLI 就绪：仅依赖 runtime-deps，未就绪时返回 missing 且不关注登录状态', async () => {
  const missingFromService = await iamCliReadiness({
    runtimeDeps: {
      resolve(id) {
        assert.equal(id, 'iam-cli');
        return { id: 'iam-cli', ready: false, source: 'runtime-deps', binPath: null, version: null };
      },
    },
    env: { PATH: '/usr/bin:/bin' },
  });
  assert.equal(missingFromService.state, IAM_CLI_STATES.MISSING);
  assert.equal(missingFromService.ready, false);
  assert.equal(missingFromService.entry, null);
  assert.equal(missingFromService.source, null);
  assert.match(missingFromService.fix, /运行期依赖/u);

  const missingNoService = await iamCliReadiness({
    env: { PATH: '/usr/bin:/bin', DSH_HOME: '/nonexistent-dsh-home-for-test' },
  });
  assert.equal(missingNoService.state, IAM_CLI_STATES.MISSING);
  assert.equal(missingNoService.ready, false);
});

test('IAM CLI 就绪：runtime-deps 已就绪即返回 available，不执行任何登录探测', async () => {
  const runtimeDeps = {
    resolve(id) {
      assert.equal(id, 'iam-cli');
      return {
        id: 'iam-cli',
        ready: true,
        source: 'runtime-deps',
        packageName: IAM_CLI_PACKAGE,
        version: '2.1.0',
        binPath: '/synthetic/dsh-home/runtime-deps/node_modules/@cli-tools/iam/bin/iam',
      };
    },
  };
  const result = await iamCliReadiness({ runtimeDeps, env: { PATH: '' } });
  assert.equal(result.state, IAM_CLI_STATES.AVAILABLE);
  assert.equal(result.ready, true);
  assert.equal(result.source, 'runtime-deps');
  assert.equal(result.version, '2.1.0');
  assert.equal(result.entry, '/synthetic/dsh-home/runtime-deps/node_modules/@cli-tools/iam/bin/iam');
  assert.equal(result.fix, null);
  assert.deepEqual(Object.values(IAM_CLI_STATES).sort(), ['available', 'missing']);
});

test('IAM CLI 就绪：无 runtimeDeps 服务或来源非 runtime-deps 时一律返回 missing，不回落 PATH', async (t) => {
  const pathDir = mkdtempSync(join(tmpdir(), 'heluo-iam-path-'));
  t.after(() => {
    rmSync(pathDir, { recursive: true, force: true });
  });

  writeFileSync(join(pathDir, process.platform === 'win32' ? 'iam.exe' : 'iam'), '');
  const noService = await iamCliReadiness();
  assert.equal(noService.state, IAM_CLI_STATES.MISSING);
  assert.equal(noService.ready, false);
  assert.equal(noService.entry, null);

  const nonManaged = await iamCliReadiness({
    runtimeDeps: {
      resolve: () => ({ id: 'iam-cli', ready: true, source: 'override', binPath: join(pathDir, 'iam') }),
    },
  });
  assert.equal(nonManaged.state, IAM_CLI_STATES.MISSING);
  assert.equal(nonManaged.ready, false);

  const throwing = await iamCliReadiness({
    runtimeDeps: {
      resolve: () => { throw new Error('boom'); },
    },
  });
  assert.equal(throwing.state, IAM_CLI_STATES.MISSING);
  assert.equal(throwing.ready, false);
});
