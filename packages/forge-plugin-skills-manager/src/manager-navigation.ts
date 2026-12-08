import type { RootView } from "./types.js";

/** 对话入口向技能管理页面发起的请求：定位到一个技能、技能仓库/回收站，或只打开面板。 */
export type ManagerNavigationTarget =
  | { tab: "local"; name: string; scope?: "user" | "project"; workspace?: string; source?: string }
  | { tab: "enterprise"; name: string }
  | { tab: "git"; name?: string }
  | { tab: "trash"; name?: string }
  | { tab: "panel" };

export interface ManagerNavigationRequest {
  /** 单调递增；页面据此识别尚未处理的请求。 */
  seq: number;
  target: ManagerNavigationTarget;
}

/**
 * 页面为一次定位请求要做的事。本地技能不改筛选条件：列表保持完整，页面展开它所在的来源与分类，
 * 滚动到该技能并高亮；企业库是分页列表，只能切到发现页并用名称搜索一次。
 */
export type ManagerNavigationPlan =
  | { tab: "user" | "project"; name: string; source: string; workspace?: string }
  | { tab: "repositories"; search: { query: string; nonce: number } }
  | { tab: "git-repos" }
  | { tab: "trash" }
  /** 只打开面板：页签不变，清掉企业库搜索与定位高亮。 */
  | { tab: "unchanged"; reset: { nonce: number } };

export interface ManagerNavigation {
  request(target: ManagerNavigationTarget): number;
  /** 最近一次尚未消费的请求；页面挂载时先读它，补做挂载前发起的定位。 */
  read(): ManagerNavigationRequest | null;
  /** 消费指定序号的请求，防止面板重挂载或切换会话时反复重放旧定位。 */
  ack(seq: number): void;
  subscribe(listener: () => void): () => void;
}

/** 定位请求换算成页面动作的纯函数；名称为空的请求不产生动作。 */
export function navigationPlan(request: ManagerNavigationRequest | null): ManagerNavigationPlan | null {
  if (!request) return null;
  const target = request.target;
  if (target.tab === "panel") return { tab: "unchanged", reset: { nonce: request.seq } };
  if (target.tab === "git") return { tab: "git-repos" };
  if (target.tab === "trash") return { tab: "trash" };
  const name = typeof target.name === "string" ? target.name.trim() : "";
  if (!name) return null;
  if (target.tab === "enterprise") return { tab: "repositories", search: { query: name, nonce: request.seq } };
  const workspace = target.scope === "project" && typeof target.workspace === "string" && target.workspace ? target.workspace : "";
  return {
    tab: workspace ? "project" : "user",
    name,
    source: typeof target.source === "string" ? target.source : "",
    ...(workspace ? { workspace } : {}),
  };
}

/**
 * 让目标技能可见所需要展开的分组键，与页面渲染来源分组、分类分组时使用的键逐项对应。
 * 全局页签的来源与分类默认折叠，只有搜索时才自动展开；定位不搜索，所以必须显式展开。
 * 显式传入来源键时只在该来源内查找，不回退到其他来源的同名副本；未传来源时按名称在各来源里找。数据还没到齐或目标不存在时返回空数组。
 * @param scope - 目标所在页签的筛选键。
 * @param prefix - 项目页签的工作区前缀，全局页签为空串。
 * @param source - 目标来源键；可为空。
 * @param name - 目标技能名。
 * @param roots - 该页签当前已加载的来源。
 */
export function locateExpansionKeys(scope: "user" | "project", prefix: string, source: string, name: string, roots: readonly RootView[]): string[] {
  const candidates = source ? roots.filter(root => root.key === source) : roots;
  for (const root of candidates) {
    const skill = (root.skills || []).find(item => item.name === name);
    if (!skill) continue;
    const keys = [JSON.stringify([scope, prefix, root.key, "", "", ""])];
    const categories = root.categories || [];
    if (categories.length) keys.push(JSON.stringify(["category", prefix, root.key, skill.categoryId && categories.some(item => item.id === skill.categoryId) ? skill.categoryId : "none"]));
    return keys;
  }
  return [];
}

function normalizeWorkspacePath(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const windows = /^[A-Za-z]:|^\\\\/.test(trimmed);
  let normalized = windows ? trimmed.replace(/\\/g, "/").toLowerCase() : trimmed.replace(/\\/g, "/");
  while (normalized.length > 1 && normalized.endsWith("/") && !(windows && /^[a-z]:\/$/.test(normalized))) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

/**
 * 将对话项目技能携带的会话路径匹配到已登记工作区行：
 * 先按登记路径 / projectRoot / path 精确匹配，再按最深祖先目录匹配（覆盖仓库子目录与 macOS 符号链接路径）。
 */
export function matchWorkspaceRow<T extends { available: boolean; path?: string; projectRoot?: string; registeredPaths: string[] }>(
  rows: readonly T[],
  target: string,
): T | undefined {
  const wanted = normalizeWorkspacePath(target);
  if (!wanted) return undefined;
  const available = rows.filter(row => row.available && typeof row.registeredPaths?.[0] === "string" && row.registeredPaths[0]);
  const basesOf = (row: T) => [
    ...row.registeredPaths,
    ...(typeof row.projectRoot === "string" ? [row.projectRoot] : []),
    ...(typeof row.path === "string" ? [row.path] : []),
  ].map(normalizeWorkspacePath).filter(Boolean);
  for (const row of available) {
    if (basesOf(row).includes(wanted)) return row;
  }
  let best: { row: T; depth: number } | undefined;
  for (const row of available) {
    for (const base of basesOf(row)) {
      const prefix = base === "/" || /^[a-z]:\/$/.test(base) ? base : base + "/";
      if (wanted.startsWith(prefix) && (!best || base.length > best.depth)) {
        best = { row, depth: base.length };
      }
    }
  }
  return best?.row;
}

/** 单一所有者的定位请求存储：只保留最近一次未消费请求，页面未挂载也不丢失。 */
export function createManagerNavigation(): ManagerNavigation {
  let current: ManagerNavigationRequest | null = null;
  let lastSeq = 0;
  const listeners = new Set<() => void>();
  return {
    request(target) {
      const seq = ++lastSeq;
      // 保存只读副本：调用方之后改写自己的对象不影响已登记的定位。
      current = Object.freeze({ seq, target: Object.freeze({ ...target }) });
      for (const listener of [...listeners]) listener();
      return seq;
    },
    read: () => current,
    ack(seq) {
      if (current && current.seq === seq) current = null;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
