/**
 * DSH SkillProvider backed by the build-injected upstream skill.
 *
 * The provider keeps a generic id (`ppt-report`); the displayed skill name,
 * description and version come from the injected SKILL.md and VERSION. This
 * shell does not rename or rewrite upstream content.
 */
import {
  DEFAULT_SKILL_DIR,
  PptReportSnapshotError,
  PPT_REPORT_ERROR_CODES,
  validateAndLoadPptReportSnapshot,
} from './snapshot.mjs';

export const PROVIDER_NAME = 'ppt-report';
export const SOURCE_NAME = 'bundled';
/** Matches DSH `@deepseek-ai/dsh-skill` `BUNDLED_SKILL_RANK` so project/user skills win. */
export const BUNDLED_SKILL_RANK = 600;

/** @param {{disableModelInvocation?: boolean}} skill */
export function invocationPolicyFor(skill) {
  return Object.freeze({
    modelInvocable: skill?.disableModelInvocation !== true,
    userInvocable: true,
  });
}

/**
 * Concise DSH runtime note prepended before the verbatim upstream body.
 *
 * @param {string} version
 * @returns {string}
 */
export function buildAdapterNotice(version) {
  return [
    '> **DSH 运行提示**',
    `> 本技能为随小原 Work 内置交付的原版 PPT 汇报技能（${version || 'unknown'}），正文与资源未改写。`,
    '> - 使用 `load_workspace_dependencies` 返回的 Python 运行 `scripts/` 下的脚本；仅在无结果时尝试 `python3`。不要创建 `.venv` 或执行 `pip install`。',
    '> - `references/`、`scripts/`、`assets/` 相对本技能 Base directory 解析；材料、JSON 与生成的 `.pptx` 写到用户工作目录。',
    '> - 单选确认使用 `ask_user_question`（`multi_select: false`，先输出可见说明且该轮仅发起该次工具调用）；可选看图/PDF 工具缺失时跳过该项检查并如实告知。',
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
    metadata: { version },
  };
}

/**
 * @param {{snapshotDir?: string}} [options]
 */
export function createPptReportSkillProvider({ snapshotDir = DEFAULT_SKILL_DIR } = {}) {
  let snapshot;
  try {
    snapshot = validateAndLoadPptReportSnapshot(snapshotDir);
  } catch (error) {
    if (error instanceof PptReportSnapshotError) throw error;
    throw new PptReportSnapshotError(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, error?.message ?? String(error));
  }
  const notice = buildAdapterNotice(snapshot.version);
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
