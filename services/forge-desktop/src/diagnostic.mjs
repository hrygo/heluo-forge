import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';

import { COREMAIL_RUNTIME_REASON, isCoremailRuntimeReady } from './coremail-runtime.mjs';
import { repeatable } from './launch-url.mjs';
import { parseWebTarget } from './navigation.mjs';

/**
 * What the shell tells about a failure, in the two places a person can read:
 * the status page, which gets the installer's code, its account of why and of
 * what to do, and the log under the application data, which keeps the whole
 * account. A failure code alone does not say which of several causes stopped the
 * first run: the same page used to read the same for all of them.
 *
 * What the web profile printed is the log's alone: the page gets the code, the
 * guidance and the log's path.
 */

/** The log of the first run, relative to the application's user data directory. */
export const DIAGNOSTIC_LOG_PARTS = ['logs', 'first-run.log'];
/** The Windows installer's timing receipt, relative to the application's resources directory. */
export const INSTALL_TIMING_FILE = 'install-timing.json';
export const INSTALL_TIMING_SCHEMA = 'heluo-install-timing/1';
/** How large the first-run log may become before it is rotated; the default of `maxBytes`. */
export const DEFAULT_DIAGNOSTIC_MAX_BYTES = 2 * 1024 * 1024;
/** How many rotated copies of the first-run log are kept beside it; the default of `maxRotations`. */
export const DEFAULT_DIAGNOSTIC_MAX_ROTATIONS = 1;

/** The status page is loaded through its address: each value is one line of bounded length. */
export const REASON_LIMIT = 600;
export const REMEDY_LIMIT = 400;

/** What one stream of the web profile adds to the log: its last lines, each of bounded length, together of bounded size. */
const OUTPUT_LINES = 60;
const OUTPUT_BYTES = 8 * 1024;
const OUTPUT_LINE = 600;
const OUTPUT_CUT = '…（更早的输出已省略）';

const BLANKS = /\s+/gu;
const COREMAIL_INTEGRITY_REASONS = new Set([
  'COMPONENT_LAYOUT_INVALID', 'COMPONENT_CHECKSUM_INVALID', 'COMPONENT_DIGEST_MISMATCH', 'COMPONENT_READ_FAILED',
]);
const COREMAIL_PREFLIGHT_REASONS = new Set(Object.values(COREMAIL_RUNTIME_REASON));

/** One line of text: line breaks and runs of blanks folded, nothing else changed. */
const oneLine = (text) => String(text ?? '').replace(BLANKS, ' ').trim();

/** `text` on one line, cut to `limit` characters; an ellipsis marks that it was longer. */
export function clipped(text, limit) {
  const value = oneLine(text);
  return value.length <= limit ? value : `${value.slice(0, Math.max(0, limit - 1))}…`;
}

/** Only the strings of a list: whatever else an outcome carried is not repeated. */
const strings = (items) => (Array.isArray(items) ? items.filter((item) => typeof item === 'string') : []);

const STEP = /^[a-z]{1,24}$/u;

/**
 * How long the installer's finished steps took, in milliseconds. A step is a
 * short name and a time a whole number; anything else under that name is not
 * the installer's account and is not repeated.
 */
const steps = (timings) => (timings === null || typeof timings !== 'object'
  ? {}
  : Object.fromEntries(Object.entries(timings).filter(([step, ms]) => STEP.test(step) && Number.isInteger(ms) && ms >= 0)));

/**
 * Only the valid step timings from an installer result, or `undefined` when
 * none remain; shared between the first-run log and the event log.
 */
export function installerTimings(timings) {
  const cleaned = steps(timings);
  return Object.keys(cleaned).length === 0 ? undefined : cleaned;
}

const stepTimings = (timings, label = '分步耗时（毫秒）') => {
  const entries = Object.entries(steps(timings));
  return entries.length === 0 ? '' : `${label}：${entries.map(([step, ms]) => `${step}=${ms}`).join(' ')}`;
};

