/**
 * Teamflow Headless 补丁层托管模块（#1231）。
 *
 * 职责：在 `<profile>/cordis.patch.yml` 中按标记区间幂等写入或清理 Teamflow Headless
 * 托管块，使宿主以子路径 `dsh-plugin-teamflow/host` 仅挂载后端服务与 12 个模型工具，
 * 跳过 `dsh.client` 浏览器端 UI；并支持通过环境变量 `HELUO_TEAMFLOW_UI=1` 临时恢复
 * 完整浏览器 UI（供内部排障使用）。
 *
 * 文本编辑约束：
 * 1. 只做按区间的精确文本替换/删除，不 parse→dump 重写整份 YAML，逐字保留用户注释、
 *    空行与既有条目；
 * 2. DSH 0.3 `parsePatchList` 要求存在的文件必须解析为顶层 YAML 数组：当原文件仅含
 *    `[]` 时用托管块替换 `[]`；删除托管块后若无任何剩余列表条目，写回 `[]` 防止空文件
 *    触发冷启动报错；
 * 3. 遇到非顶层列表结构（如映射对象）或未闭合标记块时拒绝改写（fail-safe），不破坏
 *    用户手工维护的补丁层。
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const PROFILE_PATCH_FILE = 'cordis.patch.yml';
export const TEAMFLOW_UI_ESCAPE_ENV = 'HELUO_TEAMFLOW_UI';
export const TEAMFLOW_HEADLESS_BEGIN = '# heluo-teamflow-headless:begin';
export const TEAMFLOW_HEADLESS_END = '# heluo-teamflow-headless:end';
export const TEAMFLOW_HOST_ENTRY_ID = 'teamflow-host';
export const TEAMFLOW_HEADLESS_ENTRY_ID = 'heluo-teamflow-headless';
export const TEAMFLOW_HOST_PACKAGE = 'dsh-plugin-teamflow';
export const TEAMFLOW_HOST_SUBPATH = 'dsh-plugin-teamflow/host';

export const ENGINEERING_BUNDLE_PACKAGE = '@heluo/forge-engineering-bundle';
export const TEAMFLOW_HOST_DISABLED_EXPR = `String(process.env.${TEAMFLOW_UI_ESCAPE_ENV} ?? '').trim() !== '1' && (ctx?.get?.('profileContext')?.startedBundles ?? []).includes('${ENGINEERING_BUNDLE_PACKAGE}')`;
export const TEAMFLOW_HEADLESS_DISABLED_EXPR = `String(process.env.${TEAMFLOW_UI_ESCAPE_ENV} ?? '').trim() === '1' || !(ctx?.get?.('profileContext')?.startedBundles ?? []).includes('${TEAMFLOW_HOST_PACKAGE}') || !(ctx?.get?.('profileContext')?.startedBundles ?? []).includes('${ENGINEERING_BUNDLE_PACKAGE}')`;

const BLOCK_LINES = Object.freeze([
  TEAMFLOW_HEADLESS_BEGIN,
  `- id: ${TEAMFLOW_HOST_ENTRY_ID}`,
  `  name: ${TEAMFLOW_HOST_PACKAGE}`,
  `  disabled: !!js "${TEAMFLOW_HOST_DISABLED_EXPR}"`,
  '- insert:',
  `    - id: ${TEAMFLOW_HEADLESS_ENTRY_ID}`,
  `      name: ${TEAMFLOW_HOST_SUBPATH}`,
  `      disabled: !!js "${TEAMFLOW_HEADLESS_DISABLED_EXPR}"`,
  TEAMFLOW_HEADLESS_END,
]);

/** 仅当显式设置 `HELUO_TEAMFLOW_UI=1` 时开启完整浏览器 UI 排障逃生开关。 */
export function isTeamflowUiEscapeEnabled(env = process.env) {
  return String(env?.[TEAMFLOW_UI_ESCAPE_ENV] ?? '').trim() === '1';
}

/** 渲染标准 Headless 托管块文本（不含尾换行，由调用方按目标文件换行符拼接）。 */
export function renderTeamflowHeadlessBlock(eol = '\n') {
  return BLOCK_LINES.join(eol);
}

const detectEol = (text) => (text.includes('\r\n') ? '\r\n' : '\n');
const stripCr = (line) => (line.endsWith('\r') ? line.slice(0, -1) : line);
const isBlankOrComment = (line) => {
  const trimmed = line.trim();
  return trimmed.length === 0 || trimmed.startsWith('#');
};
const isYamlDocStart = (line) => {
  const trimmed = line.trim();
  return trimmed === '---' || /^---\s+#/u.test(trimmed);
};
const isEmptyArrayLine = (line) => {
  const trimmed = line.trim();
  return trimmed === '[]' || /^(\[\])\s+#/u.test(trimmed);
};

