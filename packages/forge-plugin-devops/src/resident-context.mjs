/**
 * Pure side-effect-free resident context declaration for @heluo/forge-plugin-devops.
 *
 * Single source of truth for the static tool metadata (`name` / `description` / `parameters`)
 * shared with `src/tools.mjs`, keeping `./resident-context` free of runtime/workspace imports
 * so offline FinOps gates can evaluate it in a bare checkout without `node_modules`.
 */

const SELF_TARGET = '@me';

const CONFIRM_SCHEMA = Object.freeze({
  type: 'object',
  description: 'Must match target verbatim.',
  properties: {
    object: { type: 'string', description: 'Target change ID' },
  },
  required: ['object'],
  additionalProperties: false,
});

export const DEVOPS_TOOL_SPECS = Object.freeze({
  forge_devops_query: Object.freeze({
    name: 'forge_devops_query',
    description:
      'Read-only DevOps query: change.read (single change raw+projection) or change.list (current DOP user changes; ' +
      'requires IAM session; target "@me" only, optional status). Returns envelope with source revision; missing ' +
      'structured status reports unknown, never success. Never writes.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['change.read', 'change.list'],
          description: 'Read action (matches policy catalog).',
        },
        target: {
          type: 'string',
          description: `change.read: change ID (e.g. CHG-2026-0042); change.list: "${SELF_TARGET}" only.`,
        },
        status: {
          type: 'string',
          description: 'change.list only: lowercase status filter.',
        },
      },
      required: ['action', 'target'],
      additionalProperties: false,
    },
  }),
  forge_devops_change_context: Object.freeze({
    name: 'forge_devops_change_context',
    description:
      'Aggregate read (change.read): change record + rendered context card in one call. Use forge_devops_query ' +
      'for raw facts. Repo/Issue/PR facts belong to Gitee tools (REPO_FACTS_EXTERNAL), never guessed here.',
    parameters: {
      type: 'object',
      properties: { target: { type: 'string', description: 'Change ID (e.g. CHG-2026-0042).' } },
      required: ['target'],
      additionalProperties: false,
    },
  }),
  forge_devops_change_update: Object.freeze({
    name: 'forge_devops_change_update',
    description:
      'Controlled write (change.clarification.write) via dop change update. Requires confirm.object === target ' +
      'and change read in this session; default denied without approval. Result is done/failed/unknown via ' +
      'change view readback — exit code alone is never success; unknown is never retried.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Change ID (e.g. CHG-2026-0042).' },
        summary: { type: 'string', description: 'Change title (summary)' },
        description: { type: 'string', description: 'Change description' },
        aiAc: { type: 'string', description: 'Acceptance criteria (--ai-ac)' },
        confirm: CONFIRM_SCHEMA,
      },
      required: ['target', 'confirm'],
      additionalProperties: false,
    },
  }),
  forge_devops_artifact_write: Object.freeze({
    name: 'forge_devops_artifact_write',
    description:
      'Write local artifact under <repo>/.dsh-devops/<change>/<kind>.md with 6-field front matter. ' +
      'context/review/report require body (reject data); clarify requires data.findings (reject body); ' +
      'plan requires data.criteria+items (reject body). Path escapes rejected; review needs commit+model; ' +
      'report needs evidence[]. Rejected clarify/plan writes nothing and returns problems/gaps+hint.',
    parameters: {
      type: 'object',
      properties: {
        repoRoot: { type: 'string', description: 'Target repo root path' },
        kind: { type: 'string', enum: ['context', 'clarify', 'plan', 'review', 'report'] },
        body: {
          type: 'string',
          description: 'Markdown body (no front matter); forbidden for clarify/plan',
        },
        data: {
          type: 'object',
          description: 'clarify: findings[]; plan: criteria[]+items[]; forbidden for other kinds',
          properties: {
            findings: {
              type: 'array',
              items: {},
              description: 'clarify items [{kind, question, basis, options[>=2], recommendation}]; invalid -> problems+hint',
            },
            criteria: {
              type: 'array',
              items: {},
              description: 'plan acceptance criteria (>=1, 1-based index)',
            },
            items: {
              type: 'array',
              items: {},
              description: 'plan items [{id, change, criterionIndex, verification[]}]; no stage/stages; invalid -> gaps+hint',
            },
          },
          additionalProperties: false,
        },
        meta: {
          type: 'object',
          description: 'Evidence metadata; review requires commit+model, report requires evidence[]',
          properties: {
            sourceType: { type: 'string', enum: ['mock', 'enterprise'] },
            sourceRevision: { type: 'string' },
            commit: { type: 'string' },
            model: { type: 'string' },
            evidence: { type: 'array', items: { type: 'object' } },
            generatedAt: { type: 'string' },
          },
          required: ['sourceType', 'sourceRevision'],
          additionalProperties: false,
        },
      },
      required: ['repoRoot', 'kind', 'meta'],
      additionalProperties: false,
    },
  }),
});

export function describeResidentContext() {
  return {
    schemaVersion: 1,
    package: '@heluo/forge-plugin-devops',
    tools: Object.values(DEVOPS_TOOL_SPECS).map((spec) => ({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      loadingTier: 'resident',
      registrationMode: 'static',
      sourceFile: 'packages/forge-plugin-devops/src/tools.mjs',
    })),
  };
}
