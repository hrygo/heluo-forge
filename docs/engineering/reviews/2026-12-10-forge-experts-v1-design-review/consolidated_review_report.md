# Consolidated EGM Goldfish Review Report — `docs/design/plugins/forge-experts.md` (V1.0.0)

**Target Document**: `docs/design/plugins/forge-experts.md` (`CORP-DSH-DESIGN-023 V1.0.0`, 365 lines; `FeatureRange: 1..295`, `DetailedRange: 296..365`)
**Execution Mode**: Uninterrupted Full Flow (Stages 5 → 6 → 7 → 8 → 9)
**GoldfishContext**: 17 workspace-internal linked files + `issue-243.md` (`#244`/`#245`/`#246` excluded per user instruction after fetch failure)
**Date**: 2026-12-10
**Overall Verdict**: **REJECT — NOT READY FOR IMPLEMENTATION** (7 🔴 Blockers, 8 🟡 Majors, 4 🟢 Nits)

## Executive Assessment (Cloud Expert Positioning & Industry Best Practices)

1. **What holds up**: Retiring `@` expert mentions to enforce clean symbol separation (`@` = files/context, `/` = local skills/commands, dedicated picker = cloud expert) and enforcing explicit-send confirmation before cloud egress ("Summon ≠ Submit") solve the root UX conflict (`ARC-03` dual-entry override) and align with 2026 enterprise desktop agent best practices (WorkBuddy, LobsterAI, Grok Bot).
2. **Where V1.0.0 fails alignment & readiness**:
   - **Codebase seam blocker (`B-1`)**: In actual `packages/forge-plugin-experts/client.js`, `prepareSubmit` exists **only** on `inputTriggers.registerSource`'s `sourceSpec.prepareSubmit`. Removing `inputTriggers.registerSource` without a verified standalone DSH `0.2.1-rc.3` `prepareSubmit` hook severs submit-time interception.
   - **Unratified PRD contradictions (`B-2`)**: PRD V0.10.0 (`FE-FR-04/17`, `FE-AC-03/04/17`) and Issue `#243` still mandate `@` mentions; PRD §2.3 explicitly forbids treating the directory as a plugin marketplace ("也不把专家目录当作插件市场"); PRD §3.2 ("默认不把上一次选择的专家默认为所有未来消息的接收方") conflicts with `LOCKED_BOUND` session locking.
   - **Governance & state-machine holes (`B-3`, `B-4`, `B-5`)**: Turn 2+ in `LOCKED_BOUND` sessions does not explicitly re-run `decideEgress` + HITL `confirmationToken` (C1–C4 bypass); global Plaza "Summon" has undefined/contradictory behavior from `UNBOUND` and `LOCKED_BOUND` sessions and silently overwrites unsent drafts via `face.setDraft`.
   - **Brownfield & implementation readiness gaps (`B-6`, `B-7`)**: Header still says `模块状态: 规划` despite an existing 13-module brownfield package; `§3.5` omits 10+ live endpoints and required headers (`x-forge-experts-edit-token`, `x-forge-experts-request: 1`); `§5.1` lacks per-file `Create`/`Modify`/`Delete` tags, concrete schemas, and `structure.test.mjs` (`assertIsolatedMentionsGate` / P9) transition rules.

## Prioritized Action Items

### 🔴 Blockers (Must Resolve Before Implementation)

- **B-1 — Verify or Redesign Standalone Submit Interception Seam Before Removing `inputTriggers`** (`§3.1`, `§3.2`, `§3.7.4`, `§5.1`)
  - Actual `client.js` only obtains `prepareSubmit` via `inputTriggers.registerSource`'s `sourceSpec.prepareSubmit`. Verify whether DSH `0.2.1-rc.3` exposes a standalone composer submit hook outside `inputTriggers` (and cite its exact service/method signature in `#245`), or specify a verified alternative submit seam before Phase 1 removes `inputTriggers.registerSource`.
- **B-2 — Formally Reconcile PRD V0.10.0, Issue `#243`, and Cloud-Delegate Positioning** (`§1`, `§2`, `§3.7`, `§4`)
  - Obtain explicit PRD/Issue amendment retiring `@` mention requirements (`FE-FR-04/17`, `FE-AC-03/04/17`).
  - Reconcile PRD §2.3's anti-marketplace boundary with the Enterprise Expert Plaza scope (either cut storefront features like pinned favorites/`samplePrompts`/Phase 2 `专家团` placeholders back to a lightweight directory, or ratify the Plaza scope in PRD).
  - Reconcile PRD §3.2 with `LOCKED_BOUND` (narrow §3.2 to across new sessions and add an explicit "Start New Chat" / "New Local Session" escape hatch), and adjust picker copy/placement framing so cloud experts clearly read as **delegated capabilities orchestrated by the main assistant** rather than an LLM model replacement.
