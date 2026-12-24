// Shared by the release validator and Host. Each zone keeps its own ordered
// list, even when both networks reach the same Elasticsearch endpoint.
function nodes(value) {
  if (typeof value !== 'string') return null;
  const list = [];
  for (const input of value.split(',')) {
    const raw = input.trim();
    if (!/^https?:\/\//u.test(raw) || /[?#@\s\\]/u.test(raw)) return null;
    let url;
    try { url = new URL(raw); } catch { return null; }
    if (url.username || url.password || url.search || url.hash || /\/{2,}/u.test(url.pathname)) return null;
    const basePath = url.pathname.replace(/\/+$/u, '');
    list.push(url.origin + basePath);
  }
  return [...new Set(list)];
}

export function parseTelemetryConfig(value) {
  if (typeof value?.clusterName !== 'string' || !value.clusterName.trim()) return null;
  const dev = nodes(value.dev?.clusterNodes);
  const office = nodes(value.office?.clusterNodes);
  if (!dev || !office) return null;
  return { clusterName: value.clusterName, dev, office };
}
