import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NETWORK_ZONE_IDS } from './config.mjs';

// 安装器写入记录。IAM 先于底座装配，两者从同一入口离线读取，不发起探测。
export const NETWORK_ZONE_RECORD_FILE = '.heluo-network-zone.json';
const RECORD_SCHEMA = 1;
const UNDECIDED = Object.freeze({ zone: null, source: 'none', entries: null, entry: null });

/** 入口只接受 origin：绝对的 http(s) 地址，不带账号、路径、查询串与片段。 */
function entryOrigin(value) {
  if (typeof value !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '' || parsed.pathname !== '/'
    || parsed.search !== '' || parsed.hash !== '') return null;
  return parsed.origin;
}

/** 解析记录正文；任何一处不可信都返回 null，不猜测、不补默认值。 */
export function parseNetworkZoneRecord(text) {
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (raw?.schema !== RECORD_SCHEMA || !NETWORK_ZONE_IDS.includes(raw.zone)
    || typeof raw.detectedAt !== 'string' || raw.entries === null || typeof raw.entries !== 'object') return null;
  const entries = {};
  for (const id of NETWORK_ZONE_IDS) {
    const origin = entryOrigin(raw.entries[id]);
    if (origin === null) return null;
    entries[id] = origin;
  }
  if (entries.dev === entries.office) return null;
  return Object.freeze({ zone: raw.zone, source: 'install', entries: Object.freeze(entries), entry: entries[raw.zone] });
}

/**
 * 读取 profile 的网络区域结论。没有记录是 `none`，记录在但内容不可信是 `invalid`；
 * 两种情况都不给出区域和入口。
 */
export function readNetworkZone(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return UNDECIDED;
  let text;
  try {
    text = readFileSync(join(profileDir, NETWORK_ZONE_RECORD_FILE), 'utf8');
  } catch {
    return UNDECIDED;
  }
  return parseNetworkZoneRecord(text) ?? Object.freeze({ zone: null, source: 'invalid', entries: null, entry: null });
}
