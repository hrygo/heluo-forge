import type { SessionSnapshot } from "./client-types.js";
import type { DestinationValue } from "./destination-types.js";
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

/** 可供页签选择的工作区行：`/workspaces` 返回项里选择时用到的字段。 */
type WorkspaceRowLike = { available: boolean; path?: string; projectRoot?: string; registeredPaths: string[] };

function availableWorkspaceRows<T extends WorkspaceRowLike>(rows: readonly T[]): T[] {
  return rows.filter(row => row.available && typeof row.registeredPaths?.[0] === "string" && row.registeredPaths[0]);
}

function workspaceRowBases(row: WorkspaceRowLike): string[] {
  return [
    ...row.registeredPaths,
    ...(typeof row.projectRoot === "string" ? [row.projectRoot] : []),
    ...(typeof row.path === "string" ? [row.path] : []),
  ].map(normalizeWorkspacePath).filter(Boolean);
}

/** 按登记路径 / projectRoot / path 精确匹配可用工作区行，不回退到祖先目录。 */
function matchExactWorkspaceRow<T extends WorkspaceRowLike>(
  rows: readonly T[],
  target: string,
): T | undefined {
  const wanted = normalizeWorkspacePath(target);
  if (!wanted) return undefined;
  return availableWorkspaceRows(rows).find(row => workspaceRowBases(row).includes(wanted));
}

/**
 * 将对话项目技能携带的会话路径匹配到已登记工作区行：
 * 先按登记路径 / projectRoot / path 精确匹配，再按最深祖先目录匹配（覆盖仓库子目录与 macOS 符号链接路径）。
 */
export function matchWorkspaceRow<T extends WorkspaceRowLike>(
  rows: readonly T[],
  target: string,
): T | undefined {
  const wanted = normalizeWorkspacePath(target);
  if (!wanted) return undefined;
  const exact = matchExactWorkspaceRow(rows, wanted);
  if (exact) return exact;
  let best: { row: T; depth: number } | undefined;
  for (const row of availableWorkspaceRows(rows)) {
    for (const base of workspaceRowBases(row)) {
      const prefix = base === "/" || /^[a-z]:\/$/.test(base) ? base : base + "/";
      if (wanted.startsWith(prefix) && (!best || base.length > best.depth)) {
        best = { row, depth: base.length };
      }
    }
  }
  return best?.row;
}

/**
 * 当前会话的工作目录，取法与宿主挑选会话目录的规则一致：
 * 先取会话投影的 workingDirectory，再取会话头记录的目录。没有该会话或取不到非空字符串时返回空串。
 */
export function sessionWorkingDirectory(snapshot: SessionSnapshot | undefined, sessionId: string | undefined): string {
  if (!snapshot || !sessionId) return "";
  const row = snapshot.byId?.[sessionId];
  const nonEmpty = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  return nonEmpty(snapshot.projectionsBySession?.[sessionId]?.values?.workingDirectory)
    ?? nonEmpty(row?.projectionValues?.workingDirectory)
    ?? nonEmpty(row?.cwd)
    ?? "";
}

/** 项目页签工作区选中结果的来源：用于区分用户/定位选定、会话命中与临时首项兜底。 */
export type WorkspaceSelectionSource = "none" | "explicit" | "session" | "fallback";

export interface WorkspaceSelectionPreference {
  /** 对话定位等外部导航传入的路径：允许按子目录/祖先路径映射到已登记工作区。 */
  target?: string;
  /** 用户或定位选定的已选工作区路径：按工作区身份精确匹配，移除嵌套工作区时不误落到父项目。 */
  current?: string;
  /** 当前会话目录允许按子目录/祖先路径映射到已登记工作区。 */
  sessionDirectory?: string;
  /** 上一屏由兜底或会话命中的工作区路径：当前会话匹配不到时按工作区身份精确匹配沿用，沿用后仍是兜底来源。 */
  retained?: string;
}

/**
 * 计算项目页签读完登记列表后选中的工作区路径及其来源，选中值始终是该工作区的首条登记路径。
 * 会话目录只用来在这些已登记且可用的行里挑选：匹配不到时不推导项目根，也不把会话目录当作工作区；
 * 没有可用登记项（如列表读取失败）时不选。
 * 依次取：导航定位目标（含祖先匹配）、本次面板内仍然可用的已选项（精确匹配）、
 * 当前会话所在的工作区（含祖先匹配）、仍然可用的沿用项（精确匹配）、首个可用登记项（临时兜底）。
 */
