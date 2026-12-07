/**
 * #37: final self-contained tarball -> clean offline install -> real isolated
 * Cordis/Loader activation -> upgrade/rollback/unload/uninstall. No user profile.
 * DSH_BIN selects an existing CLI; DSH_NODE_MODULES may explicitly select its
 * already installed SDK modules. No downloads, symlinks, servers or OS keychain.
 * The measured macOS desktop launcher uses its installed Electron runtime to
 * read app.asar; ordinary CLI installations keep their original Node runtime.
 * A built-in credential backend in a new temporary directory contains only synthetic
 * fixture data. That proves provider binding, not enterprise IAM or target storage.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildBundle, buildEnterpriseBundle } from '../build-enterprise-bundle.mjs';
import { auditReleaseClosure, execNpm } from '../lib/bundle-rules.mjs';
import { resolveDshProbeHost } from '../lib/dsh-probe-runtime.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dshInput = process.env.DSH_BIN ?? 'dsh';
const dsh = /[/\\]/u.test(dshInput) ? resolve(dshInput) : dshInput;
const hostLocation = resolveDshProbeHost({ dsh, modules: process.env.DSH_NODE_MODULES });
// Vanilla Node cannot import modules inside ASAR. Re-enter once using this
// installation's own Electron, preserving argv, exit status and the Node/npm PATH.
if (hostLocation.runtime !== null && realpathSync(process.execPath) !== hostLocation.runtime) {
  const child = spawnSync(hostLocation.runtime, ['--expose-internals', fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: 'inherit',
  });
  if (child.error) console.error(`rehearsal: desktop runtime failed: ${child.error.message}`);
  process.exit(child.status ?? 1);
}
const profile = process.env.DSH_HOST_PROBE_PROFILE ?? 'sdk';
const { OFFICIAL_ROWS: officialRows } = await import('../../packages/forge-enterprise/src/reflow.mjs');
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'forge-install-rehearsal-')));
const project = join(dir, 'project');
const evidence = { probe: 'forge-bundle-install-rehearsal', startedAt: new Date().toISOString(), scope: 'local final-tarball composition, NOT enterprise IAM/keychain/registry acceptance', env: { profile, platform: `${process.platform}-${process.arch}`, node: process.version, operatorRole: 'authorized local sol_worker; synthetic credential fixture' }, steps: [], ok: true };
const record = (id, ok, detail = {}) => {
  evidence.steps.push({ id, ok, detail });
  if (!ok) evidence.ok = false;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id}${ok ? '' : ` ${JSON.stringify(detail)}`}`);
};
const isolatedHome = join(dir, 'home');
const isolatedEnv = {
  PATH: process.env.PATH,
  ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT } : {}),
  HOME: isolatedHome, USERPROFILE: isolatedHome, XDG_CONFIG_HOME: join(dir, 'config'), XDG_DATA_HOME: join(dir, 'data'),
  XDG_CACHE_HOME: join(dir, 'cache'), LOCALAPPDATA: join(dir, 'local-appdata'),
  TEMP: dir, TMP: dir, TMPDIR: dir,
  DSH_HOME: join(dir, 'dsh-home'), DSH_TELEMETRY_DISABLED: '1',
  npm_config_cache: join(dir, 'npm-cache'), npm_config_userconfig: join(dir, 'empty-npmrc'), npm_config_registry: 'http://127.0.0.1:9',
};
// The probe command owns this process. In-process SDK plugins use process.env
// as well as the data we inject, so isolate their credential and CLI defaults too.
for (const key of Object.keys(process.env)) delete process.env[key];
for (const [key, value] of Object.entries(isolatedEnv)) if (value !== undefined) process.env[key] = value;
const basePackage = '@heluo/forge-enterprise';
const engineeringPackage = '@heluo/forge-engineering';
const skillsManagerPackage = '@heluo/forge-skills-manager';
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const readManifest = (dir) => readJson(join(dir, 'package.json'));
// Keep real groups on the Loader input; flatten only for ownership/count evidence.
const leaves = (rows) => rows.flatMap((row) => row.group === true && Array.isArray(row.config) ? leaves(row.config) : [row]);
const npm = (args) => execNpm(['--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error', ...args], { cwd: project, env: isolatedEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const enterpriseDir = join(project, 'node_modules', '@heluo', 'forge-enterprise');
const engineeringDir = join(project, 'node_modules', '@heluo', 'forge-engineering');
const skillsManagerDir = join(project, 'node_modules', '@heluo', 'forge-skills-manager');
const intact = () => readFileSync(join(project, 'user-file.txt'), 'utf8') === 'user-workspace-marker\n' && readFileSync(join(project, 'user-notes', 'notes.md'), 'utf8') === '# 用户笔记\n';
const statusAtStart = execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' });
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** Move the exact peer set together without asking npm to ignore stale peers. */
function replaceBundleSet(label, base, engineering, skillsManager) {
  npm(['uninstall', engineeringPackage, skillsManagerPackage]);
  record(`${label}-withdraws-consumers-before-replacing-base`, existsSync(enterpriseDir)
    && !existsSync(engineeringDir) && !existsSync(skillsManagerDir) && intact());
  npm(['install', base.tarball]);
  record(`${label}-installs-base-before-consumers`, readManifest(enterpriseDir).version === base.manifest.version
    && !existsSync(engineeringDir) && !existsSync(skillsManagerDir) && intact());
  npm(['install', engineering.tarball, skillsManager.tarball]);
}

