/**
 * Workbench sub-router: priority rules, structured search, today, briefings,
 * todos, commitments, knowledge cards, built-in + custom templates, and entity lookups.
 */
import { appendAuditEvent } from '../domain/audit.mjs';
import {
  buildDeterministicBriefing,
  getBriefingByRunId,
  getMessageBriefingInsight,
  listBriefings,
  runAndPersistBriefing,
} from '../domain/briefing-prep.mjs';
import {
  deleteBriefingSchedule,
  getBriefingScheduleState,
  runBriefingScheduleNow,
  upsertBriefingSchedule,
} from '../domain/briefing-schedule.mjs';
import {
  cancelCommitment,
  completeCommitment,
  createCommitment,
  deleteCommitment,
  listCommitments,
  reconcileCommitmentReceipts,
  updateCommitment,
  updateCommitmentReceipt,
} from '../domain/commitments.mjs';
import {
  classifySenderDomain,
  extractSafeEntities,
  lookupDopRequirement,
  lookupGiteeReference,
  resolveInternalDomains,
} from '../domain/entities.mjs';
import { extractPlainTextFromHtml } from '../domain/html-sanitizer.mjs';
import {
  createCardFromMessage,
  createKnowledgeCard,
  deleteKnowledgeCard,
  demoteKnowledgeCard,
  getKnowledgeCard,
  listKnowledgeCardRevisions,
  listKnowledgeCards,
  restoreKnowledgeCard,
  restoreKnowledgeRevision,
  transitionKnowledgeCardStatus,
  updateKnowledgeCard,
} from '../domain/knowledge.mjs';
import {
  applyPriorityRecalculation,
  countRuleHits,
  createPriorityRule,
  deletePriorityRule,
  getLatestRecalcReceipt,
  listPriorityRules,
  previewPriorityRecalculation,
  reorderPriorityRules,
  updatePriorityRule,
} from '../domain/priority-rules.mjs';
import { searchMailReferences, serializeMailReference } from '../domain/references.mjs';
import { unifiedSearch } from '../domain/search.mjs';
import { getSettings } from '../domain/settings.mjs';
import {
  applyTemplateById,
  createCustomTemplate,
  deleteCustomTemplate,
  listAllTemplates,
  listOfficeTemplates,
  updateCustomTemplate,
} from '../domain/templates.mjs';
import { buildTodaySnapshot } from '../domain/today.mjs';
import { countTodosByStatus, createTodo, deleteTodo, listTodos, updateTodo } from '../domain/todos.mjs';
import { toIsoUtc } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import {
  assertOnlyKeys,
  parsePositiveIntParam,
  readJsonBody,
  safeDecodeParam,
  writeJson,
} from './helpers.mjs';
import { handleWorkspaceRoutes } from './workspace-routes.mjs';

