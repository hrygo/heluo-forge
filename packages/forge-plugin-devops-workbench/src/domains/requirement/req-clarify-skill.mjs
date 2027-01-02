/**
 * 需求域随包 `req-clarify` Skill 资源加载与宿主注册器（CORP-DSH-DESIGN-028A §5.3）。
 *
 * 严格约束：
 *   1. 对齐 `@heluo/forge-engineering-bundle` 契约：`BUNDLED_SKILL_RANK = 600`、`source: 'bundled'`、
 *      `resourceBase` 精确指向 `skills/req-clarify` 目录以保障 `references/*.md` 相对路径正确解析；
 *   2. 使用 `WeakMap` 保证同 `skillsSvc` 实例幂等注册与卸载清理，不引入全局可变数组；
 *   3. 仅允许导入 Node 内置模块与 `../../shared/*`（符合单向分层依赖守卫）。
 */
import { Buffer } from 'node:buffer';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ERROR_CODES, WorkbenchError } from '../../shared/errors.mjs';

/** 与 DSH 宿主 `BUNDLED_SKILL_RANK` 对齐（rc.5 `dsh-skill`）。 */
export const BUNDLED_SKILL_RANK = 600;
/** 旧需求澄清 Skill 代码级静默开关：保留源码与导出，默认不随宿主激活注册。 */
export const LEGACY_REQ_CLARIFY_ENABLED = false;
export const REQ_CLARIFY_SKILL_NAME = 'req-clarify';
export const DOP_REQ_DOCGEN_SKILL_NAME = 'dop-req-docgen';
export const DOP_STORY_SPLIT_SKILL_NAME = 'dop-story-split';
export const REQ_CLARIFY_PROVIDER_NAME = 'forge-devops-workbench-skills';
export const DEFAULT_SKILLS_ROOT = resolve(
  fileURLToPath(new URL('../../../skills', import.meta.url)),
);

const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/u;
const SKILL_NAME_MAX = 64;
const SKILL_DESCRIPTION_MAX = 1024;

const activeRegistrations = new WeakMap();

