import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const clientSource = readFileSync(new URL('../client.js', import.meta.url), 'utf8');

// C, client side: a session whose sliding refresh window lapsed is terminal, and
// the account page, the launcher and the banner must say so instead of leaving
// the failure to the next token request. These are source-shape assertions in the
// same style as client-structure.test.mjs: the copy is the interface here.

test('the client derives an unrenewable expiry from the Host view', () => {
  assert.match(clientSource, /renewable:\s*view\?\.renewal\s*!==\s*['"]unavailable['"]/);
  assert.match(clientSource, /expiredUnrenewable:\s*state\s*===\s*['"]expired['"]\s*&&\s*view\?\.renewal\s*===\s*['"]unavailable['"]/,
    'only an expired session whose renewal is gone may use the terminal copy');
});

test('the launcher distinguishes a lapsed session from a transient failure', () => {
  assert.match(clientSource, /if\s*\(ui\.expiredUnrenewable\)\s*\{[^}]*会话已过期/);
  assert.match(clientSource, /长时间未使用，会话已过期，请重新登录/);
});

test('the account page explains an unrenewable session and a closing window', () => {
  assert.match(clientSource, /长时间未使用，会话已过期且无法自动续期，请重新登录。/);
  assert.match(clientSource, /会话续期窗口即将结束/);
  assert.match(clientSource, /RENEWAL_WARNING_MS\s*=\s*300000/);
});

test('the account badge and banner do not report a plain expiry when renewal is gone', () => {
  assert.match(clientSource, /会话已过期，需重新登录/);
  assert.match(clientSource, /expiredUnrenewable:\s*['"]长时间未使用，会话已过期，请重新登录['"]/);
});

test('the account card renders the renewal notice it receives', () => {
  // A notice that is computed and passed but never placed in the tree is dead
  // code; count both the destructuring and the rendered child here, and rely on
  // client-renewal-render.test.mjs for the rendered result.
  const start = clientSource.indexOf('function renderAccountCard(');
  const end = clientSource.indexOf('function renderGatewayCard(');
  assert.ok(start > 0 && end > start, 'renderAccountCard must exist');
  const body = clientSource.slice(start, end);
  assert.ok((body.match(/renewalNotice/g) ?? []).length >= 2,
    'renewalNotice is received but never rendered');
});

// An ID token rejected for its time claims is most often a device clock that is
// off, but a token with a missing `iat` or `exp`, or a malformed `iat` / `nbf` /
// `exp`, fails with the same codes. The account page renders
// `errorNotice(view.error)` for a failed session, so the sentence must offer
// the clock as the first check and say where to turn when it was not the
// cause, rather than state the diagnosis.
test('clock-related ID token codes offer the device clock as the first check, not as a verdict', () => {
  const table = /const ERROR_NOTICE = Object\.freeze\(Object\.assign\(Object\.create\(null\), (\{[\s\S]*?\n    \})\)\);/u.exec(clientSource);
  assert.ok(table, 'ERROR_NOTICE must be a literal table');
  const notice = Function(`return (${table[1]})`)();
  for (const code of ['IAM_ID_TOKEN_ISSUED_AT', 'IAM_ID_TOKEN_NOT_BEFORE', 'IAM_ID_TOKEN_EXPIRED']) {
    assert.equal(typeof notice[code], 'string', `${code} must have a notice`);
    assert.match(notice[code], /常见原因是本机系统时间与企业认证服务器偏差过大/u, `${code} must present the clock as a common cause`);
    assert.match(notice[code], /请先校准系统时间与时区后重新登录/u, `${code} must say what to try first`);
    assert.match(notice[code], /仍失败请联系管理员/u, `${code} must say where to turn when the clock was not the cause`);
  }
});
