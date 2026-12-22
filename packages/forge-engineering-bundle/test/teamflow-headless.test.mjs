import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyTeamflowHeadlessBlock,
  ENGINEERING_BUNDLE_PACKAGE,
  hasTeamflowHeadlessBlock,
  isTeamflowUiEscapeEnabled,
  PROFILE_PATCH_FILE,
  reconcileTeamflowHeadlessPatch,
  removeTeamflowHeadlessBlock,
  renderTeamflowHeadlessBlock,
  TEAMFLOW_HEADLESS_BEGIN,
  TEAMFLOW_HEADLESS_DISABLED_EXPR,
  TEAMFLOW_HEADLESS_END,
  TEAMFLOW_HEADLESS_ENTRY_ID,
  TEAMFLOW_HOST_DISABLED_EXPR,
  TEAMFLOW_HOST_ENTRY_ID,
  TEAMFLOW_HOST_PACKAGE,
  TEAMFLOW_HOST_SUBPATH,
  TEAMFLOW_UI_ESCAPE_ENV,
} from '../src/teamflow-headless.mjs';

const tempProfile = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-teamflow-headless-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const evaluateDisabledExpr = (expr, { env = {}, startedBundles = [] } = {}) => {
  const ctx = {
    get: (key) => (key === 'profileContext' ? { startedBundles } : undefined),
  };
  const fn = new Function('ctx', 'process', `return Boolean(${expr});`);
  return fn(ctx, { env });
};

test('HELUO_TEAMFLOW_UI escape hatch activates only for exact value "1"', () => {
  assert.equal(isTeamflowUiEscapeEnabled({}), false);
  assert.equal(isTeamflowUiEscapeEnabled({ [TEAMFLOW_UI_ESCAPE_ENV]: '' }), false);
  assert.equal(isTeamflowUiEscapeEnabled({ [TEAMFLOW_UI_ESCAPE_ENV]: '0' }), false);
  assert.equal(isTeamflowUiEscapeEnabled({ [TEAMFLOW_UI_ESCAPE_ENV]: 'false' }), false);
  assert.equal(isTeamflowUiEscapeEnabled({ [TEAMFLOW_UI_ESCAPE_ENV]: 'true' }), false);
  assert.equal(isTeamflowUiEscapeEnabled({ [TEAMFLOW_UI_ESCAPE_ENV]: '1' }), true);
  assert.equal(isTeamflowUiEscapeEnabled({ [TEAMFLOW_UI_ESCAPE_ENV]: ' 1 ' }), true);
});

test('!!js disabled expressions handle all cold-start states safely without waiting for async cleanup', () => {
  const both = [ENGINEERING_BUNDLE_PACKAGE, TEAMFLOW_HOST_PACKAGE];
  const onlyEngineering = [ENGINEERING_BUNDLE_PACKAGE];
  const onlyTeamflow = [TEAMFLOW_HOST_PACKAGE];

  // 1. Default Headless (both bundles started, escape off): disable original host, enable headless subpath.
  assert.equal(evaluateDisabledExpr(TEAMFLOW_HOST_DISABLED_EXPR, { env: {}, startedBundles: both }), true);
  assert.equal(evaluateDisabledExpr(TEAMFLOW_HEADLESS_DISABLED_EXPR, { env: {}, startedBundles: both }), false);

  // 2. Escape hatch (HELUO_TEAMFLOW_UI=1): 1st cold start enables original host + UI and disables headless subpath.
  assert.equal(evaluateDisabledExpr(TEAMFLOW_HOST_DISABLED_EXPR, { env: { [TEAMFLOW_UI_ESCAPE_ENV]: '1' }, startedBundles: both }), false);
  assert.equal(evaluateDisabledExpr(TEAMFLOW_HEADLESS_DISABLED_EXPR, { env: { [TEAMFLOW_UI_ESCAPE_ENV]: '1' }, startedBundles: both }), true);
  assert.equal(evaluateDisabledExpr(TEAMFLOW_HOST_DISABLED_EXPR, { env: { [TEAMFLOW_UI_ESCAPE_ENV]: ' 1 ' }, startedBundles: both }), false);
  assert.equal(evaluateDisabledExpr(TEAMFLOW_HEADLESS_DISABLED_EXPR, { env: { [TEAMFLOW_UI_ESCAPE_ENV]: ' 1 ' }, startedBundles: both }), true);

  // 3. Teamflow disabled or uninstalled before restart: headless subpath stays disabled (no resurrection / no ModuleNotFoundError).
  assert.equal(evaluateDisabledExpr(TEAMFLOW_HEADLESS_DISABLED_EXPR, { env: {}, startedBundles: onlyEngineering }), true);

  // 4. Engineering bundle deselected while Teamflow stays enabled: original Teamflow stays enabled and headless stays disabled.
  assert.equal(evaluateDisabledExpr(TEAMFLOW_HOST_DISABLED_EXPR, { env: {}, startedBundles: onlyTeamflow }), false);
  assert.equal(evaluateDisabledExpr(TEAMFLOW_HEADLESS_DISABLED_EXPR, { env: {}, startedBundles: onlyTeamflow }), true);

  // 5. Neither bundle started: headless stays disabled.
  assert.equal(evaluateDisabledExpr(TEAMFLOW_HEADLESS_DISABLED_EXPR, { env: {}, startedBundles: [] }), true);
});

