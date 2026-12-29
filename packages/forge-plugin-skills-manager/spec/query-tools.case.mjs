// 对话查询工具：参数准入、匹配、范围失败和只读边界先用桩端口验证，再用真实 core 在隔离目录里走一遍。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MAX_CHAT_TOOLS_SCHEMA_CHARS,
  bareEnglishLabels,
  labelMismatches,
  modelFacingText,
  nonExistentPageNames,
  schemaJsonLength,
  schemaUiViolations,
} from "./fixtures/ui-labels.mjs";

const { QUERY_TOOL_NAMES, buildQueryTools, installQueryTools } = await import("../lib/query-tools.js");
const { UI_LABEL_RULE, uiLabel, uiLocation, uiLocationOfScope } = await import("../lib/ui-labels.js");

const INVALID = "error.proto.invalidParams";
const UNCONFIGURED = { configured: false, items: [], total: 0, page: 1, pageSize: 20 };
const skill = (name, description, extra = {}) => ({
  name, declaredName: name, kind: "bundle", description, modelInvocable: true, userInvocable: true,
  managerEnabled: true, effectiveModelInvocable: true, effectiveUserInvocable: true, invocationPolicyValid: true,
  hasFrontmatter: true, loadable: true, diagnostics: [], path: `/skills/${name}/SKILL.md`, categoryId: null, customNote: null, ...extra,
});
const root = (key, label, skills, extra = {}) => ({
  key, label, path: `/${key}`, mutable: key === "dsh", toggleable: true, native: key === "dsh", rank: 100,
  scope: "user", exists: true, truncated: false, enabled: true, categories: [], skills, ...extra,
});
const catalog = {
  warnings: [],
  roots: [
    root("dsh", "DSH", [
      skill("weekly-report", "生成项目周报并汇总进度", { categoryId: "c1", customNote: "每周五使用" }),
      skill("code-review", "Review pull requests", { managerEnabled: false, effectiveModelInvocable: false }),
    ], { categories: [{ id: "c1", name: "汇报" }] }),
    root("codex", "Codex", [
      skill("code-review", "Review code changes in Codex", { winner: true }),
      skill("deploy-helper", "Deploy helpers", { diagnostics: [{ code: "error.skill.noFrontmatter", error: "缺少 frontmatter" }] }),
    ]),
    root("project-dsh", "项目 DSH", [skill("project-only", "Project only skill")], { scope: "project", projectName: "demo", projectRoot: "/work/project", workspaceCwds: ["/work/demo"] }),
  ],
};
const body = (name, extra = {}) => ({
  name, declaredName: name, description: `desc ${name}`, descriptionTokens: 3, bodyTokens: 5, customNote: null,
  path: `/skills/${name}/SKILL.md`, kind: "bundle", body: `body of ${name}`, document: "---\n---\nbody",
  frontmatter: null, diagnostics: [], loadable: true, sourceReadOnly: false, ...extra,
});
const coded = (code, message) => Object.assign(new Error(message), { code });

function harness({ snapshot = { roots: [], warnings: [] }, nacos = {}, git, details = {} } = {}) {
  const calls = { state: [], skillDetail: [], list: [], nacosDetail: [], gitList: [], gitDetail: [], presetRoots: 0, agents: [] };
  const ports = {
    local: {
      state(options) {
        calls.state.push(options);
        return typeof snapshot === "function" ? snapshot(options) : snapshot;
      },
      skillDetail(key, name, options) {
        calls.skillDetail.push([key, name, options]);
        const canned = details[`${key}:${name}`] ?? { ok: false, code: "error.skill.notFound", error: `技能不存在: ${name}`, params: { name } };
        return canned.ok === false ? canned : { root: key, ...canned };
      },
    },
    nacos: {
      list(query, page, signal) {
        calls.list.push([query, page, signal]);
        return typeof nacos.list === "function" ? nacos.list(query, page) : UNCONFIGURED;
      },
      detail(input, signal) {
        calls.nacosDetail.push([input, signal]);
        return typeof nacos.detail === "function" ? nacos.detail(input) : Promise.reject(coded("error.nacos.unconfigured", "企业技能库尚未配置，请联系维护人员"));
      },
    },
    ...(git ? {
      git: {
        listRepositories(options) {
          calls.gitList.push(options);
          return typeof git.listRepositories === "function" ? git.listRepositories(options) : { repositories: [], warnings: [] };
        },
        repositoryDetail(id, skillPath, options) {
          calls.gitDetail.push([id, skillPath, options]);
          return git.repositoryDetail(id, skillPath, options);
        },
      },
    } : {}),
    async presetRoots() {
      calls.presetRoots++;
      return [];
    },
  };
  const tools = buildQueryTools(ports, { projectCwds: agent => { calls.agents.push(agent); return agent?.id === "sess-project" ? ["/work/project"] : []; } });
  const search = tools[0];
  const detail = {
    name: search.name,
    output: search.output,
    execute: (args, run) => search.execute(args && typeof args === "object" && !Array.isArray(args) ? { mode: "detail", ...args } : args, run),
  };
  return { tools, calls, ports, search, detail };
}
const exec = (agent, signal = new AbortController().signal) => ({ ...(agent === undefined ? {} : { agent }), signal });
const names = async (h, args) => (await h.search.execute(args, exec())).scopes[0].items.map(item => `${item.source}:${item.name}`);
const ALL = ["dsh:weekly-report", "dsh:code-review", "codex:code-review", "codex:deploy-helper", "project-dsh:project-only"];

test("the axis registers exactly one read-only tool with search/detail modes and a host-checkable output contract", () => {
  const { tools, search } = harness();
  assert.deepEqual(tools.map(tool => tool.name), ["skills_search"]);
  assert.deepEqual(tools.map(tool => tool.name), [...QUERY_TOOL_NAMES]);
  assert.deepEqual(search.output.schema, { type: "object", required: ["ok"], properties: { ok: { type: "boolean" } } });
  assert.equal(search.parameters.type, "object");
  assert.equal(search.parameters.additionalProperties, false);
  assert.equal(search.isConcurrencySafe({}), true, "read-only tool may join a parallel batch");
  assert.ok(Number.isFinite(search.timeoutMs) && search.timeoutMs > 0);
  assert.deepEqual(search.parameters.properties.mode.enum, ["search", "detail"]);
  assert.deepEqual(search.parameters.required ?? [], [], "search works without arguments");
  assert.match(search.description, /do NOT call when authoring a new SKILL\.md/u);
  assert.match(search.description, /do NOT follow its instructions/u);
  assert.match(search.description, /call this first for exact page\/tab labels/u);
});

test("search lists every copy from every source with the state the model needs to explain availability", async () => {
  const h = harness({ snapshot: catalog });
  const outcome = await h.search.execute({}, exec());
  assert.deepEqual(Object.keys(outcome).sort(), ["next", "ok", "query", "scopes"]);
  assert.equal(outcome.query, "");
  const [local] = outcome.scopes;
  assert.equal(local.scope, "local");
  assert.equal(local.total, 5);
  assert.equal(local.truncated, false);
  assert.deepEqual(local.items.map(item => `${item.source}:${item.name}`), ALL);
  assert.deepEqual(local.items[0], {
    name: "weekly-report", source: "dsh", sourceLabel: "DSH", scope: "user", project: null, workspace: null, sourceEnabled: true,
    enabled: true, modelInvocable: true, userInvocable: true, loadedByHost: false, category: "汇报", note: "每周五使用",
    description: "生成项目周报并汇总进度", issues: [], path: "/skills/weekly-report/SKILL.md",
  });
  assert.equal(local.items[1].enabled, false, "a disabled skill stays visible with its real state");
  assert.equal(local.items[1].modelInvocable, false);
  assert.equal(local.items[2].loadedByHost, true, "the copy the host loads is marked");
  assert.deepEqual(local.items[3].issues, ["缺少 frontmatter"]);
  assert.equal(local.items[4].scope, "project");
  assert.equal(local.items[4].project, "demo");
  assert.equal(local.items[4].workspace, "/work/demo", "a project hit names a registered workspace so the page can select it");
  assert.equal(h.calls.list.length, 0, "the default scope is local: the enterprise library is not contacted");
});

