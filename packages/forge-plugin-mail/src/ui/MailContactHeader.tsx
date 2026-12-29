import * as React from 'react';
import { AvatarBadge } from '@heluo/forge-ui/patterns';
import { IconCheck, IconChevronDown, IconCopy } from './icons.tsx';
import type { MailSenderDomainScope } from './types.ts';

export interface ParsedContact {
  name: string;
  email: string;
  raw: string;
}

export interface MailContactHeaderProps {
  fromName?: string;
  fromEmail?: string;
  toList: unknown[];
  ccList: unknown[];
  receivedLabel: string;
  senderDomain?: MailSenderDomainScope | null;
  onCopyEmail?: (message: string) => void;
}

export function parseContactEntry(entry: unknown): ParsedContact | null {
  if (entry && typeof entry === 'object') {
    const obj = entry as { name?: unknown; email?: unknown; address?: unknown };
    const email = String(obj.email ?? obj.address ?? '').trim();
    const name = String(obj.name ?? '').trim();
    if (!email && !name) return null;
    const displayName = name || (email.includes('@') ? email.split('@')[0] : email) || '联系人';
    return { name: displayName, email, raw: name && email ? `${name} <${email}>` : (email || name) };
  }
  const text = String(entry ?? '').trim();
  if (!text) return null;
  const lt = text.lastIndexOf('<');
  const gt = text.lastIndexOf('>');
  if (lt >= 0 && gt > lt) {
    const email = text.slice(lt + 1, gt).trim();
    const rawName = text.slice(0, lt).trim().replace(/^["']|["']$/gu, '').trim();
    const name = rawName || (email.includes('@') ? email.split('@')[0] : email) || '联系人';
    return { name, email, raw: text };
  }
  if (text.includes('@')) {
    return { name: text.split('@')[0] || text, email: text, raw: text };
  }
  return { name: text, email: '', raw: text };
}

function parseContactList(items: unknown[]): ParsedContact[] {
  if (!Array.isArray(items)) return [];
  const out: ParsedContact[] = [];
  for (const item of items) {
    const parsed = parseContactEntry(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

function copyTextSafe(text: string): void {
  if (!text) return;
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    void navigator.clipboard.writeText(text).catch(() => {});
  }
}

export function MailContactHeader({
  fromName = '',
  fromEmail = '',
  toList,
  ccList,
  receivedLabel,
  senderDomain = null,
  onCopyEmail,
}: MailContactHeaderProps) {
  const [expanded, setExpanded] = React.useState(false);
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  React.useEffect(() => {
    setExpanded(false);
    setCopiedKey(null);
  }, [fromEmail, receivedLabel]);

  const toContacts = React.useMemo(() => parseContactList(toList), [toList]);
  const ccContacts = React.useMemo(() => parseContactList(ccList), [ccList]);
  const totalRecipients = toContacts.length + ccContacts.length;
  const senderDisplayName = fromName || fromEmail || '未知发件人';
  const showExternalBadge = senderDomain?.scope === 'external';

  const triggerCopied = (key: string, value: string, notice: string) => {
    copyTextSafe(value);
    setCopiedKey(key);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedKey(null), 1600);
    onCopyEmail?.(notice);
  };

  const handleCopyAll = (event: React.MouseEvent) => {
    event.stopPropagation();
    const seen = new Set<string>();
    const all: string[] = [];
    for (const addr of [fromEmail, ...toContacts.map((c) => c.email), ...ccContacts.map((c) => c.email)]) {
      const clean = addr.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      all.push(clean);
    }
    if (all.length === 0) return;
    triggerCopied('all', all.join(', '), `已复制 ${all.length} 位联系人邮箱`);
  };

  const toggleExpanded = () => {
    if (totalRecipients > 0) setExpanded((prev) => !prev);
  };

  const firstRecipientName = toContacts[0]?.name || ccContacts[0]?.name || '收件人';
  const toggleLabel = expanded
    ? '收起联系人'
    : `至 ${firstRecipientName}${totalRecipients > 1 ? ` 等 ${totalRecipients} 人` : ''}`;

  return (
    <div
      className="fmail-contact-card"
      data-expanded={expanded ? 'true' : 'false'}
      data-interactive={totalRecipients > 0 ? 'true' : 'false'}
      data-testid="fmail-contact-header"
    >
      <div
        className="fmail-contact-main"
        onClick={totalRecipients > 0 ? toggleExpanded : undefined}
        title={totalRecipients > 0 ? (expanded ? '点击收起联系人列表' : '点击展开联系人列表') : undefined}
      >
        <div className="fmail-contact-sender-block">
          <AvatarBadge
            name={fromName || fromEmail}
            seed={fromEmail || fromName}
            className="fmail-avatar"
            size={34}
          />
          <div className="fmail-contact-sender-meta">
            <div className="fmail-contact-sender-row">
              <span className="fmail-reader-sender">{senderDisplayName}</span>
              {showExternalBadge ? (
                <span
                  className="fmail-badge fmail-external-badge"
                  data-tone="warn"
                  data-testid="fmail-external-sender-badge"
                  title={`来自外部域名 ${senderDomain?.domain ?? ''}，涉及敏感信息或附件时请核对发件人`}
                >
                  外部邮件
                </span>
              ) : null}
              {fromEmail ? (
                <button
                  type="button"
                  className="fmail-contact-email-pill"
                  data-copied={copiedKey === 'sender' ? 'true' : 'false'}
                  aria-label={copiedKey === 'sender' ? '已复制发件人邮箱' : `复制发件人邮箱：${fromEmail}`}
                  title={copiedKey === 'sender' ? '已复制' : '点击复制发件人邮箱'}
                  onClick={(event) => {
                    event.stopPropagation();
                    triggerCopied('sender', fromEmail, '已复制发件人邮箱');
                  }}
                >
                  <span>&lt;{fromEmail}&gt;</span>
                  {copiedKey === 'sender' ? <IconCheck size={11} /> : <IconCopy size={11} />}
                </button>
              ) : null}
            </div>
            {receivedLabel ? (
              <span className="fmail-list-time fmail-contact-time-inline">{receivedLabel}</span>
            ) : null}
          </div>
        </div>

        <div className="fmail-contact-actions">
          {receivedLabel ? <span className="fmail-list-time fmail-contact-time-right">{receivedLabel}</span> : null}
          {totalRecipients > 0 ? (
            <button
              type="button"
              className="fmail-btn fmail-btn-compact fmail-contact-toggle-btn"
              data-active={expanded ? 'true' : 'false'}
              aria-expanded={expanded}
              onClick={(event) => {
                event.stopPropagation();
                toggleExpanded();
              }}
            >
              <span>{toggleLabel}</span>
              <IconChevronDown
                size={12}
                className={expanded ? 'fmail-chevron-rotated' : undefined}
              />
            </button>
          ) : null}
          {(fromEmail || totalRecipients > 0) ? (
            <button
              type="button"
              className="fmail-btn fmail-btn-compact fmail-btn-toolbar fmail-contact-copy-all"
              title="复制发件人、收件人和抄送全员邮箱"
              onClick={handleCopyAll}
            >
              {copiedKey === 'all' ? <IconCheck size={12} /> : <IconCopy size={12} />}
              <span>{copiedKey === 'all' ? '已复制' : '复制全员'}</span>
            </button>
          ) : null}
        </div>
      </div>

      {expanded && totalRecipients > 0 ? (
        <div className="fmail-contact-drawer" data-testid="fmail-contact-drawer">
          {toContacts.length > 0 ? (
            <div className="fmail-contact-group">
              <span className="fmail-contact-group-label" data-kind="to">收件人（{toContacts.length} 人）</span>
              <div className="fmail-contact-chip-list">
                {toContacts.map((contact, idx) => {
                  const key = `to:${idx}:${contact.email}`;
                  const copied = copiedKey === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      className="fmail-contact-chip"
                      data-copied={copied ? 'true' : 'false'}
                      disabled={!contact.email}
                      title={contact.email ? `点击复制：${contact.email}` : contact.name}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (contact.email) {
                          triggerCopied(key, contact.email, `已复制：${contact.email}`);
                        }
                      }}
                    >
                      <AvatarBadge name={contact.name} seed={contact.email || contact.name} className="fmail-contact-chip-avatar" size={16} />
                      <strong className="fmail-contact-chip-name">{contact.name}</strong>
                      {contact.email && contact.email !== contact.name ? (
                        <span className="fmail-contact-chip-email">&lt;{contact.email}&gt;</span>
                      ) : null}
                      {copied ? <IconCheck size={11} /> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {ccContacts.length > 0 ? (
            <div className="fmail-contact-group">
              <span className="fmail-contact-group-label" data-kind="cc">抄送（{ccContacts.length} 人）</span>
              <div className="fmail-contact-chip-list">
                {ccContacts.map((contact, idx) => {
                  const key = `cc:${idx}:${contact.email}`;
                  const copied = copiedKey === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      className="fmail-contact-chip"
                      data-copied={copied ? 'true' : 'false'}
                      disabled={!contact.email}
                      title={contact.email ? `点击复制：${contact.email}` : contact.name}
                      onClick={(event) => {
                        event.stopPropagation();
                        if (contact.email) {
                          triggerCopied(key, contact.email, `已复制：${contact.email}`);
                        }
                      }}
                    >
                      <AvatarBadge name={contact.name} seed={contact.email || contact.name} className="fmail-contact-chip-avatar" size={16} />
                      <strong className="fmail-contact-chip-name">{contact.name}</strong>
                      {contact.email && contact.email !== contact.name ? (
                        <span className="fmail-contact-chip-email">&lt;{contact.email}&gt;</span>
                      ) : null}
                      {copied ? <IconCheck size={11} /> : null}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
