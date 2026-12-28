/**
 * Deterministic 14-level recipient ranking engine (`ContactsRankingEngine`).
 *
 * Implements `CORP-DSH-DESIGN-040H §5.3` & `§7.3`:
 * - Scans ONLY `spam_state = 'clean'` messages + local outbound drafts/jobs (for Bcc).
 * - Uses `pinyin-pro` (bundled in `lib/vendor-pinyin.js`) for ASCII/pinyin matching & highlight ranges.
 * - 30-day half-life history score, co-occurrence score, 5-level org affinity, 14-level tie-breaker.
 * - Computes ambiguity across FULL candidate set BEFORE truncating to `limit = 1..20`.
 * - 60s in-memory fingerprint cache invalidated by table counts/max updated_at and cleared on IAM logout.
 */
import { pinyin } from '../../lib/vendor-pinyin.js';

const CACHE_TTL_MS = 60_000;
const FULL_SCAN_THRESHOLD = 20_000;
const FALLBACK_SCAN_LIMIT = 5_000;
const HALF_LIFE_DAYS = 30;
const MISSING_DATE_DECAY = 0.15;
const ACTIVE_THRESHOLD = 0.5;
const MS_PER_DAY = 86_400_000;

const ROLE_WEIGHT = Object.freeze({ to: 1.0, cc: 0.45, bcc: 0.3 });

const cacheByAccount = new Map();

export function clearContactsCache(accountId) {
  cacheByAccount.delete(accountId);
}

export function clearAllContactsCaches() {
  cacheByAccount.clear();
}

function splitDept(dept) {
  return String(dept ?? '')
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
}

function computeOrgAffinity(selfParts, candParts) {
  if (candParts.length === 0) {
    return { orgRelation: 'none', orgLcp: 0, hasOrg: 0, orgDistance: Number.MAX_SAFE_INTEGER };
  }
  if (selfParts.length === 0) {
    return { orgRelation: 'none', orgLcp: 0, hasOrg: 1, orgDistance: candParts.length };
  }
  let lcp = 0;
  const minLen = Math.min(selfParts.length, candParts.length);
  while (lcp < minLen && selfParts[lcp] === candParts[lcp]) lcp += 1;
  const orgDistance = (selfParts.length - lcp) + (candParts.length - lcp);
  let orgRelation = 'none';
  if (lcp === selfParts.length && lcp === candParts.length) orgRelation = 'same_dept';
  else if (lcp === selfParts.length && candParts.length > selfParts.length) orgRelation = 'child_dept';
  else if (lcp === candParts.length && selfParts.length > candParts.length) orgRelation = 'parent_dept';
  else if (lcp > 0 && selfParts.length - lcp === 1 && candParts.length - lcp === 1) orgRelation = 'sibling_dept';
  return { orgRelation, orgLcp: lcp, hasOrg: 1, orgDistance };
}

function safeJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function extractAddr(entry) {
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    const lt = trimmed.lastIndexOf('<');
    const gt = trimmed.lastIndexOf('>');
    if (lt >= 0 && gt > lt) return trimmed.slice(lt + 1, gt).trim().toLowerCase();
    return trimmed.toLowerCase();
  }
  if (entry && typeof entry === 'object' && typeof entry.email === 'string') return entry.email.trim().toLowerCase();
  if (entry && typeof entry === 'object' && typeof entry.address === 'string') return entry.address.trim().toLowerCase();
  return '';
}