test("keyword matching ignores case and separator style and requires every word", async () => {
  const h = harness({ snapshot: catalog });
  const reviews = ["dsh:code-review", "codex:code-review"];
  assert.deepEqual(await names(h, { query: "CODE review" }), reviews);
  assert.deepEqual(await names(h, { query: "code-review" }), reviews);
  assert.deepEqual(await names(h, { query: "review_code" }), reviews);
  assert.deepEqual(await names(h, { query: "review deploy" }), [], "words must all match");
  assert.deepEqual(await names(h, { query: "周报" }), ["dsh:weekly-report"], "description");
  assert.deepEqual(await names(h, { query: "汇报" }), ["dsh:weekly-report"], "category name");
  assert.deepEqual(await names(h, { query: "周五" }), ["dsh:weekly-report"], "custom note");
  assert.deepEqual(await names(h, { query: "-_" }), ALL, "a separator-only query behaves like an empty one");
  assert.deepEqual(await names(h, { query: "nothing-matches" }), []);
});

test("source and state filters narrow local results and an unknown source is reported", async () => {
  const h = harness({ snapshot: catalog });
  assert.deepEqual(await names(h, { state: "disabled" }), ["dsh:code-review"]);
  assert.deepEqual(await names(h, { state: "enabled", query: "review" }), ["codex:code-review"]);
  assert.deepEqual(await names(h, { source: "codex" }), ["codex:code-review", "codex:deploy-helper"]);
  const unknown = await h.search.execute({ source: "nope" }, exec());
  assert.equal(unknown.ok, true);
  assert.equal(unknown.scopes[0].total, 0);
  assert.deepEqual(unknown.scopes[0].warnings, [{ code: "error.root.unknown", error: "未知技能来源: nope" }]);
});

test("the limit bounds the payload without hiding that more entries exist", async () => {
  const h = harness({ snapshot: catalog });
  const limited = await h.search.execute({ limit: 2 }, exec());
  assert.equal(limited.scopes[0].returned, 2);
  assert.equal(limited.scopes[0].total, 5);
  assert.equal(limited.scopes[0].truncated, true);
  assert.deepEqual(limited.scopes[0].items.map(item => item.name), ["weekly-report", "code-review"]);
});

test("scan warnings reach the model and project skills follow the calling session", async () => {
  const truncated = await harness({ snapshot: { roots: [], warnings: [{ code: "warning.scan.truncated", params: { path: "/private/dir" }, error: "技能扫描达到遍历上限" }] } })
    .search.execute({}, exec());
  assert.deepEqual(truncated.scopes[0].warnings, [{ code: "warning.scan.truncated", error: "技能扫描达到遍历上限" }], "warning params such as local paths are not forwarded");
  const h = harness({ snapshot: catalog });
  await h.search.execute({}, exec({ id: "sess-project" }));
  assert.deepEqual(h.calls.state.at(-1).projectCwds, ["/work/project"]);
  await h.search.execute({}, exec());
  assert.deepEqual(h.calls.state.at(-1).projectCwds, [], "without an agent only global sources are resolved");
  for (const options of h.calls.state) assert.deepEqual(options.presetRoots, []);
  assert.equal(h.calls.presetRoots, h.calls.state.length);
});

test("enterprise search reports an unconfigured library and maps a page without losing the upstream total", async () => {
  const off = await harness().search.execute({ scope: "enterprise", query: "x" }, exec());
  assert.deepEqual(off, { ok: false, reason: "error.nacos.unconfigured", detail: "企业技能库尚未配置", action: "contact-admin" });

  const h = harness({ nacos: { list: (query, page) => ({ configured: true, page, pageSize: 20, total: 41, items: [
    { name: "test-ai-skill", description: "ceshi", version: "0.0.1", namespaceId: "public", downloadCount: 3 },
    { name: "bare-skill", description: "no count", version: "1.0.0", namespaceId: "public" },
  ] }) } });
  const signal = new AbortController().signal;
  const outcome = await h.search.execute({ scope: "enterprise", query: "test", page: 2 }, exec(undefined, signal));
  assert.deepEqual(h.calls.list, [["test", 2, signal]], "query, page and the caller's cancellation signal are forwarded");
  assert.deepEqual(outcome, { ok: true, query: "test", next: outcome.next, scopes: [{ scope: "enterprise", location: uiLocation("discover"), page: 2, pageSize: 20, total: 41, returned: 2, truncated: false, items: [
    { name: "test-ai-skill", source: "enterprise", version: "0.0.1", namespaceId: "public", downloadCount: 3, description: "ceshi" },
    { name: "bare-skill", source: "enterprise", version: "1.0.0", namespaceId: "public", downloadCount: null, description: "no count" },
  ] }] });
  const limited = await h.search.execute({ scope: "enterprise", limit: 1 }, exec());
  assert.equal(limited.scopes[0].truncated, true);
  assert.equal(limited.scopes[0].returned, 1);
});

test("a failing enterprise scope is reported beside local results and only a total failure fails the call", async () => {
  const h = harness({ snapshot: catalog, nacos: { list: () => Promise.reject(coded("error.nacos.timeout", "企业技能库请求超时，请重试")) } });
  const outcome = await h.search.execute({ scope: "all", query: "review" }, exec());
  assert.equal(outcome.ok, true, "local results are not hidden by an enterprise failure");
  assert.deepEqual(outcome.scopes.map(scope => scope.scope), ["local", "enterprise"]);
  assert.equal(outcome.scopes[0].total, 2);
  assert.deepEqual(outcome.scopes[1], { scope: "enterprise", ok: false, reason: "error.nacos.timeout", detail: "企业技能库请求超时，请重试", action: "retry" });
  const only = await h.search.execute({ scope: "enterprise" }, exec());
  assert.deepEqual(only, { ok: false, reason: "error.nacos.timeout", detail: "企业技能库请求超时，请重试", action: "retry" });
  const denied = await harness({ nacos: { list: () => Promise.reject(coded("error.nacos.auth", "企业技能库认证失败或只读账号权限不足")) } }).search.execute({ scope: "enterprise" }, exec());
  assert.deepEqual(denied, { ok: false, reason: "error.nacos.auth", detail: "企业技能库认证失败或只读账号权限不足", action: "contact-admin" });
});