- **B-3 — Close Turn 2+ C1–C4 Egress Bypass & Bind Tokens Server-Side** (`§3.5`, `§3.6`, `§3.7.2`)
  - Explicitly require `forgePolicy.decideEgress` (and fresh HITL `confirmationToken` when C1–C4 triggers) on **every turn** in `LOCKED_BOUND` (`mode: 'bound'`) sessions, not just Turn 1.
  - Bind `selectionToken` and `confirmationToken` server-side to `(userId, sessionId, expertId, payloadDigest, policyVersion, TTL <= 60s)` with atomic single-use redemption.
- **B-4 — Define Deterministic Plaza Summon Routing & Prevent Draft Overwriting** (`§3.7.1`, `§3.7.3`)
  - If top-level Plaza Summon is retained: (a) never mutate a `LOCKED_BOUND` session to another expert (open a new session instead, or route cleanly on `UNBOUND`); (b) add an explicit `PREPARING_SUBMIT` in-flight lock/abort rule; (c) separate plain "Summon" (`SELECTED_EXPERT` + `face.focus`, zero text mutation) from "Use Sample" (prompt Replace/Append/Cancel if composer is non-empty); (d) remove silent clipboard overwrite fallback (require explicit user click).
- **B-5 — Reconcile `§3.5` API Contract Table & `§3.2` Module Inventory With Live Codebase** (`§3.2`, `§3.5`)
  - Partition `§3.5` into **Core V1.0.0 Endpoints** (covering all active `/catalog`, `/preferences/{expertId}`, `/selections`, `/tasks/*`, `/events`, `/turns/finalized` routes) and **Deprecated / Compatibility Shims** (`/mentions`, `mentions-invalidated` with explicit sunset criteria).
  - Document actual live headers/params: `x-forge-experts-edit-token` on `GET /preferences/{expertId}`, `limit` (`1..100`, default `50`) on `GET /catalog`, and CSRF mutation headers (`x-forge-experts-request: 1`, `content-type: application/json`, `sec-fetch-site: same-origin | none`).
  - Update `§3.2` to account for all 13 existing `src/*.mjs` modules (adding `mentions.mjs`, `errors.mjs`, `prestep.mjs`, `tool.mjs`, `delegra-client.mjs`, `digest.mjs`).
- **B-6 — Correct Brownfield Status & Make `§5.1` Actionable (`Create`/`Modify`/`Delete` + Schemas)** (`文档信息`, `§5.1`)
  - Update header `模块状态` from `规划` to reflect existing brownfield package (`packages/forge-plugin-experts/`).
  - Expand `§5.1` to one full repo-relative file path per row with explicit `Create` | `Modify` | `Delete` tags, grouped cleanly by Phase 1 / Phase 2 / Phase 3.
  - Specify exact JSON/TS schemas for optional `domain` / `samplePrompts` (and fallback when Delegra omits them), `GET /api/forge-experts/session-candidates` request/response/error parity, canonical Plaza `panelId`, and exact `package.json` / `cordis.patch.yml` declarations.
- **B-7 — Define `test/structure.test.mjs` Transition & Self-Containment Definitions** (`§1`–`§3`, `§5.1`)
  - Specify exact disposition of `options?.isolatedMentionsPreview`, `assertIsolatedMentionsGate`, `assertComposerPickerSlotGuard`, and P9 mutation proofs in `test/structure.test.mjs`, while preserving `assertSingleErrorReaderInClient` (`.body?.error?.code` count === 1) and `assertNoCrossAxisImports`.
  - Define project-specific terms (`DSH`, `Delegra`, `Forge Policy`, `HITL`, `storageDomain`, `P1–P9`, `#243`–`#246` scope rules) inline on first use so the document is self-contained.

### 🟡 Majors (Fix Before Implementation Sign-Off)

