import * as React from 'react';

export interface IconProps {
  size?: number;
  className?: string;
}

const DEFAULT_STROKE = 1.5;

function Svg({
  size = 14,
  className,
  children,
}: {
  size?: number;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <svg
      className={className ? `fmail-icon ${className}` : 'fmail-icon'}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={DEFAULT_STROKE}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

/* ── Brand & Navigation ── */

export function IconMail(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="3.25" width="12" height="9.5" rx="2" fill="currentColor" fillOpacity="0.10" stroke="none" />
      <rect x="2" y="3.25" width="12" height="9.5" rx="2" />
      <path d="m2.6 4.4 5.4 4.1 5.4-4.1" />
    </Svg>
  );
}

export function IconInbox(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 9.2 4.1 3.7a1 1 0 0 1 .96-.7h5.88a1 1 0 0 1 .96.7l1.6 5.5v3a1.3 1.3 0 0 1-1.3 1.3H3.8a1.3 1.3 0 0 1-1.3-1.3v-3Z" fill="currentColor" fillOpacity="0.10" stroke="none" />
      <path d="M2.5 9.2 4.1 3.7a1 1 0 0 1 .96-.7h5.88a1 1 0 0 1 .96.7l1.6 5.5v3a1.3 1.3 0 0 1-1.3 1.3H3.8a1.3 1.3 0 0 1-1.3-1.3v-3Z" />
      <path d="M2.6 9.2h3.1l.95 1.55h2.7l.95-1.55h3.1" />
    </Svg>
  );
}

export function IconSent(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="4.5" width="9.5" height="8" rx="1.6" fill="currentColor" fillOpacity="0.10" stroke="none" />
      <path d="M11.5 9.2v1.8a1.5 1.5 0 0 1-1.5 1.5H3.5A1.5 1.5 0 0 1 2 11V6a1.5 1.5 0 0 1 1.5-1.5h3.4" />
      <path d="m2.5 5.4 4.2 3.1 1.8-1.35" />
      <path d="M9.6 6.4 13.8 2.2M10.8 2.2h3v3" />
    </Svg>
  );
}

export function IconDrafts(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.4 2.25H4.2a1.2 1.2 0 0 0-1.2 1.2v9.1a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2V6.1L9.4 2.25Z" />
      <path d="M9.2 2.4V6h3.6" />
      <path d="M5.5 9.2h5M5.5 11.4h3.2" />
    </Svg>
  );
}

export function IconTrash(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 4.5h10M6.2 4.5V3.1a.6.6 0 0 1 .6-.6h2.4a.6.6 0 0 1 .6.6v1.4" />
      <path d="M4.5 4.5 5.1 12.6a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.1" />
    </Svg>
  );
}

export function IconSpamShield(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 2 13 3.9v3.8c0 3-2.05 5.2-5 6.3-2.95-1.1-5-3.3-5-6.3V3.9L8 2Z" fill="currentColor" fillOpacity="0.10" stroke="none" />
      <path d="M8 2 13 3.9v3.8c0 3-2.05 5.2-5 6.3-2.95-1.1-5-3.3-5-6.3V3.9L8 2Z" />
      <path d="M8 5.75v3.1M8 11h.01" />
    </Svg>
  );
}

export function IconFolder(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.25 4.5a1 1 0 0 1 1-1h3.2l1.2 1.5h5.1a1 1 0 0 1 1 1v5.75a1 1 0 0 1-1 1H3.25a1 1 0 0 1-1-1V4.5Z" fill="currentColor" fillOpacity="0.10" stroke="none" />
      <path d="M2.25 4.5a1 1 0 0 1 1-1h3.2l1.2 1.5h5.1a1 1 0 0 1 1 1v5.75a1 1 0 0 1-1 1H3.25a1 1 0 0 1-1-1V4.5Z" />
    </Svg>
  );
}

export function IconSunFocus(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4.5 10.5a3.5 3.5 0 0 1 7 0" fill="currentColor" fillOpacity="0.12" stroke="none" />
      <path d="M4.5 10.5a3.5 3.5 0 0 1 7 0" />
      <path d="M2 10.5h12M4.5 13h7M8 3.1v1.7M3.9 5.1l1.15 1.15M12.1 5.1l-1.15 1.15" />
    </Svg>
  );
}

