/**
 * 界面位置在对话工具文案中的名称。与客户端词条逐字对应：中文名在前、英文名在括号内，
 * 模型据此按对话语言原样转述用户实际看到的页面与页签。纯常量与纯函数，不依赖其他模块。
 */
export interface UiLocation {
  readonly key: "page" | "global" | "project" | "discover" | "repositories" | "trash";
  readonly kind: "page" | "tab";
  readonly zh: string;
  readonly en: string;
}

const location = (value: UiLocation): UiLocation => Object.freeze(value);

export const UI_LOCATIONS: readonly UiLocation[] = Object.freeze([
  location({ key: "page", kind: "page", zh: "技能管理", en: "Skills Manager" }),
  location({ key: "global", kind: "tab", zh: "全局技能", en: "Global skills" }),
  location({ key: "project", kind: "tab", zh: "项目技能", en: "Project skills" }),
  location({ key: "discover", kind: "tab", zh: "发现技能", en: "Discover skills" }),
  location({ key: "repositories", kind: "tab", zh: "技能仓库", en: "Skill repositories" }),
  location({ key: "trash", kind: "tab", zh: "回收站", en: "Trash" }),
]);

export type UiTabKey = Exclude<UiLocation["key"], "page">;

/** 形如「技能管理」(Skills Manager) 的双语名称。 */
export function uiLabel(key: UiLocation["key"]): string {
  const found = UI_LOCATIONS.find(item => item.key === key);
  if (!found) throw new Error(`unknown interface location: ${key}`);
  return `「${found.zh}」(${found.en})`;
}

/** 构造工具结果中的界面位置字段，例如「技能管理」(Skills Manager) › 「发现技能」(Discover skills)。 */
export function uiLocation(...tabs: readonly UiTabKey[]): string {
  if (tabs.length === 0) return uiLabel("page");
  return `${uiLabel("page")} › ${tabs.map(uiLabel).join(" / ")}`;
}

/**
 * 一份技能副本在界面上的位置，也是「副本显示在哪个页签」的唯一判定：
 * 项目副本在「项目技能」，其余副本（DSH 全局、其他 Agent 与预设来源）都在「全局技能」。
 * 入参取副本的 scope（"user" 与 "global" 同义），只区分是否为 "project"。
 */
export function uiLocationOfScope(scope: string | null | undefined): string {
  return uiLocation(scope === "project" ? "project" : "global");
}

/** 指引用户前往界面时的用词规则，仅随 skills_search 检索结果返回，不进入常驻工具 Schema。 */
export const UI_LABEL_RULE = "For UI labels, output only one language (Chinese: 「…」 only, drop English in parentheses; English: English only); never invent labels or write them into files/SKILL.md unless asked.";
