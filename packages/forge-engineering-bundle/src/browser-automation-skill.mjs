/**
 * 随包分发 `enterprise-browser-automation` Skill 的 Host 注册入口（issue #1149）。
 *
 * 只把包内 `skills/browser-automation/` 注册到宿主 `skills` 服务的发现面：
 * 发现面只给摘要，正文只在 `get()` 时按需读取。本模块不执行 pnpm、不起浏览器、
 * 不联网，也不修改用户配置——装配与执行由技能正文引导 agent 与用户完成。
 *
 * 资源根在包内，安装后仍可读；资源缺失或 frontmatter 不成形时在装配期就报错，
 * 不把半截技能挂到宿主目录。宿主没有 `skills` 服务时安静跳过（`inject` 语义）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 插件标识：与补丁层 `id: heluo-browser-automation-skill` 对应。 */
export const name = 'enterprise-browser-automation';

/** 没有 Skill 服务时不激活该行（宿主 Loader 语义）。 */
export const inject = Object.freeze(['skills']);

/** 用户可见技能名：与 `enterprise-issue-delivery` 同属 `enterprise-*` 命名空间。 */
export const SKILL_NAME = 'enterprise-browser-automation';

/** Skill Provider 名；候选里的 `provider` 必须与它一致（宿主 validateCandidate 的硬要求）。 */
export const PROVIDER_NAME = 'enterprise-browser-automation';

/** 包内资源根：`packages/forge-engineering-bundle/skills/browser-automation`。 */
export const RESOURCE_BASE = fileURLToPath(new URL('../skills/browser-automation', import.meta.url));

/** 正文文件；实际存在性与 frontmatter 是否成形在 apply 时校验。 */
export const SKILL_PATH = join(RESOURCE_BASE, 'SKILL.md');

/** 与 `enterprise-issue-delivery` 相同的可见策略：可发现不等于授权，执行前仍需用户同意。 */
export const INVOCATION = Object.freeze({ modelInvocable: true, userInvocable: true });

/** 与宿主 `BUNDLED_SKILL_RANK` 同值（不 import 宿主包，离线用例也能装载）。 */
const BUNDLED_SKILL_RANK = 600;

export const WHEN_TO_USE = '当用户要求在内网浏览器中打开、操作、采集或核验指定网页，或指令点名 browser-automation / enterprise-browser-automation 时按需加载；安装依赖与启动浏览器前需用户明确确认。';

export class BrowserAutomationSkillError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'BrowserAutomationSkillError';
    this.code = code;
  }
}

/** 每个 Context 上已装配的 teardown；同 Context 重放同一行时幂等，不触发宿主重名错误。 */
const ASSEMBLED = new WeakMap();

function unquoteYamlScalar(value) {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2
    && ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** 解析 Agent Skill 的 YAML frontmatter 与正文，确保 description 与 SKILL.md 单一真源一致。 */
function readSkillDocument() {
  if (!existsSync(SKILL_PATH)) {
    throw new BrowserAutomationSkillError(`browser automation skill resource is missing: ${SKILL_PATH}`, 'BROWSER_AUTOMATION_SKILL_MISSING');
  }
  const text = readFileSync(SKILL_PATH, 'utf8');
  if (!text.startsWith('---\n')) {
    throw new BrowserAutomationSkillError('browser automation SKILL.md has no YAML frontmatter', 'BROWSER_AUTOMATION_SKILL_INVALID');
  }
  const close = text.indexOf('\n---\n', 4);
  if (close === -1) {
    throw new BrowserAutomationSkillError('browser automation SKILL.md frontmatter is not closed', 'BROWSER_AUTOMATION_SKILL_INVALID');
  }
  const frontmatter = text.slice(4, close);
  const descMatch = /^description:[ \t]*(.+)$/mu.exec(frontmatter);
  const description = descMatch ? unquoteYamlScalar(descMatch[1]) : '';
  if (description.length === 0) {
    throw new BrowserAutomationSkillError('browser automation SKILL.md frontmatter is missing description', 'BROWSER_AUTOMATION_SKILL_INVALID');
  }
  const body = text.slice(close + 5).replace(/^\n+/u, '');
  if (body.length === 0) {
    throw new BrowserAutomationSkillError('browser automation SKILL.md has an empty body', 'BROWSER_AUTOMATION_SKILL_INVALID');
  }
  return { description, body };
}

export const DESCRIPTION = readSkillDocument().description;

function candidateFor(description = DESCRIPTION) {
  return {
    name: SKILL_NAME,
    description,
    whenToUse: WHEN_TO_USE,
    provider: PROVIDER_NAME,
    source: 'bundled',
    rank: BUNDLED_SKILL_RANK,
    invocation: INVOCATION,
    locator: { skill: 'browser-automation' },
    resourceBase: { kind: 'directory', path: RESOURCE_BASE },
    path: SKILL_PATH,
    metadata: { owner: 'platform', category: 'browser-automation' },
  };
}

/** 宿主 `get()` 交来的是 candidate；历史调用方也可能直接传 name 字符串。 */
function isOwnRequest(request) {
  if (typeof request === 'string') return request === SKILL_NAME;
  if (request === null || typeof request !== 'object') return false;
  if (request.locator?.skill === 'browser-automation') return true;
  return request.name === SKILL_NAME;
}

/**
 * 挂载内网浏览器自动化 Skill。
 *
 * @param {{skills?: object, effect?: Function}} ctx 宿主上下文
 * @returns {(() => void) | undefined} 卸载函数（同时登记在 ctx.effect 上）
 */
export function apply(ctx) {
  if (ctx === null || typeof ctx !== 'object') return undefined;
  const skills = ctx.skills;
  const canProvider = typeof skills?.registerProvider === 'function';
  const canRegister = typeof skills?.register === 'function';
  if (!canProvider && !canRegister) return undefined;

  const existing = ASSEMBLED.get(ctx);
  if (existing !== undefined) return existing;

  const { description, body: content } = readSkillDocument();
  let unregister;
  if (canProvider) {
    unregister = skills.registerProvider(() => ({
      name: PROVIDER_NAME,
      list: async () => [candidateFor(description)],
      get: async (request) => (isOwnRequest(request) ? { ...candidateFor(description), content } : undefined),
    }));
  } else {
    unregister = skills.register({
      name: SKILL_NAME,
      description,
      whenToUse: WHEN_TO_USE,
      content,
      source: 'custom',
      invocation: INVOCATION,
      resourceBase: { kind: 'directory', path: RESOURCE_BASE },
      path: SKILL_PATH,
      metadata: { owner: 'platform', category: 'browser-automation' },
    });
  }

  let disposed = false;
  const teardown = () => {
    if (disposed) return;
    disposed = true;
    ASSEMBLED.delete(ctx);
    if (typeof unregister === 'function') unregister();
  };
  ASSEMBLED.set(ctx, teardown);
  if (typeof ctx.effect === 'function') ctx.effect(() => teardown);
  return teardown;
}

export default Object.freeze({ name, inject, apply, SKILL_NAME, PROVIDER_NAME, RESOURCE_BASE, SKILL_PATH, INVOCATION, DESCRIPTION, WHEN_TO_USE });
