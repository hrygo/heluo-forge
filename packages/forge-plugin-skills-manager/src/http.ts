import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import type { createGitRepoClient } from "./git-repos.js";
import type { HostContext } from "./host-types.js";
import { catalogUpgradePreview,installationSourceKey } from "./installation-records.js";
import type { createInstallationManager } from "./installations.js";
import type { createNacosClient } from "./nacos.js";
import type { MutationInspection,createInstallOperations } from "./install-operations.js";
import type { HttpLocalPort } from "./local-ports.js";
import { isExpectedOperationError,operationRejection,PendingOperationError } from "./operation-errors.js";
import { attachProvenance } from "./provenance.js";
import type { CodedError,CreateInput,Diagnostic,Log,NacosUpgradeDiffResult,OperationError,RootView,SkillRoot,UploadInput } from "./types.js";
import { activeSessionCwds,registeredWorkspacePaths } from './workspace-scope.js';
const CLIENT_MARKER_HEADER = "x-dsh-skills-manager";
const OPERATION_HEADER = "x-dsh-skills-operation";

const MAX_UPLOAD_BODY_BYTES = 88 << 20;

async function readJsonBody(request: Request, limit = 1 << 20): Promise<RequestBody> {
  const text = await request.text();
  if (Buffer.byteLength(text) > limit) {
    const error: CodedError = new Error("body too large");
    error.statusCode = 413;
    error.code = "error.proto.bodyTooLarge";
    throw error;
  }
  if (!text.trim()) return {} as RequestBody;
  try {
    return JSON.parse(text);
  } catch (caught) {
    if (!(caught instanceof SyntaxError)) throw caught;
    const e = caught as CodedError;
    const error: CodedError = new Error(`invalid JSON body: ${e.message}`);
    error.statusCode = 400;
    error.code = "error.proto.invalidJson";
    throw error;
  }
}

function canonicalBody(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalBody);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right, "en")).map(([key, item]) => [key, canonicalBody(item)]));
  return value;
}

function validateMutationRequest(req: Request) {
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

function jsonResponse(code: number, payload: unknown, headOnly = false): Response {
  const body = JSON.stringify(payload);
  return new Response(headOnly ? null : body, {
    status: code,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(body)),
    },
  });
}

