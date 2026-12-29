/**
 * Tests of what the shell tells about a failure: the installer's verdict as it
 * is repeated, the entry written to the log, what the status page is given,
 * and the rules the page itself keeps.
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import {
  DEFAULT_DIAGNOSTIC_MAX_BYTES,
  DEFAULT_DIAGNOSTIC_MAX_ROTATIONS,
  DIAGNOSTIC_LOG_PARTS,
  INSTALL_TIMING_FILE,
  INSTALL_TIMING_SCHEMA,
  REASON_LIMIT,
  REMEDY_LIMIT,
  appendDiagnostic,
  clipped,
  consumeInstallTiming,
  diagnosisRecord,
  diagnosticLogPath,
  diagnosticRotatedLogPath,
  failureRecord,
  firstRunDone,
  firstRunStopped,
  iamLoginRecord,
  installEnvironmentEntry,
  installTimingEntry,
  installerTimings,
  installerVerdict,
  readDiagnosisTarget,
  readInstallTiming,
  rendererCrashRecord,
  statusQuery,
} from '../src/diagnostic.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const POSIX = process.platform !== 'win32';

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-diagnostic-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const AT = new Date('2026-11-25T12:00:00.000Z');

/** An installer verdict as the shell's error about the first run carries it. */
const DETAILS = Object.freeze({
  code: 'IAM_DISCOVERY_FAILED',
  reason: 'init: 读取 IAM Discovery 失败（fetch failed）：https://idp.corp.example/x',
  next: '确认这台机器能访问企业 IAM 后重试；密钥文件仍保留。',
  lines: ['企业插件初始化', 'profile：web'],
  warnings: ['warn: 一条警告'],
});

test('the verdict repeats the installer: its code, reason, remedy, and only the strings it printed', () => {
  assert.deepEqual(installerVerdict({ ...DETAILS, lines: [...DETAILS.lines, { not: 'a string' }, undefined], env: { TOKEN: 'x' } }), {
    code: DETAILS.code,
    reason: DETAILS.reason,
    remedy: DETAILS.next,
    lines: DETAILS.lines,
    warnings: DETAILS.warnings,
  });
  // Line breaks in what the installer said are folded: the page gets one line, the log stays readable.
  assert.equal(installerVerdict({ ...DETAILS, reason: 'first line\n\tsecond   line  ' }).reason, 'first line second line');
});

test('反向：没有结论时什么都不编造', () => {
  const empty = { code: 'UNKNOWN', reason: '', remedy: '', lines: [], warnings: [] };
  for (const missing of [undefined, null, {}, { code: '' }, { lines: 'not a list', warnings: 42 }]) {
    assert.deepEqual(installerVerdict(missing), empty);
  }
});

test('a line is cut to its limit, and only when it is longer', () => {
  assert.equal(clipped('short', 10), 'short');
  assert.equal(clipped('  a  b\n c\t', 10), 'a b c');
  assert.equal(clipped('x'.repeat(REASON_LIMIT), REASON_LIMIT).length, REASON_LIMIT);
  const cut = clipped('x'.repeat(REASON_LIMIT + 300), REASON_LIMIT);
  assert.equal(cut.length, REASON_LIMIT);
  assert.ok(cut.endsWith('…') && cut.startsWith('x'));
  // What is kept is the beginning: the code and the cause come first in what the installer prints.
  // Twenty-nine characters and the ellipsis make the limit of thirty.
  assert.equal(clipped('IAM_CLIENT_SECRET_PROVISION_FAILED: the store refused it', 30), 'IAM_CLIENT_SECRET_PROVISION_F…');
});

test('the status page is given the verdict; where the installer said nothing the shell\'s guidance stands in', () => {
  const verdict = installerVerdict(DETAILS);
  const fallback = '回到企业网络后从托盘菜单重试。';
  assert.deepEqual(statusQuery({ state: 'initializing' }), { state: 'initializing' });
  assert.deepEqual(statusQuery({ state: 'failed', code: 'ASSETS_INVALID', fallback }), { state: 'failed', code: 'ASSETS_INVALID', remedy: fallback });
  // A package refused before the installer ran has no verdict and no log line about one.
  assert.deepEqual(statusQuery({ state: 'failed', code: 'ASSETS_NOT_FOUND', verdict: null, fallback, log: '/data/logs/first-run.log' }), {
    state: 'failed',
    code: 'ASSETS_NOT_FOUND',
    remedy: fallback,
    log: '/data/logs/first-run.log',
  });
  assert.deepEqual(statusQuery({ state: 'failed', code: 'FIRST_RUN_FAILED', verdict, fallback, log: '/data/logs/first-run.log' }), {
    state: 'failed',
    code: 'FIRST_RUN_FAILED',
    installer: 'IAM_DISCOVERY_FAILED',
    reason: DETAILS.reason,
    remedy: DETAILS.next,
    log: '/data/logs/first-run.log',
  });
  // The installer's remedy wins over the generic guidance; an installer without one defers to it.
  assert.equal(statusQuery({ state: 'failed', code: 'FIRST_RUN_FAILED', verdict, fallback }).remedy, DETAILS.next);
  const silent = installerVerdict({ code: 'VERIFY_FAILED', reason: 'init: 安装后核验失败' });
  assert.deepEqual(statusQuery({ state: 'failed', code: 'FIRST_RUN_FAILED', verdict: silent, fallback }), {
    state: 'failed',
    code: 'FIRST_RUN_FAILED',
    installer: 'VERIFY_FAILED',
    reason: 'init: 安装后核验失败',
    remedy: fallback,
  });
  // Nothing is added for what neither said, and an empty log path is not a path.
  assert.deepEqual(statusQuery({ state: 'failed', code: 'FIRST_RUN_FAILED', verdict: installerVerdict(undefined), fallback: '', log: '' }), {
    state: 'failed',
    code: 'FIRST_RUN_FAILED',
    installer: 'UNKNOWN',
  });
});

test('反向：交给状态页的每一段都是一行且有上限', () => {
  const long = installerVerdict({ code: 'X', reason: `a\n${'r'.repeat(REASON_LIMIT + 50)}`, next: `b\n${'n'.repeat(REMEDY_LIMIT + 50)}` });
  const query = statusQuery({ state: 'failed', code: 'FIRST_RUN_FAILED', verdict: long });
  assert.equal(query.reason.length, REASON_LIMIT);
  assert.equal(query.remedy.length, REMEDY_LIMIT);
  for (const [key, value] of Object.entries(query)) {
    assert.equal(typeof value, 'string', `${key} is text`);
    assert.equal(/[\r\n]/u.test(value), false, `${key} is one line`);
  }
});