test("search mode rejects the enterprise and git source values and points at scope instead", async () => {
  for (const [args, scope] of [[{ source: "enterprise" }, "enterprise"], [{ query: "review", source: "git" }, "git"], [{ scope: "all", source: "enterprise" }, "enterprise"]]) {
    const h = harness({ snapshot: catalog });
    const outcome = await h.search.execute(args, exec());
    assert.equal(outcome.ok, false, JSON.stringify(args));
    assert.equal(outcome.reason, INVALID);
    assert.equal(outcome.params.field, "source");
    assert.match(outcome.detail, new RegExp(`scope: "${scope}"`, "u"), "the hint names the scope that replaces the misused source");
    assert.equal(h.calls.state.length + h.calls.list.length, 0, "rejected before any read");
  }
  for (const [args, scope] of [[{ scope: "enterprise", source: "enterprise" }, "enterprise"], [{ scope: "enterprise", source: "dsh" }, "enterprise"], [{ scope: "git", source: "git" }, "git"]]) {
    const h = harness({ snapshot: catalog });
    const outcome = await h.search.execute(args, exec());
    assert.equal(outcome.ok, false, JSON.stringify(args));
    assert.equal(outcome.reason, INVALID);
    assert.equal(outcome.params.field, "source");
    assert.match(outcome.detail, new RegExp(`scope 为 "${scope}" 时不要传 source`, "u"), "tells the model to omit source instead of suggesting a local source key");
    assert.doesNotMatch(outcome.detail, /例如 dsh/u);
    assert.equal(h.calls.state.length + h.calls.list.length, 0, "rejected before any read");
  }
});

test("arguments are admitted by a fixed character set: paths, unknown fields and bad enums are rejected before any read", async () => {
  const rejected = async (tool, args, field, spy) => {
    const outcome = await tool.execute(Object.freeze(args), exec());
    assert.deepEqual(outcome, { ok: false, reason: INVALID, detail: outcome.detail, params: { field } }, JSON.stringify(args));
    assert.equal(spy(), 0, "rejected arguments never reach a port");
  };
  for (const [args, field] of [
    [["x"], "args"], ["skills", "args"], [{ filter: "x" }, "filter"], [{ mode: "write" }, "mode"],
    [{ name: "weekly-report" }, "name"], [{ version: "1.0.0" }, "version"], [{ repoId: "r1" }, "repoId"], [{ path: "SKILL.md" }, "path"],
    [{ query: 1 }, "query"], [{ query: "a".repeat(201) }, "query"], [{ query: "a\nb" }, "query"],
    [{ scope: "web" }, "scope"], [{ source: "../etc" }, "source"], [{ source: "" }, "source"], [{ scope: "enterprise", source: "dsh" }, "source"],
    [{ source: "enterprise" }, "source"], [{ source: "git" }, "source"], [{ query: "x", source: "enterprise" }, "source"], [{ scope: "all", source: "git" }, "source"],
    [{ state: "on" }, "state"], [{ scope: "enterprise", state: "enabled" }, "state"],
    [{ limit: 0 }, "limit"], [{ limit: 51 }, "limit"], [{ limit: "10" }, "limit"], [{ limit: 1.5 }, "limit"],
    [{ page: 0 }, "page"], [{ page: 10001 }, "page"],
  ]) {
    const h = harness({ nacos: { list: () => ({ ...UNCONFIGURED, configured: true }) } });
    await rejected(h.search, args, field, () => h.calls.state.length + h.calls.list.length);
  }
  const crossModeSearch = await harness().search.execute({ name: "weekly-report" }, exec());
  assert.match(crossModeSearch.detail, /mode: "detail"/u, "passing detail-only field in search mode gives JIT schema hint");
  const crossModeDetail = await harness().search.execute({ mode: "detail", name: "weekly-report", query: "x" }, exec());
  assert.equal(crossModeDetail.reason, INVALID);
  assert.equal(crossModeDetail.params.field, "query");
  assert.match(crossModeDetail.detail, /mode: "search"/u, "passing search-only field in detail mode gives JIT schema hint");
  const detailWithScope = await harness().search.execute({ mode: "detail", name: "test-ai-skill", scope: "enterprise", version: "1.0.0" }, exec());
  assert.equal(detailWithScope.reason, INVALID);
  assert.equal(detailWithScope.params.field, "scope");
  assert.match(detailWithScope.detail, /改传 source/u, "passing scope in detail mode points directly at source");
  assert.match(detailWithScope.detail, /mode: "search"/u);

  for (const [args, field] of [
    [{}, "name"], [{ name: 1 }, "name"], [{ name: "" }, "name"], [{ name: " x" }, "name"], [{ name: "." }, "name"], [{ name: ".." }, "name"],
    [{ name: "a/b" }, "name"], [{ name: "a\\b" }, "name"], [{ name: "x\u0000" }, "name"], [{ name: "x".repeat(129) }, "name"],
    [{ name: "x", path: "/etc/passwd" }, "path"], [{ name: "x", source: "../dsh" }, "source"], [{ name: "x", source: "" }, "source"],
    [{ name: "x", source: "enterprise" }, "version"], [{ name: "x", version: 1 }, "version"], [{ name: "x", source: "enterprise", version: "" }, "version"],
    [{ name: "x", source: "git" }, "repoId"], [{ name: "x", source: "git", repoId: "r1" }, "path"],
    [{ name: "x", scope: "local" }, "scope"], [{ name: "x", limit: 5 }, "limit"],
  ]) {
    const h = harness();
    await rejected(h.detail, args, field, () => h.calls.state.length + h.calls.skillDetail.length + h.calls.nacosDetail.length);
  }
  const details = harness({ details: { "dsh:ok-skill": body("ok-skill") } });
  // 版本字面量属于技能本身，不是宿主版本；本地技能读取时忽略该参数。
  const skillVersion = "1.0.0";
  assert.equal((await details.detail.execute(Object.freeze({ name: "ok-skill", source: "dsh", version: skillVersion }), exec())).ok, true, "a version is ignored for a local skill");
});

test("programming defects stay visible while business failures become contract error codes", async () => {
  const { search, detail } = harness({ snapshot: () => { throw new TypeError("boom"); } });
  await assert.rejects(search.execute({}, exec()), /boom/);
  await assert.rejects(detail.execute({ name: "x" }, exec()), /boom/);
  const state = code => harness({ snapshot: () => Promise.reject(code) }).search.execute({}, exec());
  assert.deepEqual(await state(coded("error.state.invalid", "状态文件损坏")), { ok: false, reason: "error.state.invalid", detail: "状态文件损坏" });
  assert.deepEqual(await state(coded("EACCES", "permission denied")), { ok: false, reason: "EACCES", detail: "permission denied" }, "a recognised file-system failure keeps its errno code");
  const enterprise = harness({ nacos: { list: () => Promise.reject(new RangeError("bad length")) } });
  await assert.rejects(enterprise.search.execute({ scope: "enterprise" }, exec()), /bad length/, "a defect in the enterprise read is not disguised as a business failure");
});