export function IconCheckCircle(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="m5.5 8.1 1.75 1.75 3.35-3.5" />
    </Svg>
  );
}

export function IconBookRules(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 3.25A1.25 1.25 0 0 1 4.25 2h8A1.25 1.25 0 0 1 13.5 3.25v9.5a1.25 1.25 0 0 1-1.25 1.25h-8A1.25 1.25 0 0 1 3 12.75v-9.5Z" />
      <path d="M5.75 2v12M8.1 5.6h3M8.1 8.2h2.2" />
    </Svg>
  );
}

/* ── Topbar & Tools ── */

export function IconBriefing(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.6" fill="currentColor" fillOpacity="0.10" stroke="none" />
      <rect x="2.2" y="2.6" width="11.6" height="10.8" rx="1.6" />
      <path d="M4.6 5.2h6.8M4.6 7.8h3.1v3.1H4.6V7.8ZM9.3 8h2.1M9.3 10.4h2.1" />
    </Svg>
  );
}

export function IconSearch(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="7.1" cy="7.1" r="4.6" />
      <path d="m10.5 10.5 3 3" />
    </Svg>
  );
}

export function IconRefresh(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M13.25 8a5.25 5.25 0 1 1-1.54-3.71" />
      <path d="M13.3 2.75V6h-3.25" />
    </Svg>
  );
}

export function IconKeyboard(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="1.75" y="3.75" width="12.5" height="8.5" rx="1.6" />
      <path d="M4.2 6.5h.01M6.7 6.5h.01M9.2 6.5h.01M11.7 6.5h.01M5 9.6h6" />
    </Svg>
  );
}

export function IconCompose(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M10.9 2.35 13.65 5.1 6.3 12.45H3.55V9.7L10.9 2.35Z" />
      <path d="M9.6 3.65 12.35 6.4" />
    </Svg>
  );
}

export function IconSettings(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6.85 2.1h2.3l.32 1.66a4.4 4.4 0 0 1 1.13.47l1.4-.94 1.62 1.62-.94 1.4c.2.36.35.74.47 1.13l1.66.32v2.3l-1.66.32c-.12.39-.27.77-.47 1.13l.94 1.4-1.62 1.62-1.4-.94c-.36.2-.74.35-1.13.47l-.32 1.66h-2.3l-.32-1.66a4.4 4.4 0 0 1-1.13-.47l-1.4.94-1.62-1.62.94-1.4a4.4 4.4 0 0 1-.47-1.13L1.2 9.15v-2.3l1.66-.32c.12-.39.27-.77.47-1.13l-.94-1.4 1.62-1.62 1.4.94c.36-.2.74-.35 1.13-.47L6.85 2.1Z" transform="scale(0.86) translate(1.3 1.3)" />
      <circle cx="8" cy="8" r="2.1" />
    </Svg>
  );
}

/* ── Reader & Compose Actions ── */

export function IconReply(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6.2 4.1 2.4 7.9l3.8 3.8" />
      <path d="M2.8 7.9h6.8a3.9 3.9 0 0 1 3.9 3.9v1" />
    </Svg>
  );
}

export function IconReplyAll(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5.4 4.2 1.9 7.7l3.5 3.5" />
      <path d="M8.1 4.2 4.6 7.7l3.5 3.5" />
      <path d="M5.1 7.7h5.3a3.6 3.6 0 0 1 3.6 3.6v1.2" />
    </Svg>
  );
}

export function IconForward(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m9.8 4.1 3.8 3.8-3.8 3.8" />
      <path d="M13.2 7.9H6.4a3.9 3.9 0 0 0-3.9 3.9v1" />
    </Svg>
  );
}

export function IconMailRead(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.25 6.4 8 2.6l5.75 3.8v6a1.35 1.35 0 0 1-1.35 1.35H3.6a1.35 1.35 0 0 1-1.35-1.35v-6Z" />
      <path d="m2.7 6.8 5.3 3.4 5.3-3.4" />
    </Svg>
  );
}

export function IconMailUnread(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="3.5" width="12" height="9" rx="1.6" />
      <path d="m2.6 4.6 5.4 3.9 5.4-3.9" />
    </Svg>
  );
}

export function IconCheck(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m3.4 8.3 3 3 6.2-6.5" />
    </Svg>
  );
}