function findManagedBlockRange(lines) {
  let begin = -1;
  let end = -1;
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = stripCr(lines[index]).trim();
    if (trimmed === TEAMFLOW_HEADLESS_BEGIN) {
      if (begin !== -1) return { status: 'malformed', reason: 'duplicate-begin-marker' };
      begin = index;
    } else if (trimmed === TEAMFLOW_HEADLESS_END) {
      if (begin === -1 || end !== -1) return { status: 'malformed', reason: 'unmatched-end-marker' };
      end = index;
    }
  }
  if (begin !== -1 && end === -1) return { status: 'malformed', reason: 'unclosed-begin-marker' };
  if (begin === -1) return { status: 'absent' };
  return { status: 'present', begin, end };
}

/** 检查文本中是否包含完整的 Headless 托管块标记。 */
export function hasTeamflowHeadlessBlock(text) {
  if (typeof text !== 'string' || text.length === 0) return false;
  return findManagedBlockRange(text.split('\n')).status === 'present';
}

/**
 * 校验除托管块之外的内容是否为可安全拼接 YAML 序列的结构：
 * 接受：空/纯注释（可含单个顶部 `---` 文档分隔符）、单行 `[]`、或首个非注释有效行以 `- ` 开头（含缩进列表）。
 * 拒绝：映射对象（如 `plugins: []`）、多文档 YAML 等非单序列顶层文档。
 */
function classifyRemainingPatchLines(lines) {
  let hasDocStart = false;
  let emptyArrayIndex = -1;
  let hasSequenceItem = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = stripCr(lines[index]);
    if (isBlankOrComment(line)) continue;
    if (isYamlDocStart(line)) {
      if (hasDocStart || hasSequenceItem || emptyArrayIndex !== -1) return { kind: 'unsupported' };
      hasDocStart = true;
      continue;
    }
    if (isEmptyArrayLine(line)) {
      if (hasSequenceItem || emptyArrayIndex !== -1) return { kind: 'unsupported' };
      emptyArrayIndex = index;
      continue;
    }
    if (/^[ \t]*-\s+/u.test(line) || hasSequenceItem) {
      if (emptyArrayIndex !== -1) return { kind: 'unsupported' };
      hasSequenceItem = true;
      continue;
    }
    return { kind: 'unsupported' };
  }
  if (emptyArrayIndex !== -1) return { kind: 'empty-array', index: emptyArrayIndex };
  if (hasSequenceItem) return { kind: 'sequence' };
  return { kind: 'empty' };
}

function joinWithTrailingEol(lines, eol) {
  if (lines.length === 0) return '';
  return `${lines.join(eol)}${eol}`;
}

function splitContentLines(text) {
  if (text.length === 0) return [];
  const raw = text.split('\n').map(stripCr);
  if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop();
  return raw;
}

/**
 * 纯函数：向补丁层文本幂等应用 Headless 托管块。
 * 未变化时返回 `changed: false` 且 `text` 与入参逐字节相等。
 */
export function applyTeamflowHeadlessBlock(text = '') {
  const source = typeof text === 'string' ? text : '';
  const eol = detectEol(source);
  const lines = splitContentLines(source);
  const range = findManagedBlockRange(lines);
  if (range.status === 'malformed') {
    return { ok: false, changed: false, text: source, reason: range.reason };
  }
  if (range.status === 'present') {
    const existing = lines.slice(range.begin, range.end + 1);
    const unchanged = existing.length === BLOCK_LINES.length
      && existing.every((line, index) => line === BLOCK_LINES[index]);
    if (unchanged) {
      return { ok: true, changed: false, text: source };
    }
    const nextLines = [
      ...lines.slice(0, range.begin),
      ...BLOCK_LINES,
      ...lines.slice(range.end + 1),
    ];
    const nextText = joinWithTrailingEol(nextLines, eol);
    return { ok: true, changed: nextText !== source, text: nextText };
  }

  const shape = classifyRemainingPatchLines(lines);
  if (shape.kind === 'unsupported') {
    return { ok: false, changed: false, text: source, reason: 'unsupported-patch-format' };
  }
  let nextLines;
  if (shape.kind === 'empty-array') {
    nextLines = [
      ...lines.slice(0, shape.index),
      ...BLOCK_LINES,
      ...lines.slice(shape.index + 1),
    ];
  } else {
    const trimmedTail = lines.slice();
    while (trimmedTail.length > 0 && trimmedTail[trimmedTail.length - 1].trim() === '') {
      trimmedTail.pop();
    }
    nextLines = trimmedTail.length === 0
      ? [...BLOCK_LINES]
      : [...trimmedTail, '', ...BLOCK_LINES];
  }
  const nextText = joinWithTrailingEol(nextLines, eol);
  return { ok: true, changed: nextText !== source, text: nextText };
}

