# EGM Design & Review Skills

Provides the complete Elephant-Goldfish Model (EGM) workflow out of the box inside XiaoYuan Work with no CLI setup or manual skill installation.

## Features

- **Natural-language and `/egm` routing with a lightweight default**: Ask for EGM in natural language or run `/egm`; the router is model-invocable. If you do not name a workflow, provide an action argument, or already have an active workflow, it defaults to `egm-lite`. Name another route explicitly, such as `/egm draft`, `/egm review`, or `/egm-review`.
- **Eight explicit specialist commands**: Invoke `/egm-brainstorm`, `/egm-draft`, `/egm-review`, `/egm-resolve`, `/egm-review-loop`, `/egm-lite`, `/egm-bootstrap`, or `/egm-drift-report` directly.
- **Bundled resources & isolated reviews**: Ships all review personas, document standards, and execution guides inside the extension; project and personal skills with the same name take precedence.
- **Explicit specialists only**: The router is the only model-invocable EGM skill. The eight specialists are user-invocable only and require an explicit slash command, matching upstream EGM policy for them.

## Usage

1. Ask for EGM in natural language or run `/egm` to start. With no workflow named, the default is the lightweight `egm-lite` flow.
2. Name a workflow with an action argument (for example `/egm review` or `/egm draft`), use a specialist directly such as `/egm-review` or `/egm-lite`, or continue an active workflow.
3. Disabling this extension removes all nine EGM entries cleanly without touching your personal skills directory; re-enabling restores them.