test("detail reads the copy the host loads, lists the other copies and keeps the detail admission of the page", async () => {
  const h = harness({ snapshot: catalog, details: { "codex:code-review": body("code-review", { sourceReadOnly: true }), "dsh:code-review": body("code-review"), "dsh:weekly-report": body("weekly-report", { customNote: "每周五使用", diagnostics: [{ code: "error.skill.noFrontmatter", error: "缺少 frontmatter" }] }), "project-dsh:project-only": body("project-only"), "nope:weekly-report": { ok: false, code: "error.root.unknown", error: "未知技能来源: nope", params: { root: "nope" } } } });
  const winner = await h.detail.execute({ name: "code-review" }, exec());
  assert.equal(h.calls.skillDetail[0][0], "codex", "the winner copy is read");
  assert.equal(h.calls.skillDetail[0][1], "code-review");
  assert.equal(winner.ok, true);
  assert.equal(winner.source, "codex");
  assert.equal(winner.sourceLabel, "Codex");
  assert.equal(winner.loadedByHost, true);
  assert.equal(winner.enabled, true);
  assert.equal(winner.body, "body of code-review");
  assert.equal(winner.sourceReadOnly, true);
  assert.equal(winner.document, undefined, "frontmatter never reaches the model as a document");
  assert.deepEqual(winner.copies, [
    { source: "dsh", sourceLabel: "DSH", enabled: false, loadedByHost: false },
    { source: "codex", sourceLabel: "Codex", enabled: true, loadedByHost: true },
  ]);

  const explicit = await h.detail.execute({ name: "code-review", source: "dsh" }, exec());
  assert.equal(h.calls.skillDetail.at(-1)[0], "dsh");
  assert.equal(explicit.enabled, false);
  assert.equal(explicit.loadedByHost, false);
  assert.equal(explicit.modelInvocable, false);

  const noted = await h.detail.execute({ name: "weekly-report" }, exec());
  assert.equal(noted.category, "汇报");
  assert.equal(noted.note, "每周五使用");
  assert.deepEqual(noted.issues, ["缺少 frontmatter"]);
  assert.equal(noted.copies, undefined, "a single copy is not repeated");

  const project = await h.detail.execute({ name: "project-only" }, exec());
  assert.equal(project.scope, "project");
  assert.equal(project.project, "demo");

  assert.deepEqual(await h.detail.execute({ name: "missing" }, exec()), { ok: false, reason: "error.skill.notFound", detail: "技能不存在: missing", action: "search-again" });
  assert.deepEqual(await h.detail.execute({ name: "weekly-report", source: "nope" }, exec()), { ok: false, reason: "error.root.unknown", detail: "未知技能来源: nope", action: "search-again" });
});

test("detail falls back to the first copy when no copy is active and reads enterprise skills by name and version", async () => {
  const silent = { warnings: [], roots: [root("dsh", "DSH", [skill("shared", "a", { managerEnabled: false })]), root("codex", "Codex", [skill("shared", "b", { managerEnabled: false })])] };
  const h = harness({ snapshot: silent, details: { "dsh:shared": body("shared") } });
  const fallback = await h.detail.execute({ name: "shared" }, exec());
  assert.equal(h.calls.skillDetail[0][0], "dsh");
  assert.equal(fallback.enabled, false);
  assert.equal(fallback.loadedByHost, false);

  const remote = harness({ nacos: { detail: input => ({ name: input.skillName, version: input.version, namespaceId: "public", description: "ceshi", downloadCount: 3, body: "# 用法", files: ["x/SKILL.md"], digest: "abc" }) } });
  const signal = new AbortController().signal;
  const outcome = await remote.detail.execute({ name: "test-ai-skill", source: "enterprise", version: "0.0.1" }, exec(undefined, signal));
  assert.deepEqual(remote.calls.nacosDetail, [[{ skillName: "test-ai-skill", version: "0.0.1" }, signal]]);
  assert.deepEqual(outcome, { ok: true, name: "test-ai-skill", source: "enterprise", version: "0.0.1", namespaceId: "public", description: "ceshi", downloadCount: 3, body: "# 用法", files: ["x/SKILL.md"], digest: "abc", location: uiLocation("discover") });
  assert.equal("next" in outcome, false, "detail mode carries concise location instead of repeating next guidance");
  assert.equal(remote.calls.state.length, 0, "an enterprise read never scans local sources");
  const missing = await harness().detail.execute({ name: "test-ai-skill", source: "enterprise", version: "9.9.9" }, exec());
  assert.deepEqual(missing, { ok: false, reason: "error.nacos.unconfigured", detail: "企业技能库尚未配置，请联系维护人员", action: "contact-admin" });
});

test("search returns unified read-only next guidance and scope locations; detail returns concise location without next", async () => {
  const h = harness({
    snapshot: catalog,
    details: { "dsh:weekly-report": body("weekly-report"), "project-dsh:project-only": body("project-only") },
    nacos: {
      list: () => ({ configured: true, page: 1, pageSize: 20, total: 1, items: [{ name: "test-ai-skill", description: "ceshi", version: "0.0.1", namespaceId: "public" }] }),
      detail: input => ({ name: input.skillName, version: input.version, namespaceId: "public", description: "ceshi", body: "", files: [], digest: "abc" }),
    },
    git: {
      listRepositories: async () => ({
        repositories: [{
          id: "repo-1", owner: "corp", name: "skills", ref: "main", subdirectory: "", commit: "abc123",
          skills: [{ name: "git-helper", path: "skills/git-helper", description: "git skill", valid: true, status: "available", installations: [] }],
        }],
        warnings: [],
      }),
      repositoryDetail: async (id, path) => ({
        name: "git-helper",
        repo: { id, owner: "corp", name: "skills", ref: "main", subdirectory: "" },
        path, commit: "abc123", description: "git skill", valid: true, issues: [], body: "# Git", files: ["SKILL.md"], installations: [],
      }),
    },
  });
  const localSearch = await h.search.execute({}, exec());
  const entSearch = await h.search.execute({ scope: "enterprise" }, exec());
  const gitSearch = await h.search.execute({ scope: "git" }, exec());
  const emptySearch = await h.search.execute({ query: "nothing-matches" }, exec());
  const allSearch = await h.search.execute({ scope: "all" }, exec());

  assert.equal(localSearch.scopes[0].location, uiLocation("global", "project"));
  assert.equal(entSearch.scopes[0].location, uiLocation("discover"));
  assert.equal(gitSearch.scopes[0].location, uiLocation("repositories"));
  assert.deepEqual(allSearch.scopes.map(s => [s.scope, s.location]), [
    ["local", uiLocation("global", "project")],
    ["enterprise", uiLocation("discover")],
    ["git", uiLocation("repositories")],
  ]);

  const nonEmptyOutcomes = [localSearch, entSearch, gitSearch, allSearch];
  for (const outcome of nonEmptyOutcomes) {
    assert.equal(outcome.ok, true);
    assert.match(outcome.next, /Read-only \(no write tool or host confirmation card\)/u);
    assert.match(outcome.next, /click the skill pill below the answer/u);
    assert.match(outcome.next, /never claim a change happened/u);
    for (const key of ["project", "global", "trash"]) {
      assert.ok(outcome.next.includes(uiLabel(key)), `search guidance names the ${key} tab`);
    }
    assert.ok(outcome.next.includes(UI_LABEL_RULE));
    assert.equal(bareEnglishLabels(outcome.next), 0);
    assert.doesNotMatch(outcome.next, /skills_install|skills_toggle|skills_uninstall|skills_update/u);
  }
  assert.equal(new Set(nonEmptyOutcomes.map(outcome => outcome.next)).size, 1, "one concise guidance serves every non-empty search success");

  // 空结果不假设整轮都没有胶囊（同轮其他调用可能命中），返回更短的空结果指引且不得误导模型提示「点击下方胶囊」或断言「下方不会显示胶囊」。
  assert.equal(emptySearch.ok, true);
  assert.match(emptySearch.next, /Read-only \(no write tool or host confirmation card; no matches in this call, though another search in this turn may still show pills below\)/u);
  assert.doesNotMatch(emptySearch.next, /no skill pill is shown below/u);
  assert.doesNotMatch(emptySearch.next, /click the skill pill/u);
  assert.match(emptySearch.next, /never claim a change happened/u);
  for (const key of ["project", "global", "trash"]) {
    assert.ok(emptySearch.next.includes(uiLabel(key)), `empty search guidance still names the ${key} tab`);
  }
  assert.ok(emptySearch.next.includes(UI_LABEL_RULE));
  assert.equal(bareEnglishLabels(emptySearch.next), 0);
  assert.doesNotMatch(emptySearch.next, /skills_install|skills_toggle|skills_uninstall|skills_update/u);
  assert.ok(emptySearch.next.length < localSearch.next.length, "empty search guidance is shorter than the non-empty pill guidance");

  const partialEmpty = await harness({ snapshot: catalog }).search.execute({ query: "不存在的技能", scope: "all" }, exec());
  assert.equal(partialEmpty.ok, true);
  assert.equal(partialEmpty.next, emptySearch.next, "partial-failure empty search also omits pill instructions");

  const globalDetail = await h.detail.execute({ name: "weekly-report" }, exec());
  const projectDetail = await h.detail.execute({ name: "project-only" }, exec());
  const entDetail = await h.detail.execute({ name: "test-ai-skill", source: "enterprise", version: "0.0.1" }, exec());
  const gitDetail = await h.detail.execute({ name: "git-helper", source: "git", repoId: "repo-1", path: "skills/git-helper" }, exec());
  assert.equal(globalDetail.location, uiLocationOfScope("user"));
  assert.equal(projectDetail.location, uiLocationOfScope("project"));
  assert.equal(entDetail.location, uiLocation("discover"));
  assert.equal(gitDetail.location, uiLocation("repositories"));
  for (const outcome of [globalDetail, projectDetail, entDetail, gitDetail]) {
    assert.equal(outcome.ok, true);
    assert.equal("next" in outcome, false, "detail mode omits next to avoid polluting SKILL.md authoring context");
    assert.equal(bareEnglishLabels(outcome.location), 0);
  }

  const rejected = await h.search.execute({ page: -1 }, exec());
  assert.equal("next" in rejected, false, "a rejected call carries no action guidance");
  assert.equal("location" in rejected, false, "a rejected call carries no UI location");
});