const INSTALL_TIMING_NUMBERS = Object.freeze(['totalMs', 'oldUninstallMs', 'extractMs', 'installFilesMs', 'extractAttempts']);
const INSTALL_TIMING_OPTIONAL_NUMBERS = Object.freeze(['processCheckMs', 'processPromptMs', 'carryMs', 'moveMs', 'residualMs', 'archiveMs', 'uninstallerMs', 'finalizeMs']);
const INSTALL_TIMING_STAGES = new Set(['none', 'extract', 'missing-files']);
const INSTALL_EXIT_CODES = /^[0-9A-Za-z,_-]{0,120}$/u;

/**
 * Read the Windows installer's timing receipt as the installer wrote it, or
 * null when it is absent or not that receipt. Only the fields named here are
 * returned: a path or any other text the installer might have put in the file
 * never reaches the log.
 *
 * @param {string} path
 * @returns {{ok: boolean, failedStage: string, drive: string, totalMs: number, oldUninstallMs: number,
 *   extractMs: number, installFilesMs: number, extractAttempts: number, extractExitCodes: string,
 *   processCheckMs?: number, processPrompted?: boolean, processPromptMs?: number, oldDirMoved?: boolean,
 *   carryMs?: number, moveMs?: number, residualMs?: number, archiveMs?: number, uninstallerMs?: number,
 *   finalizeMs?: number}|null}
 */
export function readInstallTiming(path) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  if (raw?.schema !== INSTALL_TIMING_SCHEMA || typeof raw.ok !== 'boolean' || !INSTALL_TIMING_STAGES.has(raw.failedStage)) return null;
  const drive = typeof raw.drive === 'string' && (raw.drive === '' || /^[A-Za-z]:$/u.test(raw.drive) || raw.drive === '\\') ? raw.drive : null;
  if (drive === null || typeof raw.extractExitCodes !== 'string' || !INSTALL_EXIT_CODES.test(raw.extractExitCodes)) return null;
  const timing = { ok: raw.ok, failedStage: raw.failedStage, drive, extractExitCodes: raw.extractExitCodes };
  for (const key of INSTALL_TIMING_NUMBERS) {
    if (!Number.isInteger(raw[key]) || raw[key] < 0) return null;
    timing[key] = raw[key];
  }
  for (const key of INSTALL_TIMING_OPTIONAL_NUMBERS) {
    if (raw[key] === undefined) continue;
    if (!Number.isInteger(raw[key]) || raw[key] < 0) return null;
    timing[key] = raw[key];
  }
  if (raw.oldDirMoved !== undefined) {
    if (typeof raw.oldDirMoved !== 'boolean') return null;
    timing.oldDirMoved = raw.oldDirMoved;
  }
  if (raw.processPrompted !== undefined) {
    if (typeof raw.processPrompted !== 'boolean') return null;
    timing.processPrompted = raw.processPrompted;
  }
  return timing;
}

/**
 * Read the installer's timing receipt once and remove it, so the next start
 * does not log the same installation again. An absent or malformed receipt is
 * left as it was: nothing was read from it.
 *
 * @param {string} path
 * @returns {ReturnType<typeof readInstallTiming>}
 */
