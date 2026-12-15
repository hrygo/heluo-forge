import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export const inject = ['loader', 'skills', 'tools'];

const EGM_PACKAGE = '@heluo/forge-plugin-egm';
const EGM_NAMES = [
  'egm',
  'egm-bootstrap',
  'egm-brainstorm',
  'egm-draft',
  'egm-drift-report',
  'egm-lite',
  'egm-resolve',
  'egm-review',
  'egm-review-loop',
];

async function captureCatalog(ctx) {
  const skillsService = ctx.get('skills');
  const listed = await skillsService.list();
  const egmEntries = listed.filter((entry) => EGM_NAMES.includes(entry.name));
  return {
    totalListed: listed.length,
    egmNames: egmEntries.map((entry) => entry.name).sort(),
    egmEntries: egmEntries.map((entry) => ({
      name: entry.name,
      provider: entry.provider,
      source: entry.source,
      invocation: entry.invocation,
      resourceBase: entry.resourceBase,
    })),
  };
}

export function apply(ctx) {
  setImmediate(async () => {
    const outPath = process.env.FORGE_EGM_HOST_RESULT;
    try {
      await ctx.loader.await();
      const input = JSON.parse(process.env.FORGE_EGM_HOST_INPUT ?? '{}');
      const skillsService = ctx.get('skills');
      const toolsService = ctx.get('tools');
      const entries = [...ctx.loader.entries()];
      const egmRow = entries.find(({ options }) => options.id === 'heluo-egm-skills');

      const result = {
        egmRowPresent: egmRow !== undefined,
        before: await captureCatalog(ctx),
      };

      if (input.verifySkillExecution) {
        const skillTool = toolsService.registrations.get('skill');
        const execControl = { signal: new AbortController().signal };
        // Natural language enters through the model-invocable router. The eight
        // specialists remain user-invocable only and must reject model tool calls.
        const routerLoad = await skillTool.execute({ name: 'egm' }, execControl);

        const resourceChecks = {};
        for (const entry of result.before.egmEntries) {
          const base = entry.resourceBase?.path;
          resourceChecks[entry.name] = {
            hasBase: typeof base === 'string' && existsSync(base),
            executionInstructionsReadable: typeof base === 'string'
              && existsSync(resolve(base, '../../resources/execution_instructions.md')),
            agentReadable: typeof base === 'string'
              && existsSync(resolve(base, '../../agents/zoom_out.md')),
            docsReadable: typeof base === 'string'
              && existsSync(resolve(base, '../../docs/codex.md')),
          };
        }

        const specialistModelCalls = {};
        for (const name of EGM_NAMES.filter((item) => item !== 'egm')) {
          try {
            await skillTool.execute({ name }, execControl);
            specialistModelCalls[name] = { rejected: false };
          } catch (error) {
            specialistModelCalls[name] = { rejected: true, code: error?.code ?? null };
          }
        }

        const userInvocableReads = {};
        for (const name of EGM_NAMES) {
          const loaded = await skillsService.get(name);
          userInvocableReads[name] = {
            loaded: loaded !== undefined,
            userInvocable: loaded?.invocation?.userInvocable === true,
            hasContent: typeof loaded?.content === 'string' && loaded.content.length > 0,
          };
        }

        result.execution = {
          routerLoad: {
            name: routerLoad.name,
            provider: routerLoad.provider,
            resourceBase: routerLoad.resourceBase,
            content: routerLoad.content,
          },
          resourceChecks,
          specialistModelCalls,
          userInvocableReads,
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
        const disabled = await manager.setBundleEnabled(EGM_PACKAGE, false);
        await ctx.loader.await();
        const afterDisable = await captureCatalog(ctx);
        const disabledGet = await skillsService.get('egm');

        const enabled = await manager.setBundleEnabled(EGM_PACKAGE, true);
        await ctx.loader.await();
        const afterEnable = await captureCatalog(ctx);
        const enabledGet = await skillsService.get('egm');

        result.toggle = {
          disableError: disabled?.error ?? null,
          afterDisable,
          disabledGetIsUndefined: disabledGet === undefined,
          enableError: enabled?.error ?? null,
          afterEnable,
          enabledGetPresent: enabledGet !== undefined,
        };
      }

      if (input.expectFailedEgmActivation) {
        const patchStatus = ctx.get('pluginManager')
          ? await ctx.get('pluginManager').listPlugins()
          : [];
        const egmPlugin = patchStatus.find((item) => item?.entryId?.endsWith(':heluo-egm-skills'));
        result.failedActivation = {
          egmPlugin: egmPlugin ?? null,
          egmEntries: result.before.egmNames,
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
