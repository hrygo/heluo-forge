# EGM Design & Review Skills

Brings the **Elephant-Goldfish Model (EGM)** workflow to XiaoYuan Work out of the box—no CLI setup or manual skill installation required.

## Core Philosophy

When you and an AI assistant draft a specification in the same conversation, shared context can hide unstated assumptions and blind spots. EGM separates creation from critique across three roles:

- **Elephant (Design with Context)**: Holds your project background, requirements, and prior decisions to explore trade-offs and draft specifications with you.
- **Goldfish (Review with Fresh Eyes)**: Launches independent reviewers without the earlier conversation, reading only the document and referenced source material to surface missing assumptions, unclear requirements, and implementation risks.
- **You (Decide & Approve)**: Every major trade-off, specification draft, and review resolution pauses for your approval before moving forward or writing code.

## When to Use

- **Small changes, bug fixes, refactors, or spec revisions**: Run `/egm` (defaults to the lightweight `/egm-lite` flow when no workflow is specified) to align on a checklist, execute, and run an independent check.
- **New features from idea to design doc**: Start with `/egm-brainstorm` to pressure-test requirements and produce a concept brief, then use `/egm-draft` to write the design document section by section.
- **Deep review & resolution of an existing design**: Run `/egm-review` for a five-stage independent review covering scope, clarity, design critique, codebase fit, and implementation readiness, then use `/egm-resolve` to decide and apply fixes.
- **Custom reviews for non-design documents**: Use `/egm-review-loop` to pick custom reviewers and standards for READMEs, plans, policies, or other documents.
- **Codebase documentation & drift checks**: Use `/egm-bootstrap` to generate or refresh directory documentation for an existing codebase, and `/egm-drift-report` to compare checked-in docs against current source code.

## Usage

1. All nine skills are **explicit slash commands** (plain chat will not auto-trigger them). Run `/egm` to begin—with no workflow named, it defaults to the lightweight `egm-lite` flow.
2. Specify a workflow via an action argument (such as `/egm brainstorm`, `/egm draft`, or `/egm review`), invoke a specialist directly (such as `/egm-review` or `/egm-lite`), or continue an active workflow.
3. Project and personal skills with the same name take precedence. Disabling this extension cleanly removes all nine entries without touching your personal skills directory; re-enabling restores them.
