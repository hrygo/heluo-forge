# EGM 评审与设计技能集

随小原 Work 开箱提供完整 Elephant-Goldfish Model（EGM）工作流技能与配套规则，无需命令行或手工安装，在独立上下文中完成构思、起草、对抗评审与收敛。

## 主要功能

- **显式 `/egm` 路由与轻量默认流程**：发送 `/egm`；若未指定流程、未给 action argument、也没有活动工作流，默认使用 `egm-lite`。需要其他流程时显式点名，例如 `/egm draft`、`/egm review` 或 `/egm-review`。
- **8 项专项技能入口**：支持显式输入 `/egm-brainstorm`、`/egm-draft`、`/egm-review`、`/egm-resolve`、`/egm-review-loop`、`/egm-lite`、`/egm-bootstrap` 与 `/egm-drift-report`。
- **开箱完整资源与独立评审**：随包携带评审角色、文档标准与执行规则，评审过程通过独立子智能体与单选确认交互完成；项目或个人同名技能仍优先覆盖。
- **仅用户显式调用**：9 项技能都需要斜杠指令显式调用，与上游 EGM 策略一致；它们不会自动进入模型技能目录，自然语言也不会自行路由进来。

## 使用方式

1. 发送 `/egm` 开始；没有指定流程时默认走轻量的 `egm-lite`。
2. 可用 action argument 指定流程（如 `/egm review`、`/egm draft`），或直接使用专项技能如 `/egm-review`、`/egm-lite`，也可继续正在进行的流程。
3. 停用本扩展后 9 项 EGM 技能会一并从目录移除，重新启用即可恢复，不会修改个人技能目录。
