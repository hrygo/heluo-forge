# DOP Workbench

Connect to the enterprise DOP delivery workbench in DeepSeek Harness to view cross-platform to-dos, track progress across requirements, releases, and projects, and collaborate through the full R&D lifecycle right in chat.

## Key Capabilities

- **To-Do Aggregation & Progress Boards**: Aggregates 7 to-do channels together with Requirement, Implementation, and Project progress boards, with direct links back to DOP pages.
- **Full-Lifecycle R&D Delivery**: Covers requirements, projects, development, testing, and efficiency domains. Phase 1 highlights one-sentence requirement drafting, RMP outline & section inspection, and guided user-story splitting into the unsent chat draft box.
- **Unified Enterprise IAM & Quick Intranet Switching**: Authenticates automatically via Enterprise Account (IAM) with zero separate tokens. Switch to your intranet DOP endpoint via private-bundle defaults, shared `FORGE_DEVOPS_DOP_ENDPOINT` (and `FORGE_DEVOPS_TIMEOUT_MS`), or the Connection Settings panel below. When the employee package detected the office or development network at install time, a workbench with no configured address uses the DOP entry of the current network.

## Usage

1. Click **DOP Workbench** in the top-left sidebar to open the right-hand tab.
2. Set `FORGE_DEVOPS_DOP_ENDPOINT` or enter your DOP base URL under Connection Settings and click Save. With an enterprise employee package whose installer already detected the current network, no configuration is needed; if the workbench still reports a missing address, ask your administrator to rerun the installer.
3. Ensure you are signed in under Settings → Enterprise Account (IAM).