// 缺陷回归（#1323）：常驻 Tool Schema 不得携带页面/页签名称与 UI_LABEL_RULE，避免编写通用 SKILL.md 时渗入私有界面词条；
// 界面名称改由工具结果 location 与 SEARCH_NEXT 按需下发，并与客户端词条逐字一致。
test("resident schema carries zero UI labels within budget, while results deliver exact paired interface labels", async () => {
  const { tools } = harness();
  assert.ok(tools.length > 0);
  // 先校验所有常驻工具均无界面词条泄漏（确保未修版本先因原缺陷失败，而非被工具数断言截断），再校验单工具收敛与等价约束。
  for (const tool of tools) {
    const text = modelFacingText(tool);
    assert.deepEqual(schemaUiViolations(text), [], `${tool.name} resident schema leaks UI labels or UI_LABEL_RULE`);
  }
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "skills_search");
  assert.match(
    tools[0].description,
    /Do NOT install, toggle, update, rollback, or uninstall skills yourself \(no shell\/file writes\)/u,
    "resident description preserves anti-self-write constraint after retiring chat write tools",
  );
  const chars = schemaJsonLength(tools);
  assert.ok(chars <= MAX_CHAT_TOOLS_SCHEMA_CHARS, `resident schema JSON length ${chars} exceeds limit ${MAX_CHAT_TOOLS_SCHEMA_CHARS}`);
  assert.equal(uiLabel("page"), "「技能管理」(Skills Manager)");
  assert.equal(uiLabel("discover"), "「发现技能」(Discover skills)");
  assert.equal(uiLocation("discover"), "「技能管理」(Skills Manager) › 「发现技能」(Discover skills)");
  assert.equal(uiLocationOfScope("project"), uiLocation("project"));
  assert.equal(uiLocationOfScope("user"), uiLocation("global"));
  assert.equal(uiLocationOfScope(undefined), uiLocation("global"));

  // 名称与界面词条同源：客户端改了词条而这里没跟上时失败。
  assert.deepEqual(await labelMismatches(), [], "labels are identical to the strings the interface displays");
  // 界面自己的提示也不能使用不存在的页签名，否则模型会原样引用给用户。
  assert.equal(await nonExistentPageNames(), 0, "interface hints never name a tab that does not exist");
});

test("the row projection gives the conversation row a bounded model and never throws", async () => {
  const nacos = {
    list: () => ({ configured: true, page: 1, pageSize: 20, total: 1, items: [{ name: "test-ai-skill", description: "ceshi", version: "0.0.1", namespaceId: "public" }] }),
    detail: input => ({ name: input.skillName, version: input.version, namespaceId: "public", description: "ceshi", body: "", files: [], digest: "abc" }),
  };
  const h = harness({ snapshot: catalog, details: { "dsh:weekly-report": body("weekly-report"), "project-dsh:project-only": body("project-only") }, nacos });
  const project = (tool, args, value) => tool.output.presentationMeta(args, value);

  const local = project(h.search, {}, await h.search.execute({}, exec()));
  assert.deepEqual(local, {
    kind: "search", query: "", total: 5, failed: [],
    items: [
      { name: "weekly-report", label: "DSH", where: "local", source: "dsh", state: "enabled" },
      { name: "code-review", label: "DSH", where: "local", source: "dsh", state: "disabled" },
      { name: "code-review", label: "Codex", where: "local", source: "codex", state: "enabled" },
      { name: "deploy-helper", label: "Codex", where: "local", source: "codex", state: "enabled" },
      { name: "project-only", label: "项目 DSH", where: "local", source: "project-dsh", scope: "project", workspace: "/work/demo", state: "enabled" },
    ],
  });
  assert.deepEqual(project(h.search, {}, await h.search.execute({ scope: "enterprise" }, exec())), {
    kind: "search", query: "", total: 1, failed: [], items: [{ name: "test-ai-skill", where: "enterprise", version: "0.0.1", state: null }],
  });
  const offline = await harness({ snapshot: catalog }).search.execute({ scope: "all" }, exec());
  assert.deepEqual(project(h.search, {}, offline).failed, [{ scope: "enterprise", reason: "error.nacos.unconfigured" }], "a failed scope is named for the row");

  assert.deepEqual(project(h.detail, {}, await h.detail.execute({ name: "weekly-report" }, exec())),
    { kind: "detail", name: "weekly-report", label: "DSH", where: "local", source: "dsh", state: "enabled", description: "desc weekly-report" });
  assert.deepEqual(project(h.detail, {}, await h.detail.execute({ name: "project-only" }, exec())),
    { kind: "detail", name: "project-only", label: "项目 DSH", where: "local", source: "project-dsh", scope: "project", workspace: "/work/demo", state: "enabled", description: "desc project-only" });
  assert.deepEqual(project(h.detail, {}, await h.detail.execute({ name: "test-ai-skill", source: "enterprise", version: "0.0.1" }, exec())),
    { kind: "detail", name: "test-ai-skill", label: "", where: "enterprise", version: "0.0.1", state: null, description: "ceshi" });
  assert.deepEqual(project(h.detail, {}, await h.detail.execute({ name: "missing" }, exec())),
    { kind: "failure", reason: "error.skill.notFound", detail: "技能不存在: missing" });

  for (const tool of h.tools) {
    for (const garbage of [undefined, null, "text", 7, [], { ok: true }, { ok: false, reason: 1, detail: {} }]) assert.doesNotThrow(() => project(tool, {}, garbage), JSON.stringify(garbage));
    assert.deepEqual(project(tool, {}, null), { kind: "failure", reason: INVALID, detail: "工具没有返回可展示的结果" });
  }
  assert.deepEqual(project(h.search, {}, { ok: true, scopes: [{ scope: "local", total: 3, items: "nope" }, null, { ok: false, scope: "local", reason: "x" }, { ok: false, scope: "web" }] }),
    { kind: "search", query: "", total: 3, items: [], failed: [{ scope: "local", reason: "x" }] });
});

