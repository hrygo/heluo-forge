import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const templateRoot = fileURLToPath(new URL('../scripts/promo-kit/hf-template/', import.meta.url));

test('HyperFrames template vendors GSAP and keeps the render path offline', async () => {
  const html = await readFile(`${templateRoot}index.html`, 'utf8');
  const scriptSources = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/giu)]
    .map((match) => match[1]);
  const gsap = await readFile(`${templateRoot}vendor/gsap.min.js`);

  assert.deepEqual(scriptSources, ['./vendor/gsap.min.js']);
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc=["'](?:https?:)?\/\//iu);
  assert.equal(
    createHash('sha256').update(gsap).digest('hex'),
    '92bb9a96476f983d212a2bc4f54c889039c1696dd4461d40a736860938570fbb',
  );
  assert.match(gsap.toString('utf8'), /^\/\*![\s\S]*?\bGSAP 3\.15\.0\b/u);
  assert.match(gsap.toString('utf8'), /gsap\.com\/standard-license/u);
});
