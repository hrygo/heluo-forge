/**
 * Bundled `xiaoyuan-mail` Skill registration for `@heluo/forge-plugin-mail`.
 * Idempotent per `skills` service instance using a `WeakMap` and full disposal.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAIL_SKILL_PROVIDER_NAME = 'forge-mail-skills';
export const MAIL_SKILL_NAME = 'xiaoyuan-mail';

const DEFAULT_SKILLS_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../skills',
);
const activeRegistrations = new WeakMap();

function parseSkillDocument(raw) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/u.exec(raw);
  if (!match) {
    return { description: '小原邮件只读对话助手', body: raw.trim() };
  }
  const frontmatter = match[1];
  const body = match[2].trim();
  const descMatch = /^description:\s*(.+)$/mu.exec(frontmatter);
  return {
    description: descMatch ? descMatch[1].trim() : '小原邮件只读对话助手',
    body,
  };
}

export function loadMailSkill({ skillsRoot = DEFAULT_SKILLS_ROOT } = {}) {
  const skillDir = join(resolve(skillsRoot), MAIL_SKILL_NAME);
  const skillPath = join(skillDir, 'SKILL.md');
  const raw = readFileSync(skillPath, 'utf8');
  const { description, body } = parseSkillDocument(raw);
  return Object.freeze({
    name: MAIL_SKILL_NAME,
    description,
    whenToUse: '当用户提及邮件、收件箱、未读消息、邮件待办、邮件晨报或需要总结邮件时使用；无需预先配置登录态。',
    body,
    resourceBase: skillDir,
    path: skillPath,
  });
}

function matchesRequest(request, expectedName) {
  if (typeof request === 'string') return request === expectedName;
  return request?.name === expectedName;
}

export function registerMailSkill(skillsSvc, { skillsRoot = DEFAULT_SKILLS_ROOT } = {}) {
  if (!skillsSvc || (typeof skillsSvc.registerProvider !== 'function' && typeof skillsSvc.register !== 'function')) {
    return Object.freeze({ registered: false, mode: 'unavailable', dispose: () => {} });
  }
  const existing = activeRegistrations.get(skillsSvc);
  if (existing) return existing;

  const loaded = loadMailSkill({ skillsRoot });
  const policy = Object.freeze({ modelInvocable: true, userInvocable: true });
  const metadata = Object.freeze({ domain: 'mail', package: '@heluo/forge-plugin-mail' });

  let rawDispose;
  let mode;
  if (typeof skillsSvc.registerProvider === 'function') {
    mode = 'provider';
    const candidate = Object.freeze({
      name: loaded.name,
      description: loaded.description,
      whenToUse: loaded.whenToUse,
      provider: MAIL_SKILL_PROVIDER_NAME,
      source: 'bundled',
      rank: 20,
      invocation: policy,
      locator: Object.freeze({ skill: loaded.name }),
      resourceBase: loaded.resourceBase,
      path: loaded.path,
      metadata,
    });
    rawDispose = skillsSvc.registerProvider(() => ({
      name: MAIL_SKILL_PROVIDER_NAME,
      list: async () => [candidate],
      get: async (request) => {
        if (!matchesRequest(request, loaded.name)) return undefined;
        return { ...candidate, content: loaded.body };
      },
    }));
  } else {
    mode = 'direct';
    rawDispose = skillsSvc.register({
      name: loaded.name,
      description: loaded.description,
      whenToUse: loaded.whenToUse,
      content: loaded.body,
      source: 'custom',
      invocation: policy,
      resourceBase: loaded.resourceBase,
      path: loaded.path,
      metadata,
    });
  }

  let disposed = false;
  const handle = Object.freeze({
    registered: true,
    mode,
    skillName: loaded.name,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      if (activeRegistrations.get(skillsSvc) === handle) activeRegistrations.delete(skillsSvc);
      try {
        if (typeof rawDispose === 'function') rawDispose();
      } catch {
        // Ignore host disposal errors.
      }
    },
  });
  activeRegistrations.set(skillsSvc, handle);
  return handle;
}
