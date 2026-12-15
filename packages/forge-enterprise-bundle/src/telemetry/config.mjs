// Shared by the release validator and Host. Plain HTTP is reserved for local ES drills.
function nodes(value) {
  if (typeof value !== 'string') return null;
  const list = [];
  for (const input of value.split(',')) {
    const raw = input.trim();
    if (!/^https?:\/\//u.test(raw) || /[?#@\s\\]/u.test(raw)) return null;
    let url;
    try { url = new URL(raw); } catch { return null; }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))) return null;
    if (url.username || url.password || url.pathname !== '/') return null;
    list.push(url.origin);
  }
  return [...new Set(list)];
}

export function parseTelemetryConfig(value) {
  if (typeof value?.clusterName !== 'string' || !value.clusterName.trim()) return null;
  const dev = nodes(value.dev?.clusterNodes);
  const office = nodes(value.office?.clusterNodes);
  if (!dev || !office || office.some(node => dev.includes(node))) return null;
  return { clusterName: value.clusterName, dev, office };
}
