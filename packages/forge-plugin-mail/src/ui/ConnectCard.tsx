import * as React from 'react';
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
  if (iamDenied) return 'neutral';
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
  if (auth.reason === 'config-missing' || auth.reason === 'email-unmapped') return 'warn';
  return 'neutral';
}

function BrandMailMark({ authorizing = false }: { authorizing?: boolean }) {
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
          <linearGradient id="fmailConnectBrandGrad" x1="15%" y1="10%" x2="85%" y2="90%">
            <stop offset="0%" stopColor="#2563EB" />
            <stop offset="70%" stopColor="#0284C7" />
            <stop offset="100%" stopColor="#0891B2" />
          </linearGradient>
        </defs>
        <rect
          x="34"
          y="66"
          width="252"
          height="188"
          rx="30"
          stroke="url(#fmailConnectBrandGrad)"
          strokeWidth="24"
          strokeLinejoin="round"
        />
        <path
          d="M44 90L160 176L276 90"
          stroke="url(#fmailConnectBrandGrad)"
          strokeWidth="24"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

function IconMailSmall() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.75" y="3.25" width="12.5" height="9.5" rx="1.75" />
      <path d="M2.25 4.25 8 8.4l5.75-4.15" />
    </svg>
  );
}

function IconLockSmall() {
  return (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.5" />
      <path d="M5.5 7.25V5.25a2.5 2.5 0 0 1 5 0v2" />
    </svg>
  );
}

function IconShieldSmall() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 1.75 13 3.6v4.15c0 3.05-2.08 5.42-5 6.5-2.92-1.08-5-3.45-5-6.5V3.6L8 1.75Z" />
      <path d="m5.8 8.1 1.5 1.5 3-3.2" />
    </svg>
  );
}

function IconStatus({ tone }: { tone: StatusTone }) {
  if (tone === 'info') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="8" cy="8" r="6" />
        <path d="M8 7.3v3.2" />
        <circle cx="8" cy="5.1" r="0.6" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (tone === 'danger') {
    return (
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="8" cy="8" r="6" />
        <path d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4" />
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.1 14 13H2L8 2.1Z" />
      <path d="M8 6.4v3" />
      <circle cx="8" cy="11.2" r="0.55" fill="currentColor" stroke="none" />
    </svg>
  );
}

function IconWifiOff() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.2 2.2 13.8 13.8" />
      <path d="M1.8 6.1a9.4 9.4 0 0 1 3.7-2m3.4-.3a9.4 9.4 0 0 1 5.3 2.3" />
      <path d="M4.2 8.7a5.7 5.7 0 0 1 2.1-1.1m3.3.2a5.7 5.7 0 0 1 2.2 1" />
      <circle cx="8" cy="12.2" r="0.9" fill="currentColor" stroke="none" />
    </svg>
  );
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
    if (submitting) return;
    setSubmitting(true);
    void Promise.resolve(onStartAuth())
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
              <IconMailSmall />
            </span>
            <span className="fmail-auth-identity-email">{auth.email}</span>
            <span className="fmail-auth-identity-tag">
              <IconLockSmall />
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
          <ol className="fmail-auth-steps" aria-label="登录步骤">
            <li className="fmail-auth-step">
              <span className="fmail-auth-step-dot">1</span>
              <span>在官方页面输入密码并完成首登验证</span>
            </li>
            <li className="fmail-auth-step">
              <span className="fmail-auth-step-dot">2</span>
              <span>完成后窗口自动关闭并进入邮箱</span>
            </li>
          </ol>
        ) : null}

        {offline ? (
          <p role="status" className="fmail-offline-note">
            <IconWifiOff />
            <span>当前网络不可用，连接恢复后会自动重新检查。</span>
          </p>
        ) : null}

        <div className="fmail-auth-actions">
          {isAuthorizing ? (
            <button type="button" className="fmail-btn fmail-auth-cta" onClick={onCancelAuth}>
              取消
            </button>
          ) : copy.mode === 'start' && copy.actionLabel ? (
            <button
              ref={loginButtonRef}
              type="button"
              className="fmail-btn fmail-auth-cta"
              data-variant="primary"
              disabled={submitting}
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
          ) : copy.mode === 'refresh' && copy.actionLabel ? (
            <button type="button" className="fmail-btn fmail-auth-cta" onClick={onRefresh}>
              {copy.actionLabel}
            </button>
          ) : !auth && !iamDenied ? (
            <button type="button" className="fmail-btn fmail-auth-cta" onClick={onRefresh}>
              重试
            </button>
          ) : null}
        </div>

        {showTrustFooter && !isAuthorizing ? (
          <footer className="fmail-auth-trust" aria-label="安全说明">
            <div className="fmail-auth-trust-row">
              <span className="fmail-auth-trust-icon">
                <IconShieldSmall />
              </span>
              <span>邮箱账号由企业身份自动确定，登录只在官方页面进行</span>
            </div>
            <div className="fmail-auth-trust-row">
              <span className="fmail-auth-trust-icon">
                <IconLockSmall />
              </span>
              <span>
                <span className="fmail-nowrap">小原 Work</span> 不读取、不传输也不保存您的邮箱密码
              </span>
            </div>
          </footer>
        ) : null}
      </section>
    </div>
  );
}
