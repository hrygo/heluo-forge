import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { structuralProblems } from '../scripts/structure.mjs';
import { files, fixture, inSection } from '../../../tests/support/structure-fixture.mjs';

test('plugin structure: thin assembly, injected axes, one client bundle and owned symbols', async () => {
  assert.deepEqual(structuralProblems(files), []);
  assert.deepEqual((await readdir(new URL('../locale/', import.meta.url))).sort(), ['en.json', 'zh.json']);
  assert.doesNotMatch(files['index.ts'], /tools\.register|create_skill/);
  // 对话查询必须保持只读：工具轴不得引用任何本地写入口（轴 import 禁令之外的第二道判据）。
  assert.doesNotMatch(files['query-tools.ts'], /create_skill|setSkillEnabled|setSourceEnabled|importSkill|createSkill|deleteSkill|restoreTrash|assignSkillCategory|setSkillNote|upgradeCatalog|installCatalog/);
  // 对话受控写轴不得包含永久删除、任意创建或修改来源根路径，且必须经由确认网关。
  assert.doesNotMatch(files['action-tools.ts'], /permanentlyDeleteTrash|createSkill|create_skill|setRootPath|browseDirectories/);
  assert.match(files['action-tools.ts'], /confirm\.ask\(/);
});

test('valid layer dependencies, injected view callbacks, normalized failures and core storage support are accepted', () => {
  assert.deepEqual(structuralProblems(fixture()), []);
});

for (const [title, file, insertion, expected, section] of [
  ['previously missed pure callApi invocation', 'client.ts', 'function pureAgain() { return callApi("/state"); }', /client layer §1.*§2 callApi/, 1],
  ['pure callApi alias chain', 'client.ts', 'function pureAgain() { const first = callApi; const second = first; return second("/state"); }', /client layer §1.*§2 callApi/, 1],
  ['pure callApi assignment alias', 'client.ts', 'function pureAgain() { let send; send = callApi; return send("/state"); }', /client layer §1.*§2 callApi/, 1],
  ['pure locale state dependency', 'client.ts', 'function pureAgain() { return localeService; }', /client layer §1.*§3 localeService/, 1],
  ['IO calls view', 'client.ts', 'function ioAgain() { return SkillManagerView(); }', /client layer §2.*§4 SkillManagerView/, 2],
  ['injected view may not execute during state assembly', 'client.ts', 'const eagerView = createNacosUI({ Modal: Modal() });', /client layer §3.*§4 Modal/, 3],
  ['pure mutation owner import', 'client.ts', 'const otherMutations = createClientOperations(callApi);', /client layer §1.*§3 createClientOperations/, 1],
  ['misplaced meaningful projection', 'client.ts', 'function normalizeSkillQuery(query) { return String(query); }', /symbol normalizeSkillQuery outside its section/, 3],
  ['misplaced client mutation owner', 'client.ts', 'const clientMutations = createClientOperations(callApi);', /symbol clientMutations outside its section/, 4],
  ['previously missed Nacos second decoder', 'nacos-ui.ts', 'function decodeAgain(error:any){return error.code||error.error}', /raw API failure read outside/],
  ['bracket failure fields', 'nacos-ui.ts', 'function readAgain(payload) { return payload["code"] || payload["error"]; }', /raw API failure read outside/],
  ['cast failure alias', 'nacos-ui.ts', 'function readAgain(payload) { const item = payload as any; const copy = item; return copy.code; }', /raw API failure read outside/],
  ['failure destructuring alias', 'nacos-ui.ts', 'function readAgain(payload) { const { code: other } = payload; return other; }', /raw API failure destructure outside/],
  ['caught arbitrary identifier', 'nacos-ui.ts', 'try {} catch (problem) { const alias = problem; alias.error; }', /raw API failure read outside/],
  ['catch callback arbitrary identifier', 'nacos-ui.ts', 'Promise.reject().catch(problem => problem.code);', /raw API failure read outside/],
  ['decoder arbitrary parameter identifier', 'nacos-ui.ts', 'function decodeFailureAgain(value) { return value.error; }', /raw API failure read outside/],
  ['failure outcome probe', 'nacos-ui.ts', 'function readAgain(error) { return "outcome" in error; }', /raw API failure probe outside/],
  ['status response raw failure', 'nacos-ui.ts', 'async function check() { const outcome = await api("/status"); return outcome.error; }', /raw API failure read outside/],
  ['decoder name spoof in a view', 'nacos-ui.ts', 'function readApiFailure(payload) { return payload.code; }', /raw API failure read outside/],
  ['second decoder in pure module', 'api-errors.ts', 'function decodeAgain(payload) { return payload.code; }', /raw API failure read outside/],
  ['outcome helper must delegate raw reads', 'api-errors.ts', 'function decodeOperationOutcomeAgain(payload) { return payload.error; }', /raw API failure read outside/],
  ['response bracket json', 'nacos-ui.ts', 'function readAgain(response) { return response["json"](); }', /error body reader outside adapter/],
  ['previously missed duplicate writable owner', 'nacos.ts', 'import {createInstallOperations} from "./install-operations.js"; const duplicate = createInstallOperations();', /factory createInstallOperations belongs to index.ts/],
  ['aliased owner factory', 'nacos.ts', 'import {createInstallOperations as make} from "./install-operations.js"; const duplicate = make();', /factory createInstallOperations belongs to index.ts/],
  ['namespace owner factory', 'nacos.ts', 'import * as support from "./install-operations.js"; const make = support.createInstallOperations; make();', /factory createInstallOperations belongs to index.ts/],
  ['namespace owner factory assignment alias', 'nacos.ts', 'import * as support from "./install-operations.js"; let make; make = support["createInstallOperations"]; make();', /factory createInstallOperations belongs to index.ts/],
  ['dynamic owner factory', 'nacos.ts', 'async function duplicate() { const support = await import("./install-operations.js"); support.createInstallOperations(); }', /factory createInstallOperations belongs to index.ts/],
  ['dynamic destructured owner factory', 'nacos.ts', 'async function duplicate() { const { createInstallOperations: make } = await import("./install-operations.js"); make(); }', /factory createInstallOperations belongs to index.ts/],
  ['owner factory reexport', 'nacos.ts', 'export {createInstallOperations as make} from "./install-operations.js";', /factory createInstallOperations belongs to index.ts/],
  ['owner factory wildcard reexport', 'nacos.ts', 'export * from "./install-operations.js";', /factory createInstallOperations belongs to index.ts/],
  ['storage factory wrong axis', 'nacos.ts', 'import {createManagerStateStore} from "./manager-state.js"; createManagerStateStore();', /factory createManagerStateStore belongs to core.ts/],
  ['storage factory repeated by core', 'core.ts', 'const otherState = createManagerStateStore();', /duplicate writable owner: createManagerStateStore/],
  ['entry cannot authorize a factory by name alone', 'index.ts', 'function createInstallOperations() { return new Map(); } export function apply() { const hidden = createInstallOperations(); }', /entry owns state/],
  ['cross axis dynamic import', 'nacos.ts', 'async function duplicate() { return import("./core.js"); }', /nacos.ts imports axis core.ts/],
  ['cross axis named reexport', 'nacos.ts', 'export {state} from "./core.js";', /nacos.ts imports axis core.ts/],
  ['cross axis wildcard reexport', 'nacos.ts', 'export * from "./core.js";', /nacos.ts imports axis core.ts/],
  ['cross axis mixed type and runtime import', 'nacos.ts', 'import {type View, state} from "./core.js";', /nacos.ts imports axis core.ts/],
  ['cross axis normalized relative path', 'nacos.ts', 'export * from "./support/../core.js";', /nacos.ts imports axis core.ts/],
  ['pure module imports state owner', 'api-errors.ts', 'import { createClientOperations } from "./client-operations.js";', /client module layer §1 depends on §3/],
  ['shared upgrade-confirm module imports state owner', 'upgrade-confirm.ts', 'import { createClientOperations } from "./client-operations.js";', /client module layer §1 depends on §3/],
  ['pure module dynamically imports view', 'api-errors.ts', 'const view = import("./nacos-ui.js");', /client module layer §1 depends on §4/],
  ['pure module reexports view', 'api-errors.ts', 'export * from "./nacos-ui.js";', /client module layer §1 depends on §4/],
]) test(`structural boundary rejects: ${title}`, () => {
  const candidate = fixture();
  candidate[file] = section ? inSection(candidate[file], section, insertion) : candidate[file] + '\n' + insertion;
  assert.ok(structuralProblems(candidate).some(problem => expected.test(problem)), `expected ${expected}`);
});

for (const [title, file, insertion, section] of [
  ['ordinary local data error display', 'nacos-ui.ts', 'function display(selection) { return selection.error; }'],
  ['normalized error details', 'nacos-ui.ts', 'function display(error) { return error.details.code + error.details.params; }'],
  ['normalized helper output', 'nacos-ui.ts', 'function display(payload) { const details = normalizeApiFailure(payload).details; return details.code; }'],
  ['normalized outcome details', 'api-errors.ts', 'function decodeAgain(payload) { const details = readApiFailure(payload); return details.code; }'],
  ['error code construction', 'nacos-ui.ts', 'function failure() { const error = new Error(); error.code = "error.proto.nonJson"; return error; }'],
  ['support pure helper import', 'nacos.ts', 'import { operationLimit } from "./install-operations.js";'],
  ['support namespace helper use', 'nacos.ts', 'import * as support from "./install-operations.js"; const limit = support.operationLimit;'],
  ['host entry instantiates its factory', 'index.ts', 'import { createInstallOperations } from "./install-operations.js"; export function apply() { const operations = createInstallOperations(); }'],
  ['cross axis type import', 'nacos.ts', 'import type {View} from "./core.js";'],
  ['cross axis inline type import', 'nacos.ts', 'import {type View} from "./core.js";'],
  ['cross axis type reexport', 'nacos.ts', 'export type {View} from "./core.js";'],
  ['cross axis inline type reexport', 'nacos.ts', 'export {type View} from "./core.js";'],
  ['cross axis import type query', 'nacos.ts', 'type View = typeof import("./core.js");'],
  ['callApi name shadowed by a parameter', 'client.ts', 'function project(callApi) { return callApi(); }', 1],
  ['factory name shadowed by a parameter', 'client.ts', 'function project(createClientOperations) { return createClientOperations(); }', 1],
  ['callApi name shadowed by a local function', 'client.ts', 'function project() { function callApi() { return 1; } return callApi(); }', 1],
  ['ordinary data code property', 'client.ts', 'function project(value) { return value.code; }', 1],
]) test(`structural boundary accepts: ${title}`, () => {
  const candidate = fixture();
  candidate[file] = section ? inSection(candidate[file], section, insertion) : candidate[file] + '\n' + insertion;
  assert.deepEqual(structuralProblems(candidate), []);
});

test('client traversal follows runtime reexports and dynamic imports', () => {
  for (const dependency of ['export * from "./extra-view.js";', 'const extra = import("./extra-view.js");']) {
    const candidate = fixture();
    candidate['nacos-ui.ts'] += '\n' + dependency;
    candidate['extra-view.ts'] = 'function decodeAgain(error) { return error.code; }';
    assert.ok(structuralProblems(candidate).some(problem => /extra-view.ts.*raw API failure read/.test(problem)));
  }
});

test('bundled Markdown only uses public Host React APIs', () => {
  assert.equal(/__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED|decode-named-character-reference\/index\.dom\.js/.test(files['bundle.js']), false);
});

test('packaged icon matches official forge-skills-manager Cyber-Long symbol', async () => {
  const packaged = await readFile(new URL('../assets/icon.svg', import.meta.url));
  const canonical = await readFile(new URL('../../../docs/assets/branding/cyber-long/components/forge-skills-manager-symbol-on-light.svg', import.meta.url));
  assert.equal(Buffer.compare(packaged, canonical), 0);
});