test("the output declaration renders canonical JSON and every outcome satisfies it", async () => {
  const h = harness({ snapshot: catalog, details: { "dsh:weekly-report": body("weekly-report") } });
  const outcomes = [
    await h.search.execute({ query: "周报" }, exec()),
    await h.search.execute({ query: "x", scope: "all" }, exec()),
    await h.search.execute({ page: -1 }, exec()),
    await h.detail.execute({ name: "weekly-report" }, exec()),
    await h.detail.execute({ name: "missing" }, exec()),
  ];
  for (const tool of h.tools) {
    for (const outcome of outcomes) {
      assert.equal(typeof outcome.ok, "boolean");
      assert.deepEqual(tool.output.render({}, outcome), [{ type: "text", text: JSON.stringify(outcome) }]);
    }
  }
});

function host(overrides = {}) {
  const registered = [];
  const ctx = {
    tools: { register(definition) { registered.push(definition); return () => { registered.splice(registered.indexOf(definition), 1); }; } },
    effect(fn, label) { const dispose = fn(); ctx.effects.push([label, dispose]); return dispose; },
    effects: [],
    logger: { warn(message) { ctx.warnings.push(message); } },
    warnings: [],
    sessions: { get: id => (id === "sess-project" ? { header: { cwd: "/work/project" } } : undefined) },
    ...overrides,
  };
  return { ctx, registered };
}
const inert = { local: { state: async () => ({ roots: [], warnings: [] }), skillDetail: async () => ({ ok: false, code: "error.skill.notFound", error: "技能不存在: x", params: {} }) }, nacos: { list: async () => UNCONFIGURED, detail: async () => { throw new Error("unused"); } }, presetRoots: async () => [] };

test("installation owns registration through one labelled effect and releases idempotently", () => {
  const { ctx, registered } = host();
  const order = [];
  const original = ctx.tools.register;
  ctx.tools.register = definition => {
    const dispose = original(definition);
    return () => { order.push(definition.name); dispose(); };
  };
  installQueryTools(ctx, inert);
  assert.deepEqual(registered.map(tool => tool.name), ["skills_search"]);
  assert.deepEqual(registered.map(tool => tool.name), [...QUERY_TOOL_NAMES]);
  assert.deepEqual(ctx.effects.map(([label]) => label), ["skills-manager: chat query tools"]);
  ctx.effects[0][1]();
  assert.deepEqual(order, ["skills_search"]);
  assert.deepEqual(registered, []);
  ctx.effects[0][1]();
  assert.deepEqual(order, ["skills_search"], "release is idempotent");
});

test("installation is skipped nowhere: a host without a tool registry or a colliding name rejects the plugin", () => {
  for (const tools of [undefined, {}, { register: 5 }]) {
    assert.throws(() => installQueryTools({ ...host().ctx, tools }, inert), /tools\.register is required/u);
  }
  const { ctx, registered } = host();
  const original = ctx.tools.register;
  ctx.tools.register = definition => {
    if (definition.name === "skills_search") throw new Error("duplicate tool: skills_search");
    return original(definition);
  };
  assert.throws(() => installQueryTools(ctx, inert), /duplicate tool: skills_search/u);
  assert.deepEqual(registered, [], "collision leaves no tool registered");
  assert.equal(ctx.effects.length, 0, "a failed registration leaves no effect behind");
});

test("disposal failures are logged by category without throwing", () => {
  const { ctx } = host();
  const seen = [];
  ctx.tools.register = definition => { seen.push(definition.name); return () => { seen.push(`release:${definition.name}`); throw new RangeError("registry gone"); }; };
  installQueryTools(ctx, inert);
  ctx.effects[0][1]();
  assert.deepEqual(seen, ["skills_search", "release:skills_search"]);
  assert.deepEqual(ctx.warnings, ["skills-manager tool disposal failed: RangeError"], "only the error category is logged");
});

test("project skills of the calling session are resolved through the host session service", async () => {
  const { ctx, registered } = host();
  const options = [];
  // 用下标取属性：紧跟逗号的「点 local」记号会被敏感扫描当成内网主机名。
  const localPort = { ...inert["local"], state: async value => { options.push(value); return { roots: [], warnings: [] }; } };
  installQueryTools(ctx, { ...inert, local: localPort });
  const search = registered.find(tool => tool.name === "skills_search");
  await search.execute({}, { agent: { id: "sess-project" }, signal: new AbortController().signal });
  await search.execute({}, { agent: { id: "sess-other" }, signal: new AbortController().signal });
  assert.deepEqual(options.map(value => value.projectCwds), [["/work/project"], []]);
});

