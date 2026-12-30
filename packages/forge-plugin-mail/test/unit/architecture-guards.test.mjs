import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

test('src/index.mjs stays pure assembly without SQL, HTML parsing, DOM, or policy-package imports', () => {
  const src = readFileSync(join(PKG_ROOT, 'src/index.mjs'), 'utf8');
  assert.equal(/node:sqlite/u.test(src), false, 'index.mjs must not import node:sqlite directly');
  assert.equal(/CREATE\s+TABLE/iu.test(src), false, 'index.mjs must not contain SQL DDL');
  assert.equal(/\b(document|window)\./u.test(src), false, 'index.mjs must not access DOM globals');
  assert.equal(/@heluo\/forge-core-policy/u.test(src), false, 'index.mjs must not import forge-core-policy');
  assert.equal(/vendor-parse5|from\s+['"]parse5['"]/u.test(src), false, 'index.mjs must not import HTML parser');
});

test('src/domain/audit.mjs preserves closed-set zero-body allowlist', () => {
  const src = readFileSync(join(PKG_ROOT, 'src/domain/audit.mjs'), 'utf8');
  const setMatch = /ALLOWED_KEYS\s*=\s*new\s+Set\(\[([\s\S]*?)\]\)/u.exec(src);
  assert.ok(setMatch, 'audit.mjs must define ALLOWED_KEYS');
  const keys = [...setMatch[1].matchAll(/['"]([^'"]+)['"]/gu)].map((m) => m[1]);
  for (const forbidden of [
    'subject',
    'body',
    'bodyText',
    'bodyHtml',
    'snippet',
    'fromAddr',
    'to',
    'cc',
    'bcc',
    'fileName',
    'attachmentName',
    'email',
  ]) {
    assert.equal(keys.includes(forbidden), false, `audit.mjs ALLOWED_KEYS must never include ${forbidden}`);
  }
});

test('src/routes.mjs acts as a thin dispatcher delegating to modular src/routes/*.mjs handlers', () => {
  const routesSrc = readFileSync(join(PKG_ROOT, 'src/routes.mjs'), 'utf8');
  const lines = routesSrc.split('\n').length;
  assert.ok(lines < 300, `src/routes.mjs should remain a compact dispatcher (< 300 lines), got ${lines}`);
  for (const mod of [
    './routes/mailbox-routes.mjs',
    './routes/compose-send-routes.mjs',
    './routes/workbench-routes.mjs',
    './routes/recall-attachment-routes.mjs',
  ]) {
    assert.ok(routesSrc.includes(mod), `src/routes.mjs must delegate to ${mod}`);
  }
  const routeFiles = readdirSync(join(PKG_ROOT, 'src/routes')).filter((f) => f.endsWith('.mjs'));
  assert.ok(routeFiles.length >= 5, `expected modular route files in src/routes/, got ${routeFiles.length}`);
});

test('M7-01: src/tools.mjs stays strictly read-only without importing mutating executors', () => {
  const src = readFileSync(join(PKG_ROOT, 'src/tools.mjs'), 'utf8');
  for (const forbiddenModule of [
    'send-gate.mjs',
    'send-coordinator.mjs',
    'sent-reconciler.mjs',
    'drafts.mjs',
    'draft-attachments.mjs',
    'oab-sync.mjs',
    'contact-bindings.mjs',
  ]) {
    assert.equal(src.includes(forbiddenModule), false, `tools.mjs must never import ${forbiddenModule}`);
  }
  for (const forbiddenFn of [
    'executeRecall',
    'requestRecall',
    'submitDraftForSend',
    'confirmAndEnqueueSend',
    'createTodo',
    'createKnowledgeCard',
    'createPriorityRule',
    'applyPriorityRecalculation',
    'runAndPersistBriefing',
  ]) {
    assert.equal(new RegExp(`\\b${forbiddenFn}\\b`, 'u').test(src), false, `tools.mjs must never reference ${forbiddenFn}`);
  }
});
