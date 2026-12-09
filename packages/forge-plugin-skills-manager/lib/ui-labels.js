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
const UI_LABEL_RULE = "When you point the user to the interface, use these labels exactly as written, in the language of the conversation (Chinese labels such as \u300C\u6280\u80FD\u7BA1\u7406\u300D and \u300C\u53D1\u73B0\u6280\u80FD\u300D in a Chinese conversation); never translate, rename or invent page or tab names.";
export {
  UI_LABEL_RULE,
  UI_LOCATIONS,
  uiLabel
};
