/**
 * Single authoritative spam classifier (`SpamAuthority`).
 *
 * Strictly uses server folder role and/or explicit server classifier signals.
 * Zero local Bayes, zero heuristic keyword scoring (`040H §2`).
 */

export const SPAM_RULE_VERSION = 'v1';

const CLEAN_FOLDER_ROLES = new Set(['inbox', 'sent', 'archive', 'other']);

/**
 * Determine authoritative `spam_state` (`clean` | `spam` | `unknown`).
 *
 * @param {{
 *   folderRole?: string | null,
 *   serverSpamState?: 'clean' | 'spam' | 'unknown' | null,
 *   supportsFolderRole?: boolean,
 * }} input
 * @returns {{
 *   spamState: 'clean' | 'spam' | 'unknown',
 *   spamSource: 'folder_role' | 'server_classifier' | 'none',
 *   spamRuleVersion: string,
 * }}
 */
export function classifySpamState({ folderRole = 'unknown', serverSpamState = null, supportsFolderRole = false } = {}) {
  if (serverSpamState === 'spam') {
    return {
      spamState: 'spam',
      spamSource: 'server_classifier',
      spamRuleVersion: SPAM_RULE_VERSION,
    };
  }
  if (folderRole === 'spam') {
    return {
      spamState: 'spam',
      spamSource: 'folder_role',
      spamRuleVersion: SPAM_RULE_VERSION,
    };
  }
  if (supportsFolderRole && CLEAN_FOLDER_ROLES.has(folderRole)) {
    return {
      spamState: 'clean',
      spamSource: 'folder_role',
      spamRuleVersion: SPAM_RULE_VERSION,
    };
  }
  if (serverSpamState === 'clean') {
    return {
      spamState: 'clean',
      spamSource: 'server_classifier',
      spamRuleVersion: SPAM_RULE_VERSION,
    };
  }
  return {
    spamState: 'unknown',
    spamSource: 'none',
    spamRuleVersion: SPAM_RULE_VERSION,
  };
}
