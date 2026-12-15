# EGM Design & Review Skills

Brings the **Elephant-Goldfish Model (EGM)** workflow to XiaoYuan Work out of the box—for proposals, plans, policies, specifications, and technical designs alike, with no CLI setup or manual skill installation.

## Core Philosophy

When you and an AI assistant draft a proposal or document in the same conversation, shared context can hide unstated assumptions, blind spots, and execution risks. EGM separates creation from critique across three roles:

- **Elephant (Create with Context)**: Holds your background, goals, constraints, and prior decisions to explore options and draft documents with you.
- **Goldfish (Review with Fresh Eyes)**: Launches independent reviewers without the earlier conversation, reading only the document and its referenced source material to surface hidden assumptions, ambiguity, and readiness gaps.
- **You (Decide & Approve)**: Every major trade-off, draft milestone, and review resolution pauses for your approval before moving forward.

## When to Use

- **Small revisions, quick iterations, and sanity checks**: Run `/egm` (defaults to the lightweight `/egm-lite` flow when no workflow is specified) to align on a checklist, execute, and run an independent review.
- **New initiatives from idea to full proposal**: Start with `/egm-brainstorm` to pressure-test goals and trade-offs into a concept brief, then use `/egm-draft` to write the full plan or specification section by section.
- **Deep review & resolution of an existing document**: Run `/egm-review` for a five-stage independent review covering scope, clarity, critique, alignment with reality, and execution readiness, then use `/egm-resolve` to decide and apply fixes.
- **Custom multi-perspective document reviews**: Use `/egm-review-loop` to select custom reviewers and quality standards for policies, project plans, briefings, business proposals, or guides.
- **Optional codebase documentation & drift checks**: For engineering repositories, use `/egm-bootstrap` to generate or refresh directory documentation and `/egm-drift-report` to compare checked-in docs against current source code.

## Usage

1. All nine skills are **explicit slash commands** (plain chat will not auto-trigger them). Run `/egm` to begin—with no workflow named, it defaults to the lightweight `egm-lite` flow.
2. Specify a workflow via an action argument (such as `/egm brainstorm`, `/egm draft`, or `/egm review`), invoke a specialist directly (such as `/egm-review`, `/egm-review-loop`, or `/egm-lite`), or continue an active workflow.
3. Project and personal skills with the same name take precedence. Disabling this extension cleanly removes all nine entries without touching your personal skills directory; re-enabling restores them.