async function runFetch(task: () => unknown, afterSuccess?: () => void, headOnly = false): Promise<Response> {
  try {
    const r = await task();
    if (r && typeof r === "object" && "ok" in r && (r as any).ok === false) {
      const rejection = operationRejection(r);
      return jsonResponse(400, { ...r, ...rejection, outcome: rejection.code === "error.repo.installState" ? "pending" : "rejected" }, headOnly);
    }
    if (afterSuccess) {
      afterSuccess();
    }
    return jsonResponse(200, { ok: true, data: r }, headOnly);
  } catch (caught) {
    const e = caught as CodedError;
    const status = Number.isInteger(e && e.statusCode) ? e.statusCode! : 500;
    const known = isExpectedOperationError(caught) && e.code?.startsWith('error.');
    if (!known) throw caught;
    return jsonResponse(status, {
      ok: false,
      outcome: e.code === "error.repo.installState" ? "pending" : "rejected",
      ...(e && typeof e.code === "string" ? { code: e.code } : {}),
      ...(e && e.params && typeof e.params === "object" && !Array.isArray(e.params) ? { params: e.params } : {}),
      error: String(e && e.message ? e.message : e),
    }, headOnly);
  }
}
type RequestBody = { skillName?: unknown; version?: unknown; operationId?: unknown; url?: unknown; ref?: unknown; subdirectory?: unknown; rollback?: unknown; token?: unknown; remoteDigest?: unknown; overwrite?: unknown; confirmOverwriteModified?: unknown; keepEnabled?: unknown; enableAfterInstall?: unknown } & CreateInput & UploadInput & {root?: string; source?: string; conflict?: string; dryRun?: boolean; workspace?: string; enabled?: boolean; location?: string; category?: string; targetName?: string; position?: "before" | "after"; path?: string; key?: string; id?: string; label?: unknown; group?: unknown; sources?: unknown[]; note?: string};
export function installHttp(ctx: HostContext, dependencies: {
 local: HttpLocalPort; nacos: ReturnType<typeof createNacosClient>; gitRepos?: ReturnType<typeof createGitRepoClient>; log: Log;
 operations: ReturnType<typeof createInstallOperations>;
 installations: ReturnType<typeof createInstallationManager>;
 providers: ReturnType<typeof import('./providers.js').installProviders>;
}) {
const { local, nacos, gitRepos, log, installations: repositories, providers, operations } = dependencies;
const requireGitRepos = () => {
  if (!gitRepos) throw Object.assign(new Error("技能仓库功能已禁用"), { code: "error.repo.disabled", statusCode: 503 });
  return gitRepos;
};
const { getEntryLocation, setEntryLocation, state, setSkillEnabled, setSourceEnabled, createCategory, renameCategory, deleteCategory, assignSkillCategory, moveSkillInCategory, setCategoryEnabled, setSkillNote, importSkill, importUploadedSkill, browseDirectories, createSkill, skillDetail, userRoots, setRootPath, addCustomSources, updateCustomSource, removeCustomSource, scanCustomSourceCandidates, projectRoots, projectRootForRecord, resolveWorkspaceTarget, listWorkspaces, workspaceSkills } = local;
const { afterWrite } = providers;
const findUserRoot = (key: string) => userRoots().find(root => root.key === key);
operations.bindManager(repositories.managerPath);
const enqueueMutation = operations.enqueue;
const requestSignal = (req: Request) => AbortSignal.any([req.signal, operations.signal]);
const activeRepoRefreshes = new Set<string>();
  const API_PREFIX = "/api/forge-skills-manager";
  const projectOptions = (sessionId?: string | null) => ({ projectCwds: activeSessionCwds(ctx, sessionId ?? undefined) });
  const workspaceTarget = async (body: RequestBody, allowProjectRoot = false) => {
    if (body.workspace === undefined) return null;
    const registered = registeredWorkspacePaths(ctx);
    const resolved = await resolveWorkspaceTarget(body.workspace, registered);
    if (allowProjectRoot && "ok" in resolved && resolved.ok === false && resolved.code === "error.workspace.unregistered") {
      return projectRootForRecord(body.workspace, registered);
    }
    return resolved;
  };
  const workspaceScope = async (body: RequestBody, allowProjectRoot = false): Promise<{ projectCwds: string[] } | OperationError | null> => {
    const target = await workspaceTarget(body, allowProjectRoot);
    if (!target) return null;
    if ("ok" in target && target.ok === false) return target;
    return { projectCwds: (target as { root: SkillRoot }).root.workspaceCwds ?? [] };
  };
  const scopedOptions = (scope: { projectCwds: string[] } | null, sessionId?: string | null, presetRoots?: SkillRoot[]) => ({
    ...(scope ?? projectOptions(sessionId)),
    ...(presetRoots ? { presetRoots } : {}),
  });
  const requestRoot = async (key: string, cwds?: string[], sessionId?: string | null) => {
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
    return undefined;
  };

  const attachSources = async <T extends { roots: RootView[]; warnings: Diagnostic[]; trash?: Array<{ id: string; originType?: "enterprise" | "git"; originLabel?: string; skillVersion?: string }> }>(snapshot: T) => {
    try {
      const { sources, versions, trashMetadata } = await repositories.installProjections();
      for (const root of snapshot.roots) {
        const realRoot = await realpath(root.path).catch(error => { if (!isExpectedOperationError(error)) throw error; return root.path; });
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
    } catch (caught) { const error = caught as CodedError; if (!isExpectedOperationError(caught)) throw caught; snapshot.warnings.push({ code: "error.repo.state", error: error.message }); }
    try { await attachProvenance(snapshot); }
    catch (caught) { const error = caught as CodedError; if (!isExpectedOperationError(caught)) throw caught; snapshot.warnings.push({ code: "error.repo.state", error: error.message }); }
    return snapshot;
  };
  const stateWithSources = async (req: Request) => {
    const recovery = await recoverSources();
    const presetRoots = await providers.getPresetRootsCached(true);
    const snapshot = await state({
      ...projectOptions(req.headers.get("x-dsh-skills-session")),
      presetRoots,
      registeredWorkspaces: registeredWorkspacePaths(ctx),
    });
    snapshot.warnings.push(...recovery.warnings);
    return attachSources(snapshot);
  };
  const recoverSources = async () => {
    try { return await enqueueMutation(() => repositories.recoverLocal()); }
    catch (error) {
      if (!isExpectedOperationError(error)) throw error;
      return { warnings: [{ code: "error.repo.state", error: error.message }] };
    }
  };

  const handlePost = async (
    req: Request,
    action: (body: RequestBody, scope: { projectCwds: string[] } | null, req: Request) => Promise<unknown>,
    options?: { maxBytes?: number; afterSuccess?: (body: RequestBody) => void; queued?: boolean; mutation?: boolean; workspaceCheck?: "registered" | "copy"; inspect?: (body: RequestBody) => Promise<MutationInspection | undefined> }
  ) => {
    const mutationError = validateMutationRequest(req);
    if (mutationError) {
      return jsonResponse(mutationError.statusCode, { ok: false, outcome: "rejected", code: mutationError.code, error: mutationError.error });
    }
    let body: RequestBody;
    try {
      body = await readJsonBody(req, options?.maxBytes);
    } catch (caught) {
      if (!isExpectedOperationError(caught)) throw caught;
      const e = caught as CodedError;
      return jsonResponse(Number.isInteger(e && e.statusCode) ? e.statusCode! : 400, {
        ok: false,
        outcome: "rejected",
        code: (e && typeof e.code === "string") ? e.code : "error.proto.invalidJson",
        error: String(e && e.message ? e.message : e),
      });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse(400, { ok: false, outcome: "rejected", code: "error.proto.invalidParams", error: "请求参数必须是对象" });
    }
    const execute = async () => {
      if (options?.queued === false && operations.signal.aborted) {
        const isRepoRoute = new URL(req.url).pathname.startsWith(`${API_PREFIX}/repos`);
        throw Object.assign(new Error("技能管理器已关闭"), { code: isRepoRoute ? "error.repo.cancelled" : "error.nacos.cancelled", statusCode: 499 });
      }
      const scope = await workspaceScope(body, options?.workspaceCheck === "copy");
      if (scope && "ok" in scope && scope.ok === false) return scope;
      const result = await action(body, scope as { projectCwds: string[] } | null, req);
      if (!(result && typeof result === "object" && "ok" in result && result.ok === false)) {
        options?.afterSuccess?.(body);
      }
      return result;
    };
    const task = async () => {
      try { return await (options?.queued !== false ? enqueueMutation(execute, req.signal) : execute()); }
      catch (error) {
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
      return operations.runMutation(operationId, target, task, options?.inspect ? () => options.inspect!(body) : undefined);
    });
  };

  interface ApiFetchRoute {
    path: string;
    methods: string[];
    requestBody?: "buffered" | "streaming";
    fetch: (request: Request) => Promise<Response>;
  }

  const routes: ApiFetchRoute[] = [
    {
      path: `${API_PREFIX}/state`,
      methods: ["GET", "HEAD"],
      fetch: (req) => runFetch(() => stateWithSources(req), undefined, req.method === "HEAD"),
    },
    {
      path: `${API_PREFIX}/operation-status`,
      methods: ["GET", "HEAD"],
      fetch: req => runFetch(() => operations.mutationStatus(new URL(req.url).searchParams.get("operationId")), undefined, req.method === "HEAD"),
    },
    {
      path: `${API_PREFIX}/sidebar-entry`,
      methods: ["GET", "HEAD", "POST"],
      fetch: (req) => {
        if (req.method === "GET" || req.method === "HEAD") {
          return runFetch(async () => {
            const location = await getEntryLocation();
            return { ok: true, location, enabled: location !== "settings" };
          }, undefined, req.method === "HEAD");
        }
        return handlePost(req, async (b) => {
          if (!b) {
            throw Object.assign(new Error("请求体不能为空"), { statusCode: 400, code: "error.proto.invalidParams" });
          }
          if (typeof b.location === "string") {
            if (b.location !== "both" && b.location !== "sidebar" && b.location !== "settings") {
              throw Object.assign(new Error("location 必须是 both、sidebar 或 settings"), { statusCode: 400, code: "error.proto.invalidParams" });
            }
            const location = await setEntryLocation(b.location);
            return { ok: true, location, enabled: location !== "settings" };
          }
          if (typeof b.enabled === "boolean") {
            const location = await setEntryLocation(b.enabled ? "both" : "settings");
            return { ok: true, location, enabled: location !== "settings" };
          }
          throw Object.assign(new Error("缺少合法的 location 或 enabled 参数"), { statusCode: 400, code: "error.proto.invalidParams" });
        });
      },
    },
    {
      path: `${API_PREFIX}/workspaces`,
      methods: ["GET", "HEAD"],
      fetch: (req) => runFetch(async () => ({ items: await listWorkspaces(registeredWorkspacePaths(ctx) ?? []) }), undefined, req.method === "HEAD"),
    },
    {
      path: `${API_PREFIX}/nacos/list`,
      methods: ["GET"],
      fetch: (req) => runFetch(async () => {
        const query = new URL(req.url).searchParams;
        // 手动刷新带 refresh=1，跳过列表的在线缓存；其他取值与非单值参数一并拒绝。
        const refresh = query.get("refresh");
        if ([...query.keys()].some(k => !["q", "page", "refresh"].includes(k) || query.getAll(k).length !== 1) || (query.has("refresh") && refresh !== "1")) {
          throw Object.assign(new Error("搜索条件无效"), { code: "error.nacos.query", statusCode: 400 });
        }
        const page = await nacos.list(query.get("q") ?? "", query.has("page") ? Number(query.get("page")) : 1, requestSignal(req), { refresh: refresh === "1" });
        if (!page.items.length) return page;
        const targets = page.items.map(item => ({
          id: nacos.identity({ skillName: item.name, version: item.version }),
          seriesId: nacos.seriesIdentity(item.name),
          name: item.name,
          version: item.version,
        }));
        const installed = await repositories.catalogInstallations(targets);
        return { ...page, items: page.items.map((item, index) => ({ ...item, installations: installed[targets[index].id] || [] })) };
      }),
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
          version: detail.version,
        };
        const installed = await repositories.catalogInstallations([target]);
        return { ...detail, installations: installed[target.id] || [] };
      }, { queued: false, mutation: false }),
    },
    {
      path: `${API_PREFIX}/nacos/diff`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b): Promise<NacosUpgradeDiffResult> => {
        if (b.root !== undefined && b.root !== "dsh") {
          throw Object.assign(new Error("企业技能只能升级 DSH 全局或已登记项目副本"), { code: "error.nacos.query", statusCode: 400 });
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
          ...(b.workspace === undefined ? {} : { workspace: b.workspace }),
        });
        const remotePkg = await nacos.previewPackage(b, requestSignal(req));
        return catalogUpgradePreview(localPreview, remotePkg, seriesId);
      }, { queued: false, mutation: false, workspaceCheck: "copy" }),
    },
    {
      path: `${API_PREFIX}/nacos/install-status`,
      methods: ["GET", "HEAD"],
      fetch: req => runFetch(() => operations.status(new URL(req.url).searchParams.get("operationId")), undefined, req.method === "HEAD"),
    },
    {
      path: `${API_PREFIX}/nacos/install`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        if (b.root !== undefined && b.root !== "dsh") throw Object.assign(new Error("企业技能只能下载到 DSH 全局或已登记项目"), { code: "error.nacos.query", statusCode: 400 });
        if (b.enableAfterInstall !== undefined && typeof b.enableAfterInstall !== "boolean") {
          throw Object.assign(new Error("enableAfterInstall 必须是布尔值"), { code: "error.nacos.query", statusCode: 400 });
        }
        const enableAfterInstall = b.enableAfterInstall === true;
        const target = await workspaceTarget(b);
        if (target && "ok" in target && target.ok === false) return target;
        let catalogId: string | undefined;
        const signal = requestSignal(req);
        return operations.run(b.operationId, JSON.stringify([b.skillName, b.version, (target as { root?: SkillRoot } | null)?.root?.projectRoot ?? "user"]), async () => {
          const pack = await nacos.load(b, signal);
          catalogId = pack.id;
          return enqueueMutation(async () => {
            if (signal.aborted) throw Object.assign(new Error("下载已取消"), { code: "error.nacos.cancelled", statusCode: 499 });
            if (target) {
              const current = await workspaceTarget(b);
              if (current && "ok" in current && current.ok === false) throw Object.assign(new Error(current.error), { code: current.code, statusCode: 400 });
              if (!current || (current as { root: SkillRoot }).root.projectRoot !== (target as { root: SkillRoot }).root.projectRoot) {
                throw Object.assign(new Error("项目根已变化，请刷新后重新选择下载位置"), { code: "error.workspace.unregistered", statusCode: 400 });
              }
            }
            const receipt = await repositories.installCatalog(pack.id, pack.pack, {
              root: "dsh",
              ...(b.workspace === undefined ? {} : { workspace: b.workspace }),
              disabledOnInstall: !enableAfterInstall,
              seriesId: pack.seriesId,
              installedVersion: pack.version,
              namespaceId: pack.namespaceId,
              signal,
            });
            return { ...receipt, enabled: enableAfterInstall };
          }, signal);
        }, async () => catalogId ? repositories.catalogReceipt(catalogId, { root: "dsh", workspace: b.workspace }) : undefined);
      }, { queued: false, mutation: false, afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/nacos/upgrade`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        if (b.root !== undefined && b.root !== "dsh") {
          throw Object.assign(new Error("企业技能只能升级 DSH 全局或已登记项目副本"), { code: "error.nacos.query", statusCode: 400 });
        }
        if (typeof b.token !== "string" || !/^[a-f0-9]{64}$/.test(b.token)) {
          throw Object.assign(new Error("缺少有效的变更预览凭证，请先查看变更后再升级"), { code: "error.nacos.query", statusCode: 400 });
        }
        if (b.remoteDigest !== undefined && (typeof b.remoteDigest !== "string" || !/^[a-f0-9]{64}$/.test(b.remoteDigest))) {
          throw Object.assign(new Error("remoteDigest 格式无效"), { code: "error.nacos.query", statusCode: 400 });
        }
        if (b.confirmOverwriteModified !== undefined && typeof b.confirmOverwriteModified !== "boolean") {
          throw Object.assign(new Error("confirmOverwriteModified 必须是布尔值"), { code: "error.nacos.query", statusCode: 400 });
        }
        if (b.keepEnabled !== undefined && typeof b.keepEnabled !== "boolean") {
          throw Object.assign(new Error("keepEnabled 必须是布尔值"), { code: "error.nacos.query", statusCode: 400 });
        }
        const targetId = nacos.identity(b);
        const seriesId = nacos.seriesIdentity(b.skillName);
        const skillName = String(b.skillName);
        const version = String(b.version);
        const target = await workspaceTarget(b, true);
        if (target && "ok" in target && target.ok === false) return target;
        let catalogId: string | undefined;
        let originalDigest: string | undefined;
        const signal = requestSignal(req);
        return operations.run(
          b.operationId,
          JSON.stringify([skillName, version, (target as { root?: SkillRoot } | null)?.root?.projectRoot ?? "user"]),
          async () => {
            // 先执行只读预检，本地修改未确认或无记录时直接拒绝，避免污染 Nacos 下载计数。
            const preflight = await repositories.preflightCatalogUpgrade({
              seriesId,
              targetId,
              targetVersion: version,
              name: skillName,
              root: "dsh",
              ...(b.workspace === undefined ? {} : { workspace: b.workspace }),
              token: b.token as string,
              ...(b.remoteDigest === undefined ? {} : { remoteDigest: b.remoteDigest as string }),
              confirmOverwriteModified: b.confirmOverwriteModified === true,
            });
            originalDigest = preflight.currentDigest;
            const pack = await nacos.load(b, signal);
            catalogId = pack.id;
            return enqueueMutation(async () => {
              if (signal.aborted) throw Object.assign(new Error("升级已取消"), { code: "error.nacos.cancelled", statusCode: 499 });
              if (target) {
                const current = await workspaceTarget(b, true);
                if (current && "ok" in current && current.ok === false) throw Object.assign(new Error(current.error), { code: current.code, statusCode: 400 });
                if (!current || (current as { root: SkillRoot }).root.projectRoot !== (target as { root: SkillRoot }).root.projectRoot) {
                  throw Object.assign(new Error("项目根已变化，请刷新后重新选择升级位置"), { code: "error.workspace.unregistered", statusCode: 400 });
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
                token: b.token as string,
                root: "dsh",
                ...(b.workspace === undefined ? {} : { workspace: b.workspace }),
                confirmOverwriteModified: b.confirmOverwriteModified === true,
                keepEnabled: b.keepEnabled === true,
                signal,
              });
            }, signal);
          },
          // 结果待确认时只读核对：已提交给出回执；能证明升级没有发生则明确拒绝，同一目标的升级不会被一直挡住。
          async () => catalogId
            ? repositories.catalogUpgradeOutcome(catalogId, {
                seriesId,
                root: "dsh",
                workspace: b.workspace,
                ...(originalDigest ? { expectedOriginalDigest: originalDigest } : {}),
              })
            : undefined,
        );
      }, { queued: false, mutation: false, workspaceCheck: "copy", afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/repos`,
      methods: ["GET", "HEAD"],
      fetch: (req) => runFetch(async () => {
        const git = requireGitRepos();
        const config = git.configSummary();
        const listing = await repositories.listRepositories();
        return { ...config, repositories: listing.repositories, warnings: listing.warnings };
      }, undefined, req.method === "HEAD"),
    },
    {
      path: `${API_PREFIX}/repos/add`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const git = requireGitRepos();
        git.assertReady();
        if (b.url !== undefined && typeof b.url !== "string") throw Object.assign(new Error("仓库地址必须是字符串"), { code: "error.repo.url", statusCode: 400 });
        if (b.ref !== undefined && typeof b.ref !== "string") throw Object.assign(new Error("分支或标签必须是字符串"), { code: "error.repo.ref", statusCode: 400 });
        if (b.subdirectory !== undefined && typeof b.subdirectory !== "string") throw Object.assign(new Error("子目录路径必须是字符串"), { code: "error.repo.subdir", statusCode: 400 });
        const admitted = git.parseAndAdmit({ url: b.url, ref: b.ref, subdirectory: b.subdirectory });
        const signal = requestSignal(req);
        await git.probe(admitted.cloneUrl, signal);
        return enqueueMutation(() => repositories.addRepository(admitted.source, admitted.id), signal);
      }, { queued: false }),
    },
    {
      path: `${API_PREFIX}/repos/refresh`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const git = requireGitRepos();
        git.assertReady();
        const id = typeof b.id === "string" ? b.id : "";
        if (id && activeRepoRefreshes.has(id)) {
          throw Object.assign(new Error("该仓库正在刷新中，请稍候"), { code: "error.repo.busy", statusCode: 409 });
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
                  discardStage: () => git.discardStage(scanned.stageDir),
                }),
                signal,
              );
            } catch (caught) {
              await git.discardStage(scanned.stageDir);
              throw caught;
            }
          } catch (caught) {
            const err = caught as CodedError;
            if (!isExpectedOperationError(caught) || !err.code?.startsWith("error.")) throw caught;
            if (err.code === "error.repo.cancelled" || signal.aborted) throw caught;
            return enqueueMutation(
              () => repositories.commitRepositoryRefresh(id, version, {
                ok: false,
                error: { code: err.code!, error: String(err.message || err) },
              }),
              operations.signal,
            );
          }
        } finally {
          if (id) activeRepoRefreshes.delete(id);
        }
      }, { queued: false, mutation: false }),
    },
    {
      path: `${API_PREFIX}/repos/remove`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect: (() => Promise<MutationInspection | undefined>) | undefined;
        return handlePost(req, async (b) => {
          const git = requireGitRepos();
          git.configSummary();
          const id = typeof b.id === "string" ? b.id : "";
          inspect = await repositories.prepareRepositoryRemoveInspection(id);
          const removed = await repositories.removeRepository(id);
          await git.removeCache(id);
          return removed;
        }, { inspect: async () => inspect?.() });
      },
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
      }, { queued: false, mutation: false }),
    },
    {
      path: `${API_PREFIX}/repos/install-status`,
      methods: ["GET", "HEAD"],
      fetch: (req) => runFetch(() => operations.status(new URL(req.url).searchParams.get("operationId")), undefined, req.method === "HEAD"),
    },
    {
      path: `${API_PREFIX}/repos/install`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const git = requireGitRepos();
        git.assertReady();
        if (b.root !== undefined && b.root !== "dsh") {
          throw Object.assign(new Error("技能仓库只能安装到 DSH 全局或已登记项目"), { code: "error.repo.invalid", statusCode: 400 });
        }
        if (b.enableAfterInstall !== undefined && typeof b.enableAfterInstall !== "boolean") {
          throw Object.assign(new Error("enableAfterInstall 必须是布尔值"), { code: "error.repo.invalid", statusCode: 400 });
        }
        const enableAfterInstall = b.enableAfterInstall === true;
        const id = typeof b.id === "string" ? b.id : "";
        const skillPath = typeof b.path === "string" ? b.path : "";
        const target = await workspaceTarget(b);
        if (target && "ok" in target && target.ok === false) return target;
        const signal = requestSignal(req);
        return operations.run(
          b.operationId,
          JSON.stringify(["git", id, skillPath, (target as { root?: SkillRoot } | null)?.root?.projectRoot ?? "user"]),
          async () => {
            const snapshot = await repositories.repositorySnapshotForInstall(id, skillPath);
            if (signal.aborted) throw Object.assign(new Error("安装已取消"), { code: "error.repo.cancelled", statusCode: 499 });
            const cached = await git.readCachedSkill(snapshot.repo, snapshot.skill, skillPath);
            return enqueueMutation(async () => {
              if (signal.aborted) throw Object.assign(new Error("安装已取消"), { code: "error.repo.cancelled", statusCode: 499 });
              if (target) {
                const current = await workspaceTarget(b);
                if (current && "ok" in current && current.ok === false) throw Object.assign(new Error(current.error), { code: current.code, statusCode: 400 });
                if (!current || (current as { root: SkillRoot }).root.projectRoot !== (target as { root: SkillRoot }).root.projectRoot) {
                  throw Object.assign(new Error("项目根已变化，请刷新后重新选择安装位置"), { code: "error.workspace.unregistered", statusCode: 400 });
                }
              }
              const receipt = await repositories.installRepositorySkill(id, skillPath, { entries: cached.entries }, {
                root: "dsh",
                ...(b.workspace === undefined ? {} : { workspace: b.workspace }),
                disabledOnInstall: !enableAfterInstall,
                signal,
              });
              return { ...receipt, enabled: enableAfterInstall };
            }, signal);
          },
          async () => repositories.repositoryReceipt(id, skillPath, { root: "dsh", ...(b.workspace === undefined ? {} : { workspace: b.workspace }) }),
        );
      }, { queued: false, mutation: false, afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/repos/clear-pending`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect: (() => Promise<MutationInspection | undefined>) | undefined;
        return handlePost(req, async (b) => {
          const git = requireGitRepos();
          git.configSummary();
          const input = {
            id: typeof b.id === "string" ? b.id : "",
            path: typeof b.path === "string" ? b.path : "",
            root: b.root,
            ...(b.workspace === undefined ? {} : { workspace: b.workspace }),
          };
          inspect = await repositories.prepareClearPendingInspection(input);
          return repositories.clearPendingRepositoryInstall(input);
        }, { workspaceCheck: "copy", afterSuccess: afterWrite, inspect: async () => inspect?.() });
      },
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
          ...(b.workspace === undefined ? {} : { workspace: b.workspace }),
          rollback: b.rollback === true,
        });
      }, { queued: false, mutation: false, workspaceCheck: "copy" }),
    },
    {
      path: `${API_PREFIX}/repos/update`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect: (() => Promise<MutationInspection | undefined>) | undefined;
        return handlePost(req, async (b) => {
          const git = requireGitRepos();
          git.assertReady();
          const input = {
            id: typeof b.id === "string" ? b.id : "",
            path: typeof b.path === "string" ? b.path : "",
            root: b.root,
            ...(b.workspace === undefined ? {} : { workspace: b.workspace }),
            rollback: false,
            token: b.token,
            overwrite: b.overwrite === true,
          };
          inspect = await repositories.prepareRepositoryReplaceInspection(input);
          return repositories.replaceRepositoryInstall(
            input,
            (repo, skill, skillPath) => git.readCachedSkill(repo, skill, skillPath).then((res) => res.raw),
          );
        }, { workspaceCheck: "copy", afterSuccess: afterWrite, inspect: async () => inspect?.() });
      },
    },
    {
      path: `${API_PREFIX}/repos/rollback`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect: (() => Promise<MutationInspection | undefined>) | undefined;
        return handlePost(req, async (b) => {
          const git = requireGitRepos();
          git.configSummary();
          const input = {
            id: typeof b.id === "string" ? b.id : "",
            path: typeof b.path === "string" ? b.path : "",
            root: b.root,
            ...(b.workspace === undefined ? {} : { workspace: b.workspace }),
            rollback: true,
            token: b.token,
            overwrite: b.overwrite === true,
          };
          inspect = await repositories.prepareRepositoryReplaceInspection(input);
          return repositories.replaceRepositoryInstall(
            input,
            async () => {
              throw new Error("unexpected cache read during rollback");
            },
          );
        }, { workspaceCheck: "copy", afterSuccess: afterWrite, inspect: async () => inspect?.() });
      },
    },
    {
      path: `${API_PREFIX}/repos/uninstall`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect: (() => Promise<MutationInspection | undefined>) | undefined;
        return handlePost(req, async (b) => {
          const git = requireGitRepos();
          git.configSummary();
          const input = {
            id: typeof b.id === "string" ? b.id : "",
            path: typeof b.path === "string" ? b.path : "",
            root: b.root,
            ...(b.workspace === undefined ? {} : { workspace: b.workspace }),
          };
          inspect = await repositories.prepareRepositoryUninstallInspection(input);
          return repositories.uninstallRepositorySkill(input);
        }, { workspaceCheck: "copy", afterSuccess: afterWrite, inspect: async () => inspect?.() });
      },
    },
    {
      path: `${API_PREFIX}/browse`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => browseDirectories(b.path), { queued: false, mutation: false }),
    },
    {
      path: `${API_PREFIX}/workspace-skills`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const recovery = await recoverSources();
        const snapshot = await workspaceSkills(b.workspace, registeredWorkspacePaths(ctx));
        if ("roots" in snapshot) snapshot.warnings.push(...recovery.warnings);
        return "roots" in snapshot ? attachSources(snapshot) : snapshot;
      }, { queued: false, mutation: false }),
    },
    {
      path: `${API_PREFIX}/enable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => setSkillEnabled(await requestRoot(String(b.root || "dsh"), scope?.projectCwds, req.headers.get("x-dsh-skills-session")), String(b.name || ""), true, log), { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/disable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => setSkillEnabled(await requestRoot(String(b.root || "dsh"), scope?.projectCwds, req.headers.get("x-dsh-skills-session")), String(b.name || ""), false, log), { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/source-enable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => {
        const presetRoots = await providers.getPresetRootsCached();
        return setSourceEnabled(String(b.root || ""), true, log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), presetRoots));
      }, { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/source-disable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => {
        const presetRoots = await providers.getPresetRootsCached();
        return setSourceEnabled(String(b.root || ""), false, log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), presetRoots));
      }, { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/root-path`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => setRootPath(String(b.key || ""), b.path === undefined ? null : b.path), { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/custom-source-add`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => addCustomSources(Array.isArray(b.sources) ? b.sources : b), { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/custom-source-update`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => updateCustomSource(String(b.id || ""), b), { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/custom-source-remove`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => removeCustomSource(String(b.id || "")), { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/custom-source-scan`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, (b) => scanCustomSourceCandidates(b.path), { queued: false, mutation: false }),
    },
    {
      path: `${API_PREFIX}/category-create`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => createCategory(String(b.root || ""), String(b.name || ""), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached()))),
    },
    {
      path: `${API_PREFIX}/category-rename`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => renameCategory(String(b.root || ""), String(b.id || ""), String(b.name || ""), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached()))),
    },
    {
      path: `${API_PREFIX}/category-delete`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => deleteCategory(String(b.root || ""), String(b.id || ""), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached()))),
    },
    {
      path: `${API_PREFIX}/category-assign`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => assignSkillCategory(String(b.root || ""), String(b.name || ""), String(b.category || ""), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached()))),
    },
    {
      path: `${API_PREFIX}/category-move`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => moveSkillInCategory(String(b.root || ""), String(b.name || ""), String(b.category || ""), b.targetName ? String(b.targetName) : undefined, b.position === undefined ? "before" : String(b.position), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached()))),
    },
    {
      path: `${API_PREFIX}/category-enable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => setCategoryEnabled(String(b.root || ""), String(b.category || ""), true, log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())), { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/category-disable`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => setCategoryEnabled(String(b.root || ""), String(b.category || ""), false, log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())), { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/skill-note`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => setSkillNote(String(b.root || ""), String(b.name || ""), String(b.note || ""), log, scopedOptions(scope, req.headers.get("x-dsh-skills-session"), await providers.getPresetRootsCached())), { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/delete`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect: (() => Promise<MutationInspection | undefined>) | undefined;
        return handlePost(req, async (b, scope) => {
        const target = await workspaceTarget(b);
        if (target && "ok" in target && target.ok === false) return target;
        const root = target ? (target as { root: SkillRoot }).root : await requestRoot(String(b.root || "dsh"), scope?.projectCwds, req.headers.get("x-dsh-skills-session"));
        inspect = await repositories.prepareTrashInspection(root, String(b.name || ""));
        return repositories.trashSkill(root, String(b.name || ""));
      }, { afterSuccess: afterWrite, inspect: async () => inspect?.() });
      },
    },
    {
      path: `${API_PREFIX}/trash-restore`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect: (() => Promise<MutationInspection | undefined>) | undefined;
        return handlePost(req, async (b, scope) => {
          const id = String(b.id || "");
          inspect = await repositories.prepareRestoreInspection(id);
          return repositories.restoreTrash(id, { ...(scope ?? {}), registeredWorkspaces: registeredWorkspacePaths(ctx) });
        }, { afterSuccess: afterWrite, inspect: async () => inspect?.() });
      },
    },
    {
      path: `${API_PREFIX}/trash-delete`,
      methods: ["POST"],
      fetch: (req) => {
        let inspect: (() => Promise<MutationInspection | undefined>) | undefined;
        return handlePost(req, async b => {
          const id = String(b.id || "");
          inspect = await repositories.prepareDeleteInspection(id);
          return repositories.permanentlyDeleteTrash(id);
        }, { inspect: async () => inspect?.() });
      },
    },
    {
      path: `${API_PREFIX}/detail`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b, scope) => {
        const presetRoots = await providers.getPresetRootsCached();
        return skillDetail(String(b.root || "dsh"), String(b.name || ""), {
          ...(scope ? { ...scope, workspaceBound: true } : projectOptions(req.headers.get("x-dsh-skills-session"))),
          presetRoots,
        });
      }, { queued: false, mutation: false }),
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
          { root: target ? (target as { root: SkillRoot }).root : await requestRoot(String(b.root || "dsh"), undefined, req.headers.get("x-dsh-skills-session")) },
        );
      }, { afterSuccess: afterWrite }),
    },
    {
      path: `${API_PREFIX}/import`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const target = await workspaceTarget(b);
        if (target && "ok" in target && target.ok === false) return target;
        const root = target ? (target as { root: SkillRoot }).root : await requestRoot(String(b.root || "dsh"), undefined, req.headers.get("x-dsh-skills-session"));
        return importSkill(String(b.source || ""), log, {
          conflict: b.conflict === "overwrite" ? "overwrite" : "skip",
          dryRun: b.dryRun === true,
          root,
        });
      }, { afterSuccess: (b) => { if (b.dryRun !== true) afterWrite(); } }),
    },
    {
      path: `${API_PREFIX}/upload`,
      methods: ["POST"],
      fetch: (req) => handlePost(req, async (b) => {
        const target = await workspaceTarget(b);
        if (target && "ok" in target && target.ok === false) return target;
        const root = target ? (target as { root: SkillRoot }).root : await requestRoot(String(b.root || "dsh"), undefined, req.headers.get("x-dsh-skills-session"));
        return importUploadedSkill({ name: b.name, entries: b.entries, zip: b.zip }, log, {
          conflict: b.conflict === "overwrite" ? "overwrite" : "skip",
          root,
        });
      }, { afterSuccess: afterWrite, maxBytes: MAX_UPLOAD_BODY_BYTES }),
    },
  ];

  ctx.effect(() => {
    // 方案 A：优先官方标准 connection.fetch.register
    if (ctx.connection?.fetch?.register) {
      const disposers: Array<() => void> = [];
      const release = () => {
        const drained = operations.dispose();
        for (const dispose of disposers.splice(0).reverse()) {
          try { dispose(); } catch (error) { ctx.logger.warn(`skills-manager route disposal failed: ${error instanceof Error ? error.name : "unknown"}`); }
        }
        return drained;
      };
      try {
        for (const route of routes) disposers.push(ctx.connection!.fetch.register({
          path: route.path,
          methods: route.methods,
          requestBody: route.requestBody ?? "buffered",
          fetch: route.fetch,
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