export function IconClock(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M8 4.8v3.35l2.2 1.35" />
    </Svg>
  );
}

export function IconArchive(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="2.8" width="12" height="2.9" rx="0.9" />
      <path d="M3.1 5.7v6.2a1.3 1.3 0 0 0 1.3 1.3h7.2a1.3 1.3 0 0 0 1.3-1.3V5.7" />
      <path d="M6.4 8.5h3.2" />
    </Svg>
  );
}

export function IconListPlus(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 4.4h7.5M2.5 8h5.2M2.5 11.6h5.2" />
      <path d="M11.75 8.1v4.7M9.4 10.45h4.7" />
    </Svg>
  );
}

export function IconBookmark(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4.25 2.5h7.5a.9.9 0 0 1 .9.9v10.2L8 10.8l-4.65 2.8V3.4a.9.9 0 0 1 .9-.9Z" />
    </Svg>
  );
}

export function IconTrackReceipt(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3.4 2.4h9.2v11.1L10.3 12l-2.3 1.5L5.7 12l-2.3 1.5V2.4Z" />
      <path d="m5.8 7.1 1.5 1.5 3-3.1" />
    </Svg>
  );
}

export function IconUndoRecall(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M5.5 4.2 2.4 7.3l3.1 3.1" />
      <path d="M2.8 7.3h6.4a4.1 4.1 0 1 1 0 8.2" transform="translate(0 -1.9)" />
    </Svg>
  );
}

export function IconSparkles(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 1.9 9.35 5.9 13.3 7.25 9.35 8.6 8 12.6 6.65 8.6 2.7 7.25 6.65 5.9 8 1.9Z" />
      <path d="M12.7 2.4v2M11.7 3.4h2" />
    </Svg>
  );
}

export function IconChevronUp(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m4.2 9.8 3.8-3.8 3.8 3.8" />
    </Svg>
  );
}

export function IconChevronDown(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m4.2 6.2 3.8 3.8 3.8-3.8" />
    </Svg>
  );
}

export function IconCopy(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="5.6" y="5.6" width="7.9" height="7.9" rx="1.6" />
      <path d="M10.4 5.6V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v4.9A1.5 1.5 0 0 0 4 10.4h1.6" />
    </Svg>
  );
}

export function IconPaperclip(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M10.4 4.5 5.45 9.45a1.75 1.75 0 0 0 2.48 2.48l5.2-5.2a3 3 0 0 0-4.24-4.24L3.6 7.78a4.25 4.25 0 0 0 6.01 6.01l3.3-3.3" />
    </Svg>
  );
}

export function IconThread(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.6 4.4a1.4 1.4 0 0 1 1.4-1.4h8a1.4 1.4 0 0 1 1.4 1.4v4.9a1.4 1.4 0 0 1-1.4 1.4H6.8l-3 2.5v-2.5H4a1.4 1.4 0 0 1-1.4-1.4V4.4Z" />
      <path d="M5.6 6.85h4.8" />
    </Svg>
  );
}

export function IconShieldCheck(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 1.9 13 3.75v3.95c0 2.95-2.05 5.2-5 6.35-2.95-1.15-5-3.4-5-6.35V3.75L8 1.9Z" fill="currentColor" fillOpacity="0.10" stroke="none" />
      <path d="M8 1.9 13 3.75v3.95c0 2.95-2.05 5.2-5 6.35-2.95-1.15-5-3.4-5-6.35V3.75L8 1.9Z" />
      <path d="m5.8 8.05 1.55 1.55 3-3.15" />
    </Svg>
  );
}

export function IconSend(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M13.5 2.5 7.4 8.6" />
      <path d="m13.5 2.5-4 11-2.1-4.9-4.9-2.1 11-4Z" />
    </Svg>
  );
}

export function IconMaximize(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.75 2.5h3.75v3.75M6.25 13.5H2.5V9.75M13.5 2.5 9.2 6.8M2.5 13.5l4.3-4.3" />
    </Svg>
  );
}

export function IconMinimize(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.5 6.5h3.75M9.5 6.5V2.75M6.5 9.5H2.75M6.5 9.5v3.75M13.25 2.75 9.5 6.5M2.75 13.25 6.5 9.5" />
    </Svg>
  );
}

export function IconEye(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8Z" />
      <circle cx="8" cy="8" r="1.8" />
    </Svg>
  );
}

