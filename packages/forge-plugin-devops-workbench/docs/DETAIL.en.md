# DOP Workbench

Open the enterprise DOP delivery workbench in the right sidebar to track cross-platform to-dos and progress boards, draft business requirement documents in a 4-step WYSIWYG workspace, run batch OA approval, and split user stories into DOP.

## Features

- **To-Do Aggregation & Progress Boards**: Consolidates 7 to-do channels alongside Requirement, Implementation, and Project progress boards; filter by team or role view and open valid stages or work items directly on the platform.
- **4-Step Requirement Docgen & Unified Rich Canvas**: Draft business requirements through 4 guided steps (Topic → Analysis → Outline → Draft) with RDP documents, DOP requirements, and local attachments (`.docx`/`.doc`/`.pdf`/`.md`/wireframes). Edit inline text, tables, scaled pasted images, 60-step Undo/Redo, and WYSIWYG 2-char Chinese indentation in one continuous canvas, then export faithful `.docx`, save to RDP, or trigger single/batch OA approval.
- **4-Step Story Splitting**: Launch a dedicated session directly from My Requirements to split stories (merging unlinked requirement items, drafting three-part acceptance criteria with inline images, confirming schedules/teams/owners, and saving in batch to DOP).
- **Six-Domain Lifecycle Roadmap**: Designed across requirements, projects, development, testing, delivery (CI/CD), and insights. The workbench currently displays four tabs—Requirements, Development, Delivery, and Insights (customizable under Customize)—delivering Overview boards, full Requirements workflows (including 14 workbench tools), and the Development tab (role-filtered story-to-change parent-child cards, on-demand change loading, direct platform links, and one-click "Start Dev" reusing the shared DevOps change prompt pipeline), with remaining domains rolling out progressively.
- **Unified Enterprise IAM & Intranet Switching**: Authenticates automatically via Enterprise Account (IAM) without static tokens. Supports enterprise defaults, install-time network-zone detection, and live endpoint switching under Connection Settings.

## Usage

1. Click **DOP Workbench** in the top-left sidebar to open the panel on the right; new conversations keep the workbench open automatically.
2. If a service address is required, set `FORGE_DEVOPS_DOP_ENDPOINT` or save your DOP URL under Connection Settings (automatically pre-filled when the enterprise installer detected your network zone).
3. Sign in under Settings → Enterprise Account (IAM) if prompted. Platform queries stay read-only, and generated prompts are placed into the draft box without auto-sending.
