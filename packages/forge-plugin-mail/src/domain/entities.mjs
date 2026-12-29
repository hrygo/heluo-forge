/**
 * `CORP-DSH-DESIGN-040E` safe entity extraction, local sender-domain scope hint,
 * and fail-soft read-only peer lookup adapters (`devopsWorkbench`, `giteeAdapter`).
 *
 * Security invariants:
 *   1. Strictly `spam_state === 'clean'` only; non-clean messages return zero entities.
 *   2. Explicit ASCII whitelist ONLY (`REQ-YYYY-NNN[NNN]` and `ns/repo#N`).
 *   3. Zero prefetch during render; peer queries run only on explicit user click.
 *   4. Never leaks `localPath` / filesystem paths / tokens; missing fields are labeled '未提供'.
 */

const MAX_ENTITY_SCAN_CHARS = 32_768;
const MAX_ENTITY_HITS = 12;
const DOP_REQ_RE = /\b(REQ-\d{4}-\d{3,6})\b/gu;
const GITEE_REF_RE = /(?<![A-Za-z0-9_./-])([A-Za-z0-9_.-]{1,64}\/[A-Za-z0-9_.-]{1,80})#(\d{1,7})\b/gu;
const SINGLE_REQ_RE = /^REQ-\d{4}-\d{3,6}$/u;
const SINGLE_REPO_RE = /^[A-Za-z0-9_.-]{1,64}\/[A-Za-z0-9_.-]{1,80}$/u;

