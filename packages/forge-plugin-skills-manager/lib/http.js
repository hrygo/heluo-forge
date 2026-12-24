import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { catalogUpgradePreview, installationSourceKey } from "./installation-records.js";
import { isExpectedOperationError, operationRejection, PendingOperationError } from "./operation-errors.js";
import { attachProvenance } from "./provenance.js";
import { activeSessionCwds, registeredWorkspacePaths } from "./workspace-scope.js";
const CLIENT_MARKER_HEADER = "x-dsh-skills-manager";
const OPERATION_HEADER = "x-dsh-skills-operation";
const MAX_UPLOAD_BODY_BYTES = 88 << 20;
async function readJsonBody(request, limit = 1 << 20) {
  const text = await request.text();
  if (Buffer.byteLength(text) > limit) {
    const error = new Error("body too large");
    error.statusCode = 413;
    error.code = "error.proto.bodyTooLarge";
    throw error;
  }
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch (caught) {
    if (!(caught instanceof SyntaxError)) throw caught;
    const e = caught;
    const error = new Error(`invalid JSON body: ${e.message}`);
    error.statusCode = 400;
    error.code = "error.proto.invalidJson";
    throw error;
  }
}
function canonicalBody(value) {
  if (Array.isArray(value)) return value.map(canonicalBody);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right, "en")).map(([key, item]) => [key, canonicalBody(item)]));
  return value;
}
function validateMutationRequest(req) {
  const marker = req.headers.get(CLIENT_MARKER_HEADER);
  if (marker !== "1") return { statusCode: 403, code: "error.proto.forbidden", error: "forbidden mutation request" };
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      const originHost = new URL(origin).host;
      const reqHost = req.headers.get("host") || new URL(req.url).host;
      if (originHost !== reqHost) {
        return { statusCode: 403, code: "error.proto.forbidden", error: "forbidden cross-origin mutation request" };
      }
    } catch (error) {
      if (!(error instanceof TypeError && "code" in error && error.code === "ERR_INVALID_URL")) throw error;
      return { statusCode: 403, code: "error.proto.forbidden", error: "forbidden origin" };
    }
  }
  const contentType = String(req.headers.get("content-type") || "").split(";", 1)[0].trim().toLowerCase();
  if (contentType !== "application/json") return { statusCode: 415, code: "error.proto.contentType", error: "content-type must be application/json" };
  return null;
}
function jsonResponse(code, payload, headOnly = false) {
  const body = JSON.stringify(payload);
  return new Response(headOnly ? null : body, {
    status: code,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(body))
    }
  });
}
async function runFetch(task, afterSuccess, headOnly = false) {
  try {
    const r = await task();
    if (r && typeof r === "object" && "ok" in r && r.ok === false) {
      const rejection = operationRejection(r);
      return jsonResponse(400, { ...r, ...rejection, outcome: rejection.code === "error.repo.installState" ? "pending" : "rejected" }, headOnly);
    }
    if (afterSuccess) {
      afterSuccess();
    }
    return jsonResponse(200, { ok: true, data: r }, headOnly);
  } catch (caught) {
    const e = caught;
    const status = Number.isInteger(e && e.statusCode) ? e.statusCode : 500;
    const known = isExpectedOperationError(caught) && e.code?.startsWith("error.");
    if (!known) throw caught;
    return jsonResponse(status, {
      ok: false,
      outcome: e.code === "error.repo.installState" ? "pending" : "rejected",
      ...e && typeof e.code === "string" ? { code: e.code } : {},
      ...e && e.params && typeof e.params === "object" && !Array.isArray(e.params) ? { params: e.params } : {},
      error: String(e && e.message ? e.message : e)
    }, headOnly);
  }
}
function installHttp(ctx, dependencies) {
  const { local, nacos, gitRepos, log, installations: repositories, providers, operations } = dependencies;
  const requireGitRepos = () => {
    if (!gitRepos) throw Object.assign(new Error("\u6280\u80FD\u4ED3\u5E93\u529F\u80FD\u5DF2\u7981\u7528"), { code: "error.repo.disabled", statusCode: 503 });
    return gitRepos;
  };
  const { getEntryLocation, setEntryLocation, state, setSkillEnabled, setSourceEnabled, createCategory, renameCategory, deleteCategory, assignSkillCategory, moveSkillInCategory, setCategoryEnabled, setSkillNote, importSkill, importUploadedSkill, browseDirectories, createSkill, skillDetail, userRoots, setRootPath, addCustomSources, updateCustomSource, removeCustomSource, scanCustomSourceCandidates, projectRoots, projectRootForRecord, resolveWorkspaceTarget, listWorkspaces, workspaceSkills } = local;
  const { afterWrite } = providers;
  const findUserRoot = (key) => userRoots().find((root) => root.key === key);
  operations.bindManager(repositories.managerPath);
  const enqueueMutation = operations.enqueue;
  const requestSignal = (req) => AbortSignal.any([req.signal, operations.signal]);
  const activeRepoRefreshes = /* @__PURE__ */ new Set();
  const API_PREFIX = "/api/forge-skills-manager";
  const projectOptions = (sessionId) => ({ projectCwds: activeSessionCwds(ctx, sessionId ?? void 0) });
  const workspaceTarget = async (body, allowProjectRoot = false) => {
    if (body.workspace === void 0) return null;
    const registered = registeredWorkspacePaths(ctx);
    const resolved = await resolveWorkspaceTarget(body.workspace, registered);
    if (allowProjectRoot && "ok" in resolved && resolved.ok === false && resolved.code === "error.workspace.unregistered") {
      return projectRootForRecord(body.workspace, registered);
    }
    return resolved;
  };
  const workspaceScope = async (body, allowProjectRoot = false) => {
    const target = await workspaceTarget(body, allowProjectRoot);
    if (!target) return null;
    if ("ok" in target && target.ok === false) return target;
    return { projectCwds: target.root.workspaceCwds ?? [] };
  };
  const scopedOptions = (scope, sessionId, presetRoots) => ({
    ...scope ?? projectOptions(sessionId),
    ...presetRoots ? { presetRoots } : {}
  });
  const requestRoot = async (key, cwds, sessionId) => {
    if (cwds) return (await projectRoots(cwds)).find((root) => root.key === key);
    const user = findUserRoot(key);
    if (user) return user;
    const project = (await projectRoots(projectOptions(sessionId).projectCwds)).find((root) => root.key === key);
    if (project) return project;
    const presets = await providers.getPresetRootsCached();
    const hit = presets.find((root) => root.key === key);
    if (hit) return hit;
    if (key.startsWith("preset-")) {
      return (await providers.getPresetRootsOnMiss()).find((root) => root.key === key);
    }
    return void 0;
  };
  const attachSources = async (snapshot) => {
    try {
      const { sources, versions, trashMetadata } = await repositories.installProjections();
      for (const root of snapshot.roots) {
        const realRoot = await realpath(root.path).catch((error) => {
          if (!isExpectedOperationError(error)) throw error;
          return root.path;
        });
        for (const skill of root.skills || []) {
          const key = installationSourceKey(realRoot, skill.name);
          skill.installSource = sources[key] ?? null;
          skill.installedVersion = versions[key] ?? null;
        }
      }
      for (const item of snapshot.trash || []) {
        const extra = trashMetadata[item.id];
        if (!extra) continue;
        if (!item.originType && extra.originType) item.originType = extra.originType;
        if (!item.originLabel && extra.originLabel) item.originLabel = extra.originLabel;
        if (!item.skillVersion && extra.skillVersion) item.skillVersion = extra.skillVersion;
      }
    } catch (caught) {
      const error = caught;
      if (!isExpectedOperationError(caught)) throw caught;
      snapshot.warnings.push({ code: "error.repo.state", error: error.message });
    }
    try {
      await attachProvenance(snapshot);
    } catch (caught) {
      const error = caught;
      if (!isExpectedOperationError(caught)) throw caught;
      snapshot.warnings.push({ code: "error.repo.state", error: error.message });
    }
    return snapshot;
  };
  const stateWithSources = async (req) => {
    const recovery = await recoverSources();
    const presetRoots = await providers.getPresetRootsCached(true);
    const snapshot = await state({
      ...projectOptions(req.headers.get("x-dsh-skills-session")),
      presetRoots,
      registeredWorkspaces: registeredWorkspacePaths(ctx)
    });
    snapshot.warnings.push(...recovery.warnings);
    return attachSources(snapshot);
  };
  const recoverSources = async () => {
    try {
      return await enqueueMutation(() => repositories.recoverLocal());
    } catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      return { warnings: [{ code: "error.repo.state", error: error.message }] };
    }
  };
  const handlePost = async (req, action, options) => {
    const mutationError = validateMutationRequest(req);
    if (mutationError) {
      return jsonResponse(mutationError.statusCode, { ok: false, outcome: "rejected", code: mutationError.code, error: mutationError.error });
    }
    let body;
    try {
      body = await readJsonBody(req, options?.maxBytes);
    } catch (caught) {
      if (!isExpectedOperationError(caught)) throw caught;
      const e = caught;
      return jsonResponse(Number.isInteger(e && e.statusCode) ? e.statusCode : 400, {
        ok: false,
        outcome: "rejected",
        code: e && typeof e.code === "string" ? e.code : "error.proto.invalidJson",
        error: String(e && e.message ? e.message : e)
      });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse(400, { ok: false, outcome: "rejected", code: "error.proto.invalidParams", error: "\u8BF7\u6C42\u53C2\u6570\u5FC5\u987B\u662F\u5BF9\u8C61" });
    }
    const execute = async () => {
      if (options?.queued === false && operations.signal.aborted) {
        const isRepoRoute = new URL(req.url).pathname.startsWith(`${API_PREFIX}/repos`);
        throw Object.assign(new Error("\u6280\u80FD\u7BA1\u7406\u5668\u5DF2\u5173\u95ED"), { code: isRepoRoute ? "error.repo.cancelled" : "error.nacos.cancelled", statusCode: 499 });
      }
      const scope = await workspaceScope(body, options?.workspaceCheck === "copy");
      if (scope && "ok" in scope && scope.ok === false) return scope;
      const result = await action(body, scope, req);
      if (!(result && typeof result === "object" && "ok" in result && result.ok === false)) {
        options?.afterSuccess?.(body);
      }
      return result;
    };
    const task = async () => {
      try {
        return await (options?.queued !== false ? enqueueMutation(execute, req.signal) : execute());
      } catch (error) {
        if (error instanceof PendingOperationError && new URL(req.url).pathname === `${API_PREFIX}/sidebar-entry`) {
          throw new PendingOperationError(error.message, async () => {
            const outcome = await error.inspect();
            if (outcome?.state !== "succeeded") return outcome;
            const location = outcome.result;
            return { state: "succeeded", result: { ok: true, location, enabled: location !== "settings" } };
          });
        }
        throw error;
      }
    };
    const operationId = req.headers.get(OPERATION_HEADER);
    return runFetch(() => {
      if (operationId === null || options?.mutation === false) return task();
      const target = createHash("sha256").update(JSON.stringify([new URL(req.url).pathname, req.headers.get("x-dsh-skills-session"), canonicalBody(body)])).digest("hex");
      return operations.runMutation(operationId, target, task, options?.inspect ? () => options.inspect(body) : void 0);
    });
  };
  const routes = [
    {
      path: `${API_PREFIX}/state`,
      methods: ["GET", "HEAD"],
      fetch: (req) => runFetch(() => stateWithSources(req), void 0, req.method === "HEAD")
    },
    {
      path: `${API_PREFIX}/operation-status`,
      methods: ["GET", "HEAD"],
      fetch: (req) => runFetch(() => operations.mutationStatus(new URL(req.url).searchParams.get("operationId")), void 0, req.method === "HEAD")
    },
    {
      path: `${API_PREFIX}/sidebar-entry`,
      methods: ["GET", "HEAD", "POST"],
      fetch: (req) => {
        if (req.method === "GET" || req.method === "HEAD") {
          return runFetch(async () => {
            const location = await getEntryLocation();
            return { ok: true, location, enabled: location !== "settings" };
          }, void 0, req.method === "HEAD");
        }
        return handlePost(req, async (b) => {
          if (!b) {
            throw Object.assign(new Error("\u8BF7\u6C42\u4F53\u4E0D\u80FD\u4E3A\u7A7A"), { statusCode: 400, code: "error.proto.invalidParams" });
          }
          if (typeof b.location === "string") {
            if (b.location !== "both" && b.location !== "sidebar" && b.location !== "settings") {
              throw Object.assign(new Error("location \u5FC5\u987B\u662F both\u3001sidebar \u6216 settings"), { statusCode: 400, code: "error.proto.invalidParams" });
            }
            const location = await setEntryLocation(b.location);
            return { ok: true, location, enabled: location !== "settings" };
          }
          if (typeof b.enabled === "boolean") {
            const location = await setEntryLocation(b.enabled ? "both" : "settings");
            return { ok: true, location, enabled: location !== "settings" };
          }
          throw Object.assign(new Error("\u7F3A\u5C11\u5408\u6CD5\u7684 location \u6216 enabled \u53C2\u6570"), { statusCode: 400, code: "error.proto.invalidParams" });
        });
      }
    },
    {
      path: `${API_PREFIX}/workspaces`,
      methods: ["GET", "HEAD"],
      fetch: (req) => runFetch(async () => ({ items: await listWorkspaces(registeredWorkspacePaths(ctx) ?? []) }), void 0, req.method === "HEAD")
    },
    {
      path: `${API_PREFIX}/nacos/list`,
      methods: ["GET"],
      fetch: (req) => runFetch(async () => {
        const query = new URL(req.url).searchParams;
        const refresh = query.get("refresh");
        if ([...query.keys()].some((k) => !["q", "page", "refresh"].includes(k) || query.getAll(k).length !== 1) || query.has("refresh") && refresh !== "1") {
          throw Object.assign(new Error("\u641C\u7D22\u6761\u4EF6\u65E0\u6548"), { code: "error.nacos.query", statusCode: 400 });
        }
        const page = await nacos.list(query.get("q") ?? "", query.has("page") ? Number(query.get("page")) : 1, requestSignal(req), { refresh: refresh === "1" });
        if (!page.items.length) return page;
        const targets = page.items.map((item) => ({
          id: nacos.identity({ skillName: item.name, version: item.version }),
          seriesId: nacos.seriesIdentity(item.name),
          name: item.name,
          version: item.version
        }));
        const installed = await repositories.catalogInstallations(targets);
        return { ...page, items: page.items.map((item, index) => ({ ...item, installations: installed[targets[index].id] || [] })) };
      })
    },
    {
      path: `${API_PREFIX}/nacos/detail`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const detail = await nacos.detail(b, requestSignal(req));
        const target = {
          id: nacos.identity(b),
          seriesId: nacos.seriesIdentity(detail.name),
          name: detail.name,
          version: detail.version
        };
        const installed = await repositories.catalogInstallations([target]);
        return { ...detail, installations: installed[target.id] || [] };
      }, { queued: false, mutation: false })
    },
    {
      path: `${API_PREFIX}/nacos/diff`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        if (b.root !== void 0 && b.root !== "dsh") {
          throw Object.assign(new Error("\u4F01\u4E1A\u6280\u80FD\u53EA\u80FD\u5347\u7EA7 DSH \u5168\u5C40\u6216\u5DF2\u767B\u8BB0\u9879\u76EE\u526F\u672C"), { code: "error.nacos.query", statusCode: 400 });
        }
        const targetId = nacos.identity(b);
        const seriesId = nacos.seriesIdentity(b.skillName);
        const skillName = String(b.skillName);
        const version = String(b.version);
        const localPreview = await repositories.prepareCatalogUpgradePreview({
          seriesId,
          targetId,
          targetVersion: version,
          name: skillName,
          root: "dsh",
          ...b.workspace === void 0 ? {} : { workspace: b.workspace }
        });
        const remotePkg = await nacos.previewPackage(b, requestSignal(req));
        return catalogUpgradePreview(localPreview, remotePkg, seriesId);
      }, { queued: false, mutation: false, workspaceCheck: "copy" })
    },
    {
      path: `${API_PREFIX}/nacos/install-status`,
      methods: ["GET", "HEAD"],
      fetch: (req) => runFetch(() => operations.status(new URL(req.url).searchParams.get("operationId")), void 0, req.method === "HEAD")
    },
    {
      path: `${API_PREFIX}/nacos/install`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        if (b.root !== void 0 && b.root !== "dsh") throw Object.assign(new Error("\u4F01\u4E1A\u6280\u80FD\u53EA\u80FD\u4E0B\u8F7D\u5230 DSH \u5168\u5C40\u6216\u5DF2\u767B\u8BB0\u9879\u76EE"), { code: "error.nacos.query", statusCode: 400 });
        if (b.enableAfterInstall !== void 0 && typeof b.enableAfterInstall !== "boolean") {
          throw Object.assign(new Error("enableAfterInstall \u5FC5\u987B\u662F\u5E03\u5C14\u503C"), { code: "error.nacos.query", statusCode: 400 });
        }
        const enableAfterInstall = b.enableAfterInstall === true;
        const target = await workspaceTarget(b);
        if (target && "ok" in target && target.ok === false) return target;
        let catalogId;
        const signal = requestSignal(req);
        return operations.run(b.operationId, JSON.stringify([b.skillName, b.version, target?.root?.projectRoot ?? "user"]), async () => {
          const pack = await nacos.load(b, signal);
          catalogId = pack.id;
          return enqueueMutation(async () => {
            if (signal.aborted) throw Object.assign(new Error("\u4E0B\u8F7D\u5DF2\u53D6\u6D88"), { code: "error.nacos.cancelled", statusCode: 499 });
            if (target) {
              const current = await workspaceTarget(b);
              if (current && "ok" in current && current.ok === false) throw Object.assign(new Error(current.error), { code: current.code, statusCode: 400 });
              if (!current || current.root.projectRoot !== target.root.projectRoot) {
                throw Object.assign(new Error("\u9879\u76EE\u6839\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u65B0\u9009\u62E9\u4E0B\u8F7D\u4F4D\u7F6E"), { code: "error.workspace.unregistered", statusCode: 400 });
              }
            }
            const receipt = await repositories.installCatalog(pack.id, pack.pack, {
              root: "dsh",
              ...b.workspace === void 0 ? {} : { workspace: b.workspace },
              disabledOnInstall: !enableAfterInstall,
              seriesId: pack.seriesId,
              installedVersion: pack.version,
              namespaceId: pack.namespaceId,
              signal
            });
            return { ...receipt, enabled: enableAfterInstall };
          }, signal);
        }, async () => catalogId ? repositories.catalogReceipt(catalogId, { root: "dsh", workspace: b.workspace }) : void 0);
      }, { queued: false, mutation: false, afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/nacos/upgrade`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        if (b.root !== void 0 && b.root !== "dsh") {
          throw Object.assign(new Error("\u4F01\u4E1A\u6280\u80FD\u53EA\u80FD\u5347\u7EA7 DSH \u5168\u5C40\u6216\u5DF2\u767B\u8BB0\u9879\u76EE\u526F\u672C"), { code: "error.nacos.query", statusCode: 400 });
        }
        if (typeof b.token !== "string" || !/^[a-f0-9]{64}$/.test(b.token)) {
          throw Object.assign(new Error("\u7F3A\u5C11\u6709\u6548\u7684\u53D8\u66F4\u9884\u89C8\u51ED\u8BC1\uFF0C\u8BF7\u5148\u67E5\u770B\u53D8\u66F4\u540E\u518D\u5347\u7EA7"), { code: "error.nacos.query", statusCode: 400 });
        }
        if (b.remoteDigest !== void 0 && (typeof b.remoteDigest !== "string" || !/^[a-f0-9]{64}$/.test(b.remoteDigest))) {
          throw Object.assign(new Error("remoteDigest \u683C\u5F0F\u65E0\u6548"), { code: "error.nacos.query", statusCode: 400 });
        }
        if (b.confirmOverwriteModified !== void 0 && typeof b.confirmOverwriteModified !== "boolean") {
          throw Object.assign(new Error("confirmOverwriteModified \u5FC5\u987B\u662F\u5E03\u5C14\u503C"), { code: "error.nacos.query", statusCode: 400 });
        }
        if (b.keepEnabled !== void 0 && typeof b.keepEnabled !== "boolean") {
          throw Object.assign(new Error("keepEnabled \u5FC5\u987B\u662F\u5E03\u5C14\u503C"), { code: "error.nacos.query", statusCode: 400 });
        }
        const targetId = nacos.identity(b);
        const seriesId = nacos.seriesIdentity(b.skillName);
        const skillName = String(b.skillName);
        const version = String(b.version);
        const target = await workspaceTarget(b, true);
        if (target && "ok" in target && target.ok === false) return target;
        let catalogId;
        let originalDigest;
        const signal = requestSignal(req);
        return operations.run(
          b.operationId,
          JSON.stringify([skillName, version, target?.root?.projectRoot ?? "user"]),
          async () => {
            const preflight = await repositories.preflightCatalogUpgrade({
              seriesId,
              targetId,
              targetVersion: version,
              name: skillName,
              root: "dsh",
              ...b.workspace === void 0 ? {} : { workspace: b.workspace },
              token: b.token,
              ...b.remoteDigest === void 0 ? {} : { remoteDigest: b.remoteDigest },
              confirmOverwriteModified: b.confirmOverwriteModified === true
            });
            originalDigest = preflight.currentDigest;
            const pack = await nacos.load(b, signal);
            catalogId = pack.id;
            return enqueueMutation(async () => {
              if (signal.aborted) throw Object.assign(new Error("\u5347\u7EA7\u5DF2\u53D6\u6D88"), { code: "error.nacos.cancelled", statusCode: 499 });
              if (target) {
                const current = await workspaceTarget(b, true);
                if (current && "ok" in current && current.ok === false) throw Object.assign(new Error(current.error), { code: current.code, statusCode: 400 });
                if (!current || current.root.projectRoot !== target.root.projectRoot) {
                  throw Object.assign(new Error("\u9879\u76EE\u6839\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u65B0\u9009\u62E9\u5347\u7EA7\u4F4D\u7F6E"), { code: "error.workspace.unregistered", statusCode: 400 });
                }
              }
              return repositories.upgradeCatalog({
                id: pack.id,
                seriesId: pack.seriesId,
                installedVersion: pack.version,
                namespaceId: pack.namespaceId,
                name: pack.detail.name,
                files: pack.files,
                remoteDigest: pack.detail.digest,
                token: b.token,
                root: "dsh",
                ...b.workspace === void 0 ? {} : { workspace: b.workspace },
                confirmOverwriteModified: b.confirmOverwriteModified === true,
                keepEnabled: b.keepEnabled === true,
                signal
              });
            }, signal);
          },
          // 结果待确认时只读核对：已提交给出回执；能证明升级没有发生则明确拒绝，同一目标的升级不会被一直挡住。
          async () => catalogId ? repositories.catalogUpgradeOutcome(catalogId, {
            seriesId,
            root: "dsh",
            workspace: b.workspace,
            ...originalDigest ? { expectedOriginalDigest: originalDigest } : {}
          }) : void 0
        );
      }, { queued: false, mutation: false, workspaceCheck: "copy", afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/repos`,
      methods: ["GET", "HEAD"],
      fetch: (req) => runFetch(async () => {
        const git = requireGitRepos();
        const config = git.configSummary();
        const listing = await repositories.listRepositories();
        return { ...config, repositories: listing.repositories, warnings: listing.warnings };
      }, void 0, req.method === "HEAD")
    },
    {
      path: `${API_PREFIX}/repos/add`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const git = requireGitRepos();
        git.assertReady();
        if (b.url !== void 0 && typeof b.url !== "string") throw Object.assign(new Error("\u4ED3\u5E93\u5730\u5740\u5FC5\u987B\u662F\u5B57\u7B26\u4E32"), { code: "error.repo.url", statusCode: 400 });
        if (b.ref !== void 0 && typeof b.ref !== "string") throw Object.assign(new Error("\u5206\u652F\u6216\u6807\u7B7E\u5FC5\u987B\u662F\u5B57\u7B26\u4E32"), { code: "error.repo.ref", statusCode: 400 });
        if (b.subdirectory !== void 0 && typeof b.subdirectory !== "string") throw Object.assign(new Error("\u5B50\u76EE\u5F55\u8DEF\u5F84\u5FC5\u987B\u662F\u5B57\u7B26\u4E32"), { code: "error.repo.subdir", statusCode: 400 });
        const admitted = git.parseAndAdmit({ url: b.url, ref: b.ref, subdirectory: b.subdirectory });
        const signal = requestSignal(req);
        await git.probe(admitted.cloneUrl, signal);
        return enqueueMutation(() => repositories.addRepository(admitted.source, admitted.id), signal);
      }, { queued: false })
    },
    {
      path: `${API_PREFIX}/repos/refresh`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const git = requireGitRepos();
        git.assertReady();
        const id = typeof b.id === "string" ? b.id : "";
        if (id && activeRepoRefreshes.has(id)) {
          throw Object.assign(new Error("\u8BE5\u4ED3\u5E93\u6B63\u5728\u5237\u65B0\u4E2D\uFF0C\u8BF7\u7A0D\u5019"), { code: "error.repo.busy", statusCode: 409 });
        }
        const signal = requestSignal(req);
        if (id) activeRepoRefreshes.add(id);
        try {
          const { repo, version } = await enqueueMutation(() => repositories.beginRepositoryRefresh(id), signal);
          try {
            const scanned = await git.fetchAndScan(repo, signal);
            try {
              return await enqueueMutation(
                () => repositories.commitRepositoryRefresh(id, version, {
                  ok: true,
                  commit: scanned.commit,
                  skills: scanned.skills,
                  commitStage: () => git.commitStage(id, scanned.commit, scanned.stageDir),
                  discardStage: () => git.discardStage(scanned.stageDir)
                }),
                signal
              );
            } catch (caught) {
              await git.discardStage(scanned.stageDir);
              throw caught;
            }
          } catch (caught) {
            const err = caught;
            if (!isExpectedOperationError(caught) || !err.code?.startsWith("error.")) throw caught;
            if (err.code === "error.repo.cancelled" || signal.aborted) throw caught;
            return enqueueMutation(
              () => repositories.commitRepositoryRefresh(id, version, {
                ok: false,
                error: { code: err.code, error: String(err.message || err) }
              }),
              operations.signal
            );
          }
        } finally {
          if (id) activeRepoRefreshes.delete(id);
        }
      }, { queued: false, mutation: false })
    },
    {
      path: `${API_PREFIX}/repos/remove`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect;
        return handlePost(req, async (b) => {
          const git = requireGitRepos();
          git.configSummary();
          const id = typeof b.id === "string" ? b.id : "";
          inspect = await repositories.prepareRepositoryRemoveInspection(id);
          const removed = await repositories.removeRepository(id);
          await git.removeCache(id);
          return removed;
        }, { inspect: async () => inspect?.() });
      }
    },
    {
      path: `${API_PREFIX}/repos/detail`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const git = requireGitRepos();
        git.configSummary();
        const id = typeof b.id === "string" ? b.id : "";
        const skillPath = typeof b.path === "string" ? b.path : "";
        return repositories.repositoryDetail(id, skillPath);
      }, { queued: false, mutation: false })
    },
    {
      path: `${API_PREFIX}/repos/install-status`,
      methods: ["GET", "HEAD"],
      fetch: (req) => runFetch(() => operations.status(new URL(req.url).searchParams.get("operationId")), void 0, req.method === "HEAD")
    },
    {
      path: `${API_PREFIX}/repos/install`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const git = requireGitRepos();
        git.assertReady();
        if (b.root !== void 0 && b.root !== "dsh") {
          throw Object.assign(new Error("\u6280\u80FD\u4ED3\u5E93\u53EA\u80FD\u5B89\u88C5\u5230 DSH \u5168\u5C40\u6216\u5DF2\u767B\u8BB0\u9879\u76EE"), { code: "error.repo.invalid", statusCode: 400 });
        }
        if (b.enableAfterInstall !== void 0 && typeof b.enableAfterInstall !== "boolean") {
          throw Object.assign(new Error("enableAfterInstall \u5FC5\u987B\u662F\u5E03\u5C14\u503C"), { code: "error.repo.invalid", statusCode: 400 });
        }
        const enableAfterInstall = b.enableAfterInstall === true;
        const id = typeof b.id === "string" ? b.id : "";
        const skillPath = typeof b.path === "string" ? b.path : "";
        const target = await workspaceTarget(b);
        if (target && "ok" in target && target.ok === false) return target;
        const signal = requestSignal(req);
        return operations.run(
          b.operationId,
          JSON.stringify(["git", id, skillPath, target?.root?.projectRoot ?? "user"]),
          async () => {
            const snapshot = await repositories.repositorySnapshotForInstall(id, skillPath);
            if (signal.aborted) throw Object.assign(new Error("\u5B89\u88C5\u5DF2\u53D6\u6D88"), { code: "error.repo.cancelled", statusCode: 499 });
            const cached = await git.readCachedSkill(snapshot.repo, snapshot.skill, skillPath);
            return enqueueMutation(async () => {
              if (signal.aborted) throw Object.assign(new Error("\u5B89\u88C5\u5DF2\u53D6\u6D88"), { code: "error.repo.cancelled", statusCode: 499 });
              if (target) {
                const current = await workspaceTarget(b);
                if (current && "ok" in current && current.ok === false) throw Object.assign(new Error(current.error), { code: current.code, statusCode: 400 });
                if (!current || current.root.projectRoot !== target.root.projectRoot) {
                  throw Object.assign(new Error("\u9879\u76EE\u6839\u5DF2\u53D8\u5316\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u65B0\u9009\u62E9\u5B89\u88C5\u4F4D\u7F6E"), { code: "error.workspace.unregistered", statusCode: 400 });
                }
              }
              const receipt = await repositories.installRepositorySkill(id, skillPath, { entries: cached.entries }, {
                root: "dsh",
                ...b.workspace === void 0 ? {} : { workspace: b.workspace },
                disabledOnInstall: !enableAfterInstall,
                signal
              });
              return { ...receipt, enabled: enableAfterInstall };
            }, signal);
          },
          async () => repositories.repositoryReceipt(id, skillPath, { root: "dsh", ...b.workspace === void 0 ? {} : { workspace: b.workspace } })
        );
      }, { queued: false, mutation: false, afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/repos/clear-pending`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect;
        return handlePost(req, async (b) => {
          const git = requireGitRepos();
          git.configSummary();
          const input = {
            id: typeof b.id === "string" ? b.id : "",
            path: typeof b.path === "string" ? b.path : "",
            root: b.root,
            ...b.workspace === void 0 ? {} : { workspace: b.workspace }
          };
          inspect = await repositories.prepareClearPendingInspection(input);
          return repositories.clearPendingRepositoryInstall(input);
        }, { workspaceCheck: "copy", afterSuccess: afterWrite, inspect: async () => inspect?.() });
      }
    },
    {
      path: `${API_PREFIX}/repos/preview`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const git = requireGitRepos();
        git.configSummary();
        return repositories.previewRepositoryUpdate({
          id: typeof b.id === "string" ? b.id : "",
          path: typeof b.path === "string" ? b.path : "",
          root: b.root,
          ...b.workspace === void 0 ? {} : { workspace: b.workspace },
          rollback: b.rollback === true
        });
      }, { queued: false, mutation: false, workspaceCheck: "copy" })
    },
    {
      path: `${API_PREFIX}/repos/update`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect;
        return handlePost(req, async (b) => {
          const git = requireGitRepos();
          git.assertReady();
          const input = {
            id: typeof b.id === "string" ? b.id : "",
            path: typeof b.path === "string" ? b.path : "",
            root: b.root,
            ...b.workspace === void 0 ? {} : { workspace: b.workspace },
            rollback: false,
            token: b.token,
            overwrite: b.overwrite === true
          };
          inspect = await repositories.prepareRepositoryReplaceInspection(input);
          return repositories.replaceRepositoryInstall(
            input,
            (repo, skill, skillPath) => git.readCachedSkill(repo, skill, skillPath).then((res) => res.raw)
          );
        }, { workspaceCheck: "copy", afterSuccess: afterWrite, inspect: async () => inspect?.() });
      }
    },
    {
      path: `${API_PREFIX}/repos/rollback`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect;
        return handlePost(req, async (b) => {
          const git = requireGitRepos();
          git.configSummary();
          const input = {
            id: typeof b.id === "string" ? b.id : "",
            path: typeof b.path === "string" ? b.path : "",
            root: b.root,
            ...b.workspace === void 0 ? {} : { workspace: b.workspace },
            rollback: true,
            token: b.token,
            overwrite: b.overwrite === true
          };
          inspect = await repositories.prepareRepositoryReplaceInspection(input);
          return repositories.replaceRepositoryInstall(
            input,
            async () => {
              throw new Error("unexpected cache read during rollback");
            }
          );
        }, { workspaceCheck: "copy", afterSuccess: afterWrite, inspect: async () => inspect?.() });
      }
    },
    {
      path: `${API_PREFIX}/repos/uninstall`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect;
        return handlePost(req, async (b) => {
          const git = requireGitRepos();
          git.configSummary();
          const input = {
            id: typeof b.id === "string" ? b.id : "",
            path: typeof b.path === "string" ? b.path : "",
            root: b.root,
            ...b.workspace === void 0 ? {} : { workspace: b.workspace }
          };
          inspect = await repositories.prepareRepositoryUninstallInspection(input);
          return repositories.uninstallRepositorySkill(input);
        }, { workspaceCheck: "copy", afterSuccess: afterWrite, inspect: async () => inspect?.() });
      }
    },
    {
      path: `${API_PREFIX}/browse`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => browseDirectories(b.path), { queued: false, mutation: false })
    },
    {
      path: `${API_PREFIX}/workspace-skills`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const recovery = await recoverSources();
        const snapshot = await workspaceSkills(b.workspace, registeredWorkspacePaths(ctx));
        if ("roots" in snapshot) snapshot.warnings.push(...recovery.warnings);
        return "roots" in snapshot ? attachSources(snapshot) : snapshot;
      }, { queued: false, mutation: false })
    },
    {
      path: `${API_PREFIX}/enable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => setSkillEnabled(await requestRoot(String(b.root || "dsh"), scope?.projectCwds, req.headers.get("x-dsh-skills-session")), String(b.name || ""), true, log), { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/disable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => setSkillEnabled(await requestRoot(String(b.root || "dsh"), scope?.projectCwds, req.headers.get("x-dsh-skills-session")), String(b.name || ""), false, log), { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/source-enable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => {
        const presetRoots = await providers.getPresetRootsCached();
        return setSourceEnabled(String(b.root || ""), true, log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), presetRoots));
      }, { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/source-disable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => {
        const presetRoots = await providers.getPresetRootsCached();
        return setSourceEnabled(String(b.root || ""), false, log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), presetRoots));
      }, { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/root-path`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => setRootPath(String(b.key || ""), b.path === void 0 ? null : b.path), { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/custom-source-add`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => addCustomSources(Array.isArray(b.sources) ? b.sources : b), { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/custom-source-update`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => updateCustomSource(String(b.id || ""), b), { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/custom-source-remove`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => removeCustomSource(String(b.id || "")), { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/custom-source-scan`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => scanCustomSourceCandidates(b.path), { queued: false, mutation: false })
    },
    {
      path: `${API_PREFIX}/category-create`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => createCategory(String(b.root || ""), String(b.name || ""), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())))
    },
    {
      path: `${API_PREFIX}/category-rename`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => renameCategory(String(b.root || ""), String(b.id || ""), String(b.name || ""), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())))
    },
    {
      path: `${API_PREFIX}/category-delete`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => deleteCategory(String(b.root || ""), String(b.id || ""), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())))
    },
    {
      path: `${API_PREFIX}/category-assign`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => assignSkillCategory(String(b.root || ""), String(b.name || ""), String(b.category || ""), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())))
    },
    {
      path: `${API_PREFIX}/category-move`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => moveSkillInCategory(String(b.root || ""), String(b.name || ""), String(b.category || ""), b.targetName ? String(b.targetName) : void 0, b.position === void 0 ? "before" : String(b.position), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())))
    },
    {
      path: `${API_PREFIX}/category-enable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => setCategoryEnabled(String(b.root || ""), String(b.category || ""), true, log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())), { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/category-disable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => setCategoryEnabled(String(b.root || ""), String(b.category || ""), false, log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())), { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/skill-note`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => setSkillNote(String(b.root || ""), String(b.name || ""), String(b.note || ""), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())), { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/delete`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect;
        return handlePost(req, async (b, scope) => {
          const target = await workspaceTarget(b);
          if (target && "ok" in target && target.ok === false) return target;
          const root = target ? target.root : await requestRoot(String(b.root || "dsh"), scope?.projectCwds, req.headers.get("x-dsh-skills-session"));
          inspect = await repositories.prepareTrashInspection(root, String(b.name || ""));
          return repositories.trashSkill(root, String(b.name || ""));
        }, { afterSuccess: afterWrite, inspect: async () => inspect?.() });
      }
    },
    {
      path: `${API_PREFIX}/trash-restore`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect;
        return handlePost(req, async (b, scope) => {
          const id = String(b.id || "");
          inspect = await repositories.prepareRestoreInspection(id);
          return repositories.restoreTrash(id, { ...scope ?? {}, registeredWorkspaces: registeredWorkspacePaths(ctx) });
        }, { afterSuccess: afterWrite, inspect: async () => inspect?.() });
      }
    },
    {
      path: `${API_PREFIX}/trash-delete`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect;
        return handlePost(req, async (b) => {
          const id = String(b.id || "");
          inspect = await repositories.prepareDeleteInspection(id);
          return repositories.permanentlyDeleteTrash(id);
        }, { inspect: async () => inspect?.() });
      }
    },
    {
      path: `${API_PREFIX}/detail`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => {
        const presetRoots = await providers.getPresetRootsCached();
        return skillDetail(String(b.root || "dsh"), String(b.name || ""), {
          ...scope ? { ...scope, workspaceBound: true } : projectOptions(req.headers.get("x-dsh-skills-session")),
          presetRoots
        });
      }, { queued: false, mutation: false })
    },
    {
      path: `${API_PREFIX}/create`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const target = await workspaceTarget(b);
        if (target && "ok" in target && target.ok === false) return target;
        return createSkill(
          { name: b.name, description: b.description, body: b.body },
          log,
          { root: target ? target.root : await requestRoot(String(b.root || "dsh"), void 0, req.headers.get("x-dsh-skills-session")) }
        );
      }, { afterSuccess: afterWrite })
    },
    {
      path: `${API_PREFIX}/import`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const target = await workspaceTarget(b);
        if (target && "ok" in target && target.ok === false) return target;
        const root = target ? target.root : await requestRoot(String(b.root || "dsh"), void 0, req.headers.get("x-dsh-skills-session"));
        return importSkill(String(b.source || ""), log, {
          conflict: b.conflict === "overwrite" ? "overwrite" : "skip",
          dryRun: b.dryRun === true,
          root
        });
      }, { afterSuccess: (b) => {
        if (b.dryRun !== true) afterWrite();
      } })
    },
    {
      path: `${API_PREFIX}/upload`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const target = await workspaceTarget(b);
        if (target && "ok" in target && target.ok === false) return target;
        const root = target ? target.root : await requestRoot(String(b.root || "dsh"), void 0, req.headers.get("x-dsh-skills-session"));
        return importUploadedSkill({ name: b.name, entries: b.entries, zip: b.zip }, log, {
          conflict: b.conflict === "overwrite" ? "overwrite" : "skip",
          root
        });
      }, { afterSuccess: afterWrite, maxBytes: MAX_UPLOAD_BODY_BYTES })
    }
  ];
  ctx.effect(() => {
    if (ctx.connection?.fetch?.register) {
      const disposers = [];
      const release = () => {
        const drained = operations.dispose();
        for (const dispose of disposers.splice(0).reverse()) {
          try {
            dispose();
          } catch (error) {
            ctx.logger.warn(`skills-manager route disposal failed: ${error instanceof Error ? error.name : "unknown"}`);
          }
        }
        return drained;
      };
      try {
        for (const route of routes) disposers.push(ctx.connection.fetch.register({
          path: route.path,
          methods: route.methods,
          requestBody: route.requestBody ?? "buffered",
          fetch: route.fetch
        }));
      } catch (error) {
        release();
        throw error;
      }
      return release;
    }
    ctx.logger?.warn?.("Skills Manager routes require authenticated connection.fetch");
    return () => operations.dispose();
  }, "skills-manager: API routes");
}
export {
  installHttp
};