export function consumeInstallTiming(path, { dedupPath = null } = {}) {
  const timing = readInstallTiming(path);
  if (timing === null) return null;
  const fingerprint = JSON.stringify(timing);
  if (typeof dedupPath === 'string' && dedupPath !== '') {
    try {
      if (readFileSync(dedupPath, 'utf8') === fingerprint) {
        try { rmSync(path, { force: true }); } catch {}
        return null;
      }
    } catch {
      // No prior fingerprint recorded yet.
    }
  }
  let removed = false;
  try {
    rmSync(path, { force: true });
    removed = true;
  } catch {
    // A receipt that cannot be removed (e.g. AV lock or read-only dir) falls back
    // to the dedup fingerprint when provided so subsequent starts do not repeat it.
  }
  if (typeof dedupPath === 'string' && dedupPath !== '') {
    if (removed) {
      try { rmSync(dedupPath, { force: true }); } catch {}
    } else {
      try {
        mkdirSync(dirname(dedupPath), { recursive: true, mode: 0o700 });
        const temp = `${dedupPath}.${process.pid}.tmp`;
        appendFileSync(temp, fingerprint, { mode: 0o600, flag: 'wx' });
        renameSync(temp, dedupPath);
      } catch {
        // Dedup persistence is best effort and never blocks startup.
      }
    }
  }
  return timing;
}

/**
 * The one line the first-run log keeps of the installer's own timings.
 *
 * @param {{at: Date, timing: ReturnType<typeof readInstallTiming>}} input
 */
export function installTimingEntry({ at, timing }) {
  if (timing === null || timing === undefined) return '';
  const fields = [
    `ok=${timing.ok}`,
    `drive=${timing.drive === '' ? '-' : timing.drive}`,
    `totalMs=${timing.totalMs}`,
    ...(timing.processCheckMs === undefined ? [] : [`processCheckMs=${timing.processCheckMs}`]),
    ...(timing.processPrompted === undefined ? [] : [`processPrompted=${timing.processPrompted}`]),
    ...(timing.processPromptMs === undefined ? [] : [`processPromptMs=${timing.processPromptMs}`]),
    `oldUninstallMs=${timing.oldUninstallMs}`,
    ...(timing.oldDirMoved === undefined ? [] : [`oldDirMoved=${timing.oldDirMoved}`]),
    ...['carryMs', 'moveMs', 'residualMs', 'archiveMs'].filter((key) => timing[key] !== undefined).map((key) => `${key}=${timing[key]}`),
    `extractMs=${timing.extractMs}`,
    ...(timing.uninstallerMs === undefined ? [] : [`uninstallerMs=${timing.uninstallerMs}`]),
    `installFilesMs=${timing.installFilesMs}`,
    ...(timing.finalizeMs === undefined ? [] : [`finalizeMs=${timing.finalizeMs}`]),
    `extractAttempts=${timing.extractAttempts}`,
    `extractExitCodes=${timing.extractExitCodes === '' ? '-' : timing.extractExitCodes}`,
    `failedStage=${timing.failedStage}`,
  ].join(' ');
  return [`=== ${stamp(at)} install.timing ===`, `install.timing：${fields}`].join('\n');
}

/**
 * What the first run saw of the machine after an upgrade: the install disk's
 * media type, the antivirus products registered with Security Center and how
 * long the probe took. Only controlled words, clipped product names and a
 * duration are kept; nothing else reaches the log.
 *
 * @param {{at: Date, environment?: {disk?: string, antivirus?: string[]}|null, probeMs?: number}} input
 */
export function installEnvironmentEntry({ at, environment, probeMs }) {
  if (environment === null || environment === undefined) return '';
  const disk = environment.disk === 'ssd' || environment.disk === 'hdd' ? environment.disk : 'unknown';
  const antivirus = [];
  if (Array.isArray(environment.antivirus)) {
    const seen = new Set();
    for (const item of environment.antivirus) {
      const cleaned = clipped(item, 60);
      if (cleaned === '' || seen.has(cleaned)) continue;
      seen.add(cleaned);
      antivirus.push(cleaned);
      if (antivirus.length >= 4) break;
    }
  }
  const took = Number.isInteger(probeMs) && probeMs >= 0 ? ` probeMs=${probeMs}` : '';
  return [`=== ${stamp(at)} install.environment ===`, `install.environment：disk=${disk} antivirus=${antivirus.length === 0 ? 'none' : antivirus.join(', ')}${took}`].join('\n');
}

