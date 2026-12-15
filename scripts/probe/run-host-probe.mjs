/**
 * A01 (#20) 宿主探针驱动。
 *
 * 在临时目录生成一层 patch 覆盖，把探针插件挂到目标 DSH 的 sdk profile
 * （stdio JSON-RPC 应用，stdin 关闭即退出），读取探针写入的拟定结果并打印报告。
 *
 * 关键点：sdk profile 在 stdin EOF 后开始卸载，探针跑到中途就会撞上
 * "cannot create effect on inactive context"。因此这里用管道保持 stdin 打开，
 * 等探针写出拟定结果后再关闭 stdin，让宿主自行退出。
 *
 * 用法：node scripts/probe/run-host-probe.mjs
 *   环境：DSH_BIN（默认 dsh）、DSH_HOST_PROBE_PROFILE（默认 sdk）、
 *         DSH_HOST_PROBE_ONLY（逗号分隔的检查 id，只核对这几项；用于
 *         desktop/web profile 上收集单项证据，其余检查依赖 sdk 的装配）
 * 退出码：0 全部通过；1 有失败项；2 探针未产出结果或环境不具备。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { selectProbeChecks } from '../lib/host-probe-selection.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plugin = resolve(here, 'host-probe-plugin.mjs');
const dsh = process.env.DSH_BIN ?? 'dsh';
const profile = process.env.DSH_HOST_PROBE_PROFILE ?? 'sdk';

const version = spawnSync(dsh, ['--version'], { encoding: 'utf8' });
if (version.error !== undefined) {
  console.error(`probe: 无法执行 ${dsh}（${version.error.message}）；本探针需要目标环境已安装 DSH`);
  process.exit(2);
}
const harness = String(version.stdout ?? '').trim();

const dir = mkdtempSync(join(tmpdir(), 'forge-host-probe-'));
const out = join(dir, 'probe-raw.json');
// Keep user profiles and plugins out of both the probe run and its config comparisons.
const probeEnv = { ...process.env, DSH_HOME: join(dir, 'dsh-home') };
const patch = join(dir, 'probe.patch.yml');
const policyPackage = resolve(here, '../../packages/forge-core-policy/src/index.mjs');
const bundlePatch = resolve(here, '../../packages/forge-enterprise-bundle/cordis.patch.yml');
writeFileSync(
  patch,
  [
    '- insert:',
    "    - id: forge-policy",
    `      name: '${pathToFileURL(policyPackage).href}'`,
    '      config:',
    '        catalog:',
    "          - { action: 'gitee.issue.write', target: 'issue', category: 'dev-write' }",
    '        tools:',
    "          probe_gate_read: 'gitee.issue.read'",
    "          probe_gate_write: 'gitee.issue.write'",
    '    - id: forge-host-probe',
    `      name: '${pathToFileURL(plugin).href}'`,
    // 探针会创建真实 agent 会话：把会话与存储根覆盖到本次临时目录，
    // 避免在用户 DSH_HOME 下留下会话/缓存，也避免跨运行撞 session id。
    '- id: session-persistence-jsonl',
    '  config:',
    `    root: '${join(dir, 'sessions')}'`,
    '- id: storage-json',
    '  config:',
    `    root: '${join(dir, 'storages')}'`,
    '',
  ].join('\n'),
);

// 官方行禁用来自企业组合包自身的补丁文件（不是探针里的副本），基线对照可关掉这一层。
const disableOfficial = process.env.DSH_HOST_PROBE_DISABLE_OFFICIAL !== '0';
const patchArgs = disableOfficial ? ['--patch', patch, '--patch', bundlePatch] : ['--patch', patch];
// The real bundle inserts production plugins that are not installed in this probe
// profile. Keep its official-row patch, but replace only the runtime credential
// provider with a synthetic in-memory fixture. The unmodified bundle is still
// used for the independent --dump-config comparisons below.
const fixtureModule = join(dir, 'credentials-fixture.mjs');
const credentialsPackage = pathToFileURL(resolve(here, '../../packages/forge-core-credentials-keychain/src/index.mjs')).href;
writeFileSync(fixtureModule, `import { apply as mount, createMemoryBackend } from ${JSON.stringify(credentialsPackage)};\nexport const name = 'probe-credentials';\nexport function apply(ctx) { return mount(ctx, { backend: createMemoryBackend(), allowEphemeral: true }); }\n`);
const fixturePatch = join(dir, 'runtime-fixture.patch.yml');
writeFileSync(fixturePatch, [
  '- id: heluo-credentials-keychain', '  disabled: true',
  '- id: heluo-policy', '  disabled: true',
  '- id: heluo-iam', '  disabled: true',
  '- insert:', '    - id: probe-credentials', `      name: '${pathToFileURL(fixtureModule).href}'`, '',
].join('\n'));
const runtimeArgs = disableOfficial ? [...patchArgs, '--patch', fixturePatch] : patchArgs;
// web profile 的应用参数放在 profile 之后：随机端口 + 不打开浏览器，
// 避免和本机常驻的 Web 服务抢 3080，也不会在探针运行时弹出窗口。
const appArgs = profile === 'web' ? ['--port', '0', '--no-open'] : [];
const command = `${dsh} --profile ${profile} ${[...runtimeArgs, ...appArgs].join(' ')}`;
console.log(`probe: ${harness} | node ${process.version} | ${process.platform}-${process.arch}`);
console.log(`probe: ${command}  (cwd ${dir})`);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const TIMEOUT_MS = 180_000;

/** 保持 stdin 打开直到探针写出结果，再让宿主退出。 */
async function runHarness() {
  const child = spawn(dsh, ['--profile', profile, ...runtimeArgs, ...appArgs], {
    cwd: dir,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...probeEnv,
      DSH_HOST_PROBE_DIR: dir,
      DSH_HOST_PROBE_OUT: out,
      DSH_HOST_PROBE_HARNESS: harness,
      // AC6 傍路检查：即便环境里有官方 API Key，官方模型两条路也应不可用（值本身不记录）。
      DEEPSEEK_API_KEY: 'probe-dummy-key-not-a-real-credential',
    },
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const exited = new Promise((done) => child.on('exit', (code, signal) => done({ code, signal })));
  let closed = false;
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (existsSync(out)) {
      closed = true;
      child.stdin.end();
      break;
    }
    const raced = await Promise.race([exited.then(() => 'exited'), sleep(200).then(() => 'tick')]);
    if (raced === 'exited') break;
  }
  const exit = await Promise.race([exited, sleep(10_000).then(() => undefined)]);
  if (exit === undefined) {
    child.kill('SIGKILL');
    await exited;
    return { status: null, signal: 'timeout', stdout, stderr, closed };
  }
  return { status: exit.code, signal: exit.signal, stdout, stderr, closed };
}

