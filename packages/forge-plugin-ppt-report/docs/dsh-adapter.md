# 通用 PPT 汇报技能 DSH 适配手册

本包以固定 provider id `ppt-report` 向 DSH `skills` 服务只读提供构建时注入的原版 `.skill` 技能。技能条目的名称、描述与版本来自注入的 `SKILL.md` 与 `VERSION`；本手册与 provider 在正文前插入的「DSH 运行提示」只说明运行环境映射，不改写技能内容。

## 1. 入口与调用策略

| 能力 | 用户调用 | 模型自动加载 | 说明 |
|---|---|---|---|
| 构建注入的技能 | 是 | 是 | 用户说「做 PPT」「汇报材料」「把文档转成 PPT」等自然语言即可进入；也可按技能列表中的条目名称显式调用 |

- provider id 固定为 `ppt-report`；技能条目的名称、描述与版本取自构建注入的 `SKILL.md` 与 `VERSION`。
- rank 为 `600`；项目技能与用户个人技能中的同名条目优先覆盖本预置版本。
- 停用扩展后 provider 撤销，技能目录不再出现该条目，用户自己的技能目录不受影响。

## 2. 运行环境映射

执行技能脚本时遵循以下映射：

1. **解释器**：先调用 `load_workspace_dependencies` 取得小原 Work 内置 Python 路径（为 `null` 时再用系统 `python3`）。不要创建 `.venv`、不要运行 `pip install -r requirements.txt`，也不要联网补齐依赖。
2. **依赖已随包就绪**：内置 Python 已带 `python-pptx`、`lxml`、`Pillow`；构建时会把 fontTools 4.66.1 的最小 MIT 运行子集注入技能的 `scripts/fontTools/`。直接以 `python scripts/render_deck.py ...` 从技能根目录运行时，Python 会把 `scripts/` 放到 `sys.path[0]`，`import fontTools` 即命中随包子集，无需设置 `PYTHONPATH`。
3. **相对路径**：技能正文中的 `references/...`、`scripts/...`、`assets/...`、`tests/fixtures/...` 一律相对 `<skill_resources>` 给出的本技能 Base directory 解析；执行脚本前先切到该目录，或给脚本使用绝对路径。
4. **输入与输出位置**：用户材料、生成的 JSON、`.pptx` 与 `_制作记录/` 放在用户工作目录；不要把输出写入技能目录（它属于应用安装位置）。
5. **首次选择**：技能要求只问一次。环境提供 `ask_user_question` 时用它做「按推荐做 / 自己定」单选；没有该工具时按技能正文发同一条纯文本消息。不要为配色、字体、版式追加问题。
6. **可选工具**：LibreOffice、PyMuPDF、`pdftotext` 仅为可选的看图或 PDF 读取手段。存在则按技能步骤使用；不存在就跳过相应检查，并如实告诉用户没有做该项核验，不要因此阻断交付。
7. **字体**：脚本按技能要求使用微软雅黑。缺少字体时按脚本报错如实反馈，不要用其他字体静默替代。

命令示例（`<base>` 为技能 Base directory，`<py>` 为 `load_workspace_dependencies` 返回的 Python）：

```sh
cd "<base>"
"<py>" scripts/render_deck.py "<工作目录>/deck.json" --output "<工作目录>/汇报.pptx" --source "<工作目录>/原材料.docx"
```

## 3. 随包快照说明

- 原版 `.skill` 归档存放在专用私有 GitHub 仓库的 Release Asset 中，不进入本仓库源码、Git 历史或运行时配置。员工包构建时按发布配置文档的 `common.build.pptReportRepository`、`common.build.pptReportAssetId`、`common.build.pptReportSha256`、`common.build.pptReportVersion` 与 `common.build.secrets.pptReportReadToken`，先匿名确认资产不可公开访问，再携带构建期只读令牌下载、核对 SHA-256 与版本并注入插件归档。
- 归档里的原版文件逐字节注入，技能名称、正文、版式规则、相对路径与品牌素材均不混淆、不脱敏、不改写。上游归档摘要、随包摘要与适配项记录在包根 `source.json`。
- 仅做一项增量构建适配：为使桌面内置 Python 在无全局 fontTools 时离线渲染，额外注入 `scripts/fontTools/` 最小 MIT 运行子集（源码位于仓库 `third_party/fontTools/`，不随插件壳发布），不改动任何原版文件。`tests/fixtures/` 作为原版运行时数据原位保留；随包校验器只对 `@heluo/forge-plugin-ppt-report` 的 `upstream/tests/fixtures/` 放行。
- 运行时只读取注入后的只读文件，不联网、不读取密钥、不修改用户技能目录。