function extractName(entry) {
  if (typeof entry === 'string') {
    const trimmed = entry.trim();
    const lt = trimmed.lastIndexOf('<');
    const gt = trimmed.lastIndexOf('>');
    if (lt > 0 && gt > lt) {
      return trimmed.slice(0, lt).trim().replace(/^["']|["']$/gu, '').trim();
    }
    return '';
  }
  if (entry && typeof entry === 'object' && typeof entry.name === 'string') return entry.name.trim();
  return '';
}

function computeDecay(isoDate, nowMs) {
  if (!isoDate) return MISSING_DATE_DECAY;
  const parsed = Date.parse(isoDate);
  if (!Number.isFinite(parsed)) return MISSING_DATE_DECAY;
  const ageDays = Math.max(0, (nowMs - parsed) / MS_PER_DAY);
  return 0.5 ** (ageDays / HALF_LIFE_DAYS);
}

function buildPinyinIndex(name) {
  if (!name) return { full: '', initials: '', charSpans: [] };
  const chars = [...name];
  const charSpans = [];
  let full = '';
  let initials = '';
  let offset = 0;
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    const py = /[\u4e00-\u9fff]/u.test(ch)
      ? String(pinyin(ch, { toneType: 'none', type: 'string' })).replace(/\s+/gu, '').toLowerCase()
      : ch.toLowerCase();
    const start = full.length;
    full += py;
    initials += py[0] ?? '';
    charSpans.push({ start, end: full.length, charStart: offset, charEnd: offset + ch.length });
    offset += ch.length;
  }
  return { full, initials, charSpans };
}

function findSubstringRanges(text, needle) {
  if (!text || !needle) return [];
  const lower = text.toLowerCase();
  const idx = lower.indexOf(needle);
  if (idx < 0) return [];
  return [[idx, idx + needle.length]];
}

function computePinyinHighlight(nameIndex, query) {
  const idx = nameIndex.full.indexOf(query);
  if (idx >= 0) {
    const end = idx + query.length;
    const matching = nameIndex.charSpans.filter((s) => s.end > idx && s.start < end);
    if (matching.length > 0) {
      return [[matching[0].charStart, matching[matching.length - 1].charEnd]];
    }
  }
  const initIdx = nameIndex.initials.indexOf(query);
  if (initIdx >= 0) {
    const startSpan = nameIndex.charSpans[initIdx];
    const endSpan = nameIndex.charSpans[initIdx + query.length - 1];
    if (startSpan && endSpan) return [[startSpan.charStart, endSpan.charEnd]];
  }
  return [];
}

function computeFingerprint(db, accountId) {
  const tables = [
    db.prepare("SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m FROM mail_message WHERE account_id = ?").get(accountId),
    db.prepare("SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m FROM mail_oab_contact WHERE account_id = ?").get(accountId),
    db.prepare("SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m FROM mail_contact_binding WHERE account_id = ?").get(accountId),
    db.prepare("SELECT COUNT(*) AS c, COALESCE(MAX(updated_at), '') AS m FROM mail_send_job WHERE account_id = ?").get(accountId),
  ];
  return tables.map((r) => `${r.c}:${r.m}`).join('|');
}

function buildSelfEmailSet(selfEmail, selfEmails) {
  const out = new Set();
  const primary = String(selfEmail ?? '').trim().toLowerCase();
  if (primary) out.add(primary);
  if (Array.isArray(selfEmails)) {
    for (const item of selfEmails) {
      const norm = String(item ?? '').trim().toLowerCase();
      if (norm) out.add(norm);
    }
  }
  return out;
}

function loadAccountIndex(db, accountId, selfEmail, selfEmails, nowMs) {
  const selfSet = buildSelfEmailSet(selfEmail, selfEmails);
  const selfKey = [...selfSet].sort().join(',');
  const fingerprint = `${computeFingerprint(db, accountId)}|self:${selfKey}`;
  const cached = cacheByAccount.get(accountId);
  if (cached && cached.fingerprint === fingerprint && nowMs - cached.createdAt < CACHE_TTL_MS) {
    return cached.data;
  }

  const candidates = new Map();
  const ensure = (email) => {
    const norm = String(email ?? '').trim().toLowerCase();
    if (!norm || !norm.includes('@') || selfSet.has(norm)) return null;
    let rec = candidates.get(norm);
    if (!rec) {
      rec = {
        email: norm,
        name: '',
        duty: '',
        dept: '',
        orgOrder: 0,
        hasExplicitOrgOrder: false,
        boundNames: new Set(),
        historyScore: 0,
        cooccurrence: new Map(), // peerEmail -> score
      };
      candidates.set(norm, rec);
    }
    return rec;
  };

  // 1. Minimized OAB directory
  const oabRows = db.prepare(
    'SELECT email, name, duty, dept, org_order FROM mail_oab_contact WHERE account_id = ?',
  ).all(accountId);
  let selfDept = '';
  for (const row of oabRows) {
    const email = String(row.email ?? '').trim().toLowerCase();
    if (selfSet.has(email)) {
      if (!selfDept && row.dept) selfDept = String(row.dept);
      continue;
    }
    const rec = ensure(email);
    if (!rec) continue;
    if (row.name) rec.name = row.name;
    if (row.duty) rec.duty = row.duty;
    if (row.dept) rec.dept = row.dept;
    if (Number.isSafeInteger(row.org_order) && row.org_order !== 0) {
      rec.orgOrder = row.org_order;
      rec.hasExplicitOrgOrder = true;
    }
  }

  // 2. Explicit bindings
  const bindingRows = db.prepare(
    'SELECT normalized_name, display_name, email FROM mail_contact_binding WHERE account_id = ?',
  ).all(accountId);
  for (const row of bindingRows) {
    const rec = ensure(row.email);
    if (!rec) continue;
    if (!rec.name && row.display_name) rec.name = row.display_name;
    rec.boundNames.add(String(row.normalized_name ?? '').toLowerCase());
  }

  // 3. Messages (STRICTLY spam_state = 'clean')
  const msgCountRow = db.prepare(
    "SELECT COUNT(*) AS c FROM mail_message WHERE account_id = ? AND spam_state = 'clean'",
  ).get(accountId);
  const useLimited = Number(msgCountRow?.c ?? 0) > FULL_SCAN_THRESHOLD;
  const msgSql = useLimited
    ? `SELECT direction, from_name, from_addr, to_json, cc_json, sent_at, received_at
       FROM mail_message
       WHERE account_id = ? AND spam_state = 'clean'
       ORDER BY received_at DESC
       LIMIT ${FALLBACK_SCAN_LIMIT}`
    : `SELECT direction, from_name, from_addr, to_json, cc_json, sent_at, received_at
       FROM mail_message
       WHERE account_id = ? AND spam_state = 'clean'`;
  const msgRows = db.prepare(msgSql).all(accountId);

  const addOutboundInteraction = (toList, ccList, bccList, isoDate) => {
    const decay = computeDecay(isoDate, nowMs);
    const recipients = [];
    for (const addr of toList) {
      const email = extractAddr(addr);
      if (email && !selfSet.has(email)) recipients.push({ email, name: extractName(addr), weight: ROLE_WEIGHT.to, coEligible: true });
    }
    for (const addr of ccList) {
      const email = extractAddr(addr);
      if (email && !selfSet.has(email)) recipients.push({ email, name: extractName(addr), weight: ROLE_WEIGHT.cc, coEligible: true });
    }
    for (const addr of bccList) {
      const email = extractAddr(addr);
      if (email && !selfSet.has(email)) recipients.push({ email, name: extractName(addr), weight: ROLE_WEIGHT.bcc, coEligible: false });
    }
    if (recipients.length === 0) return;

    const groupDecay = 1 / Math.sqrt(recipients.length);
    for (const item of recipients) {
      const rec = ensure(item.email);
      if (!rec) continue;
      if (!rec.name && item.name) rec.name = item.name;
      rec.historyScore += item.weight * groupDecay * decay;
    }

    const coList = recipients.filter((r) => r.coEligible);
    if (coList.length >= 2 && coList.length <= 20) {
      const denom = coList.length - 1;
      for (let i = 0; i < coList.length; i += 1) {
        const a = ensure(coList[i].email);
        if (!a) continue;
        for (let j = 0; j < coList.length; j += 1) {
          if (i === j) continue;
          const bEmail = coList[j].email;
          const delta = Math.sqrt(coList[i].weight * coList[j].weight) * (1 / denom) * decay;
          a.cooccurrence.set(bEmail, (a.cooccurrence.get(bEmail) ?? 0) + delta);
        }
      }
    }
  };

  for (const row of msgRows) {
    const toList = safeJsonArray(row.to_json);
    const ccList = safeJsonArray(row.cc_json);
    if (row.direction === 'outbound') {
      addOutboundInteraction(toList, ccList, [], row.sent_at || row.received_at);
    } else {
      const fromEmail = extractAddr(row.from_addr);
      const rec = ensure(fromEmail);
      if (rec && !rec.name && row.from_name) rec.name = row.from_name;
    }
  }

  // 4. Local outbound send jobs (covers Bcc recipients!)
  const jobRows = db.prepare(
    `SELECT d.to_json, d.cc_json, d.bcc_json, COALESCE(j.sent_at, j.created_at) AS event_at
     FROM mail_send_job j
     INNER JOIN mail_draft d ON d.account_id = j.account_id AND d.draft_id = j.draft_id
     WHERE j.account_id = ? AND j.state IN ('sent', 'sent_unknown')`,
  ).all(accountId);
  for (const row of jobRows) {
    addOutboundInteraction(
      safeJsonArray(row.to_json),
      safeJsonArray(row.cc_json),
      safeJsonArray(row.bcc_json),
      row.event_at,
    );
  }

  const selfParts = splitDept(selfDept);
  const items = [];
  for (const rec of candidates.values()) {
    const candParts = splitDept(rec.dept);
    const org = computeOrgAffinity(selfParts, candParts);
    items.push({
      ...rec,
      ...org,
      pinyinIndex: buildPinyinIndex(rec.name),
    });
  }

  const data = { selfDept, items };
  cacheByAccount.set(accountId, { fingerprint, createdAt: nowMs, data });
  return data;
}

function compareTextUtf16(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareCandidates(a, b) {
  // 1. matchScore DESC
  if (a.matchScore !== b.matchScore) return b.matchScore - a.matchScore;
  // 2. boundMatch DESC
  if (a.boundMatch !== b.boundMatch) return b.boundMatch - a.boundMatch;
  // 3. cooccurrenceActive DESC
  if (a.cooccurrenceActive !== b.cooccurrenceActive) return b.cooccurrenceActive - a.cooccurrenceActive;
  // 4. activeCooccurrenceScore DESC
  if (a.activeCooccurrenceScore !== b.activeCooccurrenceScore) return b.activeCooccurrenceScore - a.activeCooccurrenceScore;
  // 5. historyActive DESC
  if (a.historyActive !== b.historyActive) return b.historyActive - a.historyActive;
  // 6. activeHistoryScore DESC
  if (a.activeHistoryScore !== b.activeHistoryScore) return b.activeHistoryScore - a.activeHistoryScore;
  // 7. orgLcp DESC
  if (a.orgLcp !== b.orgLcp) return b.orgLcp - a.orgLcp;
  // 8. hasOrg DESC
  if (a.hasOrg !== b.hasOrg) return b.hasOrg - a.hasOrg;
  // 9. orgDistance ASC
  if (a.orgDistance !== b.orgDistance) return a.orgDistance - b.orgDistance;
  // 10. orgOrder ASC (explicit numeric order strictly partitioned ahead of implicit, then dept UTF-16)
  if (a.hasExplicitOrgOrder !== b.hasExplicitOrgOrder) {
    return a.hasExplicitOrgOrder ? -1 : 1;
  }
  if (a.hasExplicitOrgOrder && a.orgOrder !== b.orgOrder) {
    return a.orgOrder - b.orgOrder;
  }
  const deptCmp = compareTextUtf16(a.dept, b.dept);
  if (deptCmp !== 0) return deptCmp;
  if (a.orgOrder !== b.orgOrder) return a.orgOrder - b.orgOrder;
  // 11. cooccurrenceScore DESC
  if (a.cooccurrenceScore !== b.cooccurrenceScore) return b.cooccurrenceScore - a.cooccurrenceScore;
  // 12. historyScore DESC
  if (a.historyScore !== b.historyScore) return b.historyScore - a.historyScore;
  // 13. name.length ASC
  if (a.name.length !== b.name.length) return a.name.length - b.name.length;
  // 14. order ASC (normalized email ASCII lexicographical ascending)
  return compareTextUtf16(a.email, b.email);
}

/**
 * Compute ranked recipient suggestions for `GET /mail/v1/contacts/suggest`.
 */
export function suggestRecipients(db, {
  accountId,
  selfEmail,
  selfEmails = null,
  query = '',
  limit = 20,
  context = [],
  nowMs = Date.now(),
}) {
  const safeLimit = Math.max(1, Math.min(20, Number.isSafeInteger(Number(limit)) ? Number(limit) : 20));
  const rawQuery = String(query ?? '').normalize('NFKC').trim();
  const q = rawQuery.toLowerCase();
  const hasAscii = /[a-z]/u.test(q);
  const contextEmails = [...new Set(
    (Array.isArray(context) ? context : [])
      .slice(0, 20)
      .map((e) => String(e ?? '').trim().toLowerCase())
      .filter((e) => e.includes('@')),
  )];
  const contextSet = new Set(contextEmails);

  const { selfDept, items } = loadAccountIndex(db, accountId, selfEmail, selfEmails, nowMs);

  const matched = [];
  for (const item of items) {
    if (contextSet.has(item.email)) continue;

    let matchScore = 0;
    let nameRanges = [];
    let emailRanges = [];
    const nameLower = item.name.toLowerCase();
    const localPart = item.email.split('@')[0] ?? '';

    if (q !== '') {
      if (nameLower === q) {
        matchScore = 100;
        nameRanges = [[0, item.name.length]];
      } else if (nameLower && nameLower.startsWith(q)) {
        matchScore = 95;
        nameRanges = [[0, rawQuery.length]];
      } else if (nameLower && nameLower.includes(q)) {
        matchScore = 85;
        nameRanges = findSubstringRanges(item.name, q);
      }

      if (hasAscii && matchScore < 92) {
        if (item.pinyinIndex.full === q) {
          matchScore = 92;
          nameRanges = item.name ? [[0, item.name.length]] : [];
        } else if (item.pinyinIndex.initials === q && q.length >= 2) {
          matchScore = 92;
          nameRanges = computePinyinHighlight(item.pinyinIndex, q);
        } else if (item.pinyinIndex.full.startsWith(q) || (item.pinyinIndex.initials.startsWith(q) && q.length >= 1)) {
          if (82 > matchScore) {
            matchScore = 82;
            nameRanges = computePinyinHighlight(item.pinyinIndex, q);
          }
        } else if (item.pinyinIndex.full.includes(q) || item.pinyinIndex.initials.includes(q)) {
          if (72 > matchScore) {
            matchScore = 72;
            nameRanges = computePinyinHighlight(item.pinyinIndex, q);
          }
        }
      }

      if (localPart === q) {
        if (78 > matchScore) matchScore = 78;
        emailRanges = [[0, localPart.length]];
      } else if (localPart.startsWith(q)) {
        if (68 > matchScore) matchScore = 68;
        emailRanges = [[0, rawQuery.length]];
      } else if (item.email.includes(q)) {
        if (50 > matchScore) matchScore = 50;
        emailRanges = findSubstringRanges(item.email, q);
      }

      if (matchScore === 0) {
        if (item.duty.toLowerCase().includes(q) || item.dept.toLowerCase().includes(q)) {
          matchScore = 40;
        }
      }

      // Check explicit bound name match even if display name differs.
      const boundMatch = item.boundNames.has(q) ? 1 : 0;
      if (matchScore === 0 && boundMatch === 0) continue;

      let coScore = 0;
      for (const ctxEmail of contextEmails) {
        coScore += item.cooccurrence.get(ctxEmail) ?? 0;
      }
      const coActive = coScore >= ACTIVE_THRESHOLD ? 1 : 0;
      const histActive = item.historyScore >= ACTIVE_THRESHOLD ? 1 : 0;

      matched.push({
        email: item.email,
        name: item.name,
        dept: item.dept,
        duty: item.duty,
        orgRelation: item.orgRelation,
        orgLcp: item.orgLcp,
        hasOrg: item.hasOrg,
        orgDistance: item.orgDistance,
        orgOrder: item.orgOrder,
        hasExplicitOrgOrder: item.hasExplicitOrgOrder,
        matchScore,
        boundMatch,
        hasAnyBinding: item.boundNames.size > 0,
        cooccurrenceActive: coActive,
        activeCooccurrenceScore: coActive ? coScore : 0,
        cooccurrenceScore: coScore,
        historyActive: histActive,
        activeHistoryScore: histActive ? item.historyScore : 0,
        historyScore: item.historyScore,
        highlightRanges: { name: nameRanges, email: emailRanges },
      });
    } else {
      // Zero-input recommendation: prioritize co-occurrence and history.
      let coScore = 0;
      for (const ctxEmail of contextEmails) {
        coScore += item.cooccurrence.get(ctxEmail) ?? 0;
      }
      const coActive = coScore >= ACTIVE_THRESHOLD ? 1 : 0;
      const histActive = item.historyScore >= ACTIVE_THRESHOLD ? 1 : 0;
      if (coScore === 0 && item.historyScore === 0 && item.boundNames.size === 0 && item.orgLcp === 0) continue;
      matched.push({
        email: item.email,
        name: item.name,
        dept: item.dept,
        duty: item.duty,
        orgRelation: item.orgRelation,
        orgLcp: item.orgLcp,
        hasOrg: item.hasOrg,
        orgDistance: item.orgDistance,
        orgOrder: item.orgOrder,
        hasExplicitOrgOrder: item.hasExplicitOrgOrder,
        matchScore: 0,
        boundMatch: 0,
        hasAnyBinding: item.boundNames.size > 0,
        cooccurrenceActive: coActive,
        activeCooccurrenceScore: coActive ? coScore : 0,
        cooccurrenceScore: coScore,
        historyActive: histActive,
        activeHistoryScore: histActive ? item.historyScore : 0,
        historyScore: item.historyScore,
        highlightRanges: { name: [], email: [] },
      });
    }
  }

  // Sort deterministically across the FULL matched set.
  matched.sort(compareCandidates);

  // Ambiguity detection across the FULL matched set BEFORE truncating to `limit`.
  const nameCounts = new Map();
  for (const row of matched) {
    if (!row.name) continue;
    const key = row.name.normalize('NFKC').trim().toLowerCase();
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }

  const total = matched.length;
  const frequentEmails = matched.filter((r) => r.historyActive === 1).map((r) => r.email);
  const boundEmails = matched.filter((r) => r.hasAnyBinding).map((r) => r.email);
  const cooccurringEmails = matched.filter((r) => r.cooccurrenceActive === 1).map((r) => r.email);

  const candidates = matched.slice(0, safeLimit).map((row) => {
    const key = row.name ? row.name.normalize('NFKC').trim().toLowerCase() : '';
    const ambiguousName = key !== '' && (nameCounts.get(key) ?? 0) > 1;
    const disambiguationParts = [];
    if (ambiguousName) {
      if (row.dept) disambiguationParts.push(row.dept.split('/').slice(-2).join('/'));
      if (row.duty) disambiguationParts.push(row.duty);
      if (disambiguationParts.length === 0) disambiguationParts.push(row.email);
    }
    const badges = [];
    if (row.boundMatch === 1 || row.hasAnyBinding) badges.push('bound');
    if (row.cooccurrenceActive === 1) badges.push('cooccurring');
    if (row.historyActive === 1) badges.push('frequent');

    return {
      email: row.email,
      name: row.name,
      dept: row.dept,
      duty: row.duty,
      orgRelation: row.orgRelation,
      badges,
      ambiguousName,
      disambiguationLabel: ambiguousName ? disambiguationParts.join(' · ') : null,
      highlightRanges: row.highlightRanges,
    };
  });

  return {
    candidates,
    total,
    selfDept,
    frequentEmails,
    boundEmails,
    cooccurringEmails,
  };
}