test('the log entry of a stopped first run is the installer\'s account, whole and in order', () => {
  const entry = firstRunStopped({ at: AT, code: 'FIRST_RUN_FAILED', verdict: installerVerdict(DETAILS) });
  assert.equal(
    entry,
    [
      '=== 2026-11-25T12:00:00.000Z 企业配置初始化：失败 ===',
      '错误码：FIRST_RUN_FAILED（安装器 IAM_DISCOVERY_FAILED）',
      `原因：${DETAILS.reason}`,
      `处理：${DETAILS.next}`,
      '回显：',
      '  企业插件初始化',
      '  profile：web',
      '警告：',
      '  warn: 一条警告',
    ].join('\n'),
  );
  // What the installer did not say is marked as such, not left out as if it had been read.
  const bare = firstRunStopped({ at: AT, code: 'FIRST_RUN_FAILED', verdict: installerVerdict({ code: 'PNPM_REQUIRED' }) });
  assert.equal(bare, '=== 2026-11-25T12:00:00.000Z 企业配置初始化：失败 ===\n错误码：FIRST_RUN_FAILED（安装器 PNPM_REQUIRED）\n原因：（安装器未给出）\n处理：（安装器未给出）');
});

test('the log entry of a refused package is the shell\'s own account, with what was wrong in the package', () => {
  const error = Object.assign(new Error('the employee package is not intact'), { details: { problems: ['TARBALL does not match its digest', 'installer/x.mjs is missing'] } });
  assert.equal(
    firstRunStopped({ at: AT, code: 'ASSETS_INVALID', verdict: null, error }),
    [
      '=== 2026-11-25T12:00:00.000Z 企业配置初始化：失败 ===',
      '错误码：ASSETS_INVALID',
      '说明：the employee package is not intact',
      '问题：',
      '  TARBALL does not match its digest',
      '  installer/x.mjs is missing',
    ].join('\n'),
  );
  // Without problems there is no list of them, and without an error nothing is invented.
  assert.equal(firstRunStopped({ at: AT, code: 'ASSETS_NOT_FOUND', error: new Error('no employee package was found') }), '=== 2026-11-25T12:00:00.000Z 企业配置初始化：失败 ===\n错误码：ASSETS_NOT_FOUND\n说明：no employee package was found');
});

test('the log entry of a completed first run carries the installer\'s conclusion and output', () => {
  const outcome = { code: 0, lines: ['状态：已安装同版本 1.2.3-corp.1，本次不写入', { not: 'a string' }], warnings: [], result: { ok: true, status: 'already-installed' } };
  assert.equal(
    firstRunDone({ at: AT, outcome }),
    '=== 2026-11-25T12:00:00.000Z 企业配置初始化：完成 ===\n安装器结论：already-installed（退出码 0）\n回显：\n  状态：已安装同版本 1.2.3-corp.1，本次不写入',
  );
  assert.equal(firstRunDone({ at: AT, outcome: undefined }), '=== 2026-11-25T12:00:00.000Z 企业配置初始化：完成 ===\n安装器结论：UNKNOWN（退出码 UNKNOWN）');
});

