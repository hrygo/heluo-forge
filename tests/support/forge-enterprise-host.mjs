import assert from 'node:assert/strict';
import { readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const inject = ['loader'];

const base = 'forgeEnterpriseBase';
const PLUGIN_MARKET_STATE_FILE = '.heluo-plugin-market-defaults.json';
const sameStrings = (left, right) => Array.isArray(left) && Array.isArray(right)
  && left.length === right.length && left.every((value, index) => value === right[index]);
async function readPluginMarketSeeded(profileDir) {
  try {
    const raw = JSON.parse(await readFile(join(profileDir, PLUGIN_MARKET_STATE_FILE), 'utf8'));
    return raw?.schema === 1 && Array.isArray(raw.seeded) && raw.seeded.every((url) => typeof url === 'string') ? raw.seeded : null;
  } catch {
    return null;
  }
}
const packages = [
  '@heluo/forge-engineering-bundle', '@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee',
  '@heluo/forge-plugin-devops-workbench', '@heluo/forge-plugin-skills-manager', '@heluo/forge-plugin-experts',
];

function snapshot(ctx) {
  const modules = ctx.get('clientModules');
  const entries = [...ctx.loader.entries()];
  const policies = entries.filter(({ options }) => options.name === '@heluo/forge-core-policy');
  const audit = policies.find(({ options }) => options.id === 'heluo-policy')?.options.config?.audit;
  return {
    base: ctx.get(base) ?? null,
    // The IAM row as the patch layers left it.
    iamRow: entries.find(({ options }) => options.id === 'heluo-iam')?.options.config ?? null,
    // The Xiaoyuan row the same way: what the patch layers left it, which is what the plugin merges under the namespace.
    xiaoyuanRow: entries.find(({ options }) => options.id === 'heluo-xiaoyuan')?.options.config ?? null,
    protection: ctx.get('forgeManagedProtection') ?? null,
    hmr: ctx.get('hmr') != null,
    policyRows: policies.length,
    policyMounted: typeof ctx.get('policy')?.authorize === 'function',
    policyAudit: { sink: audit?.sink, keepDays: audit?.keepDays },
    clients: packages.filter(name => modules?.clientPath(name) !== undefined),
    rows: entries.map(({ options, moduleNamespace }) => ({ id: options.id, version: moduleNamespace?.DEVOPS_PLUGIN?.version })),
    devopsClient: modules?.clientPath('@heluo/forge-plugin-devops') ?? null,
    giteeClient: modules?.clientPath('@heluo/forge-plugin-gitee') ?? null,
  };
}

export function apply(ctx) {
  setImmediate(async () => {
    const path = process.env.FORGE_HOST_RESULT;
    try {
      await ctx.loader.await();
      // Cordis 4.2 起 `ctx.root` 需 inject 才可取；本插件只需读服务，直接用自身上下文解析（get 沿父链查找）。
      const root = ctx;
      const input = JSON.parse(process.env.FORGE_HOST_INPUT);
      if (input.waitForReady) await new Promise(resolve => root.get('appReady').onReady(resolve));
      const result = { before: snapshot(root) };
      if (input.setPluginMarketIndexes) {
        await root.get('pluginMarket').setIndexes(input.setPluginMarketIndexes);
      }
      if (input.pluginMarket) {
        const profileDir = root.get('profileContext').dir;
        if (Object.hasOwn(input.pluginMarket, 'waitForSeeded')) {
          const expected = input.pluginMarket.waitForSeeded;
          const deadline = Date.now() + 5000;
          while (Date.now() < deadline) {
            const seeded = await readPluginMarketSeeded(profileDir);
            const matches = expected === null
              ? seeded === null
              : sameStrings(seeded, expected);
            if (matches) break;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        }
        if (input.pluginMarket.waitForIndexes) {
          const deadline = Date.now() + 5000;
          while (root.get('pluginMarket').listIndexes().length === 0 && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        }
        result.pluginMarket = {
          indexes: root.get('pluginMarket').listIndexes().map(({ url }) => url),
          user: root.get('settings').describe().find(({ ns }) => ns === 'plugin-market')?.user ?? null,
          seeded: await readPluginMarketSeeded(profileDir),
        };
      }
      if (input.waitForReady) {
        result.credentialsMounted = Boolean(root.get('credentials'));
        result.iamSignedIn = root.get('iam')?.getSession().signedIn ?? null;
      }
      if (input.setCredentials) {
        // What an administrator or the installer writes through the credential service.
        const credentials = root.get('credentials');
        for (const [ref, value] of input.setCredentials) await credentials.set(ref, value);
      }
      if (input.resolveRefs) {
        // Whether the Host's credential service holds each reference: a presence, never a value.
        const credentials = root.get('credentials');
        result.resolved = Object.fromEntries(await Promise.all(input.resolveRefs.map(async (ref) => [ref, (await credentials.resolve(ref))?.value !== undefined])));
      }
      if (input.probePaths) {
        // What the Host itself answers to a GET on each path: IAM's callback route answers a
        // request that carries no code with 400, a path nobody registered gets the Host's own
        // answer for it.
        const origin = root.get('webServer').getOrigin();
        result.routes = [];
        for (const probe of input.probePaths) {
          const spec = typeof probe === 'string' ? { path: probe } : probe;
          const response = await fetch(`${origin}${spec.path}`, spec.headers === undefined ? undefined : { headers: spec.headers });
          await response.arrayBuffer();
          result.routes.push({
            path: spec.path,
            status: response.status,
            ...(spec.label === undefined ? {} : { label: spec.label }),
          });
        }
      }
      if (input.moveStoreAlias) {
        const { alias, next } = input.moveStoreAlias;
        await rename(alias, alias + '.previous');
        await symlink(next, alias, 'dir');
        const { directory, keyDirectory } = root.get('credentials-store-location');
        result.storeLocation = [directory, keyDirectory];
        result.protectedStoreLocation = root.get('policy').storeDirectories();
      }
      if (input.reload === 'drop-iam') {
        const hmr = root.get('hmr');
        if (!hmr) throw new Error('the isolated Host profile needs native profile HMR');
        const patch = root.get('profileContext').patchPath;
        await hmr.runExclusive(async () => {
          await writeFile(patch, `- id: heluo-iam\n  disabled: true\n${await readFile(patch, 'utf8')}`);
          await hmr.reconcileProfile();
        });
        await ctx.loader.await();
        result.after = snapshot(root);
      }
      if (input.inspectProtection) {
        const m = root.get('pluginManager');
        const bundles = await m.listBundles();
        const rows = await m.listPlugins();
        result.readOnly = {
          base: bundles.find(({ name }) => name === '@heluo/forge-enterprise-bundle')?.readOnlyReason,
          official: rows.find(({ entryId }) => entryId.endsWith(':deepseek-account'))?.readOnlyReason,
        };
      }
      if (input.manage) result.manager = await management(root, input);
      if (input.inspectTeamflowHeadless) result.teamflowHeadless = await inspectTeamflowHeadless(root);
      await writeFile(path, JSON.stringify(result));
      process.exit(0);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  });
}

async function inspectTeamflowHeadless(ctx) {
  const modules = ctx.get('clientModules');
  const entries = [...ctx.loader.entries()];
  const rows = entries
    .filter(({ options }) => options.id === 'teamflow-host' || options.id === 'heluo-teamflow-headless')
    .map((entry) => ({
      id: entry.options.id,
      name: entry.options.name,
      disabled: entry.disabled,
      active: entry.fiber != null,
    }));
  const tools = ctx.get('tools');
  const definitions = typeof tools?.getAll === 'function' ? tools.getAll() : [];
  const registeredTools = definitions
    .map((definition) => definition.name)
    .filter((name) => typeof name === 'string' && name.startsWith('teamflow_'))
    .sort();
  const startTool = typeof tools?.get === 'function' ? tools.get('teamflow_start') : null;
  let withoutTeamId = null;
  let withDevTeamId = null;
  if (startTool && typeof startTool.execute === 'function') {
    withoutTeamId = await startTool.execute({ requirement: 'deliver issue #1231' }, {});
    withDevTeamId = await startTool.execute({ requirement: 'deliver issue #1231', teamId: 'dev' }, {});
  }
  const graphEntryIds = (modules?.graph?.()?.entries ?? []).map((entry) => entry.id);
  return {
    clientPath: modules?.clientPath('dsh-plugin-teamflow') ?? null,
    graphIncludesTeamflow: graphEntryIds.includes('dsh-plugin-teamflow'),
    rows,
    serviceActive: Boolean(ctx.get('teamflow')),
    registeredTools,
    withoutTeamId,
    withDevTeamId,
  };
}


async function management(ctx, { replacement, privateMember, personal, editEngineering }) {
  const m = ctx.get('pluginManager');
  const { dir } = ctx.get('profileContext');
  const foundation = '@heluo/forge-enterprise-bundle';
  const suite = '@heluo/forge-engineering-bundle';
  const bundles = await m.listBundles();
  const current = bundles.find(({ name }) => name === foundation);
  const optional = bundles.find(({ name }) => name === suite);
  const inventory = await m.listPlugins();
  const row = inventory.find(entry => entry.entryId.endsWith(':heluo-enterprise-base'));
  const o3Ids = new Set(['deepseek-account', 'ui-settings-account', 'llm-deepseek-account', 'llm-deepseek', 'llm-pi-ai', 'ui-settings-models', 'credentials']);
  const o3 = inventory.filter(({ entryId }) => o3Ids.has(entryId.split(':').at(-1)));
  const files = ['package.json', 'pnpm-lock.yaml', 'node_modules/@heluo/forge-enterprise-bundle/package.json'];
  const contents = () => Promise.all(files.map(file => readFile(join(dir, file), 'utf8')));
  const before = await contents();
  const replaced = await m.installBundle(replacement, { enabled: false });
  const internalAdded = privateMember === undefined ? null : await m.installBundle(privateMember, { enabled: false });
  const after = await contents();
  const official = await Promise.all(o3.map(async ({ entryId, enabled, readOnlyReason }) => ({
    patchId: entryId.split(':').at(-1), enabled, readOnlyReason: readOnlyReason ?? null,
    ...(readOnlyReason === 'management-required' ? { reason: (await m.setPluginEnabled(entryId, true)).error?.code } : {}),
  })));
  const disable = (await m.setBundleEnabled(foundation, false)).error?.code;
  const remove = (await m.removeBundle(foundation)).error?.code;
  const rowDisable = row && (await m.setPluginEnabled(row.entryId, false)).error?.code;
  let personalBundle;
  if (personal !== undefined) {
    // Count one *successful* resolution; the refused replacement above is a
    // separate pnpm invocation and must not contribute to this count.
    const hookLog = process.env.FORGE_FIXTURE_HOOK_LOG;
    await writeFile(hookLog, '');
    const installed = await m.installBundle(personal.tarball, { enabled: false });
    const bundle = (await m.listBundles()).find(({ name }) => name === personal.name);
    personalBundle = {
      error: installed.error ?? null,
      installed: bundle?.installed,
      enabled: bundle?.enabled,
      readOnlyReason: bundle?.readOnlyReason ?? null,
      hooks: (await readFile(hookLog, 'utf8')).split(/\r?\n/u).filter(Boolean),
    };
  }
  let engineeringEnabled;
  let engineeringDisabled;
  let engineeringOverrides;
  if (optional !== undefined) {
    engineeringEnabled = (await m.setBundleEnabled(suite, true)).error === undefined
      && (await m.listBundles()).find(({ name }) => name === suite)?.enabled === true;
    if (editEngineering) engineeringOverrides = await editEngineeringMembers(ctx);
    engineeringDisabled = (await m.setBundleEnabled(suite, false)).error === undefined
      && (await m.listBundles()).find(({ name }) => name === suite)?.enabled === false;
  }
  return {
    reason: current?.readOnlyReason,
    official,
    replacement: replaced.error,
    privateMember: internalAdded?.error,
    installationUnchanged: JSON.stringify(before) === JSON.stringify(after),
    engineeringInitiallyReadOnly: optional?.readOnlyReason ?? null,
    engineeringInitiallyEnabled: optional?.enabled,
    disable, remove, rowDisable,
    engineeringEnabled, engineeringDisabled, engineeringOverrides, personalBundle,
  };
}

async function editEngineeringMembers(ctx) {
  const editor = ctx.get('configEditor');
  const changed = {};
  for (const id of ['forge-devops', 'heluo-gitee']) {
    const entry = editor.entries().find(row => row.options.id === id);
    assert.ok(entry, `${id} is editable in the current Host`);
    await editor.edit(entry, current => ({ ...current, timeoutMs: 9000 }));
    changed[id] = editor.configuration().find(row => row.entry.options.id === id)?.override.timeoutMs;
  }
  return changed;
}