const run = await runHarness();

// 组合层对照：同一条 patch 的 --dump-config 结果里，profile 中存在的官方行必须落
// `disabled: true`；profile 中不存在的 id 必须出现 Loader 的 "not found" 警告（警告 ≠ 已禁用）。
// `credentials` 是官方本地明文凭据提供方：企业组合默认禁用它是 #125 的修复项，
// 因此它和四个登录/模型行一样属于“被补丁命中的既有行”。
// 官方行清单与回灌检测同源：多份副本会静默漏掉新增行（#125 的 credentials）。
const { detectOfficialRowReflow, OFFICIAL_ROWS, rowsFromDump } = await import('../../packages/forge-enterprise-bundle/src/reflow.mjs');
const officialIds = [...OFFICIAL_ROWS];
const dumpBase = spawnSync(dsh, ['--profile', profile, '--dump-config'], { encoding: 'utf8', env: probeEnv });
const dumpPatched = spawnSync(dsh, ['--profile', profile, ...patchArgs, '--dump-config'], { encoding: 'utf8', env: probeEnv });
const baseText = String(dumpBase.stdout ?? '');
const patchedText = String(dumpPatched.stdout ?? '');
const patchedWarnings = String(dumpPatched.stderr ?? '');
const entriesOf = (text) => {
  const map = new Map();
  let current;
  for (const line of text.split('\n')) {
    const matched = /^- id: (.+?)\s*$/u.exec(line);
    if (matched !== null) {
      current = matched[1];
      map.set(current, []);
      continue;
    }
    if (line.startsWith('#')) current = undefined;
    else if (current !== undefined && /^\s+\S/u.test(line)) map.get(current).push(line.trim());
  }
  return map;
};
const baseEntries = entriesOf(baseText);
const patchedEntries = entriesOf(patchedText);
// 补丁层自己 disabled 的既有行（含带 name 守卫的客户端行）也是预期改动；
// 只按 OFFICIAL_ROWS 比对会把它们误报成"被意外改动的既有行"（web 组合即如此）。
const bundleDisabledIds = (() => {
  const ids = [];
  let current;
  for (const line of readFileSync(bundlePatch, 'utf8').split('\n')) {
    const matched = /^- id: (.+?)\s*$/u.exec(line);
    if (matched !== null) {
      current = matched[1];
      continue;
    }
    if (line.trim() === '') {
      current = undefined;
      continue;
    }
    if (current !== undefined && /^  disabled: true$/u.test(line)) ids.push(current);
  }
  return ids;
})();
const composition = officialIds.map((id) => {
  const present = baseEntries.has(id);
  const disabledInPatched = (patchedEntries.get(id) ?? []).includes('disabled: true');
  const warned = patchedWarnings.includes(`entry "${id}" not found`);
  return { id, presentInProfile: present, disabledInPatched, warnedWhenAbsent: !present && warned };
});
let compositionOk = true;

