/**
 * 需求域本地文件路径白名单与受信任工作区提取工具。
 *
 * 严格安全原则（Fail-Closed）：
 *   1. 未配置白名单根目录或有效白名单为空时一律拒绝访问；
 *   2. 针对尚未落盘的写入路径回溯最近已存在父目录解析 realpath，阻断父目录符号链接逃逸；
 *   3. 仅从 DSH 宿主传入的受信任执行上下文 `exec` 提取工作区路径，绝不信任模型参数。
 */
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

/**
 * 路径大小写规范化（Windows 不区分盘符与目录大小写）。
 *
 * @param {string} p
 * @returns {string}
 */
export function normalizeRootCompare(p) {
  return process.platform === 'win32' ? String(p).toLowerCase() : String(p);
}

/**
 * 合并并去重受控根目录列表（支持静态数组或动态 getter）。
 *
 * @param {string[] | (() => string[]) | null | undefined} allowedRoots
 * @param {string[]} [extraRoots]
 * @returns {string[]}
 */
export function resolveAllowedRoots(allowedRoots, extraRoots = []) {
  const raw = typeof allowedRoots === 'function' ? allowedRoots() : allowedRoots;
  const out = [];
  const seen = new Set();
  for (const src of [raw, extraRoots]) {
    if (!Array.isArray(src)) continue;
    for (const item of src) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed || trimmed.includes('\0')) continue;
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
  }
  return out;
}

/**
 * 解析目标路径真实物理位置；当末尾文件或子目录尚未创建时，沿祖先回溯至首个已存在目录取 realpath 后拼接。
 *
 * @param {string} targetPath
 * @param {(p: string) => string} [realpathFn]
 * @returns {string}
 */
export function resolveRealPathPreservingMissingLeaf(targetPath, realpathFn = realpathSync) {
  const resolvedTarget = resolve(targetPath);
  if (typeof realpathFn !== 'function') return resolvedTarget;

  try {
    return realpathFn(resolvedTarget);
  } catch (err) {
    if (err && err.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      return resolvedTarget;
    }
  }

  let cursor = resolvedTarget;
  const trailing = [];
  while (true) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    trailing.unshift(basename(cursor));
    cursor = parent;
    try {
      const realBase = realpathFn(cursor);
      return trailing.length > 0 ? join(realBase, ...trailing) : realBase;
    } catch (err) {
      if (err && err.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        break;
      }
    }
  }
  return resolvedTarget;
}

/**
 * 校验目标真实路径是否落在受控白名单根目录集合内（Fail-Closed）。
 *
 * @param {string} realTarget
 * @param {string[] | (() => string[]) | null | undefined} allowedRoots
 * @param {(p: string) => string} [realpathFn]
 * @param {string[]} [extraRoots]
 * @returns {{ ok: boolean, matchedRoot: string }}
 */
export function isWithinAllowedRoots(realTarget, allowedRoots, realpathFn = realpathSync, extraRoots = []) {
  const roots = resolveAllowedRoots(allowedRoots, extraRoots);
  if (roots.length === 0) {
    return { ok: false, matchedRoot: '' };
  }
  const targetCmp = normalizeRootCompare(realTarget);
  for (const rawRoot of roots) {
    const baseResolved = resolve(rawRoot);
    let resolvedRoot = baseResolved;
    if (typeof realpathFn === 'function') {
      try {
        resolvedRoot = realpathFn(baseResolved);
      } catch {
        resolvedRoot = resolveRealPathPreservingMissingLeaf(baseResolved, realpathFn);
      }
    }
    const rootCmp = normalizeRootCompare(resolvedRoot);
    const prefix = rootCmp.endsWith(sep) ? rootCmp : `${rootCmp}${sep}`;
    if (targetCmp === rootCmp || targetCmp.startsWith(prefix)) {
      return { ok: true, matchedRoot: resolvedRoot };
    }
  }
  return { ok: false, matchedRoot: '' };
}

/**
 * 仅从 DSH 宿主受信任工具执行上下文中提取当前会话工作区绝对路径。
 *
 * @param {unknown} exec
 * @returns {string[]}
 */
export function extractTrustedWorkspaceRoots(exec) {
  if (!exec || typeof exec !== 'object') return [];
  const candidates = [
    exec.cwd,
    exec.workspaceDir,
    exec.workspaceRoot,
    exec.agent?.cwd,
    exec.agent?.workspaceRoot,
    exec.agent?.workspaceDir,
  ];
  const out = [];
  const seen = new Set();
  for (const raw of candidates) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.includes('\0') || !isAbsolute(trimmed)) continue;
    const normalized = resolve(trimmed);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}