export function IconDownload(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 2.5v7.6M5.2 7.5 8 10.3l2.8-2.8" />
      <path d="M2.6 11.4v1.1a1.2 1.2 0 0 0 1.2 1.2h8.4a1.2 1.2 0 0 0 1.2-1.2v-1.1" />
    </Svg>
  );
}

export function IconEdit(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M10.7 2.4 13.6 5.3 6.2 12.7H3.3V9.8l7.4-7.4Z" />
    </Svg>
  );
}

/* ── Workbench, Settings & Overlay ── */

export function IconAlertTriangle(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 2.3 14 13H2L8 2.3Z" />
      <path d="M8 6.4v3M8 11.2h.01" />
    </Svg>
  );
}

export function IconHourglass(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4.2 2.4h7.6M4.2 13.6h7.6" />
      <path d="M5 2.4c0 2.6 1.6 4.2 3 5.6 1.4-1.4 3-3 3-5.6M5 13.6c0-2.6 1.6-4.2 3-5.6 1.4 1.4 3 3 3 5.6" />
    </Svg>
  );
}

export function IconSliders(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 4.3h4.2M9.5 4.3h4M2.5 8h7.2M12.5 8h1M2.5 11.7h2.4M7.7 11.7h5.8" />
      <circle cx="8.1" cy="4.3" r="1.4" />
      <circle cx="11.1" cy="8" r="1.4" />
      <circle cx="6.3" cy="11.7" r="1.4" />
    </Svg>
  );
}

export function IconFileTemplate(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.4 2.25H4.2a1.2 1.2 0 0 0-1.2 1.2v9.1a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2V6L9.4 2.25Z" />
      <path d="M9.2 2.4V6h3.6" />
      <path d="M5.4 8.7h1.8M8.8 8.7h1.8M5.4 11.1h4.1" />
    </Svg>
  );
}

export function IconCard(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="3" width="12" height="10" rx="1.8" />
      <path d="M4.8 6.4h6.4M4.8 9.2h4" />
    </Svg>
  );
}

export function IconUsers(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="6.2" cy="5.5" r="2.2" />
      <path d="M2.4 12.8a3.8 3.8 0 0 1 7.6 0" />
      <path d="M10.7 3.8a2 2 0 0 1 0 3.7M11.6 9.3a3.3 3.3 0 0 1 2 3.5" />
    </Svg>
  );
}

export function IconActivity(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M1.9 8h2.6l1.7-4.4 2.8 8.8 1.9-4.4h3.2" />
    </Svg>
  );
}

export function IconPin(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.7 2.4 13.6 6.3l-1.9 1.9-2.9-2.9-2.5 2.5.6 3.5-1.2 1.2-2.6-2.6-1.9 1.9 1.9-1.9-2.6-2.6 1.2-1.2 3.5.6 2.5-2.5-2.9-2.9 1.9-1.9Z" />
    </Svg>
  );
}

export function IconPlus(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 3.2v9.6M3.2 8h9.6" />
    </Svg>
  );
}

export function IconX(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m4 4 8 8M12 4l-8 8" />
    </Svg>
  );
}

export function IconExternalLink(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6.8 3.2h6v6M12.6 3.4 6.4 9.6" />
      <path d="M12.6 9.8v2.1a1.3 1.3 0 0 1-1.3 1.3H4.1a1.3 1.3 0 0 1-1.3-1.3V4.7a1.3 1.3 0 0 1 1.3-1.3h2.1" />
    </Svg>
  );
}

export function IconFilter(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.2 3.4h11.6L9.4 8.5v3.9l-2.8-1.4V8.5L2.2 3.4Z" />
    </Svg>
  );
}

export function IconImage(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2.2" y="3" width="11.6" height="10" rx="1.6" />
      <circle cx="5.7" cy="6.2" r="1.1" />
      <path d="m2.6 11 3.3-3.1 2.4 2.2 2-1.8 3.1 2.7" />
    </Svg>
  );
}

export function IconSun(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="2.75" />
      <path d="M8 1.9v1.35M8 12.75v1.35M1.9 8h1.35M12.75 8h1.35M3.68 3.68l.95.95M11.37 11.37l.95.95M12.32 3.68l-.95.95M4.63 11.37l-.95.95" />
    </Svg>
  );
}