export function extractSafeEntities(plainText, { spamState = 'clean' } = {}) {
  if (spamState !== 'clean') return { entities: [], truncated: false };
  const raw = String(plainText ?? '');
  let truncated = raw.length > MAX_ENTITY_SCAN_CHARS;
  const slice = raw.slice(0, MAX_ENTITY_SCAN_CHARS);
  const entities = [];
  const seen = new Set();

  for (const m of slice.matchAll(DOP_REQ_RE)) {
    const reqId = m[1];
    const key = `dop_req:${reqId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (entities.length >= MAX_ENTITY_HITS) {
      truncated = true;
      break;
    }
    entities.push({ kind: 'dop_req', value: reqId, label: reqId });
  }

  if (entities.length < MAX_ENTITY_HITS) {
    for (const m of slice.matchAll(GITEE_REF_RE)) {
      const repo = m[1];
      const num = Number(m[2]);
      if (!Number.isSafeInteger(num) || num < 1) continue;
      const value = `${repo}#${num}`;
      const key = `gitee_ref:${value}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (entities.length >= MAX_ENTITY_HITS) {
        truncated = true;
        break;
      }
      entities.push({ kind: 'gitee_ref', value, label: value, repo, number: num });
    }
  }

  return { entities, truncated };
}

function extractSenderDomain(fromAddr) {
  const raw = String(fromAddr ?? '').trim().toLowerCase();
  const lt = raw.lastIndexOf('<');
  const gt = raw.lastIndexOf('>');
  const addr = lt >= 0 && gt > lt ? raw.slice(lt + 1, gt).trim() : raw;
  const at = addr.lastIndexOf('@');
  if (at < 0) return '';
  return addr.slice(at + 1).trim();
}

/**
 * Single source of truth for effective internal email domains across
 * bootstrap, Compose pre-send warnings, entity shelf, and AI context tools.
 */
export function resolveInternalDomains({
  mailConfig = null,
  accountEmail = '',
  settingsInternalDomains = [],
} = {}) {
  const configuredDomain = String(mailConfig?.emailDomain ?? '').trim().toLowerCase().replace(/^\./u, '');
  const cleanEmail = String(accountEmail ?? '').trim().toLowerCase();
  const accountDomain = cleanEmail.includes('@') ? cleanEmail.slice(cleanEmail.lastIndexOf('@') + 1).trim().replace(/^\./u, '') : '';
  const extra = Array.isArray(settingsInternalDomains)
    ? settingsInternalDomains.map((d) => String(d ?? '').trim().toLowerCase().replace(/^\./u, '')).filter(Boolean)
    : [];
  return [...new Set([
    ...(configuredDomain ? [configuredDomain] : []),
    ...(accountDomain ? [accountDomain] : []),
    ...extra,
  ])];
}

/**
 * Local domain-list hint only — explicitly NOT DMARC / identity verification.
 */
export function classifySenderDomain(fromAddr, internalDomains = []) {
  const domain = extractSenderDomain(fromAddr);
  const normalizedList = Array.isArray(internalDomains)
    ? internalDomains.map((d) => String(d ?? '').trim().toLowerCase().replace(/^\./u, '')).filter(Boolean)
    : [];
  if (!domain || normalizedList.length === 0) {
    return { scope: 'unconfigured', domain, label: '' };
  }
  const matched = normalizedList.some((suffix) => domain === suffix || domain.endsWith(`.${suffix}`));
  if (matched) {
    return { scope: 'internal', domain, label: '企业内部' };
  }
  return { scope: 'external', domain, label: '外部邮件' };
}

export async function lookupDopRequirement(devopsWorkbench, reqId) {
  if (!devopsWorkbench || typeof devopsWorkbench.getRequirements !== 'function') {
    return { found: false, available: false, reqId, title: '未提供', status: '未提供', owner: '未提供', partialErrors: ['DOP 工作台服务未就绪'] };
  }
  if (!SINGLE_REQ_RE.test(String(reqId ?? ''))) {
    return { found: false, available: true, reqId: String(reqId ?? ''), title: '未提供', status: '未提供', owner: '未提供', partialErrors: ['无效需求编号'] };
  }
  try {
    const res = await devopsWorkbench.getRequirements({
      view: 'managedByMe',
      search: reqId,
      pageNum: 1,
      pageSize: 20,
    });
    const list = Array.isArray(res?.items)
      ? res.items
      : (Array.isArray(res?.records) ? res.records : (Array.isArray(res?.data) ? res.data : []));
    const match = list.find((item) =>
      String(item?.requirementNo ?? item?.requirementId ?? item?.code ?? '') === reqId,
    );
    const partialErrors = Array.isArray(res?.partialErrors)
      ? res.partialErrors.map((e) => String(e?.message ?? e)).filter(Boolean)
      : [];
    if (!match) {
      return { found: false, available: true, reqId, title: '未提供', status: '未提供', owner: '未提供', partialErrors, source: 'devopsWorkbench' };
    }
    let title = match.title ?? match.requirementName ?? match.name ?? '未提供';
    let status = match.status ?? match.state ?? match.statusName ?? '未提供';
    let owner = match.owner ?? match.ownerName ?? match.assignee ?? '未提供';
    if (typeof devopsWorkbench.readRequirementDetail === 'function' && match.requirementId) {
      try {
        const detail = await devopsWorkbench.readRequirementDetail({ requirementId: match.requirementId });
        if (detail?.title) title = detail.title;
        if (detail?.status) status = detail.status;
        if (detail?.ownerName ?? detail?.owner) owner = detail.ownerName ?? detail.owner;
      } catch {
        partialErrors.push('需求详情补充读取失败');
      }
    }
    // Strictly whitelist fields — zero localPath/token leaks.
    return {
      found: true,
      available: true,
      reqId,
      title: String(title || '未提供'),
      status: String(status || '未提供'),
      owner: String(owner || '未提供'),
      partialErrors,
      source: 'devopsWorkbench',
    };
  } catch {
    return { found: false, available: false, reqId, title: '未提供', status: '未提供', owner: '未提供', partialErrors: ['DOP 查询暂不可用'] };
  }
}

export async function lookupGiteeReference(giteeAdapter, { repo, number, kind = 'auto' }) {
  if (!giteeAdapter || typeof giteeAdapter.read !== 'function') {
    return { found: false, available: false, ref: `${repo}#${number}`, title: '未提供', status: '未提供', partialErrors: ['Gitee 只读服务未就绪'] };
  }
  const cleanRepo = String(repo ?? '').trim();
  const num = Number(number);
  if (!SINGLE_REPO_RE.test(cleanRepo) || !Number.isSafeInteger(num) || num < 1) {
    return { found: false, available: true, ref: `${cleanRepo}#${num}`, title: '未提供', status: '未提供', partialErrors: ['无效仓库引用'] };
  }

  const actions = kind === 'issue'
    ? ['gitee.issue.read']
    : (kind === 'pr' ? ['gitee.pr.read'] : ['gitee.pr.read', 'gitee.issue.read']);

  for (const action of actions) {
    try {
      const target = action === 'gitee.pr.read'
        ? { repo: cleanRepo, iid: num }
        : { repo: cleanRepo, id: num };
      const res = await giteeAdapter.read(action, target, { json: true });
      if (!res || res.ok === false) continue;
      const missing = new Set(Array.isArray(res.missing_fields) ? res.missing_fields.map(String) : []);
      const pick = (field, value) => (missing.has(field) || value === undefined || value === null || value === '' ? '未提供' : String(value));
      const payload = res.data && typeof res.data === 'object' ? res.data : res;
      const missingLabel = { title: '标题', state: '状态', author: '负责人' };
      const missingText = [...missing].map((f) => missingLabel[f] ?? f).join('、');
      return {
        found: true,
        available: true,
        kind: action === 'gitee.pr.read' ? 'pr' : 'issue',
        ref: `${cleanRepo}#${num}`,
        title: pick('title', payload.title),
        status: pick('state', payload.state ?? payload.status),
        owner: pick('author', payload.author?.name ?? payload.author ?? payload.user?.login),
        partialErrors: missing.size > 0 ? [`缺少 ${missingText}`] : [],
        source: 'giteeAdapter',
      };
    } catch {
      // Try next allowed read-only action.
    }
  }
  return {
    found: false,
    available: true,
    ref: `${cleanRepo}#${num}`,
    title: '未提供',
    status: '未提供',
    owner: '未提供',
    partialErrors: [],
    source: 'giteeAdapter',
  };
}
