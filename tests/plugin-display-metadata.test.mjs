import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const packages = new URL('../packages/', import.meta.url);

for (const entry of readdirSync(packages, { withFileTypes: true })) {
  if (!entry.isDirectory() || !entry.name.startsWith('forge-')) continue;

  const root = new URL(`${entry.name}/`, packages);
  const manifestPath = new URL('package.json', root);
  if (!existsSync(manifestPath)) continue;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!manifest.files?.includes('locale')) continue;

  for (const language of ['zh', 'en']) {
    test(`${manifest.name} ships the ${language} plugin details under the localized title`, () => {
      const { meta } = JSON.parse(readFileSync(new URL(`locale/${language}.json`, root), 'utf8'));
      assert.ok(meta.title?.trim(), 'the plugin list needs a display title');
      assert.ok(meta.detail?.trim(), 'the plugin list needs a detail document');
      assert.ok(
        manifest.files.some(file => meta.detail === file || meta.detail.startsWith(`${file}/`)),
        `${meta.detail} must ship in the package`,
      );

      const [heading] = readFileSync(new URL(meta.detail, root), 'utf8').split(/\r?\n/u, 1);
      assert.equal(heading, `# ${meta.title}`);
    });
  }
}
