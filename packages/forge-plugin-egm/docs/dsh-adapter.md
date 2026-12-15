# EGM in DSH Adapter Guide

This extension bundles upstream [google/elephant-goldfish-model](https://github.com/google/elephant-goldfish-model) (Apache-2.0) verbatim inside its `upstream/` directory. It is packaged by Heluo Forge for DeepSeek Harness (DSH) and does not imply Google endorsement.

## 1. Entry Points and Invocation Policy

| Skill | User `/...` | Model Auto-Load | Role |
|---|---|---|---|
| `egm` | Yes | Yes | Primary router (natural language or `/egm`) |
| `egm-brainstorm` | Yes | No | Interactive ideation and RFC framing |
| `egm-draft` | Yes | No | Guided design document drafting |
| `egm-review` | Yes | No | Five-stage Goldfish design review |
| `egm-resolve` | Yes | No | Triage and resolve review findings |
| `egm-review-loop` | Yes | No | Automated multi-agent review loop |
| `egm-lite` | Yes | No | Lightweight spec, checklist, and diff workflow |
| `egm-bootstrap` | Yes | No | Directory `README.md` documentation bootstrap |
| `egm-drift-report` | Yes | No | Code-vs-documentation drift audit |

- The router is model-invocable (`modelInvocable: true`), so a natural-language request can load EGM through the `skill` tool. It is the sole automatic entry. The eight specialists are user-invocable only (`modelInvocable: false`), matching upstream `disable-model-invocation: true`, and are invoked explicitly as `/egm-*`.
- Project skills (`.dsh/skills`, `.agents/skills`) and personal user skills (`~/.dsh/skills`, `~/.agents/skills`) rank ahead of this bundled provider (`rank: 600`) and override same-named entries.

## 2. XiaoYuan Work Default Workflow

When the user asks for EGM naturally or invokes `/egm` without naming a specialist, without an explicit action argument, and with no EGM workflow active, the runtime adapter notice directs the model to use `egm-lite`: read `../egm-lite/SKILL.md` relative to this skill's base directory and follow that workflow. An explicitly named workflow, an active workflow's next trigger, or an action argument takes precedence; task size alone does not select a heavier route. The upstream router body remains verbatim, and the router-scoped notice is injected only for `/egm`.

## 3. DSH Runtime Mapping

When executing any bundled EGM skill on DSH:

1. **Ignore non-DSH harness branches**: Skip Codex, ChatGPT, and Claude Code preflight instructions (such as `../../docs/codex.md` or `${CLAUDE_PLUGIN_ROOT}/docs/claude.md`).
2. **Relative resource resolution**: Resolve `../../resources/...`, `../../agents/...`, and `../../docs/...` against the skill's `Base directory for this skill:` printed in `<skill_resources>`. All referenced files are local inside the extension's `upstream/` snapshot.
3. **Fresh-context Goldfish reviews**: Spawn reviewers with DSH's fresh-context `subagent` tool (do not use `subagent_fork` or shared-context shortcuts). Pass each reviewer the resolved absolute paths to its `agents/<persona>.md` and `resources/document_standards/<standard>.md`. If `egm-synthesizer` / `egm-bootstrap-orchestrator` cannot spawn nested subagents, dispatch reviewers directly in parallel from the primary agent.
4. **Question gates**: Use DSH's `ask_user_question` tool for single-select approval gates (`multi_select: false`), asking exactly one question per turn with non-empty visible chat text beforehand, and keep that `ask_user_question` call as the only tool call in the turn. Ask open-ended lists or file paths in plain chat.
5. **Line-count helper**: When locating line ranges in large files, use `awk 'END{print NR}' <file>`.
6. **Artifacts and stages**: Follow the stage order, review invariants, and artifact-first rules in `../../resources/execution_instructions.md`. Write large reports and drafts to the workspace or configured artifact directory and share clickable file paths.
