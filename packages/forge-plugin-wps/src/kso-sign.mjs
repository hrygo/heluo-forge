import { createHash, createHmac } from 'node:crypto'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad = (n) => String(n).padStart(2, '0')

/**
 * KSO 的 Kso-Date 必须是 RFC 1123 形态且以 GMT 结尾。
 * 不要用 toUTCString()：Node 输出的是 "Mon, 30 Nov 2026 09:12:54 GMT"，
 * 看上去一样，但不同运行时可能给 "UTC"，而服务端只认 "GMT"。
 */
export function ksoDate(date = new Date()) {
  return `${DAYS[date.getUTCDay()]}, ${pad(date.getUTCDate())} ${MONTHS[date.getUTCMonth()]} `
    + `${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:`
    + `${pad(date.getUTCSeconds())} GMT`
}

/**
 * body 段的取值规则（官方文档的坑）：
 * - 有 body：sha256(实际发出的字节) 的小写 hex
 * - 空 body：取**空串**，不是 sha256("")的值
 */
export function bodyDigest(body) {
  if (body == null) return ''
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8')
  if (bytes.length === 0) return ''
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * 待签串 = "KSO-1" + Method + RequestURI(含 query) + ContentType + KsoDate + bodyDigest
 * 六段直接拼接，**没有分隔符**。
 *
 * `bodySha256` 是给"只拿到摘要、手里没有 body 原文"的一方用的（CS：业务字节直接进
 * 对象存储，不经过它）。给了就直接用，不给就自己算 —— 两者对同一 body 必须等价。
 */
export function buildStringToSign({ method, uri, contentType = '', date, body = null, bodySha256 }) {
  return 'KSO-1'
    + method.toUpperCase()
    + uri
    + contentType
    + date
    + (typeof bodySha256 === 'string' ? bodySha256 : bodyDigest(body))
}

/**
 * 生成 X-Kso-Authorization。返回 stringToSign 便于排障比对。
 * @param {object} p
 * @param {string} p.appId  APPID（client_id）
 * @param {string} p.appKey APPKEY（HMAC 密钥）
 * @param {string} p.uri    必须与实际发出的 RequestURI 逐字符一致，含 query
 */
export function sign({ appId, appKey, method, uri, contentType = '', date = ksoDate(), body = null, bodySha256 }) {
  const stringToSign = buildStringToSign({ method, uri, contentType, date, body, bodySha256 })
  const signature = createHmac('sha256', appKey).update(stringToSign, 'utf8').digest('hex')
  return { header: `KSO-1 ${appId}:${signature}`, date, stringToSign, signature }
}

/**
 * 非 HTTPS 环境下 client_secret 必须换成 SEC 形式：
 *   SEC {sha256("client_id:client_secret:utc_time") 小写hex};{utc_time}
 * 哈希只有 10 秒有效期，必须每次现算，不能缓存或写进配置。
 */
export function clientSecretSec({ clientId, clientSecret, date = new Date() }) {
  const utcTime = ksoDate(date)
  const hex = createHash('sha256')
    .update(`${clientId}:${clientSecret}:${utcTime}`, 'utf8')
    .digest('hex')
  return `SEC ${hex};${utcTime}`
}

/** 请求里的 Content-Type 与签名时的 contentType 必须一致；空则返回空串。 */
export function contentTypeOf(body) {
  return body == null ? '' : 'application/json'
}