function unquoteYamlScalar(value) {
  if (
    value.length >= 2
    && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * 解析并强校验 Agent Skill 前导 YAML frontmatter。
 *
 * @param {string} rawText
 * @param {{ expectedName?: string }} [options]
 * @returns {{ frontmatter: Record<string, string>, body: string }}
 */
export function parseSkillFrontmatter(rawText, { expectedName = REQ_CLARIFY_SKILL_NAME } = {}) {
  const normalized = String(rawText ?? '').replaceAll('\r\n', '\n');
  if (!normalized.startsWith('---\n')) {
    throw new WorkbenchError(ERROR_CODES.INTERNAL_ERROR, 'Skill SKILL.md 缺少前导 YAML frontmatter');
  }
  const lines = normalized.split('\n');
  const closeIndex = lines.indexOf('---', 1);
  if (closeIndex === -1) {
    throw new WorkbenchError(ERROR_CODES.INTERNAL_ERROR, 'Skill YAML frontmatter 缺少闭合 "---" 行');
  }

  const fields = new Map();
  for (let i = 1; i < closeIndex; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const match = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/u.exec(line);
    if (!match) {
      throw new WorkbenchError(
        ERROR_CODES.INTERNAL_ERROR,
        `Skill YAML frontmatter 第 ${i + 1} 行不是有效键值对`,
      );
    }
    const rest = match[2].trim();
    const isQuoted = rest.length >= 2
      && ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'")));
    if (!isQuoted && /:(?:[ \t]|$)/u.test(rest)) {
      throw new WorkbenchError(
        ERROR_CODES.INTERNAL_ERROR,
        `Skill YAML frontmatter 第 ${i + 1} 行包含未加引号的 ": " 标量值`,
      );
    }
    fields.set(match[1], unquoteYamlScalar(rest));
  }

  const name = fields.get('name');
  if (typeof name !== 'string' || name.length === 0) {
    throw new WorkbenchError(ERROR_CODES.INTERNAL_ERROR, 'Skill frontmatter 缺少必填字段 name');
  }
  if (name.length > SKILL_NAME_MAX) {
    throw new WorkbenchError(ERROR_CODES.INTERNAL_ERROR, `Skill name 长度超过 ${SKILL_NAME_MAX}`);
  }
  if (!SKILL_NAME_PATTERN.test(name)) {
    throw new WorkbenchError(ERROR_CODES.INTERNAL_ERROR, `Skill name "${name}" 必须为小写 kebab-case`);
  }
  if (expectedName && name !== expectedName) {
    throw new WorkbenchError(
      ERROR_CODES.INTERNAL_ERROR,
      `Skill name "${name}" 与目录名 "${expectedName}" 不一致`,
    );
  }

  const description = fields.get('description');
  if (typeof description !== 'string' || description.trim().length === 0) {
    throw new WorkbenchError(ERROR_CODES.INTERNAL_ERROR, 'Skill frontmatter 缺少必填字段 description');
  }
  if (description.length > SKILL_DESCRIPTION_MAX) {
    throw new WorkbenchError(
      ERROR_CODES.INTERNAL_ERROR,
      `Skill description 长度超过 ${SKILL_DESCRIPTION_MAX}`,
    );
  }
  if (/^[>|][+-]?$/u.test(description.trim())) {
    throw new WorkbenchError(
      ERROR_CODES.INTERNAL_ERROR,
      'Skill description 必须为单行字符串，不允许 YAML 块标量',
    );
  }

  const body = lines.slice(closeIndex + 1).join('\n').replace(/^\n+/u, '');
  if (body.trim().length === 0) {
    throw new WorkbenchError(ERROR_CODES.INTERNAL_ERROR, 'Skill 正文内容不能为空');
  }

  return {
    frontmatter: Object.freeze(Object.fromEntries(fields)),
    body,
  };
}

function loadBundledSkillByName(skillName, whenToUse, { skillsRoot = DEFAULT_SKILLS_ROOT } = {}) {
  const rootDir = resolve(skillsRoot || DEFAULT_SKILLS_ROOT);
  const skillDir = join(rootDir, skillName);
  const skillFile = join(skillDir, 'SKILL.md');
  if (!existsSync(skillFile)) {
    throw new WorkbenchError(ERROR_CODES.NOT_FOUND, `缺少随包 Skill 文件: ${skillName}/SKILL.md`);
  }

  const rawText = readFileSync(skillFile, 'utf8');
  const { frontmatter, body } = parseSkillFrontmatter(rawText, {
    expectedName: skillName,
  });

  return Object.freeze({
    name: frontmatter.name,
    description: frontmatter.description,
    whenToUse,
    body,
    path: skillFile,
    resourceBase: Object.freeze({ kind: 'directory', path: skillDir }),
    bytes: Buffer.byteLength(body, 'utf8'),
  });
}

/**
 * 从包内或指定目录读取并校验旧版 `req-clarify/SKILL.md`（代码级静默保留）。
 *
 * @param {{ skillsRoot?: string }} [options]
 */
export function loadReqClarifySkill({ skillsRoot = DEFAULT_SKILLS_ROOT } = {}) {
  return loadBundledSkillByName(
    REQ_CLARIFY_SKILL_NAME,
    '当用户从工作台「需求澄清与编写」发起需求梳理、在主对话附带文档或原型截图讨论需求、或使用 /req-clarify 期望产出一份结构化 Word（.docx）需求文档时加载。',
    { skillsRoot },
  );
}

/**
 * 从包内或指定目录读取并校验新版业务需求工作区 Skill `dop-req-docgen/SKILL.md`。
 *
 * @param {{ skillsRoot?: string }} [options]
 */
export function loadDocgenSkill({ skillsRoot = DEFAULT_SKILLS_ROOT } = {}) {
  return loadBundledSkillByName(
    DOP_REQ_DOCGEN_SKILL_NAME,
    '当用户从工作台「业务需求文档工作区」发起业务需求多轮澄清、逐章成文、单章润色、可选金鱼独立评审（EGM）并落库 RDP，或使用 /dop-req-docgen 时加载。',
    { skillsRoot },
  );
}

/**
 * 从包内或指定目录读取并校验用户故事智能拆分 Skill `dop-story-split/SKILL.md`。
 *
 * @param {{ skillsRoot?: string }} [options]
 */
export function loadStorySplitSkill({ skillsRoot = DEFAULT_SKILLS_ROOT } = {}) {
  return loadBundledSkillByName(
    DOP_STORY_SPLIT_SKILL_NAME,
    '当用户从工作台「我的需求」发起「拆解用户故事」4 步工作区（选范围与未关联条目 → 规划骨架 → 逐条细化 AC → 排期落库 DOP），或使用 /dop-story-split 时加载。',
    { skillsRoot },
  );
}

function matchesSkillRequest(request, expectedName) {
  if (typeof request === 'string') {
    return request === expectedName;
  }
  if (!request || typeof request !== 'object') return false;
  if (request.locator?.skill === expectedName) {
    if (typeof request.name === 'string' && request.name.length > 0) {
      return request.name === expectedName;
    }
    return true;
  }
  return request.name === expectedName;
}

function registerLoadedSkills(skillsSvc, loadedList, { logger } = {}) {
  const list = Array.isArray(loadedList) ? loadedList.filter(Boolean) : [loadedList].filter(Boolean);
  const primaryName = list[0]?.name || '';
  if (
    !skillsSvc
    || list.length === 0
    || (typeof skillsSvc.registerProvider !== 'function' && typeof skillsSvc.register !== 'function')
  ) {
    return Object.freeze({
      registered: false,
      mode: 'unavailable',
      skillName: primaryName,
      skillNames: list.map((it) => it.name),
      dispose: () => {},
    });
  }

  const signature = list.map((it) => it.name).join(',');
  const existing = activeRegistrations.get(skillsSvc);
  if (existing && existing.signature === signature) {
    return existing;
  }

  const policy = Object.freeze({
    modelInvocable: true,
    userInvocable: true,
  });
  const metadata = Object.freeze({
    domain: 'requirement',
    package: '@heluo/forge-plugin-devops-workbench',
  });

  let rawDispose;
  let mode;

  if (typeof skillsSvc.registerProvider === 'function') {
    mode = 'provider';
    const candidates = list.map((loaded) => ({
      loaded,
      meta: Object.freeze({
        name: loaded.name,
        description: loaded.description,
        whenToUse: loaded.whenToUse,
        provider: REQ_CLARIFY_PROVIDER_NAME,
        source: 'bundled',
        rank: BUNDLED_SKILL_RANK,
        invocation: policy,
        locator: Object.freeze({ skill: loaded.name }),
        resourceBase: loaded.resourceBase,
        path: loaded.path,
        metadata,
      }),
    }));

    rawDispose = skillsSvc.registerProvider(() => ({
      name: REQ_CLARIFY_PROVIDER_NAME,
      list: async () => candidates.map((c) => c.meta),
      get: async (request) => {
        const hit = candidates.find((c) => matchesSkillRequest(request, c.loaded.name));
        if (!hit) return undefined;
        return {
          ...hit.meta,
          content: hit.loaded.body,
        };
      },
    }));
  } else {
    mode = 'direct';
    const disposers = list.map((loaded) => skillsSvc.register({
      name: loaded.name,
      description: loaded.description,
      whenToUse: loaded.whenToUse,
      content: loaded.body,
      source: 'custom',
      invocation: policy,
      resourceBase: loaded.resourceBase,
      path: loaded.path,
      metadata,
    }));
    rawDispose = () => {
      for (const fn of disposers) {
        try { fn?.(); } catch { /* ignore */ }
      }
    };
  }

  let disposed = false;
  const handle = Object.freeze({
    registered: true,
    mode,
    skillName: primaryName,
    skillNames: Object.freeze(list.map((it) => it.name)),
    signature,
    provider: REQ_CLARIFY_PROVIDER_NAME,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (activeRegistrations.get(skillsSvc) === handle) {
        activeRegistrations.delete(skillsSvc);
      }
      try {
        rawDispose?.();
      } catch {
        // 忽略宿主重复注销异常
      }
    },
  });

  activeRegistrations.set(skillsSvc, handle);
  for (const loaded of list) {
    logger?.('workbench.skills.registered', {
      skillName: loaded.name,
      mode,
      bytes: loaded.bytes,
    });
  }

  return handle;
}

function registerLoadedSkill(skillsSvc, loaded, options = {}) {
  return registerLoadedSkills(skillsSvc, [loaded], options);
}

/**
 * 向 DSH 宿主 `ctx.skills` 幂等注册旧版随包 `req-clarify` Skill（代码级静默，仅显式调用时使用）。
 *
 * @param {object | null | undefined} skillsSvc
 * @param {{ skillsRoot?: string, logger?: Function }} [options]
 */
export function registerReqClarifySkill(skillsSvc, { skillsRoot = DEFAULT_SKILLS_ROOT, logger } = {}) {
  if (
    !skillsSvc
    || (typeof skillsSvc.registerProvider !== 'function' && typeof skillsSvc.register !== 'function')
  ) {
    return Object.freeze({
      registered: false,
      mode: 'unavailable',
      skillName: REQ_CLARIFY_SKILL_NAME,
      dispose: () => {},
    });
  }
  const loaded = loadReqClarifySkill({ skillsRoot });
  return registerLoadedSkill(skillsSvc, loaded, { logger });
}

/**
 * 向 DSH 宿主 `ctx.skills` 幂等注册默认活跃的业务需求文档工作区 Skill (`dop-req-docgen`)。
 * 旧版 `req-clarify` 保持代码级静默不默认挂载。
 *
 * @param {object | null | undefined} skillsSvc
 * @param {{ skillsRoot?: string, logger?: Function }} [options]
 */
export function registerDocgenSkill(skillsSvc, { skillsRoot = DEFAULT_SKILLS_ROOT, logger } = {}) {
  if (
    !skillsSvc
    || (typeof skillsSvc.registerProvider !== 'function' && typeof skillsSvc.register !== 'function')
  ) {
    return Object.freeze({
      registered: false,
      mode: 'unavailable',
      skillName: DOP_REQ_DOCGEN_SKILL_NAME,
      skillNames: [DOP_REQ_DOCGEN_SKILL_NAME, DOP_STORY_SPLIT_SKILL_NAME],
      dispose: () => {},
    });
  }
  const loadedList = [loadDocgenSkill({ skillsRoot })];
  try {
    loadedList.push(loadStorySplitSkill({ skillsRoot }));
  } catch {
    // 兼容仅挂载自定义目录单测场景（仅提供 dop-req-docgen 时不阻断）
  }
  return registerLoadedSkills(skillsSvc, loadedList, { logger });
}
