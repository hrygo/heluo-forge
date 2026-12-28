import * as React from 'react';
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
  onConnectedContinue,
}: MailAuthOnboardingCardProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [submitting, setSubmitting] = React.useState(false);
  const [handoffNotice, setHandoffNotice] = React.useState('');

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const liveAuth = snap.bootstrap?.auth ?? null;
  const authState = liveAuth?.state ?? (meta?.code === 'MAIL_AUTHORIZING' ? 'authorizing' : 'needs-login');
  const authReason = liveAuth?.reason ?? meta?.reason ?? 'initial';
  const email = liveAuth?.email ?? meta?.email ?? snap.bootstrap?.account?.email ?? null;
  const isConnected = !snap.iamDenied && liveAuth?.state === 'connected';
  const isAuthorizing = !snap.iamDenied && authState === 'authorizing';

  useAuthorizingPolling(isAuthorizing ? 'authorizing' : authState, store);

  const handleStart = async () => {
    setSubmitting(true);
    setHandoffNotice('');
    try {
      await store.startAuth(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleContinue = async () => {
    const prompt = '企业邮箱已连接，请继续刚才的邮件查询。';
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
              <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="3.25" width="12" height="9.5" rx="1.5" />
                <path d="M2.5 4.25 8 8.5l5.5-4.25" />
              </svg>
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

  const isExpired = authReason === 'session-expired' || meta?.code === 'SESSION_EXPIRED';
  const isMismatch = authReason === 'account-mismatch' || meta?.code === 'MAIL_ACCOUNT_MISMATCH';
  const isHardUnavailable = authState === 'unavailable' && !isMismatch && meta?.canStartAuth === false;
  const actionLabel = isExpired || isMismatch ? '重新登录企业邮箱' : '一键登录企业邮箱';
  const description = isAuthorizing
    ? '已打开企业邮箱登录窗口，请在官方页面完成密码与验证；完成后这里会自动更新。'
    : isMismatch
      ? '当前企业账号与已登录邮箱归属不一致，请重新登录核对。'
      : isExpired
        ? '邮箱登录态已过期，无需手工配置服务器，点击重新验证即可。'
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
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="3.25" width="12" height="9.5" rx="1.5" />
              <path d="M2.5 4.25 8 8.5l5.5-4.25" />
            </svg>
          </span>
          <div>
            <h4 className="fmail-auth-card-title">连接小原邮件</h4>
            <p className="fmail-auth-card-desc">{meta?.webmailHost ? `企业邮箱 · ${meta.webmailHost}` : '企业工作邮箱'}</p>
          </div>
        </div>
        <span className="fmail-auth-pill" data-tone={isMismatch ? 'danger' : 'warn'}>
          {isAuthorizing ? '等待验证' : isMismatch ? '归属不一致' : isExpired ? '需重新验证' : '未连接'}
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
          ) : null}
          {!compact ? (
            <button type="button" className="fmail-chat-btn" onClick={() => store.openMailPanel?.()}>
              打开小原邮件工作台
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