- **M-1 — Cut YAGNI Merchandising & Phase 2 Speculative Placeholders (Per Stage 8 Zoom Out)** (`§3.7.1`, `§3.7.2`, `§3.7.4`)
  - Remove pinned favorites (`6–8`), `domain` grouping threshold (`> 6–8`), and Phase 2 wire/UI placeholders (`专家团`, proactive recommendation card) from V1.0.0; keep a flat, searchable picker and treat `domain`/`samplePrompts` as optional display metadata that degrade cleanly.
- **M-2 — Separate Transient SSE `RECONNECTING` From Hard Fail-Closed `SELECTION_STALE`** (`§3.6`, `§3.7.3`)
  - Keep SSE reconnect (exponential backoff + jitter + resync) inside `EventStreamHub` transport layer so VPN/sleep drops do not deadlock sending; keep authoritative Fail-Closed enforcement on the server at `POST /selections`, and show a fail-closed banner + "Start New Chat" action on terminal mid-session revocation.
- **M-3 — Standardize on Single Host Topology & Preserve P1 Single-Bundle `client.js`** (`§3.1`, `§3.7.4`)
  - Pick one canonical DSH host mount for V1.0.0 (avoiding dual-topology `main` + `shell.overlay` focus/z-index parity overhead unless explicitly required by a named baseline host) and defer lazy chunk splitting until telemetry proves a bottleneck.
- **M-4 — Add Mandatory `Non-Goals` & `Risks & Limits` Sections and Fix `§4` Alternative Rationales** (`§2`, `§3.8`, `§4`)
  - Add `Non-Goals` under `## 2` and a dedicated `Risks & Limits` section (`feature-spec-standard.md`).
  - Replace maintainer attribution (`项目负责人确认`) in `§4` Row 2 with objective technical/product rationale or a linked issue/PR; add technical trade-offs for `@` removal vs. namespacing (`@expert:`) and `LOCKED_BOUND` vs. per-turn routing.
- **M-5 — Fix Section Ordering & Break Up Dense Normative Walls of Text** (`§3.5`, `§3.6`, `§3.7`)
  - Present the primary interaction model (`§3.7`) before edge-case invalidation (`§3.6`), and split the unbroken 750-char (`§3.5`) and 500-char (`§3.6`) blocks into labeled sub-bullets.
- **M-6 — Resolve `PUT /preferences` + SSE Race & Org-vs-Session Eligibility Mismatch** (`§3.4`, `§3.5`, `§3.7.1`)
  - Return updated preference/candidate version synchronously from `PUT /preferences/{expertId}` to prevent spurious `SELECTION_STALE` flash; define `editToken` 409 refresh-and-retry UX; surface session-scope restrictions in Plaza before Summon.
- **M-7 — Document `managementEnabled` / `dispatchEnabled` Gates in `§1–§4` & Tighten `§5.2` Test Matrix** (`§1–§4`, `§5.2`)
  - Tie `managementEnabled`/`dispatchEnabled` flags back to `§1–§4`; map each `§5.2` row 1-to-1 to concrete test files, edge cases, and probe command preconditions/env vars.
- **M-8 — Calibrate Hyperbolic / Unverified Claims & Remove Slogans** (`§1.2`, `§3.1`, `§3.7.2`, `§5`)
  - Replace "彻底根除", "零干扰", "全通过", "硬性流转规范", "三符号语义纪律", "单飞只发一次", and "同款示例" with factual, testable engineering language; clarify that `devops-workbench` verification is a peer precedent, not `forge-plugin-experts` verification.

### 🟢 Nits (Polish)

- **N-1 — Pin Deterministic Constants** (`§2.3`, `§3.7.1`, `§5`): Replace imprecise `6–8` range with a single integer constant (if any threshold is retained) and document `storageDomain` JSON payload size cap.
- **N-2 — Fix Fragile Anchor Slug & Heading Symmetry** (`§3.7`, `§3.9`, `§4`, `§4.1`): Remove ` ≠ ` from `§3.7` heading (use `召唤与提交分离`) so Markdown anchors do not break across renderers; fold single-child `§4.1` and move `§3.9` out of `§3`.
- **N-3 — Add `ARC-03` Negative Test & Enumerate Locale/SVG Constraints** (`§5.1`): Add a negative test asserting `ARC-03` override state is absent; list required `locale/*.json` keys and `icon.svg` constraints.
- **N-4 — Standardize Terminology** (`§1.1`, `§2.1`, `§3.7.1`): Standardize "常用智囊" → "常用专家" and drop subjective filler ("四个清晰区块").

