import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 网络区域结论（issue #776）。安装器在安装时探测办公网与开发测试网的 DOP 入口，把应答的
 * 区域和两个入口写进 profile。底座只读这条记录，并以 `forgeNetworkZone` 服务单独公布：
 * 运行时不探测、不派生地址、不切换。`zone` 只在记录有效时为 `dev` 或 `office`；记录缺失或
 * 不可信时为 `null`（`source: 'none'`/`'invalid'`），这不是可运行的稳态而是完整性异常，
 * 下游沿用各自原有的配置。`entry` 是当前区域的入口，公布前已校验为 http(s) origin，
 * 使用方不需要再校验。记录由安装器写出，文件名与格式在两处各声明一份，由安装器的用例核对一致。
 */
export const NETWORK_ZONE_RECORD_FILE = '.heluo-network-zone.json';
/** 底座公布网络区域结论所用的服务名。 */
export const NETWORK_ZONE_SERVICE = 'forgeNetworkZone';
export const NETWORK_ZONE_IDS = Object.freeze(['dev', 'office']);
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