async function loaderYaml(host) {
  const include = '@deepseek-ai/cordis-plugin-include';
  const { entryListSchema } = await import(pathToFileURL(host.resolve(include)).href);
  const yaml = createRequire(host.resolve(`${include}/package.json`))('js-yaml');
  return (text) => yaml.load(text, { schema: entryListSchema }) ?? [];
}

async function probeCompactionDefaults(host, profileRows) {
  const load = name => import(pathToFileURL(host.resolve(name)).href);
  const [{ Context }, { default: Loader }, { default: Group }, { createScope }] =
    await Promise.all([
      load('@deepseek-ai/cordis'), load('@deepseek-ai/cordis-plugin-loader'), load('@deepseek-ai/cordis-plugin-group'),
      load('@deepseek-ai/dsh-scope'),
    ]);
  const budgetRow = profileRows.find(row => row.id === 'heluo-compaction-defaults');
  if (!budgetRow) throw new Error(`installed ${profile} lacks heluo-compaction-defaults`);
  const requireEnterprise = createRequire(join(enterpriseDir, 'package.json'));
  const budgetUrl = pathToFileURL(requireEnterprise.resolve(budgetRow.name)).href;
  const compactionName = '@deepseek-ai/dsh-compaction-basic';
  const registryName = '@deepseek-ai/dsh-agent-preset-registry';
  const startup = profileRows.filter(row => !row.disabled && (row.name === compactionName || row.name === registryName));
  const rootCompaction = startup.find(row => row.name === compactionName);
  const registry = startup.find(row => row.name === registryName);
  if (profile === 'sdk' && !rootCompaction) throw new Error('installed sdk lacks a root Basic compaction entry');
  if (!startup.length || startup.some(row => row.inject?.loader?.await !== true)) {
    throw new Error(`installed ${profile} lacks Loader readiness for compaction startup`);
  }
  const presetRows = registry ? profileRows.filter(row => row.name === '@deepseek-ai/dsh-agent-preset' && !row.disabled) : [];
  if (registry && !presetRows.some(row => row.config.id === registry.config.default)) {
    throw new Error(`installed ${profile} lacks the active default preset`);
  }
  const compactionPresets = presetRows.map(preset => {
    const group = preset.config.plugins.find(row => row.group && row.config.some(child => child.name === compactionName));
    if (!group) throw new Error(`installed ${profile} preset ${preset.config.id} lacks a Basic compaction group`);
    // Keep the profile's own compaction configuration and isolation. The other preset tools need a full host.
    const compaction = { ...group, config: group.config.filter(row => row.name === compactionName) };
    return { ...preset, config: { ...preset.config, plugins: [compaction] } };
  });

  async function readBudgets(overrides = {}) {
    const ctx = new Context();
    try {
      const baseUrl = pathToFileURL(host.resolve('@deepseek-ai/dsh/package.json')).href;
      await ctx.plugin(Loader, { baseUrl }).await();
      ctx.loader.builtins.group = Group;
      for (const name of ['llm', 'tokenMeter', 'sessions', 'agents']) ctx.provide(name, {});
      ctx.provide('sessionProjections', { register: () => ({}) });
      const rows = structuredClone([...startup, ...compactionPresets, { ...budgetRow, name: budgetUrl, ...overrides }]);
      await ctx.loader.root.update(rows);
      await ctx.loader.await();
      const read = engine => engine ? [engine.config.headroomTokens, engine.config.maxTokens] : null;
      const budgets = new Map();
      if (rootCompaction) budgets.set('root', read(ctx.get('compaction')));
      if (!registry) return budgets;
      const presets = ctx.get('agentPresets');
      if (!presets) throw new Error(`installed ${profile} preset registry did not start`);
      for (const { config: { id } } of compactionPresets) {
        const agent = createScope(ctx, {});
        try {
          await presets.mount(agent.ctx, id);
          budgets.set(`preset/${id}`, read(presets.serviceFor(agent, 'compaction')));
        } finally {
          await agent.dispose();
        }
      }
      return budgets;
    } finally {
      await ctx.fiber.dispose();
    }
  }

  const enabledBudgets = await readBudgets();
  const disabledBudgets = await readBudgets({ disabled: true });
  const invalidBudgets = await readBudgets({ config: { ...budgetRow.config, maxTokens: -1 } });
  for (const [id, enabled] of enabledBudgets) {
    const disabled = disabledBudgets.get(id);
    const invalid = invalidBudgets.get(id);
    record(`installed-compaction-defaults-can-be-disabled/${id}`,
      enabled?.[0] === 32_000 && enabled[1] === 12_000 && disabled?.[0] === 65_536 && disabled[1] === 65_536,
      { profile, enabled, disabled });
    record(`installed-invalid-compaction-defaults-leave-the-host-budget/${id}`,
      invalid?.[0] === 65_536 && invalid[1] === 65_536, { profile, invalid });
  }
}