const stamp = (at) => (at instanceof Date && !Number.isNaN(at.getTime()) ? at.toISOString() : String(at));

const section = (title, items) => (items.length === 0 ? '' : [`${title}：`, ...items.map((item) => `  ${item}`)].join('\n'));

/** Only the integrity outcome and an allowlisted reason belong in diagnostics. */
export function coremailIntegrityRecord(result) {
  const summary = result?.status === 'passed'
    ? { status: 'passed' }
    : { status: 'failed', reason: COREMAIL_INTEGRITY_REASONS.has(result?.reason) ? result.reason : 'COMPONENT_LAYOUT_INVALID' };
  return `Coremail 制品完整性 ${JSON.stringify(summary)}`;
}

/** Only fixed codes or bounded version numbers from the optional runtime check. */
export function coremailRuntimeRecord(result) {
  const summary = isCoremailRuntimeReady(result)
    ? { status: 'passed', node: result.node, sqlite: result.sqlite }
    : { status: 'failed', reason: COREMAIL_PREFLIGHT_REASONS.has(result?.reason) ? result.reason : COREMAIL_RUNTIME_REASON.probeFailed };
  return `Coremail 运行时预检 ${JSON.stringify(summary)}`;
}

export function coremailPreparationRecord(result) {
  const summary = result?.status === 'staged'
    ? { status: 'staged' }
    : { status: 'failed', reason: 'COMPONENT_PREPARATION_FAILED' };
  return `Coremail 离线准备 ${JSON.stringify(summary)}`;
}

/**
 * The installer's verdict as the shell repeats it: the code it stopped with,
 * its own account of why and of what to do about it, and what it printed.
 * What it did not say stays empty; nothing is guessed in its place.
 *
 * @param {{code?: string, reason?: string, next?: string, lines?: string[], warnings?: string[], timings?: object}} [details]
 *   What the shell's error about the first run carries.
 */
export function installerVerdict(details) {
  const timings = installerTimings(details?.timings);
  return {
    code: typeof details?.code === 'string' && details.code !== '' ? details.code : 'UNKNOWN',
    reason: oneLine(details?.reason),
    remedy: oneLine(details?.next),
    lines: strings(details?.lines),
    warnings: strings(details?.warnings),
    ...(timings === undefined ? {} : { timings }),
  };
}

/** A verified local installation, with IAM complete or waiting for Discovery. */
export function firstRunDone({ at, outcome, shellTimings }) {
  const status = typeof outcome?.result?.status === 'string' ? outcome.result.status : 'UNKNOWN';
  const waiting = outcome?.result?.clientSecret === 'pending-discovery';
  const iam = waiting ? installerVerdict(outcome.result.iamDiscovery) : null;
  return [
    `=== ${stamp(at)} 企业配置初始化：${waiting ? '等待 IAM' : '完成'} ===`,
    `安装器结论：${status}（退出码 ${typeof outcome?.code === 'number' ? outcome.code : 'UNKNOWN'}）`,
    stepTimings(outcome?.result?.timings),
    shellTimings === undefined || shellTimings === null ? '' : stepTimings(shellTimings, '壳侧耗时（毫秒）'),
    iam?.reason ? `原因：${iam.reason}` : '',
    iam?.remedy ? `处理：${iam.remedy}` : '',
    section('回显', strings(outcome?.lines)),
    section('警告', strings(outcome?.warnings)),
  ].filter(Boolean).join('\n');
}

/**
 * A first run that stopped. With the installer's verdict the entry is that
 * verdict, whole; without one (the employee package was refused before the
 * installer ran) it is what the shell itself knows.
 *
 * @param {{at: Date, code: string, verdict?: object, error?: object}} input
 */
