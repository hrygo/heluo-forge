/**
 * Self-contained intranet download page renderer for XiaoYuan Work (小原 Work),
 * tailored for end-users of XiaoYuan Code (小原 Code).
 *
 * Produces a single static `index.html` with inline CSS and embedded official
 * brand assets (`docs/assets/branding/cyber-long/`):
 * - Zero external network requests (no CDN, no external fonts, no `<script>`,
 *   no `<link>`, no `<iframe>`), safe for air-gapped intranets and strict CSP.
 * - Windows `.exe` installer download entry only (no `.zip`, no other
 *   platforms or plugin tarballs).
 * - Dual-mode light/dark palette aligned with `docs/assets/branding/cyber-long`,
 *   with flicker-free pure-CSS theme toggle, GPU-composited AI-native effects,
 *   verify tabs, and collapsible SHA-256.
 */
import { readFileSync } from 'node:fs';
import { versionFromTag } from './release-support.mjs';

const CHANNEL_RE = /^[a-z0-9][a-z0-9-]*$/u;
const SHA256_RE = /^[0-9a-f]{64}$/u;

const BRAND_DIR = new URL('../../docs/assets/branding/cyber-long/', import.meta.url);
const readDataUri = (relPath, mimeType) =>
  `data:${mimeType};base64,${readFileSync(new URL(relPath, BRAND_DIR)).toString('base64')}`;

const BRAND_ASSETS = Object.freeze({
  appIcon: readDataUri('sizes/app-icon-128.png', 'image/png'),
  appIconSmall: readDataUri('sizes/app-icon-64.png', 'image/png'),
  wordmarkLight: readDataUri('primary/wordmark-light.svg', 'image/svg+xml'),
  wordmarkDark: readDataUri('primary/wordmark-dark.svg', 'image/svg+xml'),
  codeIconSmall: readDataUri('sub-brands/code/app-icon-64.png', 'image/png'),
});

const escapeHtml = (text) =>
  String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

function requireVersion(version) {
  if (typeof version !== 'string' || versionFromTag(`v${version}`) !== version) {
    throw new Error(`version must be a release version without the leading v, got ${JSON.stringify(version)}`);
  }
  return version;
}

function requireSiteExePath(path) {
  // Relative path inside the site package, ending in `.exe`, carrying nothing markup could break out of.
  if (
    typeof path !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(path) ||
    path.includes('..') ||
    path.split('/').some((part) => part === '' || part === '.' || part === '..') ||
    !path.endsWith('.exe')
  ) {
    throw new Error(`site path must be a relative .exe path inside the package, got ${JSON.stringify(path)}`);
  }
  return path;
}

function formatBytes(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) {
    throw new Error(`bytes must be a non-negative integer, got ${JSON.stringify(bytes)}`);
  }
  const mib = bytes / (1024 * 1024);
  return `${mib >= 100 ? Math.round(mib) : mib.toFixed(1)} MiB`;
}

function formatReleaseDate(releaseDate) {
  if (releaseDate === undefined || releaseDate === null) return null;
  if (typeof releaseDate !== 'string' || Number.isNaN(Date.parse(releaseDate))) {
    throw new Error(`releaseDate must be an ISO date, got ${JSON.stringify(releaseDate)}`);
  }
  return new Date(releaseDate).toISOString().slice(0, 10);
}

const WINDOWS_ICON_SVG = `<svg class="btn-icon" viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
  <path d="M3 5.55 10.35 4.5v7.1H3V5.55Zm8.45-1.2L21 3v8.6h-9.55V4.35ZM3 12.65h7.35v7.1L3 18.7v-6.05Zm8.45 0H21V21l-9.55-1.35v-7Z"/>
</svg>`;

const THEME_ICON_SVG = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>
</svg>`;

const FEATURE_ICONS = Object.freeze({
  issue: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/><line x1="14" y1="4" x2="10" y2="20"/>
</svg>`,
  workbench: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <rect x="3" y="3" width="18" height="18" rx="3"/><line x1="15" y1="3" x2="15" y2="21"/><line x1="7" y1="8" x2="11" y2="8"/><line x1="7" y1="12" x2="11" y2="12"/><line x1="7" y1="16" x2="10" y2="16"/>
</svg>`,
  gitee: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" y1="9" x2="6" y2="21"/>
</svg>`,
  skills: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>
</svg>`,
  guard: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>
</svg>`,
});

const WORKFLOW_STEPS = Object.freeze([
  { num: '01', title: '看清需求与变更', desc: '自动关联 DevOps 变更、需求管理平台文档与验收标准' },
  { num: '02', title: '按团队规范编写代码', desc: '套用团队 Skill 拆解方案并完成代码改动' },
  { num: '03', title: '跑通测试与 AI 审查', desc: '运行本地测试并给出独立代码审查建议' },
  { num: '04', title: '你来确认提交 PR', desc: '核对改动明细与提交说明，确认后推送' },
]);