test('applyTeamflowHeadlessBlock handles empty, empty-array, YAML --- header, user entries, CRLF, and idempotency', () => {
  const fromEmpty = applyTeamflowHeadlessBlock('');
  assert.equal(fromEmpty.ok, true);
  assert.equal(fromEmpty.changed, true);
  assert.equal(hasTeamflowHeadlessBlock(fromEmpty.text), true);
  assert.ok(fromEmpty.text.includes(`- id: ${TEAMFLOW_HOST_ENTRY_ID}\n  name: ${TEAMFLOW_HOST_PACKAGE}\n  disabled: !!js "${TEAMFLOW_HOST_DISABLED_EXPR}"`));
  assert.ok(fromEmpty.text.includes(`- id: ${TEAMFLOW_HEADLESS_ENTRY_ID}\n      name: ${TEAMFLOW_HOST_SUBPATH}\n      disabled: !!js "${TEAMFLOW_HEADLESS_DISABLED_EXPR}"`));

  const idempotent = applyTeamflowHeadlessBlock(fromEmpty.text);
  assert.equal(idempotent.ok, true);
  assert.equal(idempotent.changed, false);
  assert.equal(idempotent.text, fromEmpty.text);

  // [] placeholder must be replaced so resulting YAML stays a valid top-level array
  const fromArray = applyTeamflowHeadlessBlock('# user header\n[]\n');
  assert.equal(fromArray.ok, true);
  assert.equal(fromArray.changed, true);
  assert.doesNotMatch(fromArray.text, /^\[\]$/mu);
  assert.match(fromArray.text, /^# user header\n# heluo-teamflow-headless:begin/u);

  // Valid YAML document starting with --- separator is accepted and preserved across apply/remove
  const fromDocStart = applyTeamflowHeadlessBlock('---\n# user header\n- id: forge-devops\n  disabled: false\n');
  assert.equal(fromDocStart.ok, true);
  assert.equal(fromDocStart.changed, true);
  assert.ok(fromDocStart.text.startsWith('---\n# user header\n- id: forge-devops\n  disabled: false\n\n# heluo-teamflow-headless:begin\n'));
  const removedDocStart = removeTeamflowHeadlessBlock(fromDocStart.text);
  assert.equal(removedDocStart.ok, true);
  assert.equal(removedDocStart.text, '---\n# user header\n- id: forge-devops\n  disabled: false\n');

  const bareDocStart = applyTeamflowHeadlessBlock('---\n');
  assert.equal(bareDocStart.ok, true);
  assert.equal(removeTeamflowHeadlessBlock(bareDocStart.text).text, '---\n[]\n');

  // Existing user entries & comments preserved verbatim, including CRLF line endings
  const userCrlf = '# keep comment\r\n- id: forge-devops\r\n  config:\r\n    timeoutMs: 30000\r\n';
  const appended = applyTeamflowHeadlessBlock(userCrlf);
  assert.equal(appended.ok, true);
  assert.equal(appended.changed, true);
  assert.ok(appended.text.startsWith('# keep comment\r\n- id: forge-devops\r\n  config:\r\n    timeoutMs: 30000\r\n\r\n# heluo-teamflow-headless:begin\r\n'));
  assert.equal(applyTeamflowHeadlessBlock(appended.text).changed, false);

  // Outdated managed block content is replaced in place without touching surrounding entries
  const outdated = `# top\n${TEAMFLOW_HEADLESS_BEGIN}\n- id: stale\n${TEAMFLOW_HEADLESS_END}\n- id: keep-me\n  disabled: false\n`;
  const repaired = applyTeamflowHeadlessBlock(outdated);
  assert.equal(repaired.ok, true);
  assert.equal(repaired.changed, true);
  assert.equal(
    repaired.text,
    `# top\n${renderTeamflowHeadlessBlock('\n')}\n- id: keep-me\n  disabled: false\n`,
  );
});

test('removeTeamflowHeadlessBlock preserves user entries and restores [] when file would become empty', () => {
  const userPatch = '# user comment\n- id: forge-devops\n  config:\n    timeoutMs: 15000\n';
  const applied = applyTeamflowHeadlessBlock(userPatch);
  const removed = removeTeamflowHeadlessBlock(applied.text);
  assert.equal(removed.ok, true);
  assert.equal(removed.changed, true);
  assert.equal(removed.hadBlock, true);
  assert.equal(removed.text, userPatch);

  // When only managed block existed (with or without comments), write back [] so DSH parsePatchList succeeds
  const onlyBlock = applyTeamflowHeadlessBlock('# only comment\n[]\n');
  const clearedWithComment = removeTeamflowHeadlessBlock(onlyBlock.text);
  assert.equal(clearedWithComment.ok, true);
  assert.equal(clearedWithComment.changed, true);
  assert.equal(clearedWithComment.text, '# only comment\n[]\n');

  const clearedBare = removeTeamflowHeadlessBlock(applyTeamflowHeadlessBlock('').text);
  assert.equal(clearedBare.ok, true);
  assert.equal(clearedBare.changed, true);
  assert.equal(clearedBare.text, '[]\n');

  // Absent block is a strict no-op
  const noop = removeTeamflowHeadlessBlock(userPatch);
  assert.equal(noop.ok, true);
  assert.equal(noop.changed, false);
  assert.equal(noop.hadBlock, false);
  assert.equal(noop.text, userPatch);
});

test('apply/remove fail safely on non-sequence YAML, multi-doc YAML, or malformed markers without corrupting content', () => {
  const mappingDoc = 'plugins: []\n';
  const badShape = applyTeamflowHeadlessBlock(mappingDoc);
  assert.equal(badShape.ok, false);
  assert.equal(badShape.changed, false);
  assert.equal(badShape.reason, 'unsupported-patch-format');
  assert.equal(badShape.text, mappingDoc);

  const multiDoc = '---\n- id: forge-devops\n---\n- id: heluo-gitee\n';
  const badMultiDoc = applyTeamflowHeadlessBlock(multiDoc);
  assert.equal(badMultiDoc.ok, false);
  assert.equal(badMultiDoc.reason, 'unsupported-patch-format');
  assert.equal(badMultiDoc.text, multiDoc);

  const unclosed = `${TEAMFLOW_HEADLESS_BEGIN}\n- id: teamflow-host\n`;
  assert.equal(applyTeamflowHeadlessBlock(unclosed).ok, false);
  assert.equal(applyTeamflowHeadlessBlock(unclosed).reason, 'unclosed-begin-marker');
  assert.equal(removeTeamflowHeadlessBlock(unclosed).ok, false);
  assert.equal(removeTeamflowHeadlessBlock(unclosed).reason, 'unclosed-begin-marker');

  const unmatchedEnd = `- id: forge-devops\n${TEAMFLOW_HEADLESS_END}\n`;
  assert.equal(applyTeamflowHeadlessBlock(unmatchedEnd).reason, 'unmatched-end-marker');
  assert.equal(removeTeamflowHeadlessBlock(unmatchedEnd).reason, 'unmatched-end-marker');
});

test('reconcileTeamflowHeadlessPatch creates, preserves mtime when unchanged, and cleans up safely', (t) => {
  const dir = tempProfile(t);
  const patchPath = join(dir, PROFILE_PATCH_FILE);

  // Cleaning a missing profile patch file is a no-op and never creates the file
  const cleanMissing = reconcileTeamflowHeadlessPatch({ profileDir: dir, shouldBeHeadless: false });
  assert.deepEqual(cleanMissing, { ok: true, changed: false, active: false });
  assert.equal(existsSync(patchPath), false);

  // Applying headless creates cordis.patch.yml atomically
  const enabled = reconcileTeamflowHeadlessPatch({ profileDir: dir, shouldBeHeadless: true });
  assert.deepEqual(enabled, { ok: true, changed: true, active: true });
  assert.equal(hasTeamflowHeadlessBlock(readFileSync(patchPath, 'utf8')), true);

  // Second apply is strictly idempotent and does not rewrite disk
  const mtimeBefore = statSync(patchPath).mtimeMs;
  const repeat = reconcileTeamflowHeadlessPatch({ profileDir: dir, shouldBeHeadless: true });
  assert.deepEqual(repeat, { ok: true, changed: false, active: true });
  assert.equal(statSync(patchPath).mtimeMs, mtimeBefore);

  // Disabling headless removes the block and leaves valid [] YAML
  const disabled = reconcileTeamflowHeadlessPatch({ profileDir: dir, shouldBeHeadless: false });
  assert.deepEqual(disabled, { ok: true, changed: true, active: false });
  assert.equal(readFileSync(patchPath, 'utf8'), '[]\n');

  // Re-running cleanup does not rewrite disk
  const repeatClean = reconcileTeamflowHeadlessPatch({ profileDir: dir, shouldBeHeadless: false });
  assert.deepEqual(repeatClean, { ok: true, changed: false, active: false });

  // Unsupported user file is left untouched
  writeFileSync(patchPath, 'plugins: []\n', 'utf8');
  const refused = reconcileTeamflowHeadlessPatch({ profileDir: dir, shouldBeHeadless: true });
  assert.equal(refused.ok, false);
  assert.equal(refused.changed, false);
  assert.equal(refused.reason, 'unsupported-patch-format');
  assert.equal(readFileSync(patchPath, 'utf8'), 'plugins: []\n');
});
