import * as React from 'react';
import { IconMail } from './icons.tsx';
import { useAuthorizingPolling } from './use-authorizing-polling.ts';
import type { MailSharedStore } from './types.ts';

export interface MailAuthOnboardingMeta {
  kind?: string;
  code?: string;
  reason?: string;
  email?: string | null;
  webmailHost?: string;
  canStartAuth?: boolean;
  message?: string;
}

export interface MailAuthOnboardingCardProps {
  store: MailSharedStore;
  meta?: MailAuthOnboardingMeta | null;
  compact?: boolean;
  showActionButton?: boolean;
  originalQuery?: string;
  onConnectedContinue?: () => void;
}

/**
 * Replay-safe zero-prerequisite onboarding card surfaced directly inside DSH chat
 * (and reused in QuickOverlay) whenever the user mentions mail before logging in.
 *
 * Strictly zero network requests during render; only explicit user button clicks
 * initiate `store.startAuth()`, poll while `authorizing`, and offer draft-only continuation.
 */
export function MailAuthOnboardingCard({
  store,
  meta = null,
  compact = false,
  showActionButton = true,
  originalQuery,
  onConnectedContinue,
}: MailAuthOnboardingCardProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [submitting, setSubmitting] = React.useState(false);
  const [handoffNotice, setHandoffNotice] = React.useState('');
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const liveAuth = snap.bootstrap?.auth ?? null;
  const authState = liveAuth?.state ?? (
    meta?.code === 'MAIL_AUTHORIZING'
      ? 'authorizing'
      : (meta?.code === 'MAIL_UNAVAILABLE' || meta?.canStartAuth === false ? 'unavailable' : 'needs-login')
  );
  const authReason = liveAuth?.reason ?? meta?.reason ?? 'initial';
  const email = liveAuth?.email ?? meta?.email ?? snap.bootstrap?.account?.email ?? null;
  const isConnected = !snap.iamDenied && liveAuth?.state === 'connected';
  const isAuthorizing = !snap.iamDenied && authState === 'authorizing';

  useAuthorizingPolling(isAuthorizing ? 'authorizing' : authState, store);

  const handleStart = async () => {
    if (submitting) return;
    setSubmitting(true);
    setHandoffNotice('');
    try {
      await store.startAuth(false);
    } catch {
      if (mountedRef.current) setHandoffNotice('打开企业邮箱登录窗口失败，请稍后重试。');
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };

  const handleContinue = async () => {
    const cleanQuery = typeof originalQuery === 'string' ? originalQuery.trim().slice(0, 200) : '';
    const prompt = cleanQuery
      ? `企业邮箱已连接，请继续处理刚才的问题：${cleanQuery}`
      : '企业邮箱已连接，请继续刚才的邮件查询。';
    if (typeof store.handoffToChatDraft === 'function') {
      const outcome = await store.handoffToChatDraft(prompt);
      setHandoffNotice(
        outcome === 'draft'
          ? '已填入主对话草稿箱，确认后发送即可。'
          : outcome === 'clipboard'
            ? '已复制续接提示语，粘贴到输入框发送即可。'
            : '请直接在对话中输入「继续刚才的邮件查询」。',
      );
    } else {
      setHandoffNotice('请直接在对话中输入「继续刚才的邮件查询」。');
    }
    onConnectedContinue?.();
  };

  if (isConnected) {
    const unread = typeof snap.bootstrap?.unreadCount === 'number' ? snap.bootstrap.unreadCount : null;
    const pendingDrafts = typeof snap.bootstrap?.activeDraftCount === 'number' ? snap.bootstrap.activeDraftCount : null;
    return (
      <div className="fmail-auth-card" data-compact={compact ? 'true' : 'false'} data-state="connected" data-testid="fmail-auth-onboarding-card">
        <div className="fmail-auth-card-head">
          <div className="fmail-auth-card-title-group">
            <span className="fmail-auth-card-icon" aria-hidden="true">
              <IconMail size={15} />
            </span>
            <div>
              <h4 className="fmail-auth-card-title">小原邮件已连接</h4>
              <p className="fmail-auth-card-desc">
                {email || '企业邮箱已就绪'}
                {unread !== null ? ` · 未读 ${unread}` : ''}
                {pendingDrafts !== null ? ` · 草稿 ${pendingDrafts}` : ''}
              </p>
            </div>
          </div>
          <span className="fmail-auth-pill">已连接</span>
        </div>
        <div className="fmail-auth-actions">
          <button type="button" className="fmail-chat-btn" data-variant="primary" onClick={() => void handleContinue()}>
            继续刚才的邮件查询
          </button>
          <button type="button" className="fmail-chat-btn" onClick={() => store.openMailPanel?.()}>
            打开小原邮件工作台
          </button>
        </div>
        {handoffNotice ? <p className="fmail-auth-card-desc" role="status">{handoffNotice}</p> : null}
      </div>
    );
  }

  if (snap.iamDenied) {
    return (
      <div
        className="fmail-auth-card"
        data-compact={compact ? 'true' : 'false'}
        data-state="iam-denied"
        data-testid="fmail-auth-onboarding-card"
      >
        <div className="fmail-auth-card-head">
          <div className="fmail-auth-card-title-group">
            <span className="fmail-auth-card-icon" aria-hidden="true">
              <IconMail size={15} />
            </span>
            <div>
              <h4 className="fmail-auth-card-title">连接小原邮件</h4>
              <p className="fmail-auth-card-desc">企业工作邮箱</p>
            </div>
          </div>
          <span className="fmail-auth-pill" data-tone="warn">需登录企业账号</span>
        </div>
        <p className="fmail-auth-card-desc">请先登录小原 Work 企业账号后再使用小原邮件。</p>
        {showActionButton ? (
          <div className="fmail-auth-actions">
            <button type="button" className="fmail-chat-btn" disabled aria-disabled="true">
              先登录小原 Work 企业账号
            </button>
          </div>
        ) : null}
      </div>
    );
  }

  const isExpired = authReason === 'session-expired' || meta?.code === 'SESSION_EXPIRED';
  const isMismatch = authReason === 'account-mismatch' || meta?.code === 'MAIL_ACCOUNT_MISMATCH';
  const isConfigMissing = authReason === 'config-missing' || authReason === 'email-unmapped';
  const isHardUnavailable = authState === 'unavailable' && !isMismatch && authReason !== 'transport-unavailable';
  const canEnterLocalReadOnly = !snap.iamDenied
    && snap.bootstrap?.localReadOnly === true
    && !isHardUnavailable
    && !isConnected;
  const actionLabel = isExpired || isMismatch ? '重新登录企业邮箱' : '一键登录企业邮箱';
  const pillLabel = isAuthorizing
    ? '等待验证'
    : isMismatch
      ? '归属不一致'
      : isExpired
        ? '需重新验证'
        : isConfigMissing
          ? '待配置'
          : isHardUnavailable || authReason === 'transport-unavailable'
            ? '暂不可用'
            : '未连接';
  const description = isAuthorizing
    ? '已打开企业邮箱登录窗口，请在官方页面完成密码与验证；完成后这里会自动更新。'
    : isMismatch
      ? '当前企业账号与已登录邮箱归属不一致，请重新登录核对。'
      : isExpired
        ? '邮箱登录态已过期，无需手工配置服务器，点击重新验证即可。'
        : isConfigMissing
          ? '企业邮箱尚未完成配置或身份映射，请联系管理员核对后重试。'
          : isHardUnavailable
            ? '邮箱连接服务暂不可用，请稍后重试或联系管理员核对企业配置。'
            : '无需提前配置服务器地址，点击后将使用你的企业身份安全接入个人工作邮箱。';

  return (
    <div
      className="fmail-auth-card"
      data-compact={compact ? 'true' : 'false'}
      data-state={authState}
      data-testid="fmail-auth-onboarding-card"
    >
      <div className="fmail-auth-card-head">
        <div className="fmail-auth-card-title-group">
          <span className="fmail-auth-card-icon" aria-hidden="true">
            <IconMail size={15} />
          </span>
          <div>
            <h4 className="fmail-auth-card-title">连接小原邮件</h4>
            <p className="fmail-auth-card-desc">{meta?.webmailHost ? `企业邮箱 · ${meta.webmailHost}` : '企业工作邮箱'}</p>
          </div>
        </div>
        <span className="fmail-auth-pill" data-tone={isMismatch ? 'danger' : 'warn'}>
          {pillLabel}
        </span>
      </div>

      {email ? (
        <div className="fmail-auth-email-row">
          <span>{email}</span>
          <span className="fmail-auth-pill">已自动匹配企业身份</span>
        </div>
      ) : null}

      <p className="fmail-auth-card-desc">{description}</p>

      {showActionButton ? (
        <div className="fmail-auth-actions">
          {isAuthorizing ? (
            <button type="button" className="fmail-chat-btn" onClick={() => void store.cancelAuth()}>
              取消登录
            </button>
          ) : !isHardUnavailable ? (
            <button
              type="button"
              className="fmail-chat-btn"
              data-variant="primary"
              disabled={submitting || snap.iamDenied}
              onClick={() => void handleStart()}
            >
              {submitting ? '正在打开登录窗口…' : actionLabel}
            </button>
          ) : (
            <button
              type="button"
              className="fmail-chat-btn"
              disabled={submitting}
              onClick={() => void store.refreshBootstrap?.()}
            >
              重新检查
            </button>
          )}
          {canEnterLocalReadOnly ? (
            <button
              type="button"
              className="fmail-chat-btn"
              data-testid="fmail-auth-enter-readonly-btn"
              onClick={() => {
                store.openMailPanel?.();
                onConnectedContinue?.();
              }}
            >
              进入本机只读工作台
            </button>
          ) : !compact ? (
            <button type="button" className="fmail-chat-btn" onClick={() => store.openMailPanel?.()}>
              打开小原邮件工作台
            </button>
          ) : null}
        </div>
      ) : null}
      {handoffNotice ? <p className="fmail-auth-card-desc" role="status">{handoffNotice}</p> : null}
    </div>
  );
}