export function IconMoon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12.9 9.75A5.4 5.4 0 0 1 6.25 3.1a5.4 5.4 0 1 0 6.65 6.65Z" />
    </Svg>
  );
}

/* ── Additional semantic icons & empty-state illustrations ── */

export function IconLock(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="3.25" y="7.25" width="9.5" height="6.5" rx="1.5" />
      <path d="M5.5 7.25V5.25a2.5 2.5 0 0 1 5 0v2" />
    </Svg>
  );
}

export function IconWifiOff(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.2 2.2 13.8 13.8" />
      <path d="M1.8 6.1a9.4 9.4 0 0 1 3.7-2m3.4-.3a9.4 9.4 0 0 1 5.3 2.3" />
      <path d="M4.2 8.7a5.7 5.7 0 0 1 2.1-1.1m3.3.2a5.7 5.7 0 0 1 2.2 1" />
      <circle cx="8" cy="12.2" r="0.9" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconInfo(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.3v3.2" />
      <circle cx="8" cy="5.1" r="0.65" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconXCircle(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4" />
    </Svg>
  );
}

export function IconMoreHorizontal(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/* ── Compose Rich-Text & Attachments (V3-08) ── */

export function IconBold(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4.5 3h4.3a2.4 2.4 0 0 1 0 4.8H4.5V3Z" />
      <path d="M4.5 7.8h5a2.6 2.6 0 0 1 0 5.2h-5V7.8Z" />
    </Svg>
  );
}

export function IconItalic(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.8 3h2.7M3.5 13h2.7M9.6 3l-3.2 10" />
    </Svg>
  );
}

export function IconUnderline(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4.5 3v4.5a3.5 3.5 0 0 0 7 0V3M3.5 13h9" />
    </Svg>
  );
}

export function IconStrike(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 8h11" />
      <path d="M11 4.6c-.45-.95-1.5-1.6-3-1.6-1.8 0-3 .9-3 2.1 0 .6.25 1.1.7 1.4" />
      <path d="M5 11.4c.45.95 1.55 1.6 3.1 1.6 1.85 0 3.05-.9 3.05-2.1 0-.7-.3-1.2-.85-1.6" />
    </Svg>
  );
}

export function IconListBullet(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6.2 4h7.3M6.2 8h7.3M6.2 12h7.3" />
      <circle cx="3" cy="4" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3" cy="8" r="0.9" fill="currentColor" stroke="none" />
      <circle cx="3" cy="12" r="0.9" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function IconListOrdered(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6.5 4h7M6.5 8h7M6.5 12h7" />
      <path d="M2.4 3.4 3.4 2.7v2.6M2.2 7.3c.2-.5.6-.7 1.1-.7.6 0 1 .4 1 .9 0 .4-.25.7-.8 1.2l-1.3 1.1h2.2M2.4 11.3c.3-.4.7-.5 1.1-.5.6 0 1 .3 1 .8 0 .4-.25.6-.65.7.45.1.75.4.75.85 0 .6-.5 1-1.2 1-.5 0-.9-.2-1.15-.55" strokeWidth={1.2} />
    </Svg>
  );
}

export function IconQuote(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3.2 4v8" strokeWidth={2} />
      <path d="M6.5 5.2h6.8M6.5 8h5.2M6.5 10.8h6" />
    </Svg>
  );
}

export function IconLink(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6.6 9.4a2.7 2.7 0 0 0 3.8 0l2-2a2.7 2.7 0 0 0-3.8-3.8L7.5 4.7" />
      <path d="M9.4 6.6a2.7 2.7 0 0 0-3.8 0l-2 2a2.7 2.7 0 0 0 3.8 3.8l1.1-1.1" />
    </Svg>
  );
}

export function IconCode(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m5.5 4.5-3.2 3.5 3.2 3.5M10.5 4.5l3.2 3.5-3.2 3.5M8.9 3.2 7.1 12.8" />
    </Svg>
  );
}

export function IconUndo(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4.5 6.5H10a3.2 3.2 0 1 1 0 6.4H7.5" />
      <path d="M6.7 4 4.1 6.5 6.7 9" />
    </Svg>
  );
}

export function IconRedo(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M11.5 6.5H6a3.2 3.2 0 1 0 0 6.4h2.5" />
      <path d="M9.3 4 11.9 6.5 9.3 9" />
    </Svg>
  );
}

