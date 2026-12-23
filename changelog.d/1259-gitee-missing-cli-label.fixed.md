修复 Gitee 工具未检测到 `gh` 时高级设置「命令行入口」行误报「已自动找到 gh」的问题：仅在 `origin === 'default'` 且 `spawnable === true` 时显示已自动找到，否则显示「未找到 gh」（#1259）。