async function activateInstalled(label, host) {
  const load = (name) => import(pathToFileURL(host.resolve(name)).href);
  const [{ Context }, { default: Loader }, { default: Group }, { default: SystemPrompt }, { default: Tools }, boot] = await Promise.all([
    load('@deepseek-ai/cordis'), load('@deepseek-ai/cordis-plugin-loader'), load('@deepseek-ai/cordis-plugin-group'),
    load('@deepseek-ai/dsh-system-prompt'), load('@deepseek-ai/dsh-tools'), load('@deepseek-ai/dsh-app-boot'),
  ]);
  const { PluginPackages, composeEntries, createRuntimeResolution, loadProfileDirectory } = boot;
  const installAnchor = host.resolve('@deepseek-ai/dsh/package.json');
  const profileInfo = loadProfileDirectory('dsh', project, installAnchor);
  if (profileInfo.skippedBundles.length > 0) throw new Error(`${label}: native profile skipped installed bundles`);
  const owners = new Map(profileInfo.layers.map((layer) => [layer.packageName, {
    dir: realpathSync(layer.packageDir),
    entries: composeEntries([layer.patches]),
    require: createRequire(join(layer.packageDir, 'package.json')),
  }]));
  const enterprise = owners.get(basePackage);
  const engineering = owners.get(engineeringPackage);
  const skillsManager = owners.get(skillsManagerPackage);
  const engineeringInstalledPath = engineering.dir;
  const enterprisePatch = { inserted: leaves(enterprise.entries) };
  const engineeringPatch = { inserted: leaves(engineering.entries) };
  const skillsManagerPatch = { inserted: leaves(skillsManager.entries) };
  const patch = { inserted: leaves(composeEntries(profileInfo.layers.map(({ patches }) => patches))) };
  const expectedBaseVersion = readManifest(enterprise.dir).version;
  const ctx = new Context();
  let unloaded = false;
  try {
    const resolution = await createRuntimeResolution({ installAnchor, home: isolatedEnv.DSH_HOME, profile: profileInfo });
    await ctx.plugin(PluginPackages, { resolution }).await();
    const strictlyInside = (dir, path) => {
      const rel = relative(dir, path);
      return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    };
    const resolvedFrom = (name, dir) => resolution.entries.some(({ name: resolvedName, scope, packageDir }) => (
      name === resolvedName && scope === 'profile' && strictlyInside(dir, realpathSync(packageDir))
    ));
    record(`${label}-native-runtime-resolves-bundled-members`, [...owners].every(([, owner]) =>
      Object.keys(readManifest(owner.dir).dependencies ?? {}).every((name) => resolvedFrom(name, owner.dir))));
    record(`${label}-downstreams-pin-selected-base`, [engineering, skillsManager].every((owner) => {
      const pkg = readManifest(owner.dir);
      return pkg.peerDependencies?.[basePackage] === expectedBaseVersion
        && pkg.peerDependenciesMeta?.[basePackage]?.optional !== true
        && owner.entries.every((row) => row.group === true && row.inject?.forgeEnterpriseBase === true
          && row.inject?.[`forgeEnterpriseBase@${expectedBaseVersion}`] === true)
        && !existsSync(join(owner.dir, 'node_modules', basePackage));
    }));
    ctx.provide('profileContext', {
      name: profileInfo.name, dir: profileInfo.dir, patchPath: profileInfo.patchPath, installAnchor,
      cwd: project, home: isolatedEnv.DSH_HOME, startedBundles: [...owners.keys()], overlays: [],
    });
    await ctx.plugin(SystemPrompt, {}).await();
    await ctx.plugin(Tools, {}).await();
    await ctx.plugin(Loader, { baseUrl: pathToFileURL(join(project, 'package.json')).href }).await();
    ctx.loader.builtins.group = Group;
    // 正式企业研发 Skill 入口声明 `inject: ['skills']`：真实宿主里该服务由 Skill 能力提供，
    // 这个最小夹具没有它。给一份"只记录注册"的最小服务，入口才能真正进入 ACTIVE，并顺带
    // 证明"装上就有入口可枚举"（AC-1）——而不是被 inject 挡在 PENDING 冒充通过或冒充失败。
    const skillProviders = new Map();
    ctx.provide('skills', {
      registerProvider: (create) => {
        const provider = create({ invalidate() {}, signal: AbortSignal.timeout(300000) });
        skillProviders.set(provider.name, provider);
        return () => skillProviders.delete(provider.name);
      },
      register: (entry) => {
        const at = skillProviders.size;
        skillProviders.set(`direct-${at}-${entry?.name ?? 'unknown'}`, entry);
        return () => skillProviders.delete(`direct-${at}-${entry?.name ?? 'unknown'}`);
      },
    });
    const managerRoutes = new Map();
    ctx.provide('sessions', { list: () => [] });
    ctx.provide('connection', { fetch: { register(route) {
      if (managerRoutes.has(route.path)) throw new Error('duplicate manager route');
      managerRoutes.set(route.path, route);
      return () => managerRoutes.delete(route.path);
    } } });
    const resolved = [...owners.values()].flatMap((owner) => leaves(owner.entries).map((row) => {
      // Resolve inserted rows from the owning tarball. Suite members keep their
      // package names; the owner's own node_modules supplies the nested copy.
      const path = realpathSync(row.name.startsWith('file:') ? fileURLToPath(row.name) : owner.require.resolve(row.name));
      if (!strictlyInside(owner.dir, path)) throw new Error(`member escaped installed tarball: ${row.name}`);
      return { id: row.id, name: row.name, entry: relative(owner.dir, path) };
    }));
    const downstream = [...engineering.entries, ...skillsManager.entries];
    const downstreamIds = new Set(leaves(downstream).map(({ id }) => id));
    const downstreamRows = () => [...ctx.loader.entries()].filter(({ options }) => downstreamIds.has(options.id));
    const downstreamTools = () => ctx.get('tools').definitions().filter(({ name }) => /^forge_(?:devops|gitee)_/u.test(name));
    // All packages are present; placing the actual group rows first proves that
    // package resolution alone cannot expose the tools, routes, or skill.
    await ctx.loader.root.update(structuredClone(downstream));
    await ctx.loader.await();
    record(`${label}-downstreams-wait-without-mounted-base`, ctx.get('forgeEnterpriseBase') === undefined
      && downstreamRows().length === 0 && downstreamTools().length === 0 && skillProviders.size === 0 && managerRoutes.size === 0);
    // Preserve all native row config, including versioned group injection and
    // the sole policy catalog. Override only the storage path, not the provider.
    const baseRows = enterprise.entries.map((row) => row.id === 'heluo-credentials-keychain'
      ? { ...row, config: { ...row.config, storeDirectory: join(dir, 'activation-store') } }
      : row);
    await ctx.loader.root.update(structuredClone([...baseRows, ...downstream]));
    await ctx.loader.await();
    record(
      `${label}-patch-mounts-base-and-overlay`,
      patch.inserted.length === 12 && new Set(patch.inserted.map((row) => row.id)).size === 12
        && resolved.length === 12 && new Set(resolved.map((row) => row.id)).size === 12,
      { ids: patch.inserted.map((row) => row.id) },
    );
    const baseIds = enterprisePatch.inserted.map((row) => row.id);
    const engineeringIdsAll = engineeringPatch.inserted.map((row) => row.id);
    const skillsManagerIds = skillsManagerPatch.inserted.map((row) => row.id);
    const engineeringOnlyIds = ['heluo-engineering-ui', 'heluo-issue-delivery-skill', 'forge-devops', 'heluo-gitee'];
    const baseOnlyIds = ['heluo-credentials-keychain', 'heluo-policy', 'heluo-iam', 'heluo-brand', 'heluo-compaction-defaults', 'heluo-enterprise-base', 'heluo-enterprise-management'];
    record(
      `${label}-layers-are-disjoint`,
      baseIds.length === baseOnlyIds.length && baseOnlyIds.every((id) => baseIds.includes(id))
        && engineeringIdsAll.length === engineeringOnlyIds.length && engineeringOnlyIds.every((id) => engineeringIdsAll.includes(id))
        && skillsManagerIds.length === 1 && skillsManagerIds[0] === 'heluo-skills-manager',
      { baseIds, engineeringIds: engineeringIdsAll, skillsManagerIds },
    );
    // Report actual fiber phases; do not mistake a configured row blocked by
    // a missing injection for a mounted plugin.
    const phases = [];
    for (const { id } of patch.inserted) {
      const fiber = [...ctx.loader.entries()].find((entry) => entry.options.id === id)?.fiber;
      let error;
      if (fiber !== undefined && fiber.state !== 2) {
        try {
          await fiber.await();
        } catch (failure) {
          error = failure?.message ?? String(failure);
        }
      }
      phases.push({ id, phase: fiber?.state, ...(error === undefined ? {} : { error }) });
    }
    const mounted = ['credentials', 'policy', 'iam', 'devops', 'gitee'].every((key) => ctx.get(key) !== undefined);
    const suiteMembers = [
      ['forge-devops', '@heluo/forge-devops'],
      ['heluo-gitee', '@heluo/forge-gitee'],
    ];
    const anchored = await Promise.all(suiteMembers.map(async ([id, packageName]) => {
      const entry = downstreamRows().find(({ options }) => options.id === id);
      const expected = pathToFileURL(join(engineeringInstalledPath, 'node_modules', packageName, 'src/index.mjs')).href;
      // The row keeps its package name for plugin-page identity; the module still
      // comes from the exact embedded Host file, not a bare fallback.
      return entry?.options.name === packageName && entry.moduleNamespace === await import(expected);
    }));
    record(`${label}-suite-members-mount-from-own-tarball`, anchored.every(Boolean), { ids: suiteMembers.map(([id]) => id), anchored });
    // Plugin-page identity: a path-shaped row name is rewritten to an absolute
    // file URL and loses package metadata, so the page falls back to that path.
    const suiteMeta = suiteMembers.map(([, packageName]) => [packageName,
      ctx.get('pluginPackages').metaOf(packageName, pathToFileURL(join(engineeringInstalledPath, 'package.json')).href)]);
    record(`${label}-suite-members-expose-package-meta`,
      suiteMeta.every(([, meta]) => meta?.title !== undefined), { meta: suiteMeta.map(([name, meta]) => ({ name, title: meta?.title })) });
    const baseStatus = ctx.get('forgeEnterpriseBase');
    record(`${label}-real-loader-instantiates-members`, mounted && phases.every((entry) => entry.phase === 2 /* FiberState.ACTIVE */),
      { resolved, phases, fixture: 'isolated credential store with synthetic data; no enterprise identity or network' });
    record(`${label}-base-is-ready-without-managed-receipt`, baseStatus?.version === expectedBaseVersion
      && baseStatus.profile === profileInfo.name && baseStatus.contractVersion === 1 && baseStatus.packageName === basePackage
      && ctx.get(`forgeEnterpriseBase@${expectedBaseVersion}`) === baseStatus
      && ctx.get('forgeManagedProtection')?.state === 'unverified');
    record(`${label}-skills-manager-mounted`, managerRoutes.has('/api/forge-skills-manager/nacos/list') && skillProviders.has('dsh-skills-manager-external'));
    let dynamicallyBoundIam;
    const iamBinding = ctx.inject(['iam'], (services) => { dynamicallyBoundIam = services.iam; });
    await iamBinding.await();
    record(`${label}-independent-skills-manager-shares-iam-host`, dynamicallyBoundIam === ctx.get('iam') && typeof dynamicallyBoundIam?.getView === 'function');
    await iamBinding.dispose();
    // AC-1：装上之后 Skill 入口必须**可枚举**（摘要 + 按需正文），而不是"装上了却静默无入口"。
    const skillProvider = skillProviders.get('enterprise-clauses');
    const listed = skillProvider === undefined ? [] : await skillProvider.list();
    const skillBody = skillProvider === undefined ? undefined : await skillProvider.get('enterprise-issue-delivery');
    record(
      `${label}-issue-delivery-skill-discoverable`,
      listed.length === 1
        && listed[0].name === 'enterprise-issue-delivery'
        && listed[0].invocation?.modelInvocable === true
        && typeof skillBody?.content === 'string'
        && skillBody.content.includes('单 Issue 可信待验收交付'),
      { providers: [...skillProviders.keys()], listed: listed.map((entry) => ({ name: entry.name, invocation: entry.invocation })) },
    );
    // D-1：候选把宿主校验的字段带齐（source/rank/provider/locator），并按需给正文路径；
    // 发现面不含正文——正文只在 `get()` 时取，避免一次装配把全部条款读进上下文。
    // 每项都按 AC-2 的判据逐条核对，而不是只看第一条。
    const candidate = listed.length === 1 ? listed[0] : undefined;
    if (label === 'install') {
      record(
        'installed-skill-candidate-shape',
        listed.length === 1
          && listed.every((entry) => typeof entry.source === 'string' && entry.source.length > 0
            && entry.resourceBase?.kind === 'directory'
            && typeof entry.resourceBase.path === 'string'
            && entry.resourceBase.path === join(engineeringInstalledPath, 'skills', 'issue-delivery')
            && !('content' in entry)
            && typeof entry.invocation?.modelInvocable === 'boolean'
            && typeof entry.invocation?.userInvocable === 'boolean')
          && candidate.source === 'bundled'
          && candidate.rank === 600
          && candidate.provider === 'enterprise-clauses'
          && candidate.locator?.clause === 'issue-delivery'
          && typeof candidate.path === 'string'
          && candidate.path.endsWith(`${sep}SKILL.md`)
          && existsSync(candidate.path),
        { candidate: candidate === undefined ? null : { ...candidate, metadata: undefined } },
      );
    }
    // 宿主拿 list() 的候选直接 get()：不要求调用方自己拆 name/locator；正文与按名取一致。
    const byCandidate = skillProvider === undefined || candidate === undefined ? undefined : await skillProvider.get(candidate);
    if (label === 'install') {
      record(
        'installed-skill-get-by-candidate',
        typeof byCandidate?.content === 'string'
          && byCandidate.content === skillBody?.content
          && byCandidate.content.includes('单 Issue 可信待验收交付'),
        { bytes: byCandidate?.content?.length ?? 0 },
      );
    }
    if (label === 'install') {
      const enterpriseManifest = JSON.parse(readFileSync(join(enterpriseDir, 'package.json'), 'utf8'));
      const engineeringManifest = JSON.parse(readFileSync(join(engineeringDir, 'package.json'), 'utf8'));
      const skillsManagerManifest = JSON.parse(readFileSync(join(skillsManagerDir, 'package.json'), 'utf8'));
      const members = [
        ...Object.keys(enterpriseManifest.dependencies ?? {}),
        ...(enterpriseManifest.bundledDependencies ?? []),
        ...Object.keys(engineeringManifest.dependencies ?? {}),
        ...(engineeringManifest.bundledDependencies ?? []),
        ...Object.keys(skillsManagerManifest.dependencies ?? {}),
        ...(skillsManagerManifest.bundledDependencies ?? []),
      ];
      record('enterprise-does-not-bundle-skills-manager', !members.includes('@heluo/forge-skills-manager')
        && !Object.keys(enterpriseManifest.dependencies ?? {}).includes('@heluo/forge-skills-manager')
        && !enterpriseManifest.bundledDependencies?.includes('@heluo/forge-skills-manager'), { members });
      record('legacy-sdd-member-retired', !members.includes('@heluo/forge-sdd'), { members });
    }
    const policy = ctx.get('policy');
    const iam = ctx.get('iam');
    record(`${label}-services-queryable`, policy !== undefined && Array.isArray(policy.actions()) && iam !== undefined && typeof iam.getView === 'function' && iam.getView() !== undefined);
    const activeTools = downstreamTools().length;
    ctx.loader.remove('heluo-iam');
    await ctx.loader.await();
    record(`${label}-loss-of-iam-unmounts-downstreams`, activeTools > 0
      && ctx.get('forgeEnterpriseBase') === undefined && ctx.get(`forgeEnterpriseBase@${expectedBaseVersion}`) === undefined
      && ctx.get('policy') !== undefined && ctx.get('credentials') !== undefined
      && ctx.get('devops') === undefined && ctx.get('gitee') === undefined
      && downstreamRows().length === 0 && downstreamTools().length === 0 && skillProviders.size === 0 && managerRoutes.size === 0,
    { activeTools, remainingDownstreamRows: downstreamRows().length, registeredProviders: skillProviders.size, registeredRoutes: managerRoutes.size });
    // Removing actual Loader rows must own and remove registrations, not merely files.
    await ctx.loader.root.update([]);
    await ctx.loader.await();
    unloaded = ['credentials', 'policy', 'iam', 'devops', 'gitee', 'forgeEnterpriseBase', 'forgeManagedProtection'].every((key) => ctx.get(key) === undefined);
    record(`${label}-loader-unload-clears-registrations`, unloaded);
    record(`${label}-loader-unload-clears-skill-providers`, skillProviders.size === 0, { providers: [...skillProviders.keys()] });
    record(`${label}-loader-unload-clears-manager-routes`, managerRoutes.size === 0);
  } finally {
    await ctx.fiber.dispose();
  }
  if (!unloaded) throw new Error(`${label}: lifecycle cleanup was not proven`);
}