export function IconLayoutTemplate(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="2.5" width="12" height="11" rx="1.6" />
      <path d="M2.2 6h11.6M6 6v7.3" />
    </Svg>
  );
}

export function IconMessageText(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 3.8A1.3 1.3 0 0 1 3.8 2.5h8.4a1.3 1.3 0 0 1 1.3 1.3v6.4a1.3 1.3 0 0 1-1.3 1.3H6.2L3 13.7v-2.2a1.3 1.3 0 0 1-.5-1V3.8Z" />
      <path d="M5.2 5.8h5.6M5.2 8.2h3.6" />
    </Svg>
  );
}

export function IconZen(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="5.5" />
      <circle cx="8" cy="8" r="2" fill="currentColor" fillOpacity="0.18" stroke="none" />
      <circle cx="8" cy="8" r="2" />
    </Svg>
  );
}

export function IconFileImage(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2" y="2.8" width="12" height="10.4" rx="1.6" />
      <circle cx="5.4" cy="6.1" r="1.1" />
      <path d="m2.5 11.3 3.2-3.2 2.4 2.4 2.2-2.2 3.2 3.2" />
    </Svg>
  );
}

export function IconFileArchive(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2.5" y="2.5" width="11" height="11" rx="1.6" />
      <path d="M7.5 2.5v1.5M8.5 4.5V6M7.5 6.5V8M6.6 9.3h2.8v2.2H6.6V9.3Z" />
    </Svg>
  );
}

export function IconFileDoc(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.4 2.2H4.2A1.2 1.2 0 0 0 3 3.4v9.2a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2V5.8L9.4 2.2Z" />
      <path d="M9.2 2.4V6h3.6M5.4 8.6h5.2M5.4 10.9h3.4" />
    </Svg>
  );
}

export function EmptyMailboxIllustration({ size = 56, className }: IconProps) {
  return (
    <svg
      className={className ? `fmail-illustration ${className}` : 'fmail-illustration'}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="10" y="20" width="44" height="30" rx="6" fill="currentColor" fillOpacity="0.06" strokeOpacity="0.35" />
      <path d="M10 34h14l4 5h8l4-5h14" strokeOpacity="0.55" />
      <rect x="19" y="13" width="26" height="17" rx="3" fill="currentColor" fillOpacity="0.08" strokeOpacity="0.65" />
      <path d="m21 15.5 11 8 11-8" strokeOpacity="0.65" />
    </svg>
  );
}

export function EmptyReaderIllustration({ size = 60, className }: IconProps) {
  return (
    <svg
      className={className ? `fmail-illustration ${className}` : 'fmail-illustration'}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M38 11H19a4 4 0 0 0-4 4v34a4 4 0 0 0 4 4h26a4 4 0 0 0 4-4V22L38 11Z" fill="currentColor" fillOpacity="0.06" strokeOpacity="0.45" />
      <path d="M38 11v11h11" strokeOpacity="0.45" />
      <path d="M23 29h18M23 36h18M23 43h11" strokeOpacity="0.6" />
    </svg>
  );
}

export function EmptyTodayIllustration({ size = 56, className }: IconProps) {
  return (
    <svg
      className={className ? `fmail-illustration ${className}` : 'fmail-illustration'}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 39a14 14 0 0 1 28 0" fill="currentColor" fillOpacity="0.08" strokeOpacity="0.55" />
      <path d="M10 39h44M18 47h28" strokeOpacity="0.35" />
      <circle cx="32" cy="18" r="7" fill="currentColor" fillOpacity="0.10" strokeOpacity="0.7" />
      <path d="m28.7 18.2 2.2 2.2 4.5-4.7" strokeOpacity="0.85" />
    </svg>
  );
}

export function TrustVerifyIllustration({ size = 56, className }: IconProps) {
  return (
    <svg
      className={className ? `fmail-illustration ${className}` : 'fmail-illustration'}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M32 10 15 17v14c0 11 7.2 20.3 17 23 9.8-2.7 17-12 17-23V17L32 10Z" fill="currentColor" fillOpacity="0.06" strokeOpacity="0.55" />
      <path d="m24.5 32.5 5 5 10-10.5" strokeOpacity="0.85" />
    </svg>
  );
}
