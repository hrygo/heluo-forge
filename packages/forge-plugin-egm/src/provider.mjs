/**
 * DSH SkillProvider adapter for the bundled EGM snapshot.
 *
 * Registers provider `egm` with rank 600 (so project 100/200 and user 400/500
 * skills override bundled entries). Only the `/egm` router is model-invocable;
 * the 8 specialist workflows remain explicit user `/egm-*` commands.
 * `get()` prepends a concise DSH adapter notice and keeps the upstream body
 * verbatim.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_SNAPSHOT_DIR,
  EGM_ROUTER_SKILL,
  EgmSnapshotError,
  EGM_ERROR_CODES,
  validateAndLoadEgmSnapshot,
} from './snapshot.mjs';

export const PROVIDER_NAME = 'egm';
export const SOURCE_NAME = 'egm';
/** Matches DSH `@deepseek-ai/dsh-skill` `BUNDLED_SKILL_RANK` so project/user skills win. */
export const BUNDLED_SKILL_RANK = 600;
export const DEFAULT_ADAPTER_DOC = fileURLToPath(new URL('../docs/dsh-adapter.md', import.meta.url));

/**
 * Invocation policy per EGM skill.
 *
 * Intentional single policy deviation from upstream `disable-model-invocation: true`:
 * `/egm` allows model invocation so natural language enters the EGM router; the
 * 8 specialist skills require explicit user `/egm-*` invocation.
 *
 * @param {string} skillName
 * @returns {{modelInvocable: boolean, userInvocable: boolean}}
 */
export function invocationPolicyFor(skillName) {
  return Object.freeze({
    modelInvocable: skillName === EGM_ROUTER_SKILL,
    userInvocable: true,
  });
}

/**
 * Concise DSH runtime adapter notice prepended before the verbatim upstream skill body.
 *
 * @param {{adapterDocPath: string, source?: {commit?: string, version?: string} | null}} input
 * @returns {string}
 */
export function buildAdapterNotice({ adapterDocPath, source }) {
  const provenance = source?.commit
    ? `Bundled upstream EGM (${source.version ?? 'unknown'}, commit ${source.commit.slice(0, 12)}, Apache-2.0; not an official Google product).`
    : 'Bundled upstream EGM (Apache-2.0; not an official Google product).';
  return [
    '> **DSH Runtime Adapter Notice**',
    `> ${provenance}`,
    `> Follow the DSH runtime mapping in \`${adapterDocPath}\`:`,
    '> - Ignore Codex/ChatGPT/Claude preflight branches (`../../docs/codex.md`, `${CLAUDE_PLUGIN_ROOT}/docs/claude.md`).',
    '> - Resolve relative paths (`../../resources/...`, `../../agents/...`, `../../docs/...`) against this skill\'s `Base directory for this skill:`.',
    '> - Use fresh-context `subagent` for Goldfish reviewers (never `subagent_fork`); if nested dispatch is unavailable, spawn reviewers directly in parallel.',
    '> - For single-select approval gates, call `ask_user_question` (`is_multi_select: false`, one question per turn, sole tool call in that turn) after emitting visible chat text.',
    '> - Use `awk \'END{print NR}\' <file>` for line counts, and follow `../../resources/execution_instructions.md` stage order and artifact rules.',
  ].join('\n');
}

function candidateFor(skill) {
  const invocation = invocationPolicyFor(skill.name);
  return {
    name: skill.name,
    description: skill.description,
    ...(skill.whenToUse !== undefined ? { whenToUse: skill.whenToUse } : {}),
    invocation: { ...invocation },
    source: SOURCE_NAME,
    provider: PROVIDER_NAME,
    rank: BUNDLED_SKILL_RANK,
    resourceBase: { kind: 'directory', path: skill.dir },
    path: skill.skillFile,
    locator: { skill: skill.name },
    metadata: {
      upstream: 'google/elephant-goldfish-model',
      license: 'Apache-2.0',
    },
  };
}

/**
 * Build a DSH SkillProvider backed by the validated EGM snapshot.
 *
 * @param {{snapshotDir?: string, adapterDocPath?: string, requireSourceManifest?: boolean}} [options]
 */
export function createEgmSkillProvider({
  snapshotDir = DEFAULT_SNAPSHOT_DIR,
  adapterDocPath = DEFAULT_ADAPTER_DOC,
  requireSourceManifest = true,
} = {}) {
  const snapshot = validateAndLoadEgmSnapshot(snapshotDir, { requireSourceManifest });
  const resolvedAdapterDoc = resolve(adapterDocPath);
  if (!existsSync(resolvedAdapterDoc)) {
    throw new EgmSnapshotError(
      EGM_ERROR_CODES.SNAPSHOT_INVALID,
      `DSH adapter guide is missing: ${resolvedAdapterDoc}`,
    );
  }
  const notice = buildAdapterNotice({ adapterDocPath: resolvedAdapterDoc, source: snapshot.source });
  const byName = new Map(snapshot.skills.map((skill) => [skill.name, skill]));

  return Object.freeze({
    name: PROVIDER_NAME,
    snapshot,
    list: async () => snapshot.skills.map(candidateFor),
    get: async (request) => {
      const name = typeof request === 'string'
        ? request
        : (typeof request?.locator?.skill === 'string' ? request.locator.skill : request?.name);
      if (typeof name !== 'string' || name.length === 0) return undefined;
      const skill = byName.get(name);
      if (skill === undefined) return undefined;
      return {
        ...candidateFor(skill),
        content: `${notice}\n\n${skill.body}`,
      };
    },
  });
}
