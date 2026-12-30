const location = (value) => Object.freeze(value);
const UI_LOCATIONS = Object.freeze([
  location({ key: "page", kind: "page", zh: "\u6280\u80FD\u7BA1\u7406", en: "Skills Manager" }),
  location({ key: "global", kind: "tab", zh: "\u5168\u5C40\u6280\u80FD", en: "Global skills" }),
  location({ key: "project", kind: "tab", zh: "\u9879\u76EE\u6280\u80FD", en: "Project skills" }),
  location({ key: "discover", kind: "tab", zh: "\u53D1\u73B0\u6280\u80FD", en: "Discover skills" }),
  location({ key: "repositories", kind: "tab", zh: "\u6280\u80FD\u4ED3\u5E93", en: "Skill repositories" }),
  location({ key: "trash", kind: "tab", zh: "\u56DE\u6536\u7AD9", en: "Trash" })
]);
function uiLabel(key) {
  const found = UI_LOCATIONS.find((item) => item.key === key);
  if (!found) throw new Error(`unknown interface location: ${key}`);
  return `\u300C${found.zh}\u300D(${found.en})`;
}
function uiLocation(...tabs) {
  if (tabs.length === 0) return uiLabel("page");
  return `${uiLabel("page")} \u203A ${tabs.map(uiLabel).join(" / ")}`;
}
function uiLocationOfScope(scope) {
  return uiLocation(scope === "project" ? "project" : "global");
}
const UI_LABEL_RULE = "For UI labels, output only one language (Chinese: \u300C\u2026\u300D only, drop English in parentheses; English: English only); never invent labels or write them into files/SKILL.md unless asked.";
export {
  UI_LABEL_RULE,
  UI_LOCATIONS,
  uiLabel,
  uiLocation,
  uiLocationOfScope
};
