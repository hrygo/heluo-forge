/**
 * Local development mock host for `dev/preview.html` (excluded from package files).
 * Covers `/mail/v1/*` routes in-memory for interactive dual-theme visual verification.
 */
const addr = (local: string, domain = 'corp.example') => [local, domain].join('@');
const DEMO_EMAIL = addr('alice');

// Valid 480x260 architecture-diagram PNG bytes for authentic AttachmentLightbox preview.
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAeAAAAEECAIAAAB/Y3BWAAAGf0lEQVR42u3dMUpsMRSAYbFyE5Zux03oElyCnZVbcRMWthGsAloNCGEKwUZQG7E0F09ukrnf4a/Pg5eZj3CZ+95RyuXt/eP/2WOPPfbYE7vnKGSLJCk8QEsSoCVJgJYkQEuSAC1JgJYkAVqSBGhJArQkCdCSBGhJEqAlSYCWJEBLkgAtSYCWJAFakgAtSTpAoE/PnyRJ3wFakgANaEkCtCQB+hfolAugJSmwKFfdoCXJIw5JAjSgJQnQgJYkQEsSoAEtSYCWJEADWpIALUmABrQkARrQkgRoSQI0oCUJ0JIEaEBLEqABLUmAliRAA1qSAC1JgAa0JAFakgRoSQI0oCWpF9ApF0BLUmBRrrpBS5JHHJIEaEBLEqAlSa0CtCQBWpIEaEkCtCQJ0JIEaEkSoCVJgJYkQEuSAC1JgJYkAVqSBGhJArQkCdCSBGhJEqAlCdCSJEBLkv4COuUSssgee+yxx57YPW7QkuQRhyQJ0JIEaEkSoCUJ0JIkQEuSAC1JgJYkzQf02cWrGtXu1I6v79Wodqd2cnunRgFagAY0oAENaEADGtACNKABLUADGtCABjSgSQpoQANagAY0oAVoQAMa0IAGNKABLUAL0IAGNKABDWhAA1qABjSgBWhAA1qABjSgAR0L9KcJnXWA9vccO+sA7e85dgBtAA1oQAP6B+iUS8iimj2AHgfo+nMH9AhAL/2eArov0FGuukG7QQPaDdp4xAFoQBtAAxrQgAY0oAENaEAD2gAa0IA2gAY0oAENaEADGtAG0AbQgAY0oAENaEAD2gAa0IA2gAY0oA2gAQ1oQAMa0AbQgAa0ATSgAQ1oQAMa0IA2gAY0oA2gAQ1oQAMa0IAGdFugHx6fD77DA9qpzQi0UwM0oAHt1AANaEADGtCABjSgAQ1opwZoQAPahwbQgAY0oAENaEAD2qkB2ocG0IAGNKABDWhAA9qpzQl0yiVkUc0eL6qM86JK/bl7UWWEF1WWfk+9qNL3RZUoV71JuFGgvUk4F9DeJJwLaK96G0ADGtCABjSgAQ1oA2gDaEADGtCABjSgAW0ADWhAG0ADGtCABjSgAQ1oQAPaABrQgDaABjSgAT0U0C+7/aRtGWinNiPQTg3QgAa0UwM0oAENaEADGtCABjSgnRqgAQ1oHxpAAxrQgAb0tEBfXt00CtDtgG53aoAGNKAB7dQADWi/gzYzAG1mBNoAGtCANoAGNKC3CrQ3CWcE2puEgAY0oAENaANoQAPaABrQgDaABjSgAQ1oQAMa0KYT0CmXkEU1ewA9DtD15w7oEYBe+j0FdF+go1x1g3aDBrQbtPGIYxtvEq7/7pN/i2PGU/Nvccx4aoD2oQE0oAENaEADGtCAdmqABjSgnRqgAQ1oQAMa0IAGNKAB7dQADWhA+9AAGtCABrTfQfsdtN9B+x20AbQBNKABDWhAAxrQgDaABjSgDaABDWgDaEADGtCABjSgAW0AbQANaEADGtCABjSgDaABDWgDaEADGtCABjSgAQ1oQBtAAxrQBtCABjSgAQ1oQAPaABrQgDaABjSgAQ1oQJu5gU65hCyq2QPocYCuP3dAjwD00u8poPsCHeWqG7QbNKDdoI1HHIAGtAE0oAENaEADGtCABjSgDaABDWgDaEADGtCABjSgAW0AbQANaEADGtCABjSgDaABDWgDaEAD2gAa0IAGNKABbQANaEAbQAMa0IAGNKABDWgDaEAD2gAa0IAGNKABDWhAAxrQBtCABrQBNKABDWhAAxrQgDaANoAGNKABDWhAAxrQBtCABrQBNKABbQANaEADugHQalFroNWi1kCrRasCnXIJWVSzB6PjAF1/7hgdAeil31OM9gU6ylU3aDdoQLtBa9Qb9Jp/mCQJ0JIEaEkSoCUJ0JIkQEuSAC1JgJYkAVqSAC1JArQkCdCSBGhJEqAlCdCSJEBLEqAlSYCWJAFakgAtSQK0JAFaktQH6JRLyKKaPS+7vSRNXZSHw92gHa2kLQA95SMORysJ0ICWJEADWhKgAS1JgAa0JAFakgANaEkCNKAlARrQkgRoQEsSoCUJ0ICWJEADWhKgAS1JgAa0JEADWpIADWhJArQkAdp/GitJ/ldvSRKgJQnQkqQ+QKdcQhbZY4899tgTu8cNWpI84pAkAVqSAC1JArQkAVqSBGhJEqAlCdCSJEBLEqAlSYCWJAFakgAtSQK0JAFakgRoSQK0JAnQkqQ/+gIaNk/uJQi8jwAAAABJRU5ErkJggg==';