export function firstRunStopped({ at, code, verdict, error }) {
  const own = verdict === undefined || verdict === null;
  if (own) {
    return [
      `=== ${stamp(at)} 企业配置初始化：失败 ===`,
      `错误码：${code}`,
      oneLine(error?.message) === '' ? '' : `说明：${oneLine(error?.message)}`,
      section('问题', strings(error?.details?.problems)),
    ].filter(Boolean).join('\n');
  }
  return [
    `=== ${stamp(at)} 企业配置初始化：失败 ===`,
    `错误码：${code}（安装器 ${verdict.code}）`,
    `原因：${verdict.reason === '' ? '（安装器未给出）' : verdict.reason}`,
    `处理：${verdict.remedy === '' ? '（安装器未给出）' : verdict.remedy}`,
    stepTimings(verdict.timings),
    section('回显', verdict.lines),
    section('警告', verdict.warnings),
  ].filter(Boolean).join('\n');
}

/**
 * The end of what one stream printed, as lines of the log. Each line is cut
 * to its length and blank lines are not kept; the last of them stay within
 * the bytes of a stream, and always at least the final line. A first line
 * says when something was left out. The log is the one gate for what the web
 * profile printed: an address loses its query here again, whatever handed the
 * text over.
 */
function outputSection(title, text) {
  const lines = repeatable(text).split('\n').map((line) => clipped(line, OUTPUT_LINE)).filter((line) => line !== '');
  if (lines.length === 0) return '';
  let first = Math.max(0, lines.length - OUTPUT_LINES);
  while (first < lines.length - 1 && Buffer.byteLength(lines.slice(first).join('\n')) > OUTPUT_BYTES) first += 1;
  return section(title, first > 0 ? [OUTPUT_CUT, ...lines.slice(first)] : lines);
}

/**
 * A failure of the web profile's process is also told by how the process
 * ended and by what it printed: the record carries both from the runtime's
 * snapshot (`service`). A process not seen to end has no line about how it
 * ended; a stream that printed nothing has no section.
 *
 * @param {{at: Date, code: string, message?: string, service?: object}} input
 */
export function failureRecord({ at, code, message, service }) {
  const ended = service?.exit ?? null;
  return [
    `=== ${stamp(at)} 应用未能启动 ===`,
    `错误码：${code}`,
    `说明：${oneLine(message)}`,
    ...(ended === null ? [] : [Number.isInteger(ended.code) ? `退出码：${ended.code}` : `退出信号：${ended.signal ?? 'unknown'}`]),
    outputSection('本机服务标准错误（尾部）', service?.output?.stderr),
    outputSection('本机服务标准输出（尾部）', service?.output?.stdout),
  ].filter(Boolean).join('\n');
}

/**
 * A renderer that ended while the app was running. This is not a start that
 * failed: the page was already in use, so the entry says what Electron saw end
 * it, and names the workspace by its origin only — a page address can carry the
 * launch token.
 *
 * @param {{at: Date, code: string, reason?: string|null, exitCode?: number, origin?: string|null}} input
 */
export function rendererCrashRecord({ at, code, reason, exitCode, origin }) {
  return [
    `=== ${stamp(at)} 工作台页面异常中断 ===`,
    `错误码：${code}`,
    `原因：${oneLine(reason ?? 'unknown')}`,
    ...(Number.isInteger(exitCode) ? [`退出码：${exitCode}`] : []),
    ...(typeof origin === 'string' && origin !== '' ? [`工作台地址：${origin}`] : []),
  ].join('\n');
}

/**
 * What a conflict on the shell's fixed port turned out to be, for the log: the
 * kind of occupant and what the shell did about it. The command line of any
 * third-party process is never part of it — only the kind and the process id.
 *
 * @param {{at: Date, verdict: 'reclaimed' | 'other' | 'unresolved', pid?: number}} input
 */