const BENTO_FEATURES = Object.freeze([
  {
    span: 'bento-wide',
    featured: true,
    iconSvg: FEATURE_ICONS.issue,
    badge: 'Issue 交付',
    title: '从需求到可合入代码，全程陪你推进',
    desc: '直接把变更号或开发需求交给小原 Code：它能读懂代码仓与验收条件，先帮你拆清方案，再一步步完成编码、补齐本地单测，并在提交前做一轮独立 AI 代码审查，提前帮你拦住遗漏与隐患。',
    chips: ['需求拆解', '代码实现', '本地单测', 'AI 独立审查'],
  },
  {
    span: 'bento-wide',
    featured: true,
    iconSvg: FEATURE_ICONS.workbench,
    badge: 'DevOps · DOP 工作台',
    title: '我的待办、需求与变更上下文就在手边',
    desc: '右侧常驻 DevOps 研发工作台，把我的待办、需求进度与需求管理平台文档大纲收拢在同一视野。不用在浏览器和多个系统之间反复切屏，选中一条需求或变更即可生成开发提示词，确认后直接开工。',
    chips: ['我的待办一屏看', '需求文档速查', '变更上下文', '一键开工'],
  },
  {
    span: 'bento-third',
    featured: false,
    iconSvg: FEATURE_ICONS.gitee,
    badge: 'Gitee 协同',
    title: '仓库、Issue 与 PR 顺畅闭环',
    desc: '直连企业 Gitee 仓库，自动整理符合团队规范的提交信息与 PR 说明；分支推送与 PR 创建前都会交给你逐项核对。',
    chips: ['关联 Issue / PR', '提交规范检查'],
  },
  {
    span: 'bento-third',
    featured: false,
    iconSvg: FEATURE_ICONS.skills,
    badge: '小原工坊',
    title: '把团队规范变成顺手技能',
    desc: '从企业技能库一键启用编码规范、单测模板与审查清单，沉淀下来的工程经验随时调用，新人也能轻松按高标准交付。',
    chips: ['团队 Skills', '开箱即用'],
  },
  {
    span: 'bento-third',
    featured: false,
    iconSvg: FEATURE_ICONS.guard,
    badge: '小原守护',
    title: '企业级安全，关键操作你说了算',
    desc: '企业统一账号一键登录，凭据加密托管不落明文；默认只读查资料，凡涉及修改变更、提交 PR 或推送代码，均由你亲自确认。',
    chips: ['企业统一登录', '逐次人工确认'],
  },
]);

const LIGHT_VARS = `
  --bg: #F6F9FD;
  --bg-glow: radial-gradient(ellipse 75% 42% at 50% -10%, rgba(37, 99, 235, 0.12), transparent 72%),
             radial-gradient(circle at 85% 14%, rgba(0, 180, 240, 0.08), transparent 42%);
  --grid-dot: rgba(37, 99, 235, 0.14);
  --header-bg: rgba(246, 249, 253, 0.96);
  --card-bg: #FFFFFF;
  --card-solid: #FFFFFF;
  --card-subtle: #F8FAFD;
  --card-border: rgba(14, 42, 82, 0.1);
  --card-border-hover: rgba(37, 99, 235, 0.38);
  --prism-start: rgba(37, 99, 235, 0.36);
  --prism-end: rgba(2, 132, 199, 0.42);
  --beam-color: rgba(37, 99, 235, 0.65);
  --text: #0B1F3F;
  --text-muted: #4A607A;
  --text-subtle: #6B7F99;
  --navy: #003584;
  --accent: #2563EB;
  --accent-hover: #1D4ED8;
  --accent-soft: rgba(37, 99, 235, 0.08);
  --cyan-accent: #0284C7;
  --brand-work: #1D4ED8;
  --ok-bg: rgba(5, 150, 105, 0.09);
  --ok-text: #047857;
  --warn-bg: rgba(217, 119, 6, 0.1);
  --warn-text: #B45309;
  --code-bg: #EFF4FA;
  --code-border: rgba(14, 42, 82, 0.1);
  --dialog-bg: #FFFFFF;
  --dialog-bar: #F4F8FD;
  --dialog-border: rgba(37, 99, 235, 0.18);
  --bubble-bg: rgba(37, 99, 235, 0.07);
  --bubble-border: rgba(37, 99, 235, 0.18);
  --bubble-text: #0B1F3F;
  --step-ok: #059669;
  --step-wait: #2563EB;
  --shadow: 0 10px 28px -16px rgba(11, 31, 63, 0.12), 0 1px 3px rgba(11, 31, 63, 0.05);
  --shadow-card: 0 22px 56px -24px rgba(37, 99, 235, 0.2), 0 2px 8px rgba(11, 31, 63, 0.05);`;

