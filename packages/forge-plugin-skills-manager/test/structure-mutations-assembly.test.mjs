import test from 'node:test';
import assert from 'node:assert/strict';
import { structuralProblems } from '../scripts/structure.mjs';
import { baselineProblems, files, problemCounts } from '../../../tests/support/structure-fixture.mjs';

for (const [title, file, mutate, expected] of [
  ['entry state', 'index.ts', text => text + '\nlet cache = new Map();'],
  ['entry registers a tool inline', 'index.ts', text => text.replace(' installQueryTools(ctx,', ' ctx.tools.register({});\n installQueryTools(ctx,')],
  ['entry calls an unregistered installer', 'index.ts', text => text.replace(' installQueryTools(ctx,', ' installNothing(ctx, {});\n installQueryTools(ctx,')],
  ['routes installed before query tools', 'index.ts', text => {
    const tools = text.match(/ installQueryTools\(ctx,[^\n]*\n/)[0];
    const http = text.match(/ installHttp\(ctx,[^\n]*\n/)[0];
    return text.replace(http, '@@HTTP@@').replace(tools, http).replace('@@HTTP@@', tools);
  }],
  ['query tools import the local axis', 'query-tools.ts', text => text + '\nimport { setSkillEnabled } from "./core.js";'],
  ['inventory reader installed outside the entry', 'http.ts', text => text + '\nimport { installSkillInventory } from "./providers.js"; installSkillInventory(ctx, read);'],
  ['query tools installed outside the entry', 'http.ts', text => text + '\nimport { installQueryTools } from "./query-tools.js"; installQueryTools(ctx, {});'],
  ['action tools import the local axis', 'action-tools.ts', text => text + '\nimport { setSkillEnabled } from "./core.js";'],
  ['action tools installed outside the entry', 'http.ts', text => text + '\nimport { installActionTools } from "./action-tools.js"; installActionTools(ctx, {});'],
  ['routes installed before action tools', 'index.ts', text => {
    const actions = text.match(/ installActionTools\(ctx,[^\n]*\n/)[0];
    const http = text.match(/ installHttp\(ctx,[^\n]*\n/)[0];
    return text.replace(http, '@@HTTP@@').replace(actions, http).replace('@@HTTP@@', actions);
  }],
  ['manager navigation state declared in the pure section', 'client.ts', text => text.replace('const managerNavigation = createManagerNavigation();', '').replace('/*! §2', 'const managerNavigation = createManagerNavigation();\n/*! §2'), /client symbol managerNavigation outside its section/],
  ['pure section plans navigation', 'client.ts', text => text.replace('/*! §2', 'var plannedOnce = navigationPlan(null);\n/*! §2'), /client layer §1 .* §3 navigationPlan/],
  ['pure section expands groups', 'client.ts', text => text.replace('/*! §2', 'var keysOnce = locateExpansionKeys("user", "", "", "", []);\n/*! §2'), /client layer §1 .* §3 locateExpansionKeys/],
  ['session directory selector declared in the pure section', 'client.ts', text => text.replace(/function currentSessionDirectory\([\s\S]*?\n    \}/, '').replace('/*! §2', 'function currentSessionDirectory(snapshot?: SessionSnapshot): string { return sessionWorkingDirectory(snapshot, currentSessionId(snapshot)); }\n/*! §2'), /client symbol currentSessionDirectory outside its section/],
  ['pure section matches workspaces directly', 'client.ts', text => text.replace('chooseWorkspaceSelection,', 'chooseWorkspaceSelection,matchWorkspaceRow,').replace('/*! §2', 'var matchedOnce = matchWorkspaceRow([], "");\n/*! §2'), /client layer §1 .* §3 matchWorkspaceRow/],
  ['pure section reads the session directory', 'client.ts', text => text.replace('/*! §2', 'var directoryOnce = sessionWorkingDirectory(undefined, undefined);\n/*! §2'), /client layer §1 .* §3 sessionWorkingDirectory/],
  ['pure section chooses the project workspace selection', 'client.ts', text => text.replace('/*! §2', 'var chosenOnce = chooseWorkspaceSelection([], {});\n/*! §2'), /client layer §1 .* §3 chooseWorkspaceSelection/],
  ['view wires its own conversation views', 'client.ts', text => text.replace('var repositoryUI = useRepositoryUI({', 'setupQueryToolViews(ctx, { ns: NS });\n      var repositoryUI = useRepositoryUI({'), /client layer §4 .* §5 setupQueryToolViews/],
  ['tool rows parse their own network', 'query-tool-rows.ts', text => text + '\nexport function bypass() { return fetch("/private"); }'],
  ['tool rows keep browser state', 'query-tool-rows.ts', text => text + '\nlocalStorage.setItem("skills", "enabled");'],
  ['tool rows create duplicate navigation owner', 'query-tool-rows.ts', text => text + '\nimport { createManagerNavigation } from "./manager-navigation.js"; export const dup = createManagerNavigation();', /factory createManagerNavigation belongs to client.ts/],
  ['navigation store reaches the network', 'manager-navigation.ts', text => text + '\nexport const alias = fetch;'],
  ['state inside assembly', 'index.ts', text => text.replace(' const log =', ' let hiddenSessionState = new Map();\n const log =')],
  ['constant state inside assembly', 'index.ts', text => text.replace(' const log =', ' const hiddenSessionState = new Map();\n const log =')],
  ['state transition inside assembly', 'index.ts', text => text.replace(' installHttp(ctx,', ' local.setEntryLocation("sidebar");\n installHttp(ctx,')],
  ['axis import', 'providers.ts', text => text + '\nimport { state } from "./core.js";'],
  ['axis parser shortcut', 'nacos.ts', text => text + '\nimport { parseSkillDoc } from "./core.js";'],
  ['git repos axis imports local axis', 'git-repos.ts', text => text + '\nimport { state } from "./core.js";'],
  ['git repos factory called outside entry', 'http.ts', text => text + '\nimport { createGitRepoClient } from "./git-repos.js"; createGitRepoClient({});', /factory createGitRepoClient belongs to index.ts/],
]) test(`structure guard rejects mutation: ${title}`, () => {
  const changed = mutate(files[file]);
  assert.notEqual(changed, files[file], 'mutation must change the source');
  const original = problemCounts(baselineProblems);
  const mutated = problemCounts(structuralProblems({ ...files, [file]: changed }));
  assert.ok([...mutated].some(([problem, count]) => count > (original.get(problem) ?? 0) && (!expected || expected.test(problem))), 'mutation must add its own violation');
});
