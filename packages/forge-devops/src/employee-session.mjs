import { DevopsReadError } from './read.mjs';

function activeBinding(ctx) {
  try {
    const iam = ctx?.get('iam');
    const session = iam?.getSession?.();
    const view = iam?.getView?.();
    const { issuer, subject } = session?.principal ?? {};
    // The session projection rejects pending grants. The view also checks
    // wall-clock expiry and identifies this particular login.
    if (session?.status === 'ready' && session.signedIn === true
        && view?.state === 'ready' && view.signedIn === true
        && typeof issuer === 'string' && issuer.trim()
        && typeof subject === 'string' && subject.trim()
        && typeof view.sessionBinding === 'string' && view.sessionBinding) {
      return view.sessionBinding;
    }
  } catch {
    // A failed IAM read cannot authorize this operation.
  }
  return null;
}

export async function withEmployeeSession(ctx, operation) {
  const binding = activeBinding(ctx);
  if (binding === null) {
    throw new DevopsReadError('IAM_SESSION_REQUIRED', '请在「设置 → 企业账号」登录后查询我的变更。');
  }
  const recheck = () => {
    if (activeBinding(ctx) !== binding) {
      throw new DevopsReadError('IAM_SESSION_REQUIRED', '企业会话已变化，请重新查询我的变更。');
    }
  };
  const result = await operation(recheck);
  recheck();
  return result;
}
