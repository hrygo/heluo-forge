import assert from 'node:assert/strict';
import test from 'node:test';
import { createRoomId, defaultInviteText, parseRoomInput } from '../src/client/protocol.ts';
import { API_PATH, INTENT_HEADER, apiUrl, readSession } from '../src/client/session.ts';
import { isFailureCode } from '../src/client/failures.ts';

test('a new meeting code is nine characters of A-Z0-9 in three groups, from the bytes it is given', () => {
  assert.match(createRoomId(), /^[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]{3}$/u);
  // Byte 0 is the first letter, byte 35 the last digit, byte 255 wraps by the alphabet's length.
  assert.equal(createRoomId((bytes) => bytes.map(() => 0)), 'AAA-AAA-AAA');
  assert.equal(createRoomId((bytes) => bytes.map(() => 35)), '999-999-999');
  assert.equal(createRoomId((bytes) => bytes.map(() => 255)), 'DDD-DDD-DDD');
  const seen = new Set();
  for (let round = 0; round < 50; round += 1) seen.add(createRoomId());
  assert.ok(seen.size > 45, 'codes differ from one another');
});

test('a meeting code is read from what was typed, in any case and spacing', () => {
  for (const typed of ['ABC-123-DEF', 'abc-123-def', ' ABC-123-DEF ', 'abc 123 def', 'ABC123DEF', 'ABC123-def', 'AbC-123dEf']) {
    assert.deepEqual(parseRoomInput(typed), { ok: true, roomId: 'ABC-123-DEF' }, typed);
  }
  for (const typed of ['', '   ', 'ABC-12-DEF', 'ABC-1234-DEF', 'ABCD-123-DEF', 'ABC_123_DEF', 'ABC-123-DE+', '会议号', 'ABC-123-DEF-ghi', 'ABC-123-DE']) {
    assert.deepEqual(parseRoomInput(typed), { ok: false }, typed);
  }
});

test('standalone web URLs are rejected so meetings stay closed-loop inside the app', () => {
  for (const link of [
    'http://meeting.corp.example:3000/?roomId=ABC-123-DEF',
    'https://meeting.corp.example/?roomId=abc-def-123&other=x',
    'https://meeting.corp.example/?roomId=abc123def',
    'http://127.0.0.1:9/?roomId=ABC-123-DEF',
    'http://meeting.corp.example/',
    'http://meeting.corp.example/?room=ABC-123-DEF',
    'ftp://meeting.corp.example/?roomId=ABC-123-DEF',
    'javascript:alert(1)',
    'meeting.corp.example/?roomId=ABC-123-DEF',
  ]) {
    assert.deepEqual(parseRoomInput(link), { ok: false }, link);
  }
});

test('a meeting code is read from closed-loop multi-line invite text with no web URL', () => {
  const text = defaultInviteText({
    sender: '张三',
    title: '张三预定的会议',
    roomId: 'ABC-123-DEF',
  });
  assert.equal(text, '张三 邀请你加入小原会议\n会议主题：张三预定的会议\n会议号：ABC-123-DEF\n打开「小原 Work → 小原会议」，输入会议号加入');
  assert.equal(text.includes('http'), false, 'invite text must never leak a web address');
  assert.deepEqual(parseRoomInput(text), { ok: true, roomId: 'ABC-123-DEF' });
  assert.deepEqual(parseRoomInput('会议号：abc-123-def（打开小原会议输入）'), { ok: true, roomId: 'ABC-123-DEF' });
  // URL-only text without a grouped meeting code is rejected.
  assert.deepEqual(parseRoomInput('请打开 https://meeting.corp.example/?roomId=xyz-789-qwe 加入'), { ok: false });
  // Longer dashed identifiers must not be misread as a meeting code.
  assert.deepEqual(parseRoomInput('单号 ABCD-1234-EFGH 已创建'), { ok: false });
  assert.deepEqual(parseRoomInput('张三 邀请你加入小原会议\n会议主题：周会'), { ok: false });
});

function sessionResponse(body, { status = 200, broken = false } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => { if (broken) throw new SyntaxError('not json'); return body; },
  };
}

