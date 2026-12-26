import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export const inject = ['loader', 'skills', 'tools'];

const PPT_REPORT_PACKAGE = '@heluo/forge-plugin-ppt-report';

async function captureCatalog(ctx, skillName) {
  const skillsService = ctx.get('skills');
  const listed = await skillsService.list();
  const matched = listed.filter((entry) => entry.name === skillName || entry.provider === 'ppt-report');
  return {
    totalListed: listed.length,
    skillNames: matched.map((entry) => entry.name).sort(),
    entries: matched.map((entry) => ({
      name: entry.name,
      provider: entry.provider,
      source: entry.source,
      invocation: entry.invocation,
      resourceBase: entry.resourceBase,
      metadata: entry.metadata,
    })),
  };
}

export function apply(ctx) {
  setImmediate(async () => {
    const outPath = process.env.FORGE_PPT_REPORT_HOST_RESULT;
    try {
      await ctx.loader.await();
      const input = JSON.parse(process.env.FORGE_PPT_REPORT_HOST_INPUT ?? '{}');
      const skillName = input.skillName ?? 'sample-report';
      const skillsService = ctx.get('skills');
      const toolsService = ctx.get('tools');
      const entries = [...ctx.loader.entries()];
      const pptRow = entries.find(({ options }) => options.id === 'heluo-ppt-report-skills');

      const result = {
        pptRowPresent: pptRow !== undefined,
        before: await captureCatalog(ctx, skillName),
      };

      if (input.verifySkillExecution) {
        const skillTool = toolsService.registrations.get('skill');
        const execControl = { signal: new AbortController().signal };
        const userLoad = await skillsService.get(skillName);
        const modelLoad = await skillTool.execute({ name: skillName }, execControl);

        const base = userLoad?.resourceBase?.path;
        result.execution = {
          userLoad: userLoad === undefined
            ? null
            : {
                name: userLoad.name,
                provider: userLoad.provider,
                source: userLoad.source,
                invocation: userLoad.invocation,
                resourceBase: userLoad.resourceBase,
                content: userLoad.content,
              },
          modelCallSucceeded: modelLoad !== undefined && modelLoad?.isError !== true,
          resourceChecks: {
            hasBase: typeof base === 'string' && existsSync(base),
            referencesReadable: typeof base === 'string' && existsSync(resolve(base, 'references/runtime.md')),
            scriptsReadable: typeof base === 'string' && existsSync(resolve(base, 'scripts/render_deck.py')),
            assetsReadable: typeof base === 'string' && existsSync(resolve(base, 'assets/brand/brand-profile.json')),
          },
        };
      }

      if (input.readSkillName) {
        const loaded = await skillsService.get(input.readSkillName);
        result.readSkill = loaded === undefined
          ? null
          : {
              name: loaded.name,
              provider: loaded.provider,
              source: loaded.source,
              invocation: loaded.invocation,
              content: loaded.content,
            };
      }

      if (input.toggleDisableAndEnable) {
        const manager = ctx.get('pluginManager');
        if (!manager) throw new Error('pluginManager service is required to toggle bundle');
        const disabled = await manager.setBundleEnabled(PPT_REPORT_PACKAGE, false);
        await ctx.loader.await();
        const afterDisable = await captureCatalog(ctx, skillName);
        const disabledGet = await skillsService.get(skillName);

        const enabled = await manager.setBundleEnabled(PPT_REPORT_PACKAGE, true);
        await ctx.loader.await();
        const afterEnable = await captureCatalog(ctx, skillName);
        const enabledGet = await skillsService.get(skillName);

        result.toggle = {
          disableError: disabled?.error ?? null,
          afterDisable,
          disabledGetIsUndefined: disabledGet === undefined,
          enableError: enabled?.error ?? null,
          afterEnable,
          enabledGetPresent: enabledGet !== undefined,
        };
      }

      if (input.expectFailedActivation) {
        const patchStatus = ctx.get('pluginManager')
          ? await ctx.get('pluginManager').listPlugins()
          : [];
        const pptPlugin = patchStatus.find((item) => item?.entryId?.endsWith(':heluo-ppt-report-skills'));
        result.failedActivation = {
          pptPlugin: pptPlugin ?? null,
          skillNames: result.before.skillNames,
        };
      }

      await writeFile(outPath, JSON.stringify(result, null, 2));
      process.exit(0);
    } catch (error) {
      await writeFile(outPath, JSON.stringify({ error: error?.stack ?? String(error) }, null, 2)).catch(() => {});
      console.error(error);
      process.exit(1);
    }
  });
}
