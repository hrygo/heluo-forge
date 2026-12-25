/**
 * DSH SkillProvider adapter for the bundled upstream skill.
 *
 * The provider itself is registered under the stable, repository-neutral id
 * `ppt-report`. The skill name, version and resource root come from the
 * upstream snapshot materialized at build time; this file is not replaced on
 * upstream upgrades. Project and user skills with the same name keep
 * precedence through rank 600.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_SKILL_DIR,
  PPT_REPORT_ERROR_CODES,
  PptReportSnapshotError,
  validateAndLoadPptReportSnapshot,
} from './snapshot.mjs';

export const PROVIDER_NAME = 'ppt-report';
export const SOURCE_NAME = 'bundled';
/** Matches DSH `@deepseek-ai/dsh-skill` `BUNDLED_SKILL_RANK` so project/user skills win. */
export const BUNDLED_SKILL_RANK = 600;
export const DEFAULT_ADAPTER_DOC = fileURLToPath(new URL('../docs/dsh-adapter.md', import.meta.url));
export const ADAPTER_DOC_RELATIVE_PATH = '../docs/dsh-adapter.md';

/**
 * Invocation policy derived from the bundled skill's frontmatter.
 *
 * @param {{disableModelInvocation?: boolean}} skill
 * @returns {{modelInvocable: boolean, userInvocable: boolean}}
 */
export function invocationPolicyFor(skill) {
  return Object.freeze({
    modelInvocable: skill?.disableModelInvocation !== true,
    userInvocable: true,
  });
}

/**
 * Concise DSH runtime adapter notice prepended before the verbatim upstream body.
 *
 * @param {{source?: {version?: string} | null}} [input]
 * @returns {string}
 */
export function buildAdapterNotice({ source } = {}) {
  const version = typeof source?.version === 'string' ? source.version : 'unknown';
  return [
    '> **DSH Runtime Adapter Notice**',
    `> Bundled upstream PPT report skill (${version}; included as provided).`,
    `> Follow the DSH runtime mapping in package doc \`docs/dsh-adapter.md\` (\`${ADAPTER_DOC_RELATIVE_PATH}\` relative to skill \`Base directory\`):`,
    '> - Resolve `references/`, `scripts/`, `assets/`, and `tests/fixtures/` against the skill `Base directory`; keep user inputs and outputs in the user workspace, not inside the installed skill directory.',
    '> - Run Python from `load_workspace_dependencies` when available; only when it returns `null` fall back to `python3`. Do not create `.venv`, run `pip install -r requirements.txt`, or fetch dependencies from the network.',
    '> - The bundled Python already provides `python-pptx`, `lxml`, and `Pillow`; the build injects `scripts/fontTools/` for offline imports. Run scripts from the skill directory so `import fontTools` resolves to that copy.',
    '> - Optional viewers/PDF tools (LibreOffice, PyMuPDF, `pdftotext`) may be absent: skip only that optional check and tell the user what was not verified.',
    '> - When `ask_user_question` is available, use it for the single recommendation choice with `multi_select: false`; otherwise send the skill\'s plain-text question once.',
  ].join('\n');
}

function candidateFor(skill, version) {
  return {
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse !== undefined ? { whenToUse: skill.whenToUse } : {}),
    invocation: { ...invocationPolicyFor(skill) },
    source: SOURCE_NAME,
    provider: PROVIDER_NAME,
    rank: BUNDLED_SKILL_RANK,
    resourceBase: { kind: 'directory', path: skill.dir },
    path: skill.skillFile,
    locator: { skill: skill.name },
    metadata: {
      version,
    },
  };
}

/**
 * Build a DSH SkillProvider backed by the validated bundled skill snapshot.
 *
 * @param {{snapshotDir?: string, adapterDocPath?: string, requireSourceManifest?: boolean}} [options]
 */
export function createPptReportSkillProvider({
  snapshotDir = DEFAULT_SKILL_DIR,
  adapterDocPath = DEFAULT_ADAPTER_DOC,
  requireSourceManifest = true,
} = {}) {
  const snapshot = validateAndLoadPptReportSnapshot(snapshotDir, { requireSourceManifest });
  const resolvedAdapterDoc = resolve(adapterDocPath);
  if (!existsSync(resolvedAdapterDoc)) {
    throw new PptReportSnapshotError(
      PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID,
      `DSH adapter guide is missing: ${resolvedAdapterDoc}`,
    );
  }
  const notice = buildAdapterNotice({ source: snapshot.source });
  const skill = snapshot.skill;

  return Object.freeze({
    name: PROVIDER_NAME,
    snapshot,
    list: async () => [candidateFor(skill, snapshot.version)],
    get: async (request) => {
      const name = typeof request === 'string'
        ? request
        : (typeof request?.locator?.skill === 'string' ? request.locator.skill : request?.name);
      if (typeof name !== 'string' || name !== skill.name) return undefined;
      return {
        ...candidateFor(skill, snapshot.version),
        content: `${notice}\n\n${skill.body}`,
      };
    },
  });
}