// 行级独立性：打上补丁后 disabled 状态发生变化的行必须**只有**被补丁命中的那些行。
const isDisabled = (entries, id) => (entries.get(id) ?? []).some((line) => line === 'disabled: true');
const stateOf = (entries, id) => (entries.has(id) ? isDisabled(entries, id) : undefined);
const changedRows = [...new Set([...baseEntries.keys(), ...patchedEntries.keys()])].filter(
  (id) => stateOf(baseEntries, id) !== stateOf(patchedEntries, id),
);
const matchedIds = [
  ...new Set([
    ...composition.filter((entry) => entry.presentInProfile).map((entry) => entry.id),
    ...bundleDisabledIds.filter((id) => baseEntries.has(id) && patchedEntries.has(id)),
  ]),
];
// 补丁自己 insert 的新行是预期新增；除"命中行"与"新增行"外，任何既有行都不许变状态。
const addedRows = [...patchedEntries.keys()].filter((id) => !baseEntries.has(id));
const unexpectedRows = changedRows.filter((id) => !matchedIds.includes(id) && !addedRows.includes(id));
const independenceOk = unexpectedRows.length === 0;

let report;
try {
  report = JSON.parse(readFileSync(out, 'utf8'));
} catch (error) {
  console.error(`probe: 未读到拟定结果（${error.message}）`);
  console.error(`probe: dsh exit ${run.status} signal ${run.signal}`);
  if (run.stdout?.trim()) console.error(`--- stdout ---\n${run.stdout.trim()}`);
  if (run.stderr?.trim()) console.error(`--- stderr ---\n${run.stderr.trim()}`);
  rmSync(dir, { recursive: true, force: true });
  process.exit(2);
}

