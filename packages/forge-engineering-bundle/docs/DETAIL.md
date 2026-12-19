# Engineering Suite

An optional suite for the XiaoYuan Work desktop app that brings together DevOps changes, Gitee repositories, and issue delivery. Install and enable the exact matching Enterprise Foundation base in the same profile first. It includes enterprise sign-in; no separate IAM installation is needed.

## Features

- **Engineering settings** (`Settings → Enterprise Engineering`): View DevOps and Gitee connection status and configure options in one place.
- **DevOps & Gitee Collaboration**: Query changes, repositories, issues, and PRs, and assist with reviews and controlled commits.
- **Issue Delivery Skill** (`enterprise-issue-delivery`): Guide single-issue verification and delivery checks in chat.
- **Intranet Browser Automation Skill** (`enterprise-browser-automation`): On Windows, macOS, or Linux, follow the matching platform preset to check the configured enterprise npm registry, guide a pinned `playwright-core` install, and run browser-level automation with the system Edge/Chrome; it does not replace CUA or change its platform gate.

## Usage

1. With the matching base active, open **Settings → Plugins** and enable Enterprise Engineering Suite.
2. Open **Settings → Enterprise Engineering** to check DevOps and Gitee readiness.
3. To list your DOP changes, sign in under **Settings → Enterprise account** first. A local CLI login or service token can authenticate to the downstream service, but cannot replace the employee session. Where authorized, save an encrypted token in the tool panel without changing your CLI configuration.
