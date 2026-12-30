import assert from 'node:assert/strict';
import test from 'node:test';

import { createBodyPrefetcher } from '../../src/domain/body-prefetch.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';
import { createSyncRunner } from '../../src/sync-runner.mjs';

const addr = (name, domain = 'corp.example') => `${name}\u0040${domain}`;

function seedAccountAndMessages(db, accountId = 'acc_pf1') {
  ensureAccountBinding(db, {
    accountId,
    employeeScope: 'https://iam.corp.example:emp1',
    mailboxEmail: addr('owner'),
    nowIso: '2026-12-30T00:00:00.000Z',
  });
  db.prepare(
    `INSERT INTO mail_folder (account_id, folder_id, display_name, role, depth, sort_order, unread_count, total_count, sync_cursor, updated_at)
     VALUES (?, '1', '收件箱', 'inbox', 0, 0, 2, 2, NULL, '2026-12-30T00:00:00.000Z'),
            (?, '5', '垃圾邮件', 'spam', 0, 1, 0, 1, NULL, '2026-12-30T00:00:00.000Z')`,
  ).run(accountId, accountId);
}

test('body-prefetch: sync returns immediately without awaiting readMessage, hydrates clean uncached mail, skips spam/hydrated/NOT_FOUND, hands off attachments, and stops cleanly on errors/IAM/dispose', async () => {
  const db = openMailDatabase(':memory:');
  let iamActive = true;
  const readOrder = [];
  const registeredAttachments = [];
  const events = [];
  let releaseSlowRead = null;
  let mode = 'normal';

  const attachmentsSample = [
    { id: '3', fileName: 'report.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', byteSize: 4096, isInline: false, kind: 'attachment' },
  ];

  const transport = {
    capabilities: { available: true, supportsFolderRole: true, supportsAttachmentDownload: true },
    async syncFolders() {
      return {
        folders: [
          { id: '1', name: '收件箱', role: 'inbox', unreadCount: 3, totalCount: 3 },
          { id: '5', name: '垃圾邮件', role: 'spam', unreadCount: 0, totalCount: 1 },
        ],
      };
    },
    async syncMessages({ folderId }) {
      if (folderId === '5') {
        return {
          items: [{
            serverMid: 'sm_spam',
            folderId: '5',
            fromName: 'Spam',
            fromAddr: addr('spam', 'external.example'),
            to: [addr('owner')],
            cc: [],
            subject: 'Spam mail',
            snippet: 'Spam',
            receivedAt: '2026-12-30T05:00:00.000Z',
            isRead: false,
            hasAttachment: false,
            attachments: [],
            headersWhitelist: {},
            bodyText: null,
            bodyHtml: null,
          }],
          nextCursor: null,
          total: 1,
        };
      }
      return {
        items: [
          {
            serverMid: 'sm_hydrated',
            folderId: '1',
            fromName: 'H',
            fromAddr: addr('h'),
            to: [addr('owner')],
            cc: [],
            subject: 'Already hydrated',
            snippet: 'H',
            receivedAt: '2026-12-30T04:00:00.000Z',
            isRead: true,
            hasAttachment: false,
            attachments: [],
            headersWhitelist: {},
            bodyText: 'Cached body',
            bodyHtml: null,
          },
          {
            serverMid: 'sm_deleted',
            folderId: '1',
            fromName: 'D',
            fromAddr: addr('d'),
            to: [addr('owner')],
            cc: [],
            subject: 'Deleted on cloud',
            snippet: 'D',
            receivedAt: '2026-12-30T03:00:00.000Z',
            isRead: false,
            hasAttachment: false,
            attachments: [],
            headersWhitelist: {},
            bodyText: null,
            bodyHtml: null,
          },
          {
            serverMid: 'sm_ok',
            folderId: '1',
            fromName: 'O',
            fromAddr: addr('o'),
            to: [addr('owner')],
            cc: [],
            subject: 'Hydrate me',
            snippet: 'O',
            receivedAt: '2026-12-30T02:00:00.000Z',
            isRead: false,
            hasAttachment: true,
            attachments: [],
            headersWhitelist: {},
            bodyText: null,
            bodyHtml: null,
          },
        ],
        nextCursor: null,
        total: 3,
      };
    },
    async readMessage({ serverMid }) {
      readOrder.push(serverMid);
      if (mode === 'slow') {
        await new Promise((resolve) => { releaseSlowRead = resolve; });
      }
      if (mode === 'transport-fail') {
        throw Object.assign(new Error('network down'), { code: 'TRANSPORT_UNAVAILABLE' });
      }
      if (mode === 'session-expired') {
        throw Object.assign(new Error('expired'), { code: 'SESSION_EXPIRED' });
      }
      if (serverMid === 'sm_deleted') {
        throw Object.assign(new Error('missing'), { code: 'NOT_FOUND', remoteNotFound: true });
      }
      return {
        fromName: 'O',
        fromAddr: addr('o'),
        to: [addr('owner')],
        cc: [],
        sentAt: '2026-12-30T02:00:00.000Z',
        headersWhitelist: {},
        bodyHtml: '<p>Full hydrated body</p>',
        bodyText: 'Full hydrated body',
        hasAttachment: true,
        attachments: attachmentsSample,
      };
    },
  };

  seedAccountAndMessages(db, 'acc_pf1');
  const prefetcher = createBodyPrefetcher({
    db,
    getTransport: () => transport,
    getMailConfig: () => ({ webmailUrl: 'https://mail.corp.example' }),
    isIamActive: (accountId) => iamActive && accountId === 'acc_pf1',
    attachmentStore: {
      scheduleRegisterMessageAttachments: (payload) => registeredAttachments.push(payload),
    },
    onEvent: (ev) => events.push(ev),
    startDelayMs: 0,
    maxPerSync: 10,
  });

  try {
    const syncRunner = createSyncRunner({
      db,
      getTransport: () => transport,
      bodyPrefetcher: prefetcher,
    });

    // 1. Sync resolves BEFORE slow readMessage finishes (zero blocking on sync path).
    mode = 'slow';
    const syncRes = await syncRunner.syncAccountMailbox({ accountId: 'acc_pf1' });
    assert.equal(syncRes.started, true);
    assert.equal(readOrder.length, 0, 'sync must not await background readMessage');

    // Allow timer to kick off first readMessage, then release.
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(readOrder.length, 1);
    mode = 'normal';
    releaseSlowRead?.();
    await prefetcher.waitForIdle();

    // Spam & already-hydrated rows were skipped; sm_deleted returned NOT_FOUND; sm_ok hydrated & handed off attachment.
    assert.deepEqual(readOrder, ['sm_deleted', 'sm_ok']);
    assert.equal(registeredAttachments.length, 1);
    assert.equal(registeredAttachments[0].attachments[0].fileName, 'report.xlsx');
    const okRow = db.prepare('SELECT body_text, has_attachment FROM mail_message WHERE server_mid = ?').get('sm_ok');
    assert.equal(okRow.body_text, 'Full hydrated body');
    assert.equal(okRow.has_attachment, 1);

    // 2. Second wave must NOT retry sm_deleted (cached in remoteDeletedByAccount).
    readOrder.length = 0;
    const deletedRow = db.prepare('SELECT message_id FROM mail_message WHERE server_mid = ?').get('sm_deleted');
    const enqCount = prefetcher.scheduleAfterSync({ accountId: 'acc_pf1', messageIds: [deletedRow.message_id] });
    assert.equal(enqCount, 0);
    await prefetcher.waitForIdle();
    assert.equal(readOrder.length, 0);

    // 3. Wave stops immediately on TRANSPORT_UNAVAILABLE and SESSION_EXPIRED.
    db.prepare(
      `INSERT INTO mail_message (
         account_id, message_id, ingest_seq, server_mid, folder_id, thread_id,
         direction, is_read, spam_state, spam_source, spam_rule_version,
         from_name, from_addr, to_json, cc_json, subject, sent_at, received_at,
         snippet, body_text, body_html_sanitized, raw_headers_whitelist_json,
         has_attachment, attachments_json, updated_at
       ) VALUES ('acc_pf1', 'm_stop_1', 101, 'sm_stop_1', '1', NULL, 'inbound', 0, 'clean', 'folder_role', 'v1', 'A', ?, '[]', '[]', 'Stop 1', NULL, '2026-12-30T01:00:00.000Z', 'S1', NULL, NULL, '{}', 0, '[]', '2026-12-30T01:00:00.000Z'),
                ('acc_pf1', 'm_stop_2', 102, 'sm_stop_2', '1', NULL, 'inbound', 0, 'clean', 'folder_role', 'v1', 'B', ?, '[]', '[]', 'Stop 2', NULL, '2026-12-30T00:50:00.000Z', 'S2', NULL, NULL, '{}', 0, '[]', '2026-12-30T00:50:00.000Z')`,
    ).run(addr('a'), addr('b'));

    mode = 'transport-fail';
    readOrder.length = 0;
    prefetcher.scheduleAfterSync({ accountId: 'acc_pf1', messageIds: ['m_stop_1', 'm_stop_2'] });
    await prefetcher.waitForIdle();
    assert.deepEqual(readOrder, ['sm_stop_1']);
    assert.ok(events.some((e) => e.type === 'body.prefetch.stopped' && e.reason === 'TRANSPORT_UNAVAILABLE'));

    mode = 'session-expired';
    readOrder.length = 0;
    prefetcher.scheduleAfterSync({ accountId: 'acc_pf1', messageIds: ['m_stop_1', 'm_stop_2'] });
    await prefetcher.waitForIdle();
    assert.deepEqual(readOrder, ['sm_stop_1']);
    assert.ok(events.some((e) => e.type === 'body.prefetch.stopped' && e.reason === 'SESSION_EXPIRED'));

    // 4. IAM inactive prevents scheduling and drops queued tasks.
    iamActive = false;
    readOrder.length = 0;
    assert.equal(prefetcher.scheduleAfterSync({ accountId: 'acc_pf1', messageIds: ['m_stop_1'] }), 0);
    await prefetcher.waitForIdle();
    assert.equal(readOrder.length, 0);
  } finally {
    prefetcher.dispose();
    closeMailDatabase(db);
  }
});