const DARK_VARS = `
  --bg: #080D18;
  --bg-glow: radial-gradient(ellipse 78% 46% at 50% -14%, rgba(37, 99, 235, 0.26), transparent 70%),
             radial-gradient(circle at 86% 16%, rgba(0, 210, 254, 0.11), transparent 44%);
  --grid-dot: rgba(0, 210, 254, 0.16);
  --header-bg: rgba(8, 13, 24, 0.96);
  --card-bg: #111827;
  --card-solid: #111827;
  --card-subtle: #0D1424;
  --card-border: rgba(148, 163, 184, 0.16);
  --card-border-hover: rgba(0, 210, 254, 0.42);
  --prism-start: rgba(59, 130, 246, 0.45);
  --prism-end: rgba(0, 210, 254, 0.65);
  --beam-color: rgba(0, 210, 254, 0.85);
  --text: #F1F5F9;
  --text-muted: #94A3B8;
  --text-subtle: #7A8CA5;
  --navy: #93C5FD;
  --accent: #3B82F6;
  --accent-hover: #2563EB;
  --accent-soft: rgba(0, 210, 254, 0.1);
  --cyan-accent: #00D2FE;
  --brand-work: #60A5FA;
  --ok-bg: rgba(16, 185, 129, 0.13);
  --ok-text: #34D399;
  --warn-bg: rgba(245, 158, 11, 0.14);
  --warn-text: #FBBF24;
  --code-bg: #0B1220;
  --code-border: rgba(148, 163, 184, 0.2);
  --dialog-bg: #0D1424;
  --dialog-bar: rgba(255, 255, 255, 0.03);
  --dialog-border: rgba(0, 210, 254, 0.24);
  --bubble-bg: rgba(37, 99, 235, 0.22);
  --bubble-border: rgba(96, 165, 250, 0.28);
  --bubble-text: #F8FAFC;
  --step-ok: #34D399;
  --step-wait: #38BDF8;
  --shadow: 0 16px 40px -18px rgba(0, 0, 0, 0.58);
  --shadow-card: 0 22px 58px -20px rgba(0, 210, 254, 0.16), 0 8px 24px rgba(0, 0, 0, 0.45);`;