test('the first-run log includes the shell-side stage timings when given, without leaking unknown fields', () => {
  const done = firstRunDone({
    at: AT,
    outcome: { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed', timings: { host: 12 } } },
    shellTimings: { assets: 5, prepare: 7, installer: 345, finish: 3, 'synthetic-secret-value': 1, bad: -1 },
  });
  assert.equal(done.includes('分步耗时（毫秒）：host=12'), true);
  assert.equal(done.includes('壳侧耗时（毫秒）：assets=5 prepare=7 installer=345 finish=3'), true);
  assert.equal(done.includes('synthetic-secret-value'), false);
  assert.equal(done.includes('bad='), false);
});

test('the first-run log says how long the installer\'s finished steps took, on success and on failure', () => {
  const timings = { host: 12, install: 345, provision: 20 };
  const done = firstRunDone({ at: AT, outcome: { code: 0, lines: [], warnings: [], result: { ok: true, status: 'installed', timings } } });
  assert.equal(done.endsWith('\n分步耗时（毫秒）：host=12 install=345 provision=20'), true);
  const stopped = firstRunStopped({ at: AT, code: 'FIRST_RUN_FAILED', verdict: installerVerdict({ code: 'INSTALL_FAILED', reason: 'x', timings: { host: 5, install: 300000 } }) });
  assert.equal(stopped.endsWith('\n分步耗时（毫秒）：host=5 install=300000'), true);
  // A name or a time that is not the installer's own is not repeated, and nothing measured leaves no line.
  const odd = installerVerdict({ code: 'INSTALL_FAILED', timings: { 'synthetic-secret-value': 1, install: '300000 ms', verify: -1, host: 3.5, toolchain: '7', ['a'.repeat(25)]: 1 } });
  assert.deepEqual(odd.timings, undefined);
  assert.equal(JSON.stringify(odd).includes('synthetic-secret-value'), false);
  assert.equal(firstRunDone({ at: AT, outcome: { code: 0, result: { status: 'installed', timings: { host: 1.5 } } } }).includes('分步耗时'), false);
  assert.deepEqual(installerTimings({ host: 12, bad: -1, 'synthetic-secret-value': 1 }), { host: 12 });
  assert.equal(installerTimings({ bad: 'x', host: 1.5 }), undefined);
});

test('安装器时间回执：只接受格式正确的脱敏字段，首启日志一行 install.timing（正反向）', (t) => {
  const root = temp(t);
  const path = join(root, INSTALL_TIMING_FILE);
  const timing = {
    schema: INSTALL_TIMING_SCHEMA,
    ok: true,
    failedStage: 'none',
    drive: 'D:',
    totalMs: 12345,
    processCheckMs: 456,
    oldUninstallMs: 321,
    oldDirMoved: true,
    extractMs: 9000,
    installFilesMs: 12000,
    extractAttempts: 2,
    extractExitCodes: '2,0',
  };
  writeFileSync(path, `${JSON.stringify(timing)}\n`);
  const read = readInstallTiming(path);
  assert.deepEqual(read, {
    ok: true,
    failedStage: 'none',
    drive: 'D:',
    totalMs: 12345,
    processCheckMs: 456,
    oldUninstallMs: 321,
    oldDirMoved: true,
    extractMs: 9000,
    installFilesMs: 12000,
    extractAttempts: 2,
    extractExitCodes: '2,0',
  });
  assert.equal(installTimingEntry({ at: AT, timing: read }),
    '=== 2026-11-25T12:00:00.000Z install.timing ===\n'
    + 'install.timing：ok=true drive=D: totalMs=12345 processCheckMs=456 oldUninstallMs=321 oldDirMoved=true extractMs=9000 installFilesMs=12000 extractAttempts=2 extractExitCodes=2,0 failedStage=none');
  // Receipts from an older installer without the newer optional fields still read as before.
  const legacy = { ...timing };
  delete legacy.processCheckMs;
  delete legacy.oldDirMoved;
  writeFileSync(path, JSON.stringify(legacy));
  const legacyRead = readInstallTiming(path);
  assert.equal(Object.hasOwn(legacyRead, 'processCheckMs'), false);
  assert.equal(Object.hasOwn(legacyRead, 'oldDirMoved'), false);
  assert.equal(installTimingEntry({ at: AT, timing: legacyRead }).includes('processCheckMs='), false);
  const failed = readInstallTiming((() => {
    const failedPath = join(root, 'failed.json');
    writeFileSync(failedPath, JSON.stringify({ ...timing, ok: false, failedStage: 'extract', extractAttempts: 4, extractExitCodes: '2,2,2,2' }));
    return failedPath;
  })());
  assert.equal(failed.failedStage, 'extract');
  assert.equal(failed.extractAttempts, 4);
  assert.equal(installTimingEntry({ at: AT, timing: failed }).includes('extractExitCodes=2,2,2,2'), true);

  // Missing, unreadable or malformed receipts are ignored, not repeated.
  assert.equal(readInstallTiming(join(root, 'missing.json')), null);
  for (const bad of [
    '{ not json',
    JSON.stringify({ ...timing, schema: 'other' }),
    JSON.stringify({ ...timing, ok: 'true' }),
    JSON.stringify({ ...timing, failedStage: 'D:\\private' }),
    JSON.stringify({ ...timing, drive: 'D:\\private' }),
    JSON.stringify({ ...timing, totalMs: -1 }),
    JSON.stringify({ ...timing, totalMs: 1.5 }),
    JSON.stringify({ ...timing, extractAttempts: '1' }),
    JSON.stringify({ ...timing, processCheckMs: -1 }),
    JSON.stringify({ ...timing, processCheckMs: '456' }),
    JSON.stringify({ ...timing, processPrompted: 'true' }),
    JSON.stringify({ ...timing, processPromptMs: -1 }),
    JSON.stringify({ ...timing, finalizeMs: '80' }),
    JSON.stringify({ ...timing, oldDirMoved: 'true' }),
    JSON.stringify({ ...timing, moveMs: -1 }),
    JSON.stringify({ ...timing, archiveMs: '500' }),
    JSON.stringify({ ...timing, uninstallerMs: 1.5 }),
    JSON.stringify({ ...timing, extractExitCodes: '2; D:\\private' }),
    JSON.stringify({ ...timing, extractExitCodes: '2'.repeat(121) }),
  ]) {
    writeFileSync(path, bad);
    assert.equal(readInstallTiming(path), null, bad);
  }
  // Extra text in the receipt never reaches the log.
  writeFileSync(path, JSON.stringify({ ...timing, reason: 'D:\\private\\install', nested: { token: 'synthetic-secret-value' } }));
  const clean = readInstallTiming(path);
  assert.equal(Object.hasOwn(clean, 'reason'), false);
  assert.equal(JSON.stringify(clean).includes('synthetic-secret-value'), false);
  assert.equal(installTimingEntry({ at: AT, timing: null }), '');
});

test('安装回执的细分计时：搬移、残留清扫、归档搬运、写归档与写卸载器各自入日志，旧回执照旧解析；读后即删', (t) => {
  const root = temp(t);
  const path = join(root, INSTALL_TIMING_FILE);
  const timing = {
    schema: INSTALL_TIMING_SCHEMA, ok: true, failedStage: 'none', drive: 'C:',
    totalMs: 50000, processCheckMs: 100, processPrompted: false, processPromptMs: 0, oldUninstallMs: 200, oldDirMoved: true,
    carryMs: 300, moveMs: 400, residualMs: 50, archiveMs: 1500, extractMs: 30000, uninstallerMs: 700,
    installFilesMs: 33000, finalizeMs: 80, extractAttempts: 1, extractExitCodes: '0',
  };
  writeFileSync(path, JSON.stringify(timing));
  const read = readInstallTiming(path);
  assert.equal(read.moveMs, 400);
  assert.equal(installTimingEntry({ at: AT, timing: read }),
    '=== 2026-11-25T12:00:00.000Z install.timing ===\n'
    + 'install.timing：ok=true drive=C: totalMs=50000 processCheckMs=100 processPrompted=false processPromptMs=0 oldUninstallMs=200 oldDirMoved=true carryMs=300 moveMs=400 residualMs=50 archiveMs=1500 extractMs=30000 uninstallerMs=700 installFilesMs=33000 finalizeMs=80 extractAttempts=1 extractExitCodes=0 failedStage=none');
  const prompted = readInstallTiming((() => {
    const promptedPath = join(root, 'prompted.json');
    writeFileSync(promptedPath, JSON.stringify({ ...timing, processPrompted: true, processPromptMs: 1750 }));
    return promptedPath;
  })());
  assert.equal(prompted.processPrompted, true);
  assert.equal(prompted.processPromptMs, 1750);
  assert.match(installTimingEntry({ at: AT, timing: prompted }), /processPrompted=true processPromptMs=1750/u);
  // Only the new receipt is consumed: a valid one is read once and removed.
  assert.equal(existsSync(path), true, 'reading does not remove the receipt');
  const consumed = consumeInstallTiming(path);
  assert.equal(consumed.totalMs, 50000);
  assert.equal(existsSync(path), false, 'consuming removes the receipt');
  assert.equal(consumeInstallTiming(path), null, 'a consumed receipt is not read again');
  // An invalid receipt is not consumed: nothing was read from it.
  writeFileSync(path, JSON.stringify({ ...timing, totalMs: 'bad' }));
  assert.equal(consumeInstallTiming(path), null);
  assert.equal(existsSync(path), true, 'an ignored receipt is left as it was');
});

test('首启环境补充：只保留受控磁盘类型与截断后的杀软产品名，不泄露路径', () => {
  assert.equal(installEnvironmentEntry({ at: AT, environment: null }), '');
  assert.equal(installEnvironmentEntry({ at: AT, environment: { disk: 'ssd', antivirus: ['Windows Defender', '  厂商\n产品  '] } }),
    '=== 2026-11-25T12:00:00.000Z install.environment ===\n'
    + 'install.environment：disk=ssd antivirus=Windows Defender, 厂商 产品');
  assert.equal(installEnvironmentEntry({ at: AT, environment: { disk: 'D:\\private', antivirus: [] } }),
    '=== 2026-11-25T12:00:00.000Z install.environment ===\n'
    + 'install.environment：disk=unknown antivirus=none');
  assert.equal(installEnvironmentEntry({ at: AT, environment: { disk: 'hdd', antivirus: ['a'.repeat(100)] } }).includes(`${'a'.repeat(59)}…`), true);
  assert.equal(installEnvironmentEntry({ at: AT, environment: { disk: 'hdd', antivirus: ['a'.repeat(100)] } }).includes('a'.repeat(61)), false);
  assert.equal(installEnvironmentEntry({ at: AT, environment: { disk: 'ssd', antivirus: [] }, probeMs: 123 }),
    '=== 2026-11-25T12:00:00.000Z install.environment ===\n'
    + 'install.environment：disk=ssd antivirus=none probeMs=123');
  assert.equal(installEnvironmentEntry({ at: AT, environment: { disk: 'ssd', antivirus: [] }, probeMs: -1 }).includes('probeMs='), false);
  assert.equal(installEnvironmentEntry({ at: AT, environment: { disk: 'ssd', antivirus: [] }, probeMs: 1.5 }).includes('probeMs='), false);
});

test('反向：只有安装器说过的话进日志；结论之外的任何字段都不被重复', () => {
  const verdict = installerVerdict({ ...DETAILS, env: { HELUO_RELEASE_CONFIG: 'synthetic-secret-value' }, secret: 'synthetic-secret-value', token: 'synthetic-token-value' });
  const text = [firstRunStopped({ at: AT, code: 'FIRST_RUN_FAILED', verdict }), firstRunDone({ at: AT, outcome: { ...verdict, result: { status: 'installed', secret: 'synthetic-secret-value' } } })].join('\n');
  for (const value of ['synthetic-secret-value', 'synthetic-token-value', 'HELUO_RELEASE_CONFIG', '[object Object]']) {
    assert.equal(text.includes(value), false, `${value} must not reach the log`);
  }
});

test('a failure that ends the application is recorded with its code and the shell\'s account of it', () => {
  assert.equal(failureRecord({ at: AT, code: 'START_TIMEOUT', message: 'the web profile did not announce\nits address within 60000 ms' }), '=== 2026-11-25T12:00:00.000Z 应用未能启动 ===\n错误码：START_TIMEOUT\n说明：the web profile did not announce its address within 60000 ms');
  assert.equal(failureRecord({ at: AT, code: 'UNKNOWN', message: undefined }), '=== 2026-11-25T12:00:00.000Z 应用未能启动 ===\n错误码：UNKNOWN\n说明：');
  assert.equal(failureRecord({ at: 'not a date', code: 'X', message: 'm' }).startsWith('=== not a date 应用未能启动 ==='), true);
});

/** A web profile that exited while starting, as the runtime reports it. */
const SERVICE = Object.freeze({
  phase: 'failed',
  origin: null,
  failure: { code: 'EXITED_BEFORE_READY', message: 'the web profile exited (code 1)' },
  exit: { code: 1, signal: null },
  output: {
    stdout: '',
    stderr: 'dsh: startup failed: 1 required plugins did not activate\n\nFailed plugins (1):\n  web-runtime (required)\n',
  },
});

test('the record of a service that failed carries how it ended and the end of what it printed', () => {
  assert.equal(
    failureRecord({ at: AT, code: 'EXITED_BEFORE_READY', message: SERVICE.failure.message, service: SERVICE }),
    [
      '=== 2026-11-25T12:00:00.000Z 应用未能启动 ===',
      '错误码：EXITED_BEFORE_READY',
      '说明：the web profile exited (code 1)',
      '退出码：1',
      '本机服务标准错误（尾部）：',
      '  dsh: startup failed: 1 required plugins did not activate',
      '  Failed plugins (1):',
      '  web-runtime (required)',
    ].join('\n'),
  );
  // A process that was killed has no code: the signal is said instead. A stream that printed nothing has no section.
  const killed = { ...SERVICE, exit: { code: null, signal: 'SIGKILL' }, output: { stdout: 'dsh web: booting\n', stderr: '' } };
  assert.equal(
    failureRecord({ at: AT, code: 'START_TIMEOUT', message: 'm', service: killed }),
    '=== 2026-11-25T12:00:00.000Z 应用未能启动 ===\n错误码：START_TIMEOUT\n说明：m\n退出信号：SIGKILL\n本机服务标准输出（尾部）：\n  dsh web: booting',
  );
  // A start that timed out has not seen the process end: nothing is said about how it ended.
  const pending = { ...SERVICE, exit: null, output: { stdout: '', stderr: 'still loading\n' } };
  assert.equal(
    failureRecord({ at: AT, code: 'START_TIMEOUT', message: 'm', service: pending }),
    '=== 2026-11-25T12:00:00.000Z 应用未能启动 ===\n错误码：START_TIMEOUT\n说明：m\n本机服务标准错误（尾部）：\n  still loading',
  );
  // Nothing printed and nothing ended: the record is the one written without a service.
  const silent = { ...SERVICE, exit: null, output: { stdout: '', stderr: '' } };
  assert.equal(failureRecord({ at: AT, code: 'SPAWN_FAILED', message: 'm', service: silent }), '=== 2026-11-25T12:00:00.000Z 应用未能启动 ===\n错误码：SPAWN_FAILED\n说明：m');
});

test('the record of a renderer that ended says what ended it and names the workspace by origin only', () => {
  assert.equal(
    rendererCrashRecord({ at: AT, code: 'RENDERER_CRASH_LOOP', reason: 'killed', exitCode: 9, origin: 'http://127.0.0.1:30810' }),
    [
      '=== 2026-11-25T12:00:00.000Z 工作台页面异常中断 ===',
      '错误码：RENDERER_CRASH_LOOP',
      '原因：killed',
      '退出码：9',
      '工作台地址：http://127.0.0.1:30810',
    ].join('\n'),
  );
  // A reason Electron did not give, no exit code, no origin: the record still names the code.
  assert.equal(
    rendererCrashRecord({ at: AT, code: 'RENDERER_GONE' }),
    '=== 2026-11-25T12:00:00.000Z 工作台页面异常中断 ===\n错误码：RENDERER_GONE\n原因：unknown',
  );
});

test('反向：进日志的服务输出有界，日志这一道口上再抹一次地址参数', () => {
  // The bounds are the contract: the last sixty lines, eight KiB to a stream, six hundred characters to a line.
  const stdout = `${Array.from({ length: 100 }, (_, index) => `line ${index}`).join('\n')}\n`;
  // Thirty lines past the length of a line: together they are past the bytes of a stream.
  const stderr = `${Array.from({ length: 30 }, () => 'e'.repeat(700)).join('\n')}\nstandalone token=synthetic-token-value\nhttp://127.0.0.1:43210/?token=synthetic-token-value\n`;
  const entry = failureRecord({ at: AT, code: 'START_TIMEOUT', message: 'm', service: { ...SERVICE, exit: null, output: { stdout, stderr } } });
  const [head, rest] = entry.split('本机服务标准错误（尾部）：\n');
  const [errText, outText] = rest.split('本机服务标准输出（尾部）：\n');
  assert.equal(head, '=== 2026-11-25T12:00:00.000Z 应用未能启动 ===\n错误码：START_TIMEOUT\n说明：m\n');
  // What was dropped is said, then the end of it. A line cut to six hundred characters ends in an ellipsis, so it
  // is 602 bytes: eight KiB hold thirteen of them plus the standalone token line (20 bytes) and the last line (29 bytes).
  const errLines = errText.replace(/\n$/u, '').split('\n');
  assert.equal(errLines[0], '  …（更早的输出已省略）');
  assert.equal(errLines.at(-2), '  standalone token=…');
  assert.equal(errLines.at(-1), '  http://127.0.0.1:43210/?…');
  assert.ok(errLines.slice(1, -2).every((line) => line === `  ${'e'.repeat(599)}…`));
  assert.equal(errLines.length, 16);
  const outLines = outText.split('\n');
  assert.equal(outLines[0], '  …（更早的输出已省略）');
  assert.equal(outLines[1], '  line 40');
  assert.equal(outLines.at(-1), '  line 99');
  assert.equal(outLines.length, 61);
  assert.equal(entry.includes('synthetic-token-value'), false, 'the query of an address never reaches the log, whatever handed it over');
});

test('the log is created where it is needed, readable by its owner only, and appended to', { skip: !POSIX }, (t) => {
  const root = temp(t);
  const log = diagnosticLogPath(join(root, 'userData'));
  assert.equal(log, join(root, 'userData', ...DIAGNOSTIC_LOG_PARTS));
  assert.equal(existsSync(log), false);
  assert.equal(appendDiagnostic(log, 'first'), true);
  assert.equal(appendDiagnostic(log, 'second'), true);
  assert.equal(readFileSync(log, 'utf8'), 'first\nsecond\n');
  assert.equal(statSync(log).mode & 0o777, 0o600, 'the log holds what the installer printed: its owner reads it, nobody else');
  assert.equal(statSync(dirname(log)).mode & 0o777, 0o700);
});

test('反向：写不进的日志不抛错，只报告没写上', (t) => {
  const root = temp(t);
  // A file where the log's directory would be: the directory cannot be created.
  const blocked = join(root, 'occupied');
  writeFileSync(blocked, 'not a directory');
  assert.equal(appendDiagnostic(join(blocked, 'logs', 'first-run.log'), 'entry'), false);
  assert.equal(readFileSync(blocked, 'utf8'), 'not a directory', 'what blocked the path is left as it was');
  assert.equal(appendDiagnostic(undefined, 'entry'), false);
  assert.equal(appendDiagnostic(logPathUnderFile(root), ''), false);
});

function logPathUnderFile(root) {
  mkdirSync(join(root, 'dir'));
  return join(root, 'dir', '..', 'occupied', 'x.log');
}

test('the log is bounded: it is rotated once it would pass maxBytes, keeping maxRotations copies of it', (t) => {
  const root = temp(t);
  const log = diagnosticLogPath(join(root, 'userData'));
  assert.equal(DEFAULT_DIAGNOSTIC_MAX_BYTES, 2 * 1024 * 1024);
  assert.equal(DEFAULT_DIAGNOSTIC_MAX_ROTATIONS, 1);
  assert.equal(diagnosticRotatedLogPath(log, 1), join(root, 'userData', 'logs', 'first-run.1.log'));
  assert.equal(diagnosticRotatedLogPath('/tmp/no-extension', 2), '/tmp/no-extension.2');
  for (let index = 0; index < 12; index += 1) assert.equal(appendDiagnostic(log, `entry ${index}`, { maxBytes: 40, maxRotations: 1 }), true);
  const rotated = diagnosticRotatedLogPath(log, 1);
  assert.deepEqual(readdirSync(dirname(log)).sort(), ['first-run.1.log', 'first-run.log']);
  for (const path of [log, rotated]) {
    assert.ok(statSync(path).size <= 40, `${path} stays within the limit`);
    assert.equal(statSync(path).mode & 0o777, 0o600, 'a rotated copy is as private as the log itself');
  }
  // The newest entry is in the log; what was rotated out is older than the kept ones.
  assert.match(readFileSync(log, 'utf8'), /entry 11\n$/u);
  assert.equal(readFileSync(rotated, 'utf8').includes('entry 11'), false);
  assert.equal(readFileSync(rotated, 'utf8').includes('entry 0'), false, 'the oldest entries were dropped');

  // No copies wanted: the log is truncated instead, and the entry is still written.
  const bare = diagnosticLogPath(join(root, 'bare'));
  for (let index = 0; index < 6; index += 1) assert.equal(appendDiagnostic(bare, `entry ${index}`, { maxBytes: 40, maxRotations: 0 }), true);
  assert.deepEqual(readdirSync(dirname(bare)), ['first-run.log']);
  assert.match(readFileSync(bare, 'utf8'), /entry 5\n$/u);
  assert.ok(statSync(bare).size <= 40);

  // Only this log's own copies are rotated: a stranger's file beside them is left alone.
  const guarded = diagnosticLogPath(join(root, 'guarded'));
  mkdirSync(dirname(guarded), { recursive: true });
  writeFileSync(join(dirname(guarded), 'first-run.1.log.bak'), 'not ours\n');
  writeFileSync(join(dirname(guarded), 'shell-2026-12-04.log'), 'another log\n');
  for (let index = 0; index < 12; index += 1) appendDiagnostic(guarded, `entry ${index}`, { maxBytes: 40, maxRotations: 1 });
  assert.deepEqual(readdirSync(dirname(guarded)).sort(), ['first-run.1.log', 'first-run.1.log.bak', 'first-run.log', 'shell-2026-12-04.log'].sort());
  assert.equal(readFileSync(join(dirname(guarded), 'first-run.1.log.bak'), 'utf8'), 'not ours\n');
  assert.equal(readFileSync(join(dirname(guarded), 'shell-2026-12-04.log'), 'utf8'), 'another log\n');

  // A limit that is not a number keeps the default; the entry is still written.
  const fallback = diagnosticLogPath(join(root, 'fallback'));
  assert.equal(appendDiagnostic(fallback, 'entry', { maxBytes: Number.NaN, maxRotations: Number.NaN }), true);
  assert.equal(readFileSync(fallback, 'utf8'), 'entry\n');
});

test('反向：轮转做不成时条目照写，日志不抛错', (t) => {
  const root = temp(t);
  const log = diagnosticLogPath(join(root, 'userData'));
  assert.equal(appendDiagnostic(log, 'first', { maxBytes: 10, maxRotations: 1 }), true);
  // The copy's name is taken by a directory: the rename fails, and the entry is written to the log as it is.
  mkdirSync(diagnosticRotatedLogPath(log, 1), { recursive: true });
  assert.equal(appendDiagnostic(log, 'second', { maxBytes: 10, maxRotations: 1 }), true);
  assert.equal(readFileSync(log, 'utf8'), 'first\nsecond\n');
});

/** Kept pure so the mutation case below proves each rule fails. */
export function statusPageProblems(source) {
  const problems = [];
  // Everything the shell sends is read, and only ever as text.
  for (const name of ['installer', 'reason', 'remedy', 'log', 'diagnose']) {
    if (!source.includes(`query.get('${name}')`)) problems.push(`the status page must read "${name}"`);
  }
  if (/<details id="more"(?=[\s>])[^>]*\bopen\b/u.test(source)) problems.push('details #more must stay collapsed by default');
  if (/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function\(/u.test(source)) problems.push('the status page must show text only, never markup or code');
  // Nothing from outside, and no capability: the page is the shell's own file.
  if (/<a\b|https?:\/\/|<script[^>]*\bsrc=|preload|require\(/u.test(source)) problems.push('the status page must stay local and without shell capability');
  // The page's own resources are local; the policy allows its inline style and script, and nothing else.
  if (!/<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">/u.test(source)) {
    problems.push('the status page must carry its strict CSP');
  }
  if (!/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\.shimmer-bar\s*\{[^}]*\banimation:\s*none\b/u.test(source)) {
    problems.push('the status page must stop the shimmer under prefers-reduced-motion');
  }
  return problems;
}

test('状态页约束：读取明细并只以文本显示，无外链、无脚本能力（变异证明）', async () => {
  const page = await readFileSync(join(HERE, '..', 'resources', 'status.html'), 'utf8');
  assert.deepEqual(statusPageProblems(page), []);
  const variants = [
    [page.replace("query.get('reason')", "query.get('cause')"), /must read "reason"/],
    [page.replace("query.get('remedy')", "query.get('fix')"), /must read "remedy"/],
    [page.replace("query.get('log')", "query.get('file')"), /must read "log"/],
    [page.replace("query.get('installer')", "query.get('code')"), /must read "installer"/],
    [page.replace("query.get('diagnose')", "query.get('probe')"), /must read "diagnose"/],
    [page.replace('<details id="more"', '<details id="more" open'), /collapsed by default/],
    [page.replace("document.getElementById(textId).textContent = text;", "document.getElementById(textId).innerHTML = text;"), /must show text only/],
    [page.replace('</main>', '<a href="https://corp.example/help">帮助</a></main>'), /must stay local/],
    [page.replace('<script>', '<script src="./status.js">'), /must stay local/],
    [page.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\n/u, ''), /strict CSP/],
    [page.replace('.shimmer-bar { animation: none; }', '.shimmer-bar { animation: heluoShimmer 1.5s ease-in-out infinite; }'), /stop the shimmer|prefers-reduced-motion/],
  ];
  for (const [variant, pattern] of variants) {
    const problems = statusPageProblems(variant);
    assert.ok(problems.length > 0, 'a mutated page must produce at least one problem');
    assert.match(problems.join('\n'), pattern);
  }
});

function renderFailedStatus(params, clipboard) {
  const page = readFileSync(join(HERE, '..', 'resources', 'status.html'), 'utf8');
  const script = /<script>([\s\S]+)<\/script>/u.exec(page)[1];
  const elements = new Map();
  const clicks = new Map();
  function createElement(id) {
    return {
      dataset: {},
      hidden: ['actions', 'retry-btn', 'diagnose-btn', 'copy-text', 'tray-hint'].includes(id),
      addEventListener(event, listener) {
        if (event === 'click') clicks.set(id, listener);
      },
      append() {},
      replaceChildren() {},
      focus() { document.activeElement = this; },
      select() { this.selection = this.textContent; },
    };
  }
  const document = {
    createElement,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, createElement(id));
      return elements.get(id);
    },
  };
  const window = { navigator: { clipboard } };
  const location = { search: new URLSearchParams({ state: 'failed', ...params }).toString() };
  runInNewContext(script, { document, window, location, URLSearchParams, setTimeout, clearTimeout });
  return { elements, clicks, window };
}