function dump(patches) {
  const layers = patches === undefined || patches === null ? [] : (Array.isArray(patches) ? patches : [patches]);
  const args = ['--profile', profile];
  for (const layer of layers) args.push('--patch', layer);
  args.push('--dump-config');
  return spawnSync(dsh, args, { cwd: project, env: isolatedEnv, encoding: 'utf8' });
}

mkdirSync(isolatedHome);
mkdirSync(join(project, 'user-notes'), { recursive: true });
writeFileSync(join(project, 'package.json'), `${JSON.stringify({
  name: 'rehearsal-project', private: true, dsh: { profile: { bundles: [basePackage, engineeringPackage, skillsManagerPackage] } },
})}\n`);
writeFileSync(join(project, 'user-file.txt'), 'user-workspace-marker\n');
writeFileSync(join(project, 'user-notes', 'notes.md'), '# 用户笔记\n');
writeFileSync(join(dir, 'empty-npmrc'), '');
try {
  const version = spawnSync(dsh, ['--version'], { cwd: project, env: isolatedEnv, encoding: 'utf8' });
  if (version.status !== 0) throw new Error(`DSH unavailable: ${version.error?.message ?? version.stderr}`);
  evidence.env.dshVersion = version.stdout.trim();
  evidence.env.npmVersion = execNpm(['--version'], { encoding: 'utf8' }).trim();
  evidence.env.sourceHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  evidence.env.sourceState = 'uncommitted shared implementation; git HEAD is not a release commit';
  evidence.env.targetVersion = readFileSync(join(repo, '.dsh-version'), 'utf8').trim();
  const host = createRequire(pathToFileURL(hostLocation.anchor));
  evidence.env.sdkLayout = hostLocation.kind;
  const toolsManifest = JSON.parse(readFileSync(host.resolve('@deepseek-ai/dsh-tools/package.json'), 'utf8'));
  evidence.env.sdkVersion = toolsManifest.version;
  evidence.env.targetVerified = toolsManifest.version === evidence.env.targetVersion;
  evidence.env.targetStatus = evidence.env.targetVerified ? 'tested' : 'NOT RUN: installed SDK differs from target baseline';
  record('dsh-available', true, evidence.env);
  // This rehearsal checks composition with synthetic credentials, not production storage.
  const first = buildEnterpriseBundle({ destination: join(dir, 'pack-v1') });
  const engineeringFirst = buildBundle({ entry: '@heluo/forge-engineering', destination: join(dir, 'pack-v1-engineering') });
  const skillsManagerFirst = buildBundle({ entry: '@heluo/forge-skills-manager', destination: join(dir, 'pack-v1-skills-manager') });
  evidence.artifact = {
    sha256: sha256(first.tarball),
    members: first.members,
    files: first.packed.length,
    version: first.manifest.version,
    engineering: {
      sha256: sha256(engineeringFirst.tarball),
      members: engineeringFirst.members,
      files: engineeringFirst.packed.length,
      version: engineeringFirst.manifest.version,
    },
    skillsManager: {
      sha256: sha256(skillsManagerFirst.tarball),
      members: skillsManagerFirst.members,
      files: skillsManagerFirst.packed.length,
      version: skillsManagerFirst.manifest.version,
    },
    storage: 'synthetic fixture; production storage not verified',
  };
  npm(['install', first.tarball, engineeringFirst.tarball, skillsManagerFirst.tarball]);
  const installed = JSON.parse(readFileSync(join(enterpriseDir, 'package.json'), 'utf8'));
  const installedEngineering = JSON.parse(readFileSync(join(engineeringDir, 'package.json'), 'utf8'));
  const installedSkillsManager = JSON.parse(readFileSync(join(skillsManagerDir, 'package.json'), 'utf8'));
  record('install-v1-with-patch-and-workspace-intact', installed.version === first.manifest.version && installedEngineering.version === engineeringFirst.manifest.version && installedSkillsManager.version === skillsManagerFirst.manifest.version && intact());
  const closure = [
    ...auditReleaseClosure(enterpriseDir, { allowInstalledBinLinks: true }),
    ...auditReleaseClosure(engineeringDir, { allowInstalledBinLinks: true }),
    ...auditReleaseClosure(skillsManagerDir, { allowInstalledBinLinks: true }),
  ];
  record('installed-final-tarball-closure', closure.length === 0, { errors: closure, isolatedEmptyCache: true, registryUnreachable: true });
  const installedIamCli = join(enterpriseDir, 'node_modules', '@heluo', 'forge-iam', 'bin', 'heluo-forge.mjs');
  const provision = spawnSync('node', [
    installedIamCli, 'client-secret', 'set', '--issuer', 'https://iam.corp.example',
    '--client-id', 'forge-console', '--method', 'client_secret_post', '--ref', 'enterprise-oidc',
  ], {
    cwd: project,
    env: { ...isolatedEnv, HELUO_FORGE_STORE_DIRECTORY: join(dir, 'provisioning-store') },
    encoding: 'utf8',
    input: 'synthetic-client-secret-for-rehearsal',
  });
  record('installed-iam-client-secret-provision', provision.status === 0
    && provision.stdout === '已预置 IAM 客户端密钥。\n' && provision.stderr === '');
  const base = dump();
  const patched = dump([
    join(enterpriseDir, 'cordis.patch.yml'),
    join(engineeringDir, 'cordis.patch.yml'),
    join(skillsManagerDir, 'cordis.patch.yml'),
  ]);
  const parseRows = await loaderYaml(host);
  const baselineRows = new Map(parseRows(base.stdout ?? '').map((row) => [row.id, row]));
  const patchedRows = parseRows(patched.stdout ?? '');
  const patchedById = new Map(patchedRows.map((row) => [row.id, row]));
  const present = officialRows.filter((id) => baselineRows.has(id));
  record('installed-patch-disables-official-rows', base.status === 0 && patched.status === 0 && present.length > 0
    && present.every((id) => patchedById.get(id)?.disabled === true && baselineRows.get(id).disabled !== true),
  { present, absent: officialRows.filter((id) => !baselineRows.has(id)), note: 'dump proves composition only; absent rows are NOT disabled' });
  // Sections show who inserted a row; official sections merely modified by a
  // Forge patch are not Forge-owned. Parse the sections with the Loader dialect.
  const sections = (patched.stdout ?? '').split(/(?=^# == )/mu)
    .filter((section) => {
      const heading = section.split('\n', 1)[0];
      return heading.startsWith('# == ') && heading.includes('cordis.patch.yml') && !heading.includes('patched by');
    })
    .map(parseRows);
  const leavesByLayer = sections.map(leaves);
  const ownerCounts = (id) => leavesByLayer.map((list) => list.filter((row) => row.id === id).length);
  const policyRows = leavesByLayer.map((layer) => layer.filter(({ id, name }) => id === 'heluo-policy' || name === '@heluo/forge-policy'));
  const actions = policyRows[0]?.[0]?.config?.catalog?.map(({ action }) => action);
  const expectedActions = [
    'gitee.issue.write', 'gitee.pr.write', 'change.clarification.write',
    'gitee.review.publish', 'gitee.git.push', 'gitee.review.record',
  ];
  record(
    'installed-patch-independent-manager-and-policy-union',
    patched.status === 0 && sections.length === 3
      && policyRows.map((rows) => rows.length).join() === '1,0,0' && actions?.join() === expectedActions.join()
      && ownerCounts('heluo-skills-manager').join() === '0,0,1'
      && ['forge-devops', 'heluo-gitee', 'heluo-engineering-ui', 'heluo-issue-delivery-skill'].every((id) => ownerCounts(id).join() === '0,1,0')
      && sections.slice(1).every((roots) => roots.every((row) => row.group === true && row.inject?.forgeEnterpriseBase === true))
      && !sections.flat().some(({ isolate }) => isolate !== undefined)
      && !leavesByLayer.flat().some(({ isolate }) => isolate !== undefined),
    { sections: sections.length, policyRows: policyRows.map((rows) => rows.length), actions, managerRows: ownerCounts('heluo-skills-manager') },
  );
  await probeCompactionDefaults(host, patchedRows);
  await activateInstalled('install', host);
  const upgraded = buildEnterpriseBundle({ destination: join(dir, 'pack-v2'), version: '0.1.1' });
  const engineeringUpgraded = buildBundle({ entry: '@heluo/forge-engineering', destination: join(dir, 'pack-v2-engineering'), version: '0.1.1' });
  const skillsManagerUpgraded = buildBundle({ entry: '@heluo/forge-skills-manager', destination: join(dir, 'pack-v2-skills-manager'), version: '0.1.1' });
  replaceBundleSet('upgrade', upgraded, engineeringUpgraded, skillsManagerUpgraded);
  await activateInstalled('upgrade', host);
  record('upgrade-to-0.1.1-keeps-composition-and-workspace', JSON.parse(readFileSync(join(enterpriseDir, 'package.json'), 'utf8')).version === '0.1.1' && JSON.parse(readFileSync(join(engineeringDir, 'package.json'), 'utf8')).version === '0.1.1' && JSON.parse(readFileSync(join(skillsManagerDir, 'package.json'), 'utf8')).version === '0.1.1' && intact());
  replaceBundleSet('rollback', first, engineeringFirst, skillsManagerFirst);
  await activateInstalled('rollback', host);
  record('rollback-to-0.1.0-keeps-composition-and-workspace', JSON.parse(readFileSync(join(enterpriseDir, 'package.json'), 'utf8')).version === first.manifest.version && JSON.parse(readFileSync(join(engineeringDir, 'package.json'), 'utf8')).version === engineeringFirst.manifest.version && JSON.parse(readFileSync(join(skillsManagerDir, 'package.json'), 'utf8')).version === skillsManagerFirst.manifest.version && intact());
  npm(['uninstall', '@heluo/forge-enterprise', '@heluo/forge-engineering', '@heluo/forge-skills-manager']);
  // SDD 退役后 bin 链接也应消失；路径按安装位置就地计算，不依赖已删除的变量。
  const retiredBin = join(project, 'node_modules', '.bin', process.platform === 'win32' ? 'forge-sdd.cmd' : 'forge-sdd');
  record('uninstall-removes-packages-and-keeps-workspace', !existsSync(enterpriseDir) && !existsSync(engineeringDir) && !existsSync(skillsManagerDir) && !existsSync(retiredBin) && intact());
  record('repository-working-tree-untouched', execFileSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }) === statusAtStart, { note: 'concurrent edits in shared worktree may invalidate this snapshot' });
} catch (error) {
  record('rehearsal-exception', false, { error: error.message });
} finally {
  writeFileSync(join(dir, 'install-rehearsal.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`rehearsal: ${evidence.steps.filter((step) => step.ok).length}/${evidence.steps.length} steps ok`);
  console.log(`rehearsal: evidence ${join(dir, 'install-rehearsal.json')}`);
  if (!evidence.ok) process.exitCode = 1;
}
