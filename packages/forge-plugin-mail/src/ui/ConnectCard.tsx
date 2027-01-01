import * as React from 'react';
import { IconAlertTriangle, IconInfo, IconLock, IconMail, IconShieldCheck, IconWifiOff, IconXCircle, TrustVerifyIllustration } from './icons.tsx';
import { authCopyFor, type AuthSnapshot } from './types.ts';

export interface ConnectCardProps {
  initialized: boolean;
  auth: AuthSnapshot | null;
  iamDenied: boolean;
  offline: boolean;
  headingRef?: React.RefObject<HTMLHeadingElement | null>;
  loginButtonRef?: React.RefObject<HTMLButtonElement | null>;
  onStartAuth: () => void | Promise<void>;
  onCancelAuth: () => void;
  onRefresh: () => void;
}

type StatusTone = 'neutral' | 'info' | 'warn' | 'danger';

function resolveStatusTone(auth: AuthSnapshot | null, iamDenied: boolean): StatusTone {
  if (iamDenied) return 'danger';
  if (!auth) return 'neutral';
  if (auth.state === 'authorizing') return 'info';
  if (auth.state === 'needs-login') {
    if (
      auth.reason === 'cancelled'
      || auth.reason === 'timeout'
      || auth.reason === 'network'
      || auth.reason === 'session-expired'
      || auth.reason === 'transport-unavailable'
    ) {
      return 'warn';
    }
    return 'neutral';
  }
  if (auth.reason === 'account-mismatch') return 'danger';
  if (auth.state === 'unavailable' || auth.reason === 'config-missing' || auth.reason === 'email-unmapped') return 'warn';
  return 'neutral';
}

