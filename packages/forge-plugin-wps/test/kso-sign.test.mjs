import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { sign, buildStringToSign, bodyDigest, ksoDate, clientSecretSec } from '../src/kso-sign.mjs'

const APP_ID = 'AKIAtestappid'
const APP_KEY = 'unit-key-test-key-with-中文-and-symbols'
const DATE = 'Mon, 30 Nov 2026 09:12:54 GMT'

let passed = 0
const ok = (name) => { passed++; console.log(`  ok  ${name}`) }

// 用 openssl 命令行独立算 HMAC —— 与 Node 实现互为对照，避免自己跟自己对
function opensslHmac(key, msg) {
  const out = execFileSync('openssl', ['dgst', '-sha256', '-hmac', key], {
    input: Buffer.from(msg, 'utf8'),
  }).toString()
  // OpenSSL 3 输出 "SHA2-256(stdin)= <hex>"，LibreSSL 直接输出 "<hex>"，用正则两边都吃
  const m = out.match(/[0-9a-f]{64}/i)
  if (!m) throw new Error(`无法从 openssl 输出中解析摘要: ${out}`)
  return m[0].toLowerCase()
}

console.log('\n[1] Kso-Date 格式')
const d = new Date(Date.UTC(2026, 10, 30, 9, 12, 54))
assert.equal(ksoDate(d), 'Mon, 30 Nov 2026 09:12:54 GMT')
assert.ok(ksoDate(d).endsWith(' GMT'))
assert.ok(!ksoDate(d).includes('UTC'))
ok('RFC1123 形态且以 GMT 结尾')

console.log('\n[2] body 段的空值规则')
assert.equal(bodyDigest(null), '')
assert.equal(bodyDigest(''), '')
assert.notEqual(bodyDigest(''), createHash('sha256').update('').digest('hex'))
ok('空 body 取空串，而不是 sha256("")')

console.log('\n[3] 六段直接拼接，无分隔符')
const uri = '/v7/files/search?keyword=a&type=file_name'
const sts = buildStringToSign({ method: 'GET', uri, date: DATE })
assert.equal(sts, `KSO-1GET${uri}${DATE}`)
ok('待签串与官方定义逐字符一致')

console.log('\n[4] 与 openssl 交叉验证（get 无 body）')
const r1 = sign({ appId: APP_ID, appKey: APP_KEY, method: 'GET', uri, date: DATE })
assert.equal(r1.signature, opensslHmac(APP_KEY, r1.stringToSign))
assert.equal(r1.header, `KSO-1 ${APP_ID}:${r1.signature}`)
ok('Node HMAC 与 openssl 结果一致')

console.log('\n[5] 与 openssl 交叉验证（post 带 body，中文）')
const body = JSON.stringify({ name: '季度报告.docx', parent_id: '0' })
const r2 = sign({
  appId: APP_ID, appKey: APP_KEY, method: 'post',
  uri: '/v7/drives/d1/files/0/request_upload',
  contentType: 'application/json', date: DATE, body,
})
assert.equal(r2.signature, opensslHmac(APP_KEY, r2.stringToSign))
assert.ok(r2.stringToSign.includes(createHash('sha256').update(body).digest('hex')))
ok('body 摘要参与签名，且大小写方法名归一')

console.log('\n[6] 敏感度：任一字节变化都必须改变签名')
const base = sign({ appId: APP_ID, appKey: APP_KEY, method: 'GET', uri, date: DATE }).signature
const variants = [
  { uri: uri + '&x=1' },
  { uri: '/v7/files/search?keyword=a&type=file_name '.trim() + '/' },
  { method: 'DELETE' },
  { date: 'Mon, 30 Nov 2026 09:12:55 GMT' },
  { content_type: null, body: '{}' },
]
for (const v of variants) {
  const changed = sign({
    appId: APP_ID, appKey: APP_KEY, method: v.method ?? 'GET',
    uri: v.uri ?? uri, date: v.date ?? DATE, body: v.body ?? null,
    contentType: v.content_type === null ? '' : '',
  }).signature
  assert.notEqual(changed, base, `未变化: ${JSON.stringify(v)}`)
}
ok('query / 方法 / 时间 / body 任一变化都使签名失效')

console.log('\n[7] query 必须原样参与，不能规范化')
const rawQueries = [
  '/v7/files/search?keyword=%E5%AD%A3%E5%BA%A6&type=file_name',
  '/v7/files/search?keyword=季度&type=file_name',
  '/v7/files/search?type=file_name&keyword=a',
]
const sigs = rawQueries.map((q) => sign({ appId: APP_ID, appKey: APP_KEY, method: 'GET', uri: q, date: DATE }).signature)
assert.equal(new Set(sigs).size, 3)
ok('编码形式与参数顺序不同 → 三个不同签名（所以必须持有原始串）')

console.log('\n[8] SEC 形式的 client_secret')
const sec = clientSecretSec({ clientId: 'cid', clientSecret: 'csec', date: d })
const expectHex = createHash('sha256').update(`cid:csec:${DATE}`).digest('hex')
assert.equal(sec, `SEC ${expectHex};${DATE}`)
assert.ok(/^SEC [0-9a-f]{64};.+ GMT$/.test(sec))
ok('SEC 格式为 SEC {hex};{GMT 时间}')

console.log(`\n${passed} 组断言全部通过\n`)