test('等待 IAM 时状态页显示安装完成，并提供重试和连通性诊断', () => {
  const { elements, clicks } = renderFailedStatus({
    state: 'waiting-iam', action: 'retry-setup', installer: 'IAM_DISCOVERY_FAILED', diagnose: '1', tray: '0',
  });
  assert.equal(elements.get('title').textContent, '安装完成，等待企业网络');
  assert.equal(elements.get('detail').textContent, '连上公司网络或 VPN 后将自动检测并继续，也可随时点「重试」。');
  assert.equal(elements.get('retry-btn').textContent, '重试');
  assert.equal(clicks.has('retry-btn'), true);
  assert.equal(elements.get('tray-hint').hidden, true);
  assert.equal(elements.get('diagnose-btn').hidden, false);
  assert.equal(clicks.has('diagnose-btn'), true);
});

test('profile encoding: the failure page shows the configuration remedy before retry or reset', () => {
  const reason = '企业配置文件格式有误';
  const remedy = '请检查 .heluo-enterprise-config.json 的 JSON 格式，保存为 UTF-8 后点「重试」。';
  const { elements, clicks } = renderFailedStatus({
    code: 'WORKSPACE_FOUNDATION_UNVERIFIED', action: 'retry-workspace', resetOption: '1', reason, remedy,
  });
  assert.equal(elements.get('title').textContent, reason);
  assert.equal(elements.get('detail').textContent, remedy);
  assert.equal(clicks.has('retry-btn'), true);
  assert.equal(clicks.has('reset-btn'), true);
});