test('the session is read from the Host route with the intent header, and only a complete answer is a session', async () => {
  assert.equal(API_PATH, '/api/forge-meeting');
  assert.equal(INTENT_HEADER, 'x-forge-meeting-request');
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push({ url, init });
    return sessionResponse({ displayName: '张三', serverUrl: 'http://meeting.corp.example:3000' });
  };
  assert.deepEqual(await readSession(fetchImpl), { displayName: '张三', serverUrl: 'http://meeting.corp.example:3000' });
  assert.equal(asked[0].url, '/api/forge-meeting/session');
  assert.equal(asked[0].init.headers[INTENT_HEADER], '1');
  assert.equal(asked[0].init.cache, 'no-store');
  assert.ok(asked[0].init.signal instanceof AbortSignal, 'the wait is bounded');

  for (const [body, options] of [
    [{ displayName: '张三', serverUrl: 'ftp://x' }, {}], [{ displayName: '', serverUrl: 'http://x' }, {}], [{ serverUrl: 'http://x' }, {}],
    [{ displayName: '张三' }, {}], [null, {}], ['text', {}], [{ displayName: '张三', serverUrl: 'http://x' }, { status: 503 }],
    [null, { broken: true }],
  ]) {
    await assert.rejects(readSession(async () => sessionResponse(body, options)), (error) => error.code === 'MEETING_HOST_UNAVAILABLE', JSON.stringify(body));
  }
});

test('the endpoint is read under the base of the page, as the Host front-end reads its own; without a page it is a root path', async () => {
  const endpoint = `${API_PATH}/session`;
  // A reverse proxy may mount DSH under a path prefix: the endpoint follows it.
  assert.equal(apiUrl(endpoint, 'https://host.corp.example/app/dsh/'), 'https://host.corp.example/app/dsh/api/forge-meeting/session');
  // A page addressed without a trailing slash keeps its last segment.
  assert.equal(apiUrl(endpoint, 'https://host.corp.example/app/dsh'), 'https://host.corp.example/app/dsh/api/forge-meeting/session');
  assert.equal(apiUrl(endpoint, 'http://127.0.0.1:57031'), 'http://127.0.0.1:57031/api/forge-meeting/session');
  for (const base of [undefined, '', 'not an address']) assert.equal(apiUrl(endpoint, base), endpoint, String(base));
  // On a page the base is the page's own.
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { value: { baseURI: 'https://host.corp.example/app/dsh/' }, configurable: true, writable: true });
  try {
    let asked;
    await readSession(async (url) => { asked = url; return sessionResponse({ displayName: '张三', serverUrl: 'http://meeting.corp.example:3000' }); });
    assert.equal(asked, 'https://host.corp.example/app/dsh/api/forge-meeting/session');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  }
});

test('a refusal of the Host is stated with its own code, and a status without one is read from the status', async () => {
  for (const code of ['MEETING_IAM_REQUIRED', 'MEETING_CONFIG_INCOMPLETE', 'MEETING_FORBIDDEN', 'MEETING_AUTH_REQUIRED', 'MEETING_HOST_UNAVAILABLE', 'MEETING_BAD_REQUEST']) {
    await assert.rejects(readSession(async () => sessionResponse({ code, message: 'x' }, { status: 403 })), (error) => error.code === code, code);
  }
  // A code the page does not know is not trusted: only the Host's own codes are read from the body.
  await assert.rejects(readSession(async () => sessionResponse({ code: 'SOMETHING_ELSE' }, { status: 500 })), (error) => error.code === 'MEETING_HOST_UNAVAILABLE');
  await assert.rejects(readSession(async () => sessionResponse(null, { status: 401 })), (error) => error.code === 'MEETING_FORBIDDEN');
  await assert.rejects(readSession(async () => sessionResponse(null, { status: 403 })), (error) => error.code === 'MEETING_FORBIDDEN');
  assert.equal(isFailureCode('MEETING_ROOM_FULL'), true);
  await assert.rejects(readSession(async () => { throw new TypeError('fetch failed'); }), (error) => error.code === 'MEETING_HOST_UNAVAILABLE');
});
