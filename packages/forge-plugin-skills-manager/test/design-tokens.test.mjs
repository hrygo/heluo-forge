import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertLiveDswTokens,
  assertStyleLifecycleDisposal,
  assertZeroBareColors,
} from '@heluo/forge-ui/testing';

const PKG_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

function extractTemplateCss(relPath, marker) {
  const src = readFileSync(join(PKG_ROOT, relPath), 'utf8');
  const start = src.indexOf(marker);
  const end = src.indexOf('`;\n', start);
  assert.ok(start >= 0 && end > start, `CSS marker not found in ${relPath}`);
  return { src, css: src.slice(start + marker.length, end) };
}

test('skills-manager modular CSS files use live DSH tokens, zero bare colors, and disposable style helpers', () => {
  const git = extractTemplateCss('src/git-repos-styles.ts', 'export const gitReposCss = `');
  const nacos = extractTemplateCss('src/nacos-styles.ts', 'export const nacosCss = `');
  const query = extractTemplateCss('src/query-tool-rows.ts', 'export const queryRowCss = `');
  const sidebar = extractTemplateCss('src/sidebar-entry.ts', 'export const sidebarEntryCss = `');
  const navIconSrc = readFileSync(join(PKG_ROOT, 'src/settings-nav-icon.ts'), 'utf8');

  assertLiveDswTokens(git.css);
  assertZeroBareColors(git.css);

  assertLiveDswTokens(nacos.css);
  assertZeroBareColors(nacos.css);

  assertLiveDswTokens(query.css, {
    allow: ['--dsh-composer-side-clearance', '--dsw-specific-input-major'],
  });
  assertZeroBareColors(query.css);
  assert.equal(query.src.includes('--dsh-chat-content-width'), false, 'query-tool-rows.ts must not reference retired --dsh-chat-content-width');
  const builtClient = readFileSync(join(PKG_ROOT, 'lib/client.js'), 'utf8');
  assert.equal(builtClient.includes('--dsh-chat-content-width'), false, 'built lib/client.js must not reference retired --dsh-chat-content-width');

  assertLiveDswTokens(sidebar.css);
  assertZeroBareColors(sidebar.css);

  assertStyleLifecycleDisposal(query.src);
  assertStyleLifecycleDisposal(sidebar.src);
  assertStyleLifecycleDisposal(navIconSrc);

  // Main client CSS blocks (excludes brand SVG icon literals later in the file).
  const clientSrc = readFileSync(join(PKG_ROOT, 'src/client.ts'), 'utf8');
  const cssStart = clientSrc.indexOf('var CSS = destinationCss + sidebarEntryCss + `');
  const cssEnd = clientSrc.indexOf('`;\n', clientSrc.indexOf('CSS += `', cssStart));
  assert.ok(cssStart >= 0 && cssEnd > cssStart);
  const mainCss = clientSrc.slice(cssStart, cssEnd);
  assertLiveDswTokens(mainCss);
  assertZeroBareColors(mainCss);
});