test('失败页首屏指引匹配可用操作', () => {
  const cases = [
    { params: { code: 'UPDATE_REQUIRED', action: 'apply-update', updatePrimary: 'install', updatePhase: 'ready' }, button: '安装更新', summary: '请完成更新后继续使用。' },
    { params: { code: 'UPDATE_REQUIRED', action: 'apply-update', updatePrimary: 'open-deb', updatePhase: 'ready' }, button: '打开系统安装器', summary: '请完成更新后继续使用。' },
    { params: { code: 'UPDATE_REQUIRED', action: 'apply-update', updatePrimary: 'exit', updatePhase: 'opened' }, button: '退出小原 Work', summary: '已打开安装包。退出小原 Work 后，按系统提示安装，再打开新版。' },
    { params: { code: 'PROFILE_INCOMPATIBLE' }, title: '旧设置与当前版本不兼容', button: null, summary: '请在小原 Work 的托盘菜单选择「重置桌面配置并重试」。' },
    { params: { code: 'UPDATE_REQUIRED' }, button: null, summary: '正在检查或下载强制更新，请稍候。' },
    { params: { code: 'UPDATE_REQUIRED', action: 'retry-update' }, button: '重试下载更新', summary: '请检查网络连接后重试下载更新。' },
    { params: { code: 'FIRST_RUN_FAILED', action: 'retry-setup', installer: 'IAM_DISCOVERY_FAILED', reason: 'CERT_HAS_EXPIRED' }, title: '连不上公司的登录服务', button: '重试', summary: '请点「重试」。如果还是打不开，请把诊断信息发给管理员。' },
    { params: { code: 'IAM_SECRET_DELIVERY_NOT_WRITABLE', action: 'retry-setup' }, title: '没能完成安装设置', button: '重试', summary: '请联系管理员检查安装文件的权限，处理后点「重试」。' },
    { params: { code: 'FIRST_RUN_FAILED', action: 'retry-setup', installer: 'PNPM_REQUIRED' }, title: '这份安装包有问题', button: '重试', summary: '请让管理员补齐或换好安装文件，再点「重试」。' },
    { params: { code: 'ASSETS_INVALID', action: 'retry-setup', reason: 'UNVERIFIED artifact', remedy: '/tmp/delivery' }, title: '这份安装包有问题', button: '重试', summary: '请让管理员补齐或换好安装文件，再点「重试」。' },
    { params: { code: 'ASSETS_NOT_FOUND', action: 'retry-setup', tray: '0' }, title: '这份安装包有问题', button: '重试', summary: '请让管理员补齐或换好安装文件，再点「重试」。' },
    { params: { code: 'PROFILE_INCOMPATIBLE', tray: '0' }, title: '旧设置与当前版本不兼容', button: null, summary: '请在「帮助」菜单选择「重置桌面配置并重试」。' },
    { params: { code: 'FIRST_RUN_MARKER', action: 'retry-setup' }, title: '小原 Work 还没准备好', button: '重试', summary: '请点「重试」。如果还是打不开，请把诊断信息发给管理员。' },
    { params: { code: 'FIRST_RUN_FAILED', action: 'retry-setup', installer: 'FOUNDATION_TRANSACTION_LOCKED' }, title: '小原 Work 正在安装或被占用', button: '重试', summary: '请等待其他安装完成，或先关闭所有小原 Work 窗口后再点「重试」。' },
    { params: { code: 'FIRST_RUN_FAILED', action: 'reset-setup', installer: 'FOUNDATION_TRANSACTION_LOCKED' }, title: '上次初始化未完成，需要清理后重装', button: '重置并重试', summary: '点击「重置并重试」将自动备份旧配置并重新准备运行环境，不会删除你的个人文档和云端数据。' },
    { params: { code: 'FIRST_RUN_FAILED', action: 'reset-setup', installer: 'PROFILE_OFFLINE_META_MISSING' }, title: '上次初始化未完成，需要清理后重装', button: '重置并重试', summary: '点击「重置并重试」将自动备份旧配置并重新准备运行环境，不会删除你的个人文档和云端数据。' },
    { params: { code: 'FIRST_RUN_FAILED', action: 'retry-setup', installer: 'PROFILE_OFFLINE_META_MISSING' }, title: '缺少离线安装组件', button: '重试', summary: '请把诊断信息发给管理员，确认企业 npm 源配置和本机缓存后再点「重试」；也可以使用「重置并重试」。' },
    { params: { code: 'FIRST_RUN_FAILED', action: 'reset-setup', installer: 'PNPM_VERSION_UNVERIFIED' }, title: '桌面配置状态异常，需要重置后重试', button: '重置并重试', summary: '点击「重置并重试」将自动备份旧配置并重新准备运行环境，不会删除你的个人文档和云端数据。' },
    { params: { code: 'FIRST_RUN_FAILED', action: 'reset-setup', installer: 'PROFILE_INVALID' }, title: '桌面配置状态异常，需要重置后重试', button: '重置并重试', summary: '点击「重置并重试」将自动备份旧配置并重新准备运行环境，不会删除你的个人文档和云端数据。' },
    { params: { code: 'START_TIMEOUT', action: 'retry-workspace' }, title: '工作台没能打开', button: '重试', summary: '请点「重试」。如果还是打不开，请把诊断信息发给管理员。' },
  ];
  const rendered = cases.map(({ params }) => {
    const { elements, clicks } = renderFailedStatus(params);
    const primary = elements.get('retry-btn');
    return {
      params,
      title: elements.get('title').textContent,
      button: primary.hidden ? null : primary.textContent,
      summary: elements.get('detail').textContent,
      clickable: clicks.has('retry-btn'),
    };
  });
  assert.deepEqual(rendered, cases.map((view) => ({
    title: '小原 Work 暂未就绪',
    ...view,
    clickable: view.button !== null,
  })));
});

