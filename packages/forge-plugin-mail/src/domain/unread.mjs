/**
 * Single source of truth for inbox unread counts across `/bootstrap`, `/quick-summary`,
 * `/today`, and `/folders` so opening the quick overlay never disagrees with the sidebar badge.
 */

export function queryInboxUnreadStats(db, accountId) {
  const folderRow = db.prepare(
    `SELECT COUNT(*) AS folderCount,
            COUNT(unread_count) AS knownCount,
            COALESCE(SUM(unread_count), 0) AS totalUnread,
            SUM(CASE WHEN sync_cursor IS NOT NULL AND sync_cursor != '' THEN 1 ELSE 0 END) AS hasMoreCount
     FROM mail_folder
     WHERE account_id = ? AND role = 'inbox'`,
  ).get(accountId);

  const cachedInboxRow = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_message m
     LEFT JOIN mail_folder f ON f.account_id = m.account_id AND f.folder_id = m.folder_id
     WHERE m.account_id = ?
       AND m.spam_state = 'clean'
       AND m.direction = 'inbound'
       AND m.is_read = 0
       AND (f.role = 'inbox' OR f.folder_id IS NULL)`,
  ).get(accountId);

  const cachedCleanRow = db.prepare(
    `SELECT COUNT(*) AS count
     FROM mail_message
     WHERE account_id = ?
       AND spam_state = 'clean'
       AND direction = 'inbound'
       AND is_read = 0`,
  ).get(accountId);

  const hasInboxFolder = Number(folderRow?.folderCount ?? 0) > 0;
  const hasServerUnread = Number(folderRow?.knownCount ?? 0) > 0;
  const cachedInboxUnread = Number(cachedInboxRow?.count ?? 0);
  const cachedCleanUnread = Number(cachedCleanRow?.count ?? 0);
  const inboxUnread = hasServerUnread ? Number(folderRow?.totalUnread ?? 0) : cachedInboxUnread;

  return {
    hasInboxFolder,
    inboxUnread,
    cachedInboxUnread,
    cachedCleanUnread,
    inboxHasMore: Number(folderRow?.hasMoreCount ?? 0) > 0,
    source: hasServerUnread ? 'folder' : 'local',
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
