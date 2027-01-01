const EMAIL_DOMAIN_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;
const EMAIL_LOCAL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/u;

export function normalizeRecipientAddress(raw: string): string | null {
  const email = String(raw ?? '').trim().toLowerCase();
  if (!email || email.length > 254 || /\s/u.test(email)) return null;
  const parts = email.split('@');
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (
    !local
    || local.length > 64
    || local.startsWith('.')
    || local.endsWith('.')
    || local.includes('..')
    || !EMAIL_LOCAL_RE.test(local)
  ) return null;
  if (!domain || !EMAIL_DOMAIN_RE.test(domain)) return null;
  return email;
}

export function parseRecipientInput(raw: string): { valid: string[]; invalid: string[] } {
  const segments = String(raw ?? '')
    .split(/[,;，；\n]+/u)
    .map((segment) => segment.trim())
    .filter(Boolean);
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const segment of segments) {
    const angleMatch = /<([^<>]+)>/u.exec(segment);
    if (angleMatch) {
      const normalized = normalizeRecipientAddress(angleMatch[1]);
      if (normalized) valid.push(normalized);
      else invalid.push(segment);
      continue;
    }
    const tokens = segment
      .split(/\s+/u)
      .map((token) => token.trim())
      .filter(Boolean);
    for (const token of tokens) {
      const normalized = normalizeRecipientAddress(token);
      if (normalized) valid.push(normalized);
      else invalid.push(token);
    }
  }
  return { valid, invalid };
}

export function mergeRecipientValues(existing: string[], incoming: string[]): string[] {
  const seen = new Set(existing.map((a) => String(a ?? '').trim().toLowerCase()));
  const next = [...existing];
  for (const address of incoming) {
    const key = String(address ?? '').trim().toLowerCase();
    if (key && !seen.has(key)) {
      seen.add(key);
      next.push(address);
    }
  }
  return next;
}