export function chooseWorkspaceSelection(
  rows: readonly WorkspaceRowLike[],
  preference: WorkspaceSelectionPreference,
): { path: string; source: WorkspaceSelectionSource } {
  const located = matchWorkspaceRow(rows, preference.target ?? "");
  if (located) return { path: located.registeredPaths[0] || "", source: "explicit" };
  const current = matchExactWorkspaceRow(rows, preference.current ?? "");
  if (current) return { path: current.registeredPaths[0] || "", source: "explicit" };
  const fromSession = matchWorkspaceRow(rows, preference.sessionDirectory ?? "");
  if (fromSession) return { path: fromSession.registeredPaths[0] || "", source: "session" };
  const retained = matchExactWorkspaceRow(rows, preference.retained ?? "");
  if (retained) return { path: retained.registeredPaths[0] || "", source: "fallback" };
  const fallback = availableWorkspaceRows(rows)[0];
  if (fallback) return { path: fallback.registeredPaths[0] || "", source: "fallback" };
  return { path: "", source: "none" };
}

/**
 * 技能市场（企业技能库、技能仓库）的默认项目工作区路径：
 * 优先匹配当前会话所在工作区（含子目录/祖先路径映射），匹配不到时退回首个可用已登记工作区；
 * 没有任何可用工作区时返回空串。
 */
export function preferredProjectWorkspace<T extends { available: boolean; path?: string; projectRoot?: string; registeredPaths: string[] }>(
  rows: readonly T[],
  sessionDirectory?: string,
): string {
  const fromSession = matchWorkspaceRow(rows, sessionDirectory ?? "");
  if (fromSession?.registeredPaths[0]) return fromSession.registeredPaths[0];
  const first = rows.find(row => row.available && typeof row.registeredPaths?.[0] === "string" && row.registeredPaths[0]);
  return first?.registeredPaths[0] || "";
}

/** 判定某条安装记录/目标路径是否归属于给定工作区行（按规范化后的 registeredPaths / projectRoot / path 精确比对）。 */
export function workspaceRowMatchesPath(row: WorkspaceRowLike | undefined, target: string | undefined): boolean {
  if (!row || !target) return false;
  const wanted = normalizeWorkspacePath(target);
  return !!wanted && workspaceRowBases(row).includes(wanted);
}

/**
 * 技能市场默认安装目标：有可用已登记工作区时默认选中项目级（优先当前会话所在工作区，
 * 否则首个可用工作区）；无可用工作区时回退到全局技能。
 */
export function defaultMarketDestination<T extends { available: boolean; path?: string; projectRoot?: string; registeredPaths: string[] }>(
  rows: readonly T[],
  sessionDirectory?: string,
): DestinationValue {
  const workspace = preferredProjectWorkspace(rows, sessionDirectory);
  if (workspace) return { scope: "workspace", location: "dsh", workspace, presetKey: "" };
  return { scope: "user", location: "dsh", workspace: "", presetKey: "" };
}

/**
 * 企业技能库详情弹窗的默认目标位置：
 * - 若该技能存在可升级副本（含 updateAvailable）：优先命中默认目标本身；否则选首个可升级的可用已登记工作区；
 *   再否则若全局技能可升级，则选中全局技能，避免因默认定位到未安装工作区而隐藏「查看变更并升级」入口；
 * - 若不存在可升级副本，沿用技能市场默认安装目标（默认项目级，无可用工作区时回退全局技能）。
 */
export function defaultNacosDetailDestination<T extends WorkspaceRowLike>(
  rows: readonly T[],
  sessionDirectory?: string,
  installations?: ReadonlyArray<{ workspace?: string; updateAvailable?: unknown }>,
): DestinationValue {
  const fallback = defaultMarketDestination(rows, sessionDirectory);
  const updatable = (installations || []).filter(item => !!item.updateAvailable);
  if (!updatable.length) return fallback;

  const available = availableWorkspaceRows(rows);
  const hasProjectUpdate = (row: T) => updatable.some(item => !!item.workspace && workspaceRowMatchesPath(row, item.workspace));
  const hasGlobalUpdate = updatable.some(item => item.workspace === undefined);

  if (fallback.scope === "workspace") {
    const fallbackRow = available.find(row => row.registeredPaths[0] === fallback.workspace);
    if (fallbackRow && hasProjectUpdate(fallbackRow)) return fallback;
  } else if (hasGlobalUpdate) {
    return fallback;
  }

  const updatableProject = available.find(hasProjectUpdate);
  if (updatableProject) {
    return { scope: "workspace", location: "dsh", workspace: updatableProject.registeredPaths[0] || "", presetKey: "" };
  }
  if (hasGlobalUpdate) {
    return { scope: "user", location: "dsh", workspace: "", presetKey: "" };
  }
  return fallback;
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
