/**
 * @heluo/forge-plugin-devops — Web 配置页（settings.section「企业 DevOps」）。
 *
 * 定位：页面即状态，不是表单。装配期自动发现的结果经同源 `/api/forge-devops/cli`
 * 读到本页；用户常态下「只读不填」，只有未命中或被显式覆盖时才进编辑态。
 *
 * 数据通道（见 TECHNICAL §3.1 / §4）：
 *   GET  /api/forge-devops/cli            读装配期快照（CliSnapshot，含路径）
 *   GET  /api/forge-devops/cli?refresh=1  重新做一次有界发现（唯一会重扫的动作）
 *   POST /api/forge-devops/cli            保存，头 `x-forge-devops-request: 1`，
 *                                         体 `{ revision, fields }`，null = 清除该键
 *
 * 三条不许越过的线：
 *   1. 路径只出现在输入框的值与 title 上；不进 URL、不进 data-*、不拼进请求（AC-10）。
 *   2. 只把文本交给 React 渲染（不注入原始 HTML），不写调试输出（静态用例守）。
 *   3. 校验规则与环境变量层共用同一份语义（src/cli-config.mjs）；本页只做格式校验，
 *      存在性/可直接执行由服务端在保存时判定（422 逐字段返回）。
 */
window.__ModuleLoader__.load({
  id: '@heluo/forge-plugin-devops',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /* ------------------------------------------------------------------ *
     * 契约常量（与 src/cli-config.mjs / src/http.mjs 逐字对齐）           *
     * ------------------------------------------------------------------ */

    /** i18n 命名空间（与 src/index.mjs 的 locale 注册同名）。 */
    const NS = 'devops';
    /** 同源配置端点（前缀 CLI_API_PREFIX 下的 `/cli`）。 */
    const CLI_ENDPOINT = '/api/forge-devops/cli';
    /**
     * 启动自检端点（r18）：与 `/cli` 分开——保存只改配置，自检会**启动一个子进程**，
     * 两条 POST 必须能用不同的门禁约束（GET 永不触发执行，见宿主 `toNodeRoute`）。
     */
    const SELFCHECK_ENDPOINT = `${CLI_ENDPOINT}/selfcheck`;
    /** 企业账号统一托管的扩展凭据同源端点。 */
    const IAM_EXT_CREDENTIALS_ENDPOINT = '/api/forge-iam/ext-credentials';
    const IAM_EXT_CREDENTIAL_ENDPOINT = `${IAM_EXT_CREDENTIALS_ENDPOINT}/devops`;
    const IAM_MUTATION_HEADERS = { 'x-forge-iam-request': '1', 'content-type': 'application/json', accept: 'application/json' };
    const IAM_READ_HEADERS = { accept: 'application/json' };
    /** 写操作的 CSRF 风格预检头，缺头服务端回 400。 */
    const REQUEST_HEADERS = { 'x-forge-devops-request': '1', 'content-type': 'application/json' };
    /** 读也带预检头：契约只对 POST 要求，带上对 GET 无害且免掉两次形态假设。 */
    const READ_HEADERS = { accept: 'application/json', 'x-forge-devops-request': '1' };
    /** 样式标签去重键（重复挂载不产生第二个 style）。 */
    const CSS_TAG_ID = '@heluo/forge-plugin-devops/client.css';

    /** r19 变更选择器：只读清单端点（与宿主 `/api/forge-devops/changes` 逐字一致）。 */
    const CHANGES_ENDPOINT = '/api/forge-devops/changes';
    /** 新会话工具栏行的选项区：条目的 `order` 决定它排在官方「基于 main / 新建工作树」之前还是之后。 */
    const PICKER_SLOT = 'conversation.hero.options';
    const PICKER_ID = 'devops.change-picker';
    /**
     * 宿主工作区/模式选择器同款箭头路径（`viewBox 0 0 16 16`、描边 1、`currentColor`）。
     * 不复刻 `▾` 文字符号：同一行里两个官方选择器都是矢量 chevron，混排会显得字形不一致。
     */
    const PICKER_CHEVRON_PATH = 'M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6';
    /** 与宿主 `.heroWorkspaceRow` 的工具栏行 gap 一致：贴到模式选择器右侧时留同样 2px。 */
    const PICKER_ROW_GAP = 2;
    /** 条目数超过该阈值时才展示本地关键词筛选框（<= 6 保持简洁，不增加视觉噪声）。 */
    const PICKER_FILTER_THRESHOLD = 6;
    /** 变更选择器浮层尺寸与视口防裁切边界常量（Portal 定位计算与样式共用）。 */
    const PICKER_PANEL_WIDTH = 320;
    const PICKER_PANEL_MIN_WIDTH = 220;
    const PICKER_PANEL_MAX_HEIGHT = 320;
    const PICKER_PANEL_MIN_HEIGHT = 160;
    const PICKER_PANEL_OFFSET = 8;
    const PICKER_PANEL_VIEWPORT_MARGIN = 8;
    const PICKER_PANEL_Z_INDEX = 9999;
    const PICKER_LISTBOX_ID = 'fdv-picker-listbox';
    /**
     * 提示词模板：产品口径**逐字固定**（用例逐字比对），只把 `{code}` 换成变更号。
     * 换号用 `split/join`：变更平台里的字符可能包含 `$&`、`$1`，交给 `replace` 会被当成替换模式。
     */
    /** 提示词模板占位符：与宿主 `prompt-template.mjs` 同一字面量。 */
    const PROMPT_PLACEHOLDER = '{code}';
    /** 同源模板端点（读取 / 保存）。 */
    const PROMPT_ENDPOINT = '/api/forge-devops/prompt';
    /** 模板长度上界：与宿主 `prompt-template.mjs` 的 `PROMPT_MAX_LENGTH` 同值。 */
    const PROMPT_MAX_LENGTH = 4000;
    /**
     * 默认模板（r20）：与 `src/prompt-template.mjs` 的 `DEFAULT_PROMPT_TEMPLATE` **逐字一致**。
     * 浏览器侧不能 import 包内源码（P1 装载形态），因此这里保留一份同字面量常量，
     * 由 `test/prompt-template.test.mjs` 静态比对；服务端读到配置值时以下发值为准。
     */
    const DEFAULT_PROMPT_TEMPLATE = [
      '变更 {code}：先做只读核查，用 forge_devops_change_context 读取变更详情，并用 forge_gitee_issue_read 在当前仓库检索关联 Issue、唯一仓库与需求版本（标明平台修订号或内容版本）；',
      '平台无结构化关联时，在当前仓库用 search={code} 依次只读检索 state=created 与 state=processing 的存量 Issue，合并去重并按标题核对 {code} 及逐条查详情：恰好命中 1 条直接复用开干（标明「标题匹配，非平台结构化关联」）；全量命中 0 条直接新建 Issue（标题含 {code}，正文含需求摘要、验收标准、影响范围）并回读需求版本；仅在命中多条、清单未查全、仓库冲突、权限失败、缺验收标准或需求版本不可核对时停止（0 次企业写入，0 次启动 Teamflow），列出具体缺口、询问我怎么处理并给出推荐，不要编造。',
      '',
      '1) 核实就绪后，用 issue-delivery 处理该 Issue：先 git status --short 查工作区，脏则问我；',
      '   分别传递「需求版本」与「代码版本」（后者由 forge_gitee_delivery_snapshot 给出，服务于测试与验收），按既有规则交接原生 Teamflow，只改变更范围内代码，补齐测试并跑 pnpm check。',
      '2) 待本地验证与独立审查就绪后，如需建 PR 关联该 Issue：标题含 {code}，描述附交付报告（改动概览/需求版本与代码版本/验证命令与结果/未验证项/回滚方式）。',
      '约束：提交说明不以 # 开头；不伪造验证结果。',
    ].join('\n');

    /** 四个配置键（与服务端 CLI_FIELDS 同名同序；页面只用到其中两个，契约仍是四个）。 */
    const CLI_FIELDS = ['dopBin', 'dopEndpoint', 'sourceType', 'timeoutMs'];
    /** 需要「发现」的可执行文件字段：只读展示 + 候选展开 + 手动指定。 */
    const ENTRY_FIELDS = ['dopBin'];
    /**
     * 页面可编辑面（两键）：渲染、页面校验、dirty、POST body 与 422 聚焦都只走这张表。
     * 隐藏两键（dopEndpoint / sourceType）**不进 DOM、不进 staged、不发送**——
     * 「保存时逐字保留」由服务端 `buildCliPatch` 的补丁合并兜底：页面不持有自己无法校验的状态，
     * 服务端也不必因为页面收敛而收窄校验。
     */
    const PAGE_FIELDS = ['dopBin', 'timeoutMs'];
    /** 入口字段 → 工具名：**只用于 i18n 插值 `{tool}`**，不参与解析 / 校验 / 请求（与服务端 TOOL_BY_FIELD 不互用）。 */
    const TOOL_OF_FIELD = Object.freeze({ dopBin: 'dop' });
    /**
     * 与服务端同源的字段规则（服务端另有存在性/可执行判定，且对四个键一律不放松）。
     * 逐字段的取值边界都要与 `src/runtime-config.mjs` 的规则等值：浏览器半不能 import 服务端模块，
     * 等值关系由 `test/client-rule-parity.test.mjs` 的跨面矩阵用例守着（改任何一侧先红在那里）。
     * 隐藏两键没有页面规则——"页面收窄、服务端不放宽"正由该矩阵断言。
     *
     * 入口字段只剩这条长度上界（与服务端 `MAX_PATH_LENGTH` 等值，挡住误粘整段日志）。
     * r8 起页面**不再**判后缀：`.cmd`/`.bat`/`.ps1`/无后缀 shim 都允许暂存与提交，
     * 形态与可执行性的唯一真源是服务端的 `src/entry-form.mjs`；浏览器半复制第二份，
     * 只会让「能保存」和「能起起来」两套口径再次分叉（失败时由服务端 422 / 运行期提示说明）。
     */
    const MAX_PATH_LENGTH = 4096;
    const TIMEOUT_MIN = 1000;
    const TIMEOUT_MAX = 600000;

    /* ------------------------------------------------------------------ *
     * r15「企业研发」汇总面（AC-2 / AC-3 / AC-10）                        *
     * ------------------------------------------------------------------ */

    /** 请求截止：以后端配置的 CLI 预算为准，加少量开销并限幅（#406）。 */
    const REQUEST_DEADLINE_MARGIN_MS = 3000;
    const REQUEST_DEADLINE_MIN_MS = 5000;
    const REQUEST_DEADLINE_MAX_MS = 120000;
    const DEFAULT_CLI_BUDGET_MS = 20000;

    function requestDeadlineOf(snapshot) {
      const raw = Number(snapshot?.entries?.timeoutMs?.value);
      const budget = Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_CLI_BUDGET_MS;
      return Math.min(Math.max(budget + REQUEST_DEADLINE_MARGIN_MS, REQUEST_DEADLINE_MIN_MS), REQUEST_DEADLINE_MAX_MS);
    }

    /** 带截止时间与可取消的 fetch：把「超时 / 卸载取消 / 其它失败」变成三种可区分结果。 */
    async function fetchWithDeadline(url, init, { deadlineMs, signal = null }) {
      if (typeof AbortController !== 'function') return { kind: 'error', cause: null };
      const controller = new AbortController();
      // 外部（组件卸载）取消要能中止本次请求，同时保留本次自己的截止计时。
      const onOuterAbort = () => controller.abort('unmount');
      if (signal !== null) {
        if (signal.aborted) controller.abort('unmount');
        else signal.addEventListener('abort', onOuterAbort);
      }
      const timer = setTimeout(() => controller.abort('deadline'), Math.max(1, deadlineMs));
      try {
        const response = await fetch(url, { ...init, signal: controller.signal });
        return { kind: 'ok', response };
      } catch (error) {
        if (controller.signal.aborted) {
          return { kind: controller.signal.reason === 'unmount' ? 'aborted' : 'timeout' };
        }
        return { kind: 'error', cause: error };
      } finally {
        clearTimeout(timer);
        if (signal !== null) signal.removeEventListener('abort', onOuterAbort);
      }
    }

    /** 汇总面读的三个同源端点：一个失败只影响自己那一行（AC-2 的四组反例）。 */
    const READINESS_ENDPOINTS = Object.freeze({
      iam: '/api/forge-iam/view',
      devops: CLI_ENDPOINT,
      gitee: '/api/forge-gitee/config',
    });
    /**
     * 状态词表（r16 契约的唯一一份）：身份七态（含"退出未确认"）、配置三态、Key 三态、
     * 检查六态都从这里取词，页面任何位置都不许再写字面量"已登录/未配置/通过"。词表键 = `readiness.state.*`。
     */
    const READINESS_STATES = Object.freeze({
      signedIn: 'signedIn',
      signedOut: 'signedOut',
      signedOutUnknown: 'signedOutUnknown',
      authenticating: 'authenticating',
      expired: 'expired',
      unreachable: 'unreachable',
      timeout: 'timeout',
      unknown: 'unknown',
      missing: 'missing',
      unconfigured: 'unconfigured',
      configured: 'configured',
      keyUnverified: 'keyUnverified',
      keyVerified: 'keyVerified',
      unchecked: 'unchecked',
      checking: 'checking',
      pass: 'pass',
      fail: 'fail',
      stale: 'stale',
    });
    /**
     * 身份端点 `state` → 状态词。**未列出的一律"退出未确认"**：既不是"已登录"，也不许画成
     * "未登录"——把"不知道"画成"没登录"会诱导用户重复登录，正是 AC-3 的反面目标。
     * 端点整体不可用时才回落到 `sourceState`（404 = 未安装 / 0 = 不可达）。
     */
    const IAM_STATE_OF = Object.freeze({
      ready: READINESS_STATES.signedIn,
      'signed-out': READINESS_STATES.signedOut,
      unconfigured: READINESS_STATES.signedOut,
      authenticating: READINESS_STATES.authenticating,
      expired: READINESS_STATES.expired,
      unreachable: READINESS_STATES.unreachable,
      error: READINESS_STATES.signedOutUnknown,
    });
    /** 身份导航：分区 id 与宿主可能提供的两个切换方法（只做能力探测，不猜路由）。 */
    const SECTION_FORGE_IAM = 'forge-iam';
    const NAV_METHODS = Object.freeze(['openSection', 'selectSection']);
    /** 四层证据与三态/依据：与服务端 `src/readiness.mjs` 逐字一致（`tests/ui-contract` 守）。 */
    const EVIDENCE_LAYERS = Object.freeze(['file', 'executable', 'target', 'readonly']);
    const EVIDENCE_STATES = Object.freeze({ pass: 'pass', fail: 'fail', notRun: 'not-run' });
    const EVIDENCE_BASIS_OF = Object.freeze({
      'filesystem-stat': 'filesystemStat',
      'config-shape': 'configShape',
      'policy-admission': 'policyAdmission',
    });
    const EVIDENCE_REASONS = Object.freeze([
      'no-dop-bin',
      'path-resolution-required',
      'file-not-found',
      'is-directory',
      'not-executable',
      'source-type-unknown',
      'policy-unavailable',
      'policy-denied',
      'confirmation-required',
      'no-evidence',
    ]);
    const READINESS_SOURCE_TYPES = Object.freeze(['local-diagnostic', 'fixture', 'enterprise-evidence', 'unknown']);
    /** 检查子原因（AC-10）：只认这四个码，其它一律"未知"。 */
    const CHECK_REASON_OF = Object.freeze({
      NO_CLI: 'noCli',
      ENTRY_NOT_EXECUTABLE: 'notExecutable',
      ENDPOINT_UNREACHABLE: 'unreachable',
      POLICY_DENIED: 'policyDenied',
    });
    /**
     * 汇总面固定两条行（DESIGN §3）：每行是若干成员的聚合，成员只在详情里出现。
     * 行的顺序、标签与 `data-group` 一起构成对外契约，渲染与断言共用这张表。
     */
    const READINESS_GROUPS = Object.freeze(['identity', 'tools']);
    const READINESS_GROUP_MEMBERS = Object.freeze({
      identity: Object.freeze(['identity', 'key']),
      tools: Object.freeze(['device', 'devops', 'gitee']),
    });

    /* ------------------------------------------------------------------ *
     * 度量常量（DESIGN §5.2 与 §0.6；组件内部不再出现裸数字）             *
     * ------------------------------------------------------------------ */

    const METRICS = {
      maxWidth: 720,
      pageTitleSize: 18,
      pageTitleLine: 26,
      titleSize: 15,
      titleLine: 22,
      titleWeight: 600,
      avatarSize: 34,
      cardPadY: 14,
      cardPadX: 16,
      cardGap: 12,
      subCardPadY: 10,
      subCardPadX: 12,
      introSize: 12,
      introLine: 18,
      introGap: 2,
      statusHeight: 34,
      statusGap: 8,
      statusPadX: 12,
      dotSize: 6,
      groupLine: 20,
      groupGapTop: 10,
      groupGapBottom: 6,
      labelSize: 13,
      labelWeight: 500,
      labelLine: 20,
      layerLabelWidth: 88,
      headGap: 6,
      inputHeight: 34,
      inputGap: 6,
      hintSize: 12,
      hintLine: 18,
      fieldPadY: 12,
      scalarInputWidth: 220,
      footerGapTop: 14,
      buttonHeight: 32,
      compactButtonHeight: 26,
      noticePadY: 10,
      noticePadX: 12,
      separator: 0.5,
      tagHeight: 20,
      tagSize: 11,
      tagLine: 16,
      codeSize: 12,
      candidatePadY: 6,
      skeletonRow: 108,
      ease: 'var(--ds-ease-in-out)',
      fast: 100,
      swap: 160,
      breathe: 1200,
      radiusXs: 'var(--dsw-radius-xs, 4px)',
      radiusSm: 'var(--dsw-radius-sm)',
      radiusMd: 'var(--dsw-radius-md)',
      radiusLg: 'var(--dsw-radius-lg)',
      radiusXl: 'var(--dsw-radius-xl)',
    };

    const CSS = `
.fdv-root{box-sizing:border-box;width:100%;max-width:${METRICS.maxWidth}px;display:flex;flex-direction:column;gap:${METRICS.cardGap}px;color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-14);container-type:inline-size}
.fdv-page-title{margin:0;font:var(--dsw-font-m-18);font-weight:${METRICS.titleWeight};line-height:${METRICS.pageTitleLine}px;color:var(--dsw-alias-label-primary)}
.fdv-surface{display:flex;flex-direction:column;gap:${METRICS.cardGap}px;padding:${METRICS.cardPadY}px ${METRICS.cardPadX}px;border-radius:${METRICS.radiusXl};background:var(--dsw-alias-settings-card-fill);border:${METRICS.separator}px solid var(--dsw-alias-settings-card-stroke);transition:border-color ${METRICS.fast}ms ${METRICS.ease}}
.fdv-surface:hover{border-color:var(--dsw-alias-border-l3)}
.fdv-card-header{display:flex;align-items:center;gap:${METRICS.cardGap}px;min-width:0}
.fdv-avatar{width:${METRICS.avatarSize}px;height:${METRICS.avatarSize}px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;flex:none;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);color:var(--dsw-alias-state-business-primary)}
.fdv-card-head-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:${METRICS.introGap}px}
.fdv-title{margin:0;font-size:${METRICS.titleSize}px;font-weight:${METRICS.titleWeight};line-height:${METRICS.titleLine}px;color:var(--dsw-alias-label-primary)}
.fdv-intro{margin:0;font-size:${METRICS.introSize}px;line-height:${METRICS.introLine}px;color:var(--dsw-alias-label-secondary)}
.fdv-status{box-sizing:border-box;display:flex;align-items:center;gap:${METRICS.statusGap}px;min-height:${METRICS.statusHeight}px;padding:${METRICS.headGap}px ${METRICS.statusPadX}px;border-radius:${METRICS.radiusMd};background:var(--dsw-alias-bg-layer-2);border:${METRICS.separator}px solid var(--dsw-alias-border-l4);font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px}
.fdv-status-ready{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 22%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 7%,transparent)}
.fdv-status-missing{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 24%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,transparent)}
.fdv-status-unavailable{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 24%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
.fdv-dot{flex:none;width:${METRICS.dotSize}px;height:${METRICS.dotSize}px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);transition:background-color ${METRICS.swap}ms ${METRICS.ease}}
.fdv-status-ready .fdv-dot{background:var(--dsw-alias-state-success-primary)}
.fdv-status-missing .fdv-dot{background:var(--dsw-alias-state-warn-primary)}
.fdv-status-unavailable .fdv-dot{background:var(--dsw-alias-state-error-primary)}
.fdv-status-text{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;color:var(--dsw-alias-label-secondary)}
.fdv-status-ready .fdv-status-text{color:var(--dsw-alias-label-primary)}
.fdv-status-missing .fdv-status-text{color:var(--dsw-alias-state-warn-primary)}
.fdv-status-unavailable .fdv-status-text{color:var(--dsw-alias-state-error-primary)}
.fdv-status-actions{flex:none;display:flex;align-items:center;gap:${METRICS.statusGap}px}
.fdv-group{display:flex;flex-direction:column;gap:${METRICS.statusGap}px;margin:0;font-size:${METRICS.hintSize}px;font-weight:${METRICS.labelWeight};line-height:${METRICS.groupLine}px;color:var(--dsw-alias-label-secondary)}
.fdv-cards{display:flex;flex-direction:column}
.fdv-card{padding:${METRICS.fieldPadY}px 0;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fdv-card-first{padding-top:0;border-top:0 none}
.fdv-head{display:flex;align-items:center;flex-wrap:wrap;row-gap:4px;gap:${METRICS.statusGap}px;min-width:0;line-height:${METRICS.labelLine}px}
.fdv-label{font-size:${METRICS.labelSize}px;font-weight:${METRICS.labelWeight};line-height:${METRICS.labelLine}px;color:var(--dsw-alias-label-primary)}
.fdv-head-actions{margin-left:auto;display:flex;align-items:center;gap:${METRICS.statusGap}px;flex:none}
.fdv-input{box-sizing:border-box;display:block;width:100%;height:${METRICS.inputHeight}px;margin-top:${METRICS.headGap}px;padding:0 10px;border:${METRICS.separator}px solid var(--dsw-alias-border-l4);border-radius:${METRICS.radiusMd};background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:${METRICS.labelSize}px;line-height:${METRICS.labelLine}px;transition:border-color ${METRICS.fast}ms ${METRICS.ease},box-shadow ${METRICS.fast}ms ${METRICS.ease}}
.fdv-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.fdv-input:focus{outline:none;border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 15%,transparent)}
.fdv-input:read-only{cursor:text;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.fdv-input[aria-invalid="true"]{border-color:var(--dsw-alias-state-error-primary)}
.fdv-input:disabled{cursor:default;color:var(--dsw-alias-label-tertiary);opacity:.55}
.fdv-foot{display:flex;align-items:center;gap:${METRICS.statusGap}px;margin-top:${METRICS.inputGap}px;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-tertiary)}
.fdv-hint{flex:0 1 auto;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;margin:0}
.fdv-foot-error .fdv-hint{color:var(--dsw-alias-state-error-primary)}
.fdv-foot-actions{margin-left:auto;display:flex;align-items:center;gap:${METRICS.statusGap}px;flex:none}
.fdv-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:${METRICS.compactButtonHeight}px;padding:0 10px;border:${METRICS.separator}px solid var(--dsw-alias-border-l3);border-radius:${METRICS.radiusMd};background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;font-family:inherit;font-size:${METRICS.hintSize}px;font-weight:${METRICS.labelWeight};line-height:1;white-space:nowrap;transition:background-color ${METRICS.fast}ms ${METRICS.ease},border-color ${METRICS.fast}ms ${METRICS.ease}}
.fdv-btn:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover);border-color:var(--dsw-alias-border-l2)}
.fdv-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.fdv-btn:disabled{cursor:default;opacity:.45}
.fdv-btn-md{height:${METRICS.buttonHeight}px;padding:0 12px;font-size:${METRICS.labelSize}px}
.fdv-link{appearance:none;margin:0;padding:0;border:0;background:none;cursor:pointer;font-family:inherit;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary);transition:color ${METRICS.fast}ms ${METRICS.ease}}
.fdv-link:hover{color:var(--dsw-alias-label-primary)}
.fdv-link:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:1px;border-radius:2px}
.fdv-link:disabled{cursor:default;opacity:.4}
.fdv-hint-toggle{display:inline-flex;align-items:center;gap:4px;max-width:100%;overflow:hidden}
.fdv-caret{display:inline-block;transition:transform ${METRICS.fast}ms ${METRICS.ease};font-size:10px;line-height:1}
.fdv-caret-open{transform:rotate(180deg)}
.fdv-candidates{display:flex;flex-direction:column;margin-top:${METRICS.inputGap}px;padding:4px 10px;border-radius:${METRICS.radiusMd};background:var(--dsw-alias-bg-layer-2);border:${METRICS.separator}px solid var(--dsw-alias-border-l4);animation:fdv-reveal ${METRICS.swap}ms ${METRICS.ease} both}
.fdv-candidate{display:flex;align-items:center;gap:${METRICS.statusGap}px;padding:${METRICS.candidatePadY}px 0;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4);font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px}
.fdv-candidate:first-child{border-top:0 none}
.fdv-candidate-path{flex:1;min-width:0;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:${METRICS.codeSize}px;color:var(--dsw-alias-label-secondary);word-break:break-all}
.fdv-candidate-tier{flex:none;color:var(--dsw-alias-label-tertiary)}
.fdv-candidate-refused{flex-direction:column;align-items:flex-start;gap:2px;color:var(--dsw-alias-label-tertiary)}
.fdv-selfcheck{display:flex;align-items:center;gap:${METRICS.statusGap}px;margin-top:${METRICS.inputGap}px;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-tertiary);flex-wrap:wrap}
.fdv-tag{display:inline-flex;align-items:center;flex:none;height:${METRICS.tagHeight}px;padding:1px 8px;border-radius:${METRICS.radiusXs};border:${METRICS.separator}px solid var(--dsw-alias-border-l4);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:${METRICS.tagSize}px;font-weight:${METRICS.labelWeight};line-height:${METRICS.tagLine}px;white-space:nowrap}
.fdv-tag-accent{color:var(--dsw-alias-state-business-primary);background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 22%,transparent)}
.fdv-tag-quiet{color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-label-secondary) 8%,transparent);border-color:transparent}
.fdv-tag-warn{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 22%,transparent)}
.fdv-tag-ok{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 22%,transparent)}
.fdv-scalar{box-sizing:border-box;padding:${METRICS.fieldPadY}px 0;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fdv-scalar-input{width:${METRICS.scalarInputWidth}px;max-width:100%;font-variant-numeric:tabular-nums}
.fdv-footer{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.headGap}px ${METRICS.statusGap}px;padding-top:${METRICS.footerGapTop}px;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fdv-note{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary)}
.fdv-note-dirty{color:var(--dsw-alias-state-warn-primary);font-weight:${METRICS.labelWeight}}
.fdv-note-error{color:var(--dsw-alias-state-error-primary)}
.fdv-note-action{margin-left:${METRICS.statusGap}px}
.fdv-primary{flex:none;box-sizing:border-box;height:${METRICS.buttonHeight}px;padding:0 16px;border:0 none;border-radius:${METRICS.radiusMd};background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);cursor:pointer;font-family:inherit;font-size:${METRICS.labelSize}px;font-weight:${METRICS.labelWeight};line-height:1;transition:background-color ${METRICS.fast}ms ${METRICS.ease},transform ${METRICS.fast}ms ${METRICS.ease},opacity ${METRICS.fast}ms ${METRICS.ease}}
.fdv-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.fdv-primary:active:not(:disabled){opacity:.9;transform:scale(.98)}
.fdv-primary:disabled{cursor:default;opacity:.45;transform:none}
.fdv-primary:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.fdv-unavailable{padding:${METRICS.noticePadY}px ${METRICS.noticePadX}px;border-radius:${METRICS.radiusMd};background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,transparent);border:${METRICS.separator}px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 22%,transparent)}
.fdv-unavailable-title{font-size:${METRICS.labelSize}px;font-weight:${METRICS.labelWeight};line-height:${METRICS.labelLine}px;color:var(--dsw-alias-label-primary)}
.fdv-unavailable-body{margin:${METRICS.headGap}px 0 0;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary)}
.fdv-unavailable-env{display:block;margin-top:4px;font-family:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Consolas,monospace);font-size:${METRICS.codeSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-primary);word-break:break-all}
.fdv-row{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.statusGap}px;padding:${METRICS.subCardPadY}px ${METRICS.subCardPadX}px;border-radius:${METRICS.radiusLg};background:var(--dsw-alias-bg-layer-2);border:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fdv-row-main{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.statusGap}px;flex:1;min-width:0}
.fdv-row-actions{flex:none;display:flex;align-items:center;gap:${METRICS.statusGap}px}
.fdv-summary-row{display:flex;align-items:center;gap:${METRICS.cardGap}px;margin:0;font-size:${METRICS.labelSize}px;line-height:${METRICS.labelLine}px;color:var(--dsw-alias-label-primary)}
.fdv-summary-text{flex:1;min-width:0;font-weight:${METRICS.titleWeight};overflow-wrap:anywhere}
.fdv-row-label{flex:none;width:104px;font-size:${METRICS.labelSize}px;font-weight:${METRICS.titleWeight};line-height:${METRICS.labelLine}px;color:var(--dsw-alias-label-primary)}
.fdv-row-state{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.headGap}px;flex:1;min-width:0;font-size:${METRICS.hintSize}px;font-weight:400;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary)}
.fdv-row-detail{min-width:0;overflow-wrap:anywhere}
.fdv-next{min-width:0;overflow-wrap:anywhere}
.fdv-details{flex-basis:100%;margin:4px 0 0;padding-top:8px;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4);font-size:${METRICS.hintSize}px;font-weight:400;line-height:${METRICS.hintLine}px}
.fdv-detail-line{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.headGap}px;min-width:0}
.fdv-detail-label{flex:none;width:${METRICS.layerLabelWidth}px;color:var(--dsw-alias-label-secondary)}
.fdv-detail-text{min-width:0;overflow-wrap:anywhere}
.fdv-details-body .fdv-details{margin:4px 0 0;padding-top:6px}
.fdv-details-body .fdv-check{margin:${METRICS.headGap}px 0 0;padding-top:8px;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fdv-summary{cursor:pointer;color:var(--dsw-alias-label-secondary);font-weight:${METRICS.labelWeight};list-style:none;user-select:none}
.fdv-summary:hover{color:var(--dsw-alias-label-primary)}
.fdv-summary::-webkit-details-marker{display:none}
.fdv-summary:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px;border-radius:${METRICS.radiusSm}}
.fdv-details-body{display:flex;flex-direction:column;gap:4px;margin-top:${METRICS.headGap}px;padding-left:${METRICS.statusPadX}px;border-left:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fdv-layer-line{display:flex;gap:${METRICS.statusGap}px}
.fdv-layer-label{flex:none;width:${METRICS.layerLabelWidth}px;color:var(--dsw-alias-label-secondary)}
.fdv-layer-value{min-width:0;overflow-wrap:anywhere}
.fdv-check{flex-basis:100%;margin:${METRICS.headGap}px 0 0;padding:${METRICS.subCardPadY}px 0 0;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fdv-check-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:${METRICS.headGap}px ${METRICS.statusPadX}px}
.fdv-check-item{display:flex;gap:${METRICS.headGap}px;min-width:0;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px}
.fdv-check-label{flex:none;color:var(--dsw-alias-label-secondary)}
.fdv-check-value{min-width:0;overflow-wrap:anywhere}
.fdv-evidence{display:flex;flex-direction:column;gap:4px;margin:${METRICS.headGap}px 0 0;padding:0;list-style:none;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px}
.fdv-evidence-row{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.headGap}px}
.fdv-evidence-layer{flex:none;width:${METRICS.layerLabelWidth}px;color:var(--dsw-alias-label-secondary)}
.fdv-evidence-reason{min-width:0;overflow-wrap:anywhere}
.fdv-evidence-basis{min-width:0;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.fdv-check-footer{display:flex;align-items:center;gap:${METRICS.statusGap}px;margin-top:${METRICS.headGap}px}
.fdv-receipt{display:flex;align-items:center;gap:${METRICS.statusGap}px;padding-top:0;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;flex:1 1 100%}
.fdv-receipt-actions{flex:none;display:flex;align-items:center;gap:${METRICS.statusGap}px;margin-left:auto}
.fdv-receipt-hint{flex:0 0 100%;margin:2px 0 0;font-size:${METRICS.tagSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));overflow-wrap:anywhere}
.fdv-disclaimer{margin:0;font-size:${METRICS.tagSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.fdv-skeleton{display:flex;flex-direction:column;gap:${METRICS.statusGap}px;margin-top:${METRICS.headGap}px}
.fdv-skeleton-group{height:${METRICS.groupLine}px;margin:0;border-radius:${METRICS.radiusSm};background:var(--dsw-alias-bg-layer-2);animation:fdv-breathe ${METRICS.breathe}ms ease-in-out infinite}
.fdv-skeleton-row{height:${METRICS.skeletonRow}px;border-radius:${METRICS.radiusMd};background:var(--dsw-alias-bg-layer-2);animation:fdv-breathe ${METRICS.breathe}ms ease-in-out infinite}
.fdv-skeleton-row + .fdv-skeleton-row{border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fdv-cred{display:flex;flex-direction:column;gap:${METRICS.headGap}px;padding:${METRICS.subCardPadY}px ${METRICS.subCardPadX}px;border-radius:${METRICS.radiusLg};background:var(--dsw-alias-bg-layer-2);border:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fdv-cred-head{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.statusGap}px}
.fdv-cred-main{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.headGap}px;flex:1;min-width:0}
.fdv-cred-title{font-size:${METRICS.labelSize}px;font-weight:${METRICS.titleWeight};line-height:${METRICS.labelLine}px;color:var(--dsw-alias-label-primary)}
.fdv-cred-status{font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.fdv-cred-actions{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.statusGap}px;flex:none}
.fdv-cred-form{display:flex;flex-direction:column;gap:${METRICS.inputGap}px;margin-top:${METRICS.headGap}px}
.fdv-cred-form-actions{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.statusGap}px;margin-top:${METRICS.headGap}px}
.fdv-cred-alert{display:flex;flex-direction:column;gap:${METRICS.headGap}px;padding:${METRICS.noticePadY}px ${METRICS.noticePadX}px;border-radius:${METRICS.radiusMd};background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,transparent);border:${METRICS.separator}px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 22%,transparent);font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-primary)}
.fdv-cred-details{margin:${METRICS.headGap}px 0 0;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px}
@keyframes fdv-breathe{0%,100%{opacity:1}50%{opacity:.55}}
@keyframes fdv-reveal{from{opacity:0;transform:translateY(-2px)}to{opacity:1;transform:none}}
@container (max-width:519px){.fdv-candidates{max-height:176px;overflow-y:auto}.fdv-row-label{flex-basis:100%}}
.fdv-picker{position:relative;display:flex;align-items:center;min-width:0}
.fdv-picker-trigger{box-sizing:border-box;display:inline-flex;align-items:center;gap:4px;height:${METRICS.compactButtonHeight}px;padding:0 8px;border:${METRICS.separator}px solid transparent;border-radius:${METRICS.radiusMd};background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font-family:inherit;font-size:${METRICS.hintSize}px;font-weight:${METRICS.labelWeight};line-height:1;white-space:nowrap;transition:background-color ${METRICS.fast}ms ${METRICS.ease},color ${METRICS.fast}ms ${METRICS.ease}}
.fdv-picker-trigger:hover,.fdv-picker-trigger[aria-expanded="true"]{background:var(--dsw-alias-button-floating-hover);color:var(--dsw-alias-label-primary)}
.fdv-picker-trigger:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.fdv-picker-trigger:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}
.fdv-picker-label{font-weight:${METRICS.titleWeight}}
.fdv-picker-chevron{flex:none;opacity:0.7}
.fdv-picker-panel{position:absolute;top:calc(100% + 8px);right:0;z-index:60;box-sizing:border-box;display:flex;flex-direction:column;width:${PICKER_PANEL_WIDTH}px;max-height:${PICKER_PANEL_MAX_HEIGHT}px;padding:6px;border-radius:${METRICS.radiusLg};background:var(--dsw-alias-bg-layer-1);border:${METRICS.separator}px solid var(--dsw-alias-border-l3);box-shadow:0 12px 32px color-mix(in srgb,var(--dsw-alias-label-primary) 18%,transparent)}
.fdv-picker-panel:focus{outline:none}
.fdv-picker-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:2px 4px 6px 8px}
.fdv-picker-head-title{font-size:${METRICS.hintSize}px;font-weight:${METRICS.labelWeight};color:var(--dsw-alias-label-primary)}
.fdv-picker-refresh{box-sizing:border-box;display:inline-flex;align-items:center;height:${METRICS.compactButtonHeight}px;padding:0 8px;border:0;border-radius:${METRICS.radiusSm};background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font-family:inherit;font-size:${METRICS.hintSize}px;line-height:1;white-space:nowrap}
.fdv-picker-refresh:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover);color:var(--dsw-alias-label-primary)}
.fdv-picker-refresh:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}
.fdv-picker-search-wrap{padding:0 4px 6px}
.fdv-picker-search{box-sizing:border-box;width:100%;height:${METRICS.compactButtonHeight}px;padding:0 8px;border:${METRICS.separator}px solid var(--dsw-alias-border-l3);border-radius:${METRICS.radiusSm};background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px}
.fdv-picker-search::placeholder{color:var(--dsw-alias-label-tertiary)}
.fdv-picker-search:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:-1px}
.fdv-picker-list{display:flex;flex-direction:column;gap:2px;min-height:0;overflow-y:auto}
.fdv-picker-item{box-sizing:border-box;display:flex;align-items:baseline;gap:8px;width:100%;padding:7px 8px;border:0;border-radius:${METRICS.radiusSm};background:transparent;color:var(--dsw-alias-label-primary);text-align:left;cursor:pointer;font-family:inherit;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px}
.fdv-picker-item:hover,.fdv-picker-item-active{background:var(--dsw-alias-button-floating-hover)}
.fdv-picker-item:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.fdv-picker-code{flex:none;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.fdv-picker-summary{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fdv-picker-empty{padding:12px 8px;color:var(--dsw-alias-label-secondary);font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px}
.fdv-picker-note{padding:6px 8px;color:var(--dsw-alias-label-secondary);font-size:${METRICS.tagSize}px;line-height:${METRICS.tagLine}px}
.fdv-picker-note-error{color:var(--dsw-alias-state-error-primary)}
.fdv-tab-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;min-width:0}
.fdv-tab-main{display:flex;align-items:center;gap:${METRICS.cardGap}px;min-width:0;flex:1 1 ${METRICS.scalarInputWidth}px}
.fdv-tab-title-row{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.fdv-tab-pill{display:inline-flex;align-items:center;padding:2px 9px;border-radius:999px;font-size:${METRICS.tagSize}px;font-weight:${METRICS.labelWeight};line-height:${METRICS.tagLine}px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);white-space:nowrap}
.fdv-tab-pill[data-tone="ok"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);color:var(--dsw-alias-state-success-primary)}
.fdv-tab-pill[data-tone="warn"]{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent);color:var(--dsw-alias-state-warn-primary)}
.fdv-tab-pill[data-tone="error"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-state-error-primary)}
.fdv-tab-actions{display:flex;align-items:center;gap:8px;flex:none}
.fdv-tab-panel{display:flex;flex-direction:column;gap:12px;padding-top:12px;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fdv-tab-field{display:flex;flex-direction:column;gap:6px}
.fdv-tab-path-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.fdv-tab-path-row .fdv-input{flex:1 1 200px;margin-top:0}
.fdv-tab-file-input{display:none}
.fdv-tab-timeout-row{display:flex;align-items:center;gap:8px}
.fdv-tab-timeout-row .fdv-input{width:${METRICS.scalarInputWidth}px;max-width:100%;margin-top:0;font-variant-numeric:tabular-nums}
.fdv-tab-unit{font-size:${METRICS.hintSize}px;color:var(--dsw-alias-label-secondary)}
.fdv-tab-feedback{margin:0;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary)}
.fdv-tab-feedback[data-tone="ok"]{color:var(--dsw-alias-state-success-primary)}
.fdv-tab-feedback[data-tone="warn"]{color:var(--dsw-alias-state-warn-primary)}
.fdv-tab-feedback[data-tone="error"]{color:var(--dsw-alias-state-error-primary)}
@media (prefers-reduced-motion:reduce){.fdv-skeleton-group,.fdv-skeleton-row{animation:none}.fdv-candidates{animation:none}.fdv-caret,.fdv-dot,.fdv-input,.fdv-primary,.fdv-btn,.fdv-link{transition:none}}
`;

    /* ------------------------------------------------------------------ *
     * 双语字典（zh 为准，en 同键镜像；hint 里不出现环境变量名）            *
     * ------------------------------------------------------------------ */

    const zh = {
      nav: 'DevOps',
      title: 'DevOps',
      intro: '插件会自己找 dop；只有找不到时才需要指定。',
      'picker.trigger': '变更',
      'picker.title': '插入变更提示词',
      'picker.refresh': '刷新',
      'picker.loading': '正在读取变更…',
      'picker.empty': '没有可选的变更',
      'picker.search.placeholder': '按变更号或概要筛选…',
      'picker.search.label': '筛选变更',
      'picker.emptyFiltered': '没有匹配的变更',
      'picker.failed': '变更清单读取失败',
      'picker.iamRequired': '请在「设置 → 企业账号」登录，再查询我的变更。',
      'picker.unavailable': '服务尚未就绪，暂不能读取变更',
      'picker.unreachable': '无法连接本机端点',
      'picker.truncated': '仅显示前 {n} 条',
      'picker.insert.failed': '插入失败：编辑器正在发送，请稍后重试',
      'picker.insert.blocked': '当前编辑器不可用，无法插入',
      'status.ready': 'dop 已自动找到',
      'status.iamNotReady': 'IAM CLI 未就绪 · 请按上方 IAM CLI 提示处理',
      'status.checking': '正在检测命令行位置',
      'status.unchanged': '位置未变',
      'status.missing': '未找到 {cli} · 已查 PATH、候选目录、环境变量',
      'status.unavailable': '配置面不可用 · {reason}',
      'action.takeOver': '改为手动',
      'action.reset': '重新自动发现',
      'action.refresh': '刷新',
      'action.check': '检查',
      'action.check.busy': '检查中…',
      'entry.dop': 'dop 可执行文件',
      'entry.placeholder': '粘贴 {tool} 的完整路径',
      'entry.placeholder.reset': '保存后自动发现',
      'entry.hint.discovered': '已自动找到 · 另有 {n} 个候选',
      'entry.hint.discovered.single': '已自动找到',
      'entry.hint.env': '来自环境变量 · 在此保存将覆盖它',
      'entry.hint.config': '已手动指定 · 清空即回落自动发现',
      'entry.hint.missing': '未找到 · 已查 PATH、候选目录、环境变量',
      'entry.hint.help': '在资源管理器里选中 {tool} 文件右键 →「复制文件地址」，粘贴到这里',
      'entry.hint.reset': '已重置为自动发现 · 保存后生效',
      'entry.hint.override': '已指定 · 保存后覆盖下一层来源',
      'origin.config': '配置',
      'origin.env': '环境变量',
      'origin.discovered': '自动发现',
      'origin.default': '默认',
      'origin.missing': '未找到',
      'origin.overridesEnv': '覆盖环境变量',
      'candidates.summary': '另有 {n} 个候选',
      'candidates.current': '当前生效',
      'candidates.fromShim': '由包装脚本解析',
      'candidates.rejected': '以下包装脚本无法直接启动（本插件不经 shell）：',
      'entry.form.wrapper': '包装脚本',
      'entry.form.extensionless': '无后缀脚本',
      'selfcheck.action': '启动自检',
      'selfcheck.busy': '自检中…',
      'selfcheck.hint': '点一下确认它真的能启动：只跑 --version，不读项目、不改远端',
      'selfcheck.pass': '能启动 · {output}',
      'selfcheck.pass.bare': '能启动',
      'selfcheck.fail.noEntry': '没有可启动的入口 · 先指定路径或重新发现',
      'selfcheck.fail.notSpawnable': '这是包装脚本，无法直接启动 · 请指向包内的原生程序',
      'selfcheck.fail.spawnFailed': '启动失败 · 入口不是能直接执行的程序',
      'selfcheck.fail.timedOut': '启动超时 · 程序没有在预算内结束',
      'selfcheck.fail.nonzero': '能启动，但 --version 返回退出码 {code}',
      'selfcheck.stale': '入口已改变，请重新自检',
      'selfcheck.needSave': '入口有未保存的改动：先保存，再自检',
      'field.timeoutMs': '命令超时（毫秒）',
      'field.timeoutMs.hint': '命令超过这个时间就判失败；按毫秒填，20 秒就是 20000',
      'field.timeoutMs.default': '20000（20 秒，默认）',
      'field.timeoutMs.seconds': '{ms}（{seconds} 秒）',
      'field.timeoutMs.millis': '{ms} 毫秒',
      'error.notFound': '找不到这个文件',
      'error.pathLength': '路径太长（上限 4096 个字符），请确认没有粘进整段日志',
      'error.timeout': '请输入 1000–600000 之间的整数（毫秒）',
      'error.load': '无法读取命令行位置',
      'error.readTimeout': '读取超时：端点没有在截止时间内返回',
      load: '正在读取命令行位置',
      save: '保存',
      saving: '保存中…',
      'saveFailed': '保存失败：{reason}',
      saveFailedStale: '配置已被其它窗口改动 · 刷新后重试',
      savePending: '结果待确认 · 保存请求超时，已重新读取配置核对；草稿已保留',
      'unavailable.title': '这里暂时不能保存',
      'unavailable.body': '当前 profile 没有挂载配置面（settings / config-editor）。',
      'unavailable.envHint': '可以改用环境变量：',
      'unavailable.envDop': 'FORGE_DEVOPS_DOP_BIN  dop 可执行文件',
      'unavailable.readme': '详见 packages/forge-plugin-devops/README.md',
      'receipt.check': '检查：{state}',
      'receipt.unsaved': '未保存',
      'receipt.saved': '已保存 · 已生效',
      'receipt.notApplied': '已保存 · 未生效（{reason}）',
      'receipt.reason.rebuildFailed': '命令面未按新配置重建，请检查企业端点与命令行入口',
      'receipt.reason.configInvalid': '配置不合法，请检查填写的值',
      'receipt.reason.unknown': '原因未知',
      'receipt.unverified': '已保存 · 生效状态未知（{reason}）',
      'receipt.reason.apply-unverified': '宿主已注入流程/读取器，无法确认新配置已生效',
      'receipt.cleared': '已保存 · 已清除（本机暂无可用命令行入口）',
      'receipt.appliedUnknown': '已保存 · 生效状态未知',
      'receipt.saveHint': '保存：写入本机覆盖，服务端会立即按新配置重建。',
      'receipt.checkHint': '检查：重新发现配置并重建读面；不执行 CLI、不请求企业端点，也不改动数据。',
      'check.at': '{state} · {time}',
      'readiness.nav': '企业研发',
      'readiness.title': '企业研发',
      'readiness.row.identity': '身份与 Key',
      'readiness.row.tools': '本机工具',
      'readiness.row.device': '本机覆盖',
      'readiness.row.key': '网关 Key',
      'readiness.row.devops': 'DevOps',
      'readiness.row.gitee': 'Gitee',
      'readiness.summary.pending': '待处理',
      'readiness.summary.ready': '可以开始',
      'readiness.summary.hint': '先处理身份与 Key',
      'readiness.key.unconfigured': '未配置个人 Key',
      'readiness.key.unverified': 'Key 未验证',
      'readiness.key.verified': 'Key 已验证',
      'readiness.tools.dop.ready': 'dop 已找到',
      'readiness.tools.dop.missing': 'dop 未找到',
      'readiness.tools.dop.iamNotReady': 'dop 待 IAM CLI 就绪',
      'readiness.tools.gitee.unconfigured': 'Gitee 未配置',
      'readiness.tools.gitee.ready': 'Gitee 已配置',
      'readiness.tools.gitee.iamNotReady': 'Gitee 待 IAM CLI 就绪',
      'readiness.detail.title': '详情',
      'readiness.detail.public': '公共参数：企业分发，本机不可改',
      'readiness.footer': '本页只显示本机可见性，不代表业务授权。公共参数由企业分发；写权限由企业侧判定，本页不判断。',
      'readiness.state.signedIn': '已登录',
      'readiness.state.signedOut': '未登录',
      'readiness.state.signedOutUnknown': '退出未确认',
      'readiness.state.authenticating': '登录中',
      'readiness.state.expired': '过期',
      'readiness.state.unreachable': '不可达',
      'readiness.state.timeout': '超时',
      'readiness.reason.timeout': '请求超过截止时间仍未返回',
      'readiness.next.timeout': '稍后重试，或检查本机端点是否被占用',
      'readiness.state.unknown': '未知',
      'readiness.state.missing': '未安装',
      'readiness.state.unconfigured': '未配置',
      'readiness.state.configured': '已配置',
      'readiness.state.keyUnverified': '已配置·未验证',
      'readiness.state.keyVerified': '已验证',
      'readiness.state.unchecked': '未检查',
      'readiness.state.checking': '检查中',
      'readiness.state.pass': '通过',
      'readiness.state.fail': '失败',
      'readiness.state.stale': '已过期',
      'readiness.reason.noCli': '未配置命令行入口',
      'readiness.reason.notExecutable': '入口不可执行',
      'readiness.reason.unreachable': '目标不可达',
      'readiness.reason.policyDenied': '策略拒绝',
      'readiness.key.reason.ownerMismatch': '凭据属于其他账号',
      'readiness.key.reason.notConfigured': '尚未写入网关凭据',
      'readiness.key.reason.invalid': '凭据记录不可读',
      'readiness.key.reason.modelUnavailable': '模型访问未就绪',
      'readiness.key.reason.unknown': '无法判定',
      'readiness.key.reason.notInstalled': '账号插件未安装',
      'readiness.next.signIn': '前往企业账号登录',
      'readiness.next.signingIn': '返回账号页等待登录完成',
      'readiness.next.signedIn': '身份已就绪，可继续核对网关 Key',
      'readiness.next.expired': '登录已过期，需要重新登录',
      'readiness.next.unreachable': '账号服务不可达，请稍后重试',
      'readiness.next.unconfirmed': '请到企业账号页核对是否已退出',
      'readiness.next.missingPlugin': '安装企业账号插件后再查看',
      'readiness.next.keyConfigure': '到企业账号页写入网关凭据',
      'readiness.next.keyVerify': '到企业账号页验证网关凭据',
      'readiness.next.check': '重新发现配置并重建读面',
      'readiness.next.refresh': '刷新后重试',
      'readiness.next.giteeBlocked': '本页不主动探测 Gitee 连通性',
      'readiness.action.openAccount': '前往企业账号',
      'readiness.nav.guide': '设置 → 企业账号',
      'readiness.check.item.revision': '基准',
      'readiness.check.item.time': '检查时间',
      'readiness.check.item.object': '对象',
      'readiness.check.item.sourceType': '来源类型',
      'readiness.check.sourceType.local-diagnostic': '本地诊断',
      'readiness.check.sourceType.fixture': '夹具',
      'readiness.check.sourceType.enterprise-evidence': '企业真实证据',
      'readiness.check.sourceType.unknown': '未知',
      'readiness.evidence.layer.file': '文件存在',
      'readiness.evidence.layer.executable': '可启动',
      'readiness.evidence.layer.target': '目标可识别',
      'readiness.evidence.layer.readonly': '权限策略放行',
      'readiness.evidence.state.pass': '通过',
      'readiness.evidence.state.fail': '未通过',
      'readiness.evidence.state.notRun': '未执行',
      'readiness.evidence.basis.filesystemStat': '本地文件系统检查',
      'readiness.evidence.basis.configShape': '配置形状',
      'readiness.evidence.basis.policyAdmission': '策略准入（未发起真实请求）',
      'readiness.evidence.reason.no-dop-bin': '未配置命令行入口',
      'readiness.evidence.reason.path-resolution-required': '需要可解析的完整路径',
      'readiness.evidence.reason.file-not-found': '路径不存在或不是普通文件',
      'readiness.evidence.reason.is-directory': '路径是目录',
      'readiness.evidence.reason.not-executable': '入口不可执行',
      'readiness.evidence.reason.source-type-unknown': '来源类型无法判定',
      'readiness.evidence.reason.policy-unavailable': '策略不可用',
      'readiness.evidence.reason.policy-denied': '策略拒绝访问',
      'readiness.evidence.reason.confirmation-required': '需要确认',
      'readiness.evidence.reason.no-evidence': '无可复核证据',
      'readiness.layers.title': '三层来源',
      'readiness.layers.inherited': '公共参数',
      'readiness.layers.override': '本机覆盖',
      'readiness.layers.effective': '最终生效',
      'readiness.layers.origin': '生效来源',
      'readiness.plugin.unknown': '版本未知',
      'readiness.layers.reason.LAYERS_UNAVAILABLE': '无法读取条目，三层来源未知',
      'readiness.layers.reason.INHERITED_EMPTY': '公共参数层为空',
      'readiness.layers.reason.OVERRIDE_EMPTY': '本机覆盖层为空',
      'readiness.layers.reason.NO_REVISION': '缺少 revision，无法确认最终生效',
      'readiness.origin.config': '配置',
      'readiness.origin.env': '环境变量',
      'readiness.origin.discovered': '自动发现',
      'readiness.origin.default': '默认',
      'readiness.origin.unset': '未配置',
      'readiness.origin.unknown': '未知',
      'readiness.local.none': '无本机覆盖',
      'readiness.local.keys': '本机覆盖：{keys}',
      'readiness.local.unknown': '未提供',
      'readiness.loading': '正在读取…',
      'readiness.failed': '无法读取（{reason}）',
      'readiness.action.check': '检查 DevOps',
      'readiness.action.check.busy': '检查中…',
      'readiness.action.refresh': '刷新',
      'credential.title': 'DevOps',
      'credential.state.follow': '跟随本机登录（正常可用，无需配置）',
      'credential.state.hosted': '已在此单独保存（优先于本机环境）',
      'credential.state.signedOut': '前往「设置 → 企业账号」登录后可用（已托管的凭据暂不外发）',
      'credential.state.unavailable': '跟随本机登录（独立安装模式：未接入企业账号托管，正常使用本机环境）',
      'credential.state.mismatchTag': '已停用（账号不匹配）',
      'credential.state.mismatch': '存在其他企业账号遗留的独立凭据，已安全停用（不会使用旧账号凭据，也不会回退本机环境）',
      'credential.state.pending': '上一笔凭据保存尚未完成，请稍候等待完成',
      'credential.state.keychainTag': '安全存储不可用',
      'credential.state.keychainUnavailable': '本机安全存储暂不可用，无法读取或保存托管凭据（请重试或改用本机 CLI 登录）',
      'credential.state.loading': '正在读取 DevOps 凭据状态…',
      'credential.state.loadFailed': '暂时无法读取凭据状态，请稍后重试',
      'credential.action.specify': '单独指定 Token',
      'credential.action.replace': '更换 Token',
      'credential.action.reset': '清除并恢复跟随本机',
      'credential.action.clearOld': '清除旧配置',
      'credential.action.resetAccount': '使用当前账号重设',
      'credential.action.save': '保存 Token',
      'credential.action.saving': '保存中…',
      'credential.action.clearing': '清除中…',
      'credential.action.cancel': '取消',
      'credential.action.retry': '重试',
      'credential.input.label': 'DevOps 访问凭据（只写不回显）',
      'credential.input.placeholder': '输入新的 DevOps 访问凭据',
      'credential.input.hint': '在此保存后，本应用将优先使用这里的 Token 覆盖本机环境；保存后页面不回显原值。',
      'credential.details.title': '环境详情',
      'credential.details.envVars': '检测到本机环境变量：{names}',
      'credential.notice.saved': '已在此单独保存（优先于本机环境）',
      'credential.notice.cleared': '已清除单独凭据，恢复跟随本机登录',
      'credential.fail.invalid': '请输入有效的凭据内容后再保存',
      'credential.fail.notSignedIn': '请先前往「设置 → 企业账号」登录企业账号，再保存或清除独立凭据',
      'credential.fail.pending': '上一笔凭据操作尚未完成，请稍候重试（已保留当前输入）',
      'credential.fail.keychainUnavailable': '本机安全存储暂不可用，未保存（详情可重试或改用本机 CLI 登录）',
      'credential.fail.ownerMismatch': '存在其他企业账号遗留凭据，请先清除旧配置或使用当前账号重设',
      'credential.fail.notFound': '尚未登记 DevOps 凭据扩展，请确认企业账号服务已就绪',
      'credential.fail.generic': '凭据操作未能完成，请稍后重试',
      'tab.title': 'DevOps 工具',
      'tab.pill.ready': '可用',
      'tab.pill.missing': '缺失',
      'tab.pill.invalid': '配置不可用',
      'tab.pill.checking': '检测中…',
      'tab.pill.unavailable': '状态不可用',
      'tab.version': '版本',
      'tab.source': '来源',
      'tab.source.runtimeDeps': '运行期依赖托管',
      'tab.entry': '位置',
      'tab.desc.missing': '未检测到运行期托管的 DevOps 工具；请点击上方「检查更新」或「重新检测」。',
      'tab.desc.invalid': '当前生效的 DevOps 工具配置不可用，请修正自定义配置或环境变量后重新检测。',
      'tab.desc.unavailable': '暂时无法读取 DevOps 工具状态，请点击上方「重新检测」重试。',
    };

    const en = {
      nav: 'DevOps',
      title: 'DevOps',
      intro: 'The plugin locates dop by itself; you only point at a path when it fails.',
      'picker.trigger': 'Change',
      'picker.title': 'Insert change prompt',
      'picker.refresh': 'Refresh',
      'picker.loading': 'Loading changes…',
      'picker.empty': 'No change to pick',
      'picker.search.placeholder': 'Filter by change ID or summary…',
      'picker.search.label': 'Filter changes',
      'picker.emptyFiltered': 'No matching changes',
      'picker.failed': 'Could not load the change list',
      'picker.iamRequired': 'Sign in in Settings → Enterprise account to see your changes.',
      'picker.unavailable': 'Service not ready, cannot list changes yet',
      'picker.unreachable': 'Cannot reach the local endpoint',
      'picker.truncated': 'Showing the first {n} only',
      'picker.insert.failed': 'Insert failed: the composer is busy, try again',
      'picker.insert.blocked': 'The composer is unavailable right now',
      'status.ready': 'dop found automatically',
      'status.iamNotReady': 'IAM CLI not ready · follow the IAM CLI guidance above',
      'status.checking': 'Detecting command-line locations',
      'status.unchanged': 'locations unchanged',
      'status.missing': '{cli} not found · searched PATH, candidate folders, environment',
      'status.unavailable': 'Configuration unavailable · {reason}',
      'action.takeOver': 'Set manually',
      'action.reset': 'Rediscover',
      'action.refresh': 'Refresh',
      'action.check': 'Check',
      'action.check.busy': 'Checking…',
      'entry.dop': 'dop executable',
      'entry.placeholder': 'Paste the full path to {tool}',
      'entry.placeholder.reset': 'Resolved on save',
      'entry.hint.discovered': 'Found automatically · {n} more candidate',
      'entry.hint.discovered.single': 'Found automatically',
      'entry.hint.env': 'From environment · saving here overrides it',
      'entry.hint.config': 'Set manually · clear it to fall back to autodiscovery',
      'entry.hint.missing': 'Not found · searched PATH, candidate folders, environment',
      'entry.hint.help': 'In Explorer, select the {tool} file, right-click → "Copy as path", then paste it here',
      'entry.hint.reset': 'Reset to autodiscovery · takes effect on save',
      'entry.hint.override': 'Specified · overrides the layer below on save',
      'origin.config': 'config',
      'origin.env': 'environment',
      'origin.discovered': 'autodiscovery',
      'origin.default': 'default',
      'origin.missing': 'not found',
      'origin.overridesEnv': 'overrides environment',
      'candidates.summary': '{n} more candidate',
      'candidates.current': 'active',
      'candidates.fromShim': 'resolved from a wrapper script',
      'candidates.rejected': 'These wrapper scripts cannot be launched (no shell):',
      'entry.form.wrapper': 'wrapper script',
      'entry.form.extensionless': 'extensionless script',
      'selfcheck.action': 'Run self-check',
      'selfcheck.busy': 'Checking…',
      'selfcheck.hint': 'Confirm it really starts: runs --version only, reads no project, changes nothing',
      'selfcheck.pass': 'Starts · {output}',
      'selfcheck.pass.bare': 'Starts',
      'selfcheck.fail.noEntry': 'No launchable entry · point at a path or rediscover first',
      'selfcheck.fail.notSpawnable': 'Wrapper script, cannot be launched directly · point at the native program in the package',
      'selfcheck.fail.spawnFailed': 'Failed to start · the entry is not directly executable',
      'selfcheck.fail.timedOut': 'Timed out · the program did not finish in budget',
      'selfcheck.fail.nonzero': 'Starts, but --version exited with code {code}',
      'selfcheck.stale': 'Entry changed, run the self-check again',
      'selfcheck.needSave': 'Entry has unsaved changes: save first, then run the check',
      'field.timeoutMs': 'Command timeout (ms)',
      'field.timeoutMs.hint': 'A command fails after this long. Milliseconds: 20 s = 20000',
      'field.timeoutMs.default': '20000 (20 s, default)',
      'field.timeoutMs.seconds': '{ms} ({seconds} s)',
      'field.timeoutMs.millis': '{ms} ms',
      'error.notFound': 'That file does not exist',
      'error.pathLength': 'Path is too long (4096 chars max); check you did not paste a log block',
      'error.timeout': 'Enter an integer between 1000 and 600000 (ms)',
      'error.load': 'Cannot read command-line locations',
      'error.readTimeout': 'Read timed out: the endpoint did not return before its deadline',
      load: 'Reading command-line locations',
      save: 'Save',
      saving: 'Saving…',
      'saveFailed': 'Save failed: {reason}',
      saveFailedStale: 'Changed in another window · refresh and retry',
      savePending: 'Result pending · the save timed out; the configuration was re-read for reconciliation; draft kept',
      'unavailable.title': 'Saving is unavailable here',
      'unavailable.body': 'This profile mounts no configuration surface (settings / config-editor).',
      'unavailable.envHint': 'Environment variables still work:',
      'unavailable.envDop': 'FORGE_DEVOPS_DOP_BIN  dop executable',
      'unavailable.readme': 'See packages/forge-plugin-devops/README.md',
      'receipt.check': 'Check: {state}',
      'check.at': '{state} · {time}',
      'receipt.unsaved': 'unsaved',
      'receipt.saved': 'saved · in effect',
      'receipt.notApplied': 'saved · not in effect ({reason})',
      'receipt.reason.rebuildFailed': 'the command face was not rebuilt from the new configuration; check the endpoint and CLI entry',
      'receipt.reason.configInvalid': 'the configuration is invalid; check the values you entered',
      'receipt.reason.unknown': 'unknown reason',
      'receipt.unverified': 'saved · effect unknown ({reason})',
      'receipt.reason.apply-unverified': 'host-provided flow/reader; cannot confirm the new configuration is in effect',
      'receipt.cleared': 'saved · cleared (no CLI entry available on this host)',
      'receipt.appliedUnknown': 'saved · effect unknown',
      'receipt.saveHint': 'Save: writes the local override; the server rebuilds from the new configuration immediately.',
      'receipt.checkHint': 'Check: re-discovers configuration and rebuilds the read path; runs no CLI, calls no configured endpoint, and changes nothing.',
      'readiness.nav': 'Enterprise R&D',
      'readiness.title': 'Enterprise R&D',
      'readiness.row.identity': 'Identity & Key',
      'readiness.row.tools': 'Local tools',
      'readiness.row.device': 'Local override',
      'readiness.row.key': 'Gateway key',
      'readiness.row.devops': 'DevOps',
      'readiness.row.gitee': 'Gitee',
      'readiness.summary.pending': 'pending',
      'readiness.summary.ready': 'ready to start',
      'readiness.summary.hint': 'start with Identity & Key',
      'readiness.key.unconfigured': 'no personal key configured',
      'readiness.key.unverified': 'key unverified',
      'readiness.key.verified': 'key verified',
      'readiness.tools.dop.ready': 'dop found',
      'readiness.tools.dop.iamNotReady': 'dop waiting for IAM CLI',
      'readiness.tools.dop.missing': 'dop not found',
      'readiness.tools.gitee.unconfigured': 'Gitee not configured',
      'readiness.tools.gitee.ready': 'Gitee configured',
      'readiness.tools.gitee.iamNotReady': 'Gitee waiting for IAM CLI',
      'readiness.detail.title': 'Details',
      'readiness.detail.public': 'Shared settings: distributed by the enterprise; cannot be changed here',
      'readiness.footer': 'This page shows local visibility only; it does not represent business authorization. Shared settings are distributed by the enterprise; write access is decided by the enterprise and not judged here.',
      'readiness.state.signedIn': 'signed in',
      'readiness.state.signedOut': 'not signed in',
      'readiness.state.signedOutUnknown': 'sign-out unconfirmed',
      'readiness.state.authenticating': 'signing in',
      'readiness.state.expired': 'expired',
      'readiness.state.unreachable': 'unreachable',
      'readiness.state.timeout': 'timeout',
      'readiness.reason.timeout': 'the request did not return before its deadline',
      'readiness.next.timeout': 'retry later, or check whether the local endpoint is busy',
      'readiness.state.unknown': 'unknown',
      'readiness.state.missing': 'not installed',
      'readiness.state.unconfigured': 'not configured',
      'readiness.state.configured': 'configured',
      'readiness.state.keyUnverified': 'configured · unverified',
      'readiness.state.keyVerified': 'verified',
      'readiness.state.unchecked': 'not checked',
      'readiness.state.checking': 'checking',
      'readiness.state.pass': 'passed',
      'readiness.state.fail': 'failed',
      'readiness.state.stale': 'stale',
      'readiness.reason.noCli': 'no command-line entry configured',
      'readiness.reason.notExecutable': 'entry is not executable',
      'readiness.reason.unreachable': 'target unreachable',
      'readiness.reason.policyDenied': 'denied by policy',
      'readiness.key.reason.ownerMismatch': 'credential belongs to another account',
      'readiness.key.reason.notConfigured': 'no gateway credential written yet',
      'readiness.key.reason.invalid': 'credential record unreadable',
      'readiness.key.reason.modelUnavailable': 'model access not ready',
      'readiness.key.reason.unknown': 'cannot determine',
      'readiness.key.reason.notInstalled': 'account plugin not installed',
      'readiness.next.signIn': 'Open the enterprise account page to sign in',
      'readiness.next.signingIn': 'Return to the account page and wait for sign-in to finish',
      'readiness.next.signedIn': 'Identity is ready; verify the gateway key next',
      'readiness.next.expired': 'Sign-in expired; sign in again',
      'readiness.next.unreachable': 'Account service unreachable; retry later',
      'readiness.next.unconfirmed': 'Check the enterprise account page to confirm sign-out',
      'readiness.next.missingPlugin': 'Install the enterprise account plugin first',
      'readiness.next.keyConfigure': 'Write the gateway credential on the account page',
      'readiness.next.keyVerify': 'Verify the gateway credential on the account page',
      'readiness.next.check': 'Re-discover configuration and rebuild the read path',
      'readiness.next.refresh': 'Refresh and retry',
      'readiness.next.giteeBlocked': 'This page does not actively probe Gitee',
      'readiness.action.openAccount': 'Open enterprise account',
      'readiness.nav.guide': 'Settings → Enterprise account',
      'readiness.check.item.revision': 'Baseline',
      'readiness.check.item.time': 'Checked at',
      'readiness.check.item.object': 'Object',
      'readiness.check.item.sourceType': 'Source type',
      'readiness.check.sourceType.local-diagnostic': 'local diagnostic',
      'readiness.check.sourceType.fixture': 'fixture',
      'readiness.check.sourceType.enterprise-evidence': 'enterprise evidence',
      'readiness.check.sourceType.unknown': 'unknown',
      'readiness.evidence.layer.file': 'file exists',
      'readiness.evidence.layer.executable': 'launchable',
      'readiness.evidence.layer.target': 'target recognizable',
      'readiness.evidence.layer.readonly': 'policy permitted',
      'readiness.evidence.state.pass': 'passed',
      'readiness.evidence.state.fail': 'failed',
      'readiness.evidence.state.notRun': 'not run',
      'readiness.evidence.basis.filesystemStat': 'local filesystem check',
      'readiness.evidence.basis.configShape': 'config shape',
      'readiness.evidence.basis.policyAdmission': 'policy admission (no real request sent)',
      'readiness.evidence.reason.no-dop-bin': 'no command-line entry configured',
      'readiness.evidence.reason.path-resolution-required': 'a resolvable full path is required',
      'readiness.evidence.reason.file-not-found': 'path missing or not a regular file',
      'readiness.evidence.reason.is-directory': 'path is a directory',
      'readiness.evidence.reason.not-executable': 'entry is not executable',
      'readiness.evidence.reason.source-type-unknown': 'source type cannot be determined',
      'readiness.evidence.reason.policy-unavailable': 'policy unavailable',
      'readiness.evidence.reason.policy-denied': 'access denied by policy',
      'readiness.evidence.reason.confirmation-required': 'confirmation required',
      'readiness.evidence.reason.no-evidence': 'no verifiable evidence',
      'readiness.layers.title': 'Layer sources',
      'readiness.layers.inherited': 'shared settings',
      'readiness.layers.override': 'local override',
      'readiness.layers.effective': 'effective',
      'readiness.layers.origin': 'effective source',
      'readiness.plugin.unknown': 'version unknown',
      'readiness.layers.reason.LAYERS_UNAVAILABLE': 'entry unreadable; layer sources unknown',
      'readiness.layers.reason.INHERITED_EMPTY': 'shared-settings layer is empty',
      'readiness.layers.reason.OVERRIDE_EMPTY': 'local-override layer is empty',
      'readiness.layers.reason.NO_REVISION': 'revision missing; effective layer unconfirmed',
      'readiness.origin.config': 'config',
      'readiness.origin.env': 'environment variable',
      'readiness.origin.discovered': 'discovered',
      'readiness.origin.default': 'default',
      'readiness.origin.unset': 'not configured',
      'readiness.origin.unknown': 'unknown',
      'readiness.local.none': 'no local override',
      'readiness.local.keys': 'local overrides: {keys}',
      'readiness.local.unknown': 'not provided',
      'readiness.loading': 'Reading…',
      'readiness.failed': 'Cannot read ({reason})',
      'readiness.action.check': 'Check DevOps',
      'readiness.action.check.busy': 'Checking…',
      'readiness.action.refresh': 'Refresh',
      'credential.title': 'DevOps',
      'credential.state.follow': 'Uses local CLI sign-in (works automatically, no setup needed)',
      'credential.state.hosted': 'Saved separately here (takes priority over local environment)',
      'credential.state.signedOut': 'Sign in under Settings → Enterprise account to use saved credentials',
      'credential.state.unavailable': 'Uses local CLI sign-in (standalone mode: works with local environment)',
      'credential.state.mismatchTag': 'Disabled (account mismatch)',
      'credential.state.mismatch': 'A saved credential from another enterprise account was disabled for safety',
      'credential.state.pending': 'A previous credential save is still in progress; wait a moment',
      'credential.state.keychainTag': 'Secure storage unavailable',
      'credential.state.keychainUnavailable': 'Local secure storage is temporarily unavailable; retry or sign in with local CLI',
      'credential.state.loading': 'Reading DevOps credential status…',
      'credential.state.loadFailed': 'Unable to read credential status right now; retry later',
      'credential.action.specify': 'Set custom token',
      'credential.action.replace': 'Replace token',
      'credential.action.reset': 'Clear and use local sign-in',
      'credential.action.clearOld': 'Clear old credential',
      'credential.action.resetAccount': 'Set with current account',
      'credential.action.save': 'Save token',
      'credential.action.saving': 'Saving…',
      'credential.action.clearing': 'Clearing…',
      'credential.action.cancel': 'Cancel',
      'credential.action.retry': 'Retry',
      'credential.input.label': 'DevOps access token (write-only)',
      'credential.input.placeholder': 'Enter a new DevOps access credential',
      'credential.input.hint': 'Once saved here, this app uses it in place of local environment settings; the saved value is never shown again.',
      'credential.details.title': 'Environment details',
      'credential.details.envVars': 'Detected local environment variables: {names}',
      'credential.notice.saved': 'Saved separately here (takes priority over local environment)',
      'credential.notice.cleared': 'Cleared custom credential; restored local sign-in behavior',
      'credential.fail.invalid': 'Enter a valid credential value before saving',
      'credential.fail.notSignedIn': 'Sign in under Settings → Enterprise account before saving or clearing',
      'credential.fail.pending': 'Previous credential update is still in progress; retry shortly (draft kept)',
      'credential.fail.keychainUnavailable': 'Local secure storage is temporarily unavailable; retry or sign in with local CLI',
      'credential.fail.ownerMismatch': 'An older credential belongs to another enterprise account; clear or replace it below',
      'credential.fail.notFound': 'DevOps credential extension is not registered yet; verify account services',
      'credential.fail.generic': 'Credential update failed; retry in a moment',
      'tab.title': 'DevOps Tool',
      'tab.pill.ready': 'Available',
      'tab.pill.missing': 'Missing',
      'tab.pill.invalid': 'Config invalid',
      'tab.pill.checking': 'Checking…',
      'tab.pill.unavailable': 'Status unavailable',
      'tab.version': 'Version',
      'tab.source': 'Source',
      'tab.source.runtimeDeps': 'Managed runtime deps',
      'tab.entry': 'Location',
      'tab.desc.missing': 'Managed DevOps tool was not found. Click Check for updates or Recheck above.',
      'tab.desc.invalid': 'The active DevOps tool configuration is invalid. Fix the custom configuration or environment setting and recheck.',
      'tab.desc.unavailable': 'Unable to read DevOps tool status right now. Click Recheck above to retry.',
    };

    /* ------------------------------------------------------------------ *
     * 纯函数helper                                                       *
     * ------------------------------------------------------------------ */

    /**
     * 页面侧单值归一化：去首尾空白，再剥掉**一层**成对包裹引号。
     * 与服务端 `validateConfigField` 里的 `scalarText`（`src/runtime-config.mjs`）同一口径：
     * 启动脚本 `set VAR='值'` 与「复制文件地址」的双引号全路径都是搬运噪声。只剥一层，
     * 剥完仍带引号的交给服务端判非法——页面只做格式判定，不做第二条规则。
     */
    const normalize = (value) => { const text = value === null || value === undefined ? '' : String(value).trim(); const quoted = /^(['"])([\s\S]*)\1$/u.exec(text); return quoted ? quoted[2].trim() : text; };

    /** 删除一个键，返回新对象（不改原对象，配合 setState 使用）。 */
    function omit(object, key) {
      const next = { ...object };
      delete next[key];
      return next;
    }

    /** 字段的生效值：入口字段读 `path`，其余读 `value`（CliSnapshot.entries）。 */
    function effectiveValue(field, entry) {
      if (!entry) return '';
      return ENTRY_FIELDS.includes(field) ? normalize(entry.path) : normalize(entry.value);
    }

    /**
     * 客户端字段校验：只做**格式**判定，且只覆盖 `PAGE_FIELDS` 两键（页面能编辑的那两个）。
     * 存在性、是否目录、是否可执行由服务端在保存时判定（422 逐字段返回）；隐藏两键没有页面规则，
     * 页面既不渲染也不提交它们，服务端仍按四键契约校验——收窄在页面，不在服务端。
     * @returns {string|null} i18n 键；合法返回 null。空值 = 清除该层，恒合法。
     */
    function validateField(field, raw) {
      const value = normalize(raw);
      if (value === '') return null;
      if (field === 'dopBin') {
        // 只有长度这一条（服务端同样按 4096 截断，否则用户要等到 422 才知道粘多了）；
        // 形态/存在性/执行位一律留到保存期：页面判形态就会把可保存的 shim 提前拦掉。
        return value.length > MAX_PATH_LENGTH ? 'error.pathLength' : null;
      }
      if (field === 'timeoutMs') {
        const timeout = Number(value);
        return Number.isInteger(timeout) && timeout >= TIMEOUT_MIN && timeout <= TIMEOUT_MAX ? null : 'error.timeout';
      }
      return null;
    }

    /** 提交值：空串一律转 null（= 清除该层，回落下一层）；两键里只有 timeoutMs 需要转数字。 */
    function payloadValue(field, raw) {
      const value = normalize(raw);
      if (value === '') return null;
      return field === 'timeoutMs' ? Number(value) : value;
    }

    /** 服务端 422 的字段消息可能是 i18n 键，也可能是可直接展示的句子。 */
    function fieldMessage(t, message) {
      if (typeof message !== 'string') return String(message ?? '');
      return message.startsWith('error.') ? t(message) : message;
    }

    /** 统一错误体 `{ ok:false, code, message, errors? }`（TECHNICAL §3.1）；兼容带信封的写法。 */
    function errorCode(body) {
      if (!body || typeof body !== 'object') return null;
      if (typeof body.code === 'string') return body.code;
      if (body.error && typeof body.error.code === 'string') return body.error.code;
      return null;
    }

    /** 解析 JSON 响应体；非 JSON / 空体一律 null（不抛，调用方只看 `ok` 与 `code`）。 */
    async function readJsonBody(response) {
      try {
        return await response.json();
      } catch {
        return null;
      }
    }

    /**
     * `?refresh=1` 的唯一拼法（AC-10）：只有「检查」动作会走到这里。
     * 两处调用（DevOps 分区刷新、企业研发的检查行）共用一份，避免两处字符串各自漂移。
     */
    const refreshUrl = () => `${CLI_ENDPOINT}?refresh=1`;

    /**
     * 配置层压过环境变量时是否额外提示。
     * `overrides` 是 `cli-config.mjs` 里 `entryOf()` 既有的字段（被本层压过的下层数组）；
     * Snapshot 没投影该字段时静默不提示——不自行推断"环境变量有没有值"。
     */
    function overridesEnv(entry) {
      return Array.isArray(entry.overrides) && entry.overrides.includes('env');
    }

    /** origin → Tag 色调（与 DESIGN 语义一致：配置=blue、环境=灰、发现=绿、未找到=amber）。 */
    const ORIGIN_TONE = {
      config: 'accent',
      env: 'quiet',
      discovered: 'ok',
      default: 'quiet',
      missing: 'warn',
    };

    /* ------------------------------------------------------------------ *
     * 展示组件                                                            *
     * ------------------------------------------------------------------ */

    function ShieldIcon() {
      return h(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.9,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }),
        h('path', { d: 'm9 12 2 2 4-4' }),
      );
    }

    function TerminalIcon() {
      return h(
        'svg',
        {
          width: 16,
          height: 16,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.9,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('polyline', { points: '4 17 10 11 4 5' }),
        h('line', { x1: 12, y1: 19, x2: 20, y2: 19 }),
      );
    }

    /** 小标签：来源、覆盖关系、当前生效项。 */
    function Tag(props) {
      // `text` 与 children 两种写法都要认：readiness 面板用 children 传状态词，
      // 早先这里只读 `props.text`，结果每行只画出一个空标签（屏上一排灰块）。
      // 回归用例：test/readiness-section.test.mjs「状态标签必须有字」。
      const label = props.text ?? props.children;
      return h('span', { className: `fdv-tag fdv-tag-${props.tone ?? 'quiet'}` }, label);
    }

    /** 状态行：唯一结论 + 全页唯一全局动作（重新自动发现）。 */
    function StatusLine(props) {
      const { tone, text } = props;
      // 状态行只讲「现在怎样」一句话；重新发现已由回执区的「检查」承担，不再挂第二个按钮。
      return h(
        'div',
        { className: `fdv-status fdv-status-${tone}` },
        h('span', { className: 'fdv-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'fdv-status-text', role: 'status', 'aria-live': 'polite', title: text }, text),
      );
    }

    /**
     * 候选展开区：默认收起，展开后逐行列出发现结果，当前项带 Tag。
     *
     * r18 起多说两件事：①这条候选是**由包内包装脚本解析出来的**（`resolvedFrom`），
     * 用户才知道"我 PATH 里那条 shim 为什么没被选中"；②哪些候选**被拒**（`rejected`）——
     * 以前它们静默消失，现场只能靠失败信封猜。
     */
    function CandidateList(props) {
      const { t, candidates, rejected, active } = props;
      const found = Array.isArray(candidates) ? candidates : [];
      const refused = Array.isArray(rejected) ? rejected : [];
      if (found.length === 0 && refused.length === 0) return null;
      return h(
        'div',
        { className: 'fdv-candidates' },
        found.map((candidate) =>
          h(
            'div',
            { className: 'fdv-candidate', key: candidate.path },
            h('code', { className: 'fdv-candidate-path', title: candidate.path }, candidate.path),
            candidate.path === active ? h(Tag, { tone: 'accent', text: t('candidates.current') }) : null,
            candidate.tier ? h('span', { className: 'fdv-candidate-tier' }, candidate.tier) : null,
            candidate.resolvedFrom ? h('span', { className: 'fdv-candidate-tier' }, t('candidates.fromShim')) : null,
          ),
        ),
        refused.length > 0
          ? h(
              'div',
              { className: 'fdv-candidate fdv-candidate-refused', key: 'rejected' },
              h('span', { className: 'fdv-candidate-tier' }, t('candidates.rejected')),
              refused.map((item) =>
                h(
                  'div',
                  { className: 'fdv-candidate', key: item.path },
                  h('code', { className: 'fdv-candidate-path', title: item.path }, item.path),
                  item.form ? h(Tag, { tone: 'quiet', text: t(`entry.form.${item.form}`) }) : null,
                ),
              ),
            )
          : null,
      );
    }

    /** 输入框下方一行：错误优先，否则提示；右侧放文本动作。 */
    function FieldFoot(props) {
      const { id, error, hint, action } = props;
      return h(
        'div',
        { className: `fdv-foot${error ? ' fdv-foot-error' : ''}`, id },
        h('span', { className: 'fdv-hint', title: error ?? hint }, error ?? hint),
        action ? h('span', { className: 'fdv-foot-actions' }, action) : null,
      );
    }

    /**
     * 入口字段（dop）：只读展示生效路径，覆盖时才可编辑。
     * 三态：resolved（只读）/ editing（可编辑）/ reset（已置空，保存后回落）。
     */
    function CliEntryField(props) {
      const { t, field, entry, tool, staged, editing, reset, expanded, error, first, locked, inputRef } = props;
      const { onTakeOver, onReset, onToggle, onInput, onBlur } = props;
      const origin = entry.origin ?? 'missing';
      const owned = origin === 'config';
      const editable = locked !== true && !reset && (owned || editing || origin === 'missing');
      const value = reset ? '' : staged !== undefined ? staged : normalize(entry.path);
      const candidates = Array.isArray(entry.candidates) ? entry.candidates : [];
      const rejected = Array.isArray(entry.rejected) ? entry.rejected : [];
      const others = candidates.length - 1;
      // r18：包装脚本"存得下但起不来"——用形态 Tag 明说，别只让用户看失败信封。
      const formTag = entry.form === 'wrapper' || entry.form === 'extensionless'
        ? h(Tag, { tone: 'quiet', text: t(`entry.form.${entry.form}`) })
        : null;

      let hint;
      if (reset) hint = t('entry.hint.reset');
      else if (origin === 'missing') hint = editable ? t('entry.hint.help', { tool }) : t('entry.hint.missing');
      else if (origin === 'discovered') hint = others > 0 ? t('entry.hint.discovered', { n: others }) : t('entry.hint.discovered.single');
      else if (origin === 'env') hint = t('entry.hint.env');
      else if (owned) hint = t('entry.hint.config');
      else hint = t('entry.hint.override');

      // 被拒的包装脚本必须**看得见**，包括页面可编辑时：否则用户只知道"没找到"，
      // 不知道系统把候选丢在哪一层（r18 的现场正是这样被藏起来的）。
      const expandable = others > 0 || rejected.length > 0;
      const hintAction = expandable
        ? h(
            'button',
            {
              type: 'button',
              className: 'fdv-link fdv-hint-toggle',
              'aria-expanded': expanded === true,
              onClick: onToggle,
            },
            h('span', null, hint),
            h('span', { className: `fdv-caret${expanded === true ? ' fdv-caret-open' : ''}`, 'aria-hidden': 'true' }, '⌄'),
          )
        : null;

      let action = null;
      if (locked === true) action = null;
      else if (reset) action = h('button', { type: 'button', className: 'fdv-btn', onClick: onTakeOver }, t('action.takeOver'));
      else if (editable && (owned || editing)) action = h('button', { type: 'button', className: 'fdv-btn', onClick: onReset }, t('action.reset'));
      else if (!editable) action = h('button', { type: 'button', className: 'fdv-btn', onClick: onTakeOver }, t('action.takeOver'));

      const footId = `fdv-${field}-foot`;
      return h(
        'div',
        { className: `fdv-card${first ? ' fdv-card-first' : ''}` },
        h(
          'div',
          { className: 'fdv-head' },
          h('label', { className: 'fdv-label', htmlFor: `fdv-${field}` }, t('entry.dop')),
          h(Tag, { tone: ORIGIN_TONE[origin] ?? 'quiet', text: t(`origin.${origin}`) }),
          formTag,
          origin === 'config' && overridesEnv(entry) ? h(Tag, { tone: 'quiet', text: t('origin.overridesEnv') }) : null,
          action ? h('span', { className: 'fdv-head-actions' }, action) : null,
        ),
        h('input', {
          id: `fdv-${field}`,
          className: 'fdv-input',
          type: 'text',
          value,
          placeholder: reset ? t('entry.placeholder.reset') : t('entry.placeholder', { tool }),
          readOnly: !editable,
          spellCheck: false,
          autoComplete: 'off',
          'aria-invalid': error ? 'true' : undefined,
          'aria-describedby': footId,
          ref: inputRef,
          onChange: editable ? (event) => onInput(event.target.value) : undefined,
          onBlur: editable ? onBlur : undefined,
        }),
        h(FieldFoot, { id: footId, error, hint, action: hintAction }),
        expanded === true && expandable
          ? h(CandidateList, { t, candidates, rejected, active: normalize(entry.path) })
          : null,
      );
    }

    /**
     * 超时单行（`PAGE_FIELDS` 里唯一的非路径字段）：值来自 staged，生效值走 placeholder。
     * 与入口卡同节律（12 上下内距 + 6 label/input + 6 input/hint），行间只靠 `.fdv-scalar`
     * 的上边框分隔——不新开分组、不加外框：超时是第二行，不是第二组。
     */
    function TimeoutField(props) {
      const { t, field, label, hint, placeholder, value, error, locked, inputRef, onChange, onBlur } = props;
      const id = `fdv-${field}`;
      const readOnly = locked === true;
      // 降级（写面缺失）时输入框只读但**可聚焦**：把生效值镜像进 value 才能选中复制。
      // 正常态则只放用户暂存值、生效值走 placeholder——否则「没改过」的生效值会被算成 dirty。
      const shown = readOnly ? value || placeholder || '' : value;
      return h(
        'div',
        { className: 'fdv-scalar' },
        h('label', { className: 'fdv-label', htmlFor: id }, label),
        h('input', {
          id,
          className: 'fdv-input fdv-scalar-input',
          type: 'text',
          inputMode: 'numeric',
          readOnly,
          value: shown,
          placeholder,
          spellCheck: false,
          autoComplete: 'off',
          'aria-invalid': error ? 'true' : undefined,
          'aria-describedby': `${id}-foot`,
          ref: inputRef,
          onChange: readOnly ? undefined : (event) => onChange(event.target.value),
          onBlur: readOnly ? undefined : onBlur,
        }),
        h(FieldFoot, { id: `${id}-foot`, error, hint }),
      );
    }

    /**
     * 首次加载骨架：与两行一列**同构**（`groupLine` 标题占位 + 两行 `skeletonRow` + `separator`），
     * 加载完成到表单零跳动。不再画 2×2 四格——那会暗示页面上有四个字段。
     */
    function Skeleton() {
      return h(
        'div',
        { className: 'fdv-skeleton', 'aria-hidden': 'true' },
        h('div', { className: 'fdv-skeleton-group' }),
        [0, 1].map((index) => h('div', { key: index, className: 'fdv-skeleton-row' })),
      );
    }

    /**
     * 写面不可用时的说明：页面降级为只读，给出环境变量兜底与文档入口。
     * 不服输地保留只读字段——用户至少能看到"现在用的是哪条路径"。
     */
    function UnavailableNote(props) {
      const { t } = props;
      return h(
        'div',
        { className: 'fdv-unavailable' },
        h('div', { className: 'fdv-unavailable-title' }, t('unavailable.title')),
        h('p', { className: 'fdv-unavailable-body' }, t('unavailable.body')),
        h('p', { className: 'fdv-unavailable-body' }, t('unavailable.envHint')),
        h('code', { className: 'fdv-unavailable-env' }, t('unavailable.envDop')),
        h('p', { className: 'fdv-unavailable-body' }, t('unavailable.readme')),
      );
    }

    /* ------------------------------------------------------------------ *
     * r15「企业研发」汇总面（AC-2 / AC-3 / AC-10）                        *
     * ------------------------------------------------------------------ */

    /**
     * 读一个同源端点：任何失败都收敛成 `{ok:false,status}`，绝不抛（一行坏掉不牵连其它行）。
     * 超时单独标记 `timeout:true`，与「连不上」区分开（#406）。
     */
    async function readSource(url, { signal = null, deadlineMs = null } = {}) {
      const outcome = await fetchWithDeadline(
        url,
        { headers: READ_HEADERS, cache: 'no-store' },
        { deadlineMs: Number.isFinite(deadlineMs) && deadlineMs > 0 ? deadlineMs : requestDeadlineOf(null), signal },
      );
      if (outcome.kind === 'aborted') return { ok: false, status: 0, body: null, aborted: true };
      if (outcome.kind === 'timeout') return { ok: false, status: 0, body: null, timeout: true };
      if (outcome.kind !== 'ok') return { ok: false, status: 0, body: null };
      try {
        const body = await readJsonBody(outcome.response);
        return { ok: outcome.response.ok, status: outcome.response.status, body };
      } catch {
        return { ok: false, status: 0, body: null };
      }
    }

    /** 端点不可用时的状态词：404 = 未安装（AC-7），其它 = 不可达。 */
    function sourceState(source) {
      if (source.ok) return null;
      if (source.timeout === true) return READINESS_STATES.timeout;
      return source.status === 404 ? READINESS_STATES.missing : READINESS_STATES.unreachable;
    }

    function isObject(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    /**
     * 身份状态（AC-3）：未列出的 state 一律「退出未确认」，绝不回落成未登录/未知。
     * 回落等于把"不知道"说成"知道"，正是本需求要消灭的假绿灯。
     */
    function iamStateOf(source) {
      if (!source.ok) return sourceState(source);
      const state = source.body?.state;
      return Object.prototype.hasOwnProperty.call(IAM_STATE_OF, state) ? IAM_STATE_OF[state] : READINESS_STATES.signedOutUnknown;
    }

    /** 网关 Key（AC-2）：三条同时成立才算已验证，其余已配置一律「已配置·未验证」。 */
    function keyStateOf(source) {
      if (!source.ok) return source.status === 404 ? READINESS_STATES.missing : READINESS_STATES.unknown;
      const gateway = isObject(source.body?.gatewayCredential) ? source.body.gatewayCredential : null;
      if (!gateway) return READINESS_STATES.unknown;
      if (gateway.state === 'unconfigured') return READINESS_STATES.unconfigured;
      const verified = gateway.state === 'configured'
        && gateway.matchesAccount === true
        && source.body?.modelAccess?.state === 'ready';
      return verified ? READINESS_STATES.keyVerified : READINESS_STATES.keyUnverified;
    }

    /** Key 行的原因键：只读白名单里的三个字段，不碰凭据正文。 */
    function keyReasonKey(source, state) {
      if (state === READINESS_STATES.missing) return 'readiness.key.reason.notInstalled';
      if (state === READINESS_STATES.unconfigured) return 'readiness.key.reason.notConfigured';
      const gateway = isObject(source.body?.gatewayCredential) ? source.body.gatewayCredential : null;
      if (!gateway) return 'readiness.key.reason.unknown';
      if (gateway.state === 'invalid') return 'readiness.key.reason.invalid';
      if (gateway.matchesAccount === false) return 'readiness.key.reason.ownerMismatch';
      if (gateway.state !== 'configured') return 'readiness.key.reason.invalid';
      if (source.body?.modelAccess?.state !== 'ready') return 'readiness.key.reason.modelUnavailable';
      return 'readiness.key.reason.unknown';
    }

    /** 证据原因只认白名单里的十个码，其它一律「无可复核证据」。 */
    function evidenceReasonOf(reason) {
      return EVIDENCE_REASONS.includes(reason) ? reason : 'no-evidence';
    }

    /** 结论由四层证据唯一决定：客户端不采信服务端 verdict（证据才是事实）。 */
    function verdictOfEvidence(evidence) {
      const failed = evidence.find((item) => item.state === EVIDENCE_STATES.fail);
      if (failed) return { verdict: 'fail', blockedBy: failed.id, reason: failed.reason };
      const pending = evidence.find((item) => item.state === EVIDENCE_STATES.notRun);
      if (pending) return { verdict: 'incomplete', blockedBy: pending.id, reason: pending.reason };
      return { verdict: 'pass', blockedBy: null, reason: null };
    }

    /** 服务端 readiness 视图归一：contract/object/evidence 三者不符即「无证据」。 */
    function readinessOf(body) {
      const view = isObject(body?.readiness) ? body.readiness : null;
      if (!view || view.contract !== 1 || view.object !== 'devops') return null;
      if (!Array.isArray(view.evidence) || view.evidence.length !== EVIDENCE_LAYERS.length) return null;
      const evidence = EVIDENCE_LAYERS.map((id) => {
        const item = view.evidence.find((candidate) => candidate?.id === id);
        const state = Object.values(EVIDENCE_STATES).includes(item?.state) ? item.state : EVIDENCE_STATES.notRun;
        return {
          id,
          state,
          reason: state === EVIDENCE_STATES.pass ? null : evidenceReasonOf(item?.reason),
          basis: EVIDENCE_BASIS_OF[item?.basis] ?? null,
        };
      });
      return {
        at: typeof view.at === 'string' ? view.at : null,
        revision: typeof view.revision === 'string' ? view.revision : null,
        sourceType: READINESS_SOURCE_TYPES.includes(view.sourceType) ? view.sourceType : 'unknown',
        plugin: isObject(view.plugin) && typeof view.plugin.name === 'string'
          ? { name: view.plugin.name, version: typeof view.plugin.version === 'string' ? view.plugin.version : null }
          : null,
        layers: isObject(view.layers) ? view.layers : null,
        evidence,
        ...verdictOfEvidence(evidence),
      };
    }

    function layerListOf(value) {
      return Array.isArray(value) ? value.filter((key) => typeof key === 'string') : null;
    }

    /** DevOps 三层来源：服务端只给键名，客户端不再二次推断。 */
    function devopsLayersOf(body) {
      const layers = isObject(body?.layers) ? body.layers : null;
      if (!layers) {
        return { inherited: null, override: null, effective: null, revision: null, missing: ['LAYERS_UNAVAILABLE'] };
      }
      const inherited = layerListOf(layers.inherited);
      const override = layerListOf(layers.override);
      const effective = inherited && override ? [...new Set([...inherited, ...override])].sort() : null;
      const revision = typeof body?.revision === 'string' ? body.revision : null;
      const missing = new Set(Array.isArray(layers.missing) ? layers.missing.filter((code) => typeof code === 'string') : []);
      if (inherited && inherited.length === 0) missing.add('INHERITED_EMPTY');
      if (override && override.length === 0) missing.add('OVERRIDE_EMPTY');
      if (!revision) missing.add('NO_REVISION');
      return { inherited, override, effective, revision, missing: [...missing] };
    }

    /** Gitee 三层来源：服务端给的是三层"值"，客户端只投影键名（值永不进渲染）。 */
    function giteeLayersOf(body) {
      const entries = isObject(body?.entries) ? body.entries : null;
      if (!entries) {
        return { inherited: null, override: null, effective: null, revision: null, missing: ['LAYERS_UNAVAILABLE'] };
      }
      const inherited = [];
      const override = [];
      for (const field of Object.keys(entries)) {
        const entry = isObject(entries[field]) ? entries[field] : {};
        if (entry.inherited !== null && entry.inherited !== undefined) inherited.push(field);
        if (entry.override !== null && entry.override !== undefined) override.push(field);
      }
      inherited.sort();
      override.sort();
      const effective = [...new Set([...inherited, ...override])].sort();
      const revision = typeof body?.revision === 'string' ? body.revision : null;
      const missing = [];
      if (inherited.length === 0) missing.push('INHERITED_EMPTY');
      if (override.length === 0) missing.push('OVERRIDE_EMPTY');
      if (!revision) missing.push('NO_REVISION');
      return { inherited, override, effective, revision, missing };
    }

    /** 生效来源枚举：内部 origin 值收敛成六个可显示枚举（未知不猜成默认）。 */
    function originKeyOf(origin) {
      switch (origin) {
        case 'config': return 'config';
        case 'env': return 'env';
        case 'discovered': return 'discovered';
        case 'default': return 'default';
        case 'missing': return 'unset';
        default: return 'unknown';
      }
    }

    function pad2(value) {
      return String(value).padStart(2, '0');
    }

    /** 检查时间只显示到秒的本地时间（不引日期库，也不显示原始 ISO 串）。 */
    function formatTime(value) {
      const date = new Date(value);
      if (!value || Number.isNaN(date.getTime())) return '—';
      return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
    }

    function shortRevision(value) {
      return typeof value === 'string' && value.length > 0 ? value.slice(0, 8) : '—';
    }

    /** 三源全失败时只显示类别：不可达 / 未安装 / 失败，不暴露底层错误文本。 */
    function failureCategory(sources) {
      // 全部是超时：汇总也要说「超时」，不能因为 status===0 就并进「不可达」。
      if (sources.every((source) => source.timeout === true)) return READINESS_STATES.timeout;
      if (sources.every((source) => source.status === 0)) return READINESS_STATES.unreachable;
      if (sources.every((source) => source.status === 404)) return READINESS_STATES.missing;
      return READINESS_STATES.fail;
    }

    function toneOf(state) {
      if (state === READINESS_STATES.configured || state === READINESS_STATES.signedIn || state === READINESS_STATES.keyVerified || state === READINESS_STATES.pass) return 'ok';
      if (state === READINESS_STATES.timeout) return 'warn';
      if (state === READINESS_STATES.fail || state === READINESS_STATES.missing || state === READINESS_STATES.expired
        || state === READINESS_STATES.signedOutUnknown || state === READINESS_STATES.keyUnverified) return 'warn';
      return 'quiet';
    }

    /**
     * 设置面板分区「企业研发」：七行汇总本机可见性（AC-1/2/3/4/6）。
     *
     * 五条不许越过的线：
     *   1. 三源并行读，任一失败只改自己那行（四组反例各断言另一行不变）；
     *   2. 只列**键名**与来源枚举，不显示任何配置值、路径或 endpoint（AC-12）；
     *   3. `?refresh=1` 只由「检查 DevOps」触发，且只打 DevOps 端点；
     *   4. 固定声明「本页只汇总本机可见性，不代表业务授权」恒在场；
     *   5. 迟到的旧回包整包丢弃（readSeq / checkSeq 双令牌），不让旧绿灯复活。
     *
     * 挂载形态：只作为独立分区 `devops-readiness`（order 29）出现，容器子槽位不再嵌入本组件。
     */
    function ReadinessSection(props) {
      const t = props.t;
      const navigate = typeof props.navigate === 'function' ? props.navigate : null;
      const [reading, setReading] = React.useState({ mode: 'loading', sources: null, reason: null });
      const [check, setCheck] = React.useState({
        state: READINESS_STATES.unchecked,
        at: null,
        basis: null,
        verdict: null,
        reason: null,
        evidence: null,
        sourceType: null,
      });
      const [busy, setBusy] = React.useState(false);

      const mounted = React.useRef(true);
      const readSeq = React.useRef(0);
      const checkSeq = React.useRef(0);
      // 回包落定时必须比较"此刻最新"的读面与检查结论，而不是请求发起时的闭包快照：
      // 刷新与检查交错时，闭包会让旧结论对着另一代读面继续显示通过（P2）。
      const readingRef = React.useRef(reading);
      const checkRef = React.useRef(check);
      // 请求发起序号：服务端按请求到达顺序构建读面，序号大即读面新。
      const requestSeq = React.useRef(0);
      // 当前显示的 DevOps 读面由哪一次请求建立；`?refresh=1` 与三源刷新共用这一序。
      const devopsFaceSeq = React.useRef(0);
      const abortRef = React.useRef(null);
      // 宿主/用例可显式给一个更紧的截止时间（默认按 CLI 预算推算）。
      const explicitSourceDeadline = Number(props?.requestDeadlineMs);

      function commitReading(next) {
        const value = typeof next === 'function' ? next(readingRef.current) : next;
        readingRef.current = value;
        setReading(value);
      }

      function commitCheck(next) {
        const value = typeof next === 'function' ? next(checkRef.current) : next;
        checkRef.current = value;
        setCheck(value);
      }

      React.useEffect(() => {
        mounted.current = true;
        // 整个组件生命周期共用一个取消源：卸载时一次 abort，三源并行读都收到。
        abortRef.current = typeof AbortController === 'function' ? new AbortController() : null;
        return () => {
          mounted.current = false;
          const controller = abortRef.current;
          abortRef.current = null;
          if (controller !== null) controller.abort('unmount');
        };
      }, []);

      React.useEffect(() => {
        void load();
      }, []);

      async function load() {
        const token = readSeq.current + 1;
        readSeq.current = token;
        const seq = requestSeq.current + 1;
        requestSeq.current = seq;
        const previous = readingRef.current.sources;
        commitReading({ mode: previous ? 'refreshing' : 'loading', sources: previous, reason: null });
        const sourceDeadline = Number.isFinite(explicitSourceDeadline) && explicitSourceDeadline > 0
          ? explicitSourceDeadline
          : null;
        const [iam, devops, gitee] = await Promise.all([
          readSource(READINESS_ENDPOINTS.iam, { signal: abortRef.current?.signal ?? null, deadlineMs: sourceDeadline }),
          readSource(READINESS_ENDPOINTS.devops, { signal: abortRef.current?.signal ?? null, deadlineMs: sourceDeadline }),
          readSource(READINESS_ENDPOINTS.gitee, { signal: abortRef.current?.signal ?? null, deadlineMs: sourceDeadline }),
        ]);
        if (!mounted.current || token !== readSeq.current) return;
        const fetched = { iam, devops, gitee };
        const sources = [iam, devops, gitee];
        const allFailed = sources.every((source) => !source.ok);
        if (allFailed && previous) {
          // 刷新失败保留旧表：一次网络抖动不该把已有事实擦成空白。
          commitReading({ mode: 'ready', sources: readingRef.current.sources ?? previous, reason: failureCategory(sources) });
          return;
        }
        // 发起得更晚的请求（如本次刷新在途时落地的检查）读面更新，不能被更早发出的回包退回旧代。
        const keepCheckedFace = devopsFaceSeq.current > seq && readingRef.current.sources !== null;
        const applied = keepCheckedFace
          ? { ...fetched, devops: readingRef.current.sources.devops ?? devops }
          : fetched;
        if (!keepCheckedFace && applied.devops.ok) devopsFaceSeq.current = seq;
        commitReading({ mode: 'ready', sources: applied, reason: allFailed ? failureCategory(sources) : null });
        // 读面换代即让旧检查结论过期；回到旧 revision 也不自动复活（AC-9）。
        const latest = checkRef.current;
        const nextRevision = applied.devops.ok && typeof applied.devops.body?.revision === 'string' ? applied.devops.body.revision : null;
        if (latest.basis && nextRevision && latest.basis !== nextRevision && latest.state !== READINESS_STATES.stale) {
          commitCheck({ ...latest, state: READINESS_STATES.stale });
        }
      }

      /** 生效来源：只出"键名: 来源枚举"，不出任何值。 */
      function originsOf(snapshot) {
        const entries = isObject(snapshot?.entries) ? snapshot.entries : {};
        return Object.keys(entries)
          .filter((field) => typeof entries[field]?.origin === 'string')
          .map((field) => `${field}: ${t(`readiness.origin.${originKeyOf(entries[field].origin)}`)}`);
      }

      /**
       * 本机覆盖：只认服务端 layers 投影，不从合并后的 entries.origin 反推。
       * 任一来源没有提供投影时返回 null（未知），由调用方显示「未提供」，不猜。
       */
      function localOverrides(devops, gitee) {
        // `LAYERS_UNAVAILABLE` 说明服务端也拿不到配置层，此时空数组不是"没有覆盖"，而是"不知道"。
        const projected = (layers) => (layers.missing.includes('LAYERS_UNAVAILABLE') ? null : layers.override);
        const lists = [projected(devopsLayersOf(devops.body)), projected(giteeLayersOf(gitee.body))];
        if (lists.some((list) => list === null)) return null;
        return [...new Set(lists.flat())].sort();
      }

      /** Key 的说明位：只讲"有没有、验没验"；具体原因留给详情。 */
      function keyPhrase(iam, keyState) {
        if (keyState === READINESS_STATES.keyVerified) return t('readiness.key.verified');
        if (keyState === READINESS_STATES.keyUnverified) return t('readiness.key.unverified');
        if (keyState === READINESS_STATES.unconfigured) return t('readiness.key.unconfigured');
        return t(keyReasonKey(iam, keyState));
      }

      function dopPhrase(state, iamNotReady = false) {
        if (iamNotReady) return t('readiness.tools.dop.iamNotReady');
        return state === READINESS_STATES.configured ? t('readiness.tools.dop.ready') : t('readiness.tools.dop.missing');
      }

      function giteePhrase(state, iamNotReady = false) {
        if (iamNotReady) return t('readiness.tools.gitee.iamNotReady');
        return state === READINESS_STATES.configured ? t('readiness.tools.gitee.ready') : t('readiness.tools.gitee.unconfigured');
      }

      function memberTable() {
        const sources = reading.sources ?? {};
        const iam = sources.iam ?? { ok: false, status: 0, body: null };
        const devops = sources.devops ?? { ok: false, status: 0, body: null };
        const gitee = sources.gitee ?? { ok: false, status: 0, body: null };
        const overrides = localOverrides(devops, gitee);
        const identityState = iamStateOf(iam);
        const keyState = keyStateOf(iam);
        const devopsIamNotReady = devops.ok && devops.body?.iamCli?.ready === false;
        const giteeIamNotReady = gitee.ok && gitee.body?.iamCli?.ready === false;
        const devopsState = devops.ok
          ? (devops.body?.ready === true && !devopsIamNotReady ? READINESS_STATES.configured : READINESS_STATES.unconfigured)
          : sourceState(devops);
        const giteeState = gitee.ok
          ? (gitee.body?.ready === true && !giteeIamNotReady ? READINESS_STATES.configured : READINESS_STATES.unconfigured)
          : sourceState(gitee);
        const devopsView = readinessOf(devops.body);

        const identityNext = (() => {
          switch (identityState) {
            case READINESS_STATES.signedOut: return { kind: 'navigate', key: 'readiness.next.signIn' };
            case READINESS_STATES.signedIn: return { kind: 'navigate', key: 'readiness.next.signedIn' };
            case READINESS_STATES.authenticating: return { kind: 'text', key: 'readiness.next.signingIn' };
            case READINESS_STATES.expired: return { kind: 'navigate', key: 'readiness.next.expired' };
            case READINESS_STATES.unreachable: return { kind: 'button', key: 'readiness.next.unreachable', label: 'readiness.action.refresh', onClick: () => void load() };
            case READINESS_STATES.signedOutUnknown: return { kind: 'navigate', key: 'readiness.next.unconfirmed' };
            case READINESS_STATES.missing: return { kind: 'text', key: 'readiness.next.missingPlugin' };
            default: return { kind: 'text', key: 'readiness.next.refresh' };
          }
        })();

        return {
          identity: {
            id: 'identity',
            state: identityState,
            detail: null,
            phrase: t(`readiness.state.${identityState}`),
            next: identityNext,
          },
          key: {
            id: 'key',
            state: keyState,
            detail: keyState === READINESS_STATES.keyVerified ? null : t(keyReasonKey(iam, keyState)),
            phrase: keyPhrase(iam, keyState),
            next: keyState === READINESS_STATES.keyUnverified || keyState === READINESS_STATES.unconfigured
              ? { kind: 'navigate', key: keyState === READINESS_STATES.unconfigured ? 'readiness.next.keyConfigure' : 'readiness.next.keyVerify' }
              : keyState === READINESS_STATES.missing
                ? { kind: 'text', key: 'readiness.next.missingPlugin' }
                : { kind: 'none', key: null },
          },
          device: {
            id: 'device',
            state: overrides === null
              ? READINESS_STATES.unknown
              : overrides.length > 0 ? READINESS_STATES.configured : READINESS_STATES.unconfigured,
            detail: overrides === null
              ? t('readiness.local.unknown')
              : overrides.length > 0
                ? t('readiness.local.keys', { keys: overrides.join('、') })
                : t('readiness.local.none'),
            phrase: null,
            next: { kind: 'none', key: null },
          },
          devops: {
            id: 'devops',
            state: devopsState,
            detail: devops.ok ? null : t(`readiness.state.${sourceState(devops)}`),
            phrase: dopPhrase(devopsState, devopsIamNotReady),
            next: { kind: 'text', key: 'readiness.next.check' },
            layers: devopsLayersOf(devops.body),
            plugin: devopsView?.plugin ?? (isObject(devops.body?.plugin) ? devops.body.plugin : null),
            origins: originsOf(devops.body),
          },
          gitee: {
            id: 'gitee',
            state: giteeState,
            detail: gitee.ok ? null : t(`readiness.state.${sourceState(gitee)}`),
            phrase: giteePhrase(giteeState, giteeIamNotReady),
            // Gitee 一行只答"本页不探测连通性"：分层与来源在 `forge-gitee` 自己的分区里看，
            // 这里再摊一份只会在未配置时印出一排「未知」。
            next: { kind: 'text', key: 'readiness.next.giteeBlocked' },
          },
        };
      }

      /** 组状态取成员最差 tone（warn > quiet > ok，同 tone 取靠前成员）。 */
      const TONE_RANK = { warn: 2, quiet: 1, ok: 0 };
      function worstTone(list) {
        let worst = null;
        for (const member of list) {
          const tone = toneOf(member.state);
          if (worst === null || TONE_RANK[tone] > TONE_RANK[worst]) worst = tone;
        }
        return worst ?? 'quiet';
      }

      function groupTable(members) {
        const devops = members.devops;
        return {
          identity: {
            id: 'identity',
            tone: worstTone([members.identity, members.key]),
            state: members.identity.state,
            detail: members.key.phrase,
            next: members.identity.next,
          },
          tools: {
            id: 'tools',
            tone: worstTone([members.device, devops, members.gitee]),
            state: devops.state,
            detail: `${devops.phrase} · ${members.gitee.phrase}`,
            next: null,
          },
        };
      }

      function summaryOf(members) {
        const pending = [];
        if (members.identity.state !== READINESS_STATES.signedIn) pending.push(members.identity);
        if (members.key.state !== READINESS_STATES.keyVerified) pending.push(members.key);
        if (members.devops.state !== READINESS_STATES.configured) pending.push(members.devops);
        if (members.gitee.state !== READINESS_STATES.configured) pending.push(members.gitee);
        if (pending.length === 0) return `✅ ${t('readiness.summary.ready')}`;
        if (pending.length === 1) return `⚠ 1 项${t('readiness.summary.pending')} · ${pending[0].phrase}`;
        return `⚠ ${pending.length} 项${t('readiness.summary.pending')} · ${t('readiness.summary.hint')}`;
      }

      /** 检查：只打 DevOps 端点，且只有它带 `?refresh=1`（AC-4）。 */
      async function runCheck() {
        const token = checkSeq.current + 1;
        checkSeq.current = token;
        const seq = requestSeq.current + 1;
        requestSeq.current = seq;
        setBusy(true);
        commitCheck({
          state: READINESS_STATES.checking,
          at: null,
          basis: null,
          verdict: null,
          reason: null,
          evidence: null,
          sourceType: null,
        });
        const result = await readSource(refreshUrl(), {
          signal: abortRef.current?.signal ?? null,
          deadlineMs: Number.isFinite(explicitSourceDeadline) && explicitSourceDeadline > 0 ? explicitSourceDeadline : null,
        });
        if (!mounted.current || token !== checkSeq.current) return;
        setBusy(false);
        const at = new Date().toISOString();
        if (!result.ok) {
          const code = CHECK_REASON_OF[errorCode(result.body) ?? ''] ?? null;
          commitCheck({
            state: result.status === 0 ? READINESS_STATES.unknown : READINESS_STATES.fail,
            at,
            basis: null,
            verdict: null,
            reason: code ? `readiness.reason.${code}` : null,
            evidence: null,
            sourceType: null,
          });
          return;
        }
        // 同一次响应既是检查结论也是来源快照：先同步读面，汇总才不会继续写"dop 未找到"（P2）。
        syncDevopsSource(result, seq);
        const view = readinessOf(result.body);
        const basis = typeof result.body?.revision === 'string' ? result.body.revision : null;
        if (!view) {
          commitCheck({
            state: READINESS_STATES.unknown,
            at,
            basis,
            verdict: null,
            reason: 'readiness.evidence.reason.no-evidence',
            evidence: null,
            sourceType: null,
          });
          return;
        }
        commitCheck({
          state: view.verdict === 'pass' ? READINESS_STATES.pass : view.verdict === 'fail' ? READINESS_STATES.fail : READINESS_STATES.unknown,
          at,
          basis: basis ?? view.revision,
          verdict: view.verdict,
          reason: view.reason ? `readiness.evidence.reason.${view.reason}` : null,
          evidence: view.evidence,
          sourceType: view.sourceType,
        });
      }

      /** 把检查重建后的 DevOps 读面并入来源快照；首屏未就绪时由 load 统一上屏。 */
      function syncDevopsSource(result, seq) {
        const latest = readingRef.current;
        if (!latest.sources || !result.ok) return;
        devopsFaceSeq.current = seq;
        commitReading({
          mode: latest.mode,
          sources: { ...latest.sources, devops: result },
        });
      }

      function checkDetailOf(value) {
        // D-1：未检查是一行状态，不能与检查结果的「未执行」同词（四层证据另有「未执行」）。
        if (value.state === READINESS_STATES.unchecked) return t('readiness.state.unchecked');
        const state = t(`readiness.state.${value.state}`);
        if (value.state === READINESS_STATES.checking) return `${state} · ${t('readiness.next.check')}`;
        const time = value.at ? formatTime(value.at) : '—';
        if (value.reason) return `${state} · ${t(value.reason)} · ${time}`;
        return t('check.at', { state, time });
      }

      function evidenceNode(item) {
        const stateKey = item.state === EVIDENCE_STATES.notRun ? 'notRun' : item.state;
        return h(
          'li',
          { className: 'fdv-evidence-row', key: item.id },
          h('span', { className: 'fdv-evidence-layer' }, t(`readiness.evidence.layer.${item.id}`)),
          h(Tag, { tone: item.state === EVIDENCE_STATES.pass ? 'ok' : item.state === EVIDENCE_STATES.fail ? 'warn' : 'quiet' }, t(`readiness.evidence.state.${stateKey}`)),
          item.reason && item.state !== EVIDENCE_STATES.pass
            ? h('span', { className: 'fdv-evidence-reason' }, t(`readiness.evidence.reason.${item.reason}`))
            : null,
          item.basis ? h('span', { className: 'fdv-evidence-basis' }, t(`readiness.evidence.basis.${item.basis}`)) : null,
        );
      }

      function checkPanel() {
        const items = [
          ['readiness.check.item.revision', check.basis ? shortRevision(check.basis) : t('readiness.state.unknown')],
          ['readiness.check.item.time', check.at ? formatTime(check.at) : '—'],
          ['readiness.check.item.object', 'DevOps'],
          ['readiness.check.item.sourceType', check.sourceType
            ? t(`readiness.check.sourceType.${check.sourceType}`)
            : t('readiness.check.sourceType.unknown')],
        ];
        const evidence = check.evidence ?? EVIDENCE_LAYERS.map((id) => ({
          id,
          state: EVIDENCE_STATES.notRun,
          reason: 'no-evidence',
          basis: null,
        }));
        return h(
          'div',
          { className: 'fdv-check', key: 'check' },
          h('div', { className: 'fdv-check-grid' }, items.map(([labelKey, value]) =>
            h('div', { className: 'fdv-check-item', key: labelKey },
              h('span', { className: 'fdv-check-label' }, t(labelKey)),
              h('span', { className: 'fdv-check-value' }, value)))),
          h('ul', { className: 'fdv-evidence' }, evidence.map(evidenceNode)),
          h(
            'div',
            { className: 'fdv-check-footer' },
            h(
              'span',
              { className: 'fdv-note', role: 'status', 'aria-live': 'polite' },
              `${t('receipt.check', { state: checkDetailOf(check) })}`,
            ),
          ),
        );
      }

      function layersNode(row) {
        const layers = row.layers;
        const keyList = (list) => (list === null ? t('readiness.origin.unknown') : list.length === 0 ? '—' : list.join('、'));
        const plugin = row.plugin;
        return h(
          'details',
          { className: 'fdv-details', key: `${row.id}-layers` },
          h('summary', { className: 'fdv-summary' }, t('readiness.layers.title')),
          h(
            'div',
            { className: 'fdv-details-body' },
            row.origins && row.origins.length > 0
              ? h('div', { className: 'fdv-layer-line' },
                h('span', { className: 'fdv-layer-label' }, t('readiness.layers.origin')),
                h('span', { className: 'fdv-layer-value' }, row.origins.join('、')))
              : null,
            h('div', { className: 'fdv-layer-line' },
              h('span', { className: 'fdv-layer-label' }, t('readiness.layers.inherited')),
              h('span', { className: 'fdv-layer-value' }, keyList(layers.inherited))),
            h('div', { className: 'fdv-layer-line' },
              h('span', { className: 'fdv-layer-label' }, t('readiness.layers.override')),
              h('span', { className: 'fdv-layer-value' }, keyList(layers.override))),
            h('div', { className: 'fdv-layer-line' },
              h('span', { className: 'fdv-layer-label' }, t('readiness.layers.effective')),
              h('span', { className: 'fdv-layer-value' }, `${keyList(layers.effective)}${layers.revision ? ` · ${shortRevision(layers.revision)}` : ''}`)),
            plugin && typeof plugin.name === 'string'
              ? h('div', { className: 'fdv-layer-line' },
                h('span', { className: 'fdv-layer-label' }, t(`readiness.row.${row.id}`)),
                h('span', { className: 'fdv-layer-value' }, `${plugin.name} · ${typeof plugin.version === 'string' ? plugin.version : t('readiness.plugin.unknown')}`))
              : null,
            layers.missing.length > 0
              ? h('div', { className: 'fdv-layer-line' },
                h('span', { className: 'fdv-layer-label' }, t('readiness.layers.title')),
                h('span', { className: 'fdv-layer-value' }, layers.missing.map((code) => t(`readiness.layers.reason.${code}`)).join('；')))
              : null,
          ),
        );
      }

      function detailLine(text, key) {
        return h('span', { className: 'fdv-detail-text', key }, text);
      }

      /** 详情成员：三层来源、插件名与版本、检查四项与四层证据都挂在这里。 */
      function memberNode(member) {
        const nextText = member.next && member.next.kind !== 'none'
          ? `${t(member.next.key)}${member.next.kind === 'text' ? '' : ` · ${t('readiness.nav.guide')}`}`
          : null;
        return h(
          'div',
          { className: 'fdv-detail-line', key: member.id, 'data-member': member.id },
          h('span', { className: 'fdv-detail-label' }, t(`readiness.row.${member.id}`)),
          h(Tag, { tone: toneOf(member.state) }, t(`readiness.state.${member.state}`)),
          member.detail ? h('span', { className: 'fdv-detail-text' }, member.detail) : null,
          nextText && member.id !== 'identity' ? h('span', { className: 'fdv-next' }, nextText) : null,
          member.layers ? layersNode(member) : null,
          member.id === 'devops' ? checkPanel() : null,
        );
      }

      function detailsNode(groupId, members) {
        const body = [];
        if (groupId === 'identity') body.push(detailLine(t('readiness.detail.public'), 'public'));
        for (const member of READINESS_GROUP_MEMBERS[groupId].map((id) => members[id])) {
          body.push(memberNode(member));
        }
        if (groupId === 'identity' && members.identity.next && members.identity.next.kind !== 'none') {
          body.push(detailLine(
            `${t(members.identity.next.key)}${members.identity.next.kind === 'text' ? '' : ` · ${t('readiness.nav.guide')}`}`,
            'identity-next',
          ));
        }
        return h(
          'details',
          { className: 'fdv-details', key: 'details' },
          h('summary', { className: 'fdv-summary' }, t('readiness.detail.title')),
          h('div', { className: 'fdv-details-body' }, body),
        );
      }

      /** 身份组：可导航时给按钮，不可达时保留「重新检查」并把账号页文字入口留在详情。 */
      function identityActions(group) {
        const next = group.next;
        if (!next) return null;
        if (next.kind === 'navigate' && navigate) {
          return h(
            'button',
            { type: 'button', className: 'fdv-btn', key: 'account', onClick: () => navigate(SECTION_FORGE_IAM) },
            t('readiness.action.openAccount'),
          );
        }
        if (next.kind === 'button') {
          return h(
            'button',
            { type: 'button', className: 'fdv-btn', key: 'retry', disabled: busy, onClick: next.onClick },
            t(next.label),
          );
        }
        return null;
      }

      function toolsActions() {
        return [
          h(
            'button',
            { type: 'button', className: 'fdv-btn', key: 'check', disabled: busy, onClick: () => void runCheck() },
            busy ? t('readiness.action.check.busy') : t('readiness.action.check'),
          ),
        ];
      }

      if (reading.mode === 'loading' && !reading.sources) {
        return h(
          'div',
          { className: 'fdv-root' },
          h('h2', { className: 'fdv-page-title' }, t('readiness.title')),
          h(
            'div',
            { className: 'fdv-surface' },
            h(Skeleton, { key: 'skeleton' }),
            h('p', { className: 'fdv-note', role: 'status', 'aria-live': 'polite' }, t('readiness.loading')),
          ),
        );
      }

      const members = memberTable();
      const groups = groupTable(members);

      const rowNode = (groupId) => {
        const group = groups[groupId];
        return h(
          'div',
          { className: 'fdv-row', key: groupId, 'data-group': groupId },
          h('span', { className: 'fdv-row-label' }, t(`readiness.row.${groupId}`)),
          h(
            'div',
            { className: 'fdv-row-main' },
            h(
              'span',
              { className: 'fdv-row-state' },
              h(Tag, { tone: group.tone }, t(`readiness.state.${group.state}`)),
              h('span', { className: 'fdv-row-detail' }, ` · ${group.detail}`),
            ),
            h('span', { className: 'fdv-row-actions' }, groupId === 'identity' ? identityActions(group) : toolsActions()),
          ),
          detailsNode(groupId, members),
        );
      };

      return h(
        'div',
        { className: 'fdv-root', 'aria-busy': reading.mode === 'refreshing' ? 'true' : undefined },
        h('h2', { className: 'fdv-page-title' }, t('readiness.title')),
        h(
          'div',
          { className: 'fdv-surface' },
          h(
            'div',
            { className: 'fdv-summary-row' },
            h('span', { className: 'fdv-avatar', 'aria-hidden': 'true' }, h(ShieldIcon)),
            h('span', { className: 'fdv-summary-text', role: 'status', 'aria-live': 'polite' }, summaryOf(members)),
            h(
              'button',
              { type: 'button', className: 'fdv-btn', disabled: busy, onClick: () => void load() },
              t('readiness.action.refresh'),
            ),
          ),
          h('div', { className: 'fdv-group' }, READINESS_GROUPS.map(rowNode)),
          reading.reason
            ? h('p', { className: 'fdv-note fdv-note-error', role: 'status' }, t('readiness.failed', { reason: t(`readiness.state.${reading.reason}`) }))
            : null,
        ),
        h('p', { className: 'fdv-footer fdv-disclaimer', key: 'footer' }, t('readiness.footer')),
      );
    }

    /* ------------------------------------------------------------------ *
     * 页面编排                                                            *
     * ------------------------------------------------------------------ */

    /**
     * 设置面板分区：读快照 → 只读展示 → 覆盖/重置 → 校验 → 保存。
     * 状态机：loading → form | degraded | error；form 内 idle → checking / saving。
     */
    function DevopsSection(props) {
      const t = props.t;
      const [view, setView] = React.useState({ mode: 'loading', snapshot: null, reason: null });
      const [staged, setStaged] = React.useState({});
      const [errors, setErrors] = React.useState({});
      const [phase, setPhase] = React.useState('idle');
      const [notice, setNotice] = React.useState(null);
      const [editing, setEditing] = React.useState({});
      const [expanded, setExpanded] = React.useState({});
      const [steady, setSteady] = React.useState(false);
      // 回执只讲一句：保存成功与否，以及服务端是否声明生效（缺 `applied` 就是「未知」）。
      const [receipt, setReceipt] = React.useState(null);
      const [checkedAt, setCheckedAt] = React.useState(null);
      // 启动自检（r18）：结论只描述"这一次点击"，入口一变就作废（`applySnapshot` 里清空）。
      const [selfCheck, setSelfCheck] = React.useState(null);
      const [selfCheckPhase, setSelfCheckPhase] = React.useState('idle');

      const mounted = React.useRef(true);
      const snapshotRef = React.useRef(null);
      const paths = React.useRef(null);
      const nodes = React.useRef({});
      const nodeRefs = React.useRef({});
      const pendingFocus = React.useRef('');
      // 宿主/用例可显式给一个更紧的截止时间（默认按配置里的 CLI 预算推算）。
      const explicitDeadline = Number(props?.requestDeadlineMs);
      const abortRef = React.useRef(null);
      const pendingRecheck = React.useRef(false);

      React.useEffect(() => {
        mounted.current = true;
        // 整个组件生命周期共用一个取消源：卸载时一次 abort，所有在途请求都收到。
        abortRef.current = typeof AbortController === 'function' ? new AbortController() : null;
        return () => {
          mounted.current = false;
          const pending = abortRef.current;
          abortRef.current = null;
          if (pending !== null) pending.abort('unmount');
        };
      }, []);

      React.useEffect(() => {
        void load(false);
      }, []);

      // 焦点移到第一个非法字段（blur 校验与 422 共用一条通道）。
      React.useEffect(() => {
        const field = pendingFocus.current;
        if (!field) return;
        pendingFocus.current = '';
        const node = nodes.current[field];
        if (node && typeof node.focus === 'function') node.focus();
      }, [errors]);

      /** 每个字段一个稳定的 ref 回调，避免每次渲染重挂。 */
      function inputRef(field) {
        if (!nodeRefs.current[field]) {
          nodeRefs.current[field] = (node) => {
            nodes.current[field] = node;
          };
        }
        return nodeRefs.current[field];
      }

      /** 焦点移到第一个非法字段（只在页面可见的两键里找，别为隐藏键聚焦一个不存在的输入框）。 */
      function focusFirst(map) {
        for (const field of PAGE_FIELDS) {
          if (Object.prototype.hasOwnProperty.call(map, field)) {
            pendingFocus.current = field;
            return;
          }
        }
      }

      function applySnapshot(snapshot) {
        snapshotRef.current = snapshot;
        // 入口换了（保存/刷新/重扫）→ 上一次自检结论不再描述当前入口，直接作废而不是留在屏上骗人。
        // 迟到的响应也走同一口径：回包时用 `entryPathOf('dopBin')` 与发起时的值比对（见 runSelfCheck）。
        setSelfCheck(null);
        const writable = !(snapshot.writable && snapshot.writable.ok === false);
        setView({ mode: writable ? 'form' : 'degraded', snapshot, reason: snapshot.reason ?? null });
      }

      /** 当前**生效**的入口路径（保存进来的那条，不是输入框里的草稿）。 */
      function entryPathOf(field) {
        const path = snapshotRef.current?.entries?.[field]?.path;
        return typeof path === 'string' ? path : null;
      }

      /** 草稿里改了入口但还没保存：此时自检测的仍是旧的已保存值，先说清楚，别给假结论。 */
      function entryDraftDirty() {
        return editing.dopBin === true && isChanged('dopBin', staged.dopBin);
      }

      function originOf(field) {
        return snapshotRef.current?.entries?.[field]?.origin ?? 'missing';
      }

      /** 判断一个 staged 值是否真的与用户层现值不同（等值噪声不提交，AC-7）。 */
      function isChanged(field, value) {
        const entry = snapshotRef.current?.entries?.[field];
        const base = originOf(field) === 'config' ? effectiveValue(field, entry) : '';
        return normalize(value) !== base;
      }

      async function readJson(response) {
        try {
          return await response.json();
        } catch {
          return null;
        }
      }

      async function readCli(refresh, { signal = null, deadlineMs = null } = {}) {
        const outcome = await fetchWithDeadline(
          refresh ? refreshUrl() : CLI_ENDPOINT,
          { headers: READ_HEADERS, cache: 'no-store' },
          { deadlineMs: Number.isFinite(deadlineMs) && deadlineMs > 0 ? deadlineMs : requestDeadlineOf(null), signal },
        );
        if (outcome.kind === 'aborted') return { ok: false, aborted: true, reason: t('error.load') };
        if (outcome.kind === 'timeout') return { ok: false, timeout: true, reason: t('error.readTimeout') };
        if (outcome.kind !== 'ok') return { ok: false, reason: t('error.load') };
        try {
          const response = outcome.response;
          const body = await readJson(response);
          if (!response.ok) return { ok: false, reason: errorCode(body) ?? `HTTP ${response.status}` };
          if (!body || typeof body !== 'object' || !body.entries) return { ok: false, reason: t('error.load') };
          return { ok: true, snapshot: body };
        } catch {
          return { ok: false, reason: t('error.load') };
        }
      }

      /** 读快照；refresh=1 是页面唯一会触发重新扫描的动作（AC-4）。 */
      async function load(refresh) {
        setPhase(refresh ? 'checking' : 'loading');
        if (!refresh) setSteady(false);
        const result = await readCli(refresh, {
          signal: abortRef.current?.signal ?? null,
          deadlineMs: Number.isFinite(explicitDeadline) && explicitDeadline > 0
            ? explicitDeadline
            : requestDeadlineOf(snapshotRef.current),
        });
        if (!mounted.current || result.aborted === true) return;
        setPhase('idle');
        if (!result.ok) {
          // 回查没有拿到结果：不能让「待确认」标记留到下一次成功刷新时误报。
          pendingRecheck.current = false;
          if (snapshotRef.current) {
            setNotice({ kind: 'failed', text: t('saveFailed', { reason: result.reason }) });
            return;
          }
          setView({ mode: 'error', snapshot: null, reason: result.reason });
          return;
        }
        const snapshot = result.snapshot;
        const next = {
          dop: normalize(snapshot.entries?.dopBin?.path),
        };
        const unchanged = refresh && paths.current !== null && paths.current.dop === next.dop;
        paths.current = next;
        if (!mounted.current) return;
        applySnapshot(snapshot);
        setSteady(refresh && unchanged);
        if (refresh) setCheckedAt(new Date().toISOString());
        setReceipt(null);
        if (pendingRecheck.current) {
          pendingRecheck.current = false;
          setNotice({ kind: 'pending', text: t('savePending') });
        } else {
          setNotice(null);
        }
      }

      /**
       * 启动自检（r18，用户点击）：POST 一次固定 `--version`，把"这个入口能不能启动"当场问出来。
       *
       * 为什么不让页面自己去判：页面只拿得到路径字符串，"能不能 exec"取决于形态（`.exe` vs
       * `.cmd`/`.ps1`/无后缀 shim）与包内原生程序是否存在——这两件事都在宿主侧判定，页面复算
       * 就会再长出第二份规则（r8 的教训）。因此这里只发一次请求、显示一次结论。
       *
       * 200 只表示"自检跑完了"，入口能不能用看报告里的 `ok`/`reason`；失败也走同一条通道，
       * 不再有"HTTP 失败 = 入口坏"的混淆。
       */
      async function runSelfCheck() {
        if (selfCheckPhase === 'running' || entryDraftDirty()) return;
        // 记下这次检查的是哪条入口：等待期间用户可能保存/重扫到别的入口，
        // 迟到的回包若与新入口不符就必须丢掉——宁可没结论，也不能拿旧结论冒充当前状态。
        const testedPath = entryPathOf('dopBin');
        setSelfCheckPhase('running');
        setSelfCheck(null);
        try {
          const response = await fetch(SELFCHECK_ENDPOINT, {
            method: 'POST',
            headers: REQUEST_HEADERS,
            body: '{}',
          });
          const body = await readJson(response);
          if (!mounted.current) return;
          setSelfCheckPhase('idle');
          if (entryPathOf('dopBin') !== testedPath) return;
          const report = body && typeof body === 'object' && body.selfcheck && typeof body.selfcheck === 'object'
            ? body.selfcheck
            : null;
          setSelfCheck(report === null ? { kind: 'failed', text: t('selfcheck.fail.spawnFailed') } : selfCheckSentence(report));
        } catch {
          if (!mounted.current) return;
          setSelfCheckPhase('idle');
          setSelfCheck({ kind: 'failed', text: t('selfcheck.fail.spawnFailed') });
        }
      }

      /** 自检报告 → 一句话：只显示人能看懂的部分，原因码不上屏（与保存回执同一口径）。 */
      function selfCheckSentence(report) {
        if (report.ok === true) {
          const output = normalize(report.output);
          return { kind: 'passed', text: output === '' ? t('selfcheck.pass.bare') : t('selfcheck.pass', { output }) };
        }
        if (report.reason === 'no-entry') return { kind: 'failed', text: t('selfcheck.fail.noEntry') };
        if (report.reason === 'not-spawnable') return { kind: 'failed', text: t('selfcheck.fail.notSpawnable') };
        if (report.reason === 'timed-out') return { kind: 'failed', text: t('selfcheck.fail.timedOut') };
        if (report.reason === 'nonzero-exit') {
          return { kind: 'failed', text: t('selfcheck.fail.nonzero', { code: String(report.exitCode) }) };
        }
        return { kind: 'failed', text: t('selfcheck.fail.spawnFailed') };
      }

      function takeOver(field) {
        // 预填当前生效值（可能是环境变量或发现命中），让用户从真实值改，而不是从空白猜。
        const current = effectiveValue(field, snapshotRef.current?.entries?.[field]);
        setStaged((prev) => ({ ...prev, [field]: current }));
        setEditing((prev) => ({ ...prev, [field]: true }));
        setErrors((prev) => omit(prev, field));
        setReceipt(null);
        if (field === 'dopBin') setSelfCheck(null);
        setNotice(null);
      }

      function resetToAuto(field) {
        setStaged((prev) => ({ ...prev, [field]: null }));
        setEditing((prev) => ({ ...prev, [field]: false }));
        setErrors((prev) => omit(prev, field));
        setReceipt(null);
        setNotice(null);
      }

      /** 输入即写 staged；只有已经出错的字段才边输边复验。 */
      function onInput(field, value) {
        setStaged((prev) => ({ ...prev, [field]: value }));
        setErrors((prev) => {
          if (!Object.prototype.hasOwnProperty.call(prev, field)) return prev;
          const key = validateField(field, value);
          return key ? { ...prev, [field]: t(key) } : omit(prev, field);
        });
        setReceipt(null);
        setNotice(null);
        // 改了入口草稿 → 屏上那条自检结论已不对应当前输入，先撤掉（保存后再测）。
        if (field === 'dopBin') setSelfCheck(null);
      }

      function onBlur(field) {
        if (!Object.prototype.hasOwnProperty.call(staged, field)) return;
        const key = validateField(field, staged[field]);
        setErrors((prev) => (key ? { ...prev, [field]: t(key) } : omit(prev, field)));
      }

      function toggleCandidates(field) {
        setExpanded((prev) => ({ ...prev, [field]: prev[field] !== true }));
      }

      /** 保存：只提交真正变化的键（且只可能是 PAGE_FIELDS 两键）；空值转 null（= 清除该层，回落下一层）。 */
      async function save() {
        const snapshot = snapshotRef.current;
        if (!snapshot) return;
        const fields = {};
        for (const field of PAGE_FIELDS) {
          if (!Object.prototype.hasOwnProperty.call(staged, field)) continue;
          if (!isChanged(field, staged[field])) continue;
          fields[field] = payloadValue(field, staged[field]);
        }
        if (Object.keys(fields).length === 0) return;

        const local = {};
        for (const field of Object.keys(fields)) {
          const key = validateField(field, fields[field]);
          if (key) local[field] = t(key);
        }
        if (Object.keys(local).length > 0) {
          focusFirst(local);
          setErrors(local);
          setNotice(null);
          return;
        }

        setErrors({});
        setPhase('saving');
        setNotice(null);
        try {
          const outcome = await fetchWithDeadline(
            CLI_ENDPOINT,
            {
              method: 'POST',
              headers: REQUEST_HEADERS,
              body: JSON.stringify({ revision: snapshot.revision ?? '', fields }),
            },
            { deadlineMs: Number.isFinite(explicitDeadline) && explicitDeadline > 0 ? explicitDeadline : requestDeadlineOf(snapshot), signal: abortRef.current?.signal ?? null },
          );
          if (!mounted.current) return;
          if (outcome.kind === 'aborted') return; // 卸载取消：不写状态
          if (outcome.kind === 'timeout') {
            // 写请求超时 = 结果未知：不重放、不清草稿，先回查一次再让用户确认。
            // 回查期间保持忙碌（load(true) 会进入 checking），避免拿旧 revision 立刻重提。
            pendingRecheck.current = true;
            setNotice({ kind: 'pending', text: t('savePending') });
            void load(true);
            return;
          }
          if (outcome.kind !== 'ok') throw outcome.cause ?? new Error('REQUEST_FAILED');
          const response = outcome.response;
          const body = await readJson(response);
          setPhase('idle');
          if (response.ok && body && body.snapshot) {
            applySnapshot(body.snapshot);
            setSteady(false);
            setStaged({});
            setEditing({});
            setExpanded({});
            setErrors({});
            // 只记录服务端给的 `applied`：没有这个键就是"未知"，页面不替它编一个"已生效"。
            setReceipt({ applied: body.applied ?? null });
            setNotice(null);
            return;
          }
          const failure = errorCode(body) ?? `HTTP ${response.status}`;
          if (response.status === 409) {
            // 保留 staged：用户填的东西不能因为别人改了配置就被清空。
            setNotice({ kind: 'conflict', text: t('saveFailedStale'), refresh: true });
            return;
          }
          if (response.status === 422) {
            const returned = body && typeof body.errors === 'object' && body.errors !== null ? body.errors : {};
            const serverErrors = {};
            for (const field of Object.keys(returned)) {
              // 只映射页面可见的两键：隐藏键没有输入框，为一个不存在的字段画红字就是"幽灵字段"。
              if (PAGE_FIELDS.includes(field)) serverErrors[field] = fieldMessage(t, returned[field]);
            }
            if (Object.keys(serverErrors).length > 0) {
              focusFirst(serverErrors);
              setErrors(serverErrors);
              return;
            }
            // 422 却只带回隐藏键的原因（页面根本不发送它们）：原因折进 footer 兜底，
            // 这样"服务端比页面更严"仍然可见，而页面不会造出不可见字段。
            setNotice({ kind: 'failed', text: t('saveFailed', { reason: errorCode(body) ?? 'CLI_CONFIG_INVALID' }) });
            return;
          }
          setNotice({
            kind: 'failed',
            text: t('saveFailed', { reason: failure === 'CLI_CONFIG_UNAVAILABLE' ? t('unavailable.title') : failure }),
          });
        } catch (error) {
          if (!mounted.current) return;
          setPhase('idle');
          setNotice({ kind: 'failed', text: t('saveFailed', { reason: error && error.message ? error.message : t('error.load') }) });
        }
      }

      /* -------------------------------- 渲染 -------------------------------- */

      const snapshot = view.snapshot;
      const entries = (snapshot && snapshot.entries) || {};
      const changed = snapshot ? PAGE_FIELDS.filter((field) => Object.prototype.hasOwnProperty.call(staged, field) && isChanged(field, staged[field])) : [];
      const dirty = changed.length > 0;

      function statusView() {
        if (view.mode === 'loading' || phase === 'checking') return { tone: 'idle', text: t('status.checking') };
        if (view.mode === 'error') return { tone: 'unavailable', text: t('status.unavailable', { reason: view.reason ?? t('error.load') }) };
        if (!snapshot || snapshot.ready !== true) {
          return { tone: 'missing', text: t('status.missing', { cli: 'dop' }) };
        }
        if (snapshot.iamCli?.ready === false) {
          return { tone: 'missing', text: t('status.iamNotReady') };
        }
        const text = t('status.ready');
        return { tone: 'ready', text: steady ? `${text} · ${t('status.unchanged')}` : text };
      }

      const status = statusView();

      /** 超时按人类单位展示（字段值仍是毫秒）：20000 → 「20 秒（默认）」，覆盖值 → 「45 秒」。 */
      function timeoutText(field, ms) {
        const value = Number(ms);
        if (!Number.isFinite(value) || value <= 0) return t('field.timeoutMs.default');
        if (originOf(field) !== 'config' && value === 20000) return t('field.timeoutMs.default');
        return value % 1000 === 0
          ? t('field.timeoutMs.seconds', { ms: value, seconds: value / 1000 })
          : t('field.timeoutMs.millis', { ms: value });
      }

      /** 超时行（第二行）：值来自 staged，生效值走 placeholder。 */
      function timeoutField() {
        const field = 'timeoutMs';
        const entry = entries[field] ?? {};
        const stagedValue = Object.prototype.hasOwnProperty.call(staged, field) ? normalize(staged[field]) : '';
        const live = effectiveValue(field, entry);
        return h(TimeoutField, {
          key: 'scalar',
          t,
          field,
          label: t('field.timeoutMs'),
          hint: t('field.timeoutMs.hint'),
          placeholder: timeoutText(field, live),
          value: stagedValue,
          error: errors[field] ?? null,
          locked,
          inputRef: inputRef(field),
          onChange: (next) => onInput(field, next),
          onBlur: () => onBlur(field),
        });
      }

      const cardHeader = h(
        'div',
        { className: 'fdv-card-header', key: 'header' },
        h('span', { className: 'fdv-avatar', 'aria-hidden': 'true' }, h(TerminalIcon)),
        h(
          'div',
          { className: 'fdv-card-head-text' },
          h('h2', { className: 'fdv-title', key: 'title' }, t('title')),
          h('p', { className: 'fdv-intro', key: 'intro' }, t('intro')),
        ),
      );

      const children = [
        cardHeader,
        h(StatusLine, { key: 'status', t, tone: status.tone, text: status.text }),
      ];

      if (view.mode === 'loading') {
        children.push(h(Skeleton, { key: 'skeleton' }));
        return h('div', { className: 'fdv-root' }, h('div', { className: 'fdv-surface' }, children));
      }

      // 写面缺失（configEditor 未挂载 / profile 无可写条目）：读面照常，字段降级只读（不关页面）。
      const locked = view.mode !== 'form';

      if (view.mode === 'error') {
        children.push(h(UnavailableNote, { key: 'unavailable', t }));
        return h('div', { className: 'fdv-root' }, h('div', { className: 'fdv-surface' }, children));
      }

      children.push(
        h(
          'div',
          { className: 'fdv-cards', key: 'cards' },
          ENTRY_FIELDS.map((field, index) =>
            h(CliEntryField, {
              key: field,
              t,
              field,
              entry: entries[field] ?? {},
              tool: TOOL_OF_FIELD[field],
              staged: Object.prototype.hasOwnProperty.call(staged, field) ? staged[field] : undefined,
              editing: editing[field] === true,
              reset: Object.prototype.hasOwnProperty.call(staged, field) && staged[field] === null,
              expanded: expanded[field] === true,
              error: errors[field] ?? null,
              first: index === 0,
              locked,
              inputRef: inputRef(field),
              onTakeOver: () => takeOver(field),
              onReset: () => resetToAuto(field),
              onToggle: () => toggleCandidates(field),
              onInput: (next) => onInput(field, next),
              onBlur: () => onBlur(field),
            }),
          ),
        ),
      );

      // 第二行：超时（单行 .fdv-scalar）。页面只有两行一列，行间只有一条 .5px 分隔线。
      children.push(timeoutField());

      const draftDirty = entryDraftDirty();

      // 入口自检（r18）：就放在入口卡下面——"我配的这条路径到底能不能启动"是和路径同一件事。
      // 只读页面（locked）不提供按钮：自检会启动子进程，而改不了配置的页面上它只会制造困惑。
      children.push(
        h(
          'div',
          { className: 'fdv-selfcheck', key: 'selfcheck' },
          h(
            'button',
            {
              type: 'button',
              className: 'fdv-btn fdv-btn-md',
              disabled: locked || selfCheckPhase === 'running' || !snapshot || draftDirty,
              title: draftDirty ? t('selfcheck.needSave') : undefined,
              onClick: () => {
                if (!locked && selfCheckPhase !== 'running' && !draftDirty) void runSelfCheck();
              },
            },
            selfCheckPhase === 'running' ? t('selfcheck.busy') : t('selfcheck.action'),
          ),
          h(
            'span',
            { className: 'fdv-hint', role: 'status', 'aria-live': 'polite' },
            draftDirty ? t('selfcheck.needSave') : selfCheck ? selfCheck.text : t('selfcheck.hint'),
          ),
        ),
      );

      const noteTone = notice && (notice.kind === 'failed' || notice.kind === 'conflict')
        ? ' fdv-note-error'
        : (!notice && phase !== 'saving' && dirty ? ' fdv-note-dirty' : '');
      /** 回执一句：保存态优先，其次才是失败原因；不再为「应用」单开一行假状态。 */
      const receiptSentence = (() => {
        if (notice) return notice.text;
        if (phase === 'saving') return t('saving');
        if (dirty) return t('receipt.unsaved');
        if (!receipt) return '';
        const applied = receipt.applied;
        if (applied === null || typeof applied !== 'object') return t('receipt.appliedUnknown');
        // 三态：已生效 / 合法清除（本机已无入口，不再说「已生效」）/ 其余按原因。
        if (applied.ok === true) return applied.active === false ? t('receipt.cleared') : t('receipt.saved');
        // 「宿主注入、无法确认」是未知，不是未生效：DESIGN §6 第四态，不复用 notApplied。
        if (applied.reason === 'CLI_APPLY_UNVERIFIED') {
          return t('receipt.unverified', { reason: t('receipt.reason.apply-unverified') });
        }
        // 原因码只给排查用，不上屏：页面只说人能看懂的那部分。
        const plain = applied.reason === 'CLI_REBUILD_FAILED'
          ? t('receipt.reason.rebuildFailed')
          : applied.reason === 'CLI_CONFIG_INVALID'
            ? t('receipt.reason.configInvalid')
            : t('receipt.reason.unknown');
        return t('receipt.notApplied', { reason: plain });
      })();

      children.push(
        locked
          ? h(UnavailableNote, { key: 'unavailable', t })
          : h(
              'div',
              { className: 'fdv-footer', key: 'footer' },
              h(
                'div',
                { className: 'fdv-receipt', key: 'receipt' },
                h(
                  'span',
                  { className: `fdv-note${noteTone}`, role: 'status', 'aria-live': 'polite' },
                  receiptSentence,
                  notice && notice.refresh
                    ? h(
                        'button',
                        { type: 'button', className: 'fdv-btn fdv-note-action', onClick: () => void load(true) },
                        t('action.refresh'),
                      )
                    : null,
                ),
                h(
                  'span',
                  { className: 'fdv-receipt-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'fdv-btn fdv-btn-md',
                      disabled: phase === 'checking',
                      onClick: () => {
                        if (phase !== 'checking') void load(true);
                      },
                    },
                    phase === 'checking' ? t('action.check.busy') : t('action.check'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'fdv-primary',
                      disabled: !dirty || phase !== 'idle',
                      onClick: () => void save(),
                    },
                    phase === 'saving' ? t('saving') : t('save'),
                  ),
                ),
              ),
              h('p', { className: 'fdv-receipt-hint', key: 'saveHint' }, t('receipt.saveHint')),
              h('p', { className: 'fdv-receipt-hint', key: 'checkHint' }, t('receipt.checkHint')),
              checkedAt
                ? h(
                    'p',
                    { className: 'fdv-receipt-hint', key: 'checkResult', role: 'status' },
                    t('receipt.check', {
                      state: `${snapshot && snapshot.ready === true ? (snapshot.iamCli?.ready === false ? t('status.iamNotReady') : t('status.ready')) : t('status.missing', { cli: 'dop' })} · ${formatTime(checkedAt)}`,
                    }),
                  )
                : null,
            ),
        h(DevopsCredentialItem, { key: 'credential', t }),
      );

      return h('div', { className: 'fdv-root' }, h('div', { className: 'fdv-surface' }, children));
    }

    /* ------------------------------------------------------------------ *
     * 装配                                                                *
     * ------------------------------------------------------------------ */

    /**
     * 注入一次全局样式（重复挂载复用同一 tag，卸载时移除）。
     *
     * **返回值必须是 disposer 或 null**：`ctx.effect` 的回调只接受
     * 函数 / null / Promise / 可迭代——返回 `<style>` 元素会抛
     * `TypeError: Invalid effect`，让整条 entry 不激活（真实浏览器首挂载必现，
     * 页面报 "web boot: 1 entry did not activate / @heluo/forge-plugin-devops: failed"；
     * Node 离线测不到：无 document 走 `return null` 合法分支）。
     * 既有 tag 由别处（同插件重复挂载）创建时不接管，返回 null 即不代其释放。
     */
    function ensureStyle() {
      if (typeof document === 'undefined') return null;
      const existing = document.querySelector(`style[data-plugin-css="${CSS_TAG_ID}"]`);
      if (existing) return null;
      const tag = document.createElement('style');
      tag.dataset.plugin = '@heluo/forge-plugin-devops';
      tag.dataset.pluginCss = CSS_TAG_ID;
      tag.textContent = CSS;
      document.head.appendChild(tag);
      return () => tag.remove();
    }

    /**
     * 宿主设置页的分区切换能力探测（AC-1）：能探测到才给按钮，探测不到就退回文字指引。
     * 宿主 API 未在真实环境核验（NOT RUN-7），所以只做能力探测，不猜路由、不伪造跳转。
     */
    function sectionNavigatorOf(ctx) {
      const candidates = [];
      try {
        // 两种入口都得在 try 内：Cordis 对未在 `inject` 声明的服务不返回 undefined，
        // 而是直接抛 `cannot get property "settings" without inject`。r16 GUI 装载时
        // `ctx.settings` 那一句曾落在 try 外，异常逃到 apply，整条客户端判 failed，
        // 宿主随即拒绝启动 Web UI（用例外置：test/client-inject.test.mjs）。
        const service = typeof ctx.get === 'function' ? ctx.get('settings') : null;
        if (service && typeof service === 'object') candidates.push(service);
        if (ctx.settings && typeof ctx.settings === 'object') candidates.push(ctx.settings);
      } catch {
        // 探测失败按"没有该能力"处理，不影响分区注册。
      }
      for (const service of candidates) {
        for (const method of NAV_METHODS) {
          if (typeof service[method] === 'function') {
            return (id) => {
              try {
                service[method](id);
              } catch {
                // 导航失败不能把面板打崩：按钮点击是尽力而为。
              }
            };
          }
        }
      }
      return null;
    }

    /**
     * `ctx.slots.register` 返回函数型 disposer（宿主内部是 `ctx.effect` 的返回值）。
     * 只认函数：拿到别的形态多半是宿主契约变了，凭猜测调 `.dispose()` 可能整个插件 fiber 被卸掉。
     */
    function releaseDisposable(handle) {
      if (typeof handle === 'function') handle();
    }

    /** 扩展凭据 HTTP 失败码 → 纯自然语言提示键（不在主界面透出内部枚举码）。 */
    const EXT_CREDENTIAL_FAIL_KEYS = Object.freeze({
      IAM_EXT_CREDENTIAL_INVALID: 'credential.fail.invalid',
      IAM_EXT_TOKEN_INVALID: 'credential.fail.invalid',
      ENTERPRISE_CREDENTIAL_INVALID: 'credential.fail.invalid',
      IAM_NOT_SIGNED_IN: 'credential.fail.notSignedIn',
      PENDING_WRITE: 'credential.fail.pending',
      ENTERPRISE_CREDENTIAL_PENDING: 'credential.fail.pending',
      KEYCHAIN_UNAVAILABLE: 'credential.fail.keychainUnavailable',
      ENTERPRISE_CREDENTIAL_STORAGE_UNAVAILABLE: 'credential.fail.keychainUnavailable',
      OWNER_MISMATCH: 'credential.fail.ownerMismatch',
      ENTERPRISE_CREDENTIAL_OWNER_MISMATCH: 'credential.fail.ownerMismatch',
      IAM_EXT_CREDENTIAL_NOT_FOUND: 'credential.fail.notFound',
    });

    async function requestCredentialJson(url, options) {
      const response = await fetch(url, options);
      const body = await readJsonBody(response);
      return { response, body };
    }

    function devopsCredentialFailKey(code) {
      if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(EXT_CREDENTIAL_FAIL_KEYS, code)) {
        return EXT_CREDENTIAL_FAIL_KEYS[code];
      }
      return 'credential.fail.generic';
    }

    /**
     * 内置在 DevopsSection 诊断面板中的 DevOps 独立凭据托管卡片。
     * 常态不主动读取或要求录入 Token；仅在用户主动覆盖或存在跨账号冲突/安全存储异常时展开。
     */
    function DevopsCredentialItem(props) {
      const t = typeof props?.t === 'function' ? props.t : (key) => zh[key] ?? key;
      const sessionReady = props?.sessionReady;
      const [statusView, setStatusView] = React.useState({ mode: 'loading', entry: null });
      const [openForm, setOpenForm] = React.useState(false);
      const [draft, setDraft] = React.useState('');
      const [busyAction, setBusyAction] = React.useState(null);
      const [feedback, setFeedback] = React.useState(null);
      const mounted = React.useRef(true);
      const reqSeq = React.useRef(0);

      React.useEffect(() => {
        mounted.current = true;
        return () => {
          mounted.current = false;
        };
      }, []);

      async function reload() {
        const seq = ++reqSeq.current;
        try {
          const { response, body } = await requestCredentialJson(IAM_EXT_CREDENTIALS_ENDPOINT, {
            headers: IAM_READ_HEADERS,
            cache: 'no-store',
          });
          if (!mounted.current || reqSeq.current !== seq) return;
          if (!response.ok) {
            const code = errorCode(body);
            if ((response.status === 404 || response.status === 501) && !code) {
              setStatusView({ mode: 'ready', entry: { extensionId: 'devops', state: 'IAM_UNAVAILABLE', envHitNames: [] } });
              return;
            }
            if (code === 'IAM_NOT_SIGNED_IN') {
              setStatusView({ mode: 'ready', entry: { extensionId: 'devops', state: 'IAM_NOT_SIGNED_IN', envHitNames: [] } });
              return;
            }
            setStatusView({ mode: 'failed', entry: null });
            setFeedback({ tone: 'warn', text: t(devopsCredentialFailKey(code)) });
            return;
          }
          const list = Array.isArray(body?.credentials) ? body.credentials : [];
          const found = list.find((item) => item && item.extensionId === 'devops') ?? null;
          setStatusView({ mode: 'ready', entry: found });
        } catch {
          if (!mounted.current || reqSeq.current !== seq) return;
          setStatusView({ mode: 'failed', entry: null });
        }
      }

      React.useEffect(() => {
        void reload();
      }, [sessionReady]);

      async function saveToken() {
        const trimmed = normalize(draft);
        if (!trimmed) {
          setFeedback({ tone: 'warn', text: t('credential.fail.invalid') });
          return;
        }
        const seq = ++reqSeq.current;
        setBusyAction('saving');
        setFeedback(null);
        try {
          const { response, body } = await requestCredentialJson(IAM_EXT_CREDENTIAL_ENDPOINT, {
            method: 'PUT',
            headers: IAM_MUTATION_HEADERS,
            body: JSON.stringify({ token: trimmed }),
          });
          if (!mounted.current || reqSeq.current !== seq) return;
          setBusyAction(null);
          if (!response.ok) {
            setFeedback({ tone: 'warn', text: t(devopsCredentialFailKey(errorCode(body))) });
            return;
          }
          const nextEntry = body?.credential
            ?? (Array.isArray(body?.credentials) ? body.credentials.find((item) => item && item.extensionId === 'devops') : null)
            ?? { extensionId: 'devops', state: 'HOSTED_ACTIVE', hosted: true, envHitNames: [] };
          setStatusView({ mode: 'ready', entry: nextEntry });
          setDraft('');
          setOpenForm(false);
          setFeedback({ tone: 'ok', text: t('credential.notice.saved') });
        } catch {
          if (!mounted.current || reqSeq.current !== seq) return;
          setBusyAction(null);
          setFeedback({ tone: 'warn', text: t('credential.fail.generic') });
        }
      }

      async function clearToken() {
        const seq = ++reqSeq.current;
        setBusyAction('clearing');
        setFeedback(null);
        try {
          const { response, body } = await requestCredentialJson(IAM_EXT_CREDENTIAL_ENDPOINT, {
            method: 'DELETE',
            headers: IAM_MUTATION_HEADERS,
          });
          if (!mounted.current || reqSeq.current !== seq) return;
          setBusyAction(null);
          if (!response.ok) {
            setFeedback({ tone: 'warn', text: t(devopsCredentialFailKey(errorCode(body))) });
            return;
          }
          const nextEntry = body?.credential
            ?? (Array.isArray(body?.credentials) ? body.credentials.find((item) => item && item.extensionId === 'devops') : null)
            ?? { extensionId: 'devops', state: 'UNSET_NO_HOSTED', hosted: false, envHitNames: [] };
          setStatusView({ mode: 'ready', entry: nextEntry });
          setDraft('');
          setOpenForm(false);
          setFeedback({ tone: 'ok', text: t('credential.notice.cleared') });
        } catch {
          if (!mounted.current || reqSeq.current !== seq) return;
          setBusyAction(null);
          setFeedback({ tone: 'warn', text: t('credential.fail.generic') });
        }
      }

      const entry = statusView.entry;
      const state = entry?.state ?? (statusView.mode === 'loading' ? 'LOADING' : statusView.mode === 'failed' ? 'LOAD_FAILED' : 'UNSET_NO_HOSTED');
      const isPending = busyAction !== null || state === 'PENDING_WRITE';
      const isHosted = state === 'HOSTED_ACTIVE';
      const isMismatch = state === 'OWNER_MISMATCH';
      const isSignedOut = state === 'IAM_NOT_SIGNED_IN';
      const isUnavailable = state === 'IAM_UNAVAILABLE';
      const isKeychainUnavailable = state === 'KEYCHAIN_UNAVAILABLE';
      const envHitNames = Array.isArray(entry?.envHitNames) ? entry.envHitNames : [];

      const statusInfo = (() => {
        if (statusView.mode === 'loading') return { tone: 'quiet', badge: null, text: t('credential.state.loading') };
        if (statusView.mode === 'failed') return { tone: 'warn', badge: null, text: t('credential.state.loadFailed') };
        if (isHosted) return { tone: 'ok', badge: t('credential.state.hosted'), text: t('credential.state.hosted') };
        if (isMismatch) return { tone: 'warn', badge: t('credential.state.mismatchTag'), text: t('credential.state.mismatch') };
        if (isSignedOut) return { tone: 'quiet', badge: null, text: t('credential.state.signedOut') };
        if (isUnavailable) return { tone: 'quiet', badge: null, text: t('credential.state.unavailable') };
        if (isKeychainUnavailable) return { tone: 'warn', badge: t('credential.state.keychainTag'), text: t('credential.state.keychainUnavailable') };
        if (state === 'PENDING_WRITE') return { tone: 'quiet', badge: null, text: t('credential.state.pending') };
        return { tone: 'quiet', badge: null, text: t('credential.state.follow') };
      })();

      const actions = [];
      if (!isSignedOut && !isUnavailable && !openForm && statusView.mode === 'ready') {
        if (state === 'PENDING_WRITE') {
          actions.push(
            h('button', { type: 'button', className: 'fdv-link', key: 'retry', disabled: busyAction !== null, onClick: () => void reload() }, t('credential.action.retry')),
          );
        } else if (isHosted) {
          actions.push(
            h('button', { type: 'button', className: 'fdv-btn', key: 'replace', disabled: isPending, onClick: () => { setOpenForm(true); setFeedback(null); } }, t('credential.action.replace')),
            h('button', { type: 'button', className: 'fdv-btn', key: 'reset', disabled: isPending, onClick: () => void clearToken() }, busyAction === 'clearing' ? t('credential.action.clearing') : t('credential.action.reset')),
          );
        } else if (isMismatch) {
          actions.push(
            h('button', { type: 'button', className: 'fdv-btn', key: 'clearOld', disabled: isPending, onClick: () => void clearToken() }, busyAction === 'clearing' ? t('credential.action.clearing') : t('credential.action.clearOld')),
            h('button', { type: 'button', className: 'fdv-btn', key: 'resetAccount', disabled: isPending, onClick: () => { setOpenForm(true); setFeedback(null); } }, t('credential.action.resetAccount')),
          );
        } else if (isKeychainUnavailable) {
          actions.push(
            h('button', { type: 'button', className: 'fdv-btn', key: 'retry', disabled: isPending, onClick: () => void reload() }, t('credential.action.retry')),
          );
        } else if (state !== 'PENDING_WRITE') {
          actions.push(
            h('button', { type: 'button', className: 'fdv-btn', key: 'specify', disabled: isPending, onClick: () => { setOpenForm(true); setFeedback(null); } }, t('credential.action.specify')),
          );
        }
      } else if (statusView.mode === 'failed' && !openForm) {
        actions.push(
          h('button', { type: 'button', className: 'fdv-btn', key: 'retry', disabled: isPending, onClick: () => void reload() }, t('credential.action.retry')),
        );
      }

      return h(
        'div',
        { className: 'fdv-cred', 'data-extension-id': 'devops', 'data-credential-state': state },
        h(
          'div',
          { className: 'fdv-cred-head' },
          h(
            'div',
            { className: 'fdv-cred-main' },
            h('span', { className: 'fdv-cred-title' }, t('credential.title')),
            statusInfo.badge ? h(Tag, { tone: statusInfo.tone }, statusInfo.badge) : null,
            !statusInfo.badge ? h('span', { className: 'fdv-cred-status' }, statusInfo.text) : null,
          ),
          actions.length > 0 ? h('div', { className: 'fdv-cred-actions' }, actions) : null,
        ),
        (isMismatch || isKeychainUnavailable)
          ? h(
              'div',
              { className: 'fdv-cred-alert', role: 'alert' },
              h('span', null, statusInfo.text),
            )
          : null,
        openForm
          ? h(
              'div',
              { className: 'fdv-cred-form' },
              h('label', { className: 'fdv-hint', htmlFor: 'fdv-cred-input' }, t('credential.input.label')),
              h('input', {
                id: 'fdv-cred-input',
                className: 'fdv-input',
                type: 'password',
                autoComplete: 'off',
                spellCheck: false,
                disabled: isPending,
                value: draft,
                placeholder: t('credential.input.placeholder'),
                'aria-label': t('credential.input.label'),
                onChange: (event) => {
                  setDraft(event.target.value);
                  setFeedback(null);
                },
              }),
              h('p', { className: 'fdv-hint' }, t('credential.input.hint')),
              h(
                'div',
                { className: 'fdv-cred-form-actions' },
                h(
                  'button',
                  { type: 'button', className: 'fdv-primary', disabled: isPending, onClick: () => void saveToken() },
                  busyAction === 'saving' ? t('credential.action.saving') : t('credential.action.save'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'fdv-btn fdv-btn-md',
                    disabled: isPending,
                    onClick: () => {
                      setOpenForm(false);
                      setDraft('');
                      setFeedback(null);
                    },
                  },
                  t('credential.action.cancel'),
                ),
              ),
            )
          : null,
        envHitNames.length > 0
          ? h(
              'details',
              { className: 'fdv-cred-details' },
              h('summary', { className: 'fdv-summary' }, t('credential.details.title')),
              h('p', { className: 'fdv-hint' }, t('credential.details.envVars', { names: envHitNames.join(', ') })),
            )
          : null,
        feedback
          ? h(
              'p',
              {
                className: feedback.tone === 'warn' ? 'fdv-note fdv-note-error' : 'fdv-note',
                role: feedback.tone === 'warn' ? 'alert' : 'status',
                'aria-live': 'polite',
              },
              feedback.text,
            )
          : null,
      );
    }

    const RECHECK_EVENT = 'heluo:engineering:recheck';

    /** 秒 ↔ 毫秒换算（超时在高级设置中以秒呈现给用户，持久化仍写 timeoutMs）。 */
    function timeoutSecondsFromEntry(entry) {
      const ms = Number(entry?.value);
      if (!Number.isFinite(ms) || ms <= 0) return '20';
      return String(Math.max(1, Math.round(ms / 1000)));
    }

    /** 尝试调用桌面壳文件选择器；不可用时由组件回退到原生 `<input type="file">`。 */
    async function pickDesktopExecutable() {
      try {
        const bridge = typeof window !== 'undefined' ? window.heluoDesktop : undefined;
        if (bridge && typeof bridge.selectFile === 'function') {
          const picked = await bridge.selectFile({ title: '选择可执行文件' });
          return typeof picked === 'string' && picked.trim() !== '' ? picked.trim() : null;
        }
        if (bridge && typeof bridge.openFileDialog === 'function') {
          const picked = await bridge.openFileDialog({ properties: ['openFile'] });
          if (typeof picked === 'string' && picked.trim() !== '') return picked.trim();
          if (Array.isArray(picked) && typeof picked[0] === 'string' && picked[0].trim() !== '') return picked[0].trim();
        }
      } catch {
        // 桌面桥不可用时静默回退到浏览器文件选择器。
      }
      return undefined;
    }

    /**
     * 容器子槽位条目：仅展示 runtime-deps 就绪状态（与 IAM 工具卡片保持一致）。
     * - 仅显示标题、单一状态胶囊与版本/来源/位置（或缺失提示）；
     * - 无高级设置、无手动选择位置；
     * - 监听容器页首 `heluo:engineering:recheck` 事件同步重新检测。
     */
    function DevopsEngineeringTab(props) {
      const t = typeof props?.t === 'function' ? props.t : (key) => zh[key] ?? key;
      const [view, setView] = React.useState({ mode: 'loading', snapshot: null });
      const mounted = React.useRef(true);
      const snapshotRef = React.useRef(null);
      const abortRef = React.useRef(null);
      const explicitDeadline = Number(props?.requestDeadlineMs);

      async function loadSnapshot(refresh) {
        const outcome = await fetchWithDeadline(
          refresh ? refreshUrl() : CLI_ENDPOINT,
          { headers: READ_HEADERS, cache: 'no-store' },
          {
            deadlineMs: Number.isFinite(explicitDeadline) && explicitDeadline > 0
              ? explicitDeadline
              : requestDeadlineOf(snapshotRef.current),
            signal: abortRef.current?.signal ?? null,
          },
        );
        if (!mounted.current || outcome.kind === 'aborted') return;
        if (outcome.kind !== 'ok') {
          setView((prev) => (prev.snapshot ? prev : { mode: 'error', snapshot: null }));
          return;
        }
        const body = await readJsonBody(outcome.response);
        if (!mounted.current) return;
        if (!outcome.response.ok || !body || typeof body !== 'object' || !body.entries) {
          setView((prev) => (prev.snapshot ? prev : { mode: 'error', snapshot: null }));
          return;
        }
        snapshotRef.current = body;
        setView({ mode: 'ready', snapshot: body });
      }

      React.useEffect(() => {
        mounted.current = true;
        abortRef.current = typeof AbortController === 'function' ? new AbortController() : null;
        void loadSnapshot(false);
        const onRecheck = () => { void loadSnapshot(true); };
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener(RECHECK_EVENT, onRecheck);
        }
        return () => {
          mounted.current = false;
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener(RECHECK_EVENT, onRecheck);
          }
          const pending = abortRef.current;
          abortRef.current = null;
          if (pending !== null) pending.abort('unmount');
        };
      }, []);

      const snapshot = view.snapshot;
      const dep = snapshot?.runtimeDep ?? null;
      const effectiveEntry = snapshot?.entries?.dopBin ?? null;
      const effectiveOrigin = typeof effectiveEntry?.origin === 'string' && effectiveEntry.origin !== ''
        ? effectiveEntry.origin
        : null;
      const effectivePath = normalize(effectiveEntry?.path);
      const snapshotReady = snapshot?.ready === true;
      const configInvalid = view.mode === 'ready' && snapshotReady === false && snapshot?.reason === 'CLI_CONFIG_INVALID';
      const ready = view.mode === 'ready' && snapshotReady && (dep !== null ? (dep.ready === true || effectivePath !== '') : true);
      const state = view.mode === 'loading'
        ? 'loading'
        : (view.mode === 'error'
          ? 'error'
          : (configInvalid ? 'invalid' : (ready ? 'available' : 'missing')));
      const pillTone = state === 'available'
        ? 'ok'
        : (state === 'missing' ? 'warn' : (state === 'error' || state === 'invalid' ? 'error' : 'quiet'));
      const pillText = state === 'loading'
        ? t('tab.pill.checking')
        : (state === 'error'
          ? t('tab.pill.unavailable')
          : (state === 'invalid'
            ? t('tab.pill.invalid')
            : (state === 'available' ? t('tab.pill.ready') : t('tab.pill.missing'))));
      const details = [];
      if (ready) {
        const usingRuntimeDep = dep?.ready === true && (effectiveOrigin === null || effectiveOrigin === 'discovered');
        const version = usingRuntimeDep && typeof dep?.version === 'string' && dep.version !== '' ? dep.version : null;
        const entry = usingRuntimeDep
          ? (typeof dep?.entry === 'string' && dep.entry !== '' ? dep.entry : effectivePath)
          : effectivePath;
        const sourceLabel = usingRuntimeDep
          ? t('tab.source.runtimeDeps')
          : (effectiveOrigin === 'config' || effectiveOrigin === 'env'
            ? t(`origin.${effectiveOrigin}`)
            : t('tab.source.runtimeDeps'));
        if (version !== null) details.push(`${t('tab.version')} ${version}`);
        details.push(`${t('tab.source')} ${sourceLabel}`);
        if (entry !== '') details.push(`${t('tab.entry')} ${entry}`);
      }
      const alertText = state === 'invalid'
        ? (normalize(snapshot?.guidance) || t('tab.desc.invalid'))
        : (state === 'missing'
          ? t('tab.desc.missing')
          : (state === 'error' ? t('tab.desc.unavailable') : null));

      return h(
        'div',
        { className: 'fdv-root', 'data-engineering-tab': 'devops', 'data-tool-state': state, 'data-tool-ready': ready ? 'true' : 'false' },
        h(
          'div',
          { className: 'fdv-surface' },
          h(
            'div',
            { className: 'fdv-tab-head' },
            h('h3', { className: 'fdv-title' }, t('tab.title')),
            h(
              'span',
              {
                className: 'fdv-tab-pill',
                'data-tone': pillTone,
                role: 'status',
                'aria-live': 'polite',
                'aria-busy': state === 'loading' ? 'true' : undefined,
              },
              pillText,
            ),
          ),
          details.length > 0 ? h('p', { className: 'fdv-intro' }, details.join(' · ')) : null,
          alertText !== null ? h('p', { className: 'fdv-intro', role: 'alert' }, alertText) : null,
        ),
      );
    }


    /* ------------------------------------------------------------------ *
     * r19 会话起始变更选择器（DESIGN §5.3）                                *
     * ------------------------------------------------------------------ */

    /** 模板填空：`split/join` 而不是 `replace`，变更号里的 `$&`、`$1` 原样保留。 */
    function buildChangePrompt(code, template) {
      const id = typeof code === 'string' ? code.trim() : '';
      const base = typeof template === 'string' && template.trim() !== '' ? template : DEFAULT_PROMPT_TEMPLATE;
      return base.split(PROMPT_PLACEHOLDER).join(id);
    }

    /** 从本组件往上找第一个真有盒子的祖先（跳过宿主 `display:contents` 的槽位壳）。 */
    function anchorHolder(node) {
      let holder = node !== null && node !== undefined ? node.parentElement : null;
      while (holder !== null && holder !== undefined && elementBox(holder) === null) {
        holder = holder.parentElement;
      }
      return holder === undefined ? null : holder;
    }

    /** 元素的盒矩形；`display:contents` 的槽位壳没有盒（全 0），据此判空。 */
    function elementBox(node) {
      if (node === null || node === undefined || typeof node.getBoundingClientRect !== 'function') return null;
      const box = node.getBoundingClientRect();
      if (!Number.isFinite(box.left) || !Number.isFinite(box.right)) return null;
      return box.width > 0 || box.height > 0 ? box : null;
    }

    /**
     * 取「模式选择器」右缘：从容器往前找第一个真有盒子的兄弟；兄弟本身是 `display:contents`
     * 壳（官方预设槽就是这样）时，先下钻到它第一个有盒子的子元素。
     */
    function hostEdgeRight(holder) {
      let node = holder !== null && holder !== undefined ? holder.previousElementSibling : null;
      while (node !== null && node !== undefined) {
        const box = elementBox(node);
        if (box !== null) return box.right;
        let child = node.firstElementChild;
        while (child !== null && child !== undefined) {
          const childBox = elementBox(child);
          if (childBox !== null) return childBox.right;
          child = child.nextElementSibling;
        }
        node = node.previousElementSibling;
      }
      return null;
    }

    /**
     * 把横向位置换算成相对位移（px）。
     *
     * 槽位事实：`conversation.hero.options` 的容器 `.heroOptions` 是 `margin-left:auto` 的右对齐
     * flex 盒，条目天然落在行尾；而宿主把「工作区 / 模式」两个选择器渲染在同一行、且
     * `conversation.hero.agentPreset` 是 `single` 槽（已被官方占满），没有第二个贴边的 list 座位。
     * 因此本组件留在 options 槽里，用 `position:relative` 向左平移，视觉上贴到模式选择器之后；
     * 位移只依赖「容器左缘 − 模式按钮右缘」，容器与按钮都不在本组件内，不会被自身位移反过来影响。
     *
     * 纯函数，方便用例直接喂矩形；任何一边缺失或容器已经贴边时返回 0。
     */
    function pickerRowShift(anchorLeft, presetRight, gap = PICKER_ROW_GAP) {
      if (!Number.isFinite(anchorLeft) || !Number.isFinite(presetRight)) return 0;
      const delta = Math.round(anchorLeft - presetRight - gap);
      return delta > 0 ? delta : 0;
    }

    /**
     * 把提示词整体写进编辑器：**替换**当前草稿，不在光标处追加。
     *
     * 连续切换变更时编辑器里只保留最后一次的模板——追加会让多条模板首尾相接，用户还得手工删。
     * 宿主 `inputActions` 没有草稿读取面（只有 `captureInsertion` 给当前光标位点，拿不到全文长度，
     * 构造不出覆盖全段的 span），因此整段写入只能走 `setDraft`。
     * 返回 `{ok:true}` 或 `{ok:false, reason:'no-composer'|'locked'}`，不抛。
     */
    function insertPrompt(actions, prompt) {
      if (actions === null || actions === undefined) return { ok: false, reason: 'no-composer' };
      if (typeof actions.setDraft === 'function') {
        try {
          actions.setDraft(prompt);
          if (typeof actions.persistDraft === 'function') actions.persistDraft();
          return { ok: true };
        } catch {
          // 宿主正在发送 / 装配已卸载：`setDraft` 可能直接抛，交给调用方提示，不重试。
          return { ok: false, reason: 'locked' };
        }
      }
      // 没有整段写入面的宿主（或测试替身）：退回光标位点插入，至少不让能力整体失效。
      if (typeof actions.captureInsertion !== 'function' || typeof actions.insertText !== 'function') {
        return { ok: false, reason: 'no-composer' };
      }
      try {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const span = actions.captureInsertion();
          if (actions.insertText(prompt, span) === true) return { ok: true };
        }
        return { ok: false, reason: 'locked' };
      } catch {
        return { ok: false, reason: 'locked' };
      }
    }

    async function fetchChangeList(options = {}) {
      const fetchImpl =
        typeof options.fetchImpl === 'function' ? options.fetchImpl : typeof fetch === 'function' ? fetch : null;
      if (fetchImpl === null) return { ok: false, code: 'unreachable' };
      let response;
      try {
        response = await fetchImpl(CHANGES_ENDPOINT, {
          method: 'GET',
          headers: { accept: 'application/json' },
          credentials: 'same-origin',
          cache: 'no-store',
          signal: options.signal,
        });
      } catch (error) {
        return { ok: false, code: error && error.name === 'AbortError' ? 'aborted' : 'unreachable' };
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (response.status === 503 && payload !== null && payload.code === 'PICKER_UNAVAILABLE') {
        return { ok: false, code: 'unavailable' };
      }
      if (response.status === 403 && payload?.code === 'READ_FAILED' && payload.detail?.reason === 'IAM_SESSION_REQUIRED') {
        return { ok: false, code: 'iam-session-required' };
      }
      if (!response.ok) return { ok: false, code: 'failed', status: response.status };
      if (payload === null || typeof payload !== 'object' || payload.ok !== true || !Array.isArray(payload.items)) {
        return { ok: false, code: 'malformed' };
      }
      const items = [];
      for (const row of payload.items) {
        if (row === null || typeof row !== 'object') continue;
        const id = typeof row.id === 'string' ? row.id.trim() : '';
        const summary = typeof row.summary === 'string' ? row.summary.trim() : '';
        if (id === '' || summary === '') continue;
        items.push({ id, summary });
      }
      return {
        ok: true,
        items,
        count: items.length,
        total: typeof payload.total === 'number' ? payload.total : items.length,
        truncated: payload.truncated === true,
      };
    }

    /**
     * 读服务端下发的模板（r20）：配置层改过就用配置值，没配就用宿主默认值。
     *
     * 失败**不阻断选择器**：模板缺失只影响"用哪段话"，用内置默认值即可；错误码给调用方
     * 决定是否提示，绝不把异常文本当模板插进编辑器。
     */
    async function fetchPromptTemplate(options) {
      const settings = options !== null && typeof options === 'object' ? options : {};
      const fetchImpl =
        typeof settings.fetchImpl === 'function' ? settings.fetchImpl : typeof fetch === 'function' ? fetch : null;
      if (fetchImpl === null) return { ok: false, code: 'unreachable' };
      let response;
      try {
        response = await fetchImpl(PROMPT_ENDPOINT, {
          method: 'GET',
          headers: { accept: 'application/json' },
          credentials: 'same-origin',
          cache: 'no-store',
          signal: settings.signal,
        });
      } catch (error) {
        return { ok: false, code: error && error.name === 'AbortError' ? 'aborted' : 'unreachable' };
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) return { ok: false, code: 'failed', status: response.status };
      const template = payload !== null && typeof payload === 'object' && typeof payload.template === 'string'
        ? payload.template
        : '';
      if (payload === null || typeof payload !== 'object' || payload.ok !== true || template.trim() === '') {
        return { ok: false, code: 'malformed' };
      }
      return { ok: true, template, source: payload.source === 'config' ? 'config' : 'default' };
    }

    /** 原因词 → 页面文案（未知原因落到通用失败词，不把技术细节写给人看）。 */
    function pickerFailureText(code, t) {
      if (code === 'iam-session-required') return t('picker.iamRequired');
      if (code === 'unavailable') return t('picker.unavailable');
      if (code === 'unreachable') return t('picker.unreachable');
      return t('picker.failed');
    }

    /**
     * 本地关键词筛选：按变更号 `id` 与概要 `summary` 做大小写不敏感子串匹配。
     * 纯函数，方便离线单测；空关键词原样返回原列表引用。
     */
    function filterChangeItems(items, query) {
      if (!Array.isArray(items) || items.length === 0) return [];
      const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
      if (needle === '') return items;
      return items.filter((item) => {
        if (item === null || typeof item !== 'object') return false;
        const id = typeof item.id === 'string' ? item.id.toLowerCase() : '';
        const summary = typeof item.summary === 'string' ? item.summary.toLowerCase() : '';
        return id.includes(needle) || summary.includes(needle);
      });
    }

    /**
     * 计算变更选择器浮层的视口防裁切定位（对齐 forge-plugin-experts Portal 方案）。
     *
     * 纵向默认向下展开；下方空间不足预估高度且上方空间更充足时向上翻转并锚定在触发器上方。
     * 横向以触发器右缘对齐为基准，按视口左右留白钳制，窄视口下同步收缩宽度防止溢出。
     */
    function computePickerPanelPosition(triggerRect, viewport, options = {}) {
      if (!triggerRect || !viewport) return null;
      const vw = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1024;
      const vh = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 768;
      const margin = Number.isFinite(options.margin) && options.margin >= 0 ? options.margin : PICKER_PANEL_VIEWPORT_MARGIN;
      const offset = Number.isFinite(options.offset) && options.offset >= 0 ? options.offset : PICKER_PANEL_OFFSET;
      const targetWidth = Number.isFinite(options.panelWidth) && options.panelWidth > 0 ? options.panelWidth : PICKER_PANEL_WIDTH;
      const targetMaxHeight = Number.isFinite(options.maxHeight) && options.maxHeight > 0 ? options.maxHeight : PICKER_PANEL_MAX_HEIGHT;
      const estimatedHeight = Number.isFinite(options.estimatedHeight) && options.estimatedHeight > 0 ? options.estimatedHeight : targetMaxHeight;

      const rectTop = Number.isFinite(triggerRect.top) ? triggerRect.top : margin;
      const rectBottom = Number.isFinite(triggerRect.bottom) ? triggerRect.bottom : rectTop + METRICS.compactButtonHeight;
      const rectLeft = Number.isFinite(triggerRect.left) ? triggerRect.left : margin;
      const rectRight = Number.isFinite(triggerRect.right) ? triggerRect.right : rectLeft + 80;

      const availableWidth = Math.max(Math.min(PICKER_PANEL_MIN_WIDTH, Math.max(120, vw - margin * 2)), vw - margin * 2);
      const width = Math.min(targetWidth, availableWidth);
      const rawLeft = rectRight - width;
      const maxLeft = Math.max(margin, vw - width - margin);
      const left = Math.max(margin, Math.min(rawLeft, maxLeft));

      const spaceBelow = vh - rectBottom - offset - margin;
      const spaceAbove = rectTop - offset - margin;
      const flipUp = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;

      if (flipUp) {
        const bottom = Math.max(margin, vh - rectTop + offset);
        const computedMaxHeight = Math.max(
          Math.min(PICKER_PANEL_MIN_HEIGHT, Math.max(80, spaceAbove)),
          Math.min(targetMaxHeight, Math.max(0, spaceAbove)),
        );
        return {
          placement: 'top',
          style: {
            position: 'fixed',
            left: `${Math.round(left)}px`,
            top: 'auto',
            right: 'auto',
            bottom: `${Math.round(bottom)}px`,
            width: `${Math.round(width)}px`,
            maxHeight: `${Math.round(computedMaxHeight)}px`,
            zIndex: PICKER_PANEL_Z_INDEX,
          },
        };
      }

      const computedMaxHeight = Math.max(
        Math.min(PICKER_PANEL_MIN_HEIGHT, Math.max(80, spaceBelow)),
        Math.min(targetMaxHeight, Math.max(0, spaceBelow)),
      );
      const topPos = Math.max(margin, Math.min(rectBottom + offset, Math.max(margin, vh - margin - computedMaxHeight)));
      return {
        placement: 'bottom',
        style: {
          position: 'fixed',
          left: `${Math.round(left)}px`,
          top: `${Math.round(topPos)}px`,
          right: 'auto',
          bottom: 'auto',
          width: `${Math.round(width)}px`,
          maxHeight: `${Math.round(computedMaxHeight)}px`,
          zIndex: PICKER_PANEL_Z_INDEX,
        },
      };
    }

    /** 复用宿主全局 ReactDOM.createPortal 挂到 document.body，缺席时安全回落就地渲染。 */
    function renderPickerPortal(panel, portalFn) {
      if (typeof portalFn === 'function') return portalFn(panel);
      if (typeof document !== 'undefined' && document.body && typeof globalThis !== 'undefined' && typeof globalThis.ReactDOM?.createPortal === 'function') {
        return globalThis.ReactDOM.createPortal(panel, document.body);
      }
      return panel;
    }

    function pickerOptionId(index) {
      return `fdv-picker-opt-${index}`;
    }

    /**
     * 新会话工具栏行上的变更选择器（r19）。
     *
     * 行为契约：首次打开才读清单（新会话页不为一个可能不用的下拉多打一次 CLI）；同一时刻
     * 只允许一笔在途请求；选中即用模板**整体替换**当前草稿并收起（连续切换不叠加）；
     * 写入失败只提示，不动草稿。
     * 交互与定位：条目数 > 6 时自适应展示本地关键词筛选框（<= 6 保持简洁）；任意条目数下
     * 支持 `ArrowUp`、`ArrowDown`、`Home`、`End`、`Enter` 导航选择与 Escape 关闭归还触发器焦点；浮层优先
     * 经 Portal 渲染并基于视口边界自动翻转与横向钳制，外部点击同时排除触发器与面板子树。
     */
    function ChangePicker(props) {
      const t = props.t;
      const actions = props.inputActions;
      const [open, setOpen] = React.useState(false);
      const [phase, setPhase] = React.useState('idle');
      const [items, setItems] = React.useState([]);
      const [truncated, setTruncated] = React.useState(false);
      const [failed, setFailed] = React.useState('');
      const [notice, setNotice] = React.useState('');
      const [query, setQuery] = React.useState('');
      const [activeIndex, setActiveIndex] = React.useState(0);
      const [panelPos, setPanelPos] = React.useState(null);
      const mounted = React.useRef(true);
      const inFlight = React.useRef(false);
      const wrap = React.useRef(null);
      const triggerRef = React.useRef(null);
      const panelRef = React.useRef(null);
      const searchInputRef = React.useRef(null);
      const refreshBtnRef = React.useRef(null);
      const optionRefs = React.useRef([]);
      // 服务端下发过模板就用它；没下发（离线/端点未装配）用内置默认值，选择器照常工作。
      const templateRef = React.useRef(DEFAULT_PROMPT_TEMPLATE);
      const [shift, setShift] = React.useState(0);

      React.useEffect(() => {
        // 与同文件其他区块一致：StrictMode 的“卸载→重挂”里重新置真，否则迟到的回包全被丢弃。
        mounted.current = true;
        return () => {
          mounted.current = false;
        };
      }, []);

      const showSearch = phase === 'ready' && items.length > PICKER_FILTER_THRESHOLD;
      const filtered = phase === 'ready' ? filterChangeItems(items, showSearch ? query : '') : [];
      const boundedActiveIndex = filtered.length > 0 ? Math.max(0, Math.min(activeIndex, filtered.length - 1)) : -1;
      const activeDescendantId = boundedActiveIndex >= 0 ? pickerOptionId(boundedActiveIndex) : undefined;

      const close = (restoreFocus = false) => {
        setOpen(false);
        if (restoreFocus) {
          triggerRef.current?.focus?.();
        }
      };

      const load = () => {
        if (inFlight.current) return;
        inFlight.current = true;
        setPhase('loading');
        setFailed('');
        // 模板一起读：它决定"选中后插什么"，与清单不是同一次读，失败也各自降级。
        Promise.resolve(fetchPromptTemplate()).then((prompt) => {
          if (prompt.ok && typeof prompt.template === 'string' && prompt.template.trim() !== '') {
            templateRef.current = prompt.template;
          }
        });
        Promise.resolve(fetchChangeList()).then((result) => {
          inFlight.current = false;
          if (!mounted.current) return;
          if (result.ok) {
            setItems(result.items);
            setTruncated(result.truncated);
            setActiveIndex(0);
            setPhase('ready');
            return;
          }
          if (result.code === 'aborted') {
            setPhase('idle');
            return;
          }
          setItems([]);
          setTruncated(false);
          setFailed(result.code);
          setPhase('error');
        });
      };

      const toggle = () => {
        if (open) {
          close(true);
          return;
        }
        setQuery('');
        setActiveIndex(0);
        setOpen(true);
        setNotice('');
        // 每次展开都取一份新清单（企业侧可能刚建变更），在飞请求由 `inFlight` 串行化。
        if (phase !== 'loading') load();
      };

      React.useEffect(() => {
        // 贴靠：容器左缘减去模式按钮右缘就是「选项区离行首有多远」，向右平移的负值即这个差值。
        // 只读宿主 DOM 的几何，不移动、不包裹、不复制宿主的节点；容器与按钮都在本组件之外，
        // 因此自身位移不会反馈进下一次测量。
        if (typeof window === 'undefined') return undefined;
        const measure = () => {
          const node = wrap.current;
          if (node === null || node === undefined) return;
          // 宿主的槽位壳是 `display:contents`（`<div data-slot=...>`），它没有盒模型；
          // 往上找到第一个真有矩形（也就是 `.heroOptions` 容器）的祖先，才是横向锚点。
          const holder = anchorHolder(node);
          if (holder === null || holder === undefined) return;
          const presetRight = hostEdgeRight(holder);
          if (presetRight === null) return;
          setShift(pickerRowShift(elementBox(holder).left, presetRight));
        };
        measure();
        // 首帧之后布局还会走一拍（字体、侧栏宽度、宿主对行高的二次测量），再量一次。
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(measure);
        window.addEventListener('resize', measure);
        let observer = null;
        const holder = anchorHolder(wrap.current);
        if (typeof ResizeObserver === 'function' && holder !== null && holder !== undefined) {
          observer = new ResizeObserver(measure);
          observer.observe(holder);
          const row = holder.parentElement;
          if (row !== null && row !== undefined) observer.observe(row);
        }
        // 官方「模式选择器」是后挂上来的（首帧还是空槽），它一出现右缘就变了；行上其它控件
        // （官方「基于 main / 新建工作树」）晚到时同理。只观察子节点增删，不观察属性，避免自扰。
        let mutations = null;
        if (typeof MutationObserver === 'function' && holder !== null && holder !== undefined) {
          const row = holder.parentElement;
          if (row !== null && row !== undefined) {
            mutations = new MutationObserver(measure);
            mutations.observe(row, { childList: true, subtree: true });
          }
        }
        return () => {
          window.removeEventListener('resize', measure);
          if (observer !== null) observer.disconnect();
          if (mutations !== null) mutations.disconnect();
        };
      }, []);

      React.useEffect(() => {
        if (!open) {
          setPanelPos(null);
          return undefined;
        }
        const updatePosition = () => {
          const anchor = triggerRef.current ?? wrap.current;
          if (!anchor || typeof anchor.getBoundingClientRect !== 'function' || typeof window === 'undefined') return;
          const nextPos = computePickerPanelPosition(anchor.getBoundingClientRect(), {
            width: window.innerWidth,
            height: window.innerHeight,
          });
          setPanelPos(nextPos);
        };
        updatePosition();
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('resize', updatePosition);
          window.addEventListener('scroll', updatePosition, true);
        }
        const onPointerDown = (event) => {
          const target = event?.target;
          const inWrap = wrap.current !== null && wrap.current !== undefined && typeof wrap.current.contains === 'function' && wrap.current.contains(target);
          const inPanel = panelRef.current !== null && panelRef.current !== undefined && typeof panelRef.current.contains === 'function' && panelRef.current.contains(target);
          if (inWrap || inPanel) return;
          close(false);
        };
        const onKeyDown = (event) => {
          if (event?.isComposing || event?.keyCode === 229) return;
          if (event && event.key === 'Escape') {
            event.preventDefault?.();
            close(true);
          }
        };
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('pointerdown', onPointerDown);
          document.addEventListener('mousedown', onPointerDown);
          document.addEventListener('keydown', onKeyDown);
        }
        return () => {
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('resize', updatePosition);
            window.removeEventListener('scroll', updatePosition, true);
          }
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('pointerdown', onPointerDown);
            document.removeEventListener('mousedown', onPointerDown);
            document.removeEventListener('keydown', onKeyDown);
          }
        };
      }, [open, shift]);

      // 打开且列表就绪时自动聚焦：> 6 条聚焦筛选框，1..6 条聚焦面板容器（保证方向键立即可用）；
      // 空列表与错误态不抢占焦点。
      React.useEffect(() => {
        if (!open || phase !== 'ready') return;
        if (showSearch) {
          searchInputRef.current?.focus?.();
        } else if (items.length > 0) {
          panelRef.current?.focus?.();
        }
      }, [open, phase, showSearch, items.length]);

      React.useEffect(() => {
        if (!open || boundedActiveIndex < 0) return;
        const activeEl = optionRefs.current[boundedActiveIndex];
        if (activeEl && typeof activeEl.scrollIntoView === 'function') {
          activeEl.scrollIntoView({ block: 'nearest' });
        }
      }, [open, boundedActiveIndex, filtered.length]);

      const pick = (code) => {
        const result = insertPrompt(actions, buildChangePrompt(code, templateRef.current));
        if (result.ok) {
          setOpen(false);
          setNotice('');
          return;
        }
        setNotice(result.reason === 'no-composer' ? t('picker.insert.blocked') : t('picker.insert.failed'));
      };

      const handlePanelKeyDown = (event) => {
        if (event?.isComposing || event?.keyCode === 229) return;
        const key = event?.key;
        if (!key) return;
        if (key === 'Escape') {
          event.preventDefault?.();
          event.stopPropagation?.();
          close(true);
          return;
        }
        if (filtered.length === 0) return;
        if (key === 'ArrowDown') {
          event.preventDefault?.();
          setActiveIndex((prev) => {
            const base = prev >= 0 && prev < filtered.length ? prev : -1;
            return (base + 1) % filtered.length;
          });
          return;
        }
        if (key === 'ArrowUp') {
          event.preventDefault?.();
          setActiveIndex((prev) => {
            const base = prev >= 0 && prev < filtered.length ? prev : 0;
            return (base - 1 + filtered.length) % filtered.length;
          });
          return;
        }
        if (key === 'Home') {
          if (searchInputRef.current && event?.target === searchInputRef.current && query.length > 0) return;
          event.preventDefault?.();
          setActiveIndex(0);
          return;
        }
        if (key === 'End') {
          if (searchInputRef.current && event?.target === searchInputRef.current && query.length > 0) return;
          event.preventDefault?.();
          setActiveIndex(filtered.length - 1);
          return;
        }
        if (key === 'Enter') {
          if (refreshBtnRef.current && event?.target === refreshBtnRef.current) return;
          const target = filtered[boundedActiveIndex];
          if (!target) return;
          event.preventDefault?.();
          pick(target.id);
        }
      };

      optionRefs.current.length = filtered.length;
      const rows = [];
      if (phase === 'loading' || phase === 'idle') {
        rows.push(h('div', { key: 'loading', className: 'fdv-picker-empty' }, t('picker.loading')));
      } else if (phase === 'error') {
        rows.push(h('div', { key: 'error', className: 'fdv-picker-empty fdv-picker-note-error' }, pickerFailureText(failed, t)));
      } else if (items.length === 0) {
        rows.push(h('div', { key: 'empty', className: 'fdv-picker-empty' }, t('picker.empty')));
      } else if (filtered.length === 0) {
        rows.push(h('div', { key: 'empty-filtered', className: 'fdv-picker-empty', 'data-testid': 'fdv-picker-empty-filtered' }, t('picker.emptyFiltered')));
      } else {
        for (let idx = 0; idx < filtered.length; idx += 1) {
          const item = filtered[idx];
          const active = idx === boundedActiveIndex;
          rows.push(
            h(
              'button',
              {
                key: item.id,
                id: pickerOptionId(idx),
                ref: (el) => {
                  optionRefs.current[idx] = el;
                },
                type: 'button',
                role: 'option',
                'aria-selected': active,
                'data-active-option': active ? 'true' : 'false',
                className: active ? 'fdv-picker-item fdv-picker-item-active' : 'fdv-picker-item',
                title: `${item.id} ${item.summary}`,
                onMouseEnter: () => setActiveIndex(idx),
                onFocus: () => setActiveIndex(idx),
                onClick: () => pick(item.id),
              },
              h('span', { className: 'fdv-picker-code' }, item.id),
              h('span', { className: 'fdv-picker-summary' }, item.summary),
            ),
          );
        }
        if (truncated && (!showSearch || query.trim() === '')) {
          rows.push(h('div', { key: 'truncated', className: 'fdv-picker-note' }, t('picker.truncated', { n: items.length })));
        }
      }
      if (notice !== '') rows.push(h('div', { key: 'notice', className: 'fdv-picker-note fdv-picker-note-error' }, notice));

      const panelNode = open
        ? renderPickerPortal(
            h(
              'div',
              {
                ref: panelRef,
                className: 'fdv-picker-panel',
                tabIndex: -1,
                style: panelPos ? panelPos.style : undefined,
                'data-placement': panelPos ? panelPos.placement : 'bottom',
                'aria-activedescendant': !showSearch ? activeDescendantId : undefined,
                onKeyDown: handlePanelKeyDown,
              },
              h(
                'div',
                { className: 'fdv-picker-head' },
                h('span', { className: 'fdv-picker-head-title' }, t('picker.title')),
                h(
                  'button',
                  {
                    ref: refreshBtnRef,
                    type: 'button',
                    className: 'fdv-picker-refresh',
                    disabled: phase === 'loading',
                    onClick: load,
                  },
                  t('picker.refresh'),
                ),
              ),
              showSearch
                ? h(
                    'div',
                    { className: 'fdv-picker-search-wrap' },
                    h('input', {
                      ref: searchInputRef,
                      type: 'search',
                      role: 'combobox',
                      className: 'fdv-picker-search',
                      value: query,
                      placeholder: t('picker.search.placeholder'),
                      'aria-label': t('picker.search.label'),
                      'aria-expanded': open,
                      'aria-autocomplete': 'list',
                      'aria-controls': PICKER_LISTBOX_ID,
                      'aria-activedescendant': activeDescendantId,
                      onChange: (event) => {
                        setQuery(event?.target?.value ?? '');
                        setActiveIndex(0);
                      },
                    }),
                  )
                : null,
              h('div', { id: PICKER_LISTBOX_ID, className: 'fdv-picker-list', role: 'listbox' }, rows),
            ),
            props.renderPortal,
          )
        : null;

      return h(
        'div',
        { className: 'fdv-picker', ref: wrap, style: { left: -shift } },
        h(
          'button',
          {
            ref: triggerRef,
            type: 'button',
            className: 'fdv-picker-trigger',
            'aria-haspopup': 'listbox',
            'aria-expanded': open,
            'aria-controls': open ? PICKER_LISTBOX_ID : undefined,
            title: t('picker.title'),
            onClick: toggle,
          },
          h('span', { className: 'fdv-picker-label' }, t('picker.trigger')),
          h(
            'svg',
            {
              className: 'fdv-picker-chevron',
              width: 14,
              height: 14,
              viewBox: '0 0 16 16',
              fill: 'none',
              strokeWidth: 1,
              'aria-hidden': 'true',
            },
            h('path', { d: PICKER_CHEVRON_PATH, stroke: 'currentColor' }),
          ),
        ),
        panelNode,
      );
    }


    /* ------------------------------------------------------------------ *
     * r20 提示词模板设置（DESIGN §5.3 / §5.4）                             *
     * ------------------------------------------------------------------ */

    /** 保存一份模板：POST 同源端点，返回 `{ok, template}` 或 `{ok:false, message}`。 */
    const ENGINEERING_TAB_SLOT = 'heluo.engineering.tab';

    function apply(ctx) {
      const t = ctx.locale.bind(NS);
      const navigate = sectionNavigatorOf(ctx);
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'forge-devops: copy');
      ctx.effect(() => ensureStyle(), 'forge-devops: styles');
      // `settings.section` 由父条目声明，冷启动最坏时序下会**晚于**本插件 apply；
      // 直接 `register` 会抛 `slot "settings.section" is not declared ...` 并让分区消失（QA D-2）。
      // 研发组合装了容器时，DevOps 配置以容器条目（order 10，设计 §6.3）出现，页首不再叠
      // 跨工具就绪总览；单独安装单包（ADR-0012）时容器缺席，devops 与 devops-readiness
      // 两个独立分区保持原样。
      //
      // 两个槽位的声明先后不定（容器可能晚于 apply 声明，也可能运行期被禁用而塌陷），
      // 所以用声明标志 + `reconcile()` 收敛：任一标志变化都按当前状态重建挂载，
      // 新挂载成功后才释放旧的，容器塌陷时把独立分区补回来。
      let container = false;
      let section = false;
      /** 当前生效的挂载：`{ kind: 'tab' | 'section', releases: Array<() => void> }`。 */
      let mounted;

      const mountSection = () => {
        const releases = [];
        try {
          releases.push(ctx.slots.register({
            name: 'settings.section',
            id: 'devops',
            order: 60,
            label: () => t('nav'),
            locale: NS,
            inject: () => ({ t, navigate }),
          }, DevopsSection));
          releases.push(ctx.slots.register({
            name: 'settings.section',
            id: 'devops-readiness',
            order: 29,
            label: () => t('readiness.nav'),
            locale: NS,
            inject: () => ({ t, navigate }),
          }, ReadinessSection));
        } catch (error) {
          // 两笔注册不是事务：第二笔失败时把第一笔撤掉，别留下孤立分区。
          for (const release of releases) releaseDisposable(release);
          throw error;
        }
        return releases;
      };

      const mountTab = () => [
        ctx.slots.register({
          name: ENGINEERING_TAB_SLOT,
          id: 'devops',
          order: 10,
          label: () => t('nav'),
          locale: NS,
          inject: () => ({ t, navigate }),
        }, DevopsEngineeringTab),
      ];

      const reconcile = () => {
        const wanted = container ? 'tab' : (section ? 'section' : undefined);
        if (wanted === undefined) {
          const previous = mounted;
          mounted = undefined;
          if (previous !== undefined) for (const release of previous.releases) releaseDisposable(release);
          return;
        }
        if (mounted !== undefined && mounted.kind === wanted) return;
        let releases;
        try {
          releases = wanted === 'tab' ? mountTab() : mountSection();
        } catch (error) {
          // 卸载期 `ctx.effect` 已冻结（宿主抛 INACTIVE_EFFECT）：cleanup 里不该再冒泡。
          if (error?.code !== 'INACTIVE_EFFECT') throw error;
          return;
        }
        const previous = mounted;
        mounted = { kind: wanted, releases };
        if (previous !== undefined) for (const release of previous.releases) releaseDisposable(release);
      };

      ctx.effect(
        () => ctx.slots.inject(ENGINEERING_TAB_SLOT, () => {
          container = true;
          reconcile();
          return () => {
            container = false;
            reconcile();
          };
        }),
        'forge-devops: engineering tab',
      );
      ctx.effect(
        () => ctx.slots.inject('settings.section', () => {
          section = true;
          reconcile();
          return () => {
            section = false;
            reconcile();
          };
        }),
        'forge-devops: settings section',
      );
      // r19：新会话工具栏行的变更选择器。槽位由会话壳声明（`conversation.hero.options` 是
      // 会话作用域列表槽），`inject` 里只给这一条；`inputActions` 由会话壳 provide，条目直接取用。
      ctx.effect(
        () => ctx.slots.inject(PICKER_SLOT, () => ctx.slots.register({
          name: PICKER_SLOT,
          id: PICKER_ID,
          order: -10,
          locale: NS,
          inject: () => ({}),
        }, ChangePicker)),
        'forge-devops: change picker',
      );
    }

    const inject = ['slots', 'locale'];

    return { apply, inject, DevopsSection, ReadinessSection, DevopsEngineeringTab, DevopsCredentialItem, CliEntryField, StatusLine, CandidateList, ChangePicker, buildChangePrompt, insertPrompt, fetchChangeList, fetchPromptTemplate, DEFAULT_PROMPT_TEMPLATE, pickerRowShift, elementBox, hostEdgeRight, anchorHolder, PICKER_CHEVRON_PATH, PICKER_FILTER_THRESHOLD, filterChangeItems, computePickerPanelPosition };
  },
});