const STYLES = `:root {
  color-scheme: light dark;
}
.theme-input {
  position: fixed;
  top: 0;
  left: 0;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
  pointer-events: none;
}
.page-shell {${LIGHT_VARS}
  position: relative;
  min-height: 100vh;
  background-color: var(--bg);
  background-image: var(--bg-glow);
  color: var(--text);
  isolation: isolate;
}
.page-shell::before {
  content: "";
  position: absolute;
  inset: 0 0 auto 0;
  height: 540px;
  background-image: radial-gradient(var(--grid-dot) 1px, transparent 1px);
  background-size: 28px 28px;
  -webkit-mask-image: radial-gradient(ellipse 85% 70% at 50% 0%, #000 18%, transparent 78%);
  mask-image: radial-gradient(ellipse 85% 70% at 50% 0%, #000 18%, transparent 78%);
  pointer-events: none;
  z-index: -1;
}
.wm-light { opacity: 1; visibility: visible; }
.wm-dark { opacity: 0; visibility: hidden; }
.theme-label-dark { display: inline; }
.theme-label-light { display: none; }

@media (prefers-color-scheme: dark) {
  .page-shell {${DARK_VARS}
  }
  .wm-light { opacity: 0; visibility: hidden; }
  .wm-dark { opacity: 1; visibility: visible; }
  .theme-label-dark { display: none; }
  .theme-label-light { display: inline; }
  .theme-input:checked ~ .page-shell {${LIGHT_VARS}
  }
  .theme-input:checked ~ .page-shell .wm-light { opacity: 1; visibility: visible; }
  .theme-input:checked ~ .page-shell .wm-dark { opacity: 0; visibility: hidden; }
  .theme-input:checked ~ .page-shell .theme-label-dark { display: inline; }
  .theme-input:checked ~ .page-shell .theme-label-light { display: none; }
}
@media (prefers-color-scheme: light) {
  .theme-input:checked ~ .page-shell {${DARK_VARS}
  }
  .theme-input:checked ~ .page-shell .wm-light { opacity: 0; visibility: hidden; }
  .theme-input:checked ~ .page-shell .wm-dark { opacity: 1; visibility: visible; }
  .theme-input:checked ~ .page-shell .theme-label-dark { display: none; }
  .theme-input:checked ~ .page-shell .theme-label-light { display: inline; }
}

/* GPU-composited AI Native Keyframes */
@keyframes ai-pulse {
  0% { transform: scale(1); opacity: 0.72; }
  75%, 100% { transform: scale(2.6); opacity: 0; }
}
@keyframes ai-beam {
  0% { transform: translateX(-100%); }
  100% { transform: translateX(260%); }
}
@keyframes ai-blink {
  0%, 48% { opacity: 1; }
  50%, 100% { opacity: 0.15; }
}
@keyframes ai-shimmer {
  0% { background-position: 0% 50%; }
  50% { background-position: 100% 50%; }
  100% { background-position: 0% 50%; }
}
@keyframes step-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}

*, *::before, *::after { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  line-height: 1.65;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
a:focus-visible, .theme-btn:focus-visible, .tab-label:focus-visible, summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 3px;
  border-radius: 8px;
}
code, pre {
  font-family: "Cascadia Mono", "Consolas", "SFMono-Regular", Menlo, Monaco, monospace;
}
.wrap { max-width: 1160px; margin: 0 auto; padding: 0 24px; }

/* Header */
header {
  position: sticky;
  top: 0;
  z-index: 30;
  background: var(--header-bg);
  border-bottom: 1px solid var(--card-border);
  contain: layout style;
}
.nav-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-height: 62px;
}
.brand-lockup {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text);
}
.brand-lockup:hover { text-decoration: none; }
.brand-app-img {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  display: block;
}
.wordmark-slot {
  display: inline-grid;
  align-items: center;
}
.wordmark-slot > .brand-wordmark {
  grid-area: 1 / 1;
  height: 34px;
  width: auto;
  display: block;
}
.version-pill {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  color: var(--accent);
  background: var(--accent-soft);
  border: 1px solid var(--card-border);
}
.nav-right { display: flex; align-items: center; gap: 20px; }
nav { display: flex; align-items: center; gap: 20px; font-size: 13.5px; font-weight: 600; }
nav a { color: var(--text-muted); }
nav a:hover { color: var(--text); text-decoration: none; }
.theme-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 68px;
  padding: 5px 11px;
  border-radius: 999px;
  background: var(--card-solid);
  border: 1px solid var(--card-border);
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
}
.theme-btn:hover { border-color: var(--accent); color: var(--text); }

/* Hero */
.hero {
  padding: 48px 0 32px;
  display: grid;
  grid-template-columns: minmax(0, 1.18fr) minmax(0, 0.82fr);
  gap: 36px;
  align-items: start;
}
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 12px 4px 5px;
  border-radius: 999px;
  background: var(--card-solid);
  border: 1px solid var(--card-border);
  color: var(--navy);
  font-size: 12.5px;
  font-weight: 700;
  margin-bottom: 18px;
  box-shadow: var(--shadow);
}
.eyebrow-avatar {
  width: 22px;
  height: 22px;
  border-radius: 999px;
  display: block;
}
h1 {
  margin: 0 0 14px;
  font-size: clamp(26px, 3.05vw, 40px);
  font-weight: 850;
  line-height: 1.18;
  letter-spacing: -0.025em;
  white-space: nowrap;
}
.hero-gradient {
  background: linear-gradient(120deg, var(--brand-work), var(--cyan-accent), var(--brand-work));
  background-size: 200% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: ai-shimmer 7s ease-in-out infinite;
}
.lead {
  margin: 0 0 24px;
  color: var(--text-muted);
  font-size: 15.5px;
  line-height: 1.75;
}

/* AI Conversation Showcase Card */
.prompt-showcase {
  position: relative;
  background: var(--dialog-bg);
  border: 1px solid var(--dialog-border);
  border-radius: 18px;
  overflow: hidden;
  box-shadow: var(--shadow);
  contain: layout paint;
}
.prompt-showcase::before {
  content: "";
  position: absolute;
  top: 0;
  left: 0;
  width: 42%;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--beam-color), transparent);
  animation: ai-beam 3.8s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  pointer-events: none;
}
.prompt-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  background: var(--dialog-bar);
  border-bottom: 1px solid var(--card-border);
  font-size: 12px;
  color: var(--text-subtle);
}
.prompt-bar-left { display: inline-flex; align-items: center; gap: 9px; font-weight: 600; color: var(--text); }
.prompt-dot {
  position: relative;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--cyan-accent);
  display: inline-block;
}
.prompt-dot::after {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: var(--cyan-accent);
  animation: ai-pulse 2.2s cubic-bezier(0.2, 0.8, 0.2, 1) infinite;
}
.prompt-body {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 13px;
}
.user-bubble {
  padding: 10px 14px;
  border-radius: 12px;
  background: var(--bubble-bg);
  border: 1px solid var(--bubble-border);
  color: var(--bubble-text);
  line-height: 1.55;
}
.agent-steps {
  display: flex;
  flex-direction: column;
  gap: 7px;
  font-size: 12.5px;
  color: var(--text-muted);
}
.agent-step {
  display: flex;
  align-items: baseline;
  gap: 8px;
  animation: step-in 0.45s cubic-bezier(0.22, 1, 0.36, 1) both;
}
.agent-step:nth-child(1) { animation-delay: 0.06s; }
.agent-step:nth-child(2) { animation-delay: 0.16s; }
.agent-step:nth-child(3) { animation-delay: 0.26s; }
.agent-ok { color: var(--step-ok); font-weight: 700; }
.agent-wait { color: var(--step-wait); font-weight: 700; }
.ai-cursor {
  display: inline-block;
  width: 6px;
  height: 13px;
  margin-left: 4px;
  border-radius: 1.5px;
  background: var(--cyan-accent);
  vertical-align: -2px;
  animation: ai-blink 1.1s steps(2, start) infinite;
}

/* Download Card */
.download-card {
  position: relative;
  overflow: hidden;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: 22px;
  padding: 26px;
  box-shadow: var(--shadow-card);
  contain: layout style;
}
.download-card::before,
.bento-card.featured::before {
  content: "";
  position: absolute;
  top: 0;
  left: 10%;
  right: 10%;
  height: 1.5px;
  background: linear-gradient(90deg, transparent, var(--prism-start), var(--prism-end), transparent);
  pointer-events: none;
}
.download-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 18px;
}
.download-title-group { display: flex; align-items: center; gap: 12px; }
.download-app-icon {
  width: 48px;
  height: 48px;
  border-radius: 13px;
  box-shadow: 0 6px 16px rgba(37, 99, 235, 0.2);
}
.download-head h2 { margin: 0; font-size: 18px; font-weight: 800; line-height: 1.25; }
.download-sub { font-size: 12.5px; color: var(--text-subtle); margin-top: 2px; }
.platform-tag {
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  background: var(--accent-soft);
  color: var(--accent);
  white-space: nowrap;
}
.download-btn {
  position: relative;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  padding: 15px 18px;
  border-radius: 13px;
  background: linear-gradient(135deg, var(--accent), #1D4ED8);
  color: #FFFFFF;
  font-size: 15.5px;
  font-weight: 700;
  text-decoration: none;
  box-shadow: 0 10px 24px -8px rgba(37, 99, 235, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.25);
  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.download-btn::after {
  content: "";
  position: absolute;
  inset: 0;
  width: 45%;
  background: linear-gradient(105deg, transparent 20%, rgba(255, 255, 255, 0.28) 50%, transparent 80%);
  transform: translateX(-160%);
  transition: transform 0.65s cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}
.download-btn:hover {
  color: #FFFFFF;
  text-decoration: none;
  transform: translateY(-1.5px);
}
.download-btn:hover::after { transform: translateX(280%); }
.file-caption {
  margin: 10px 0 16px;
  font-size: 12px;
  color: var(--text-subtle);
  word-break: break-all;
  text-align: center;
}
.meta-list {
  margin: 0;
  padding: 14px 0 0;
  border-top: 1px solid var(--card-border);
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px 16px;
}
.meta-list dt { font-size: 11.5px; color: var(--text-subtle); margin-bottom: 2px; }
.meta-list dd { margin: 0; font-size: 13.5px; font-weight: 700; color: var(--text); }
.update-banner {
  margin-top: 16px;
  padding: 10px 13px;
  border-radius: 11px;
  font-size: 12.5px;
  line-height: 1.55;
}
.update-banner.auto { background: var(--ok-bg); color: var(--ok-text); }
.update-banner.manual { background: var(--warn-bg); color: var(--warn-text); }
.checksum-fold {
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--card-border);
  font-size: 12px;
  color: var(--text-muted);
}
.checksum-fold summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
  font-weight: 600;
  color: var(--text-muted);
  list-style: none;
}
.checksum-fold summary::-webkit-details-marker { display: none; }
.checksum-fold-body {
  margin-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.checksum-fold code {
  display: block;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--code-bg);
  border: 1px solid var(--code-border);
  font-size: 11px;
  color: var(--text);
  word-break: break-all;
}

/* Sections */
section { padding: 40px 0 12px; scroll-margin-top: 84px; }
.defer-section {
  content-visibility: auto;
  contain-intrinsic-size: auto 520px;
}
.section-head { margin-bottom: 22px; }
.section-head h2 { margin: 0 0 6px; font-size: 24px; font-weight: 850; letter-spacing: -0.02em; }
.section-head p { margin: 0; font-size: 14.5px; color: var(--text-muted); }

/* 4-Step Workflow */
.workflow-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  margin-bottom: 22px;
}
.workflow-step {
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: 15px;
  padding: 16px 18px;
  box-shadow: var(--shadow);
  contain: layout style;
  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.2s ease;
}
.workflow-step:hover { border-color: var(--card-border-hover); transform: translateY(-2px); }
.workflow-num {
  display: inline-block;
  font-family: "Cascadia Mono", "Consolas", monospace;
  font-size: 11px;
  font-weight: 800;
  color: var(--cyan-accent);
  background: var(--accent-soft);
  padding: 2px 8px;
  border-radius: 6px;
  margin-bottom: 8px;
}
.workflow-step h3 { margin: 0 0 4px; font-size: 14.5px; font-weight: 750; }
.workflow-step p { margin: 0; font-size: 12.5px; color: var(--text-muted); line-height: 1.55; }

/* Bento Grid */
.bento-grid {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 18px;
}
.bento-wide { grid-column: span 3; }
.bento-third { grid-column: span 2; }
.bento-card {
  position: relative;
  overflow: hidden;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: 18px;
  padding: 22px;
  box-shadow: var(--shadow);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  contain: layout style;
  transition: border-color 0.2s ease, transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.bento-card:hover { border-color: var(--card-border-hover); transform: translateY(-2px); }
.bento-card.featured {
  background: linear-gradient(180deg, var(--card-bg), var(--card-subtle));
}
.bento-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}
.bento-icon-wrap {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid var(--card-border);
  flex-shrink: 0;
}
.feature-badge {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--navy);
  background: var(--accent-soft);
  border: 1px solid var(--card-border);
  padding: 3px 10px;
  border-radius: 999px;
}
.bento-card h3 { margin: 0 0 8px; font-size: 16px; font-weight: 800; }
.bento-card p { margin: 0 0 14px; font-size: 13.5px; color: var(--text-muted); line-height: 1.65; }
.chip-row { display: flex; flex-wrap: wrap; gap: 6px; }
.cap-chip {
  font-size: 11px;
  font-weight: 600;
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--card-subtle);
  border: 1px solid var(--card-border);
  color: var(--text-muted);
}

/* Guide & Pure-CSS Tabs */
.guide-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
  align-items: stretch;
}
.panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: 18px;
  padding: 24px;
  box-shadow: var(--shadow);
}
.panel h3 { margin: 0 0 14px; font-size: 17px; font-weight: 800; }
.steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 15px; }
.steps li { display: flex; gap: 12px; align-items: flex-start; font-size: 13.5px; color: var(--text-muted); }
.step-num {
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  border-radius: 999px;
  background: var(--accent);
  color: #FFFFFF;
  font-size: 12px;
  font-weight: 800;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-top: 2px;
}
.steps strong { color: var(--text); display: block; margin-bottom: 2px; }
.verify-tabs { position: relative; }
.tab-radio {
  position: fixed;
  top: 0;
  left: 0;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
  pointer-events: none;
}
.tab-bar {
  display: inline-flex;
  align-self: flex-start;
  gap: 4px;
  padding: 4px;
  border-radius: 10px;
  background: var(--card-subtle);
  border: 1px solid var(--card-border);
  margin-bottom: 14px;
}
.tab-label {
  padding: 5px 12px;
  border-radius: 7px;
  font-size: 12px;
  font-weight: 700;
  color: var(--text-muted);
  cursor: pointer;
  user-select: none;
}
.tab-pane { display: none; }
#tab-ps:checked ~ .tab-bar label[for="tab-ps"],
#tab-sh:checked ~ .tab-bar label[for="tab-sh"] {
  background: var(--accent);
  color: #FFFFFF;
}
#tab-ps:checked ~ .pane-ps,
#tab-sh:checked ~ .pane-sh {
  display: block;
}
.cmd-block {
  margin: 10px 0 14px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--code-bg);
  border: 1px solid var(--code-border);
  white-space: pre-wrap;
  word-break: break-all;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text);
}
.verify-note { margin: 0; font-size: 13px; color: var(--text-muted); line-height: 1.65; }
.verify-tabs > .verify-note:last-child {
  margin-top: auto;
  padding-top: 14px;
  border-top: 1px solid var(--card-border);
}

/* Footer */
footer {
  margin-top: 52px;
  border-top: 1px solid var(--card-border);
  padding: 24px 0 36px;
  font-size: 12.5px;
  color: var(--text-subtle);
}
.footer-inner {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}
.footer-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.footer-symbol { width: 22px; height: 22px; border-radius: 6px; display: block; }
.footer-ai-star {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--cyan-accent);
}

@media (max-width: 960px) {
  .hero, .guide-grid { grid-template-columns: 1fr; }
  .workflow-strip { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .bento-wide, .bento-third { grid-column: span 3; }
}
@media (max-width: 640px) {
  .wrap { padding: 0 16px; }
  .bento-grid, .workflow-strip, .meta-list { grid-template-columns: 1fr; }
  .bento-wide, .bento-third { grid-column: span 1; }
  nav { display: none; }
  .hero { padding-top: 28px; }
  h1 { white-space: normal; font-size: clamp(24px, 6.5vw, 32px); }
}
@media (prefers-reduced-motion: reduce) {
  html { scroll-behavior: auto; }
  .hero-gradient, .prompt-showcase::before, .prompt-dot::after, .agent-step, .ai-cursor {
    animation: none !important;
  }
  .download-btn, .download-btn::after, .workflow-step, .bento-card {
    transition: none !important;
  }
}`;

