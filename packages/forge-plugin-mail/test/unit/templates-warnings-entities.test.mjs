import assert from 'node:assert/strict';
import test from 'node:test';

import { evaluateDraftWarnings } from '../../src/domain/draft-warnings.mjs';
import {
  classifySenderDomain,
  extractSafeEntities,
  lookupDopRequirement,
  lookupGiteeReference,
} from '../../src/domain/entities.mjs';
import { getSettings, updateSettings } from '../../src/domain/settings.mjs';
import {
  applyOfficeTemplate,
  applySignatureToText,
  applyTemplateById,
  createCustomTemplate,
  deleteCustomTemplate,
  listAllTemplates,
  listOfficeTemplates,
  SIGNATURE_DELIMITER,
  updateCustomTemplate,
} from '../../src/domain/templates.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

test('office templates are enterprise-neutral, idempotent on re-apply, preserve greeting/closing, and never duplicate signatures', () => {
  const list = listOfficeTemplates();
  assert.equal(list.length, 4);
  assert.deepEqual(
    list.map((t) => t.id),
    ['office-standard', 'office-notice', 'office-minutes', 'business-formal'],
  );

  const raw = '张老师：\n\n请审阅本周进展。\n\n谢谢！';
  const once = applyOfficeTemplate({ templateId: 'office-notice', text: raw, signatureText: '李工 · 平台组' });
  assert.ok(once.startsWith('张老师：'));
  assert.ok(once.includes('【核心事项与时间节点】'));
  assert.ok(once.includes('请审阅本周进展。'));
  assert.ok(once.includes('谢谢！'));
  assert.equal(once.split(SIGNATURE_DELIMITER).length, 2);

  // Re-applying another template strips old heading & old signature without stacking.
  const twice = applyOfficeTemplate({ templateId: 'office-minutes', text: once, signatureText: '李工 · 平台组' });
  assert.equal(twice.includes('【核心事项与时间节点】'), false);
  assert.equal(twice.split('【决议与行动项】').length, 2);
  assert.equal(twice.split(SIGNATURE_DELIMITER).length, 2);

  // Signature insertion before quoted reply preserves reply tail cleanly.
  const replyWithSig = applySignatureToText('好的，收到。\n\n---------- 原始邮件 ----------\n> 原文', '李工');
  assert.ok(replyWithSig.indexOf('李工') < replyWithSig.indexOf('---------- 原始邮件 ----------'));
  assert.equal(applySignatureToText(replyWithSig, '李工').split(SIGNATURE_DELIMITER).length, 2);
  assert.equal(applyOfficeTemplate({ templateId: 'unknown-id', text: raw }), null);
});

test('evaluateDraftWarnings surfaces empty subject, missing attachment, large reply-all audience, and external domains', () => {
  const warnings = evaluateDraftWarnings({
    to: [addr('u1'), addr('u2'), addr('u3')],
    cc: [addr('u4'), addr('ext', 'partner.example')],
    subject: '',
    text: '请查收附件材料。',
    kind: 'reply_all',
    hasAttachments: false,
    internalDomains: ['corp.example'],
  });
  const codes = new Set(warnings.map((w) => w.code));
  assert.ok(codes.has('EMPTY_SUBJECT'));
  assert.ok(codes.has('MISSING_ATTACHMENT'));
  assert.ok(codes.has('LARGE_AUDIENCE'));
  assert.ok(codes.has('EXTERNAL_RECIPIENT'));
  const ext = warnings.find((w) => w.code === 'EXTERNAL_RECIPIENT');
  assert.equal(ext.count, 1);
  assert.equal(ext.sampleDomain, 'partner.example');
  const large = warnings.find((w) => w.code === 'LARGE_AUDIENCE');
  assert.ok(large.message.includes('全部回复'));

  const clean = evaluateDraftWarnings({
    to: [addr('u1')],
    subject: '日常沟通',
    text: '明天会议室见。',
    kind: 'new',
    hasAttachments: false,
    internalDomains: ['corp.example'],
  });
  assert.equal(clean.length, 0);
});

