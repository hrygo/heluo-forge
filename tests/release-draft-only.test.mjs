import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the release workflow binds a tag to one exact CHANGELOG body and never publishes', () => {
  const workflow = read('.github/workflows/release-bundle.yml');
  const uploader = read('scripts/upload-draft-release.mjs');
  const verifier = read('scripts/verify-draft-release.mjs');

  assert.match(workflow, /^  release-preflight:$/mu);
  assert.match(workflow, /^    needs: release-preflight$/mu);
  assert.match(workflow, /node scripts\/changelog\.mjs extract[\s\S]+--strict[\s\S]+--output/u);
  assert.match(workflow, /--expect-notes-sha256/u);
  assert.match(workflow, /heluo-forge-release-manifest\.json/u);
  assert.match(workflow, /name: verify draft asset set/u);
  assert.doesNotMatch(workflow, /draft:\s*false|publish Release|release-publish/iu);

  assert.match(uploader, /draft:\s*true/u);
  assert.match(uploader, /RELEASE_NOTES_MISMATCH/u);
  assert.doesNotMatch(uploader, /draft:\s*false/u);
  assert.match(verifier, /RELEASE_NOTES_MISMATCH/u);
  assert.match(verifier, /published_at !== null/u);
});

test('the employee provenance is written before the archive leaves its build path', () => {
  const workflow = read('.github/workflows/release-bundle.yml');
  const employee = workflow.match(/^  employee:\n([\s\S]*?)(?=^  [a-z][a-z0-9-]*:$)/mu)?.[1];
  assert.ok(employee, 'employee job is present');

  const createUploadDir = employee.indexOf('mkdir -p "$RUNNER_TEMP/upload"');
  const writeManifest = employee.indexOf('node scripts/write-release-manifest.mjs');
  const moveArchive = employee.indexOf('mv "$RUNNER_TEMP/employee/heluo-forge-employee-assets.zip" "$RUNNER_TEMP/upload/"');
  assert.ok(createUploadDir >= 0 && writeManifest > createUploadDir, 'the manifest output directory exists before writing provenance');
  assert.ok(moveArchive > writeManifest, 'the archive remains readable while provenance records its source metadata');
});
