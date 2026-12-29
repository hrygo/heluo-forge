/**
 * Single source of truth for inbox unread counts across `/bootstrap`, `/quick-summary`,
 * `/today`, and `/folders` so opening the quick overlay never disagrees with the sidebar badge.
 */

export function queryInboxUnreadStats(db, accountId) {
  const inboxFolders = db.prepare(
    `SELECT f.folder_id AS folderId,
            f.unread_count AS unreadCount,
            f.sync_cursor AS syncCursor,
            (SELECT COUNT(*) FROM mail_message m
             WHERE m.account_id = f.account_id AND m.folder_id = f.folder_id
               AND m.spam_state = 'clean' AND m.direction = 'inbound' AND m.is_read = 0) AS localUnread
     FROM mail_folder f
     WHERE f.account_id = ? AND f.role = 'inbox'`,
  ).all(accountId);

  const orphanUnreadRow = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_message m
     LEFT JOIN mail_folder f ON f.account_id = m.account_id AND f.folder_id = m.folder_id
     WHERE m.account_id = ?
       AND m.spam_state = 'clean'
       AND m.direction = 'inbound'
       AND m.is_read = 0
       AND f.folder_id IS NULL`,
  ).get(accountId);

  const cachedCleanRow = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_message
     WHERE account_id = ?
       AND spam_state = 'clean'
       AND direction = 'inbound'
       AND is_read = 0`,
  ).get(accountId);

  const orphanUnread = Number(orphanUnreadRow?.count ?? 0);
  const cachedCleanUnread = Number(cachedCleanRow?.count ?? 0);
  const hasInboxFolder = inboxFolders.length > 0;
  let knownCount = 0;
  let coalescedUnread = orphanUnread;
  let cachedInboxUnread = orphanUnread;
  let inboxHasMore = false;

  for (const folder of inboxFolders) {
    const local = Number(folder?.localUnread ?? 0);
    cachedInboxUnread += local;
    if (folder?.syncCursor && String(folder.syncCursor) !== '') inboxHasMore = true;
    if (folder?.unreadCount !== null && folder?.unreadCount !== undefined) {
      knownCount += 1;
      coalescedUnread += Number(folder.unreadCount);
    } else {
      coalescedUnread += local;
    }
  }

  const allServerKnown = hasInboxFolder && knownCount === inboxFolders.length;

  return {
    hasInboxFolder,
    inboxUnread: hasInboxFolder ? coalescedUnread : cachedInboxUnread,
    cachedInboxUnread,
    cachedCleanUnread,
    inboxHasMore,
    source: allServerKnown ? 'folder' : (knownCount > 0 ? 'mixed' : 'local'),
  };
}

/**
 * Authoritative inbox unread count for `/bootstrap` and sidebar badges.
 * Returns `null` when no inbox folder metadata exists yet (pre-sync state).
 */
export function queryAuthoritativeInboxUnreadCount(db, accountId) {
  const stats = queryInboxUnreadStats(db, accountId);
  if (!stats.hasInboxFolder) return null;
  return stats.inboxUnread;
}
