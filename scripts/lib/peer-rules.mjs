/**
 * Pure peer-dependency rules shared by bundle audits and the standalone
 * `aihub-gate` CLI (zero `node:fs` and zero `node:child_process`).
 */
import { ENTERPRISE_BASE, forgePackageRole } from './forge-dependency-rules.mjs';

/**
 * 允许出现在发布物里的 peer：由宿主（DSH Web 外壳）提供的运行时。
 * 浏览器半只 `require('react')`，把它写进 peer 是为了让装错环境时立刻报错，
 * 而不是在页面里炸成 `Cannot find module`。
 */
export const HOST_PEERS = new Set(['react']);

/** 允许的 peer 版本范围：具体 semver 范围（`>=18`、`^18.2.0`、`~18.2.0`），不接受 `workspace:`、`*`、URL 或本地路径。 */
const HOST_PEER_RANGE = /^(?:\^|~|>=)?\s?\d+(?:\.\d+){0,2}$/u;

/**
 * 发布物的 peer 规则：企业底座由独立合同验证，其他仅允许宿主 peer，
 * 且必须同时满足三条——键在白名单、`peerDependenciesMeta[key].optional === true`、
 * 值是具体 semver 范围（禁 `workspace:*`）。peer 不进闭包、不进 `bundledDependencies`、
 * 不出现在 tarball 的 `node_modules/` 里；其余情形保持原有 `unclosed peerDependencies` 文案。
 */
export function peerDependencyErrors(label, pkg, { prefix = 'bundle: ' } = {}) {
  const errors = [];
  const peers = Object.entries(pkg.peerDependencies ?? {});
  const meta = pkg.peerDependenciesMeta ?? {};
  for (const [dep, spec] of peers) {
    if (dep === ENTERPRISE_BASE && forgePackageRole(pkg) === 'consumer') continue;
    if (!HOST_PEERS.has(dep)) {
      errors.push(`${prefix}${label} has unclosed peerDependencies`);
      continue;
    }
    if (meta?.[dep]?.optional !== true) {
      errors.push(`${prefix}${label} peer ${dep} must be declared optional in peerDependenciesMeta`);
      continue;
    }
    if (typeof spec !== 'string' || spec.startsWith('workspace:') || !HOST_PEER_RANGE.test(spec.trim())) {
      errors.push(`${prefix}${label} peer ${dep} must be a semver range (got ${JSON.stringify(spec)})`);
    }
  }
  if (Object.keys(pkg.optionalDependencies ?? {}).length > 0) errors.push(`${prefix}${label} has unclosed optionalDependencies`);
  return errors;
}