/**
 * Render the self-contained intranet download page (`index.html`) for
 * 小原 Work (XiaoYuan Work) with a Windows `.exe` installer download entry.
 */
export function renderSiteDownloadPage({ version, files, feed = false, channel = null, releaseDate = null }) {
  requireVersion(version);
  if (!Array.isArray(files) || files.length !== 1) {
    throw new Error('renderSiteIndex requires exactly one Windows .exe installer entry');
  }
  const [file] = files;
  if (file?.role !== 'exe') {
    throw new Error(`renderSiteIndex only supports Windows exe installer role, got ${JSON.stringify(file?.role)}`);
  }
  const path = requireSiteExePath(file.path);
  const fileName = path.slice(path.lastIndexOf('/') + 1);
  const sizeText = formatBytes(file.bytes);

  let sha256Hex = null;
  if (file.sha256 !== undefined && file.sha256 !== null) {
    if (typeof file.sha256 !== 'string' || !SHA256_RE.test(file.sha256)) {
      throw new Error(`sha256 must be 64 lowercase hex digits, got ${JSON.stringify(file.sha256)}`);
    }
    sha256Hex = file.sha256;
  }

  let normalizedChannel = null;
  if (channel !== undefined && channel !== null) {
    if (typeof channel !== 'string' || !CHANNEL_RE.test(channel)) {
      throw new Error(`channel must match ${CHANNEL_RE}, got ${JSON.stringify(channel)}`);
    }
    normalizedChannel = channel;
  }

  const dateText = formatReleaseDate(releaseDate);
  const safeVersion = escapeHtml(version);
  const safePath = escapeHtml(path);
  const safeFileName = escapeHtml(fileName);
  const safeSize = escapeHtml(sizeText);

  const updateStatusClass = feed ? 'auto' : 'manual';
  const updateStatusText = feed
    ? `支持应用内自动检查更新${normalizedChannel ? `（${escapeHtml(normalizedChannel)} 通道）` : ''}，新版本发布后会自动提醒升级。`
    : '当前站点为手动更新模式：新版本发布后回到本页下载覆盖安装即可，原有配置会保留。';

  const workflowCards = WORKFLOW_STEPS.map(
    (step) => `        <div class="workflow-step">
          <span class="workflow-num">${escapeHtml(step.num)}</span>
          <h3>${escapeHtml(step.title)}</h3>
          <p>${escapeHtml(step.desc)}</p>
        </div>`,
  ).join('\n');

  const bentoCards = BENTO_FEATURES.map(
    (item) => `        <article class="bento-card ${item.span}${item.featured ? ' featured' : ''}">
          <div>
            <div class="bento-top">
              <span class="bento-icon-wrap" aria-hidden="true">${item.iconSvg}</span>
              <span class="feature-badge">${escapeHtml(item.badge)}</span>
            </div>
            <h3>${escapeHtml(item.title)}</h3>
            <p>${escapeHtml(item.desc)}</p>
          </div>
          <div class="chip-row">${item.chips.map((c) => `<span class="cap-chip">${escapeHtml(c)}</span>`).join('')}</div>
        </article>`,
  ).join('\n');

  const shaInlineBlock = sha256Hex
    ? `              <span>安装包 SHA-256：</span>
              <code>${escapeHtml(sha256Hex)}</code>`
    : '';

  const dateMetaItem = dateText
    ? `            <div><dt>发布日期</dt><dd>${escapeHtml(dateText)}</dd></div>`
    : `            <div><dt>系统要求</dt><dd>Windows 10 / 11 (x64)</dd></div>`;

  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>小原 Work v${safeVersion} · 小原 Code Windows 客户端下载</title>`,
    `<style>\n${STYLES}\n</style>`,
    '</head>',
    '<body>',
    '  <input type="checkbox" id="theme-toggle" class="theme-input" aria-label="切换浅色或暗色外观">',
    '  <div id="top" class="page-shell">',
    '    <header>',
    '      <div class="wrap nav-inner">',
    '        <a class="brand-lockup" href="#top" aria-label="小原 Work">',
    `          <img class="brand-app-img" src="${BRAND_ASSETS.appIconSmall}" alt="" width="34" height="34" decoding="sync">`,
    '          <span class="wordmark-slot">',
    `            <img class="brand-wordmark wm-light" src="${BRAND_ASSETS.wordmarkLight}" alt="小原 Work" height="34" decoding="sync">`,
    `            <img class="brand-wordmark wm-dark" src="${BRAND_ASSETS.wordmarkDark}" alt="小原 Work" height="34" decoding="sync">`,
    '          </span>',
    `          <span class="version-pill">v${safeVersion}</span>`,
    '        </a>',
    '        <div class="nav-right">',
    '          <nav aria-label="页面导航">',
    '            <a href="#top">立即下载</a>',
    '            <a href="#features">小原 Code 能力</a>',
    '            <a href="#guide">三步上手</a>',
    '          </nav>',
    '          <label for="theme-toggle" class="theme-btn" title="切换浅色 / 暗色外观">',
    `            ${THEME_ICON_SVG}`,
    '            <span class="theme-label-dark">暗色</span>',
    '            <span class="theme-label-light">浅色</span>',
    '          </label>',
    '        </div>',
    '      </div>',
    '    </header>',
    '',
    '    <main class="wrap">',
    '      <section id="download" class="hero" aria-label="Windows 客户端下载">',
    '        <div>',
    '          <span class="eyebrow">',
    `            <img class="eyebrow-avatar" src="${BRAND_ASSETS.codeIconSmall}" alt="" width="22" height="22" decoding="sync">`,
    '            <span>小原 Code · 你的企业 AI 研发搭档</span>',
    '          </span>',
    '          <h1>把需求直接推进到<span class="hero-gradient">可合入的代码</span></h1>',
    '          <p class="lead">装好「小原 Work」桌面端，直接用企业账号开启「小原 Code」。从查清 DevOps 变更与需求管理平台文档，到按团队规范编码、跑通单测、生成 AI 独立审查并提交 Gitee PR，都在同一个桌面工作空间顺畅完成。</p>',
    '          <div class="prompt-showcase" aria-label="小原 Code 使用示意">',
    '            <div class="prompt-bar">',
    '              <span class="prompt-bar-left"><span class="prompt-dot" aria-hidden="true"></span><span>试着这样对小原说</span></span>',
    '              <span>小原 Code · 实时协作</span>',
    '            </div>',
    '            <div class="prompt-body">',
    '              <div class="user-bubble">「帮我查清这条订单校验变更的验收标准，按团队规范完成实现并补齐单测，做好审查后告诉我。」</div>',
    '              <div class="agent-steps">',
    '                <div class="agent-step"><span class="agent-ok">✓</span><span>已核对 DevOps 变更与需求管理平台大纲，梳理出 3 条验收标准</span></div>',
    '                <div class="agent-step"><span class="agent-ok">✓</span><span>已按团队编码 Skill 完成改动，本地测试全部通过</span></div>',
    '                <div class="agent-step"><span class="agent-wait">→</span><span>AI 独立代码审查与 PR 草稿已就绪，等你确认后推送<span class="ai-cursor" aria-hidden="true"></span></span></div>',
    '              </div>',
    '            </div>',
    '          </div>',
    '        </div>',
    '',
    '        <aside class="download-card" aria-label="Windows 安装包下载入口">',
    '          <div class="download-head">',
    '            <div class="download-title-group">',
    `              <img class="download-app-icon" src="${BRAND_ASSETS.appIcon}" alt="小原 Work 图标" width="48" height="48" decoding="sync">`,
    '              <div>',
    '                <h2>Windows 客户端下载</h2>',
    '                <div class="download-sub">小原 Work（内置小原 Code）</div>',
    '              </div>',
    '            </div>',
    '            <span class="platform-tag">Windows 10/11</span>',
    '          </div>',
    `          <a class="download-btn" href="${safePath}" download>`,
    `            ${WINDOWS_ICON_SVG}`,
    '            <span>立即下载 Windows 版（.exe）</span>',
    '          </a>',
    `          <p class="file-caption"><code>${safeFileName}</code></p>`,
    '          <dl class="meta-list">',
    `            <div><dt>当前版本</dt><dd>v${safeVersion}</dd></div>`,
    `            <div><dt>安装包大小</dt><dd>${safeSize}</dd></div>`,
    dateMetaItem,
    `            <div><dt>更新方式</dt><dd>${feed ? '支持应用内检查更新' : '手动下载更新'}</dd></div>`,
    '          </dl>',
    `          <div class="update-banner ${updateStatusClass}">${updateStatusText}</div>`,
    '          <details class="checksum-fold">',
    '            <summary><span>安装包完整性校验（SHA-256）</span><span>展开 ▾</span></summary>',
    '            <div class="checksum-fold-body">',
    shaInlineBlock,
    '              <a href="SHA256SUMS">下载完整校验清单 SHA256SUMS →</a>',
    '            </div>',
    '          </details>',
    '        </aside>',
    '      </section>',
    '',
    '      <section id="features" class="defer-section" aria-labelledby="features-title">',
    '        <div class="section-head">',
    '          <h2 id="features-title">小原 Code 核心能力</h2>',
    '          <p>少切屏、少重复交代背景，把精力留在真正重要的架构设计与代码质量上。</p>',
    '        </div>',
    '        <div class="workflow-strip" aria-label="小原 Code 研发交付闭环">',
    workflowCards,
    '        </div>',
    '        <div class="bento-grid">',
    bentoCards,
    '        </div>',
    '      </section>',
    '',
    '      <section id="guide" class="defer-section" aria-labelledby="guide-title">',
    '        <div class="section-head">',
    '          <h2 id="guide-title">三分钟装好并开始使用</h2>',
    '          <p>仅需下载 Windows 64 位安装程序（<code>.exe</code>）；老版本直接覆盖安装即可，原有设置与数据都会保留。</p>',
    '        </div>',
    '        <div class="guide-grid">',
    '          <div class="panel">',
    '            <h3>快速上手三步走</h3>',
    '            <ol class="steps">',
    '              <li><span class="step-num">1</span><div><strong>下载并运行安装程序</strong>点击上方按钮下载 <code>.exe</code> 后双击安装（可自定义安装目录）。若系统弹出 SmartScreen 未知发布者提示，点击「更多信息」→「仍要运行」即可。</div></li>',
    '              <li><span class="step-num">2</span><div><strong>用企业账号一键登录</strong>启动「小原 Work」，使用企业统一账号登录并选择已授权的企业模型，即可进入个人工作空间。</div></li>',
    '              <li><span class="step-num">3</span><div><strong>打开小原 Code 开始第一项任务</strong>在「设置 → 企业研发工具」确认 DevOps 与 Gitee 就绪，从右侧工作台挑一条需求或直接说出开发任务，交给小原 Code 陪你推进。</div></li>',
    '            </ol>',
    '          </div>',
    '          <div class="panel verify-tabs">',
    '            <h3>安装包校验（可选）</h3>',
    '            <input type="radio" name="verify-os" id="tab-ps" class="tab-radio" checked>',
    '            <input type="radio" name="verify-os" id="tab-sh" class="tab-radio">',
    '            <div class="tab-bar" role="tablist" aria-label="校验终端选择">',
    '              <label for="tab-ps" class="tab-label">PowerShell（推荐）</label>',
    '              <label for="tab-sh" class="tab-label">Git Bash · Linux</label>',
    '            </div>',
    '            <div class="tab-pane pane-ps">',
    '              <p class="verify-note">如需在安装前核对文件完整性，可在下载目录打开 PowerShell 执行以下命令，对照 <a href="SHA256SUMS">SHA256SUMS</a> 比对哈希值：</p>',
    `              <pre class="cmd-block"><code>Get-FileHash .\\${safeFileName} -Algorithm SHA256</code></pre>`,
    '            </div>',
    '            <div class="tab-pane pane-sh">',
    '              <p class="verify-note">使用 Git Bash 或 Linux 终端时，保持安装包与 <code>SHA256SUMS</code> 目录结构一致后执行：</p>',
    '              <pre class="cmd-block"><code>sha256sum -c SHA256SUMS</code></pre>',
    '            </div>',
    '            <p class="verify-note">若校验值不一致，请勿运行安装包；删除后重新下载即可。</p>',
    '          </div>',
    '        </div>',
    '      </section>',
    '    </main>',
    '',
    '    <footer aria-label="小原 Work (XiaoYuan Work) · 小原 Code 研发桌面端">',
    '      <div class="wrap footer-inner">',
    '        <div class="footer-brand">',
    `          <img class="footer-symbol" src="${BRAND_ASSETS.appIconSmall}" alt="" width="22" height="22" loading="lazy" decoding="async">`,
    '          <span>小原 Work</span>',
    '          <span class="footer-ai-star" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><path d="M12 2L14.2 9.8L22 12L14.2 14.2L12 22L9.8 14.2L2 12L9.8 9.8Z"/></svg></span>',
    '          <span>小原 Code 研发桌面端</span>',
    '        </div>',
    '        <span>企业内网分发 · Windows x64 安装包（.exe）</span>',
    '      </div>',
    '    </footer>',
    '  </div>',
    '</body>',
    '</html>',
    '',
  ]
    .filter((line) => line !== '')
    .join('\n') + '\n';
}
