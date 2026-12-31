/**
 * Shared browser storage hygiene helpers for multi-account isolation and
 * explicit disconnect / IAM denial wipes.
 */
const SCOPED_PREFIXES = [
  'fmail_search_saved_presets:',
  'fmail_draft_backup:',
  'fmail_active_tab:',
  'fmail_pending_track_receipts:',
] as const;

const LEGACY_UNSCOPED_KEYS = [
  'fmail_search_saved_presets',
  'fmail_global_search_recent',
] as const;

function collectMatchingKeys(storage: Storage, predicate: (key: string) => boolean): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key && predicate(key)) keys.push(key);
  }
  return keys;
}

function purgeStorage(storage: Storage | undefined, accountId?: string | null): void {
  if (!storage) return;
  try {
    const acct = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : null;
    const keys = collectMatchingKeys(storage, (key) => {
      if (!acct) return key.startsWith('fmail_');
      if ((LEGACY_UNSCOPED_KEYS as readonly string[]).includes(key)) return true;
      if (key.startsWith('fmail_draft_backup:') && !key.startsWith(`fmail_draft_backup:${acct}:`)) {
        // Legacy unscoped draft backups have only one colon (`fmail_draft_backup:<draftId>`).
        return key.indexOf(':', 'fmail_draft_backup:'.length) < 0;
      }
      return SCOPED_PREFIXES.some((prefix) => key === `${prefix}${acct}` || key.startsWith(`${prefix}${acct}:`));
    });
    for (const key of keys) {
      storage.removeItem(key);
    }
  } catch {
    // Ignore restricted browser storage environments.
  }
}

export function purgeMailBrowserStorage(accountId?: string | null): void {
  if (typeof localStorage !== 'undefined') purgeStorage(localStorage, accountId);
  if (typeof sessionStorage !== 'undefined') purgeStorage(sessionStorage, accountId);
}

export function buildDraftBackupKey(accountId: string | null | undefined, draftId: string): string {
  const acct = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : 'anon';
  return `fmail_draft_backup:${acct}:${draftId}`;
}

export function buildSavedPresetsKey(accountId: string | null | undefined): string {
  const acct = typeof accountId === 'string' && accountId.trim() ? accountId.trim() : '';
  return acct ? `fmail_search_saved_presets:${acct}` : '';
}