/**
 * 纯函数：从补丁层文本中移除 Headless 托管块。
 * 保留全部用户既有行与注释；若移除后无任何剩余列表项，写回 `[]` 保证 DSH 启动解析合法。
 */
export function removeTeamflowHeadlessBlock(text = '') {
  const source = typeof text === 'string' ? text : '';
  const eol = detectEol(source);
  const lines = splitContentLines(source);
  const range = findManagedBlockRange(lines);
  if (range.status === 'malformed') {
    return { ok: false, changed: false, text: source, hadBlock: false, reason: range.reason };
  }
  if (range.status === 'absent') {
    return { ok: true, changed: false, text: source, hadBlock: false };
  }
  const before = lines.slice(0, range.begin);
  const after = lines.slice(range.end + 1);
  // 去掉写入时为了分隔而额外插入的相邻单空行，不吞并用户原有的其他空行或注释。
  if (before.length > 0 && before[before.length - 1].trim() === '') {
    if (after.length === 0 || after[0].trim() === '') {
      before.pop();
    }
  } else if (before.length === 0 && after.length > 0 && after[0].trim() === '') {
    after.shift();
  }
  const remaining = [...before, ...after];
  const shape = classifyRemainingPatchLines(remaining);
  let nextLines = remaining;
  if (shape.kind === 'empty') {
    const trimmedTail = remaining.slice();
    while (trimmedTail.length > 0 && trimmedTail[trimmedTail.length - 1].trim() === '') {
      trimmedTail.pop();
    }
    nextLines = trimmedTail.length === 0 ? ['[]'] : [...trimmedTail, '[]'];
  }
  const nextText = joinWithTrailingEol(nextLines, eol);
  return { ok: true, changed: nextText !== source, text: nextText, hadBlock: true };
}

function writeFileAtomic(target, text) {
  const temporary = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  writeFileSync(temporary, text, 'utf8');
  renameSync(temporary, target);
}

/**
 * 同步 `<profile>/cordis.patch.yml` 中的 Teamflow Headless 托管块。
 *
 * - `shouldBeHeadless: true`：确保托管块存在（文件缺失时创建；内容已一致时不写盘）。
 * - `shouldBeHeadless: false`：确保托管块不存在（文件缺失或无托管块时不写盘）。
 */
export function reconcileTeamflowHeadlessPatch({ profileDir, shouldBeHeadless } = {}) {
  if (typeof profileDir !== 'string' || profileDir === '') {
    return { ok: false, changed: false, active: false, reason: 'profile-unavailable' };
  }
  const patchPath = join(profileDir, PROFILE_PATCH_FILE);
  const exists = existsSync(patchPath);
  if (!shouldBeHeadless) {
    if (!exists) return { ok: true, changed: false, active: false };
    let current;
    try {
      current = readFileSync(patchPath, 'utf8');
    } catch (error) {
      return { ok: false, changed: false, active: false, reason: error?.code ?? 'read-failed' };
    }
    const removed = removeTeamflowHeadlessBlock(current);
    if (!removed.ok) {
      return { ok: false, changed: false, active: hasTeamflowHeadlessBlock(current), reason: removed.reason };
    }
    if (!removed.changed) {
      return { ok: true, changed: false, active: false };
    }
    try {
      writeFileAtomic(patchPath, removed.text);
      return { ok: true, changed: true, active: false };
    } catch (error) {
      return { ok: false, changed: false, active: true, reason: error?.code ?? 'write-failed' };
    }
  }

  let current = '';
  if (exists) {
    try {
      current = readFileSync(patchPath, 'utf8');
    } catch (error) {
      return { ok: false, changed: false, active: false, reason: error?.code ?? 'read-failed' };
    }
  }
  const applied = applyTeamflowHeadlessBlock(current);
  if (!applied.ok) {
    return { ok: false, changed: false, active: hasTeamflowHeadlessBlock(current), reason: applied.reason };
  }
  if (!applied.changed && exists) {
    return { ok: true, changed: false, active: true };
  }
  try {
    writeFileAtomic(patchPath, applied.text);
    return { ok: true, changed: true, active: true };
  } catch (error) {
    return { ok: false, changed: false, active: false, reason: error?.code ?? 'write-failed' };
  }
}