export async function handleWorkbenchRoutes({
  req,
  res,
  method,
  pathname,
  rawUrl,
  db,
  accountId,
  identity,
  transport,
  localOnly,
  networkOffline,
  bodyPrefetcher,
  handoffConfirmGrants = null,
  connectionSeq = null,
  getPolicy,
  getMailConfig,
  getDevopsWorkbench,
  getGiteeAdapter,
  getSchedule = () => null,
  mailWorkspace = null,
  clock,
}) {
  if (await handleWorkspaceRoutes({ req, res, method, pathname, rawUrl, accountId, mailWorkspace })) {
    return true;
  }

  // Priority rules
  if (method === 'GET' && pathname === '/priority-rules') {
    const hitMap = countRuleHits(db, accountId);
    writeJson(res, 200, {
      rules: listPriorityRules(db, accountId).map((rule) => ({
        ...rule,
        hitCount: hitMap.get(rule.id) ?? 0,
      })),
      latestReceipt: getLatestRecalcReceipt(db, accountId),
    });
    return true;
  }
  if (method === 'POST' && pathname === '/priority-rules') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['mode', 'targetPriority', 'enabled', 'match', 'label']));
    writeJson(res, 201, createPriorityRule(db, {
      accountId,
      mode: body.mode,
      targetPriority: body.targetPriority,
      enabled: body.enabled ?? true,
      match: body.match,
      label: body.label,
      clock,
    }));
    return true;
  }
  if (method === 'POST' && pathname === '/priority-rules/reorder') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['mode', 'orderedIds']));
    writeJson(res, 200, {
      rules: reorderPriorityRules(db, { accountId, mode: body.mode, orderedIds: body.orderedIds, clock }),
    });
    return true;
  }
  if (method === 'POST' && pathname === '/priority-rules/recalculate') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['dryRun']));
    const bindingRow = db.prepare('SELECT mailbox_email FROM account_binding WHERE account_id = ?').get(accountId);
    const selfEmails = bindingRow?.mailbox_email ? [String(bindingRow.mailbox_email).toLowerCase()] : [];
    writeJson(
      res,
      200,
      body.dryRun === true
        ? previewPriorityRecalculation(db, accountId, selfEmails)
        : applyPriorityRecalculation(db, accountId, selfEmails, clock),
    );
    return true;
  }
  const ruleMatch = /^\/priority-rules\/([^/]+)$/u.exec(pathname);
  if (ruleMatch && method === 'PATCH') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['mode', 'targetPriority', 'enabled', 'match', 'label']));
    writeJson(res, 200, updatePriorityRule(db, {
      accountId,
      ruleId: safeDecodeParam(ruleMatch[1]),
      patch: body,
      clock,
    }));
    return true;
  }
  if (ruleMatch && method === 'DELETE') {
    writeJson(res, 200, deletePriorityRule(db, {
      accountId,
      ruleId: safeDecodeParam(ruleMatch[1]),
      clock,
    }));
    return true;
  }

  // GET /references/search & POST /references/serialize (native `@` reference chips, F17/F20)
  if (method === 'GET' && pathname === '/references/search') {
    const sp = rawUrl.searchParams;
    const limit = parsePositiveIntParam(sp.get('limit'), { fallback: 12, min: 1, max: 20, field: 'limit' });
    writeJson(res, 200, {
      items: searchMailReferences(db, {
        accountId,
        q: sp.get('q') ?? '',
        kind: sp.get('kind') ?? 'all',
        limit,
        clock,
      }),
    });
    return true;
  }
  if (method === 'POST' && pathname === '/references/serialize') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['ref']));
    writeJson(res, 200, await serializeMailReference({
      db,
      accountId,
      ref: body.ref,
      transport,
      localOnly,
      networkOffline,
      getMailConfig,
      getPolicy,
      bodyPrefetcher,
      handoffConfirmGrants,
      connectionSeq,
      clock,
    }));
    return true;
  }

  // GET /search (structured filters + inline operators + FTS5/LIKE)
  if (method === 'GET' && pathname === '/search') {
    const sp = rawUrl.searchParams;
    const unreadRaw = sp.get('unreadOnly');
    const unreadOnly = unreadRaw === '1' || unreadRaw === 'true'
      ? true
      : (unreadRaw === '0' || unreadRaw === 'false' ? false : undefined);
    const hasAttRaw = sp.get('hasAttachment');
    const hasAttachment = hasAttRaw === '1' || hasAttRaw === 'true' ? true : undefined;
    writeJson(res, 200, unifiedSearch(db, {
      accountId,
      q: sp.get('q') ?? '',
      scope: sp.get('scope') ?? 'all',
      priority: sp.get('priority') ?? null,
      priorities: sp.get('priorities') ?? null,
      direction: sp.get('direction') ?? null,
      unreadOnly,
      hasAttachment,
      triageState: sp.get('triageState') ?? null,
      sender: sp.get('sender') ?? null,
      since: sp.get('since') ?? null,
      until: sp.get('until') ?? null,
      sort: sp.get('sort') ?? 'recent',
      limit: parsePositiveIntParam(sp.get('limit'), { fallback: 20, min: 1, max: 50, field: 'limit' }),
    }));
    return true;
  }

  // GET /today
  if (method === 'GET' && pathname === '/today') {
    writeJson(res, 200, buildTodaySnapshot(db, { accountId, nowMs: clock() }));
    return true;
  }

  // Briefings & optional host schedule control (F10 / F19)
  if (method === 'GET' && pathname === '/briefing/schedule') {
    writeJson(res, 200, await getBriefingScheduleState({ schedule: getSchedule?.(), db, accountId, clock }));
    return true;
  }
  if (method === 'PUT' && pathname === '/briefing/schedule') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['kind', 'time', 'weekdays', 'active', 'timeZone']));
    let targetWorkspaceId = null;
    if (mailWorkspace) {
      try {
        let wsStatus = await mailWorkspace.getWorkspaceStatus({ accountId, autoCreate: false });
        if (wsStatus.status === 'uninitialized') {
          wsStatus = await mailWorkspace.getWorkspaceStatus({ accountId, autoCreate: true });
        }
        if (wsStatus.status === 'ready' && wsStatus.workspaceId) {
          targetWorkspaceId = wsStatus.workspaceId;
        }
      } catch {
        targetWorkspaceId = null;
      }
    }
    writeJson(res, 200, await upsertBriefingSchedule({
      schedule: getSchedule?.(),
      db,
      accountId,
      input: body,
      workspaceId: targetWorkspaceId,
      clock,
    }));
    return true;
  }
  if (method === 'POST' && pathname === '/briefing/schedule/run') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    writeJson(res, 200, await runBriefingScheduleNow({ schedule: getSchedule?.(), db, accountId, clock }));
    return true;
  }
  if (method === 'DELETE' && pathname === '/briefing/schedule') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    writeJson(res, 200, await deleteBriefingSchedule({ schedule: getSchedule?.(), db, accountId, clock }));
    return true;
  }
  if (method === 'GET' && pathname === '/briefing-preview') {
    const sinceHours = parsePositiveIntParam(rawUrl.searchParams.get('sinceHours'), { fallback: 24, min: 1, max: 168, field: 'sinceHours' });
    writeJson(res, 200, buildDeterministicBriefing(db, { accountId, sinceHours, nowMs: clock() }));
    return true;
  }
  if (method === 'GET' && pathname === '/briefings') {
    const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 30, min: 1, max: 100, field: 'limit' });
    writeJson(res, 200, { items: listBriefings(db, { accountId, limit }) });
    return true;
  }
  if (method === 'POST' && pathname === '/briefings/run') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['mode', 'sinceHours']));
    writeJson(res, 201, runAndPersistBriefing(db, {
      accountId,
      mode: body.mode ?? 'incremental',
      sinceHours: body.sinceHours ?? 24,
      clock,
    }));
    return true;
  }
  const briefingMatch = /^\/briefings\/([^/]+)$/u.exec(pathname);
  if (briefingMatch && method === 'GET') {
    writeJson(res, 200, getBriefingByRunId(db, { accountId, runId: safeDecodeParam(briefingMatch[1]) }));
    return true;
  }
  const insightMatch = /^\/messages\/([^/]+)\/briefing-insight$/u.exec(pathname);
  if (insightMatch && method === 'GET') {
    writeJson(res, 200, getMessageBriefingInsight(db, { accountId, messageId: safeDecodeParam(insightMatch[1]) }));
    return true;
  }

  // Todos
  if (method === 'GET' && pathname === '/todos') {
    const status = rawUrl.searchParams.get('status') ?? 'all';
    const messageId = rawUrl.searchParams.get('messageId') || null;
    const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 100, min: 1, max: 200, field: 'limit' });
    writeJson(res, 200, {
      items: listTodos(db, { accountId, status, messageId, limit }),
      counts: countTodosByStatus(db, accountId),
    });
    return true;
  }
  if (method === 'POST' && pathname === '/todos') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['title', 'messageId', 'priority', 'dueDate', 'lifecycleBucket', 'waitingOn', 'plannedFor', 'snoozedUntil', 'substeps', 'provenance']));
    writeJson(res, 201, createTodo(db, {
      accountId,
      title: body.title,
      messageId: body.messageId ?? null,
      priority: body.priority ?? 'normal',
      dueDate: body.dueDate ?? null,
      lifecycleBucket: body.lifecycleBucket,
      waitingOn: body.waitingOn ?? '',
      plannedFor: body.plannedFor ?? null,
      snoozedUntil: body.snoozedUntil ?? null,
      substeps: body.substeps,
      provenance: body.provenance ?? 'manual',
      clock,
    }));
    return true;
  }
  const todoMatch = /^\/todos\/([^/]+)$/u.exec(pathname);
  if (todoMatch && method === 'PATCH') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion', 'title', 'status', 'priority', 'dueDate', 'lifecycleBucket', 'waitingOn', 'plannedFor', 'snoozedUntil', 'substeps']));
    const { expectedVersion, ...patch } = body;
    writeJson(res, 200, updateTodo(db, { accountId, todoId: safeDecodeParam(todoMatch[1]), expectedVersion, patch, clock }));
    return true;
  }
  if (todoMatch && method === 'DELETE') {
    writeJson(res, 200, deleteTodo(db, { accountId, todoId: safeDecodeParam(todoMatch[1]), clock }));
    return true;
  }

  // Commitments
  if (method === 'GET' && pathname === '/commitments') {
    const status = rawUrl.searchParams.get('status') ?? 'outstanding';
    writeJson(res, 200, { items: listCommitments(db, { accountId, status, nowMs: clock() }) });
    return true;
  }
  if (method === 'POST' && pathname === '/commitments') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['sourceMessageId', 'title', 'recipients', 'deadlineDate', 'nextFollowUpAt', 'notes']));
    writeJson(res, 201, createCommitment(db, {
      accountId,
      sourceMessageId: body.sourceMessageId ?? null,
      title: body.title,
      recipients: body.recipients,
      deadlineDate: body.deadlineDate ?? null,
      nextFollowUpAt: body.nextFollowUpAt ?? null,
      notes: body.notes ?? '',
      clock,
    }));
    return true;
  }
  const cmReconcileMatch = /^\/commitments\/([^/]+)\/reconcile$/u.exec(pathname);
  if (cmReconcileMatch && method === 'POST') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    writeJson(res, 200, reconcileCommitmentReceipts(db, { accountId, commitmentId: safeDecodeParam(cmReconcileMatch[1]), clock }));
    return true;
  }
  const cmReceiptMatch = /^\/commitments\/([^/]+)\/receipts\/([^/]+)$/u.exec(pathname);
  if (cmReceiptMatch && method === 'PATCH') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['status', 'note']));
    writeJson(res, 200, updateCommitmentReceipt(db, {
      accountId,
      commitmentId: safeDecodeParam(cmReceiptMatch[1]),
      receiptId: safeDecodeParam(cmReceiptMatch[2]),
      status: body.status,
      note: body.note,
      clock,
    }));
    return true;
  }
  const cmCancelMatch = /^\/commitments\/([^/]+)\/cancel$/u.exec(pathname);
  if (cmCancelMatch && method === 'POST') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion']));
    writeJson(res, 200, cancelCommitment(db, {
      accountId,
      commitmentId: safeDecodeParam(cmCancelMatch[1]),
      expectedVersion: body.expectedVersion,
      clock,
    }));
    return true;
  }
  const cmMatch = /^\/commitments\/([^/]+)$/u.exec(pathname);
  if (cmMatch && method === 'PATCH') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion', 'title', 'recipients', 'deadlineDate', 'nextFollowUpAt', 'notes']));
    const { expectedVersion, ...patch } = body;
    writeJson(res, 200, updateCommitment(db, {
      accountId,
      commitmentId: safeDecodeParam(cmMatch[1]),
      expectedVersion,
      patch,
      clock,
    }));
    return true;
  }
  if (cmMatch && method === 'DELETE') {
    const qVer = rawUrl.searchParams.get('expectedVersion');
    let expectedVersion;
    if (qVer !== null && qVer !== '') {
      expectedVersion = parsePositiveIntParam(qVer, { min: 1, max: Number.MAX_SAFE_INTEGER, field: 'expectedVersion' });
    } else {
      const body = await readJsonBody(req);
      assertOnlyKeys(body, new Set(['expectedVersion']));
      expectedVersion = body.expectedVersion;
    }
    writeJson(res, 200, deleteCommitment(db, {
      accountId,
      commitmentId: safeDecodeParam(cmMatch[1]),
      expectedVersion,
      clock,
    }));
    return true;
  }
  const cmCompleteMatch = /^\/commitments\/([^/]+)\/complete$/u.exec(pathname);
  if (cmCompleteMatch && method === 'POST') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion']));
    writeJson(res, 200, completeCommitment(db, {
      accountId,
      commitmentId: safeDecodeParam(cmCompleteMatch[1]),
      expectedVersion: body.expectedVersion,
      clock,
    }));
    return true;
  }

  // Knowledge cards
  if (method === 'POST' && pathname === '/knowledge/from-message') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['messageId', 'kind']));
    writeJson(res, 201, createCardFromMessage(db, {
      accountId,
      messageId: body.messageId,
      kind: body.kind ?? 'summary',
      clock,
    }));
    return true;
  }
  if (method === 'GET' && pathname === '/knowledge') {
    const status = rawUrl.searchParams.get('status') ?? 'all';
    const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 100, min: 1, max: 200, field: 'limit' });
    writeJson(res, 200, { items: listKnowledgeCards(db, { accountId, status, limit }) });
    return true;
  }
  if (method === 'POST' && pathname === '/knowledge') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['kind', 'title', 'summary', 'tags', 'sourceMessageId', 'provenance']));
    writeJson(res, 201, createKnowledgeCard(db, {
      accountId,
      kind: body.kind ?? 'summary',
      title: body.title,
      summary: body.summary,
      tags: body.tags ?? [],
      sourceMessageId: body.sourceMessageId ?? null,
      provenance: body.provenance ?? 'manual',
      clock,
    }));
    return true;
  }
  const kcConfirmMatch = /^\/knowledge\/([^/]+)\/confirm$/u.exec(pathname);
  if (kcConfirmMatch && method === 'POST') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion']));
    writeJson(res, 200, transitionKnowledgeCardStatus(db, {
      accountId,
      cardId: safeDecodeParam(kcConfirmMatch[1]),
      expectedVersion: body.expectedVersion,
      targetStatus: 'confirmed',
      clock,
    }));
    return true;
  }
  const kcArchiveMatch = /^\/knowledge\/([^/]+)\/archive$/u.exec(pathname);
  if (kcArchiveMatch && method === 'POST') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion']));
    writeJson(res, 200, transitionKnowledgeCardStatus(db, {
      accountId,
      cardId: safeDecodeParam(kcArchiveMatch[1]),
      expectedVersion: body.expectedVersion,
      targetStatus: 'archived',
      clock,
    }));
    return true;
  }
  const kcRestoreMatch = /^\/knowledge\/([^/]+)\/restore$/u.exec(pathname);
  if (kcRestoreMatch && method === 'POST') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion', 'targetStatus']));
    writeJson(res, 200, restoreKnowledgeCard(db, {
      accountId,
      cardId: safeDecodeParam(kcRestoreMatch[1]),
      expectedVersion: body.expectedVersion,
      targetStatus: body.targetStatus ?? 'draft',
      clock,
    }));
    return true;
  }
  const kcDemoteMatch = /^\/knowledge\/([^/]+)\/demote$/u.exec(pathname);
  if (kcDemoteMatch && method === 'POST') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion']));
    writeJson(res, 200, demoteKnowledgeCard(db, {
      accountId,
      cardId: safeDecodeParam(kcDemoteMatch[1]),
      expectedVersion: body.expectedVersion,
      clock,
    }));
    return true;
  }
  const kcRestoreRevMatch = /^\/knowledge\/([^/]+)\/revisions\/(\d+)\/restore$/u.exec(pathname);
  if (kcRestoreRevMatch && method === 'POST') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion']));
    writeJson(res, 200, restoreKnowledgeRevision(db, {
      accountId,
      cardId: safeDecodeParam(kcRestoreRevMatch[1]),
      targetVersion: parsePositiveIntParam(kcRestoreRevMatch[2], { min: 1, max: Number.MAX_SAFE_INTEGER, field: 'version' }),
      expectedVersion: body.expectedVersion,
      clock,
    }));
    return true;
  }
  const kcRevisionsMatch = /^\/knowledge\/([^/]+)\/revisions$/u.exec(pathname);
  if (kcRevisionsMatch && method === 'GET') {
    const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), { fallback: 30, min: 1, max: 50, field: 'limit' });
    writeJson(res, 200, listKnowledgeCardRevisions(db, {
      accountId,
      cardId: safeDecodeParam(kcRevisionsMatch[1]),
      limit,
    }));
    return true;
  }
  const kcMatch = /^\/knowledge\/([^/]+)$/u.exec(pathname);
  if (kcMatch && method === 'GET') {
    writeJson(res, 200, getKnowledgeCard(db, { accountId, cardId: safeDecodeParam(kcMatch[1]) }));
    return true;
  }
  if (kcMatch && method === 'PATCH') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion', 'kind', 'title', 'summary', 'tags']));
    const { expectedVersion, ...patch } = body;
    writeJson(res, 200, updateKnowledgeCard(db, { accountId, cardId: safeDecodeParam(kcMatch[1]), expectedVersion, patch, clock }));
    return true;
  }
  if (kcMatch && method === 'DELETE') {
    const qVer = rawUrl.searchParams.get('expectedVersion');
    let expectedVersion;
    if (qVer !== null && qVer !== '') {
      expectedVersion = parsePositiveIntParam(qVer, { min: 1, max: Number.MAX_SAFE_INTEGER, field: 'expectedVersion' });
    } else {
      const body = await readJsonBody(req);
      assertOnlyKeys(body, new Set(['expectedVersion']));
      expectedVersion = body.expectedVersion;
    }
    writeJson(res, 200, deleteKnowledgeCard(db, {
      accountId,
      cardId: safeDecodeParam(kcMatch[1]),
      expectedVersion,
      clock,
    }));
    return true;
  }

  // Templates (built-in + per-account custom CRUD)
  if (method === 'GET' && pathname === '/templates') {
    const all = listAllTemplates(db, accountId);
    writeJson(res, 200, {
      templates: listOfficeTemplates(),
      builtin: all.builtin,
      custom: all.custom,
    });
    return true;
  }
  if (method === 'POST' && pathname === '/templates') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['name', 'description', 'category', 'subjectPrefix', 'bodyTemplate']));
    writeJson(res, 201, createCustomTemplate(db, {
      accountId,
      name: body.name,
      description: body.description ?? '',
      category: body.category ?? 'custom',
      subjectPrefix: body.subjectPrefix ?? '',
      bodyTemplate: body.bodyTemplate,
      clock,
    }));
    return true;
  }
  if (method === 'POST' && pathname === '/templates/apply') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['templateId', 'text', 'includeSignature', 'context', 'mode']));
    if (body.mode !== undefined && body.mode !== 'replace' && body.mode !== 'insert' && body.mode !== 'preview') {
      throw new MailError('INVALID_INPUT', { details: { field: 'mode' } });
    }
    if (body.text !== undefined && typeof body.text !== 'string') {
      throw new MailError('INVALID_INPUT', { details: { field: 'text' } });
    }
    let safeContext = {};
    if (body.context !== undefined) {
      if (!body.context || typeof body.context !== 'object' || Array.isArray(body.context)) {
        throw new MailError('INVALID_INPUT', { details: { field: 'context' } });
      }
      assertOnlyKeys(body.context, new Set(['date', 'sender', 'subject']));
      safeContext = {
        ...(typeof body.context.date === 'string' ? { date: body.context.date } : {}),
        ...(typeof body.context.sender === 'string' ? { sender: body.context.sender } : {}),
        ...(typeof body.context.subject === 'string' ? { subject: body.context.subject } : {}),
      };
    }
    if (!safeContext.sender || !safeContext.sender.trim()) {
      safeContext.sender = identity?.canonicalEmail ?? '';
    }
    const sig = body.includeSignature === false ? '' : getSettings(db, accountId).signatureText;
    const mode = body.mode ?? 'replace';
    if (mode === 'preview') {
      const replaceApplied = applyTemplateById(db, {
        accountId,
        templateId: String(body.templateId ?? ''),
        text: body.text ?? '',
        signatureText: sig,
        context: safeContext,
        mode: 'replace',
        clock,
      });
      if (replaceApplied === null) throw new MailError('INVALID_INPUT', { details: { field: 'templateId' } });
      const insertApplied = applyTemplateById(db, {
        accountId,
        templateId: String(body.templateId ?? ''),
        text: '',
        signatureText: '',
        context: safeContext,
        mode: 'insert',
        clock,
      });
      writeJson(res, 200, {
        ...replaceApplied,
        replaceText: replaceApplied.text,
        insertText: insertApplied?.text ?? '',
      });
      return true;
    }
    const applied = applyTemplateById(db, {
      accountId,
      templateId: String(body.templateId ?? ''),
      text: body.text ?? '',
      signatureText: sig,
      context: safeContext,
      mode,
      clock,
    });
    if (applied === null) throw new MailError('INVALID_INPUT', { details: { field: 'templateId' } });
    writeJson(res, 200, applied);
    return true;
  }
  const tplMatch = /^\/templates\/([^/]+)$/u.exec(pathname);
  if (tplMatch && method === 'PATCH') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['expectedVersion', 'name', 'description', 'category', 'subjectPrefix', 'bodyTemplate']));
    const { expectedVersion, ...patch } = body;
    writeJson(res, 200, updateCustomTemplate(db, {
      accountId,
      templateId: safeDecodeParam(tplMatch[1]),
      expectedVersion,
      patch,
      clock,
    }));
    return true;
  }
  if (tplMatch && method === 'DELETE') {
    writeJson(res, 200, deleteCustomTemplate(db, {
      accountId,
      templateId: safeDecodeParam(tplMatch[1]),
      clock,
    }));
    return true;
  }

  // Safe entity shelf & explicit read-only peer lookups (040E)
  const entitiesMatch = /^\/messages\/([^/]+)\/entities$/u.exec(pathname);
  if (entitiesMatch && method === 'GET') {
    const messageId = safeDecodeParam(entitiesMatch[1]);
    const row = db.prepare(
      'SELECT message_id, spam_state, from_addr, subject, snippet, body_text, body_html_sanitized FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!row) throw new MailError('NOT_FOUND');
    const userSettings = getSettings(db, accountId);
    const effectiveInternalDomains = resolveInternalDomains({
      mailConfig: getMailConfig?.(),
      accountEmail: identity?.canonicalEmail ?? '',
      settingsInternalDomains: userSettings.internalDomains,
    });
    const senderDomain = classifySenderDomain(row.from_addr, effectiveInternalDomains);
    if (row.spam_state !== 'clean') {
      writeJson(res, 200, {
        entities: [],
        truncated: false,
        senderDomain,
        peers: { dop: false, gitee: false },
      });
      return true;
    }
    const plain = [
      row.subject ?? '',
      row.body_text || (row.body_html_sanitized ? extractPlainTextFromHtml(row.body_html_sanitized) : row.snippet ?? ''),
    ].join('\n');
    const extracted = extractSafeEntities(plain, { spamState: row.spam_state });
    writeJson(res, 200, {
      ...extracted,
      senderDomain,
      peers: {
        dop: Boolean(getDevopsWorkbench?.()),
        gitee: Boolean(getGiteeAdapter?.()),
      },
    });
    return true;
  }
  if (method === 'POST' && pathname === '/entities/dop/lookup') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['messageId', 'reqId']));
    const msg = db.prepare('SELECT spam_state FROM mail_message WHERE account_id = ? AND message_id = ?')
      .get(accountId, String(body.messageId ?? ''));
    if (!msg) throw new MailError('NOT_FOUND');
    if (msg.spam_state !== 'clean') throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
    const result = await lookupDopRequirement(getDevopsWorkbench?.(), String(body.reqId ?? ''));
    appendAuditEvent(db, { at: toIsoUtc(clock()), accountId, actorEvent: 'user', action: 'entity.dop.lookup', outcome: result.found ? 'ok' : 'miss' });
    writeJson(res, 200, result);
    return true;
  }
  if (method === 'POST' && pathname === '/entities/gitee/lookup') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['messageId', 'repo', 'number', 'kind']));
    const msg = db.prepare('SELECT spam_state FROM mail_message WHERE account_id = ? AND message_id = ?')
      .get(accountId, String(body.messageId ?? ''));
    if (!msg) throw new MailError('NOT_FOUND');
    if (msg.spam_state !== 'clean') throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
    const result = await lookupGiteeReference(getGiteeAdapter?.(), {
      repo: String(body.repo ?? ''),
      number: Number(body.number),
      kind: body.kind ?? 'auto',
    });
    appendAuditEvent(db, { at: toIsoUtc(clock()), accountId, actorEvent: 'user', action: 'entity.gitee.lookup', outcome: result.found ? 'ok' : 'miss' });
    writeJson(res, 200, result);
    return true;
  }

  return false;
}
