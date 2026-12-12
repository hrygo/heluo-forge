import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

test('@heluo/iam-core manifest has zero DSH, Cordis, or keychain dependencies', async () => {
  const manifest = JSON.parse(await readFile(join(rootDir, 'package.json'), 'utf8'));
  assert.equal(manifest.name, '@heluo/iam-core');
  assert.equal(manifest.private, true);
  assert.equal(manifest.type, 'module');
  assert.equal(manifest.engines?.dsh, undefined, 'engines.dsh must be absent');
  assert.equal(manifest.dsh, undefined, 'dsh field must be absent');

  const deps = { ...(manifest.dependencies ?? {}), ...(manifest.peerDependencies ?? {}) };
  assert.equal(deps['@heluo/forge-core-credentials-keychain'], undefined);
  assert.equal(deps['@deepseek-ai/cordis'], undefined);
  assert.equal(Object.keys(deps).length, 0, 'iam-core must have zero external dependencies');
});

test('@heluo/iam-core source files never import DSH, Cordis, or keychain packages', async () => {
  const srcDir = join(rootDir, 'src');
  const files = (await readdir(srcDir)).filter((name) => name.endsWith('.mjs'));
  assert.ok(files.length >= 16);

  for (const file of files) {
    const content = await readFile(join(srcDir, file), 'utf8');
    assert.doesNotMatch(content, /@deepseek-ai\//, `${file} must not reference @deepseek-ai/*`);
    assert.doesNotMatch(content, /@heluo\/forge-core-credentials-keychain/, `${file} must not reference keychain`);
  }
});