test('extractSafeEntities enforces ASCII whitelist, spam exclusion, and cap truncation; classifySenderDomain stays honest', () => {
  assert.deepEqual(extractSafeEntities('REQ-2026-1234 org/repo#42', { spamState: 'spam' }), { entities: [], truncated: false });
  assert.deepEqual(extractSafeEntities('REQ-2026-1234 org/repo#42', { spamState: 'unknown' }), { entities: [], truncated: false });

  const extracted = extractSafeEntities('需求 REQ-2026-1234 与 CHG-2026-001，仓库 team/forge-app#88。', { spamState: 'clean' });
  assert.equal(extracted.truncated, false);
  assert.deepEqual(
    extracted.entities.map((e) => `${e.kind}:${e.value}`),
    ['dop_req:REQ-2026-1234', 'gitee_ref:team/forge-app#88'],
  );

  const many = Array.from({ length: 16 }, (_, i) => `REQ-2026-${String(1000 + i)}`).join(' ');
  const capped = extractSafeEntities(many, { spamState: 'clean' });
  assert.equal(capped.entities.length, 12);
  assert.equal(capped.truncated, true);

  // M5-01: 32768-char scan boundary excludes matches strictly past offset 32768.
  const paddedPrefix = 'REQ-2026-0001 ' + 'a'.repeat(32_768 - 'REQ-2026-0001 '.length);
  const boundaryText = `${paddedPrefix} REQ-2026-9999`;
  const boundary = extractSafeEntities(boundaryText, { spamState: 'clean' });
  assert.equal(boundary.truncated, true);
  assert.deepEqual(boundary.entities.map((e) => e.value), ['REQ-2026-0001']);

  assert.equal(classifySenderDomain(addr('a'), ['corp.example']).scope, 'internal');
  assert.equal(classifySenderDomain(addr('a'), ['corp.example']).label, '企业内部');
  assert.equal(classifySenderDomain(addr('a', 'sub.corp.example'), ['corp.example']).scope, 'internal');
  assert.equal(classifySenderDomain(addr('a', 'other.example'), ['corp.example']).scope, 'external');
  assert.equal(classifySenderDomain(addr('a', 'other.example'), ['corp.example']).label, '外部邮件');
  assert.equal(classifySenderDomain(addr('a'), []).scope, 'unconfigured');
  assert.equal(classifySenderDomain(addr('a'), []).label, '');
});

test('peer lookup adapters strip localPath, surface partialErrors, and map missing_fields to 未提供', async () => {
  const dopRes = await lookupDopRequirement({
    async getRequirements() {
      return {
        items: [{ requirementId: 'REQ-2026-0042', title: '邮件协同', status: '进行中', owner: '王工', localPath: '/secret/path' }],
        partialErrors: [{ message: '子系统超时' }],
      };
    },
  }, 'REQ-2026-0042');
  assert.equal(dopRes.found, true);
  assert.equal(dopRes.title, '邮件协同');
  assert.equal('localPath' in dopRes, false);
  assert.deepEqual(dopRes.partialErrors, ['子系统超时']);

  const seenActions = [];
  const giteeRes = await lookupGiteeReference({
    async read(action) {
      seenActions.push(action);
      if (action === 'gitee.pr.read') return { ok: false };
      return { ok: true, missing_fields: ['author'], data: { title: '修复同步', state: 'open' } };
    },
  }, { repo: 'team/app', number: 7, kind: 'auto' });
  assert.deepEqual(seenActions, ['gitee.pr.read', 'gitee.issue.read']);
  assert.equal(giteeRes.found, true);
  assert.equal(giteeRes.kind, 'issue');
  assert.equal(giteeRes.title, '修复同步');
  assert.equal(giteeRes.owner, '未提供');
});

test('settings persists signatureText and validated internalDomains and rejects invalid domain entries', () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_cfg',
      employeeScope: 'iss:cfg',
      mailboxEmail: addr('me'),
      nowIso: '2026-12-28T00:00:00.000Z',
    });
    const saved = updateSettings(db, {
      accountId: 'acc_cfg',
      patch: { signatureText: '张三 · 研发部', internalDomains: ['.Corp.Example', 'sub.corp.example', 'corp.example'] },
    });
    assert.equal(saved.signatureText, '张三 · 研发部');
    assert.deepEqual(saved.internalDomains, ['corp.example', 'sub.corp.example']);
    assert.equal(getSettings(db, 'acc_cfg').signatureText, '张三 · 研发部');

    assert.throws(() => updateSettings(db, {
      accountId: 'acc_cfg',
      patch: { internalDomains: ['not a domain'] },
    }), (err) => err?.code === 'INVALID_INPUT');
  } finally {
    closeMailDatabase(db);
  }
});

