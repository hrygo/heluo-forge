// Readable labels for the stable approval reason codes. The codes stay in the
// machine-readable log; only the job summary renders these labels.

const approvalReasonLabels = {
  app_not_configured: '未配置批准用 GitHub App',
  approval_baseline_unverified: '批准基线未核实',
  approval_job_setup_failed: '批准作业准备失败',
  approval_failed: '批准执行失败',
  auto_approve_disabled: '自动批准未开启',
  blocker_publication_unverified: '阻断发现未完整发布',
  changes_requested: '结论为需要修改',
  draft_pr: '草稿 PR 不参与批准',
  expanded_approval_disabled: '扩大批准范围未开启',
  finding_limit_reached: '发现数达到硬上限',
  has_p0_p1: '存在未解决的 P0/P1',
  historical_evidence_unverified: '历史阻断线程的复查证据不完整',
  ineligible_repository: 'PR 来源仓库不符',
  invalid_pr_author: 'PR 作者信息无效',
  no_approval_decision: '未产生批准决定',
  no_native_review: '未取得原生评审结果',
  no_review_result: '本轮无结构化评审结果',
  non_main_base: '目标分支不是 main',
  open_blockers_remaining: '仍有未决阻断线程',
  p2_threshold_reached: 'P2 条数达到人工复核门槛',
  protection_policy_mismatch: '分支保护规则与预期不符',
  publication_unverified: '评审发布未核实',
  review_not_eligible: '评审不满足批准条件',
  revision_changed: '评审版本与捕获版本不一致',
  stale_approval_decision: '批准决定已过期',
  thread_resolver_unauthorized: '线程解决人不在维护者名单',
  thread_verification_changed: '线程状态在核对过程中变化',
  threads_unverified: '评审线程未核实',
  validation_failed: '评审校验失败',
};

const approvalReasonPrefixes = {
  coverage_unverified: ['覆盖证明未通过', {
    base_mismatch: '目标基准不一致',
    context: '评审上下文不符',
    file_count: '文件数与证明不符',
    file_list: '文件清单与证明不符',
    file_modes: '文件模式与证明不符',
    file_rows: '变更行与证明不符',
    missing: '缺少覆盖证明',
    multi_chunk_pr: '分块评审无法逐块核对',
    revision_mismatch: '评审版本与捕获版本不一致',
  }],
  sensitive_path_guard: ['触及敏感路径', {
    codeowners: 'CODEOWNERS',
    credential_keychain: '凭据钥匙串包',
    git_attributes: 'Git 属性',
    iam: 'IAM 包',
    lockfile: '锁文件',
    policy: '策略包',
    review_config: '洛神评审配置',
    review_scripts: '洛神评审脚本',
    sensitive_scan: '敏感扫描脚本',
    workflows: '工作流定义',
  }],
};

export function approvalReasonLabel(reason) {
  const code = String(reason);
  const label = approvalReasonLabels[code];
  if (label) return label;
  const split = code.indexOf(':');
  const [head, detail] = split === -1 ? [code, ''] : [code.slice(0, split), code.slice(split + 1)];
  const mapped = approvalReasonPrefixes[head];
  if (!mapped) return code;
  return detail ? mapped[0] + '（' + (mapped[1][detail] ?? detail) + '）' : mapped[0];
}
