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

/** 形如「技能管理」(Skills Manager) 的双语名称。 */
export function uiLabel(key: UiLocation["key"]): string {
  const found = UI_LOCATIONS.find(item => item.key === key);
  if (!found) throw new Error(`unknown interface location: ${key}`);
  return `「${found.zh}」(${found.en})`;
}

/** 指引用户前往界面时的用词规则，随工具描述与每次成功查询返回。 */
export const UI_LABEL_RULE = "When you point the user to the interface, use these labels exactly as written, in the language of the conversation (Chinese labels such as 「技能管理」 and 「发现技能」 in a Chinese conversation); never translate, rename or invent page or tab names.";