console.log(`probe: ${report.probe} on ${report.harness} (node ${report.env?.node}, ${report.env?.platform})`);
// K-1 根因取证：报告里附加的 `ctx.tools.execute()` 返回形状，打印一行便于复跑命令直接比对。
const shape = report.dispatchShape;
console.log(
  shape === null || shape === undefined
    ? 'probe: ctx.tools.execute shape unrecorded'
    : `probe: ctx.tools.execute shape kind=${shape.kind} keys=[${(shape.keys ?? []).join(',')}] resultsLength=${shape.resultsLength ?? 'n/a'}${shape.threw ? ` threw=${shape.threw}` : ''}`,
);
// profile 适配运行：desktop/web 组合与 sdk 的装配不同，同一份检查不能整体套用；
const selection = selectProbeChecks(report.checks, process.env.DSH_HOST_PROBE_ONLY);
const selectedChecks = selection.selected;
if (selection.missing.length > 0) {
  console.error(`probe: 未找到检查 ${selection.missing.join(', ')}（可用：${(report.checks ?? []).map((check) => check.id).join(', ') || '无'}）`);
}
if (selection.ids.length > 0) console.log(`probe: 只核对 ${selection.ids.join(', ')}（其余检查仍写入 evidence）`);
for (const check of selectedChecks) {
  console.log(`${check.ok ? 'ok  ' : 'FAIL'} ${check.id}`);
  if (!check.ok) console.log(`     ${JSON.stringify(check.detail)}`);
}
for (const item of report.blocked ?? []) {
  console.log(`blocked ${item.id}: ${item.reason}`);
  console.log(`     ${JSON.stringify(item.evidence)}`);
}
// 基线对照运行（DSH_HOST_PROBE_DISABLE_OFFICIAL=0，不加载企业组合包）只用于确认
// "未打补丁的 profile 确实带着启用中的官方行"：组合层与回灌断言以补丁在场为前提，此时不成立，整段跳过。
let reflowOk = true;
if (disableOfficial) {
  console.log('probe: 官方行禁用（组合层，--dump-config 对照）');
  for (const entry of composition) {
    const satisfied = entry.presentInProfile ? entry.disabledInPatched : entry.warnedWhenAbsent;
    const state = entry.presentInProfile
      ? `disabled: true ${entry.disabledInPatched ? '已落地' : '未落地'}`
      : `profile 中不存在，警告 ${entry.warnedWhenAbsent ? '已出现' : '缺失'}`;
    console.log(`${satisfied ? 'ok  ' : 'FAIL'} ${entry.id}: ${state}`);
  }
  compositionOk = composition.every((entry) =>
    entry.presentInProfile ? entry.disabledInPatched : entry.warnedWhenAbsent,
  );
  console.log(`probe: composition ${compositionOk ? 'ok' : 'FAIL'}`);
  // #13 AC8：官方行回灌检测。基线与打补丁后的 dump 文本分别喂给检测器：
  // 补丁缺失（= 升级后未重新应用）时，启用中的官方行必须被认出来。
  const baseReflow = detectOfficialRowReflow({ observed: rowsFromDump(baseText) });
  const patchedReflow = detectOfficialRowReflow({ observed: rowsFromDump(patchedText) });
  reflowOk = baseReflow.ok === false && baseReflow.reflowed.length > 0 && patchedReflow.ok === true;
  console.log(
    `probe: 回灌检测 ${reflowOk ? 'ok' : 'FAIL'}（未应用补丁时认出启用中的官方行 ${baseReflow.reflowed.join(', ') || '无'}；应用后回灌 ${patchedReflow.reflowed.length} 行，缺席 ${patchedReflow.absent.join(', ') || '无'}）`,
  );
} else {
  console.log('probe: 基线对照运行，组合层与回灌断言跳过（未加载企业组合包）');
}
console.log(
  `probe: 行级独立性 ${independenceOk ? 'ok' : 'FAIL'}（命中 ${matchedIds.length} 行，补丁新增 ${addedRows.length} 行，被意外改动的既有行：${unexpectedRows.join(', ') || '无'}）`,
);
const selectedFailed = selectedChecks.filter((check) => !check.ok).length;
console.log(
  `probe: ${selectedChecks.length - selectedFailed}/${selectedChecks.length} checks passed, ${report.blocked?.length ?? 0} blocked${report.crashed ? ` (crashed: ${report.crashed})` : ''}`,
);
if (selection.empty) console.error('probe: 没有可核对的检查；空选择不能视为通过');
console.log(`probe: evidence kept at ${out}`);
process.exit(
  selection.missing.length === 0 && !selection.empty && selectedFailed === 0
    && report.crashed === undefined && compositionOk && independenceOk && reflowOk ? 0 : 1,
);