## Traceability Matrix

| Consolidated Item | Priority | Raw Stage Findings Mapped |
| :--- | :--- | :--- |
| **B-1** | 🔴 Blocker | Stage 9 `CB-1`, `IR-3` |
| **B-2** | 🔴 Blocker | Stage 5 `ZO-0.1`, `ZO-1.1`, `ZO-1.2`; Stage 7 `DC-1`; Stage 8 `IZO-1`, `IZO-2` |
| **B-3** | 🔴 Blocker | Stage 7 `DC-3`; Stage 8 `IZO-3` |
| **B-4** | 🔴 Blocker | Stage 5 `ZO-2.1`, `ZO-3.1`, `IC-1`; Stage 6 `C-4`; Stage 7 `DC-2`, `DC-4`; Stage 8 `IZO-1`, `IZO-4`; Stage 9 `IR-3` |
| **B-5** | 🔴 Blocker | Stage 5 `ZO-4.1`; Stage 6 `C-3`, `C-7`; Stage 7 `ST-1`, `ST-5`, `DC-9`; Stage 8 `IZO-6`; Stage 9 `CB-5`, `CB-6` |
| **B-6** | 🔴 Blocker | Stage 7 `ST-6`, `SY-F1`; Stage 9 `CB-2`, `CB-4`, `IR-1`, `IR-2`, `IR-4`, `SY-D3` |
| **B-7** | 🔴 Blocker | Stage 6 `C-1`, `C-2`, `C-5`; Stage 7 `SY-F7`; Stage 8 `IZO-8`; Stage 9 `CB-3`, `CB-7`, `IR-5` |
| **M-1** | 🟡 Major | Stage 5 `ZO-2.2`, `ZO-2.3`, `IC-2`; Stage 7 `DC-5`, `DC-8`; Stage 8 `IZO-4`, `IZO-5` |
| **M-2** | 🟡 Major | Stage 5 `IC-3`; Stage 7 `DC-6`; Stage 8 `IZO-4` |
| **M-3** | 🟡 Major | Stage 5 `ZO-3.1`, `IC-4`; Stage 7 `DC-7`; Stage 8 `IZO-6`, `IZO-7` |
| **M-4** | 🟡 Major | Stage 7 `DC-8`, `ST-2`, `ST-3`, `ST-4`; Stage 8 `IZO-8` |
| **M-5** | 🟡 Major | Stage 7 `ST-7`, `SY-F4`, `SY-F5` |
| **M-6** | 🟡 Major | Stage 7 `DC-3`, `DC-7` |
| **M-7** | 🟡 Major | Stage 6 `C-6`; Stage 8 `IZO-8`; Stage 9 `IR-5`, `SY-D1` |
| **M-8** | 🟡 Major | Stage 5 `ZO-3.2`; Stage 7 `SY-F2`, `SY-F3`, `SY-F6`; Stage 9 `SY-D2`, `SY-D4` |
| **N-1** | 🟢 Nit | Stage 6 `C-8`; Stage 7 `DC-10`; Stage 9 `IR-4` |
| **N-2** | 🟢 Nit | Stage 7 `ST-8`, `ST-9` |
| **N-3** | 🟢 Nit | Stage 9 `IR-6` |
| **N-4** | 🟢 Nit | Stage 7 `SY-F8`, `SY-F9`, `SY-F10`, `SY-F11` |

## Stage Report Artifacts

- Stage 5 (Initial Zoom Out + Inventive Catalyst): `docs/engineering/reviews/2026-12-10-forge-experts-v1-design-review/zoom_out_report.md`
- Stage 6 (Comprehension Test): `docs/engineering/reviews/2026-12-10-forge-experts-v1-design-review/comprehension_report.md`
- Stage 7 (Critic Review — Design, Structural, Style): `docs/engineering/reviews/2026-12-10-forge-experts-v1-design-review/critic_report.md`
- Stage 8 (Intermediate Zoom Out): `docs/engineering/reviews/2026-12-10-forge-experts-v1-design-review/intermediate_zoom_out_report.md`
- Stage 9 (Implementation Readiness + Codebase Details + Style): `docs/engineering/reviews/2026-12-10-forge-experts-v1-design-review/implementation_readiness_report.md`
- Consolidated Report: `docs/engineering/reviews/2026-12-10-forge-experts-v1-design-review/consolidated_review_report.md`
