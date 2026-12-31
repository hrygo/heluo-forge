// 用已安装宿主真实的工具注册服务核对对话查询工具：可见性、模型侧 schema、输出 schema、重名拒绝与释放。
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";

import { inspectRuntime } from "../scripts/verify-runtime.mjs";

const runtime = inspectRuntime(process.env.DSH_RUNTIME_DIR);
const load = (name) => import(pathToFileURL(runtime.entries[name]).href);
const { Context } = await load("@deepseek-ai/cordis");
const { ToolsService, assertSupportedJsonSchema, projectToolSchema, validateJsonSchemaValue } = await load("@deepseek-ai/dsh-tools");
const { SystemPrompt } = await load("@deepseek-ai/dsh-system-prompt");
const { QUERY_TOOL_NAMES, installQueryTools } = await import("../lib/query-tools.js");

assert.equal(typeof validateJsonSchemaValue, "function", "the runtime must expose its JSON Schema validator");

const entry = {
  name: "synthetic-skill", declaredName: "synthetic-skill", kind: "bundle", description: "Synthetic fixture",
  modelInvocable: true, userInvocable: true, managerEnabled: true, effectiveModelInvocable: true,
  effectiveUserInvocable: true, diagnostics: [], path: "/synthetic/synthetic-skill/SKILL.md", categoryId: null,
  customNote: null, winner: true,
};
const snapshot = {
  warnings: [],
  roots: [{ key: "dsh", label: "DSH", path: "/synthetic", mutable: true, toggleable: true, native: true, rank: 400, scope: "user", exists: true, truncated: false, enabled: true, categories: [], skills: [entry] }],
};
// Only synthetic data: no file system, no network, no credentials.
const ports = {
  local: {
    state: async () => snapshot,
    skillDetail: async (key, name) => ({ root: key, name, declaredName: name, description: "Synthetic fixture", descriptionTokens: 2, bodyTokens: 2, customNote: null, path: "/synthetic/SKILL.md", kind: "bundle", body: "Synthetic body", document: "", frontmatter: null, diagnostics: [], loadable: true, sourceReadOnly: false }),
  },
  nacos: {
    list: async (query, page) => ({ configured: true, page, pageSize: 20, total: 1, items: [{ name: "synthetic-skill", description: "Synthetic fixture", version: "1.0.0", namespaceId: "public" }] }),
    detail: async input => ({ name: input.skillName, version: input.version, namespaceId: "public", description: "Synthetic fixture", body: "Synthetic body", files: ["SKILL.md"], digest: "0".repeat(64) }),
  },
  presetRoots: async () => [],
};
const queryTools = { name: "skills-manager-query-fixture", inject: ["tools"], apply(host) { installQueryTools(host, ports); } };

const ctx = new Context();
try {
  ctx.provide("sessionProjections", { register: () => () => {} });
  await ctx.plugin(SystemPrompt).await();
  await ctx.plugin(ToolsService).await();
  let included;
  ctx.tools.setRoot({
    include(source) {
      included = source;
      return () => { included = undefined; };
    },
    get: (name, scope) => included?.get(name, scope),
    getAll: (scope) => included?.getAll(scope) ?? [],
  });
  const ours = () => ctx.tools.getAll().map(definition => definition.name).filter(name => QUERY_TOOL_NAMES.includes(name)).sort();
  const fiber = ctx.plugin(queryTools);
  await fiber.await();
  assert.deepEqual(ours(), ["skills_search"], "the single read-only query tool is visible in the global view of the real registry");
  for (const definition of ctx.tools.getAll().filter(item => QUERY_TOOL_NAMES.includes(item.name))) {
    const schema = projectToolSchema(definition, false);
    assert.deepEqual(Object.keys(schema).sort(), ["description", "name", "parameters"], "the model sees only the allowlisted schema fields");
  }
  const search = ctx.tools.get("skills_search");
  assert.doesNotThrow(() => assertSupportedJsonSchema(search.output.schema), "the host accepts the declared output schema");

  const signal = new AbortController().signal;
  const outcomes = [
    await search.execute({}, { signal }),
    await search.execute({ scope: "enterprise" }, { signal }),
    await search.execute({ query: "missing" }, { signal }),
    await search.execute({ mode: "detail", name: "synthetic-skill" }, { signal }),
    await search.execute({ mode: "detail", name: "synthetic-skill", source: "enterprise", version: "1.0.0" }, { signal }),
    await search.execute({ mode: "detail", name: "../escape" }, { signal }),
  ];
  for (const outcome of outcomes) assert.deepEqual(validateJsonSchemaValue(search.output.schema, outcome), [], "every canonical value passes the host validator");
  assert.equal(outcomes[0].scopes[0].items[0].name, "synthetic-skill");
  assert.equal(outcomes[1].scopes[0].items[0].version, "1.0.0");
  assert.equal(outcomes[2].scopes[0].total, 0);
  assert.equal(outcomes[3].body, "Synthetic body");
  assert.equal(outcomes[4].source, "enterprise");
  assert.equal(outcomes[5].reason, "error.proto.invalidParams", "a path-like name never reaches the real registry's execution");

  await fiber.dispose();
  await fiber.await();
  assert.deepEqual(ours(), [], "disposal unregisters the query tool from the real registry");

  // The real registry rejects a duplicate name and leaves only the foreign registration.
  const releaseForeign = ctx.tools.register({ name: "skills_search", description: "foreign", parameters: { type: "object", properties: {} }, output: { schema: { type: "object" }, render: () => [] }, execute: async () => ({}) });
  const conflict = ctx.plugin(queryTools);
  await assert.rejects(conflict.await());
  await conflict.dispose();
  assert.deepEqual(ours(), ["skills_search"], "only the foreign registration remains");
  releaseForeign();
  assert.deepEqual(ours(), []);
} finally {
  await ctx.fiber.dispose();
}
console.log("通过：对话查询工具在真实工具注册服务中可见、可执行、可释放，重名时整包拒绝");
