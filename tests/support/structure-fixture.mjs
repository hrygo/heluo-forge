import { readFile, readdir } from 'node:fs/promises';
import { structuralProblems } from '../../packages/forge-plugin-skills-manager/scripts/structure.mjs';

const sources = (await readdir(new URL('../../packages/forge-plugin-skills-manager/src/', import.meta.url))).filter(name => name.endsWith('.ts'));
export const files = Object.fromEntries(await Promise.all(sources.map(async name => [name, await readFile(new URL(`../../packages/forge-plugin-skills-manager/src/${name}`, import.meta.url), 'utf8')])));
files['bundle.js'] = await readFile(new URL('../../packages/forge-plugin-skills-manager/lib/client.js', import.meta.url), 'utf8');

export const baselineProblems = structuralProblems(files);
export const problemCounts = problems => {
  const counts = new Map();
  for (const problem of problems) {
    const key = problem.replace(/\.ts:\d+:/g, '.ts:');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
};

export function fixture() {
  const anchors = [1, 2, 3, 4, 5].map(section => `/*! §${section} fixture */`);
  return {
    'index.ts': 'export function apply() {}',
    'core.ts': 'import { createManagerStateStore } from "./manager-state.js"; const managerState = createManagerStateStore();',
    'installations.ts': '', 'nacos.ts': '', 'git-repos.ts': '', 'providers.ts': '', 'http.ts': '', 'action-tools.ts': '',
    'manager-state.ts': 'export function createManagerStateStore() { return { update() {} }; }',
    'install-operations.ts': 'export function createInstallOperations() { return { enqueue() {} }; } export const operationLimit = 32;',
    'client-operations.ts': 'export function createClientOperations(send) { return { request: send }; }',
    'api-errors.ts': `export function readApiFailure(payload) { return { code: payload.code, message: payload.error, outcome: payload.outcome }; }
      export function normalizeApiFailure(payload) { return { details: readApiFailure(payload) }; }
      export function failureDetails(payload) { return payload.details; }
      export function isConfirmedRejection(payload) { return payload.details.outcome === "rejected"; }
      export function decodeOperationOutcome(payload) { const details = readApiFailure(payload); return { details }; }`,
    'upgrade-confirm.ts': '',
    'nacos-ui.ts': 'export function createNacosUI() { return {}; }',
    'nacos-detail.ts': '', 'nacos-styles.ts': '',
    'git-repos-ui.ts': 'export function createGitReposUI() { return {}; }',
    'git-repos-styles.ts': '',
    'client.ts': `import { normalizeApiFailure } from "./api-errors.js";
      import { createClientOperations } from "./client-operations.js";
      import { createNacosUI } from "./nacos-ui.js";
      ${anchors[0]}
      const DICT = {};
      function projection(value) { return value.name; }
      ${anchors[1]}
      function parseApiResponse(response) { return response.json(); }
      function callApi(path) { return fetch(path).then(parseApiResponse); }
      ${anchors[2]}
      let localeService;
      const clientMutations = createClientOperations(callApi);
      const useRepositoryUI = createNacosUI({ Modal: Modal });
      ${anchors[3]}
      function Modal(props) { return props.children; }
      function SkillManagerView() { return clientMutations.request("/state"); }
      ${anchors[4]}
      export function apply() {}`,
    'bundle.js': `window.__ModuleLoader__.load({});\n${anchors.join('\n')}`,
  };
}

export const inSection = (text, section, insertion) => text.replace(`/*! §${section + 1}`, `${insertion}\n/*! §${section + 1}`);