export function portConflictRecord({ at, verdict, pid }) {
  const named = Number.isSafeInteger(pid) ? `（进程 ${pid}）` : '';
  const occupant = verdict === 'reclaimed'
    ? `本应用遗留的进程${named}，已回收`
    : verdict === 'other' ? `其他程序${named}，未做处理` : '未能确认，未做处理';
  return [
    `=== ${stamp(at)} 本机端口冲突 ===`,
    `占用者：${occupant}。`,
    verdict === 'reclaimed'
      ? '已回收占用进程并重试启动工作台。'
      : '请关闭占用本机端口的程序（或重启电脑）后重试；如果仍失败，请联系管理员。',
  ].join('\n');
}

/**
 * What the status page is given. For a failed first run that is the
 * installer's code, why it stopped and what to do about it; where the
 * installer said nothing about what to do, the shell's guidance for the code
 * stands in. Empty values are left out, and none is longer than its limit.
 *
 * @param {{state: string, code?: string, verdict?: object|null, fallback?: string, log?: string, action?: string}} input
 */
export function statusQuery({ state, code, verdict, fallback, log, action }) {
  const query = { state };
  if (code !== undefined) query.code = code;
  if (action !== undefined) query.action = action;
  if (verdict !== undefined && verdict !== null) {
    query.installer = verdict.code;
    if (verdict.reason !== '') query.reason = clipped(verdict.reason, REASON_LIMIT);
  }
  // The installer's own words are kept whole where they exist; the shell's guidance is a stand-in.
  const remedy = verdict?.remedy || fallback;
  if (typeof remedy === 'string' && remedy !== '') query.remedy = clipped(remedy, REMEDY_LIMIT);
  if (typeof log === 'string' && log !== '') query.log = log;
  return query;
}

/** The name of the `index`-th rotated copy of the log at `path`: `first-run.1.log` and so on. */
export function diagnosticRotatedLogPath(path, index) {
  const extension = extname(path);
  const base = extension === '' ? path : path.slice(0, -extension.length);
  return `${base}.${index}${extension}`;
}

/**
 * Add one entry to the log: the file is created on first use and readable by
 * its owner only. A log that cannot be written is not a reason to stop the
 * application, so the outcome is returned and nothing is thrown.
 *
 * The log is bounded: once it would grow past `maxBytes` it is rotated — the
 * file becomes its first rotated copy (`first-run.1.log`) and the copies
 * before it move one step on, `maxRotations` of them kept — and the entry
 * starts a new file. Only files of this log's own name are renamed or removed;
 * a rotation that cannot be done leaves the entry to be written as it is.
 *
 * @param {string} path the log's path
 * @param {string} text the entry
 * @param {{maxBytes?: number, maxRotations?: number}} [options]
 * @returns {boolean} whether the entry was written
 */