test('custom templates support CRUD, CAS updates, account isolation, safe placeholder expansion, and signature idempotency', () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, { accountId: 'acc_t1', employeeScope: 'iss:t1', mailboxEmail: addr('t1') });
    ensureAccountBinding(db, { accountId: 'acc_t2', employeeScope: 'iss:t2', mailboxEmail: addr('t2') });

    const created = createCustomTemplate(db, {
      accountId: 'acc_t1',
      name: '周报汇总',
      description: '周五发送团队周报',
      category: 'office',
      subjectPrefix: '[周报] ',
      bodyTemplate: '各位好：\n\n以下是 {{date}} 进展（整理人：{{sender}}）。',
      clock: () => Date.parse('2026-12-29T01:00:00.000Z'),
    });
    assert.ok(created.id.startsWith('tpl_'));
    assert.equal(created.version, 1);

    const all1 = listAllTemplates(db, 'acc_t1');
    assert.equal(all1.builtin.length, 4);
    assert.equal(all1.custom.length, 1);
    assert.equal(listAllTemplates(db, 'acc_t2').custom.length, 0);

    // CAS stale version rejected.
    assert.throws(() => updateCustomTemplate(db, {
      accountId: 'acc_t1',
      templateId: created.id,
      expectedVersion: 99,
      patch: { name: '冲突' },
    }), (err) => err?.code === 'STALE_REVISION');

    const updated = updateCustomTemplate(db, {
      accountId: 'acc_t1',
      templateId: created.id,
      expectedVersion: 1,
      patch: { name: '项目周报' },
    });
    assert.equal(updated.version, 2);
    assert.equal(updated.name, '项目周报');

    const applied = applyTemplateById(db, {
      accountId: 'acc_t1',
      templateId: created.id,
      text: '草稿旧文\n\n---------- 原始邮件 ----------\n> quoted',
      signatureText: '王工',
      context: { sender: '王工' },
      clock: () => Date.parse('2026-12-29T01:00:00.000Z'),
    });
    assert.equal(applied.source, 'custom');
    assert.equal(applied.subjectPrefix, '[周报]');
    assert.ok(applied.text.includes('2026-12-29'));
    assert.ok(applied.text.includes('整理人：王工'));
    assert.ok(applied.text.includes('---------- 原始邮件 ----------'));
    assert.equal(applied.text.split(SIGNATURE_DELIMITER).length, 2);

    // Cross-account apply/delete fail closed.
    assert.equal(applyTemplateById(db, { accountId: 'acc_t2', templateId: created.id, text: '' }), null);
    assert.throws(() => deleteCustomTemplate(db, { accountId: 'acc_t2', templateId: created.id }), (err) => err?.code === 'NOT_FOUND');

    assert.deepEqual(deleteCustomTemplate(db, { accountId: 'acc_t1', templateId: created.id }), { deleted: true, id: created.id });
    assert.equal(listAllTemplates(db, 'acc_t1').custom.length, 0);

    // A8: inline greeting dedup and mode: 'insert' vs 'replace'.
    const merged = applyOfficeTemplate({ templateId: 'office-standard', text: '各位好，请查阅附件进展。', signatureText: '李工' });
    assert.equal((merged.match(/各位好/gu) ?? []).length, 1);
    assert.equal(merged.includes('您好：'), false);
    const inserted = applyTemplateById(db, {
      accountId: 'acc_t1',
      templateId: 'office-notice',
      text: '不要覆盖我的原文',
      mode: 'insert',
    });
    assert.equal(inserted.text.includes('不要覆盖我的原文'), false);
    assert.ok(inserted.text.includes('【核心事项与时间节点】'));
  } finally {
    closeMailDatabase(db);
  }
});
