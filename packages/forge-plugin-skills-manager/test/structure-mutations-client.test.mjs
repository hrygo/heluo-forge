import test from 'node:test';
import assert from 'node:assert/strict';
import { structuralProblems } from '../scripts/structure.mjs';
import { baselineProblems, files, problemCounts } from '../../../tests/support/structure-fixture.mjs';

for (const [title, file, mutate, expected] of [
  ['git repos UI raw error decode', 'git-repos-ui.ts', text => text + '\nfunction decodeGit(error:any){return error.code||error.error}', /raw API failure read outside/],
  ['git repos UI direct fetch', 'git-repos-ui.ts', text => text + '\nconst bypass = fetch;'],
  ['git repos UI client persistence', 'git-repos-ui.ts', text => text + '\nsessionStorage.setItem("repo", "1");'],
  ['git repos UI public catalog', 'git-repos-ui.ts', text => text + '\nconst endpoint = "https://skills.sh";'],
  ['git repos styles owns network', 'git-repos-styles.ts', text => text + '\nfetch("/private");'],
  ['previously missed pure IO helper in actual client', 'client.ts', text => text.replace('/*! §2', 'function pureAgain() { const send = callApi; return send("/state"); }\n/*! §2'), /client layer §1.*§2 callApi/],
  ['previously missed decoder in actual Nacos view', 'nacos-ui.ts', text => text + '\nfunction decodeAgain(error:any){return error.code||error.error}', /raw API failure read outside/],
  ['previously missed duplicate owner in actual Nacos axis', 'nacos.ts', text => text + '\nimport {createInstallOperations} from "./install-operations.js"; const duplicate = createInstallOperations();', /factory createInstallOperations belongs to index.ts/],
  ['missing anchors', 'client.ts', text => text.replace('§3', 'section-three')],
  ['missing bundle anchors', 'bundle.js', text => text.replace('§3', 'section-three')],
  ['misplaced owned symbol', 'client.ts', text => text.replace('var localeService:', 'var moved:') + '\nlet localeService: unknown;'],
  ['bypassed IO adapter', 'client.ts', text => text + '\nfunction bypass() { return fetch("/private"); }'],
  ['second error body reader', 'client.ts', text => text + '\nfunction bypass(response: Response) { return response.json(); }'],
  ['client persistence', 'client.ts', text => text + '\nlocalStorage.setItem("skills", "enabled");'],
  ['Nacos persistence', 'nacos-ui.ts', text => text + '\nlocalStorage.setItem("skills", "enabled");'],
  ['Nacos error body reader', 'nacos-ui.ts', text => text + '\nfunction bypass(response: Response) { return response.json(); }'],
  ['Nacos network alias', 'nacos-ui.ts', text => text + '\nconst bypass = fetch;'],
  ['split view persistence', 'sidebar-entry.ts', text => text + '\nwindow["localStorage"].setItem("skills", "enabled");'],
  ['policy write bypass', 'core.ts', text => text + '\nwriteFileAtomically(managerStatePath(), "{}");'],
  ['policy write alias', 'core.ts', text => text + '\nconst policyFile = managerStatePath(); fs.writeFile(policyFile, "{}");'],
  ['second bundle', 'bundle.js', text => text + '\nwindow.__ModuleLoader__.load({});'],
  ['public discovery', 'nacos-ui.ts', text => text + '\nconst endpoint = "https://skills.sh";'],
  ['second detail network owner', 'nacos-detail.ts', text => text + '\nfetch("/private");'],
  ['detail persistence', 'nacos-detail.ts', text => text + '\nlocalStorage.setItem("skill", "enabled");'],
  ['external Markdown dependency', 'bundle.js', text => text + '\nrequire("react-markdown");'],
  ['private React internals', 'bundle.js', text => text + '\nReact.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;'],
]) test(`structure guard rejects mutation: ${title}`, () => {
  const changed = mutate(files[file]);
  assert.notEqual(changed, files[file], 'mutation must change the source');
  const original = problemCounts(baselineProblems);
  const mutated = problemCounts(structuralProblems({ ...files, [file]: changed }));
  assert.ok([...mutated].some(([problem, count]) => count > (original.get(problem) ?? 0) && (!expected || expected.test(problem))), 'mutation must add its own violation');
});
