import { installActionTools } from "./action-tools.js";
import * as local from "./core.js";
import { createGitRepoClient } from "./git-repos.js";
import { installHttp } from "./http.js";
import { createInstallationManager } from "./installations.js";
import { createInstallOperations } from "./install-operations.js";
import { makeLog } from "./logger.js";
import { createNacosClient } from "./nacos.js";
import { notifyChatCatalog } from "./notifications.js";
import { createProviderRuntime, installProviders, installSkillInventory } from "./providers.js";
import { installQueryTools } from "./query-tools.js";
import { registeredWorkspacePaths } from "./workspace-scope.js";
import { notifyChatCatalog as notifyChatCatalog2 } from "./notifications.js";
import { activeSessionCwds } from "./workspace-scope.js";
const name = "skills-manager";
const inject = ["connection", "skills", "sessions", "tools"];
function apply(ctx, config) {
  const log = makeLog(local.logPath());
  const nacos = createNacosClient(config?.nacos, void 0, log, ctx);
  const operations = createInstallOperations();
  const gitRepos = createGitRepoClient(config?.git, { managerHomePath: local.managerHomePath, signal: operations.signal });
  const providers = installProviders(ctx, createProviderRuntime(local), notifyChatCatalog);
  const installations = createInstallationManager({ local, log, registeredWorkspaces: () => registeredWorkspacePaths(ctx), getPresetRoots: () => providers.getPresetRootsCached() });
  installSkillInventory(ctx, async () => local.skillInventory({
    projectCwds: registeredWorkspacePaths(ctx),
    presetRoots: await providers.getPresetRootsCached()
  }, await installations.inventorySources()));
  installQueryTools(ctx, { local, nacos, git: installations, catalogVersions: () => installations.catalogVersions(), presetRoots: () => providers.getPresetRootsCached() });
  installActionTools(ctx, { local, nacos, gitRepos, installations, operations, providers, log });
  installHttp(ctx, { local, nacos, gitRepos, log, installations, providers, operations });
}
export {
  activeSessionCwds,
  apply,
  inject,
  name,
  notifyChatCatalog2 as notifyChatCatalog
};
