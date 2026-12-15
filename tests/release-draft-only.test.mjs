import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the release workflow binds a tag to one exact CHANGELOG body and never publishes', () => {
  const workflow = read('.github/workflows/release-bundle.yml');
  const uploader = read('scripts/upload-draft-release.mjs');
  const verifier = read('scripts/verify-draft-release.mjs');

  assert.match(workflow, /^  validate-release-note:$/mu);
  assert.match(workflow, /^    needs: validate-release-note$/mu);
  assert.match(workflow, /node scripts\/changelog\.mjs extract[\s\S]+--strict[\s\S]+--output/u);
  assert.match(workflow, /--expect-notes-sha256/u);
  assert.match(workflow, /heluo-forge-release-manifest\.json/u);
  assert.match(workflow, /name: verify assets on the bound draft Release/u);
  assert.doesNotMatch(workflow, /draft:\s*false|publish Release|release-publish/iu);

  assert.match(uploader, /draft:\s*true/u);
  assert.match(uploader, /RELEASE_NOTES_MISMATCH/u);
  assert.doesNotMatch(uploader, /draft:\s*false/u);
  assert.match(verifier, /RELEASE_NOTES_MISMATCH/u);
  assert.match(verifier, /published_at !== null/u);
});

test('the employee provenance is written before the archive leaves its build path', () => {
  const workflow = read('.github/workflows/release-bundle.yml');
  const employee = workflow.match(/^  build-employee-bundle:\n([\s\S]*?)(?=^  [a-z][a-z0-9-]*:$)/mu)?.[1];
  assert.ok(employee, 'employee job is present');

  const createUploadDir = employee.indexOf('mkdir -p "$RUNNER_TEMP/upload"');
  const writeManifest = employee.indexOf('node scripts/write-release-manifest.mjs');
  const moveArchive = employee.indexOf('mv "$RUNNER_TEMP/employee/heluo-forge-employee-assets.zip" "$RUNNER_TEMP/upload/"');
  assert.ok(createUploadDir >= 0 && writeManifest > createUploadDir, 'the manifest output directory exists before writing provenance');
  assert.ok(moveArchive > writeManifest, 'the archive remains readable while provenance records its source metadata');
});

test('inline node -e blocks and shell steps in release-bundle.yml have valid quoting and syntax', () => {
  const workflow = read('.github/workflows/release-bundle.yml');
  const lines = workflow.split(/\r?\n/u);

  const inlinePattern = /\bnode\s+(?:--input-type=module\s+)?-e\s+'/gu;
  let match;
  let checkedBlocks = 0;
  while ((match = inlinePattern.exec(workflow)) !== null) {
    checkedBlocks += 1;
    const startIdx = match.index + match[0].length;
    const closeIdx = workflow.indexOf("'", startIdx);
    const startLine = workflow.slice(0, match.index).split(/\r?\n/u).length;
    assert.ok(closeIdx > startIdx, `unterminated single-quoted node -e block at line ${startLine}`);
    const afterClose = workflow[closeIdx + 1] ?? '';
    assert.match(
      afterClose,
      /[\s)]/u,
      `single-quoted node -e block at line ${startLine} closed mid-token (unexpected character ${JSON.stringify(afterClose)})`,
    );
    const code = workflow.slice(startIdx, closeIdx);
    execFileSync(process.execPath, ['--input-type=module', '--check'], {
      input: code,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }
  assert.ok(checkedBlocks >= 1, 'expected at least one inline node -e block');

  if (process.platform !== 'win32') {
    for (let i = 0; i < lines.length; i += 1) {
      const stepMatch = /^(\s*)(?:-\s+)?run:\s*(\|)?(.*)$/u.exec(lines[i]);
      if (!stepMatch) continue;
      const baseIndent = stepMatch[1].length + (lines[i].includes('- run:') ? 2 : 0);
      const startLine = i + 1;
      let script = '';
      if (stepMatch[2] === '|') {
        let j = i + 1;
        let blockIndent = null;
        while (j < lines.length) {
          const line = lines[j];
          if (line.trim() === '') {
            script += '\n';
            j += 1;
            continue;
          }
          const indent = /^ */u.exec(line)[0].length;
          if (blockIndent === null) {
            if (indent <= baseIndent) break;
            blockIndent = indent;
          }
          if (indent < blockIndent) break;
          script += `${line.slice(blockIndent)}\n`;
          j += 1;
        }
        i = j - 1;
      } else {
        script = `${stepMatch[3].trim()}\n`;
      }
      const sanitized = script.replace(/\$\{\{[\s\S]*?\}\}/gu, 'DUMMY');
      execFileSync('bash', ['-n', '-c', sanitized], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      assert.ok(startLine > 0);
    }
  }
});