function decodeBase64(b64: string): Uint8Array {
  const bin = globalThis.atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function jsonRes(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export function createPreviewBootstrap() {
  return {
    account: { accountId: 'acc_demo000000000000', email: DEMO_EMAIL },
    bound: true,
    auth: {
      state: 'connected' as 'needs-login' | 'authorizing' | 'connected' | 'unavailable',
      email: DEMO_EMAIL as string | null,
      reason: undefined as string | undefined,
      lastVerifiedAt: '2026-12-29T08:00:00.000Z' as string | null,
    },
    transport: { available: true },
    capabilities: {
      supportsFolderRole: true,
      supportsSentLookup: true,
      supportsOab: true,
      supportsReadState: true,
      supportsAttachmentDownload: true,
      supportsRecall: true,
      supportsScheduledBriefing: true,
    },
    settings: {
      syncIntervalSec: 60,
      oabSyncIntervalSec: 21600,
      undoDelayMs: 4500,
      signatureText: 'Alice\n平台研发部 · 小原 Work',
      internalDomains: ['corp.example'],
      updatedAt: '2026-12-29T08:00:00.000Z',
    },
    sync: { inFlight: false },
    unreadCount: 4,
    activeDraftCount: 1,
    legacyConflict: { detected: false, pluginId: null },
  };
}

interface MockMessage {
  id: string;
  folderId: string;
  spamState: 'clean' | 'spam' | 'unknown';
  direction: 'inbound' | 'outbound';
  isRead: boolean;
  from: { name: string; email: string };
  to: string[];
  toSummary?: string;
  cc: string[];
  subject: string;
  snippet: string;
  receivedAt: string;
  hasHtml: boolean;
  bodyText: string;
  bodyHtml?: string;
  hasAttachment: boolean;
  attachments: Array<{
    id: string;
    fileName: string;
    mimeType: string;
    byteSize: number;
    isInline: boolean;
    kind: 'attachment' | 'inline' | 'trs';
  }>;
  priority: 'P0' | 'P1' | 'P2';
  triageState: 'open' | 'done' | 'snoozed' | 'archived';
  snoozeUntil?: string | null;
  threadId: string | null;
  replied?: boolean;
  recall?: {
    id: string;
    messageId: string;
    state: 'pending_approval' | 'submitting' | 'recalled' | 'failed' | 'recall_unverified' | 'cancelled';
    recipientsResult: Array<{ emailAddress: string; status: number }>;
    errorCode: string | null;
    requestedAt: string;
    updatedAt: string;
  } | null;
}

interface MockTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  subjectPrefix: string;
  bodyTemplate: string;
  version: number;
  source: 'builtin' | 'custom';
  updatedAt: string;
}

export function installPreviewFetchMock(): void {
  const bootstrap = createPreviewBootstrap();
  const settings = { ...bootstrap.settings };
  let scheduledBriefingTask: {
    id: string;
    active: boolean;
    status: string;
    kind: 'weekly' | 'daily';
    time: string;
    timeZone: string;
    weekdays: number[];
    targetSessionId: string | null;
    updatedAt: string;
    executionActive: boolean;
    lastDelivery: {
      scheduledAt: string;
      deliveredAt: string;
      messageId: string;
      targetSessionId: string;
    } | null;
    lastDeliveredAt: string | null;
  } | null = {
    id: 'mock_sched_1',
    active: true,
    status: 'active',
    kind: 'weekly',
    time: '08:50',
    timeZone: 'Asia/Shanghai',
    weekdays: [1, 2, 3, 4, 5],
    targetSessionId: null,
    updatedAt: '2026-12-30T08:00:00.000Z',
    executionActive: false,
    lastDelivery: null,
    lastDeliveredAt: null,
  };

  const folders = [
    { id: 'inbox', name: '收件箱', role: 'inbox', unreadCount: 4, syncCursor: 'cur_in_1' },
    { id: 'sent', name: '已发送', role: 'sent', unreadCount: 0, syncCursor: 'cur_out_1' },
  ];

  const messages: MockMessage[] = [
    {
      id: 'm_101',
      folderId: 'inbox',
      spamState: 'clean',
      direction: 'inbound',
      isRead: false,
      from: { name: '王总（分管行领导）', email: addr('wang') },
      to: [DEMO_EMAIL, addr('zhang')],
      cc: [addr('chen')],
      subject: '【加急】2027 年一季度预算审批与架构评审材料确认',
      snippet: '请于今日 18:00 前反馈最终预算明细及架构变更风险说明。',
      receivedAt: '2026-12-29T01:40:00.000Z',
      hasHtml: false,
      bodyText:
        '各位好：\n\n请于今日 18:00 前反馈 REQ-2026-1208 对应的 2027 年一季度预算明细与架构变更风险说明。\n\n关联代码仓请核对 corp/platform#42 评审结论。\n\n谢谢配合！',
      hasAttachment: true,
      attachments: [
        { id: 'att_png', fileName: '架构拓扑图.png', mimeType: 'image/png', byteSize: 48_120, isInline: true, kind: 'inline' },
        { id: 'att_doc', fileName: '预算测算说明.doc', mimeType: 'application/msword', byteSize: 84_200, isInline: false, kind: 'attachment' },
        { id: 'att_docx', fileName: '架构评审要点.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', byteSize: 42_600, isInline: false, kind: 'attachment' },
        { id: 'att_txt', fileName: '评审摘要.txt', mimeType: 'text/plain', byteSize: 1_280, isInline: false, kind: 'attachment' },
      ],
      priority: 'P0',
      triageState: 'open',
      threadId: 'thr_budget',
      replied: false,
    },
    {
      id: 'm_102',
      folderId: 'inbox',
      spamState: 'clean',
      direction: 'inbound',
      isRead: false,
      from: { name: '李明（信息科技部）', email: addr('liming') },
      to: [DEMO_EMAIL],
      cc: [],
      subject: '关于生产发布窗口与变更审批流程的补充通知',
      snippet: '本周四晚间预留 22:00-23:30 发布窗口，请提前完成回归取证。',
      receivedAt: '2026-12-29T00:55:00.000Z',
      hasHtml: false,
      bodyText: 'Alice 你好：\n\n本周四晚间预留 22:00-23:30 发布窗口，请提前完成回归取证并提交值班名单。',
      hasAttachment: false,
      attachments: [],
      priority: 'P1',
      triageState: 'open',
      threadId: 'thr_release',
      replied: true,
    },
    {
      id: 'm_103',
      folderId: 'inbox',
      spamState: 'clean',
      direction: 'inbound',
      isRead: false,
      from: { name: '张华（安全合规组）', email: addr('zhang') },
      to: [DEMO_EMAIL],
      cc: [addr('wang')],
      subject: '季度终端数据脱敏与审计规则自查提醒',
      snippet: '请各研发团队在周五前完成规则覆盖核对并回执确认。',
      receivedAt: '2026-12-28T09:30:00.000Z',
      hasHtml: false,
      bodyText: '请各研发团队在本周五前完成数据脱敏与审计规则覆盖核对。',
      hasAttachment: true,
      attachments: [
        { id: 'att_pdf', fileName: '自查清单.txt', mimeType: 'text/plain', byteSize: 4_096, isInline: false, kind: 'attachment' },
      ],
      priority: 'P1',
      triageState: 'open',
      threadId: null,
      replied: false,
    },
    {
      id: 'm_104',
      folderId: 'inbox',
      spamState: 'clean',
      direction: 'inbound',
      isRead: false,
      from: { name: '赵敏（外部供应商）', email: addr('zhaomin', 'vendor.example') },
      to: [DEMO_EMAIL],
      cc: [],
      subject: '合同续签补充条款沟通记录',
      snippet: '附件为更新后的服务级别协议草案，请审阅反馈。',
      receivedAt: '2026-12-28T07:12:00.000Z',
      hasHtml: false,
      bodyText: 'Alice 您好：\n\n随信沟通合同续签补充条款，期待您方便时回复确认。',
      hasAttachment: false,
      attachments: [],
      priority: 'P2',
      triageState: 'snoozed',
      snoozeUntil: '2026-12-30T01:00:00.000Z',
      threadId: null,
      replied: false,
    },
    {
      id: 'm_105',
      folderId: 'inbox',
      spamState: 'clean',
      direction: 'inbound',
      isRead: true,
      from: { name: '陈杰（架构委员会）', email: addr('chen') },
      to: [DEMO_EMAIL],
      cc: [],
      subject: 'Re: 【加急】2027 年一季度预算审批与架构评审材料确认',
      snippet: '补充了客户端内存基线对比数据，供会前参考。',
      receivedAt: '2026-12-28T04:20:00.000Z',
      hasHtml: false,
      bodyText: '补充客户端内存基线对比数据，建议在评审材料第二页同步更新。',
      hasAttachment: false,
      attachments: [],
      priority: 'P1',
      triageState: 'open',
      threadId: 'thr_budget',
      replied: false,
    },
    {
      id: 'm_106',
      folderId: 'inbox',
      spamState: 'clean',
      direction: 'inbound',
      isRead: true,
      from: { name: '行政服务中心', email: addr('admin') },
      to: [DEMO_EMAIL],
      cc: [],
      subject: '元旦假期值班安排与园区通行提示',
      snippet: '请各部门按时提交假期值班表，园区东门正常开放。',
      receivedAt: '2026-12-27T08:00:00.000Z',
      hasHtml: false,
      bodyText: '请各部门于节前提交值班表。',
      hasAttachment: false,
      attachments: [],
      priority: 'P2',
      triageState: 'done',
      threadId: null,
      replied: false,
    },
    {
      id: 'm_201',
      folderId: 'sent',
      spamState: 'clean',
      direction: 'outbound',
      isRead: true,
      from: { name: 'Alice', email: DEMO_EMAIL },
      to: [addr('bob'), addr('chen')],
      toSummary: 'Bob 等 2 人',
      cc: [],
      subject: '请确认 2026 年四季度复盘材料提交节点',
      snippet: '请两位同事于 12 月 30 日前回复确认材料完成状态。',
      receivedAt: '2026-12-29T00:30:00.000Z',
      hasHtml: false,
      bodyText: 'Bob、陈杰：\n\n请于 12 月 30 日前确认四季度复盘材料是否就绪。',
      hasAttachment: false,
      attachments: [],
      priority: 'P2',
      triageState: 'open',
      threadId: 'thr_q4',
      recall: null,
    },
    {
      id: 'm_202',
      folderId: 'sent',
      spamState: 'clean',
      direction: 'outbound',
      isRead: true,
      from: { name: 'Alice', email: DEMO_EMAIL },
      to: [addr('liming')],
      toSummary: '李明',
      cc: [],
      subject: 'Re: 关于生产发布窗口与变更审批流程的补充通知',
      snippet: '收到，研发侧将于周四 18:00 前完成回执。',
      receivedAt: '2026-12-29T01:10:00.000Z',
      hasHtml: false,
      bodyText: '收到，研发侧将于周四 18:00 前完成回执。',
      hasAttachment: false,
      attachments: [],
      priority: 'P2',
      triageState: 'open',
      threadId: 'thr_release',
      recall: null,
    },
  ];

  const drafts: Array<{
    draftId: string;
    kind: 'new' | 'reply' | 'reply_all' | 'forward';
    sourceMessageId?: string | null;
    revision: number;
    state: 'active' | 'cancelled';
    from: string;
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    text: string;
    html?: string;
    draftDigest: string;
    toSummary: string;
    snippet: string;
    updatedAt: string;
    lockedByJobId: string | null;
  }> = [
    {
      draftId: 'dr_demo_1',
      kind: 'new',
      revision: 1,
      state: 'active',
      from: DEMO_EMAIL,
      to: [addr('bob'), addr('chen'), addr('zhang')],
      cc: [],
      bcc: [],
      subject: '关于本周架构评审会议纪要的补充确认',
      text: '各位好：\n\n以下是本周架构评审的核心决议，请核对补充。\n',
      draftDigest: 'sha256:demo1',
      toSummary: 'Bob 等 3 人',
      snippet: '以下是本周架构评审的核心决议…',
      updatedAt: '2026-12-29T01:20:00.000Z',
      lockedByJobId: null,
    },
  ];

  const builtinTemplates: MockTemplate[] = [
    { id: 'office-standard', name: '日常正式办公', description: '日常沟通、事项确认与工作汇报', category: 'office', subjectPrefix: '', bodyTemplate: '', version: 1, source: 'builtin', updatedAt: '2026-12-29T00:00:00.000Z' },
    { id: 'office-notice', name: '通知与提醒', description: '通知发布与截止时间提醒', category: 'notice', subjectPrefix: '', bodyTemplate: '', version: 1, source: 'builtin', updatedAt: '2026-12-29T00:00:00.000Z' },
    { id: 'office-minutes', name: '会议纪要与项目进展', description: '阶段进展、决议与行动项清单', category: 'minutes', subjectPrefix: '', bodyTemplate: '', version: 1, source: 'builtin', updatedAt: '2026-12-29T00:00:00.000Z' },
    { id: 'business-formal', name: '正式商务邮件', description: '跨部门或外部正式商务往来', category: 'business', subjectPrefix: '', bodyTemplate: '', version: 1, source: 'builtin', updatedAt: '2026-12-29T00:00:00.000Z' },
  ];

  let customTemplates: MockTemplate[] = [
    {
      id: 'tpl_weekly',
      name: '研发周报模板',
      description: '标准研发团队周报框架',
      category: 'custom',
      subjectPrefix: '[周报] ',
      bodyTemplate: '各位好，\n\n以下是 {{date}} 研发进展汇报（整理人：{{sender}}）：\n1. 本周完成\n2. 下周计划\n3. 风险与阻塞',
      version: 1,
      source: 'custom',
      updatedAt: '2026-12-29T00:00:00.000Z',
    },
  ];

  const todos: Array<{
    id: string;
    messageId: string | null;
    messageSubject: string | null;
    messageFolderId: string | null;
    title: string;
    status: 'open' | 'done' | 'dismissed';
    priority: 'high' | 'normal' | 'low';
    dueDate: string | null;
    lifecycleBucket: 'active' | 'waiting';
    waitingOn: string;
    waitingSince: string | null;
    plannedFor: string | null;
    snoozedUntil: string | null;
    version: number;
  }> = [
    {
      id: 'td_1',
      messageId: 'm_101',
      messageSubject: '2027 年一季度预算审批与架构评审材料确认',
      messageFolderId: 'inbox',
      title: '反馈一季度预算明细与架构风险说明',
      status: 'open' as const,
      priority: 'high' as const,
      dueDate: '2026-12-29',
      lifecycleBucket: 'active' as const,
      waitingOn: '',
      waitingSince: null,
      plannedFor: '2026-12-29',
      snoozedUntil: null,
      version: 1,
    },
    {
      id: 'td_2',
      messageId: 'm_103',
      messageSubject: '季度终端数据脱敏与审计规则自查提醒',
      messageFolderId: 'inbox',
      title: '核对数据脱敏与审计规则覆盖',
      status: 'open' as const,
      priority: 'normal' as const,
      dueDate: '2026-12-31',
      lifecycleBucket: 'waiting' as const,
      waitingOn: '安全合规组复核',
      waitingSince: '2026-12-27T00:00:00.000Z',
      plannedFor: null,
      snoozedUntil: null,
      version: 1,
    },
  ];

  const commitments: Array<{
    id: string;
    sourceMessageId: string | null;
    sourceSubject: string | null;
    sourceFolderId: string | null;
    title: string;
    status: 'waiting';
    deadlineDate: string | null;
    nextFollowUpAt: string | null;
    notes: string;
    version: number;
    createdAt: string;
    updatedAt: string;
    reminderTier: 'd1' | 'd3';
    receipts: Array<{
      id: string;
      commitmentId: string;
      recipientEmail: string;
      recipientName: string;
      status: 'pending' | 'pending_confirmation' | 'confirmed' | 'waived';
      receiptMessageId: string | null;
      receiptSubject: string | null;
      receiptReceivedAt: string | null;
      matchedBy: 'manual' | 'direct_reply';
      note: string;
      updatedAt: string;
    }>;
    counts: { total: number; confirmed: number; pendingConfirmation: number; pending: number; waived: number };
    canComplete: boolean;
  }> = [
    {
      id: 'cm_demo_1',
      sourceMessageId: 'm_201',
      sourceSubject: '请确认 2026 年四季度复盘材料提交节点',
      sourceFolderId: 'sent',
      title: '收集四季度复盘材料回执',
      status: 'waiting' as const,
      deadlineDate: '2026-12-30',
      nextFollowUpAt: '2026-12-29T09:00:00.000Z',
      notes: '需两人均确认完成状态后结案',
      version: 1,
      createdAt: '2026-12-29T00:30:00.000Z',
      updatedAt: '2026-12-29T00:30:00.000Z',
      reminderTier: 'd1' as const,
      receipts: [
        {
          id: 'rc_1', commitmentId: 'cm_demo_1', recipientEmail: addr('bob'), recipientName: 'Bob',
          status: 'pending' as 'pending' | 'pending_confirmation' | 'confirmed' | 'waived',
          receiptMessageId: null, receiptSubject: null, receiptReceivedAt: null, matchedBy: 'manual' as const, note: '', updatedAt: '2026-12-29T00:30:00.000Z',
        },
        {
          id: 'rc_2', commitmentId: 'cm_demo_1', recipientEmail: addr('chen'), recipientName: '陈杰',
          status: 'confirmed' as 'pending' | 'pending_confirmation' | 'confirmed' | 'waived',
          receiptMessageId: 'm_105', receiptSubject: 'Re: 复盘材料确认', receiptReceivedAt: '2026-12-29T01:00:00.000Z', matchedBy: 'direct_reply' as const, note: '', updatedAt: '2026-12-29T01:00:00.000Z',
        },
      ],
      counts: { total: 2, confirmed: 1, pendingConfirmation: 0, pending: 1, waived: 0 },
      canComplete: false,
    },
  ];

  const knowledgeCards: Array<{
    id: string;
    kind: 'fact' | 'decision' | 'contact_note' | 'process' | 'summary';
    title: string;
    summary: string;
    tags: string[];
    sourceMessageId: string | null;
    sourceFolderId?: string | null;
    status: 'draft' | 'confirmed' | 'archived';
    version: number;
    updatedAt?: string;
  }> = [
    {
      id: 'kc_1',
      kind: 'decision' as const,
      title: '小原邮件原生化融合原则',
      summary: '坚持零修改宿主源码、纯文本受控发送与 UI 独占确认，所有工具面保持只读。',
      tags: ['架构', '安全'],
      sourceMessageId: 'm_101',
      status: 'confirmed' as const,
      version: 1,
    },
    {
      id: 'kc_2',
      kind: 'process' as const,
      title: '生产发布窗口规范',
      summary: '每周四晚 22:00-23:30 预留变更窗口，发布前必须提交回归取证与值班表。',
      tags: ['发布'],
      sourceMessageId: 'm_102',
      status: 'draft' as const,
      version: 1,
    },
  ];

  const priorityRules: Array<{
    id: string;
    mode: string;
    targetPriority: string;
    ordinal: number;
    enabled: boolean;
    match: { fromDomains: string[]; fromEmails: string[]; subjectKeywords: string[]; toOnly: boolean };
    label: string;
    hitCount?: number;
    createdAt: string;
    updatedAt: string;
  }> = [
    {
      id: 'pr_1', mode: 'fixed', targetPriority: 'P0', ordinal: 1, enabled: true,
      match: { fromDomains: [], fromEmails: [addr('wang')], subjectKeywords: ['加急'], toOnly: false },
      label: '分管领导与加急件', createdAt: '2026-12-28T00:00:00.000Z', updatedAt: '2026-12-28T00:00:00.000Z',
    },
  ];

  let nextId = 100;
  const origFetch = globalThis.fetch.bind(globalThis);

  function recomputeCommitmentCounts(cm: (typeof commitments)[number]) {
    const counts = { total: cm.receipts.length, confirmed: 0, pendingConfirmation: 0, pending: 0, waived: 0 };
    for (const r of cm.receipts) {
      if (r.status === 'confirmed') counts.confirmed += 1;
      else if (r.status === 'pending_confirmation') counts.pendingConfirmation += 1;
      else if (r.status === 'waived') counts.waived += 1;
      else counts.pending += 1;
    }
    cm.counts = counts;
    cm.canComplete = counts.total > 0 && counts.pending === 0 && counts.pendingConfirmation === 0;
  }

  function toMessageDetail(m: MockMessage) {
    const folder = folders.find((f) => f.id === m.folderId);
    return {
      ...m,
      folderName: folder?.name ?? m.folderId,
      attachments: m.attachments.map((att) => ({
        ...att,
        cache: { status: 'ready' as const, localBytes: att.byteSize, downloadedAt: m.receivedAt },
      })),
      bodyView: m.hasHtml && m.bodyHtml
        ? { kind: 'html', sanitizedHtml: m.bodyHtml }
        : { kind: 'text', text: m.bodyText },
    };
  }

  function buildToday() {
    const focusMessages = messages.filter((m) => m.folderId === 'inbox' && m.triageState === 'open' && (m.priority === 'P0' || m.priority === 'P1'));
    const todayTodos = todos.filter((t) => t.lifecycleBucket === 'active');
    const waitingTodos = todos.filter((t) => t.lifecycleBucket === 'waiting');
    return {
      generatedAt: new Date().toISOString(),
      todayDate: '2026-12-29',
      counts: {
        unreadClean: messages.filter((m) => m.spamState === 'clean' && !m.isRead).length,
        snoozedCount: messages.filter((m) => m.triageState === 'snoozed').length,
        openTodoCount: todos.filter((t) => t.status === 'open').length,
        waitingTodoCount: waitingTodos.length,
        followingTodoCount: 0,
        todayTodoCount: todayTodos.length,
        pendingSends: 1,
        outstandingCommitments: commitments.length,
      },
      focusMessages,
      pendingConfirmations: [{ confirmationId: 'cnf_demo_1', draftId: 'dr_demo_1', expiresAt: '2026-12-29T09:00:00.000Z', challengeCount: 1 }],
      outstandingCommitments: commitments,
      views: {
        today: { focusMessages, todos: todayTodos, urgentCommitments: commitments, pendingConfirmations: [] },
        waiting: { todos: waitingTodos, commitments },
        following: { todos: [] },
      },
      latestRecalcReceipt: { evaluatedCount: messages.length, changedCount: 2, appliedAt: '2026-12-29T01:30:00.000Z' },
      briefingSummary: { headline: '今日 1 封紧急、2 封重要待处理，1 项派单等待回执确认。', emptyWindow: false },
    };
  }

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!rawUrl.startsWith('/mail/v1')) return origFetch(input, init);
    const url = new URL(rawUrl, 'http://127.0.0.1');
    const path = url.pathname.slice('/mail/v1'.length) || '/';
    const method = (init?.method ?? 'GET').toUpperCase();
    const parseBody = () => {
      if (!init?.body || typeof init.body !== 'string') return {} as Record<string, unknown>;
      try { return JSON.parse(init.body) as Record<string, unknown>; } catch { return {}; }
    };

    if (method === 'GET' && path === '/availability') return jsonRes({ visible: true, reachable: true, reason: 'ok' });
    if (method === 'GET' && path === '/bootstrap') {
      return jsonRes({
        ...bootstrap,
        unreadCount: messages.filter((m) => m.spamState === 'clean' && !m.isRead).length,
        activeDraftCount: drafts.filter((d) => d.state === 'active' && !d.lockedByJobId).length,
        settings,
      });
    }
    if (method === 'GET' && path === '/folders') {
      const unread = messages.filter((m) => m.folderId === 'inbox' && !m.isRead).length;
      return jsonRes({
        folders: folders.map((f) => {
          const count = messages.filter((m) => m.folderId === f.id).length;
          return {
            ...f,
            unreadCount: f.id === 'inbox' ? unread : f.unreadCount,
            totalCount: count,
            cachedCount: count,
          };
        }),
      });
    }
    if (method === 'POST' && path === '/sync') return jsonRes({ ok: true, synced: messages.length });
    if (method === 'POST' && path === '/auth/start') {
      bootstrap.auth = { ...bootstrap.auth, state: 'connected', reason: undefined, lastVerifiedAt: new Date().toISOString() };
      return jsonRes({ auth: bootstrap.auth });
    }
    if (method === 'POST' && path === '/auth/cancel') {
      bootstrap.auth = { ...bootstrap.auth, state: 'needs-login', reason: 'cancelled' };
      return jsonRes({ auth: bootstrap.auth });
    }
    if (method === 'POST' && path === '/auth/disconnect') {
      bootstrap.auth = { ...bootstrap.auth, state: 'needs-login', reason: 'initial', lastVerifiedAt: null };
      return jsonRes({ ok: true, cleared: true, auth: bootstrap.auth });
    }
    if (method === 'GET' && path === '/attachments/cache/stats') {
      return jsonRes({
        usedBytes: 245760,
        quotaBytes: 2 * 1024 ** 3,
        readyCount: 3,
        downloadingCount: 0,
        failedCount: 0,
        protectedCount: 1,
        autoDownloadMaxBytes: 10 * 1024 * 1024,
      });
    }
    if (method === 'POST' && path === '/attachments/cache/clear') {
      return jsonRes({
        ok: true,
        removedFiles: 0,
        reclaimedBytes: 0,
        usedBytes: 0,
        quotaBytes: 2 * 1024 ** 3,
        readyCount: 0,
        downloadingCount: 0,
        failedCount: 0,
        protectedCount: 1,
        autoDownloadMaxBytes: 10 * 1024 * 1024,
      });
    }
    const attPreviewMatch = /^\/messages\/([^/]+)\/attachments\/([^/]+)\/preview$/u.exec(path);
    if (method === 'GET' && attPreviewMatch) {
      const msg = messages.find((m) => m.id === decodeURIComponent(attPreviewMatch[1]));
      const att = msg?.attachments.find((a) => a.id === decodeURIComponent(attPreviewMatch[2]));
      if (!att) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      const mode = url.searchParams.get('mode') === 'high-fidelity' ? 'high-fidelity' : 'fast';
      const lowerName = att.fileName.toLowerCase();
      if (lowerName.endsWith('.doc') || mode === 'high-fidelity') {
        const pdfText = [
          '%PDF-1.4',
          '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
          '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
          '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj',
          '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
          '5 0 obj << /Length 96 >> stream',
          'BT /F1 18 Tf 64 760 Td (XiaoYuan Mail OfficeKit High-Fidelity Preview) Tj ET',
          'BT /F1 12 Tf 64 720 Td (Read-only sandbox PDF - macros disabled.) Tj ET',
          'endstream endobj',
          'trailer << /Root 1 0 R >>',
          '%%EOF',
        ].join('\n');
        return new Response(new TextEncoder().encode(pdfText), {
          status: 200,
          headers: {
            'content-type': 'application/pdf',
            'x-content-type-options': 'nosniff',
            'cache-control': 'no-store',
            'x-fmail-preview-engine': 'office-kit',
            'x-fmail-missing-fonts': encodeURIComponent(JSON.stringify(['方正仿宋'])),
            'content-disposition': 'inline; filename="preview.pdf"',
          },
        });
      }
      if (lowerName.endsWith('.docx')) {
        return jsonRes({
          preview: {
            kind: 'docx',
            truncated: false,
            stats: { paragraphCount: 2, tableCount: 0, charCount: 48 },
            blocks: [
              { type: 'heading', level: 1, runs: [{ text: 'Q1 架构评审要点（极速结构预览）', bold: true }] },
              { type: 'paragraph', runs: [{ text: '可在右上角切换「高保真版式」以通过宿主 officeKit 只读渲染原版式。' }] },
            ],
          },
          fileName: att.fileName,
          mimeType: att.mimeType,
          byteSize: att.byteSize,
          highFidelityAvailable: true,
        });
      }
      return jsonRes({
        kind: 'text',
        fileName: att.fileName,
        mimeType: att.mimeType,
        byteSize: att.byteSize,
        text: `示例预览内容：${att.fileName}\n生成时间：2026-12-29\n`,
        truncated: false,
      });
    }
    if (method === 'POST' && path === '/messages/batch') {
      const body = parseBody();
      const ids = Array.isArray(body.messageIds)
        ? body.messageIds.map(String)
        : (Array.isArray(body.ids) ? body.ids.map(String) : []);
      const action = String(body.action ?? '');
      const results = [];
      for (const m of messages) {
        if (!ids.includes(m.id)) continue;
        if (action === 'mark_read') m.isRead = true;
        else if (action === 'mark_unread') m.isRead = false;
        else if (action === 'triage_done' || action === 'done') m.triageState = 'done';
        else if (action === 'triage_archive' || action === 'archive') m.triageState = 'archived';
        results.push({ id: m.id, ok: true });
      }
      return jsonRes({ ok: true, updated: results.length, succeeded: results.length, failed: 0, results });
    }

    // Attachment binary download / inline preview
    const attMatch = /^\/messages\/([^/]+)\/attachments\/([^/]+)\/download$/u.exec(path);
    if (method === 'GET' && attMatch) {
      const msg = messages.find((m) => m.id === decodeURIComponent(attMatch[1]));
      const att = msg?.attachments.find((a) => a.id === decodeURIComponent(attMatch[2]));
      if (!att) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      const inline = url.searchParams.get('inline') === '1';
      if (att.mimeType === 'image/png') {
        const bytes = decodeBase64(SAMPLE_PNG_BASE64);
        return new Response(new Uint8Array(bytes), {
          status: 200,
          headers: {
            'content-type': 'image/png',
            'x-content-type-options': 'nosniff',
            'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="preview.png"`,
          },
        });
      }
      return new Response(`示例附件内容：${att.fileName}\n生成时间：2026-12-29\n`, {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'x-content-type-options': 'nosniff',
          'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="sample.txt"`,
        },
      });
    }

    if (method === 'GET' && path === '/messages') {
      const folderId = url.searchParams.get('folder') ?? 'inbox';
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const unreadOnly = url.searchParams.get('unreadOnly') === '1';
      const hasAtt = url.searchParams.get('hasAttachment') === '1';
      const prio = url.searchParams.get('priority') ?? '';
      const triage = url.searchParams.get('triageState') ?? '';
      const list = messages.filter((m) => {
        if (folderId && m.folderId !== folderId) return false;
        if (unreadOnly && m.isRead) return false;
        if (hasAtt && !m.hasAttachment) return false;
        if (prio && m.priority !== prio) return false;
        if (triage && m.triageState !== triage) return false;
        if (q && !`${m.subject} ${m.snippet} ${m.from.name} ${m.from.email}`.toLowerCase().includes(q)) return false;
        return true;
      });
      return jsonRes({ items: list, nextCursor: null });
    }

    const threadMatch = /^\/messages\/([^/]+)\/thread$/u.exec(path);
    if (method === 'GET' && threadMatch) {
      const msg = messages.find((m) => m.id === decodeURIComponent(threadMatch[1]));
      const items = msg?.threadId ? messages.filter((m) => m.threadId === msg.threadId) : (msg ? [msg] : []);
      return jsonRes({ items });
    }
    const entityMatch = /^\/messages\/([^/]+)\/entities$/u.exec(path);
    if (method === 'GET' && entityMatch) {
      const msg = messages.find((m) => m.id === decodeURIComponent(entityMatch[1]));
      const isExt = Boolean(msg && msg.from.email.endsWith('.example') && !msg.from.email.endsWith('@corp.example'));
      const entities = msg?.id === 'm_101'
        ? [
            { kind: 'dop_req', value: 'REQ-2026-1208', label: 'REQ-2026-1208' },
            { kind: 'gitee_ref', value: 'corp/platform#42', label: 'corp/platform#42', repo: 'corp/platform', number: 42 },
          ]
        : [];
      return jsonRes({
        entities,
        truncated: false,
        senderDomain: { scope: isExt ? 'external' : 'internal', domain: isExt ? 'vendor.example' : 'corp.example', label: isExt ? '外部域' : '内部域' },
        peers: { dop: true, gitee: true },
      });
    }
    const insightMatch = /^\/messages\/([^/]+)\/briefing-insight$/u.exec(path);
    if (method === 'GET' && insightMatch) {
      const id = decodeURIComponent(insightMatch[1]);
      if (id === 'm_101') {
        return jsonRes({
          available: true, reportDate: '2026-12-29', batchSeq: 1, level: 'P0', hasRisk: true, hasGap: true,
          summary: '涉及一季度预算审批与架构风险评审，截止日今日 18:00。',
          risk: '逾期将顺延审批排期', evidenceGaps: ['尚未收到测试组容量评估'], deadlines: ['2026-12-29'],
        });
      }
      return jsonRes({ available: false });
    }
    const readStateMatch = /^\/messages\/([^/]+)\/read-state$/u.exec(path);
    if (method === 'POST' && readStateMatch) {
      const msg = messages.find((m) => m.id === decodeURIComponent(readStateMatch[1]));
      if (!msg) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      const body = parseBody();
      msg.isRead = Boolean(body.isRead);
      const unread = messages.filter((m) => m.folderId === 'inbox' && !m.isRead).length;
      return jsonRes({ id: msg.id, isRead: msg.isRead, folderId: msg.folderId, folderUnreadCount: unread, inboxUnreadCount: unread });
    }
    const triageMatch = /^\/messages\/([^/]+)\/triage$/u.exec(path);
    if (method === 'PATCH' && triageMatch) {
      const msg = messages.find((m) => m.id === decodeURIComponent(triageMatch[1]));
      if (!msg) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      const body = parseBody();
      msg.triageState = String(body.state ?? 'open') as MockMessage['triageState'];
      msg.snoozeUntil = typeof body.snoozeUntil === 'string' ? body.snoozeUntil : null;
      return jsonRes({ id: msg.id, triageState: msg.triageState, snoozeUntil: msg.snoozeUntil });
    }
    const handoffMatch = /^\/messages\/([^/]+)\/handoff-draft$/u.exec(path);
    if (method === 'POST' && handoffMatch) {
      const msg = messages.find((m) => m.id === decodeURIComponent(handoffMatch[1]));
      const body = parseBody();
      const wireTitle = String(msg?.subject ?? '（无主题）').replace(/[\r\n]+/gu, ' ').replace(/\[/gu, '(').replace(/\]/gu, ')').trim().slice(0, 120) || '小原邮件引用';
      const refId = `forge-mail:msg:${msg?.id ?? decodeURIComponent(handoffMatch[1])}`;
      const shortPrompt = String(body.intent ?? '').trim() || `请分析这封邮件的关键信息与建议回复要点。`;
      return jsonRes({
        prompt: `@[${wireTitle}](${refId}) ${shortPrompt}`,
        shortPrompt,
        reference: {
          source: 'forge-mail',
          ref: refId,
          label: wireTitle,
          appearance: 'file',
          clipboardText: `邮件：${wireTitle}`,
        },
      });
    }
    const recallCreateMatch = /^\/messages\/([^/]+)\/recall-requests$/u.exec(path);
    if (method === 'POST' && recallCreateMatch) {
      const msg = messages.find((m) => m.id === decodeURIComponent(recallCreateMatch[1]));
      if (!msg) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      const now = new Date().toISOString();
      const rec = {
        id: `rcl_${++nextId}`,
        messageId: msg.id,
        state: 'pending_approval' as const,
        recipientsResult: [],
        errorCode: null,
        requestedAt: now,
        updatedAt: now,
      };
      msg.recall = rec;
      return jsonRes(rec, 201);
    }
    const recallConfirmMatch = /^\/recall-requests\/([^/]+)\/confirm$/u.exec(path);
    if (method === 'POST' && recallConfirmMatch) {
      const recId = decodeURIComponent(recallConfirmMatch[1]);
      const msg = messages.find((m) => m.recall?.id === recId);
      if (!msg || !msg.recall) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      msg.recall = {
        ...msg.recall,
        state: 'recalled',
        recipientsResult: msg.to.map((emailAddress, idx) => ({ emailAddress, status: idx === 0 ? 0 : 1 })),
        updatedAt: new Date().toISOString(),
      };
      return jsonRes(msg.recall, 200);
    }
    const msgMatch = /^\/messages\/([^/]+)$/u.exec(path);
    if (method === 'GET' && msgMatch) {
      const msg = messages.find((m) => m.id === decodeURIComponent(msgMatch[1]));
      if (!msg) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      return jsonRes(toMessageDetail(msg));
    }

    if (method === 'POST' && path === '/quick-summary') {
      const body = parseBody();
      const q = String(body.q ?? '').trim().toLowerCase();
      const items = messages
        .filter((m) => m.folderId === 'inbox' && m.spamState === 'clean')
        .filter((m) => !q || `${m.subject} ${m.from.name} ${m.from.email}`.toLowerCase().includes(q))
        .map((m) => ({
          id: m.id,
          folderId: m.folderId,
          subject: m.subject,
          from: m.from,
          receivedAt: m.receivedAt,
          isRead: m.isRead,
          priority: m.priority,
          hasAttachment: m.hasAttachment,
          replied: m.replied,
          direction: m.direction,
        }));
      return jsonRes({
        counts: {
          unreadClean: messages.filter((m) => !m.isRead).length,
          priorityUnread: messages.filter((m) => !m.isRead && (m.priority === 'P0' || m.priority === 'P1')).length,
          activeDrafts: drafts.filter((d) => d.state === 'active').length,
          pendingConfirmations: 1,
          activeJobs: 0,
          outstandingCommitments: commitments.length,
        },
        briefingHeadline: '今日 1 封紧急、2 封重要待处理，1 项派单等待回执确认。',
        totalMatching: items.length,
        relayBanner: null,
        items,
      });
    }

    if (method === 'GET' && path === '/drafts') return jsonRes({ items: drafts.filter((d) => d.state === 'active') });
    if (method === 'POST' && path === '/drafts') {
      const body = parseBody();
      const kind = String(body.kind ?? 'new') as 'new' | 'reply' | 'reply_all' | 'forward';
      const src = typeof body.sourceMessageId === 'string'
        ? messages.find((m) => m.id === body.sourceMessageId)
        : undefined;
      let to = Array.isArray(body.to) ? body.to.map(String) : [];
      let subject = String(body.subject ?? '');
      let text = String(body.text ?? '');
      let html = typeof body.html === 'string' ? body.html : '';
      if (src && (kind === 'reply' || kind === 'reply_all' || kind === 'forward')) {
        if (to.length === 0 && (kind === 'reply' || kind === 'reply_all') && src.from.email) {
          to = [src.from.email];
        }
        if (!subject.trim() && src.subject) {
          const core = src.subject.replace(/^(?:(?:re|fw|fwd|回复|答复|转发)\s*[:：]\s*)+/iu, '').trim();
          const prefix = kind === 'forward' ? 'Fwd: ' : 'Re: ';
          subject = core ? `${prefix}${core}` : (kind === 'forward' ? 'Fwd:' : 'Re:');
        }
        const heading = kind === 'forward' ? '转发邮件' : '原始邮件';
        const divider = `---------- ${heading} ----------`;
        const srcBody = String(src.bodyText ?? '').trim();
        if (srcBody && !text.includes('---------- 原始邮件 ----------') && !text.includes('---------- 转发邮件 ----------')) {
          const quotedLines = srcBody.split(/\r?\n/u).map((line) => `> ${line}`).join('\n');
          text = text.trim() ? `${text.trimEnd()}\n\n${divider}\n${quotedLines}` : `\n\n${divider}\n${quotedLines}`;
          const esc = (v: string) => v.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
          const paragraphs = srcBody
            .replace(/\r\n?/gu, '\n')
            .split(/\n{2,}/u)
            .map((part) => part.trim())
            .filter(Boolean)
            .map((part) => `<p>${esc(part).replaceAll('\n', '<br />')}</p>`)
            .join('');
          html = `${html || '<p><br /></p>'}<blockquote class="ReferenceQuote"><p><strong>${heading}</strong></p>${paragraphs}</blockquote>`;
        }
      }
      const newDraft = {
        draftId: `dr_${++nextId}`,
        kind,
        sourceMessageId: src ? src.id : null,
        revision: 1,
        state: 'active' as const,
        from: DEMO_EMAIL,
        to,
        cc: Array.isArray(body.cc) ? body.cc.map(String) : [],
        bcc: Array.isArray(body.bcc) ? body.bcc.map(String) : [],
        subject,
        text,
        ...(html ? { html } : {}),
        draftDigest: `sha256:d${nextId}`,
        toSummary: '',
        snippet: '',
        updatedAt: new Date().toISOString(),
        lockedByJobId: null,
      };
      drafts.unshift(newDraft);
      return jsonRes(newDraft, 201);
    }
    const draftMatch = /^\/drafts\/([^/]+)$/u.exec(path);
    if (draftMatch) {
      const d = drafts.find((item) => item.draftId === decodeURIComponent(draftMatch[1]));
      if (!d) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      if (method === 'GET') return jsonRes(d);
      if (method === 'PATCH') {
        const body = parseBody();
        const patch = (body.patch ?? body) as Partial<typeof d>;
        Object.assign(d, patch);
        d.revision += 1;
        d.draftDigest = `sha256:r${d.revision}`;
        d.updatedAt = new Date().toISOString();
        return jsonRes({ ...d });
      }
    }
    const draftSendMatch = /^\/drafts\/([^/]+)\/send$/u.exec(path);
    if (method === 'POST' && draftSendMatch) {
      const d = drafts.find((item) => item.draftId === decodeURIComponent(draftSendMatch[1]));
      if (!d) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      const jobId = `job_${++nextId}`;
      const cancelBefore = new Date(Date.now() + 4500).toISOString();
      d.lockedByJobId = jobId;
      return jsonRes({ kind: 'job', sendJobId: jobId, state: 'pending_undo', cancelBefore }, 202);
    }
    const jobActionMatch = /^\/send-jobs\/([^/]+)\/(cancel|reconcile|resolve)$/u.exec(path);
    if (method === 'POST' && jobActionMatch) {
      const jobId = decodeURIComponent(jobActionMatch[1]);
      const actName = jobActionMatch[2];
      const nextState = actName === 'cancel' ? 'cancelled' : actName === 'reconcile' ? 'sent' : 'failed_known';
      return jsonRes({ id: jobId, state: nextState, cancelBefore: null, draftUnlocked: actName === 'cancel' });
    }
    const confActionMatch = /^\/confirmations\/([^/]+)\/(confirm|cancel)$/u.exec(path);
    if (method === 'POST' && confActionMatch) {
      return jsonRes({ ok: true, id: decodeURIComponent(confActionMatch[1]), action: confActionMatch[2] });
    }
    const draftCancelMatch = /^\/drafts\/([^/]+)\/cancel$/u.exec(path);
    if (method === 'POST' && draftCancelMatch) {
      const d = drafts.find((item) => item.draftId === decodeURIComponent(draftCancelMatch[1]));
      if (d) d.state = 'cancelled';
      return jsonRes({ cancelled: true });
    }
    if (method === 'GET' && path === '/send-jobs') return jsonRes({ items: [] });

    if (method === 'GET' && path === '/templates') {
      return jsonRes({ templates: builtinTemplates, builtin: builtinTemplates, custom: customTemplates });
    }
    if (method === 'POST' && path === '/templates') {
      const body = parseBody();
      const tpl: MockTemplate = {
        id: `tpl_${++nextId}`,
        name: String(body.name ?? '').trim(),
        description: String(body.description ?? '').trim(),
        category: 'custom',
        subjectPrefix: String(body.subjectPrefix ?? '').trim(),
        bodyTemplate: String(body.bodyTemplate ?? ''),
        version: 1,
        source: 'custom',
        updatedAt: new Date().toISOString(),
      };
      customTemplates.unshift(tpl);
      return jsonRes(tpl, 201);
    }
    if (method === 'POST' && path === '/templates/apply') {
      const body = parseBody();
      const id = String(body.templateId ?? '');
      const custom = customTemplates.find((t) => t.id === id);
      if (custom) {
        const ctx = (body.context && typeof body.context === 'object') ? body.context as Record<string, unknown> : {};
        const expanded = custom.bodyTemplate
          .replace(/\{\{\s*(date|日期|sender|发件人|subject|主题)\s*\}\}/gu, (_m, k) => {
            if (k === 'date' || k === '日期') return String(ctx.date ?? '2026-12-29');
            if (k === 'sender' || k === '发件人') return String(ctx.sender ?? DEMO_EMAIL);
            return String(ctx.subject ?? '');
          });
        return jsonRes({
          templateId: custom.id,
          source: 'custom',
          subjectPrefix: custom.subjectPrefix,
          text: body.includeSignature ? `${expanded}\n\n-- \n${settings.signatureText}` : expanded,
        });
      }
      const rawBody = String(body.text ?? '').replace(/(?:^(?:[ \t]*\r?\n)*|(?:\r?\n){2})--[ \t]*\r?\n[\s\S]*$/u, '').trim();
      const assembled = `您好：\n\n${rawBody || '请查收相关工作事项。'}\n\n如有疑问请随时沟通，谢谢。`;
      return jsonRes({
        templateId: id,
        source: 'builtin',
        subjectPrefix: '',
        replaceText: body.includeSignature ? `${assembled}\n\n-- \n${settings.signatureText}` : assembled,
        insertText: rawBody || '请查收相关工作事项。',
        text: body.includeSignature ? `${assembled}\n\n-- \n${settings.signatureText}` : assembled,
      });
    }
    const tplMatch = /^\/templates\/([^/]+)$/u.exec(path);
    if (tplMatch) {
      const id = decodeURIComponent(tplMatch[1]);
      if (method === 'DELETE') {
        customTemplates = customTemplates.filter((t) => t.id !== id);
        return jsonRes({ deleted: true, id });
      }
      if (method === 'PATCH') {
        const t = customTemplates.find((item) => item.id === id);
        if (!t) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
        const body = parseBody();
        if (typeof body.name === 'string') t.name = body.name;
        if (typeof body.description === 'string') t.description = body.description;
        if (typeof body.subjectPrefix === 'string') t.subjectPrefix = body.subjectPrefix;
        if (typeof body.bodyTemplate === 'string') t.bodyTemplate = body.bodyTemplate;
        t.version += 1;
        return jsonRes(t);
      }
    }

    if (method === 'GET' && path === '/today') return jsonRes(buildToday());
    if (method === 'GET' && path === '/briefing-preview') {
      return jsonRes({
        mode: 'incremental',
        sinceHours: Number(url.searchParams.get('sinceHours') ?? 24),
        headline: '今日 1 封紧急、2 封重要待处理，1 项派单等待回执确认。',
        emptyWindow: false,
        counts: { total: 6, p0: 1, p1: 2, p2: 3 },
        signals: { risk_count: 1, action_create_count: 2, action_relate_count: 1, action_suggest_count: 1, gap_count: 1 },
        actions: [
          { messageId: 'm_101', folderId: 'inbox', title: '反馈预算审批与架构风险', level: 'P0', priority: 'P0', deadlineDisplay: { deadline: '2026-12-29', hasConflict: false, conflicts: [] } },
          { messageId: 'm_103', folderId: 'inbox', title: '完成数据脱敏与审计规则自查回执', level: 'P1', priority: 'P1', deadlineDisplay: { deadline: '2026-12-31', hasConflict: true, conflicts: [{ dates: ['2026-12-30', '2026-12-31'] }] } },
        ],
        promotedP2Risks: [{ id: 'm_104', folderId: 'inbox', subject: '合同续签补充条款沟通记录', risk: '外部域合同条款待法务复核' }],
        outstandingCommitments: commitments,
      });
    }
    if (method === 'GET' && path === '/briefings') return jsonRes({ items: [] });
    if (method === 'POST' && path === '/briefings/run') {
      return jsonRes({
        runId: `br_${++nextId}`,
        reportDate: '2026-12-29',
        batchSeq: 1,
        mode: 'incremental',
        sinceHours: 24,
        headline: '今日 1 封紧急、2 封重要待处理，1 项派单等待回执确认。',
        emptyWindow: false,
        counts: { total: 6, p0: 1, p1: 2, p2: 3 },
        signals: { risk_count: 1, action_create_count: 2, action_relate_count: 1, action_suggest_count: 1, gap_count: 1 },
        actions: [],
        promotedP2Risks: [],
        outstandingCommitments: commitments,
      }, 201);
    }

    if (method === 'GET' && path === '/commitments') return jsonRes({ items: commitments });
    if (method === 'POST' && path === '/commitments') {
      const body = parseBody();
      const recips = Array.isArray(body.recipients) ? body.recipients as Array<{ email: string }> : [];
      const cm = {
        id: `cm_${++nextId}`,
        sourceMessageId: null,
        sourceSubject: null,
        sourceFolderId: null,
        title: String(body.title ?? '新派单追踪'),
        status: 'waiting' as const,
        deadlineDate: typeof body.deadlineDate === 'string' && body.deadlineDate ? body.deadlineDate : null,
        nextFollowUpAt: null,
        notes: String(body.notes ?? ''),
        version: 1,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        reminderTier: 'd3' as const,
        receipts: recips.map((r, i) => ({
          id: `rc_${nextId}_${i}`, commitmentId: `cm_${nextId}`, recipientEmail: String(r.email ?? ''), recipientName: '',
          status: 'pending' as const, receiptMessageId: null, receiptSubject: null, receiptReceivedAt: null, matchedBy: 'manual' as const, note: '', updatedAt: new Date().toISOString(),
        })),
        counts: { total: recips.length, confirmed: 0, pendingConfirmation: 0, pending: recips.length, waived: 0 },
        canComplete: false,
      };
      commitments.unshift(cm);
      return jsonRes(cm, 201);
    }
    const cmReconcileMatch = /^\/commitments\/([^/]+)\/reconcile$/u.exec(path);
    if (method === 'POST' && cmReconcileMatch) return jsonRes({ matched: 0, updated: 0 });
    const cmReceiptMatch = /^\/commitments\/([^/]+)\/receipts\/([^/]+)$/u.exec(path);
    if (method === 'PATCH' && cmReceiptMatch) {
      const cm = commitments.find((c) => c.id === decodeURIComponent(cmReceiptMatch[1]));
      const rc = cm?.receipts.find((r) => r.id === decodeURIComponent(cmReceiptMatch[2]));
      if (cm && rc) {
        const body = parseBody();
        rc.status = String(body.status ?? 'confirmed') as typeof rc.status;
        recomputeCommitmentCounts(cm);
        return jsonRes(rc);
      }
      return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
    }

    if (method === 'GET' && path === '/references/search') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const kindFilter = (url.searchParams.get('kind') ?? '').trim().toLowerCase();
      const items = [
        ...messages.filter((m) => m.spamState === 'clean').map((m) => ({
          ref: `forge-mail:msg:${m.id}`,
          kind: 'message',
          id: m.id,
          folderId: m.folderId,
          title: m.subject,
          subtitle: m.from.name || m.from.email,
          badge: m.priority === 'P0' ? '紧急' : m.priority === 'P1' ? '重要' : '邮件',
          categoryLabel: '邮件',
          meta: m.hasAttachment ? '含附件' : '',
          hasAttachment: m.hasAttachment,
          spamState: 'clean',
        })),
        ...todos.map((t) => ({
          ref: `forge-mail:todo:${t.id}`,
          kind: 'todo',
          id: t.id,
          title: t.title,
          subtitle: t.messageSubject ? `关联邮件：${t.messageSubject}` : '关联邮件待办',
          badge: '待办',
          categoryLabel: '待办',
          meta: t.dueDate ? `截止 ${t.dueDate}` : '未设截止日',
          spamState: 'clean',
        })),
        ...knowledgeCards.filter((k) => k.status === 'confirmed').map((k) => ({
          ref: `forge-mail:knowledge:${k.id}`,
          kind: 'knowledge',
          id: k.id,
          title: k.title,
          subtitle: '已确认知识',
          badge: '已确认知识',
          categoryLabel: '知识',
          meta: k.summary.slice(0, 60),
          spamState: 'clean',
        })),
      ]
        .filter((item) => !kindFilter || kindFilter === 'all' || item.kind === kindFilter || (kindFilter === 'msg' && item.kind === 'message'))
        .filter((item) => !q || `${item.title} ${item.subtitle}`.toLowerCase().includes(q))
        .slice(0, 12);
      return jsonRes({ items });
    }
    if (method === 'POST' && path === '/references/serialize') {
      const body = parseBody();
      const ref = String(body.ref ?? '');
      const msgMatch = /^forge-mail:msg:(.+)$/u.exec(ref);
      const msg = msgMatch ? messages.find((m) => m.id === msgMatch[1]) : null;
      const title = msg?.subject ?? '引用内容';
      const inner = msg ? `[引用邮件]\n主题：${msg.subject}\n${msg.bodyText}` : `[引用内容]\n${ref}`;
      return jsonRes({
        ref,
        kind: msgMatch ? 'message' : 'knowledge',
        id: msgMatch ? msgMatch[1] : ref,
        title,
        text: `@[${title}](${ref})\n${inner}\n[/forge-mail]`,
        truncated: false,
        ruleSetVersion: 'sha256:mock',
      });
    }
    if (method === 'GET' && path === '/briefing/schedule') {
      return jsonRes({ supported: true, task: scheduledBriefingTask });
    }
    if (method === 'PUT' && path === '/briefing/schedule') {
      const body = parseBody();
      scheduledBriefingTask = {
        id: scheduledBriefingTask?.id ?? 'mock_sched_1',
        active: body.active !== false,
        status: body.active === false ? 'paused' : 'active',
        executionActive: scheduledBriefingTask?.executionActive === true,
        kind: body.kind === 'daily' ? 'daily' : 'weekly',
        time: String(body.time ?? '08:50').slice(0, 5),
        timeZone: String(body.timeZone ?? 'Asia/Shanghai'),
        weekdays: Array.isArray(body.weekdays) ? body.weekdays.map(Number) : [1, 2, 3, 4, 5],
        targetSessionId: null,
        updatedAt: new Date().toISOString(),
        lastDelivery: scheduledBriefingTask?.lastDelivery ?? null,
        lastDeliveredAt: scheduledBriefingTask?.lastDeliveredAt ?? null,
      };
      return jsonRes({ supported: true, task: scheduledBriefingTask });
    }
    if (method === 'POST' && path === '/briefing/schedule/run') {
      if (!scheduledBriefingTask) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      const now = new Date().toISOString();
      const lastDelivery = {
        scheduledAt: now,
        deliveredAt: now,
        messageId: 'msg_mock_sched_1',
        targetSessionId: 'sess_mock_briefing',
      };
      scheduledBriefingTask = {
        ...scheduledBriefingTask,
        executionActive: true,
        targetSessionId: 'sess_mock_briefing',
        lastDelivery,
        lastDeliveredAt: now,
      };
      return jsonRes({ ok: true, status: 'triggered', task: scheduledBriefingTask });
    }
    if (method === 'DELETE' && path === '/briefing/schedule') {
      scheduledBriefingTask = null;
      return jsonRes({ supported: true, task: null });
    }

    if (method === 'GET' && path === '/recall-requests') return jsonRes({ items: [] });
    if (method === 'GET' && path === '/todos') {
      const msgIdFilter = url.searchParams.get('messageId');
      const filtered = msgIdFilter ? todos.filter((t) => t.messageId === msgIdFilter) : todos;
      return jsonRes({ items: filtered, counts: { open: todos.filter((t) => t.status === 'open').length, waiting: todos.filter((t) => t.lifecycleBucket === 'waiting').length, done: todos.filter((t) => t.status === 'done').length, dismissed: todos.filter((t) => t.status === 'dismissed').length, all: todos.length } });
    }
    if (method === 'POST' && path === '/todos') {
      const body = parseBody();
      const created = {
        id: `td_${++nextId}`,
        messageId: typeof body.messageId === 'string' ? body.messageId : null,
        messageSubject: null,
        messageFolderId: null,
        title: String(body.title ?? '新建待办'),
        status: 'open' as const,
        priority: (String(body.priority ?? 'normal') as 'high' | 'normal' | 'low'),
        dueDate: typeof body.dueDate === 'string' ? body.dueDate : null,
        lifecycleBucket: 'active' as const,
        waitingOn: String(body.waitingOn ?? ''),
        waitingSince: null,
        plannedFor: typeof body.plannedFor === 'string' ? body.plannedFor : null,
        snoozedUntil: null,
        version: 1,
      };
      todos.unshift(created);
      return jsonRes(created, 201);
    }
    const todoIdMatch = /^\/todos\/([^/]+)$/u.exec(path);
    if (todoIdMatch) {
      const idx = todos.findIndex((t) => t.id === decodeURIComponent(todoIdMatch[1]));
      if (idx < 0) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      if (method === 'DELETE') {
        todos.splice(idx, 1);
        return jsonRes({ deleted: true });
      }
      if (method === 'PATCH') {
        Object.assign(todos[idx], parseBody(), { version: todos[idx].version + 1 });
        return jsonRes(todos[idx]);
      }
    }
    if (method === 'GET' && path === '/knowledge') return jsonRes({ items: knowledgeCards });
    if (method === 'POST' && path === '/knowledge') {
      const body = parseBody();
      const card = {
        id: `kb_${++nextId}`,
        kind: (String(body.kind ?? 'summary') as typeof knowledgeCards[number]['kind']),
        title: String(body.title ?? '新建知识'),
        summary: String(body.summary ?? ''),
        tags: Array.isArray(body.tags) ? body.tags.map(String) : [],
        sourceMessageId: null,
        sourceFolderId: null,
        status: 'draft' as const,
        version: 1,
        updatedAt: new Date().toISOString(),
      };
      knowledgeCards.unshift(card);
      return jsonRes(card, 201);
    }
    const kbRevMatch = /^\/knowledge\/([^/]+)\/revisions$/u.exec(path);
    if (method === 'GET' && kbRevMatch) {
      const card = knowledgeCards.find((k) => k.id === decodeURIComponent(kbRevMatch[1]));
      if (!card) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      return jsonRes({ cardId: card.id, currentVersion: card.version, revisions: [{ version: card.version, kind: card.kind, title: card.title, summary: card.summary, tags: card.tags, status: card.status, changeAction: 'create', createdAt: card.updatedAt }] });
    }
    const kbActMatch = /^\/knowledge\/([^/]+)\/(confirm|archive|demote|revisions\/\d+\/restore)$/u.exec(path);
    if (method === 'POST' && kbActMatch) {
      const card = knowledgeCards.find((k) => k.id === decodeURIComponent(kbActMatch[1]));
      if (!card) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      const act = kbActMatch[2];
      if (act === 'confirm') card.status = 'confirmed';
      else if (act === 'archive') card.status = 'archived';
      else if (act === 'demote') card.status = 'draft';
      card.version += 1;
      card.updatedAt = new Date().toISOString();
      return jsonRes(card);
    }
    const kbIdMatch = /^\/knowledge\/([^/]+)$/u.exec(path);
    if (kbIdMatch) {
      const idx = knowledgeCards.findIndex((k) => k.id === decodeURIComponent(kbIdMatch[1]));
      if (idx < 0) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      if (method === 'DELETE') {
        knowledgeCards.splice(idx, 1);
        return jsonRes({ deleted: true });
      }
      if (method === 'PATCH') {
        Object.assign(knowledgeCards[idx], parseBody(), { version: knowledgeCards[idx].version + 1, updatedAt: new Date().toISOString() });
        return jsonRes(knowledgeCards[idx]);
      }
    }
    if (method === 'GET' && path === '/priority-rules') return jsonRes({ rules: priorityRules, latestReceipt: null });
    if (method === 'POST' && path === '/priority-rules/recalculate') {
      return jsonRes({ dryRun: true, evaluatedCount: messages.length, skippedManualCount: 0, changedCount: 0, breakdown: { P0: 1, P1: 2, P2: Math.max(0, messages.length - 3) }, samples: [] });
    }
    if (method === 'POST' && path === '/priority-rules') {
      const body = parseBody();
      const now = new Date().toISOString();
      const rawMatch = (body.match && typeof body.match === 'object' ? body.match : {}) as Record<string, unknown>;
      const rule = {
        id: `pr_${++nextId}`,
        label: String(body.label ?? '新规则'),
        mode: String(body.mode ?? 'watch'),
        targetPriority: String(body.targetPriority ?? 'P1'),
        ordinal: priorityRules.length + 1,
        enabled: body.enabled !== false,
        match: {
          fromDomains: Array.isArray(rawMatch.fromDomains) ? rawMatch.fromDomains.map(String) : [],
          fromEmails: Array.isArray(rawMatch.fromEmails) ? rawMatch.fromEmails.map(String) : [],
          subjectKeywords: Array.isArray(rawMatch.subjectKeywords) ? rawMatch.subjectKeywords.map(String) : [],
          toOnly: Boolean(rawMatch.toOnly),
        },
        hitCount: 0,
        createdAt: now,
        updatedAt: now,
      };
      priorityRules.push(rule);
      return jsonRes(rule, 201);
    }
    const ruleIdMatch = /^\/priority-rules\/([^/]+)$/u.exec(path);
    if (ruleIdMatch) {
      const idx = priorityRules.findIndex((r) => r.id === decodeURIComponent(ruleIdMatch[1]));
      if (idx < 0) return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
      if (method === 'DELETE') {
        priorityRules.splice(idx, 1);
        return jsonRes({ deleted: true });
      }
      if (method === 'PATCH') {
        Object.assign(priorityRules[idx], parseBody());
        return jsonRes(priorityRules[idx]);
      }
    }

    if (method === 'GET' && path === '/search') {
      const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
      const prio = url.searchParams.get('priority') ?? '';
      const hasAtt = url.searchParams.get('hasAttachment') === '1';
      const dir = url.searchParams.get('direction') ?? '';
      const unreadOnly = url.searchParams.get('unreadOnly') === '1';
      const hitMail = messages.filter((m) => {
        if (prio && m.priority !== prio) return false;
        if (hasAtt && !m.hasAttachment) return false;
        if (dir && m.direction !== dir) return false;
        if (unreadOnly && m.isRead) return false;
        if (q && !`${m.subject} ${m.snippet} ${m.from.name}`.toLowerCase().includes(q)) return false;
        return true;
      });
      const hitTodos = q ? todos.filter((t) => `${t.title} ${t.messageSubject ?? ''}`.toLowerCase().includes(q)) : todos.slice(0, 1);
      const hitKb = q ? knowledgeCards.filter((k) => `${k.title} ${k.summary}`.toLowerCase().includes(q)) : knowledgeCards.slice(0, 1);
      return jsonRes({
        engine: q.length >= 3 ? 'fts5_trigram' : 'like',
        domainCounts: { mail: hitMail.length, todos: hitTodos.length, knowledge: hitKb.length },
        mail: hitMail.map((m) => ({
          ...m,
          attachments: m.attachments.map((a) => ({
            id: a.id,
            name: a.fileName,
            mime: a.mimeType,
            sizeBytes: a.byteSize,
          })),
        })),
        todos: hitTodos,
        knowledge: hitKb,
      });
    }

    if (method === 'GET' && path === '/contacts/suggest') {
      return jsonRes({
        candidates: [
          {
            email: addr('bob'), name: 'Bob', dept: '研发部', duty: '架构师', orgRelation: 'same_dept',
            badges: ['bound', 'frequent'], ambiguousName: false, disambiguationLabel: null,
            highlightRanges: { name: [], email: [] },
          },
        ],
      });
    }
    if (method === 'GET' && path === '/settings') return jsonRes(settings);
    if (method === 'PATCH' && path === '/settings') {
      Object.assign(settings, parseBody(), { updatedAt: new Date().toISOString() });
      return jsonRes(settings);
    }
    if (method === 'GET' && path === '/contact-bindings') {
      return jsonRes({
        bindings: [{ normalizedName: '王总', displayName: '王总', email: addr('wang'), updatedAt: '2026-12-28T00:00:00.000Z' }],
      });
    }
    if (method === 'GET' && path === '/protected-recipients') {
      return jsonRes({ status: 'ready', version: 1, recipients: [addr('wang')], available: true });
    }
    if (method === 'PUT' && path === '/protected-recipients') {
      const body = parseBody();
      const recipients = Array.isArray(body.recipients) ? body.recipients.map(String) : [];
      return jsonRes({ status: 'ready', version: Number(body.expectedVersion ?? 1) + 1, recipients, available: true });
    }
    if (method === 'POST' && path === '/protected-recipients/reset') {
      return jsonRes({ status: 'ready', version: 1, recipients: [addr('wang')], available: true });
    }

    return jsonRes({ error: { code: 'NOT_FOUND' } }, 404);
  };
}