test('状态页开始新诊断后只复制当次结论，等待和超时期间只复制错误上下文', async (t) => {
  const copied = [];
  let clipboardAvailable = true;
  const clipboard = {
    async writeText(text) {
      if (!clipboardAvailable) throw new Error('clipboard unavailable');
      copied.push(text);
    },
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { elements, clicks, window } = renderFailedStatus({ code: 'FIRST_RUN_FAILED', diagnose: '1' }, clipboard);

  const diagnose = clicks.get('diagnose-btn');
  const copy = clicks.get('copy-diag-btn');
  const errorContext = '错误码：FIRST_RUN_FAILED';
  diagnose();
  window.__heluoSetDiagnosis({ checks: [{ status: 'fail', label: '域名解析', detail: 'ENOTFOUND' }] });
  await copy();
  assert.match(copied.at(-1), /诊断：域名解析 ✕ ENOTFOUND/u);

  diagnose();
  await copy();
  assert.equal(copied.at(-1), errorContext);
  t.mock.timers.tick(15000);
  assert.equal(elements.get('diagnose-btn').disabled, false);
  clipboardAvailable = false;
  await copy();
  assert.equal(elements.get('copy-text').textContent, errorContext);

  diagnose();
  assert.equal(elements.get('copy-text').hidden, true, 'starting a diagnosis clears the visible copy fallback');
  await copy();
  const fallback = elements.get('copy-text');
  assert.equal(fallback.textContent, errorContext);
  window.__heluoSetDiagnosis({ checks: [{ status: 'ok', label: '域名解析', detail: '解析到 1 个地址' }] });
  const latest = errorContext + '\n诊断：域名解析 ✓ 解析到 1 个地址';
  assert.equal(fallback.textContent, latest);
  assert.equal(fallback.selection, latest);
});

test('diagnosisRecord: 诊断结论、三项检查与建议写入日志，超长 detail 折叠为单行有界文本', () => {
  const entry = diagnosisRecord({
    at: new Date('2026-12-03T02:10:00.000Z'),
    result: {
      target: 'https://iam.corp.example/oidc/.well-known/openid-configuration',
      verdict: 'tcp',
      checks: [
        { id: 'dns', label: '域名解析', status: 'ok', detail: '解析到 1 个地址' },
        { id: 'tcp', label: '端口连通', status: 'fail', detail: 'ECONNREFUSED\nsecond line' },
        { id: 'http', label: 'IAM 服务响应', status: 'skipped', detail: '' },
      ],
      hint: 'IAM 端口拒绝连接，服务可能未运行，请联系管理员。',
    },
  });
  assert.equal(entry, [
    '=== 2026-12-03T02:10:00.000Z IAM 连通性诊断 ===',
    '目标：https://iam.corp.example/oidc/.well-known/openid-configuration',
    '结论：tcp',
    '检查项：',
    '  ✓ 域名解析：解析到 1 个地址',
    '  ✕ 端口连通：ECONNREFUSED second line',
    '  – IAM 服务响应',
    '建议：IAM 端口拒绝连接，服务可能未运行，请联系管理员。',
  ].join('\n'));
});

test('iamLoginRecord: 只记录受控阶段、错误码、HTTP 状态与耗时，不落盘地址或原始异常文本', () => {
  const entry = iamLoginRecord({
    at: AT,
    stage: 'page-load',
    code: 'NET_-202',
    httpStatus: 502,
    durationMs: 1234.6,
    detail: 'ERR_CERT_AUTHORITY_INVALID https://iam.corp.example/oidc/auth?state=secret-state',
  });
  assert.equal(entry.includes('iam.corp.example'), false);
  assert.equal(entry.includes('/oidc/auth'), false);
  assert.equal(entry.includes('secret-state'), false);
  assert.equal(entry.includes('ERR_CERT_AUTHORITY_INVALID'), false);
  assert.equal(entry, [
    '=== 2026-11-25T12:00:00.000Z 企业账号登录：失败 ===',
    '阶段：page-load',
    '错误码：NET_-202',
    'HTTP 状态：502',
    '耗时：1235ms',
  ].join('\n'));
});

test('readDiagnosisTarget reads the configured endpoint from a Discovery failure', () => {
  assert.deepEqual(readDiagnosisTarget({
    reason: 'init: 读取 IAM Discovery 失败（fetch failed）：https://iam.corp.example/oidc/.well-known/openid-configuration',
  }), { url: 'https://iam.corp.example/oidc/.well-known/openid-configuration' });
  assert.deepEqual(readDiagnosisTarget({
    reason: 'init: IAM Discovery 返回 HTTP 503：http://iam.corp.example:8080/oidc/.well-known/openid-configuration',
  }), { url: 'http://iam.corp.example:8080/oidc/.well-known/openid-configuration' });
});

test('readDiagnosisTarget rejects missing, unsupported, or credential-bearing endpoints', () => {
  assert.equal(readDiagnosisTarget(), null);
  assert.equal(readDiagnosisTarget({ reason: 'init: 没有网址的失败原因' }), null);
  assert.equal(readDiagnosisTarget({ reason: 'init: 读取 IAM Discovery 失败（unsupported URL）：file:///example' }), null);
  const withUserinfo = ['https://', 'demo', ':value', '@iam.corp.example/.well-known/openid-configuration'].join('');
  assert.equal(readDiagnosisTarget({ reason: `init: 读取 IAM Discovery 失败（invalid URL）：${withUserinfo}` }), null);
});

test('consumeInstallTiming 在原文件无法删除时通过 dedupPath 去重，避免重复写入 install.timing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-timing-dedup-'));
  t.after(() => {
    try { chmodSync(dir, 0o700); } catch {}
    rmSync(dir, { recursive: true, force: true });
  });
  const timingDir = join(dir, 'resources');
  mkdirSync(timingDir, { recursive: true });
  const timingPath = join(timingDir, 'install.timing');
  const dedupPath = join(dir, '.install-timing-consumed.json');
  const firstPayload = JSON.stringify({
    schema: INSTALL_TIMING_SCHEMA, ok: true, failedStage: 'none', drive: 'C:',
    totalMs: 12345, processCheckMs: 100, oldUninstallMs: 200, oldDirMoved: true,
    extractMs: 9000, installFilesMs: 11000, extractAttempts: 1, extractExitCodes: '0',
  });
  writeFileSync(timingPath, firstPayload);
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    chmodSync(timingDir, 0o500);
    try {
      const first = consumeInstallTiming(timingPath, { dedupPath });
      assert.equal(first?.totalMs, 12345);
      assert.equal(existsSync(timingPath), true, 'fixture: timing file survived unlink');
      assert.equal(existsSync(dedupPath), true, 'writes dedup fingerprint when unlink fails');
      assert.equal(consumeInstallTiming(timingPath, { dedupPath }), null, 'second boot skips already-consumed receipt');
    } finally {
      chmodSync(timingDir, 0o700);
    }
  }
  const secondPayload = JSON.stringify({
    schema: INSTALL_TIMING_SCHEMA, ok: true, failedStage: 'none', drive: 'C:',
    totalMs: 23456, processCheckMs: 100, oldUninstallMs: 200, oldDirMoved: true,
    extractMs: 18000, installFilesMs: 21000, extractAttempts: 1, extractExitCodes: '0',
  });
  writeFileSync(timingPath, secondPayload);
  const second = consumeInstallTiming(timingPath, { dedupPath });
  assert.equal(second?.totalMs, 23456);
  assert.equal(existsSync(timingPath), false);
  assert.equal(existsSync(dedupPath), false);
});

