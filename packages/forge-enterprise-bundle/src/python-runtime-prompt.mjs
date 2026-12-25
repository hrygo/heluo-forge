/**
 * Register a system prompt section directing the model to use the bundled
 * Python returned by `load_workspace_dependencies` when `DSH_PRIMARY_RUNTIME`
 * (or its non-`DSH_*` alias `HELUO_PRIMARY_RUNTIME`) is provided by the
 * desktop shell.
 *
 * This generalizes the guidance that upstream `@deepseek-ai/dsh-skill-office`
 * attaches only to Office skills, without overriding an explicit user /
 * project Python environment.
 */
export const PYTHON_RUNTIME_PROMPT_SECTION = 'heluo-python-runtime';
export const PYTHON_RUNTIME_PROMPT_ORDER = 640;
export const PYTHON_RUNTIME_PROMPT_TEXT = [
  '运行 Python 脚本时，若用户、项目 `AGENTS.md` 或当前激活的虚拟环境（如 `.venv` / conda）已明确指定 Python 环境，优先遵守该环境。',
  '否则，当需要执行 Python 脚本，或直接执行 `python3` / `python` 提示未安装、命中系统占位桩（如 WindowsApps 或未配置 Xcode Command Line Tools 的 `/usr/bin/python3`）、或缺少常用数据处理与文档库（如 `numpy`、`pandas`、`python-docx`、`python-pptx`、`openpyxl`、`Pillow`、`pypdf`、`lxml`）时，先调用 `load_workspace_dependencies` 工具，并使用其返回的 `python` 绝对路径执行脚本。',
  '不要为了执行默认脚本而擅自搜索系统 Python 或向全局环境安装包；仅在内置解释器确实缺少所需依赖时再向用户说明。',
].join('\n');

export function schedulePythonRuntimePrompt(ctx, env = process.env) {
  const primaryRuntime = [env?.DSH_PRIMARY_RUNTIME, env?.HELUO_PRIMARY_RUNTIME]
    .some((value) => typeof value === 'string' && value.trim() !== '');
  if (!primaryRuntime || typeof ctx?.inject !== 'function') return;
  ctx.inject(['systemPrompt'], (scope) => {
    if (typeof scope?.systemPrompt?.section !== 'function') return;
    const dispose = scope.systemPrompt.section({
      name: PYTHON_RUNTIME_PROMPT_SECTION,
      order: PYTHON_RUNTIME_PROMPT_ORDER,
      text: PYTHON_RUNTIME_PROMPT_TEXT,
    });
    if (typeof dispose === 'function' && typeof scope.effect === 'function') {
      scope.effect(() => dispose);
    }
  });
}