export function appendDiagnostic(path, text, { maxBytes = DEFAULT_DIAGNOSTIC_MAX_BYTES, maxRotations = DEFAULT_DIAGNOSTIC_MAX_ROTATIONS } = {}) {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const entry = `${text}\n`;
    const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.trunc(maxBytes) : DEFAULT_DIAGNOSTIC_MAX_BYTES;
    const rotations = Number.isFinite(maxRotations) ? Math.max(0, Math.trunc(maxRotations)) : DEFAULT_DIAGNOSTIC_MAX_ROTATIONS;
    let size = 0;
    try {
      size = statSync(path).size;
    } catch {
      // No file yet: nothing to rotate.
    }
    if (size + Buffer.byteLength(entry) > limit) {
      try {
        if (rotations === 0) {
          unlinkSync(path);
        } else {
          for (let index = rotations; index >= 1; index -= 1) {
            const from = index === 1 ? path : diagnosticRotatedLogPath(path, index - 1);
            try {
              renameSync(from, diagnosticRotatedLogPath(path, index));
            } catch {
              // Nothing to move on: the copy is not there yet.
            }
          }
        }
      } catch {
        // The entry is written to the file as it is; a full disk is not the application's failure.
      }
    }
    appendFileSync(path, entry, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** The log's location under the application's user data directory. */
export function diagnosticLogPath(userData) {
  return join(userData, ...DIAGNOSTIC_LOG_PARTS);
}

/**
 * An external address that the operating system failed to hand to the default
 * browser. Only the origin and a safe error code are recorded so query
 * parameters (such as OAuth state or one-time tokens) never enter the
 * diagnostic log, even if the OS error message echoes the target URL.
 */
export function externalOpenFailed({ at, target, error }) {
  let destination = 'unknown';
  try {
    destination = new URL(String(target)).origin;
  } catch {
    // Do not log unparsed target strings that might carry sensitive parameters.
    destination = 'unknown';
  }
  const rawCode = typeof error?.code === 'string' && /^[A-Za-z0-9_.-]+$/u.test(error.code) ? error.code : null;
  return [
    `=== ${stamp(at)} 无法打开系统默认浏览器 ===`,
    `目标：${destination}`,
    ...(rawCode ? [`错误码：${rawCode}`] : []),
    '说明：系统默认浏览器未能打开外部链接',
  ].join('\n');
}

const REASON_TARGET = /^init: (?:读取 IAM Discovery 失败（.+）|IAM Discovery 返回 HTTP \d{3})：(https?:\/\/\S+)$/u;

/**
 * Read the target reported by the installer in its IAM_DISCOVERY_FAILED reason.
 * The caller admits that verdict only after the employee package was verified.
 *
 * @param {{reason?: string|null}} [input]
 * @returns {{url: string}|null}
 */
export function readDiagnosisTarget({ reason } = {}) {
  const match = typeof reason === 'string' ? REASON_TARGET.exec(reason.trim()) : null;
  const parsed = match === null ? null : parseWebTarget(match[1]);
  return parsed === null ? null : { url: parsed.href };
}

/**
 * Format an on-demand IAM connectivity probe result for the local diagnostic log.
 *
 * @param {{at: Date|string, result: {target?: string, verdict?: string, checks?: Array<{label?: string, status?: string, detail?: string}>, hint?: string}}} input
 */
export function diagnosisRecord({ at, result }) {
  const mark = (status) => (status === 'ok' ? '✓' : status === 'fail' ? '✕' : '–');
  const checks = Array.isArray(result?.checks)
    ? result.checks.map((item) => {
      const detail = oneLine(item?.detail);
      return `${mark(item?.status)} ${oneLine(item?.label)}${detail === '' ? '' : `：${clipped(detail, 200)}`}`;
    })
    : [];
  return [
    `=== ${stamp(at)} IAM 连通性诊断 ===`,
    `目标：${oneLine(result?.target) || 'unknown'}`,
    `结论：${oneLine(result?.verdict) || 'unknown'}`,
    section('检查项', checks),
    oneLine(result?.hint) === '' ? '' : `建议：${clipped(result.hint, REMEDY_LIMIT)}`,
  ].filter(Boolean).join('\n');
}

/**
 * Format a desktop IAM sign-in failure for the local diagnostic log.
 * Records only controlled stage, error code, optional HTTP status and duration;
 * never logs URLs, hostnames, paths, query parameters or raw exception messages.
 *
 * @param {{at: Date|string, stage?: string, code?: string, httpStatus?: number, durationMs?: number}} input
 */
export function iamLoginRecord({ at, stage, code, httpStatus, durationMs }) {
  const safeToken = (value, fallback) => {
    const text = oneLine(value);
    return /^[A-Za-z0-9_.-]+$/u.test(text) ? text : fallback;
  };
  return [
    `=== ${stamp(at)} 企业账号登录：失败 ===`,
    `阶段：${safeToken(stage, 'unknown')}`,
    `错误码：${safeToken(code, 'UNKNOWN')}`,
    ...(Number.isInteger(httpStatus) ? [`HTTP 状态：${httpStatus}`] : []),
    ...(typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0
      ? [`耗时：${Math.round(durationMs)}ms`]
      : []),
  ].join('\n');
}