function BrandMailMark({ authorizing = false }: { authorizing?: boolean }) {
  const gradId = React.useId();
  return (
    <div className="fmail-auth-brand" data-authorizing={authorizing ? 'true' : undefined} aria-hidden="true">
      {authorizing ? <span className="fmail-auth-brand-pulse" /> : null}
      <svg
        xmlns="http://www.w3.org/2000/svg"
        width="30"
        height="30"
        viewBox="0 0 320 320"
        fill="none"
        className="fmail-auth-brand-svg"
      >
        <defs>
          <linearGradient id={gradId} x1="15%" y1="10%" x2="85%" y2="90%">
            <stop offset="0%" style={{ stopColor: 'var(--dsw-alias-state-business-primary)' }} />
            <stop offset="100%" style={{ stopColor: 'var(--dsw-alias-state-success-primary)' }} />
          </linearGradient>
        </defs>
        <rect
          x="34"
          y="66"
          width="252"
          height="188"
          rx="30"
          stroke={`url(#${gradId})`}
          strokeWidth="24"
          strokeLinejoin="round"
        />
        <path
          d="M44 90L160 176L276 90"
          stroke={`url(#${gradId})`}
          strokeWidth="24"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function IconStatus({ tone }: { tone: StatusTone }) {
  if (tone === 'info') return <IconInfo size={14} />;
  if (tone === 'danger') return <IconXCircle size={14} />;
  return <IconAlertTriangle size={14} />;
}

export function ConnectCard({
  initialized,
  auth,
  iamDenied,
  offline,
  headingRef,
  loginButtonRef,
  onStartAuth,
  onCancelAuth,
  onRefresh,
}: ConnectCardProps) {
  const [submitting, setSubmitting] = React.useState(false);
  const mountedRef = React.useRef(true);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  React.useEffect(() => {
    setSubmitting(false);
  }, [auth?.state, auth?.reason, iamDenied]);

  if (!initialized) {
    return (
      <div className="fmail-root fmail-auth-stage" data-fui-scope="">
        <div className="fmail-auth-card fmail-auth-card-skeleton" aria-busy="true">
          <div className="fmail-auth-header">
            <BrandMailMark />
            <div className="fmail-skeleton-line fmail-skeleton-title" />
            <div className="fmail-skeleton-line fmail-skeleton-sm" />
          </div>
          <div className="fmail-skeleton-block" />
          <div className="fmail-skeleton-btn" />
          <span role="status" aria-live="polite" className="fmail-auth-checking-label">
            正在检查邮箱连接…
          </span>
        </div>
      </div>
    );
  }

  const copy = authCopyFor(auth, iamDenied);
  const isInitial = !iamDenied && auth?.state === 'needs-login' && (!auth.reason || auth.reason === 'initial');
  const isAuthorizing = !iamDenied && auth?.state === 'authorizing';
  const showStatusCallout = !isInitial && !isAuthorizing;
  const tone = resolveStatusTone(auth, iamDenied);
  const showIdentity = Boolean(auth?.email && !iamDenied);
  const showTrustFooter = !iamDenied && (auth?.state === 'needs-login' || auth?.state === 'authorizing');

  const handleStart = () => {
    if (submitting || offline) return;
    setSubmitting(true);
    void Promise.resolve(onStartAuth())
      .catch(() => {})
      .finally(() => {
        if (mountedRef.current) setSubmitting(false);
      });
  };

  const handleSecondaryAction = (fn: () => void | Promise<void>) => {
    if (submitting) return;
    setSubmitting(true);
    void Promise.resolve(fn())
      .catch(() => {})
      .finally(() => {
        if (mountedRef.current) setSubmitting(false);
      });
  };

  return (
    <div className="fmail-root fmail-auth-stage" data-fui-scope="">
      <section className="fmail-auth-card" aria-labelledby="fmail-connect-heading">
        <header className="fmail-auth-header">
          <BrandMailMark authorizing={isAuthorizing} />
          <h1 id="fmail-connect-heading" className="fmail-auth-title" ref={headingRef} tabIndex={-1}>
            连接企业邮箱
          </h1>
          {isAuthorizing ? (
            <p role="status" aria-live="polite" className="fmail-auth-subtitle fmail-auth-subtitle-live">
              <span className="fmail-auth-live-dot" aria-hidden="true" />
              <span>已打开登录窗口，正在等待验证</span>
              <span className="fmail-sr-only">。{copy.text}</span>
            </p>
          ) : (
            <p
              role={isInitial ? 'status' : undefined}
              aria-live={isInitial ? 'polite' : undefined}
              className="fmail-auth-subtitle"
            >
              使用当前企业身份安全接入个人工作邮箱。
            </p>
          )}
        </header>

        {showIdentity && auth?.email ? (
          <div className="fmail-auth-identity" aria-label="已自动匹配的企业邮箱账号">
            <span className="fmail-auth-identity-icon">
              <IconMail size={15} />
            </span>
            <span className="fmail-auth-identity-email">{auth.email}</span>
            <span className="fmail-auth-identity-tag">
              <IconLock size={12} />
              <span>已自动匹配</span>
            </span>
          </div>
        ) : null}

        {showStatusCallout ? (
          <div className="fmail-auth-status" data-tone={tone} role="status" aria-live="polite">
            <span className="fmail-auth-status-icon">
              <IconStatus tone={tone} />
            </span>
            <span className="fmail-auth-status-text">{copy.text}</span>
          </div>
        ) : null}

        {isAuthorizing ? (
          <ol className="fmail-auth-steps fmail-auth-steps-horizontal" aria-label="登录步骤">
            <li className="fmail-auth-step">
              <span className="fmail-auth-step-dot">1</span>
              <span>打开官方登录页</span>
            </li>
            <li className="fmail-auth-step">
              <span className="fmail-auth-step-dot">2</span>
              <span>身份与二次验证</span>
            </li>
            <li className="fmail-auth-step">
              <span className="fmail-auth-step-dot">3</span>
              <span>自动返回邮箱</span>
            </li>
          </ol>
        ) : null}

        {offline ? (
          <p role="status" className="fmail-offline-note">
            <IconWifiOff size={13} />
            <span>当前网络不可用，连接恢复后会自动重新检查。</span>
          </p>
        ) : null}

        <div className="fmail-auth-actions">
          {isAuthorizing ? (
            <button type="button" className="fmail-btn fmail-auth-cta" disabled={submitting} onClick={() => handleSecondaryAction(onCancelAuth)}>
              取消
            </button>
          ) : copy.mode === 'start' && copy.actionLabel ? (
            <button
              ref={loginButtonRef}
              type="button"
              className="fmail-btn fmail-auth-cta"
              data-variant="primary"
              disabled={submitting || offline}
              onClick={handleStart}
            >
              {submitting ? (
                <>
                  <span className="fmail-btn-spinner" aria-hidden="true" />
                  <span>正在打开登录窗口…</span>
                </>
              ) : (
                copy.actionLabel
              )}
            </button>
          ) : copy.mode === 'iam' && copy.actionLabel ? (
            <button
              type="button"
              className="fmail-btn fmail-auth-cta"
              disabled
              aria-disabled="true"
              data-testid="fmail-auth-iam-blocked-btn"
            >
              {copy.actionLabel}
            </button>
          ) : copy.mode === 'refresh' && copy.actionLabel ? (
            <button type="button" className="fmail-btn fmail-auth-cta" disabled={submitting} onClick={() => handleSecondaryAction(onRefresh)}>
              {copy.actionLabel}
            </button>
          ) : !auth && !iamDenied ? (
            <button type="button" className="fmail-btn fmail-auth-cta" disabled={submitting} onClick={() => handleSecondaryAction(onRefresh)}>
              重试
            </button>
          ) : null}
        </div>

        {showTrustFooter && !isAuthorizing ? (
          <footer className="fmail-auth-trust" aria-label="安全说明">
            <TrustVerifyIllustration size={28} className="fmail-auth-trust-spot" />
            <div className="fmail-auth-trust-row">
              <span className="fmail-auth-trust-icon">
                <IconShieldCheck size={14} />
              </span>
              <span>邮箱账号由企业身份自动确定，登录只在官方页面进行</span>
            </div>
            <div className="fmail-auth-trust-row">
              <span className="fmail-auth-trust-icon">
                <IconLock size={12} />
              </span>
              <span>
                <span className="fmail-nowrap">小原 Work</span> 不读取、不传输也不保存你的邮箱密码
              </span>
            </div>
          </footer>
        ) : null}
      </section>
    </div>
  );
}
