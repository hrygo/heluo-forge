/**
 * Gitee 设置分区（r17 / DESIGN §5）。
 *
 * 这一页只回答一个问题：**本机和企业分发有什么不同**。
 *   1. **一行一个动作**：行卡给「值 + 一个动作」，三层来源不再摊成四列表格。
 *   2. **只有两个键可写**：`cliPath`、`timeoutMs`；`host`、`authEnv`、`persistentToken`
 *      由企业分发或运行期决定，结构上就不含值（AC-5/AC-12）。
 *   3. **保存 ≠ 应用**：两个结论分开显示，互不覆盖（AC-8）。
 *
 * 与本机公共值相同的键显示「沿用公共值」，不铺一排「未配置」。
 *
 * 这里不推导配置：`origin`、`value`、`inherited`、`override` 全部来自服务端快照。页面自己再合并一次
 * 就等于有了第二个真源，一旦两边口径漂移，用户看到的就是"页面说生效、运行期没生效"。
 *
 * 模块外壳与 `@heluo/forge-plugin-devops/client.js` 同形（`__ModuleLoader__.load` + `require('react')`）：
 * 浏览器半不读 package.json，也不 import 服务端源码。
 */
window.__ModuleLoader__.load({
  id: '@heluo/forge-plugin-gitee',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'gitee';
    const CLI_ENDPOINT = '/api/forge-gitee/config';
    /** 企业账号统一托管的扩展凭据同源端点。 */
    const IAM_EXT_CREDENTIALS_ENDPOINT = '/api/forge-iam/ext-credentials';
    const IAM_EXT_CREDENTIAL_ENDPOINT = `${IAM_EXT_CREDENTIALS_ENDPOINT}/gitee`;
    const IAM_MUTATION_HEADERS = { 'x-forge-iam-request': '1', 'content-type': 'application/json', accept: 'application/json' };
    const IAM_READ_HEADERS = { accept: 'application/json' };
    /** 与 `src/http.mjs` 的 `GITEE_REQUEST_HEADER` 逐字一致（`tests/ui-contract.test.mjs` 守这条）。 */
    const REQUEST_HEADER = 'x-forge-gitee-request';
    const REQUEST_HEADERS = { [REQUEST_HEADER]: '1', 'content-type': 'application/json' };
    const READ_HEADERS = { accept: 'application/json', [REQUEST_HEADER]: '1' };
    const CSS_TAG_ID = '@heluo/forge-plugin-gitee/client.css';

    /** 页面字段（与 `src/config-access.mjs` 的 `GITEE_PAGE_FIELDS` 同序）。 */
    const PAGE_FIELDS = ['cliPath', 'timeoutMs'];
    /** 只读字段（host）：结构上不含值，页面只显示企业分发提示；authEnv/persistentToken 由后端诊断与扩展凭据预警承载，不再进工具设置表单。 */

    /**
     * 几何与节奏：参考内容宽 564px，520px 以下换行。
     * 数字集中在这里，是为了让"宽屏约 78px / 窄屏约 106px"这类验收说法有一个可改的落点。
     */
    const METRICS = Object.freeze({
      maxWidth: 720,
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
      listGapTop: 0,
      rowPadY: 12,
      labelSize: 13,
      labelWeight: 500,
      labelLine: 20,
      cellSize: 13,
      cellLine: 18,
      inputHeight: 34,
      inputGap: 6,
      hintSize: 12,
      hintLine: 18,
      footerGapTop: 14,
      buttonHeight: 32,
      compactButtonHeight: 26,
      noticePadY: 10,
      noticePadX: 12,
      separator: 0.5,
      tagSize: 11,
      codeSize: 12,
      skeletonRow: 108,
      scalarInputWidth: 160,
      ease: 'var(--ds-ease-in-out)',
      fast: 100,
      swap: 160,
      radiusXs: 'var(--dsw-radius-xs, 4px)',
      radiusSm: 'var(--dsw-radius-sm)',
      radiusMd: 'var(--dsw-radius-md)',
      radiusLg: 'var(--dsw-radius-lg)',
      radiusXl: 'var(--dsw-radius-xl)',
    });

    const CSS = `
.fge-root{box-sizing:border-box;width:100%;max-width:${METRICS.maxWidth}px;display:flex;flex-direction:column;gap:${METRICS.cardGap}px;color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-14);container-type:inline-size}
.fge-surface{display:flex;flex-direction:column;gap:${METRICS.cardGap}px;padding:${METRICS.cardPadY}px ${METRICS.cardPadX}px;border-radius:${METRICS.radiusXl};background:var(--dsw-alias-settings-card-fill);border:${METRICS.separator}px solid var(--dsw-alias-settings-card-stroke);transition:border-color ${METRICS.fast}ms ${METRICS.ease}}
.fge-surface:hover{border-color:var(--dsw-alias-border-l3)}
.fge-card-header{display:flex;align-items:center;gap:${METRICS.cardGap}px;min-width:0}
.fge-avatar{width:${METRICS.avatarSize}px;height:${METRICS.avatarSize}px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;flex:none;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);color:var(--dsw-alias-state-business-primary)}
.fge-card-head-text{flex:1;min-width:0;display:flex;flex-direction:column;gap:${METRICS.introGap}px}
.fge-title{margin:0;font-size:${METRICS.titleSize}px;font-weight:${METRICS.titleWeight};line-height:${METRICS.titleLine}px;color:var(--dsw-alias-label-primary)}
.fge-intro{margin:0;font-size:${METRICS.introSize}px;line-height:${METRICS.introLine}px;color:var(--dsw-alias-label-secondary)}
.fge-status{box-sizing:border-box;display:flex;align-items:center;gap:${METRICS.statusGap}px;min-height:${METRICS.statusHeight}px;margin-top:0;padding:6px ${METRICS.statusPadX}px;border-radius:${METRICS.radiusMd};background:var(--dsw-alias-bg-layer-2);border:${METRICS.separator}px solid var(--dsw-alias-border-l4);font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px}
.fge-status-ready{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 22%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 7%,transparent)}
.fge-status-unavailable{border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 24%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,transparent)}
.fge-dot{flex:none;width:${METRICS.dotSize}px;height:${METRICS.dotSize}px;border-radius:50%;background:var(--dsw-alias-state-idle-primary);transition:background-color ${METRICS.swap}ms ${METRICS.ease}}
.fge-status-ready .fge-dot{background:var(--dsw-alias-state-success-primary)}
.fge-status-unset .fge-dot{background:var(--dsw-alias-state-idle-primary)}
.fge-status-unavailable .fge-dot{background:var(--dsw-alias-state-warn-primary)}
.fge-status-text{flex:1;min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary)}
.fge-status-ready .fge-status-text{color:var(--dsw-alias-label-primary)}
.fge-status-unavailable .fge-status-text{color:var(--dsw-alias-state-warn-primary)}
.fge-status-actions{display:flex;flex:none;align-items:center;gap:${METRICS.statusGap}px}
.fge-cards{display:flex;flex-direction:column;width:100%;margin:${METRICS.listGapTop}px 0 0}
.fge-card{display:flex;align-items:flex-start;gap:12px;padding:${METRICS.rowPadY}px 0;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fge-card:first-child{padding-top:0;border-top:none}
.fge-card-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}
.fge-card-label{font-size:${METRICS.labelSize}px;font-weight:${METRICS.labelWeight};line-height:${METRICS.labelLine}px;color:var(--dsw-alias-label-primary)}
.fge-card-value{font-size:${METRICS.hintSize}px;line-height:${METRICS.cellLine}px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.fge-card-value-local{color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.fge-card-actions{display:flex;flex:none;flex-wrap:wrap;align-items:center;gap:8px}
.fge-code{font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:${METRICS.codeSize}px;overflow-wrap:anywhere}
.fge-input{box-sizing:border-box;width:100%;height:${METRICS.inputHeight}px;margin-top:${METRICS.inputGap}px;padding:0 10px;border:${METRICS.separator}px solid var(--dsw-alias-border-l4);border-radius:${METRICS.radiusMd};background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:${METRICS.cellSize}px;line-height:${METRICS.inputHeight - 4}px;transition:border-color ${METRICS.fast}ms ${METRICS.ease},box-shadow ${METRICS.fast}ms ${METRICS.ease}}
.fge-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.fge-input:focus{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 15%,transparent);outline:none}
.fge-input:focus-visible{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 15%,transparent)}
.fge-input[aria-invalid=true]{border-color:var(--dsw-alias-state-error-primary)}
.fge-input:disabled{opacity:.55;cursor:default}
.fge-scalar{max-width:220px}
.fge-hint{margin:${METRICS.inputGap}px 0 0;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-tertiary)}
.fge-hint-error{color:var(--dsw-alias-state-error-primary)}
.fge-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;height:${METRICS.compactButtonHeight}px;padding:0 10px;border:${METRICS.separator}px solid var(--dsw-alias-border-l3);border-radius:${METRICS.radiusMd};background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer;font-family:inherit;font-size:${METRICS.hintSize}px;font-weight:${METRICS.labelWeight};line-height:1;white-space:nowrap;transition:background-color ${METRICS.fast}ms ${METRICS.ease},border-color ${METRICS.fast}ms ${METRICS.ease}}
.fge-btn:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover);border-color:var(--dsw-alias-border-l2)}
.fge-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.fge-btn:disabled{color:var(--dsw-alias-label-tertiary);cursor:default;opacity:.45}
.fge-btn-md{height:${METRICS.buttonHeight}px;padding:0 12px;font-size:${METRICS.labelSize}px}
.fge-link{display:inline-flex;align-items:center;height:${METRICS.tagSize + 7}px;padding:0;border:none;background:none;color:var(--dsw-alias-state-business-primary);font-family:inherit;font-size:${METRICS.hintSize}px;line-height:1;cursor:pointer;text-decoration:none}
.fge-link:hover{text-decoration:underline}
.fge-link:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px;border-radius:${METRICS.radiusSm}}
.fge-link:disabled{color:var(--dsw-alias-label-tertiary);cursor:default;text-decoration:none}
.fge-cred{display:flex;flex-direction:column;gap:6px;padding:${METRICS.subCardPadY}px ${METRICS.subCardPadX}px;border-radius:${METRICS.radiusLg};background:var(--dsw-alias-bg-layer-2);border:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fge-cred-head{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.statusGap}px}
.fge-cred-main{display:flex;flex-wrap:wrap;align-items:center;gap:6px;flex:1;min-width:0}
.fge-cred-title{font-size:${METRICS.labelSize}px;font-weight:${METRICS.titleWeight};line-height:${METRICS.labelLine}px;color:var(--dsw-alias-label-primary)}
.fge-cred-status{font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.fge-cred-status-ok{display:inline-flex;align-items:center;padding:1px 8px;border-radius:${METRICS.radiusXs};font-size:${METRICS.tagSize}px;line-height:16px;color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);border:${METRICS.separator}px solid color-mix(in srgb,var(--dsw-alias-state-success-primary) 22%,transparent);font-weight:${METRICS.labelWeight}}
.fge-cred-status-warn{display:inline-flex;align-items:center;padding:1px 8px;border-radius:${METRICS.radiusXs};font-size:${METRICS.tagSize}px;line-height:16px;color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 10%,transparent);border:${METRICS.separator}px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 22%,transparent);font-weight:${METRICS.labelWeight}}
.fge-cred-actions{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.statusGap}px;flex:none}
.fge-cred-form{display:flex;flex-direction:column;gap:${METRICS.inputGap}px;margin-top:6px}
.fge-cred-form-actions{display:flex;flex-wrap:wrap;align-items:center;gap:${METRICS.statusGap}px;margin-top:6px}
.fge-cred-alert{display:flex;flex-direction:column;gap:6px;padding:${METRICS.noticePadY}px ${METRICS.noticePadX}px;border-radius:${METRICS.radiusMd};background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,transparent);border:${METRICS.separator}px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 22%,transparent);font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-primary)}
.fge-cred-files{margin:0;padding-left:16px;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:${METRICS.codeSize}px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.fge-cred-details{margin:4px 0 0;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary)}
.fge-cred-details summary{cursor:pointer}
.fge-footer-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:${METRICS.statusGap}px;padding-top:${METRICS.footerGapTop}px;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fge-footer-actions{display:flex;align-items:center;gap:${METRICS.statusGap}px;margin-left:auto;flex:none}
.fge-footer{margin:0;font-size:${METRICS.tagSize}px;line-height:16px;color:var(--dsw-alias-label-tertiary)}
.fge-receipt{display:flex;flex-direction:column;gap:2px;margin:0;flex:1;min-width:180px;font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary)}
.fge-receipt-line{display:flex;flex-wrap:wrap;gap:6px;align-items:baseline}
.fge-receipt-key{flex:none;min-width:56px;color:var(--dsw-alias-label-tertiary)}
.fge-receipt-error{color:var(--dsw-alias-state-error-primary)}
.fge-unavailable{display:flex;flex-direction:column;gap:4px;margin-top:0;padding:${METRICS.noticePadY}px ${METRICS.noticePadX}px;border-radius:${METRICS.radiusMd};background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 8%,transparent);border:${METRICS.separator}px solid color-mix(in srgb,var(--dsw-alias-state-warn-primary) 22%,transparent);font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px}
.fge-unavailable-title{font-size:${METRICS.labelSize}px;font-weight:${METRICS.labelWeight};line-height:${METRICS.labelLine}px;color:var(--dsw-alias-label-primary)}
.fge-unavailable-body{color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.fge-skeleton{display:flex;flex-direction:column;gap:8px;margin-top:0}
.fge-skeleton-row{height:${METRICS.skeletonRow}px;border-radius:${METRICS.radiusMd};background:var(--dsw-alias-bg-layer-2);animation:fge-breathe 1200ms ${METRICS.ease} infinite alternate}
@keyframes fge-breathe{from{opacity:.55}to{opacity:.9}}
.fge-primary{box-sizing:border-box;height:${METRICS.buttonHeight}px;padding:0 16px;border:${METRICS.separator}px solid transparent;border-radius:${METRICS.radiusMd};background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font-family:inherit;font-size:${METRICS.labelSize}px;font-weight:${METRICS.labelWeight};line-height:1;cursor:pointer;transition:background-color ${METRICS.fast}ms ${METRICS.ease},opacity ${METRICS.fast}ms ${METRICS.ease}}
.fge-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.fge-primary:active:not(:disabled){opacity:.9}
.fge-primary:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.fge-primary:disabled{opacity:.45;cursor:default}
.fge-tab-card{display:flex;flex-direction:column;gap:${METRICS.cardGap}px;padding:${METRICS.cardPadY}px ${METRICS.cardPadX}px;border-radius:${METRICS.radiusXl};background:var(--dsw-alias-settings-card-fill);border:${METRICS.separator}px solid var(--dsw-alias-settings-card-stroke);box-sizing:border-box}
.fge-tab-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.fge-tab-identity{display:flex;align-items:flex-start;gap:10px;min-width:0;flex:1 1 auto}
.fge-tab-title-wrap{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1 1 auto}
.fge-tab-title-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.fge-tab-title{margin:0;font-size:${METRICS.titleSize}px;font-weight:${METRICS.titleWeight};line-height:${METRICS.titleLine}px;color:var(--dsw-alias-label-primary)}
.fge-tab-desc{margin:0;font-size:${METRICS.introSize}px;line-height:${METRICS.introLine}px;color:var(--dsw-alias-label-secondary)}
.fge-tab-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:0 0 auto}
.fge-pill{display:inline-flex;align-items:center;gap:6px;padding:2px 8px;border-radius:999px;font-size:${METRICS.tagSize}px;font-weight:${METRICS.labelWeight};line-height:16px;white-space:nowrap}
.fge-pill-dot{width:${METRICS.dotSize}px;height:${METRICS.dotSize}px;border-radius:50%;flex:0 0 auto}
.fge-pill-ok{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 12%,transparent);color:var(--dsw-alias-state-success-primary)}
.fge-pill-ok .fge-pill-dot{background:var(--dsw-alias-state-success-primary)}
.fge-pill-warn{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent);color:var(--dsw-alias-state-warn-primary)}
.fge-pill-warn .fge-pill-dot{background:var(--dsw-alias-state-warn-primary)}
.fge-pill-err{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,transparent);color:var(--dsw-alias-state-error-primary)}
.fge-pill-err .fge-pill-dot{background:var(--dsw-alias-state-error-primary)}
.fge-pill-unset{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.fge-pill-unset .fge-pill-dot{background:var(--dsw-alias-label-tertiary)}
.fge-tab-panel{display:flex;flex-direction:column;gap:12px;padding-top:12px;border-top:${METRICS.separator}px solid var(--dsw-alias-border-l4)}
.fge-tab-field{display:flex;flex-direction:column;gap:6px}
.fge-tab-label{font-size:${METRICS.labelSize}px;font-weight:${METRICS.labelWeight};line-height:${METRICS.labelLine}px;color:var(--dsw-alias-label-primary)}
.fge-tab-input-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.fge-tab-input-row .fge-input{flex:1 1 200px;min-width:0}
.fge-tab-scalar{width:${METRICS.scalarInputWidth}px;max-width:100%;font-variant-numeric:tabular-nums}
.fge-tab-file-hidden{display:none}
.fge-tab-feedback{font-size:${METRICS.hintSize}px;line-height:${METRICS.hintLine}px;color:var(--dsw-alias-label-secondary)}
.fge-tab-feedback-ok{color:var(--dsw-alias-state-success-primary)}
.fge-tab-feedback-warn{color:var(--dsw-alias-state-warn-primary)}
.fge-tab-feedback-err{color:var(--dsw-alias-state-error-primary)}
@container (max-width:519px){
  .fge-status{height:auto;min-height:${METRICS.statusHeight}px;padding:6px ${METRICS.statusPadX}px;flex-wrap:wrap}
  .fge-status-actions{width:100%;justify-content:flex-start}
  .fge-card{flex-direction:column;gap:6px}
  .fge-card-actions{width:100%}
  .fge-cred-head{flex-direction:column;align-items:flex-start}
  .fge-footer-actions{width:100%;justify-content:flex-end}
  .fge-tab-head{flex-direction:column;align-items:stretch}
  .fge-tab-actions{width:100%;justify-content:flex-start}
}
@media (prefers-reduced-motion:reduce){
  .fge-dot,.fge-primary,.fge-btn,.fge-input{transition:none}
  .fge-skeleton-row{animation:none}
}
`;

    const zh = {
      nav: 'Gitee',
      title: 'Gitee',
      intro: '公共参数由企业分发；这一页只改本机差异。',
      'status.ready': '本机已改动 {n} 项',
      'status.unconfigured': '全部沿用公共值与默认值',
      'status.unavailable': '配置面不可用 · {reason}',
      'status.loading': '正在读取配置',
      'field.cliPath': '命令行入口',
      'field.timeoutMs': '命令超时',
      'field.host': '服务地址与凭据',
      'value.inherited': '沿用公共值',
      'value.detected': '已自动找到 {tool}',
      'value.missing': '未找到 {tool}',
      'value.timeoutDefault': '{seconds} 秒（默认）',
      'value.timeout': '{seconds} 秒',
      'value.host': '由企业统一分发，无需在此修改（可在下方按需指定独立凭据）',
      'card.action.manual': '手动指定',
      'card.action.auto': '改为自动',
      'card.action.edit': '修改',
      'card.action.done': '完成',
      'field.cliPath.hint': '保存后生效；本页不判后缀，运行期失败会说明原因。',
      'field.cliPath.restoreHint': '保存后只删除本键的本机覆盖，其它键不动。',
      'field.cliPath.resolved': '运行时会启动 {bin}',
      'field.cliPath.reason.notFound': '入口不存在：请填写完整路径，或把程序所在目录加入 PATH',
      'field.cliPath.reason.wrapper': '这个文件是包装脚本，未经 shell 无法启动 · 请指向程序包内的原生可执行文件',
      'field.cliPath.reason.shimUnresolved': '只找到包装脚本，没能在包内定位原生程序 · 请指定原生程序的完整路径',
      'field.cliPath.reason.shimUnreadable': '包装脚本内容读不出来 · 请直接指定原生程序路径',
      'field.cliPath.reason.unknown': '入口无法按本插件方式直接启动 · 请指定原生程序的完整路径',
      'field.timeoutMs.hint': '单位毫秒，1000–600000；清空即回落公共参数或默认值。',
      'placeholder.cliPath': '粘贴 gitee CLI 的完整路径',
      'placeholder.timeoutMs': '20000',
      'action.save': '保存',
      'action.saving': '保存中…',
      'action.refresh': '刷新',
      'receipt.save': '保存',
      'receipt.applied': '应用',
      'receipt.check': '启动',
      'save.check.ok': '已就绪 · {version}',
      'save.check.noEntry': '无法启动 · 未解析到可执行的 Gitee CLI',
      'save.check.notSpawnable': '无法启动 · 该路径是包装脚本，不能直接执行',
      'save.check.spawnFailed': '无法启动 · 程序起不来（检查路径与权限）',
      'save.check.timedOut': '无法启动 · 8 秒内没有响应',
      'save.check.nonzeroExit': '无法启动 · 版本命令非零退出',
      'save.untouched': '未改动',
      'save.saved': '已保存',
      'save.applied': '运行时已应用',
      'save.notApplied': '已保存；未应用 · {reason}',
      'save.conflict': '保存冲突 · 配置已在别处修改，请刷新后重试（草稿已保留）',
      'save.invalid': '保存被拒 · 请按字段提示修正',
      'save.unavailable': '无法保存 · 本机配置面不可用',
      'save.pending': '结果待确认 · 写请求超时，已重新读取配置核对；草稿已保留',
      'save.nochange': '没有需要保存的改动',
      'footer.declaration': '本页只显示本机可见性，不代表业务授权。',
      'unavailable.title': '本机配置面不可用',
      'unavailable.body': '缺少可写的配置条目，页面只能读取。请确认 profile 里存在 {entry} 条目。',
      'unavailable.readonly': '当前 profile 不允许写本机配置，页面只读。',
      'error.load': '读取配置失败 · {reason}',
      'error.retry': '重试',
      'credential.title': 'Gitee',
      'credential.state.follow': '跟随本机登录（正常可用，无需配置）',
      'credential.state.hosted': '已在此单独保存（优先于本机环境）',
      'credential.state.signedOut': '前往「设置 → 企业账号」登录后可用（已托管的凭据暂不外发）',
      'credential.state.unavailable': '跟随本机登录（独立安装模式：未接入企业账号托管，正常使用本机环境）',
      'credential.state.mismatchTag': '已停用（账号不匹配）',
      'credential.state.mismatch': '存在其他企业账号遗留的独立凭据，已安全停用（不会使用旧账号凭据，也不会回退本机环境）',
      'credential.state.pending': '上一笔凭据保存尚未完成，请稍候等待完成',
      'credential.state.keychainTag': '安全存储不可用',
      'credential.state.keychainUnavailable': '本机安全存储暂不可用，无法读取或保存托管凭据（请重试或改用本机 CLI 登录）',
      'credential.state.loading': '正在读取 Gitee 凭据状态…',
      'credential.state.loadFailed': '暂时无法读取凭据状态，请稍后重试',
      'credential.risk.title': '安全提醒：检测到本机存有明文持久化凭据文件',
      'credential.risk.body': '检测到明文 Gitee 配置文件存在泄露风险。建议改用系统钥匙串安全登录，或在此加密保存独立凭据覆盖；本应用不会直接修改或删除你的本地文件。',
      'credential.action.specify': '单独指定 Token',
      'credential.action.overrideRisk': '在此加密保存覆盖',
      'credential.action.replace': '更换 Token',
      'credential.action.reset': '清除并恢复跟随本机',
      'credential.action.clearOld': '清除旧配置',
      'credential.action.resetAccount': '使用当前账号重设',
      'credential.action.save': '保存 Token',
      'credential.action.saving': '保存中…',
      'credential.action.clearing': '清除中…',
      'credential.action.cancel': '取消',
      'credential.action.retry': '重试',
      'credential.input.label': 'Gitee 访问凭据（只写不回显）',
      'credential.input.placeholder': '输入新的 Gitee 访问凭据',
      'credential.input.hint': '在此保存后，本应用将优先使用这里的 Token 覆盖本机环境；保存后页面不回显原值。',
      'credential.details.title': '技术排障 · 环境变量',
      'credential.details.envVars': '检测到本机环境变量：{names}',
      'credential.notice.saved': '已在此单独保存（优先于本机环境）',
      'credential.notice.cleared': '已清除单独凭据，恢复跟随本机登录',
      'credential.fail.invalid': '请输入有效的凭据内容后再保存',
      'credential.fail.notSignedIn': '请先前往「设置 → 企业账号」登录企业账号，再保存或清除独立凭据',
      'credential.fail.pending': '上一笔凭据操作尚未完成，请稍候重试（已保留当前输入）',
      'credential.fail.keychainUnavailable': '本机安全存储暂不可用，未保存（可重试或改用本机 CLI 登录）',
      'credential.fail.ownerMismatch': '存在其他企业账号遗留凭据，请先清除旧配置或使用当前账号重设',
      'credential.fail.notFound': '尚未登记 Gitee 凭据扩展，请确认企业账号服务已就绪',
      'credential.fail.generic': '凭据操作未能完成，请稍后重试',
      'tab.title': 'Gitee 工具',
      'tab.pill.ready': '已就绪',
      'tab.pill.iamNotReady': 'IAM CLI 未就绪',
      'tab.pill.missing': '未检测到',
      'tab.pill.unconfigured': '待配置',
      'tab.pill.loading': '检测中…',
      'tab.pill.unavailable': '暂不可用',
      'tab.desc.ready': '用于连接代码仓库与合并请求，已自动就绪。',
      'tab.desc.iamNotReady': '请先按上方 IAM CLI 提示完成安装或登录，Gitee 工具当前不可用。',
      'tab.desc.missing': '未在本机检测到 Gitee 工具，可在高级设置中手动选择位置。',
      'tab.desc.unconfigured': '尚未完成工具配置，可在高级设置中手动指定位置。',
      'tab.desc.loading': '正在自动检测本机 Gitee 工具状态…',
      'tab.desc.unavailable': '暂时无法连接 Gitee 服务，请稍后重试或点击顶部重新检测。',
      'tab.advanced.open': '高级设置',
      'tab.advanced.close': '收起高级设置',
      'tab.action.pickNow': '手动选择位置',
      'tab.action.browse': '选择文件',
      'tab.action.resetAuto': '恢复自动查找',
      'tab.field.cliPath': '自定义工具位置',
      'tab.field.cliPath.placeholder': '留空则自动查找，或点击右侧选择文件',
      'tab.field.cliPath.hint': '仅当系统自动找不到时才需要指定，修改后会自动保存并验证。',
      'tab.field.timeoutSeconds': '等待超时（秒）',
      'tab.field.timeoutSeconds.placeholder': '默认 {seconds} 秒',
      'tab.field.timeoutSeconds.hint': '单次操作最长等待时间（1～600 秒），修改后自动保存。',
      'tab.invalid.timeoutSeconds': '请输入 1 到 600 之间的整数秒数。',
      'tab.feedback.saving': '正在保存并验证…',
      'tab.feedback.saved': '已自动保存并验证通过。',
      'tab.feedback.savedOnly': '已自动保存。',
      'tab.feedback.restored': '已恢复自动查找并保存。',
      'tab.feedback.checkWarn': '已保存，但工具暂未通过验证，请检查所选文件是否正确。',
      'tab.feedback.conflict': '配置刚刚发生变化，已为您重新读取最新状态。',
      'tab.feedback.failed': '保存未完成，请稍后再试。',
      'tab.feedback.readonly': '当前配置为只读状态，暂时无法修改。',
    };

    const en = {
      nav: 'Gitee',
      title: 'Gitee',
      intro: 'Shared parameters come from the enterprise distribution; this page only changes local differences.',
      'status.ready': '{n} local change(s) on this machine',
      'status.unconfigured': 'Everything inherits shared values and defaults',
      'status.unavailable': 'Configuration surface unavailable · {reason}',
      'status.loading': 'Reading configuration',
      'field.cliPath': 'Command entry',
      'field.timeoutMs': 'Command timeout',
      'field.host': 'Service endpoint and credentials',
      'value.inherited': 'Uses the shared value',
      'value.detected': 'Auto-detected {tool}',
      'value.missing': '{tool} not found',
      'value.timeoutDefault': '{seconds} s (default)',
      'value.timeout': '{seconds} s',
      'value.host': 'Distributed by the enterprise (configure a custom override token below if needed)',
      'card.action.manual': 'Specify manually',
      'card.action.auto': 'Use automatic',
      'card.action.edit': 'Change',
      'card.action.done': 'Done',
      'field.cliPath.hint': 'Takes effect after saving; this page does not judge the file suffix — runtime failures explain themselves.',
      'field.cliPath.restoreHint': 'Saving only removes the local override of this key.',
      'field.cliPath.resolved': 'Runs {bin} at call time',
      'field.cliPath.reason.notFound': 'No such entry: give the full path, or add its folder to PATH',
      'field.cliPath.reason.wrapper': 'This file is a wrapper script and cannot start without a shell · point at the native program inside the package',
      'field.cliPath.reason.shimUnresolved': 'Only a wrapper script was found and no native program could be located · give the full native path',
      'field.cliPath.reason.shimUnreadable': 'The wrapper script could not be read · give the native program path directly',
      'field.cliPath.reason.unknown': 'The entry cannot start the way this plugin launches it · give the full native path',
      'field.timeoutMs.hint': 'In milliseconds, 1000–600000; clear it to fall back to the shared value or the default.',
      'placeholder.cliPath': 'Paste the full path of the gitee CLI',
      'placeholder.timeoutMs': '20000',
      'action.save': 'Save',
      'action.saving': 'Saving…',
      'action.refresh': 'Refresh',
      'receipt.save': 'Save',
      'receipt.applied': 'Apply',
      'receipt.check': 'Startup',
      'save.check.ok': 'Ready · {version}',
      'save.check.noEntry': 'Cannot start · no executable Gitee CLI resolved',
      'save.check.notSpawnable': 'Cannot start · the path is a wrapper script, not directly executable',
      'save.check.spawnFailed': 'Cannot start · the program failed to launch (check path and permissions)',
      'save.check.timedOut': 'Cannot start · no response within 8s',
      'save.check.nonzeroExit': 'Cannot start · the version command exited non-zero',
      'save.untouched': 'No changes',
      'save.saved': 'Saved',
      'save.applied': 'Applied at runtime',
      'save.notApplied': 'Saved; not applied · {reason}',
      'save.conflict': 'Save conflict · the configuration changed elsewhere; refresh and retry (draft kept)',
      'save.invalid': 'Save rejected · fix the fields below',
      'save.unavailable': 'Cannot save · the local configuration surface is unavailable',
      'save.pending': 'Result pending · the write timed out; the configuration was re-read for reconciliation; draft kept',
      'save.nochange': 'Nothing to save',
      'footer.declaration': 'This page only shows local visibility; it does not represent business authorization.',
      'unavailable.title': 'Local configuration surface unavailable',
      'unavailable.body': 'No writable configuration entry was found, so this page is read-only. Confirm the {entry} entry exists in the profile.',
      'unavailable.readonly': 'The current profile does not allow writing local configuration; this page is read-only.',
      'error.load': 'Failed to read configuration · {reason}',
      'error.retry': 'Retry',
      'credential.title': 'Gitee',
      'credential.state.follow': 'Uses local CLI sign-in (works automatically, no setup needed)',
      'credential.state.hosted': 'Saved separately here (takes priority over local environment)',
      'credential.state.signedOut': 'Sign in under Settings → Enterprise account to use saved credentials',
      'credential.state.unavailable': 'Uses local CLI sign-in (standalone mode: works with local environment)',
      'credential.state.mismatchTag': 'Disabled (account mismatch)',
      'credential.state.mismatch': 'A saved credential from another enterprise account was disabled for safety',
      'credential.state.pending': 'A previous credential save is still in progress; wait a moment',
      'credential.state.keychainTag': 'Secure storage unavailable',
      'credential.state.keychainUnavailable': 'Local secure storage is temporarily unavailable; retry or sign in with local CLI',
      'credential.state.loading': 'Reading Gitee credential status…',
      'credential.state.loadFailed': 'Unable to read credential status right now; retry later',
      'credential.risk.title': 'Security notice: plaintext persistent credential file detected on this machine',
      'credential.risk.body': 'A plaintext Gitee configuration file may expose credentials. Switch to keychain-backed CLI sign-in or save an encrypted credential here instead; this app never alters your local files.',
      'credential.action.specify': 'Set custom token',
      'credential.action.overrideRisk': 'Save encrypted token here',
      'credential.action.replace': 'Replace token',
      'credential.action.reset': 'Clear and use local sign-in',
      'credential.action.clearOld': 'Clear old credential',
      'credential.action.resetAccount': 'Set with current account',
      'credential.action.save': 'Save token',
      'credential.action.saving': 'Saving…',
      'credential.action.clearing': 'Clearing…',
      'credential.action.cancel': 'Cancel',
      'credential.action.retry': 'Retry',
      'credential.input.label': 'Gitee access token (write-only)',
      'credential.input.placeholder': 'Enter a new Gitee access credential',
      'credential.input.hint': 'Once saved here, this app uses it in place of local environment settings; the saved value is never shown again.',
      'credential.details.title': 'Troubleshooting · environment variables',
      'credential.details.envVars': 'Detected local environment variables: {names}',
      'credential.notice.saved': 'Saved separately here (takes priority over local environment)',
      'credential.notice.cleared': 'Cleared custom credential; restored local sign-in behavior',
      'credential.fail.invalid': 'Enter a valid credential value before saving',
      'credential.fail.notSignedIn': 'Sign in under Settings → Enterprise account before saving or clearing',
      'credential.fail.pending': 'Previous credential update is still in progress; retry shortly (draft kept)',
      'credential.fail.keychainUnavailable': 'Local secure storage is temporarily unavailable; retry or sign in with local CLI',
      'credential.fail.ownerMismatch': 'An older credential belongs to another enterprise account; clear or replace it below',
      'credential.fail.notFound': 'Gitee credential extension is not registered yet; verify account services',
      'credential.fail.generic': 'Credential update failed; retry in a moment',
      'tab.title': 'Gitee Tools',
      'tab.pill.ready': 'Ready',
      'tab.pill.iamNotReady': 'IAM CLI not ready',
      'tab.pill.missing': 'Not found',
      'tab.pill.unconfigured': 'Needs setup',
      'tab.pill.loading': 'Checking…',
      'tab.pill.unavailable': 'Unavailable',
      'tab.desc.ready': 'Connects code repositories and pull requests. Ready automatically.',
      'tab.desc.iamNotReady': 'Complete IAM CLI installation or sign-in using the guidance above; Gitee tools are unavailable until then.',
      'tab.desc.missing': 'Gitee tool was not found on this machine. Choose its location in Advanced settings.',
      'tab.desc.unconfigured': 'Gitee tool is not configured yet. Choose its location in Advanced settings.',
      'tab.desc.loading': 'Checking local Gitee tool status…',
      'tab.desc.unavailable': 'Gitee service is temporarily unreachable. Try Recheck above in a moment.',
      'tab.advanced.open': 'Advanced settings',
      'tab.advanced.close': 'Hide advanced settings',
      'tab.action.pickNow': 'Choose location',
      'tab.action.browse': 'Browse file',
      'tab.action.resetAuto': 'Use auto-detect',
      'tab.field.cliPath': 'Custom tool location',
      'tab.field.cliPath.placeholder': 'Leave blank for auto-detect, or browse for a file',
      'tab.field.cliPath.hint': 'Only needed when auto-detect cannot find the tool. Changes save and verify automatically.',
      'tab.field.timeoutSeconds': 'Timeout (seconds)',
      'tab.field.timeoutSeconds.placeholder': 'Default {seconds} s',
      'tab.field.timeoutSeconds.hint': 'Maximum wait time per operation (1–600 seconds). Saves automatically.',
      'tab.invalid.timeoutSeconds': 'Enter a whole number between 1 and 600 seconds.',
      'tab.feedback.saving': 'Saving and verifying…',
      'tab.feedback.saved': 'Saved and verified automatically.',
      'tab.feedback.savedOnly': 'Saved automatically.',
      'tab.feedback.restored': 'Restored auto-detect and saved.',
      'tab.feedback.checkWarn': 'Saved, but verification did not pass yet. Please check the selected file.',
      'tab.feedback.conflict': 'Settings changed elsewhere; refreshed the latest status.',
      'tab.feedback.failed': 'Could not save right now. Please try again.',
      'tab.feedback.readonly': 'Settings are currently read-only and cannot be changed.',
    };

    function normalize(value) {
      return typeof value === 'string' ? value.trim() : value === null || value === undefined ? '' : String(value);
    }

    /** 只删 `keys` 里存在的键；一个都没删到时原样返回，避免一次无意义的重渲染。 */
    function withoutKeys(previous, keys) {
      let next = null;
      for (const key of keys) {
        if (!Object.prototype.hasOwnProperty.call(previous, key)) continue;
        if (next === null) next = { ...previous };
        delete next[key];
      }
      return next ?? previous;
    }

    /** 毫秒 → 秒：`20000` 显示成 `20 秒`，1500 显示成 `1.5 秒`（不四舍五入成整数骗人）。 */
    function secondsOf(value) {
      const ms = Number(value);
      if (!Number.isFinite(ms) || ms <= 0) return '';
      return Number.isInteger(ms / 1000) ? String(ms / 1000) : (ms / 1000).toFixed(1);
    }

    function GitBranchIcon() {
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
        h('line', { x1: 6, y1: 3, x2: 6, y2: 15 }),
        h('circle', { cx: 18, cy: 6, r: 3 }),
        h('circle', { cx: 6, cy: 18, r: 3 }),
        h('path', { d: 'M18 9a9 9 0 0 1-9 9' }),
      );
    }

    function GiteeCardHeader({ t }) {
      return h(
        'div',
        { className: 'fge-card-header' },
        h('span', { className: 'fge-avatar', 'aria-hidden': 'true' }, h(GitBranchIcon)),
        h(
          'div',
          { className: 'fge-card-head-text' },
          h('h3', { className: 'fge-title' }, t('title')),
          h('p', { className: 'fge-intro' }, t('intro')),
        ),
      );
    }

    function StatusLine({ tone, text, actions }) {
      return h(
        'div',
        { className: `fge-status fge-status-${tone}`, role: 'status', 'aria-live': 'polite' },
        h('span', { className: 'fge-dot', 'aria-hidden': 'true' }),
        h('span', { className: 'fge-status-text' }, text),
        actions === null || actions === undefined ? null : h('span', { className: 'fge-status-actions' }, actions),
      );
    }

    function SaveReceipt({ t, receipt }) {
      if (receipt === null) return null;
      const lines = [];
      if (receipt.saved !== null) lines.push(['save', receipt.saved]);
      if (receipt.applied !== null) lines.push(['applied', receipt.applied]);
      if (receipt.check !== null && receipt.check !== undefined) lines.push(['check', receipt.check]);
      if (lines.length === 0) return null;
      return h(
        'div',
        { className: 'fge-receipt', role: 'status', 'aria-live': 'polite' },
        lines.map(([key, line]) =>
          h(
            'div',
            { className: 'fge-receipt-line', key },
            h('span', { className: 'fge-receipt-key' }, t(`receipt.${key}`)),
            h('span', { className: line.error === true ? 'fge-receipt-error' : undefined }, line.text),
          ),
        ),
      );
    }

    function Skeleton() {
      return h(
        'div',
        { className: 'fge-skeleton', 'aria-hidden': 'true' },
        h('div', { className: 'fge-skeleton-row' }),
      );
    }

    function UnavailableNote({ t, reason, entryId }) {
      const body = reason === 'GITEE_CONFIG_UNAVAILABLE' ? t('unavailable.body', { entry: entryId }) : t('unavailable.readonly');
      return h(
        'div',
        { className: 'fge-unavailable', role: 'note' },
        h('span', { className: 'fge-unavailable-title' }, t('unavailable.title')),
        h('span', { className: 'fge-unavailable-body' }, body),
      );
    }

    /** 请求截止时间：以后端配置的 CLI 预算为准，加少量开销并限幅（#406）。 */
    const REQUEST_DEADLINE_MARGIN_MS = 3000;
    const REQUEST_DEADLINE_MIN_MS = 5000;
    const REQUEST_DEADLINE_MAX_MS = 120000;
    const DEFAULT_CLI_BUDGET_MS = 20000;

    function budgetOf(snapshot) {
      const raw = Number(snapshot?.entries?.timeoutMs?.value);
      return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_CLI_BUDGET_MS;
    }

    function deadlineOf(snapshot) {
      const withMargin = budgetOf(snapshot) + REQUEST_DEADLINE_MARGIN_MS;
      return Math.min(Math.max(withMargin, REQUEST_DEADLINE_MIN_MS), REQUEST_DEADLINE_MAX_MS);
    }

    /**
     * 带截止时间与可取消的 fetch：把「超时 / 卸载取消 / 其它失败」变成三种可区分结果，
     * 而不是都落进同一个 catch（#406 要求两种失败可区分）。
     */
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

    function GiteeSection(props) {
      const t = props?.t ?? ((key) => key);
      // 宿主/用例可显式给一个更紧的截止时间（默认按配置里的 CLI 预算推算）。
      const explicitDeadline = Number(props?.requestDeadlineMs);
      const [reading, setReading] = React.useState({ mode: 'loading', snapshot: null, reason: null });
      const [staged, setStaged] = React.useState({});
      const [errors, setErrors] = React.useState({});
      const [saving, setSaving] = React.useState({ state: 'idle', at: null, applied: null, selfcheck: null });
      const [editing, setEditing] = React.useState({});
      const [notice, setNotice] = React.useState(null);
      const mounted = React.useRef(true);
      const snapshotRef = React.useRef(null);
      const readSeq = React.useRef(0);
      const sessionEpoch = React.useRef(0);
      const abortRef = React.useRef(null);
      // 写请求超时后的一次回查必须保留草稿：回查只是核对结果，不是"用户提交成功"。
      const preserveDrafts = React.useRef(false);

      React.useEffect(() => {
        // StrictMode 会先卸载再挂载：清理里置 false，重挂时必须显式置回 true。
        mounted.current = true;
        // 整个组件生命周期共用一个取消源：卸载时一次 abort，所有在途请求都收到。
        abortRef.current = typeof AbortController === 'function' ? new AbortController() : null;
        return () => {
          mounted.current = false;
          sessionEpoch.current += 1;
          const controller = abortRef.current;
          abortRef.current = null;
          if (controller !== null) controller.abort('unmount');
        };
      }, []);

      /**
       * 回填快照并清草稿。传了 `submitted` 就只清这次 POST 提交的键。
       *
       * 保存是异步的：回包到达前用户可能在别的字段里继续写，甚至事件在"禁用"生效前已经入队。
       * 无条件清空 `staged` 会把这些回包之后才有的草稿静默丢掉，看起来就像白输入了一遍。
       */
      function applySnapshot(snapshot, submitted = null) {
        if (!mounted.current) return;
        snapshotRef.current = snapshot;
        const submittedKeys = Array.isArray(submitted) ? submitted : null;
        if (submittedKeys === null) {
          setStaged({});
          setEditing({});
          setErrors({});
        } else {
          setStaged((previous) => withoutKeys(previous, submittedKeys));
          setEditing((previous) => withoutKeys(previous, submittedKeys));
          setErrors((previous) => withoutKeys(previous, submittedKeys));
        }
        const writable = !(snapshot?.writable && snapshot.writable.ok === false);
        setReading({ mode: writable ? 'ready' : 'degraded', snapshot, reason: snapshot?.reason ?? null });
      }

      /**
       * 回查失败时不能把保存态留在 `rechecking`：那会让保存键永久禁用。
       * 统一收敛为 `pending`（结果仍待确认），并清掉草稿保留标记，下一次刷新回到常规路径。
       */
      function settleFailedRecheck() {
        if (!preserveDrafts.current) return;
        preserveDrafts.current = false;
        setSaving((previous) => (
          previous !== null && previous.state === 'rechecking'
            ? { state: 'pending', at: new Date().toISOString(), applied: null, selfcheck: null }
            : previous
        ));
      }

      async function readJson(response) {
        try {
          return await response.json();
        } catch {
          return null;
        }
      }

      // 读快照。Gitee 分区只有"读"和"写"两个动作，没有探测：`?refresh=1` 是
      // 检查动作的专属参数（AC-10），本分区不发。
      const load = React.useCallback(async () => {
        const seq = readSeq.current + 1;
        readSeq.current = seq;
        // 新一轮读取即换代：刷新后到达的旧保存回执不得覆盖刚读回来的快照。
        sessionEpoch.current += 1;
        if (!mounted.current) return;
        setReading((previous) => (previous.snapshot === null ? { mode: 'loading', snapshot: null, reason: null } : previous));
        const url = CLI_ENDPOINT;
        try {
          const outcome = await fetchWithDeadline(
            url,
            { method: 'GET', headers: READ_HEADERS, credentials: 'same-origin' },
            { deadlineMs: Number.isFinite(explicitDeadline) && explicitDeadline > 0 ? explicitDeadline : deadlineOf(snapshotRef.current), signal: abortRef.current?.signal ?? null },
          );
          if (seq !== readSeq.current || !mounted.current) return; // 迟到或已卸载：都不更新状态
          if (outcome.kind === 'aborted') return; // 卸载取消：静默丢弃
          if (outcome.kind === 'timeout') {
            setReading({ mode: 'failed', snapshot: null, reason: 'GITEE_TIMEOUT' });
            settleFailedRecheck();
            return;
          }
          if (outcome.kind !== 'ok') {
            setReading({ mode: 'failed', snapshot: null, reason: 'ENDPOINT_UNREACHABLE' });
            settleFailedRecheck();
            return;
          }
          const response = outcome.response;
          const body = await readJson(response);
          // 读响应体（流式解析）期间可能已经有更新的读取或卸载：解析完再判一次。
          if (seq !== readSeq.current || !mounted.current) return;
          if (body === null || typeof body !== 'object') {
            setReading({ mode: 'failed', snapshot: null, reason: 'GITEE_SNAPSHOT_FAILED' });
            settleFailedRecheck();
            return;
          }
          if (preserveDrafts.current) {
            preserveDrafts.current = false;
            applySnapshot(body, []); // 不按提交清理：草稿与编辑态都要留给用户确认
            setSaving({ state: 'pending', at: new Date().toISOString(), applied: null, selfcheck: null });
          } else {
            applySnapshot(body);
          }
        } catch (error) {
          if (seq !== readSeq.current || !mounted.current) return;
          setReading({ mode: 'failed', snapshot: null, reason: error?.name === 'AbortError' ? 'ENDPOINT_UNREACHABLE' : 'ENDPOINT_UNREACHABLE' });
          settleFailedRecheck();
        }
      }, []);

      React.useEffect(() => {
        load();
      }, [load]);

      const snapshot = reading.snapshot;
      const entryOf = (field) => snapshotRef.current?.entries?.[field] ?? { origin: 'unset' };
      /** "本机有覆盖"= 本机覆盖层里有这个键；`origin` 说的是生效值来自哪一层，不是这件事。 */
      const localOf = (field) => {
        const override = entryOf(field).override;
        return override !== null && override !== undefined && String(override).trim() !== '';
      };

      /** 页面上显示的值：有草稿用草稿，否则用生效值（与"本机覆盖层"无关，显示的是最终值）。 */
      function displayValue(field) {
        if (Object.prototype.hasOwnProperty.call(staged, field)) {
          return staged[field] === null ? '' : String(staged[field]);
        }
        const value = entryOf(field).value;
        return value === null || value === undefined ? '' : String(value);
      }

      /**
       * 行卡上的一句话（DESIGN §5）：只有与本机公共值不同时才给覆盖值；
       * 相同给「沿用公共值」。未改动的字段不会出现一排「未配置」。
       */
      function cardValueOf(field) {
        if (Object.prototype.hasOwnProperty.call(staged, field)) {
          const raw = staged[field];
          if (raw === null || normalize(raw) === '') return { text: t('value.inherited'), own: false };
          if (field === 'timeoutMs') return { text: t('value.timeout', { seconds: secondsOf(raw) }), own: true };
          return { text: String(raw), own: true };
        }
        const entry = entryOf(field);
        const override = entry.override;
        const hasOverride = override !== null && override !== undefined && String(override).trim() !== '';
        if (hasOverride) {
          if (normalize(override) === normalize(entry.inherited)) return { text: t('value.inherited'), own: false };
          if (field === 'timeoutMs') return { text: t('value.timeout', { seconds: secondsOf(override) }), own: true };
          return { text: String(override), own: true };
        }
        if (field === 'timeoutMs' && entry.origin === 'default') {
          return { text: t('value.timeoutDefault', { seconds: secondsOf(entry.value) }), own: false };
        }
        if (field === 'cliPath' && entry.origin === 'default') {
          const tool = entry.tool ?? 'gh';
          return { text: t(entry.spawnable === true ? 'value.detected' : 'value.missing', { tool }), own: false };
        }
        return { text: t('value.inherited'), own: false };
      }

      /**
       * `cliPath` 的解析事实行（r18）：运行时到底会启动哪个程序，或为什么起不来。
       *
       * 保存侧仍宽松（不判后缀），但"存得下"不等于"起得来"：win32 上 npm 全局安装只留 shim，
       * 真正能 exec 的程序在包内。宿主已在装配期解析，这里只把结论说出来——不在页面上重算，
       * 也不把配进包装脚本的人留到第一次调用才看到 `SPAWN_FAILED`。
       */
      function cliPathFacts() {
        const entry = entryOf('cliPath');
        if (entry === null || typeof entry !== 'object') return null;
        const bin = normalize(entry.bin);
        if (bin !== '' && bin !== normalize(entry.value)) {
          return h('span', { className: 'fge-hint' }, t('field.cliPath.resolved', { bin }));
        }
        const reason = entry.reason;
        if (reason === null || reason === undefined || reason === '') return null;
        const keyOf = {
          'not-found': 'field.cliPath.reason.notFound',
          'wrapper-entry': 'field.cliPath.reason.wrapper',
          'shim-unresolved': 'field.cliPath.reason.shimUnresolved',
          'no-native': 'field.cliPath.reason.shimUnresolved',
          'shim-unreadable': 'field.cliPath.reason.shimUnreadable',
        };
        return h('span', { className: 'fge-hint' }, t(keyOf[reason] ?? 'field.cliPath.reason.unknown'));
      }

      function isChanged(field) {
        if (!Object.prototype.hasOwnProperty.call(staged, field)) return false;
        const entry = entryOf(field);
        // 与"本机覆盖层"比，而不是与生效值比：POST 写的就是覆盖层。
        const base = entry.override === null || entry.override === undefined ? '' : normalize(entry.override);
        const next = staged[field] === null ? '' : normalize(staged[field]);
        // 没有覆盖时留空 = 没改动（点了「手动指定」又没填，不该发一次 null 写）。
        if (next === '' && base === '') return false;
        return next !== base;
      }

      function onInput(field, value) {
        setStaged((previous) => ({ ...previous, [field]: value }));
        setErrors((previous) => {
          if (!Object.prototype.hasOwnProperty.call(previous, field)) return previous;
          const next = { ...previous };
          delete next[field];
          return next;
        });
        setNotice(null);
      }

      /** "手动指定"：先把输入框变成可编辑（staged 记空串），用户再填路径。 */
      function takeOver(field) {
        setEditing((previous) => ({ ...previous, [field]: true }));
        if (!Object.prototype.hasOwnProperty.call(staged, field)) {
          setStaged((previous) => ({ ...previous, [field]: '' }));
        }
      }

      /** "改为自动"：提交 `null` = 只删这一个键的本机覆盖。 */
      function restore(field) {
        setEditing((previous) => ({ ...previous, [field]: false }));
        setStaged((previous) => ({ ...previous, [field]: null }));
        setErrors((previous) => {
          const next = { ...previous };
          delete next[field];
          return next;
        });
      }

      async function save() {
        const current = snapshotRef.current;
        if (current === null || saving.state === 'saving') return;
        const fields = {};
        for (const field of PAGE_FIELDS) {
          if (!isChanged(field)) continue;
          const raw = staged[field];
          if (raw === null) {
            fields[field] = null;
            continue;
          }
          const text = normalize(raw);
          if (text === '') {
            fields[field] = null;
            continue;
          }
          fields[field] = field === 'timeoutMs' ? Number(text) : text;
        }
        if (Object.keys(fields).length === 0) {
          setNotice({ key: 'save.nochange', error: false });
          return;
        }
        setNotice(null);
        const epoch = sessionEpoch.current;
        setSaving({ state: 'saving', at: null, applied: null });
        setErrors({});
        try {
          const outcome = await fetchWithDeadline(
            CLI_ENDPOINT,
            {
              method: 'POST',
              headers: REQUEST_HEADERS,
              credentials: 'same-origin',
              body: JSON.stringify({ revision: current.revision, fields }),
            },
            { deadlineMs: Number.isFinite(explicitDeadline) && explicitDeadline > 0 ? explicitDeadline : deadlineOf(snapshotRef.current), signal: abortRef.current?.signal ?? null },
          );
          if (epoch !== sessionEpoch.current || !mounted.current) return; // 迟到或已卸载：不认旧回执
          if (outcome.kind === 'aborted') return; // 卸载取消：不写状态
          if (outcome.kind === 'timeout') {
            // 写请求超时 = 结果未知：不重放、不清草稿，先回查一次再让用户确认。
            // 回查期间保持 rechecking（保存键禁用），回查完成后再转 pending 让用户决定。
            setSaving({ state: 'rechecking', at: new Date().toISOString(), applied: null, selfcheck: null });
            preserveDrafts.current = true;
            void load();
            return;
          }
          if (outcome.kind !== 'ok') throw outcome.cause ?? new Error('REQUEST_FAILED');
          const response = outcome.response;
          const body = await readJson(response);
          if (response.status === 409) {
            setSaving({ state: 'conflict', at: new Date().toISOString(), applied: null });
            return; // 保留 staged：草稿不能因为冲突被清掉
          }
          if (response.status === 422) {
            const mapped = {};
            const raw = body?.errors;
            if (raw !== null && typeof raw === 'object') {
              for (const field of PAGE_FIELDS) {
                if (typeof raw[field] === 'string') mapped[field] = raw[field];
              }
            }
            setErrors(mapped);
            setSaving({ state: 'invalid', at: new Date().toISOString(), applied: null });
            return;
          }
          if (response.status === 503) {
            setSaving({ state: 'unavailable', at: new Date().toISOString(), applied: null });
            return;
          }
          if (response.ok !== true || body?.ok !== true) {
            setSaving({ state: 'unavailable', at: new Date().toISOString(), applied: null });
            return;
          }
          if (body.snapshot !== null && typeof body.snapshot === 'object') applySnapshot(body.snapshot, Object.keys(fields));
          const applied = body.applied ?? null;
          setSaving({
            state: applied !== null && applied.ok === false ? 'saved-not-applied' : 'saved',
            at: new Date().toISOString(),
            applied,
            selfcheck: body.selfcheck ?? null,
          });
        } catch {
          if (epoch !== sessionEpoch.current || !mounted.current) return;
          setSaving({ state: 'unavailable', at: new Date().toISOString(), applied: null });
        }
      }

      if (reading.mode === 'loading') {
        return h(
          'div',
          { className: 'fge-root' },
          h(
            'div',
            { className: 'fge-surface' },
            h(GiteeCardHeader, { t }),
            h(StatusLine, { tone: 'unset', text: t('status.loading'), actions: null }),
            h(Skeleton),
          ),
        );
      }

      if (reading.mode === 'failed') {
        return h(
          'div',
          { className: 'fge-root' },
          h(
            'div',
            { className: 'fge-surface' },
            h(GiteeCardHeader, { t }),
            h(StatusLine, {
              tone: 'unavailable',
              text: t('status.unavailable', { reason: reading.reason ?? '' }),
              actions: h(
                'button',
                { type: 'button', className: 'fge-btn', onClick: () => load() },
                t('error.retry'),
              ),
            }),
          ),
        );
      }

      const writable = !(snapshot?.writable && snapshot.writable.ok === false);
      const localCount = PAGE_FIELDS.filter((field) => localOf(field)).length;
      const statusTone = writable ? (localCount > 0 ? 'ready' : 'unset') : 'unavailable';
      const statusText = writable
        ? localCount > 0
          ? t('status.ready', { n: localCount })
          : t('status.unconfigured')
        : t('status.unavailable', { reason: snapshot?.reason ?? 'GITEE_CONFIG_UNAVAILABLE' });

      const receipt = buildReceipt(t, saving);

      /**
       * 一张行卡：标签、值、右侧动作。
       *
       * 只有两个可编辑键；编辑态才渲染输入框（默认收起，页面不铺一排输入框）。
       * `cliPath` 有本机覆盖时多一个「改为自动」——提交 `null` 只删这一个键。
       */
      function renderFieldCard(field) {
        // 保存期间锁住编辑：否则回包会与"刚敲进去的草稿"抢同一份状态，而回包只认旧快照。
        const locked = !writable || saving.state === 'saving';
        const local = localOf(field);
        const isEditing = editing[field] === true;
        const shown = cardValueOf(field);
        const pendingRestore = Object.prototype.hasOwnProperty.call(staged, field) && staged[field] === null;
        const id = `fge-${field}`;
        const fieldError = errors[field];
        const invalid = typeof fieldError === 'string' && fieldError.length > 0;
        const actions = [];
        if (isEditing) {
          actions.push(
            h(
              'button',
              {
                key: 'done',
                type: 'button',
                className: 'fge-btn',
                disabled: locked,
                onClick: () => setEditing((previous) => ({ ...previous, [field]: false })),
              },
              t('card.action.done'),
            ),
          );
        } else {
          actions.push(
            h(
              'button',
              {
                key: 'edit',
                type: 'button',
                className: 'fge-btn',
                disabled: locked,
                onClick: () => {
                  if (local || field !== 'cliPath') {
                    setEditing((previous) => ({ ...previous, [field]: true }));
                    return;
                  }
                  takeOver(field);
                },
              },
              field === 'cliPath' ? t('card.action.manual') : t('card.action.edit'),
            ),
          );
        }
        if (field === 'cliPath' && local) {
          actions.push(
            h(
              'button',
              { key: 'auto', type: 'button', className: 'fge-btn', disabled: locked, onClick: () => restore(field) },
              t('card.action.auto'),
            ),
          );
        }
        return h(
          'div',
          { className: 'fge-card', key: field },
          h(
            'div',
            { className: 'fge-card-main' },
            h('span', { className: 'fge-card-label' }, t(`field.${field}`)),
            isEditing
              ? h(
                  React.Fragment,
                  null,
                  h('input', {
                    id,
                    className: field === 'timeoutMs' ? 'fge-input fge-scalar' : 'fge-input',
                    type: 'text',
                    inputMode: field === 'timeoutMs' ? 'numeric' : 'text',
                    value: displayValue(field),
                    placeholder: t(`placeholder.${field}`),
                    disabled: locked,
                    spellCheck: false,
                    autoComplete: 'off',
                    'aria-label': t(`field.${field}`),
                    'aria-invalid': invalid ? 'true' : 'false',
                    'aria-describedby': invalid ? `${id}-error` : `${id}-hint`,
                    onChange: (event) => onInput(field, event.target.value),
                  }),
                  invalid
                    ? h('p', { className: 'fge-hint fge-hint-error', id: `${id}-error`, role: 'alert' }, fieldError)
                    : h('p', { className: 'fge-hint', id: `${id}-hint` }, t(`field.${field}.hint`)),
                )
              : h('span', { className: shown.own ? 'fge-card-value fge-card-value-local fge-code' : 'fge-card-value' }, shown.text),
            // 「改为自动」是待保存的动作：只有点了它（草稿 = null）才解释"保存后只删这一个键"。
            field === 'cliPath' && pendingRestore && !isEditing
              ? h('span', { className: 'fge-hint' }, t('field.cliPath.restoreHint'))
              : null,
            field === 'cliPath' ? cliPathFacts() : null,
          ),
          h('div', { className: 'fge-card-actions' }, actions),
        );
      }

      return h(
        'div',
        { className: 'fge-root' },
        h(
          'div',
          { className: 'fge-surface' },
          h(GiteeCardHeader, { t }),
          h(StatusLine, { tone: statusTone, text: statusText, actions: null }),
          h(
            'div',
            { className: 'fge-cards' },
            renderFieldCard('cliPath'),
            renderFieldCard('timeoutMs'),
            h(
              'div',
              { className: 'fge-card', key: 'host' },
              h(
                'div',
                { className: 'fge-card-main' },
                h('span', { className: 'fge-card-label' }, t('field.host')),
                h('span', { className: 'fge-card-value' }, t('value.host')),
              ),
            ),
          ),
          writable ? null : h(UnavailableNote, { t, reason: snapshot?.reason ?? 'GITEE_CONFIG_UNAVAILABLE', entryId: snapshot?.entryId ?? 'heluo-gitee' }),
          h(
            'div',
            { className: 'fge-footer-bar' },
            h(
              React.Fragment,
              null,
              notice === null ? h(SaveReceipt, { t, receipt }) : h('p', { className: 'fge-hint', role: 'status' }, t(notice.key)),
            ),
            h(
              'div',
              { className: 'fge-footer-actions' },
              h('button', { type: 'button', className: 'fge-btn fge-btn-md', onClick: () => load() }, t('action.refresh')),
              h(
                'button',
                {
                  type: 'button',
                  className: 'fge-primary',
                  disabled: !writable || saving.state === 'saving' || saving.state === 'rechecking',
                  onClick: save,
                },
                saving.state === 'saving' ? t('action.saving') : t('action.save'),
              ),
            ),
          ),
          h(GiteeCredentialItem, { t }),
        ),
        h('p', { className: 'fge-footer' }, t('footer.declaration')),
      );
    }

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

    function readErrorCode(body) {
      if (!body || typeof body !== 'object') return null;
      if (typeof body.code === 'string') return body.code;
      if (body.error && typeof body.error.code === 'string') return body.error.code;
      return null;
    }

    function giteeCredentialFailKey(code) {
      if (typeof code === 'string' && Object.prototype.hasOwnProperty.call(EXT_CREDENTIAL_FAIL_KEYS, code)) {
        return EXT_CREDENTIAL_FAIL_KEYS[code];
      }
      return 'credential.fail.generic';
    }

    async function requestExtCredentialJson(url, options) {
      const response = await fetch(url, options);
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return { response, body };
    }

    /**
     * 内置在 GiteeSection 诊断面板中的 Gitee 独立凭据托管卡片。
     * 常态呈现静默「跟随本机登录」，仅在主动覆盖、存在账号冲突、安全存储异常或命中使用明文文件时展开提醒。
     */
    function GiteeCredentialItem(props) {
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
          const { response, body } = await requestExtCredentialJson(IAM_EXT_CREDENTIALS_ENDPOINT, {
            headers: IAM_READ_HEADERS,
            cache: 'no-store',
          });
          if (!mounted.current || reqSeq.current !== seq) return;
          if (!response.ok) {
            const code = readErrorCode(body);
            if ((response.status === 404 || response.status === 501) && !code) {
              setStatusView({ mode: 'ready', entry: { extensionId: 'gitee', state: 'IAM_UNAVAILABLE', envHitNames: [], plaintextRisk: false } });
              return;
            }
            if (code === 'IAM_NOT_SIGNED_IN') {
              setStatusView({ mode: 'ready', entry: { extensionId: 'gitee', state: 'IAM_NOT_SIGNED_IN', envHitNames: [], plaintextRisk: false } });
              return;
            }
            setStatusView({ mode: 'failed', entry: null });
            setFeedback({ tone: 'warn', text: t(giteeCredentialFailKey(code)) });
            return;
          }
          const list = Array.isArray(body?.credentials) ? body.credentials : [];
          const found = list.find((item) => item && item.extensionId === 'gitee') ?? null;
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
          const { response, body } = await requestExtCredentialJson(IAM_EXT_CREDENTIAL_ENDPOINT, {
            method: 'PUT',
            headers: IAM_MUTATION_HEADERS,
            body: JSON.stringify({ token: trimmed }),
          });
          if (!mounted.current || reqSeq.current !== seq) return;
          setBusyAction(null);
          if (!response.ok) {
            setFeedback({ tone: 'warn', text: t(giteeCredentialFailKey(readErrorCode(body))) });
            return;
          }
          const nextEntry = body?.credential
            ?? (Array.isArray(body?.credentials) ? body.credentials.find((item) => item && item.extensionId === 'gitee') : null)
            ?? { extensionId: 'gitee', state: 'HOSTED_ACTIVE', hosted: true, envHitNames: [], plaintextRisk: false };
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
          const { response, body } = await requestExtCredentialJson(IAM_EXT_CREDENTIAL_ENDPOINT, {
            method: 'DELETE',
            headers: IAM_MUTATION_HEADERS,
          });
          if (!mounted.current || reqSeq.current !== seq) return;
          setBusyAction(null);
          if (!response.ok) {
            setFeedback({ tone: 'warn', text: t(giteeCredentialFailKey(readErrorCode(body))) });
            return;
          }
          const nextEntry = body?.credential
            ?? (Array.isArray(body?.credentials) ? body.credentials.find((item) => item && item.extensionId === 'gitee') : null)
            ?? { extensionId: 'gitee', state: 'UNSET_NO_HOSTED', hosted: false, envHitNames: [], plaintextRisk: false };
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
      const hasPlaintextRisk = entry?.plaintextRisk === true;
      const riskFiles = Array.isArray(entry?.riskDetails?.files) ? entry.riskDetails.files.filter((file) => typeof file === 'string' && file.length > 0) : [];
      const envHitNames = Array.isArray(entry?.envHitNames) ? entry.envHitNames : [];

      const statusText = (() => {
        if (statusView.mode === 'loading') return t('credential.state.loading');
        if (statusView.mode === 'failed') return t('credential.state.loadFailed');
        if (isHosted) return t('credential.state.hosted');
        if (isMismatch) return t('credential.state.mismatchTag');
        if (isSignedOut) return t('credential.state.signedOut');
        if (isUnavailable) return t('credential.state.unavailable');
        if (isKeychainUnavailable) return t('credential.state.keychainTag');
        if (state === 'PENDING_WRITE') return t('credential.state.pending');
        return t('credential.state.follow');
      })();

      const statusClass = isHosted
        ? 'fge-cred-status fge-cred-status-ok'
        : isMismatch || isKeychainUnavailable
          ? 'fge-cred-status fge-cred-status-warn'
          : 'fge-cred-status';

      const actions = [];
      if (!isSignedOut && !isUnavailable && !openForm && statusView.mode === 'ready') {
        if (state === 'PENDING_WRITE') {
          actions.push(
            h('button', { type: 'button', className: 'fge-link', key: 'retry', disabled: busyAction !== null, onClick: () => void reload() }, t('credential.action.retry')),
          );
        } else if (isHosted) {
          actions.push(
            h('button', { type: 'button', className: 'fge-btn', key: 'replace', disabled: isPending, onClick: () => { setOpenForm(true); setFeedback(null); } }, t('credential.action.replace')),
            h('button', { type: 'button', className: 'fge-btn', key: 'reset', disabled: isPending, onClick: () => void clearToken() }, busyAction === 'clearing' ? t('credential.action.clearing') : t('credential.action.reset')),
          );
        } else if (isMismatch) {
          actions.push(
            h('button', { type: 'button', className: 'fge-btn', key: 'clearOld', disabled: isPending, onClick: () => void clearToken() }, busyAction === 'clearing' ? t('credential.action.clearing') : t('credential.action.clearOld')),
            h('button', { type: 'button', className: 'fge-btn', key: 'resetAccount', disabled: isPending, onClick: () => { setOpenForm(true); setFeedback(null); } }, t('credential.action.resetAccount')),
          );
        } else if (isKeychainUnavailable) {
          actions.push(
            h('button', { type: 'button', className: 'fge-btn', key: 'retry', disabled: isPending, onClick: () => void reload() }, t('credential.action.retry')),
          );
        } else if (state !== 'PENDING_WRITE') {
          actions.push(
            h('button', { type: 'button', className: 'fge-btn', key: 'specify', disabled: isPending, onClick: () => { setOpenForm(true); setFeedback(null); } }, hasPlaintextRisk ? t('credential.action.overrideRisk') : t('credential.action.specify')),
          );
        }
      } else if (statusView.mode === 'failed' && !openForm) {
        actions.push(
          h('button', { type: 'button', className: 'fge-btn', key: 'retry', disabled: isPending, onClick: () => void reload() }, t('credential.action.retry')),
        );
      }

      return h(
        'div',
        { className: 'fge-cred', 'data-extension-id': 'gitee', 'data-credential-state': state },
        h(
          'div',
          { className: 'fge-cred-head' },
          h(
            'div',
            { className: 'fge-cred-main' },
            h('span', { className: 'fge-cred-title' }, t('credential.title')),
            h('span', { className: statusClass }, statusText),
          ),
          actions.length > 0 ? h('div', { className: 'fge-cred-actions' }, actions) : null,
        ),
        isMismatch
          ? h('div', { className: 'fge-cred-alert', role: 'alert' }, h('span', null, t('credential.state.mismatch')))
          : null,
        isKeychainUnavailable
          ? h('div', { className: 'fge-cred-alert', role: 'alert' }, h('span', null, t('credential.state.keychainUnavailable')))
          : null,
        hasPlaintextRisk
          ? h(
              'div',
              { className: 'fge-cred-alert fge-cred-alert-risk', role: 'alert' },
              h('strong', null, t('credential.risk.title')),
              h('span', null, t('credential.risk.body')),
              riskFiles.length > 0
                ? h('ul', { className: 'fge-cred-files' }, riskFiles.map((file) => h('li', { key: file }, file)))
                : null,
            )
          : null,
        openForm
          ? h(
              'div',
              { className: 'fge-cred-form' },
              h('label', { className: 'fge-hint', htmlFor: 'fge-cred-input' }, t('credential.input.label')),
              h('input', {
                id: 'fge-cred-input',
                className: 'fge-input',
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
              h('p', { className: 'fge-hint' }, t('credential.input.hint')),
              h(
                'div',
                { className: 'fge-cred-form-actions' },
                h(
                  'button',
                  { type: 'button', className: 'fge-primary', disabled: isPending, onClick: () => void saveToken() },
                  busyAction === 'saving' ? t('credential.action.saving') : t('credential.action.save'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'fge-btn fge-btn-md',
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
              { className: 'fge-cred-details' },
              h('summary', null, t('credential.details.title')),
              h('p', { className: 'fge-hint' }, t('credential.details.envVars', { names: envHitNames.join(', ') })),
            )
          : null,
        feedback
          ? h(
              'p',
              {
                className: feedback.tone === 'warn' ? 'fge-hint fge-hint-error' : 'fge-hint',
                role: feedback.tone === 'warn' ? 'alert' : 'status',
                'aria-live': 'polite',
              },
              feedback.text,
            )
          : null,
      );
    }

    /**
     * 保存回执的两行（AC-8）：保存结论与应用结论各占一行，谁也不覆盖谁。
     * 两者来自同一次 POST 的响应，但语义上是两件事——"写进文件"不等于"运行时用上了"。
     */
    function buildReceipt(t, saving) {
      let saved = null;
      let applied = null;
      if (saving.state === 'saving' || saving.state === 'rechecking') saved = { text: t('action.saving'), error: false };
      else if (saving.state === 'saved' || saving.state === 'saved-not-applied') saved = { text: t('save.saved'), error: false };
      else if (saving.state === 'conflict') saved = { text: t('save.conflict'), error: true };
      else if (saving.state === 'invalid') saved = { text: t('save.invalid'), error: true };
      else if (saving.state === 'unavailable') saved = { text: t('save.unavailable'), error: true };
      else if (saving.state === 'pending') saved = { text: t('save.pending'), error: false };

      if (saving.applied !== null && saving.applied !== undefined) {
        applied = saving.applied.ok === true
          ? { text: t('save.applied'), error: false }
          : { text: t('save.notApplied', { reason: saving.applied.reason ?? '' }), error: true };
      }

      let check = null;
      const report = saving.selfcheck;
      if (report !== null && report !== undefined && typeof report === 'object') {
        const reason = typeof report.reason === 'string' ? report.reason : 'spawn-failed';
        const keyOf = {
          ok: 'save.check.ok',
          'no-entry': 'save.check.noEntry',
          'not-spawnable': 'save.check.notSpawnable',
          'spawn-failed': 'save.check.spawnFailed',
          'timed-out': 'save.check.timedOut',
          'nonzero-exit': 'save.check.nonzeroExit',
        }[reason] ?? 'save.check.spawnFailed';
        const version = typeof report.output === 'string' && report.output !== '' ? report.output : '—';
        check = { text: t(keyOf, { version }), error: reason !== 'ok' };
      }

      if (saved === null && applied === null && check === null) return null;
      return { saved, applied, check };
    }

    function ensureStyle() {
      if (typeof document === 'undefined') return null;
      const existing = document.querySelector(`style[data-plugin-css="${CSS_TAG_ID}"]`);
      if (existing) return null;
      const tag = document.createElement('style');
      tag.dataset.plugin = '@heluo/forge-plugin-gitee';
      tag.dataset.pluginCss = CSS_TAG_ID;
      tag.textContent = CSS;
      document.head.appendChild(tag);
      return () => tag.remove();
    }

    /**
     * `ctx.slots.register` 返回函数型 disposer（宿主内部是 `ctx.effect` 的返回值）。
     * 只认函数：拿到别的形态多半是宿主契约变了，凭猜测调 `.dispose()` 可能整个插件 fiber 被卸掉。
     */
    function releaseDisposable(handle) {
      if (typeof handle === 'function') handle();
    }

    const RECHECK_EVENT = 'heluo:engineering:recheck';

    /**
     * 研发工具容器子槽位组件（`heluo.engineering.tab`）：
     * 面向非工程用户的小白降噪视图——默认仅展示单状态胶囊与一句话说明，
     * 自定义路径（含文件选择）、超时（秒）与访问凭据全部收纳至可折叠「高级设置」，
     * 修改后自动保存并即时验证，无底部检查/保存按钮栏。
     */
    function GiteeEngineeringTab(props) {
      const t = props?.t ?? ((key) => key);
      const explicitDeadline = Number(props?.requestDeadlineMs);
      const [reading, setReading] = React.useState({ mode: 'loading', snapshot: null });
      const [expanded, setExpanded] = React.useState(false);
      const [cliPathDraft, setCliPathDraft] = React.useState('');
      const [timeoutDraft, setTimeoutDraft] = React.useState('');
      const [feedback, setFeedback] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const busyRef = React.useRef(false);
      const mountedRef = React.useRef(true);
      const snapshotRef = React.useRef(null);
      const readSeqRef = React.useRef(0);
      const abortRef = React.useRef(null);
      const fileInputRef = React.useRef(null);

      const syncDrafts = React.useCallback((snapshot) => {
        const entries = snapshot?.entries ?? {};
        const cliOverride = entries.cliPath?.override;
        const timeoutOverride = entries.timeoutMs?.override;
        setCliPathDraft(cliOverride === null || cliOverride === undefined ? '' : normalize(cliOverride));
        setTimeoutDraft(
          timeoutOverride === null || timeoutOverride === undefined || !Number.isFinite(Number(timeoutOverride))
            ? ''
            : String(secondsOf(Number(timeoutOverride))),
        );
      }, []);

      const load = React.useCallback(async ({ clearFeedback = false } = {}) => {
        const seq = readSeqRef.current + 1;
        readSeqRef.current = seq;
        if (!mountedRef.current) return;
        setReading((prev) => (prev.snapshot === null ? { mode: 'loading', snapshot: null } : prev));
        try {
          const outcome = await fetchWithDeadline(
            CLI_ENDPOINT,
            { method: 'GET', headers: READ_HEADERS, credentials: 'same-origin' },
            {
              deadlineMs: Number.isFinite(explicitDeadline) && explicitDeadline > 0
                ? explicitDeadline
                : deadlineOf(snapshotRef.current),
              signal: abortRef.current?.signal ?? null,
            },
          );
          if (seq !== readSeqRef.current || !mountedRef.current || outcome.kind === 'aborted') return;
          if (outcome.kind !== 'ok' || outcome.response.ok !== true) {
            setReading({ mode: 'failed', snapshot: null });
            return;
          }
          let body = null;
          try {
            body = await outcome.response.json();
          } catch {
            body = null;
          }
          if (seq !== readSeqRef.current || !mountedRef.current) return;
          if (body === null || typeof body !== 'object') {
            setReading({ mode: 'failed', snapshot: null });
            return;
          }
          snapshotRef.current = body;
          syncDrafts(body);
          if (clearFeedback) setFeedback(null);
          const writable = !(body?.writable && body.writable.ok === false);
          setReading({ mode: writable ? 'ready' : 'degraded', snapshot: body });
        } catch {
          if (seq !== readSeqRef.current || !mountedRef.current) return;
          setReading({ mode: 'failed', snapshot: null });
        }
      }, [explicitDeadline, syncDrafts]);

      React.useEffect(() => {
        mountedRef.current = true;
        abortRef.current = typeof AbortController === 'function' ? new AbortController() : null;
        void load();
        const onRecheck = () => { void load({ clearFeedback: true }); };
        const eventTarget = (typeof window !== 'undefined' && typeof window.addEventListener === 'function')
          ? window
          : (typeof globalThis !== 'undefined' && typeof globalThis.window?.addEventListener === 'function'
            ? globalThis.window
            : null);
        if (eventTarget !== null) {
          eventTarget.addEventListener(RECHECK_EVENT, onRecheck);
        }
        return () => {
          mountedRef.current = false;
          if (eventTarget !== null && typeof eventTarget.removeEventListener === 'function') {
            eventTarget.removeEventListener(RECHECK_EVENT, onRecheck);
          }
          const controller = abortRef.current;
          abortRef.current = null;
          if (controller !== null) controller.abort('unmount');
        };
      }, [load]);

      async function saveFields(fields) {
        const current = snapshotRef.current;
        if (current === null || busyRef.current) return;
        if (current.writable && current.writable.ok === false) {
          setFeedback({ tone: 'warn', text: t('tab.feedback.readonly') });
          return;
        }
        busyRef.current = true;
        setBusy(true);
        setFeedback({ tone: 'info', text: t('tab.feedback.saving') });
        try {
          const outcome = await fetchWithDeadline(
            CLI_ENDPOINT,
            {
              method: 'POST',
              headers: REQUEST_HEADERS,
              credentials: 'same-origin',
              body: JSON.stringify({ revision: current.revision, fields }),
            },
            {
              deadlineMs: Number.isFinite(explicitDeadline) && explicitDeadline > 0
                ? explicitDeadline
                : deadlineOf(snapshotRef.current),
              signal: abortRef.current?.signal ?? null,
            },
          );
          if (!mountedRef.current || outcome.kind === 'aborted') return;
          if (outcome.kind !== 'ok') {
            setFeedback({ tone: 'err', text: t('tab.feedback.failed') });
            return;
          }
          let body = null;
          try {
            body = await outcome.response.json();
          } catch {
            body = null;
          }
          if (!mountedRef.current) return;
          if (outcome.response.status === 409) {
            setFeedback({ tone: 'warn', text: t('tab.feedback.conflict') });
            void load();
            return;
          }
          if (outcome.response.ok !== true || body?.ok !== true) {
            setFeedback({ tone: 'err', text: t('tab.feedback.failed') });
            return;
          }
          if (body.snapshot !== null && typeof body.snapshot === 'object') {
            snapshotRef.current = body.snapshot;
            syncDrafts(body.snapshot);
            const writable = !(body.snapshot?.writable && body.snapshot.writable.ok === false);
            setReading({ mode: writable ? 'ready' : 'degraded', snapshot: body.snapshot });
          }
          const isRestored = Object.prototype.hasOwnProperty.call(fields, 'cliPath') && fields.cliPath === null;
          const selfcheckPassed = body.selfcheck !== undefined && body.selfcheck !== null && body.selfcheck.ok === true;
          const selfcheckFailed = body.selfcheck !== undefined && body.selfcheck !== null && body.selfcheck.ok !== true;
          const snapNotReady = body.snapshot !== null && typeof body.snapshot === 'object'
            && (body.snapshot.ready === false || Boolean(body.snapshot.entries?.cliPath?.reason));
          if (isRestored) {
            setFeedback({
              tone: snapNotReady || selfcheckFailed ? 'info' : 'ok',
              text: t('tab.feedback.restored'),
            });
          } else if (selfcheckFailed || (Object.prototype.hasOwnProperty.call(fields, 'cliPath') && snapNotReady)) {
            setFeedback({ tone: 'warn', text: t('tab.feedback.checkWarn') });
          } else if (snapNotReady) {
            setFeedback({ tone: 'info', text: t('tab.feedback.savedOnly') });
          } else {
            setFeedback({ tone: 'ok', text: selfcheckPassed ? t('tab.feedback.saved') : t('tab.feedback.savedOnly') });
          }
        } catch {
          if (!mountedRef.current) return;
          setFeedback({ tone: 'err', text: t('tab.feedback.failed') });
        } finally {
          busyRef.current = false;
          if (mountedRef.current) setBusy(false);
        }
      }

      function commitCliPath(rawValue) {
        const current = snapshotRef.current;
        if (current === null) return;
        const next = normalize(rawValue);
        const base = normalize(current.entries?.cliPath?.override);
        if (next === base) return;
        void saveFields({ cliPath: next === '' ? null : next });
      }

      function commitTimeoutSeconds(rawValue) {
        const current = snapshotRef.current;
        if (current === null) return;
        const trimmed = normalize(rawValue);
        const baseOverride = current.entries?.timeoutMs?.override;
        const baseSec = baseOverride === null || baseOverride === undefined ? '' : String(secondsOf(Number(baseOverride)));
        if (trimmed === baseSec) return;
        if (trimmed === '') {
          void saveFields({ timeoutMs: null });
          return;
        }
        if (!/^[1-9][0-9]*$/u.test(trimmed)) {
          setFeedback({ tone: 'err', text: t('tab.invalid.timeoutSeconds') });
          return;
        }
        const seconds = Number(trimmed);
        if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) {
          setFeedback({ tone: 'err', text: t('tab.invalid.timeoutSeconds') });
          return;
        }
        void saveFields({ timeoutMs: seconds * 1000 });
      }

      async function openFilePicker() {
        const bridge = typeof window !== 'undefined' ? window.heluoDesktop : null;
        const picker = typeof bridge?.selectFile === 'function'
          ? bridge.selectFile
          : (typeof bridge?.openFileDialog === 'function' ? bridge.openFileDialog : null);
        if (picker !== null) {
          try {
            const picked = await picker({ title: t('tab.field.cliPath') });
            const resolved = typeof picked === 'string' ? picked : (typeof picked?.path === 'string' ? picked.path : '');
            if (resolved !== '' && mountedRef.current) {
              setCliPathDraft(resolved);
              commitCliPath(resolved);
            }
            return;
          } catch {
            // 桌面桥不可用时退回浏览器文件选择
          }
        }
        if (fileInputRef.current && typeof fileInputRef.current.click === 'function') {
          fileInputRef.current.click();
        }
      }

      const snapshot = reading.snapshot;
      const cliEntry = snapshot?.entries?.cliPath ?? null;
      const timeoutEntry = snapshot?.entries?.timeoutMs ?? null;
      const isMissing = reading.mode !== 'loading' && reading.mode !== 'failed' && Boolean(cliEntry?.reason);
      const isNotReady = reading.mode !== 'loading' && reading.mode !== 'failed' && !isMissing && snapshot?.ready === false;
      const iamNotReady = reading.mode !== 'loading' && reading.mode !== 'failed' && snapshot?.iamCli?.ready === false;
      const isReadOnly = reading.mode === 'degraded';
      const defaultSeconds = secondsOf(Number(timeoutEntry?.value ?? 20000));
      const hasCustomPath = normalize(cliEntry?.override) !== '' || normalize(cliPathDraft) !== '';

      let pillTone = 'ok';
      let pillText = t('tab.pill.ready');
      let descText = t('tab.desc.ready');
      if (reading.mode === 'loading') {
        pillTone = 'unset';
        pillText = t('tab.pill.loading');
        descText = t('tab.desc.loading');
      } else if (reading.mode === 'failed') {
        pillTone = 'err';
        pillText = t('tab.pill.unavailable');
        descText = t('tab.desc.unavailable');
      } else if (isMissing) {
        pillTone = 'warn';
        pillText = t('tab.pill.missing');
        descText = t('tab.desc.missing');
      } else if (isNotReady) {
        pillTone = 'warn';
        pillText = t('tab.pill.unconfigured');
        descText = t('tab.desc.unconfigured');
      } else if (iamNotReady) {
        pillTone = 'warn';
        pillText = t('tab.pill.iamNotReady');
        descText = t('tab.desc.iamNotReady');
      }

      const feedbackClass = feedback === null
        ? 'fge-tab-feedback'
        : (feedback.tone === 'ok'
          ? 'fge-tab-feedback fge-tab-feedback-ok'
          : (feedback.tone === 'warn'
            ? 'fge-tab-feedback fge-tab-feedback-warn'
            : (feedback.tone === 'err' ? 'fge-tab-feedback fge-tab-feedback-err' : 'fge-tab-feedback')));

      return h(
        'div',
        { className: 'fge-root', 'data-testid': 'gitee-engineering-tab' },
        h(
          'div',
          { className: 'fge-tab-card' },
          h(
            'div',
            { className: 'fge-tab-head' },
            h(
              'div',
              { className: 'fge-tab-identity' },
              h('span', { className: 'fge-avatar', 'aria-hidden': 'true' }, h(GitBranchIcon)),
              h(
                'div',
                { className: 'fge-tab-title-wrap' },
                h(
                  'div',
                  { className: 'fge-tab-title-row' },
                  h('h3', { className: 'fge-tab-title' }, t('tab.title')),
                  h(
                    'span',
                    { className: `fge-pill fge-pill-${pillTone}`, role: 'status' },
                    h('span', { className: 'fge-pill-dot', 'aria-hidden': 'true' }),
                    pillText,
                  ),
                ),
                h('p', { className: 'fge-tab-desc' }, descText),
              ),
            ),
            h(
              'div',
              { className: 'fge-tab-actions' },
              (isMissing || isNotReady) && !expanded && !isReadOnly
                ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'fge-primary',
                    onClick: () => {
                      setExpanded(true);
                      void openFilePicker();
                    },
                  },
                  t('tab.action.pickNow'),
                )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'fge-btn',
                  'aria-expanded': expanded ? 'true' : 'false',
                  onClick: () => setExpanded((prev) => !prev),
                },
                expanded ? t('tab.advanced.close') : t('tab.advanced.open'),
              ),
            ),
          ),
          expanded
            ? h(
              'div',
              { className: 'fge-tab-panel' },
              h(
                'div',
                { className: 'fge-tab-field' },
                h('label', { className: 'fge-tab-label', htmlFor: 'fge-tab-cli-path' }, t('tab.field.cliPath')),
                h(
                  'div',
                  { className: 'fge-tab-input-row' },
                  h('input', {
                    id: 'fge-tab-cli-path',
                    type: 'text',
                    className: 'fge-input',
                    value: cliPathDraft,
                    disabled: busy || isReadOnly || reading.mode !== 'ready',
                    placeholder: t('tab.field.cliPath.placeholder'),
                    onChange: (event) => setCliPathDraft(event?.target?.value ?? ''),
                    onBlur: (event) => commitCliPath(event?.target?.value ?? cliPathDraft),
                    onKeyDown: (event) => {
                      if (event?.key === 'Enter' && !event?.isComposing) commitCliPath(event?.target?.value ?? cliPathDraft);
                    },
                  }),
                  h('input', {
                    ref: fileInputRef,
                    type: 'file',
                    className: 'fge-tab-file-hidden',
                    tabIndex: -1,
                    'aria-hidden': 'true',
                    onChange: (event) => {
                      const file = event?.target?.files?.[0];
                      const pickedPath = typeof file?.path === 'string' && file.path !== '' ? file.path : (file?.name ?? '');
                      if (pickedPath !== '') {
                        setCliPathDraft(pickedPath);
                        commitCliPath(pickedPath);
                      }
                    },
                  }),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'fge-btn',
                      disabled: busy || isReadOnly || reading.mode !== 'ready',
                      onClick: () => { void openFilePicker(); },
                    },
                    t('tab.action.browse'),
                  ),
                  hasCustomPath
                    ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'fge-btn',
                        disabled: busy || isReadOnly || reading.mode !== 'ready',
                        onClick: () => {
                          setCliPathDraft('');
                          void saveFields({ cliPath: null });
                        },
                      },
                      t('tab.action.resetAuto'),
                    )
                    : null,
                ),
                h('span', { className: 'fge-hint' }, t('tab.field.cliPath.hint')),
              ),
              h(
                'div',
                { className: 'fge-tab-field' },
                h('label', { className: 'fge-tab-label', htmlFor: 'fge-tab-timeout-sec' }, t('tab.field.timeoutSeconds')),
                h('input', {
                  id: 'fge-tab-timeout-sec',
                  type: 'number',
                  min: 1,
                  max: 600,
                  step: 1,
                  className: 'fge-input fge-tab-scalar',
                  value: timeoutDraft,
                  disabled: busy || isReadOnly || reading.mode !== 'ready',
                  placeholder: t('tab.field.timeoutSeconds.placeholder', { seconds: defaultSeconds }),
                  onChange: (event) => setTimeoutDraft(event?.target?.value ?? ''),
                  onBlur: (event) => commitTimeoutSeconds(event?.target?.value ?? timeoutDraft),
                  onKeyDown: (event) => {
                    if (event?.key === 'Enter' && !event?.isComposing) commitTimeoutSeconds(event?.target?.value ?? timeoutDraft);
                  },
                }),
                h('span', { className: 'fge-hint' }, t('tab.field.timeoutSeconds.hint')),
              ),
              feedback !== null ? h('div', { className: feedbackClass, role: 'status' }, feedback.text) : null,
              h(GiteeCredentialItem, { t, requestDeadlineMs: explicitDeadline }),
            )
            : null,
        ),
      );
    }

    function apply(ctx) {
      const t = ctx.locale.bind(NS);
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'forge-gitee: copy');
      ctx.effect(() => ensureStyle(), 'forge-gitee: styles');
      // 研发组合同时装了容器（`@heluo/forge-enterprise-bundle` 的 `forge-engineering` 分区）时，
      // 本插件不另占侧栏分区，而是把小白降噪面板挂进容器的子槽位 `heluo.engineering.tab`
      // （order 20，设计 §6.3）；单独安装单包（ADR-0012）时容器缺席，保留独立分区。
      //
      // 两个槽位的声明先后不定（容器可能晚于本插件 apply 声明，也可能在运行期被禁用而塌陷），
      // 因此不靠单向开关：用 `container` / `section` 两个声明标志 + `reconcile()` 收敛，
      // 任一标志变化都先按当前状态重建挂载，旧的挂载在新挂载成功之后才释放。
      const ENGINEERING_TAB_SLOT = 'heluo.engineering.tab';
      const SECTION_SLOT = 'settings.section';
      let container = false;
      let section = false;
      /** 当前唯一生效的挂载：`{ kind: 'tab' | 'section', release }`。 */
      let mounted;

      const mount = (kind) => {
        const release = kind === 'tab'
          ? ctx.slots.register({
            name: ENGINEERING_TAB_SLOT,
            id: 'gitee',
            order: 20,
            label: () => t('nav'),
            locale: NS,
            inject: () => ({ t }),
          }, GiteeEngineeringTab)
          : ctx.slots.register({
            name: SECTION_SLOT,
            id: 'gitee',
            order: 50,
            label: () => t('nav'),
            locale: NS,
            inject: () => ({ t }),
          }, GiteeSection);
        const previous = mounted;
        mounted = { kind, release };
        if (previous !== undefined) releaseDisposable(previous.release);
      };

      const reconcile = () => {
        const wanted = container ? 'tab' : (section ? 'section' : undefined);
        if (wanted === undefined) {
          const previous = mounted;
          mounted = undefined;
          if (previous !== undefined) releaseDisposable(previous.release);
          return;
        }
        if (mounted !== undefined && mounted.kind === wanted) return;
        try {
          mount(wanted);
        } catch (error) {
          // 卸载期 `ctx.effect` 已冻结（宿主抛 INACTIVE_EFFECT）：cleanup 里不该再冒泡。
          if (error?.code !== 'INACTIVE_EFFECT') throw error;
        }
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
        'forge-gitee: engineering tab',
      );
      ctx.effect(
        () => ctx.slots.inject(SECTION_SLOT, () => {
          section = true;
          reconcile();
          return () => {
            section = false;
            reconcile();
          };
        }),
        'forge-gitee: settings section',
      );
    }

    const inject = ['slots', 'locale'];

    return { apply, inject, GiteeSection, GiteeEngineeringTab, GiteeCredentialItem, StatusLine };
  },
});