test('installEnvironmentEntry 对重复的杀软产品名去重并保持首次出现顺序', () => {
  const entry = installEnvironmentEntry({
    at: AT,
    environment: { disk: 'ssd', antivirus: ['Windows Defender', 'Corp AV', 'Windows Defender', 'Corp AV'] },
    probeMs: 320,
  });
  assert.equal(entry, [
    '=== 2026-11-25T12:00:00.000Z install.environment ===',
    'install.environment：disk=ssd antivirus=Windows Defender, Corp AV probeMs=320',
  ].join('\n'));
});

test('failureRecord includes sanitized reason and userPlugins lines while rejecting unsafe reason strings', () => {
  const withReasonAndPlugins = failureRecord({
    at: AT,
    code: 'WORKSPACE_FOUNDATION_UNVERIFIED',
    message: 'managed profile check failed',
    reason: 'receipt_or_tree_mismatch',
    userPlugins: ['dsh-plugin-teamflow@^0.3.5', 'local-plugin@local (disabled)'],
  });
  assert.equal(withReasonAndPlugins, [
    '=== 2026-11-25T12:00:00.000Z 应用未能启动 ===',
    '错误码：WORKSPACE_FOUNDATION_UNVERIFIED',
    '说明：managed profile check failed',
    '子原因：receipt_or_tree_mismatch',
    '自装插件：dsh-plugin-teamflow@^0.3.5、local-plugin@local (disabled)',
  ].join('\n'));

  const windowsPath = ['C:', 'Users', 'alice'].join('\\');
  for (const unsafeReason of [windowsPath, 'bad reason', 'UPPER_CASE', 'a'.repeat(65), '']) {
    const record = failureRecord({ at: AT, code: 'WORKSPACE_FOUNDATION_UNVERIFIED', message: 'm', reason: unsafeReason, userPlugins: [] });
    assert.equal(record.includes('子原因：'), false, `unsafe reason must be omitted: ${unsafeReason}`);
    assert.equal(record.includes('自装插件：'), false);
  }
});
