# XiaoYuan Work Context Menu

Right-click a file or folder in your system file manager to open a new XiaoYuan Work conversation that references it—no need to add a workspace and type the `@` reference by hand.

## Key Features

- **Right-click a file to reference it in a new conversation**: Choose "小原 Work 打开并对话" from the file manager context menu. For a file inside a registered workspace, the new conversation's input gets `@relative-path`; for a file outside every workspace, it gets `@absolute-path` with no confirmation dialog. Multiple selected files in Windows File Explorer are merged into one conversation.
- **Right-click a folder to chat in that directory**: Choose "小原 Work 作为工作区打开" (on Windows, also available by right-clicking blank space inside the folder). A folder that is not registered yet becomes a workspace and opens a clean new conversation without prefilling an `@` reference; an exact workspace root opens directly without an `@` reference. A subfolder inside a registered workspace opens a choice dialog: reuse the existing workspace (prefilling `@relative-dir/`), add it as a separate workspace, or cancel.
- **Draft only, never auto-sent**: The action leaves only the reference text in the input box; you review it and send when ready.

## How to Use

1. If XiaoYuan Work is running, the action runs in the current window; otherwise XiaoYuan Work starts automatically and performs it once the workspace view is ready.
2. Right-click a file or folder in Windows File Explorer, macOS Finder, or a Linux file manager (UOS or Kylin) and choose the matching menu item: "小原 Work 打开并对话" for files or "小原 Work 作为工作区打开" for folders.
3. When a right-clicked folder sits inside a registered workspace, pick how to continue in the dialog, or press Esc to cancel.
4. Review the reference in the new conversation's input, add your question if needed, then send.
