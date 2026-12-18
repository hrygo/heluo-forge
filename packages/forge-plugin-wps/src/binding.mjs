/**
 * 身份绑定判定：手里这份云文档凭据，是不是**当前 DSH 登录用户**的。
 *
 * 为什么需要一层判定，而不是直接信 KSO：
 *
 *   授权页走企业统一认证，KSO 在**服务端**建立了「IAM 主体 ↔ kso 账号」映射，
 *   所以「这张 token 属于谁」在服务端是明确的。但客户端拿不到那个映射——它只拿得到
 *   用户对象里的 `ex_user_id`。实测该字段就是工号，而 IAM 的 `principal.subject`
 *   当前也是工号，于是两者可以**直接相等比对**，这是硬校验。
 *
 *   这个「相等」是环境事实，不是协议保证。所以另给一个显式开关 `strictIdentity`：
 *   默认要求两者相等；若某天 IAM 把 subject 换成 UUID，运维关掉它即可退到标签比对，
 *   不必改代码。**不做「自动识别编码漂移」**——试过，做不到：
 *   「工号不等且 subject 变了」既可能是换了编码，也可能是换了一个人，本地没有任何
 *   信息能区分。硬拆成两态只会留一个静默放行的后门。
 *
 * 四态与处置：
 *
 *   verified    工号 == subject           硬校验通过，正常使用
 *   tagged      无工号，发起人标签一致      软校验，可用但界面标「未核验」
 *   mismatch    工号或标签对不上           拒绝，要求重新授权
 *   unverified  没有 IAM 会话             离线/单机模式，可用但明确标「未接入统一身份」
 *
 * 三条纪律：
 *   1. **绝不 fallback 到「随便找一条能用的 grant」**。一旦回落，绑定就是装饰品。
 *   2. 工号比不透明 subject 更敏感，只能留在判定与存储里，**不进日志、不进工具返回值**。
 *   3. `getSession()` 是快照且不刷新，所以每次判定都要现读，不能缓存 principal。
 */

import { DocsError, KIND, REASON } from './errors.mjs';

export const BINDING = Object.freeze({
  VERIFIED: 'verified',
  TAGGED: 'tagged',
  MISMATCH: 'mismatch',
  UNVERIFIED: 'unverified',
});

/** 需要拦下来的状态。只有一种：判定不了「是同一个人」。 */
const BLOCKED = new Set([BINDING.MISMATCH]);

/**
 * 安全读当前 principal。
 *
 * `ctx.iam.getSession()` 在严格注入代理下、或宿主尚未就绪时会抛；IAM 未登录时
 * 返回的对象没有 `principal`。两种情况都归一成 `null`——调用方据此走 unverified，
 * 而不是把「没接 IAM」当成错误。
 *
 * @param {{ getSession?: Function } | null | undefined} iam
 * @returns {{ issuer: string, subject: string } | null}
 */
export function readPrincipal(iam) {
  if (!iam || typeof iam.getSession !== 'function') return null;
  let session;
  try {
    session = iam.getSession();
  } catch {
    return null;
  }
  if (!session || session.signedIn === false) return null;
  const principal = session.principal;
  if (!principal || typeof principal !== 'object') return null;
  const subject = typeof principal.subject === 'string' ? principal.subject.trim() : '';
  if (subject === '') return null;
  const issuer = typeof principal.issuer === 'string' ? principal.issuer.trim() : '';
  return { issuer, subject };
}

/** issuer 规范化：大小写与尾斜杠的差异不该把同一个人算成两个。 */
export function normalizeIssuer(issuer) {
  return String(issuer ?? '').trim().toLowerCase().replace(/\/+$/, '');
}

/**
 * 判定 grant 与当前 principal 的绑定关系。
 *
 * `strictIdentity` 默认 true：工号必须等于 subject。关掉它只适用于一种情况——
 * 该环境的 IAM subject 不是工号（换成了 UUID 之类），硬校验无从谈起，只能退到
 * 发起人标签。这是显式的运维决策，不是代码猜的。
 *
 * @param {object | undefined} grant 存储里的授权记录（可能没有）
 * @param {{ issuer: string, subject: string } | null} principal
 * @param {{ strictIdentity?: boolean }} [options]
 * @returns {string} BINDING 之一
 */
export function bindingOf(grant, principal, { strictIdentity = true } = {}) {
  if (!grant) return BINDING.UNVERIFIED;
  // 没有 IAM 会话：离线部署。不是错误，但也不能声称「已核验」。
  if (!principal) return BINDING.UNVERIFIED;

  const tag = grant.boundPrincipal;
  const tagMatches = Boolean(
    tag
    && typeof tag === 'object'
    && normalizeIssuer(tag.issuer) === normalizeIssuer(principal.issuer)
    && tag.subject === principal.subject,
  );

  const exUserId = typeof grant.exUserId === 'string' ? grant.exUserId.trim() : '';

  // 没有工号可比：只能看发起人标签。这是「该实例不返回 ex_user_id」的兜底。
  if (exUserId === '') return tagMatches ? BINDING.TAGGED : BINDING.MISMATCH;

  if (exUserId === principal.subject) return BINDING.VERIFIED;

  /*
   * 工号与 subject 不等。
   *
   * 在 strictIdentity 下这就是拒绝——不管原因是「浏览器 SSO 是别人的会话」还是
   * 「IAM 换了 subject 编码」，本地都证明不了是本人，只能让人重新授权。
   * 后者会造成全量登录失败，此时运维把 `identityStrict` 关掉即可恢复，
   * 代价是退化成标签比对（tagged），界面会如实标注「未核验」。
   */
  if (strictIdentity) return BINDING.MISMATCH;
  return tagMatches ? BINDING.TAGGED : BINDING.MISMATCH;
}

/** 该状态是否必须拦下。 */
export function isBlocked(binding) {
  return BLOCKED.has(binding);
}

/**
 * 把「必须拦下」翻译成带用户下一步动作的错误。
 *
 * 文案里**不能出现工号或 subject**：错误信封会进日志与模型上下文。
 */
export function bindingError(binding) {
  if (binding === BINDING.MISMATCH) {
    return new DocsError(
      'DOCS_IDENTITY_MISMATCH',
      '当前登录账号与云文档授权账号不一致，请重新授权',
      { kind: KIND.AUTH, reason: REASON.IDENTITY_MISMATCH },
    );
  }
  return new DocsError('DOCS_NEED_REAUTH', '授权已失效，请重新登录', {
    kind: KIND.AUTH,
    reason: REASON.NEED_REAUTH,
  });
}

/**
 * 工号脱敏：保留后两位，够用户认出「是不是我」，又不构成完整工号。
 * 只在界面用；日志与工具面一律不出现。
 */
export function maskId(value) {
  const text = String(value ?? '');
  if (text === '') return '';
  if (text.length <= 2) return '*'.repeat(text.length);
  return `${'*'.repeat(text.length - 2)}${text.slice(-2)}`;
}