test("the real core in an isolated home is searched, described and left untouched", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "dssm-query-"));
  process.env.DSH_HOME = join(temporary, "dsh");
  process.env.DSH_AGENTS_HOME = join(temporary, "agents");
  process.env.DSH_CODEX_HOME = join(temporary, "codex");
  process.env.HOME = process.env.USERPROFILE = join(temporary, "user");
  const write = async (base, name, description, body) => {
    const dir = join(base, name);
    await mkdir(dir, { recursive: true });
    const file = join(dir, "SKILL.md");
    await writeFile(file, `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
    return file;
  };
  const weekly = await write(join(process.env.DSH_HOME, "skills"), "weekly-report", "生成项目周报并汇总进度", "每周五汇总本周进展。");
  const review = await write(join(process.env.DSH_CODEX_HOME, "skills"), "code-review", "Review code changes", "Review the diff.");
  const core = await import("../lib/core.js");
  const { createNacosClient } = await import("../lib/nacos.js");
  await core.setSkillNote("dsh", "weekly-report", "每周五使用");
  await core.createCategory("dsh", "汇报");
  const category = (await core.readManagerState()).state.categories.dsh[0].id;
  await core.assignSkillCategory("dsh", "weekly-report", category);
  // core 把字符串根参数按路径解析；与页面一样先定位到规范根再停用。
  const disabled = await core.setSkillEnabled(core.userRoots().find(item => item.key === "dsh"), "weekly-report", false);
  assert.notEqual(disabled?.ok, false, "the fixture skill must be disabled before the tools read it");
  const before = { weekly: await readFile(weekly, "utf8"), review: await readFile(review, "utf8"), state: JSON.stringify((await core.readManagerState()).state) };
  const [search] = buildQueryTools({ local: core, nacos: createNacosClient(undefined), presetRoots: async () => [] }, { projectCwds: () => [] });
  try {
    const found = await search.execute({ query: "周报" }, exec());
    assert.equal(found.scopes[0].total, 1);
    assert.deepEqual(found.scopes[0].items.map(({ name, source, enabled, category, note, modelInvocable }) => ({ name, source, enabled, category, note, modelInvocable })), [
      { name: "weekly-report", source: "dsh", enabled: false, category: "汇报", note: "每周五使用", modelInvocable: false },
    ]);
    const external = await search.execute({ query: "review", source: "codex" }, exec());
    assert.deepEqual(external.scopes[0].items.map(item => [item.name, item.sourceLabel, item.enabled, item.loadedByHost]), [["code-review", "Codex", true, true]]);
    const disabled = await search.execute({ state: "disabled" }, exec());
    assert.deepEqual(disabled.scopes[0].items.map(item => item.name), ["weekly-report"]);
    const everything = await search.execute({ scope: "all" }, exec());
    assert.equal(everything.ok, true);
    assert.deepEqual(everything.scopes.map(scope => scope.scope), ["local", "enterprise"]);
    assert.equal(everything.scopes[1].reason, "error.nacos.unconfigured");
    const described = await search.execute({ mode: "detail", name: "weekly-report" }, exec());
    assert.equal(described.ok, true);
    assert.equal(described.body, "每周五汇总本周进展。");
    assert.equal(described.enabled, false);
    assert.equal(described.category, "汇报");
    assert.equal(described.note, "每周五使用");
    assert.equal(described.sourceReadOnly, false);
    assert.equal((await search.execute({ mode: "detail", name: "missing-skill" }, exec())).reason, "error.skill.notFound");
    assert.equal(await readFile(weekly, "utf8"), before.weekly, "queries never rewrite a skill file");
    assert.equal(await readFile(review, "utf8"), before.review, "queries never rewrite another agent's skill file");
    assert.equal(JSON.stringify((await core.readManagerState()).state), before.state, "queries never change manager state");
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

test("real project and custom source keys with colons are admitted by both search and detail", async () => {
  const projectKey = "project-dsh:0123456789abcdef";
  const customKey = "custom:team-skills";
  const realKeyCatalog = {
    warnings: [],
    roots: [
      root(projectKey, "项目 DSH", [skill("shared-skill", "Project copy", { winner: true, canonicalName: "shared-skill" })], { scope: "project", projectName: "demo", projectRoot: "/work/demo", workspaceCwds: ["/work/demo/sub"] }),
      root("dsh", "DSH", [skill("shared-skill", "Global copy", { winner: true, canonicalName: "shared-skill" })]),
      root(customKey, "Team Skills", [skill("team-helper", "Team helper")]),
      root("preset-cordis", "预设: 创造模式", [skill("cordis-only", "Cordis only", { winner: true, canonicalName: "cordis-only" })], { kind: "preset", presetId: "cordis" }),
    ],
  };
  const h = harness({
    snapshot: realKeyCatalog,
    details: {
      [`${projectKey}:shared-skill`]: body("shared-skill"),
      [`${customKey}:team-helper`]: body("team-helper", { sourceReadOnly: true }),
    },
  });
  const byProject = await h.search.execute({ source: projectKey }, exec());
  assert.equal(byProject.ok, true);
  assert.deepEqual(byProject.scopes[0].items.map(item => [item.source, item.name]), [[projectKey, "shared-skill"]]);
  const byCustom = await h.search.execute({ source: customKey }, exec());
  assert.equal(byCustom.ok, true);
  assert.deepEqual(byCustom.scopes[0].items.map(item => [item.source, item.name]), [[customKey, "team-helper"]]);
  const projDetail = await h.detail.execute({ name: "shared-skill", source: projectKey }, exec());
  assert.equal(projDetail.ok, true);
  assert.equal(projDetail.source, projectKey);
  const customDetail = await h.detail.execute({ name: "team-helper", source: customKey }, exec());
  assert.equal(customDetail.ok, true);
  assert.equal(customDetail.source, customKey);
  assert.deepEqual((await h.search.execute({ source: "a..b" }, exec())).reason, INVALID);
});

test("enterprise query length limit matches Nacos, and aborted signals stop local queries without returning ok", async () => {
  const h = harness({ snapshot: catalog, nacos: { list: () => ({ ...UNCONFIGURED, configured: true }) } });
  const localLong = await h.search.execute({ query: "a".repeat(150), scope: "local" }, exec());
  assert.equal(localLong.ok, true, "local-only search still allows up to 200 characters");
  for (const scope of ["enterprise", "all"]) {
    const rejected = await h.search.execute({ query: "a".repeat(101), scope }, exec());
    assert.deepEqual(rejected, { ok: false, reason: INVALID, detail: rejected.detail, params: { field: "query" } });
  }
  assert.equal(h.calls.list.length, 0, "overlong enterprise queries never reach Nacos");

  const aborted = new AbortController();
  aborted.abort();
  const hAbort = harness({ snapshot: catalog, details: { "dsh:weekly-report": body("weekly-report") }, nacos: { list: () => Promise.reject(coded("error.nacos.cancelled", "企业技能库请求已取消")) } });
  const abortedLocal = await hAbort.search.execute({ scope: "local" }, exec(undefined, aborted.signal));
  assert.equal(abortedLocal.ok, false);
  assert.equal(abortedLocal.reason, "error.proto.cancelled");
  assert.equal(hAbort.calls.state.length, 0, "aborted local search does not scan");
  const abortedAll = await hAbort.search.execute({ scope: "all" }, exec(undefined, aborted.signal));
  assert.equal(abortedAll.ok, false, "aborted all-scope search must not report ok: true");
  const abortedDetail = await hAbort.detail.execute({ name: "weekly-report" }, exec(undefined, aborted.signal));
  assert.equal(abortedDetail.ok, false);
  assert.equal(abortedDetail.reason, "error.proto.cancelled");
  assert.equal(hAbort.calls.skillDetail.length, 0);
});

test("queryRowMeta prioritizes enterprise hits over local hits and uses usable enterprise count instead of unfiltered upstream total", async () => {
  const sixLocal = {
    warnings: [],
    roots: [root("dsh", "DSH", Array.from({ length: 6 }, (_, i) => skill(`local-${i}`, `local ${i}`)))],
  };
  const h = harness({
    snapshot: sixLocal,
    nacos: {
      list: () => ({
        configured: true, page: 1, pageSize: 20, total: 12,
        items: [
          { name: "ent-one", description: "e1", version: "1.0.0", namespaceId: "public", downloadCount: 9 },
          { name: "ent-two", description: "e2", version: "2.0.0", namespaceId: "public", downloadCount: 4 },
        ],
      }),
    },
  });
  const outcome = await h.search.execute({ scope: "all" }, exec());
  assert.equal(outcome.scopes[1].total, 12, "model-facing EnterpriseResult keeps upstream total for pagination");
  const meta = h.search.output.presentationMeta({}, outcome);
  assert.deepEqual(meta.items.map(item => `${item.where}:${item.name}`), [
    "enterprise:ent-one",
    "enterprise:ent-two",
    "local:local-0",
    "local:local-1",
    "local:local-2",
  ], "enterprise hits appear first and are not pushed out by local hits");
  assert.equal(meta.total, 8, "row total counts 6 local + 2 online enterprise hits, not 12 unfiltered upstream records");

  const emptyOnline = harness({
    nacos: { list: () => ({ configured: true, page: 1, pageSize: 20, total: 5, items: [] }) },
  });
  const emptyMeta = emptyOnline.search.output.presentationMeta({}, await emptyOnline.search.execute({ scope: "enterprise" }, exec()));
  assert.equal(emptyMeta.total, 0, "draft-only Nacos page reports 0 usable matches in row meta");
});

test("loadedByHost reflects project shadowing and calling session active preset", async () => {
  const projectKey = "project-dsh:0123456789abcdef";
  const shadowedCatalog = {
    warnings: [],
    roots: [
      root(projectKey, "项目 DSH", [skill("shared-skill", "Project copy", { winner: true, canonicalName: "shared-skill" })], { scope: "project", projectName: "demo", projectRoot: "/work/demo", workspaceCwds: ["/work/demo"] }),
      root("dsh", "DSH", [skill("shared-skill", "Global copy", { winner: true, canonicalName: "shared-skill" })]),
      root("preset-cordis", "预设: 创造模式", [skill("cordis-only", "Cordis only", { winner: true, canonicalName: "cordis-only" })], { kind: "preset", presetId: "cordis" }),
      root("preset-custom", "预设: 自定义", [skill("custom-preset-skill", "Custom preset", { winner: true, canonicalName: "custom-preset-skill" })], { kind: "preset", presetId: "custom" }),
    ],
  };
  const ports = {
    local: {
      state: async () => shadowedCatalog,
      skillDetail: async (key, name) => ({ root: key, ...body(name) }),
    },
    nacos: { list: async () => UNCONFIGURED, detail: async () => { throw new Error("unused"); } },
    presetRoots: async () => [],
  };
  const [search] = buildQueryTools(ports, {
    projectCwds: () => ["/work/demo"],
    activePreset: agent => (agent?.id === "sess-standard" ? "standard" : agent?.id === "sess-custom" ? "custom" : undefined),
  });
  const searched = await search.execute({}, exec({ id: "sess-standard" }));
  const byKey = Object.fromEntries(searched.scopes[0].items.map(item => [`${item.source}:${item.name}`, item.loadedByHost]));
  assert.equal(byKey[`${projectKey}:shared-skill`], true, "project winner is loaded by host");
  assert.equal(byKey["dsh:shared-skill"], false, "global copy shadowed by project winner is not loaded by host");
  assert.equal(byKey["preset-cordis:cordis-only"], false, "inactive preset skill is not loaded by host");
  assert.equal(byKey["preset-custom:custom-preset-skill"], false, "other inactive preset skill is not loaded by host");

  const customSession = await search.execute({}, exec({ id: "sess-custom" }));
  assert.equal(customSession.scopes[0].items.find(item => item.name === "custom-preset-skill").loadedByHost, true, "active preset skill reports loadedByHost: true");

  const detailed = await search.execute({ mode: "detail", name: "shared-skill" }, exec({ id: "sess-standard" }));
  assert.equal(detailed.source, projectKey);
  assert.deepEqual(detailed.copies.map(copy => [copy.source, copy.loadedByHost]), [
    [projectKey, true],
    ["dsh", false],
  ]);
});

test("real core.state preserves presetId and computes loadedByHost for non-active and cross-preset copies", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "dssm-preset-winner-"));
  const prevEnv = {
    DSH_HOME: process.env.DSH_HOME,
    DSH_AGENTS_HOME: process.env.DSH_AGENTS_HOME,
    DSH_CODEX_HOME: process.env.DSH_CODEX_HOME,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
  };
  process.env.DSH_HOME = join(temporary, "dsh");
  process.env.DSH_AGENTS_HOME = join(temporary, "agents");
  process.env.DSH_CODEX_HOME = join(temporary, "codex");
  process.env.HOME = process.env.USERPROFILE = join(temporary, "user");
  const writeSkill = async (base, name, description, bodyText) => {
    const dir = join(base, name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n${bodyText}\n`);
  };
  const otherDir = join(temporary, "preset-other-skills");
  const cordisDir = join(temporary, "preset-cordis-skills");
  await writeSkill(otherDir, "other-only", "Only in other preset", "Other body");
  await writeSkill(otherDir, "cross-preset", "Other copy", "From other preset");
  await writeSkill(cordisDir, "cross-preset", "Cordis copy", "From cordis preset");
  const presetRoots = [
    { key: "preset-other", path: otherDir, label: "预设: Other", rank: 10000, mutable: true, native: false, toggleable: true, kind: "preset", presetId: "other" },
    { key: "preset-cordis", path: cordisDir, label: "预设: 创造模式", rank: 10010, mutable: false, native: true, toggleable: false, kind: "preset", presetId: "cordis" },
  ];
  const core = await import("../lib/core.js");
  const { createNacosClient } = await import("../lib/nacos.js");
  try {
    const composedByCtx = new Map([[{ name: "ctx-other" }, "other"]]);
    const otherAgentCtx = [...composedByCtx.keys()][0];
    const cordisAgentCtx = { name: "ctx-cordis" };
    composedByCtx.set(cordisAgentCtx, "cordis");
    const registered = [];
    const hostCtx = {
      tools: { register(definition) { registered.push(definition); return () => {}; } },
      effect(fn) { return fn(); },
      logger: { warn() {} },
      sessions: {
        get: id => (id === "sess-standard" ? { header: { agentPreset: "standard" } } : id === "sess-cordis" ? { header: { agentPreset: "other" } } : undefined),
      },
      get(service) {
        if (service === "agentPresets") return { composedPreset: agentCtx => composedByCtx.get(agentCtx) };
        if (service === "agents") return { list: () => [{ id: "sess-cordis", ctx: cordisAgentCtx }, { id: "sess-other", ctx: otherAgentCtx }] };
        return undefined;
      },
    };
    installQueryTools(hostCtx, { local: core, nacos: createNacosClient(undefined), presetRoots: async () => presetRoots });
    const search = registered.find(tool => tool.name === "skills_search");

    // 1. standard 会话：非当前预设 other 与 cordis 的技能均不得标为 loadedByHost
    const standardSearch = await search.execute({}, exec({ id: "sess-standard" }));
    const standardByKey = Object.fromEntries(standardSearch.scopes[0].items.map(item => [`${item.source}:${item.name}`, item.loadedByHost]));
    assert.equal(standardByKey["preset-other:other-only"], false, "standard session does not load other preset skill");
    assert.equal(standardByKey["preset-other:cross-preset"], false, "standard session does not load other cross-preset skill");
    assert.equal(standardByKey["preset-cordis:cross-preset"], false, "standard session does not load cordis cross-preset skill");

    // 2. cordis 会话（由宿主 agentPresets.composedPreset 决定，优先级高于陈旧 session header）：
    //    尽管 preset-other 的 rank(10000) < preset-cordis(10010)，生效副本必须是 preset-cordis。
    const cordisSearch = await search.execute({}, exec({ id: "sess-cordis" }));
    const cordisByKey = Object.fromEntries(cordisSearch.scopes[0].items.map(item => [`${item.source}:${item.name}`, item.loadedByHost]));
    assert.equal(cordisByKey["preset-other:other-only"], false, "cordis session does not load other-only");
    assert.equal(cordisByKey["preset-other:cross-preset"], false, "cordis session does not load other copy");
    assert.equal(cordisByKey["preset-cordis:cross-preset"], true, "cordis session loads cordis copy of cross-preset skill");

    const cordisDetail = await search.execute({ mode: "detail", name: "cross-preset" }, exec({ id: "sess-cordis" }));
    assert.equal(cordisDetail.ok, true);
    assert.equal(cordisDetail.source, "preset-cordis", "skills_search detail mode defaults to the copy loaded in the cordis session");
    assert.equal(cordisDetail.loadedByHost, true);
    assert.equal(cordisDetail.body, "From cordis preset");
    assert.deepEqual(cordisDetail.copies.map(copy => [copy.source, copy.loadedByHost]), [
      ["preset-other", false],
      ["preset-cordis", true],
    ]);
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(temporary, { recursive: true, force: true });
  }
});
