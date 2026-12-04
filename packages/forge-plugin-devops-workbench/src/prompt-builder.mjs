/**
 * 工作台标准化工程提示词统一分派注册表（聚合各业务域提示词构造器）。
 */
import { ERROR_CODES, WorkbenchError } from './shared/errors.mjs';
import {
  MAX_DOC_INJECT_BYTES,
  MAX_ONE_SENTENCE_CHARS,
  NODATA_HTML_RE,
  stripHtmlToText,
  truncateUtf8Bytes,
} from './shared/prompt-utils.mjs';
import {
  buildRequirementPrompt,
  REQUIREMENT_PROMPT_ACTION_KEYS,
} from './domains/requirement/prompts.mjs';

export {
  MAX_DOC_INJECT_BYTES,
  MAX_ONE_SENTENCE_CHARS,
  NODATA_HTML_RE,
  stripHtmlToText,
  truncateUtf8Bytes,
};

export const DOMAIN_PROMPT_SPECS = Object.freeze([
  Object.freeze({ domain: 'requirement', keys: REQUIREMENT_PROMPT_ACTION_KEYS, build: buildRequirementPrompt }),
]);

export const PROMPT_ACTION_KEYS = Object.freeze(
  DOMAIN_PROMPT_SPECS.flatMap((entry) => entry.keys),
);

/**
 * 按 actionKey 查找所属领域提示词注册项（单一真源）。
 *
 * @param {string} actionKey
 */
export function findPromptDomainSpec(actionKey) {
  return DOMAIN_PROMPT_SPECS.find((item) => item.keys.includes(actionKey)) ?? null;
}

/**
 * 统一提示词构建入口（按 actionKey 路由至所属领域构造器）。
 *
 * @param {object} spec
 */
export function buildWorkbenchPrompt(spec) {
  if (!spec || typeof spec !== 'object') {
    throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, '提示词构造参数必须为对象');
  }
  const entry = findPromptDomainSpec(spec.actionKey);
  if (entry) {
    return entry.build(spec);
  }
  throw new WorkbenchError(ERROR_CODES.BAD_REQUEST, `一期不支持的提示词动作键: ${String(spec.actionKey ?? '')}`);
}
