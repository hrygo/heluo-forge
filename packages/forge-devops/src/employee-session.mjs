import { DevopsReadError } from './read.mjs';

export const IAM_SESSION_REQUIRED = 'IAM_SESSION_REQUIRED';

const nonempty = (value) => typeof value === 'string' && value.trim() !== '';

function readIamPort(read) {
  try {
    return read();
  } catch (cause) {
    // A failed IAM read cannot prove admission. Preserve the fault internally,
    // but don't expose provider diagnostics in the tool or HTTP response.
    const refusal = new DevopsReadError(IAM_SESSION_REQUIRED, '无法确认当前企业账号会话，请重试。');
    throw Object.defineProperty(refusal, 'cause', { value: cause, configurable: true, writable: true });
  }
}

function activeBinding(ctx) {
  const iam = readIamPort(() => ctx?.get?.('iam'));
  if (typeof iam?.getSession !== 'function' || typeof iam?.getView !== 'function') return null;
  // The session projection rejects pending grants; the view also observes
  // wall-clock expiry and identifies one login, not just the account.
  const session = readIamPort(() => iam.getSession());
  const { issuer, subject } = session?.principal ?? {};
  if (session?.status !== 'ready' || session.signedIn !== true || !nonempty(issuer) || !nonempty(subject)) return null;
  const view = readIamPort(() => iam.getView());
  if (view?.state !== 'ready' || view.signedIn !== true || !nonempty(view.sessionBinding)) return null;
  return { iam, issuer, subject, login: view.sessionBinding };
}

/** Capture the Host login and return a synchronous recheck; DOP still owns the platform account. */
export function requireEmployeeSession(ctx) {
  const expected = activeBinding(ctx);
  if (expected === null) {
    throw new DevopsReadError(IAM_SESSION_REQUIRED, '请在「设置 → 企业账号」登录后查询我的变更。');
  }
  return () => {
    const current = activeBinding(ctx);
    if (current === null || current.iam !== expected.iam || current.issuer !== expected.issuer
        || current.subject !== expected.subject || current.login !== expected.login) {
      throw new DevopsReadError(IAM_SESSION_REQUIRED, '企业会话已变化，请重新查询我的变更。');
    }
  };
}
