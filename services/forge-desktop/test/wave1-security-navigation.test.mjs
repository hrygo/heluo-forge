import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import {
  isAllowedCoremailDownload,
  isAllowedSubframeNavigation,
  isBlockedMailWindowOpen,
  permissionAllowed,
} from '../src/navigation.mjs';
import { createPowerMonitor } from '../src/power-monitor.mjs';

const HTTP_SCHEME = ['http', '://'].join('');
const HTTPS_SCHEME = ['https', '://'].join('');
const TRUSTED_ORIGIN = `${HTTP_SCHEME}127.0.0.1:30810`;
const UNTRUSTED_ORIGIN = `${HTTPS_SCHEME}evil.example`;

test('isAllowedCoremailDownload permits only the 3 streaming endpoints on trustedOrigin', () => {
  assert.equal(
    isAllowedCoremailDownload(`${TRUSTED_ORIGIN}/api/attachments/att-1/download`, { trustedOrigin: TRUSTED_ORIGIN }),
    true,
  );
  assert.equal(
    isAllowedCoremailDownload(`${TRUSTED_ORIGIN}/api/dsh-mail/app/api/attachments/att-1/download`, { trustedOrigin: TRUSTED_ORIGIN }),
    true,
  );
  assert.equal(
    isAllowedCoremailDownload(`${TRUSTED_ORIGIN}/api/emails/msg-1/attachments/archive`, { trustedOrigin: TRUSTED_ORIGIN }),
    true,
  );
  assert.equal(
    isAllowedCoremailDownload(`${TRUSTED_ORIGIN}/api/dsh-mail/app/api/emails/msg-1/attachments/archive`, { trustedOrigin: TRUSTED_ORIGIN }),
    true,
  );
  assert.equal(
    isAllowedCoremailDownload(`${TRUSTED_ORIGIN}/api/files/content?id=1`, { trustedOrigin: TRUSTED_ORIGIN }),
    true,
  );
  assert.equal(
    isAllowedCoremailDownload(`${TRUSTED_ORIGIN}/api/dsh-mail/app/api/files/content?id=1`, { trustedOrigin: TRUSTED_ORIGIN }),
    true,
  );

  // Blocked cases
  assert.equal(
    isAllowedCoremailDownload(`${UNTRUSTED_ORIGIN}/api/attachments/att-1/download`, { trustedOrigin: TRUSTED_ORIGIN }),
    false,
  );
  assert.equal(
    isAllowedCoremailDownload(`${TRUSTED_ORIGIN}/api/settings/export`, { trustedOrigin: TRUSTED_ORIGIN }),
    false,
  );
  assert.equal(
    isAllowedCoremailDownload(`${TRUSTED_ORIGIN}/api/attachments/a/b/download`, { trustedOrigin: TRUSTED_ORIGIN }),
    false,
  );
});

test('isAllowedSubframeNavigation allows same-origin and sandboxed email frames, blocks cross-origin', () => {
  assert.equal(isAllowedSubframeNavigation(`${TRUSTED_ORIGIN}/api/dsh-mail/app/`, { origin: TRUSTED_ORIGIN }), true);
  assert.equal(isAllowedSubframeNavigation('about:blank', { origin: TRUSTED_ORIGIN }), true);
  assert.equal(isAllowedSubframeNavigation('about:srcdoc', { origin: TRUSTED_ORIGIN }), true);
  assert.equal(isAllowedSubframeNavigation('data:text/html,hi', { origin: TRUSTED_ORIGIN }), true);
  assert.equal(isAllowedSubframeNavigation(`blob:${TRUSTED_ORIGIN}/123`, { origin: TRUSTED_ORIGIN }), true);

  assert.equal(isAllowedSubframeNavigation(`${UNTRUSTED_ORIGIN}/phish`, { origin: TRUSTED_ORIGIN }), false);
  assert.equal(isAllowedSubframeNavigation('file:///etc/passwd', { origin: TRUSTED_ORIGIN }), false);
  assert.equal(isAllowedSubframeNavigation('javascript:alert(1)', { origin: TRUSTED_ORIGIN }), false);
});

test('permissionAllowed grants clipboard-sanitized-write to trusted mainFrame and /api/dsh-mail/app/ subframe, denies sandboxed frames', () => {
  const isTrusted = (url) => url.startsWith(TRUSTED_ORIGIN);

  assert.equal(
    permissionAllowed(
      'clipboard-sanitized-write',
      { isMainFrame: true, requestingUrl: `${TRUSTED_ORIGIN}/` },
      isTrusted,
      { trustedOrigin: TRUSTED_ORIGIN },
    ),
    true,
  );

  assert.equal(
    permissionAllowed(
      'clipboard-sanitized-write',
      { isMainFrame: false, requestingUrl: `${TRUSTED_ORIGIN}/api/dsh-mail/app/inbox` },
      isTrusted,
      { trustedOrigin: TRUSTED_ORIGIN },
    ),
    true,
  );

  // Sandboxed email body frames must be denied
  for (const sandboxUrl of ['about:blank', 'about:srcdoc', 'data:text/html,hi', `blob:${TRUSTED_ORIGIN}/1`]) {
    assert.equal(
      permissionAllowed(
        'clipboard-sanitized-write',
        { isMainFrame: false, requestingUrl: sandboxUrl },
        isTrusted,
        { trustedOrigin: TRUSTED_ORIGIN },
      ),
      false,
    );
  }

  // Cross-origin or other permissions denied
  assert.equal(
    permissionAllowed(
      'clipboard-sanitized-write',
      { isMainFrame: false, requestingUrl: `${UNTRUSTED_ORIGIN}/api/dsh-mail/app/` },
      isTrusted,
      { trustedOrigin: TRUSTED_ORIGIN },
    ),
    false,
  );
  assert.equal(
    permissionAllowed(
      'notifications',
      { isMainFrame: true, requestingUrl: `${TRUSTED_ORIGIN}/` },
      isTrusted,
      { trustedOrigin: TRUSTED_ORIGIN },
    ),
    false,
  );
});

test('createPowerMonitor tracks isSuspended and retries SSE recovery with exponential backoff', async () => {
  const emitter = new EventEmitter();
  let currentNow = 10_000;
  let timerSeq = 0;
  const timers = new Map();
  const sseAttempts = [];
  let recoverOnAttempt = 2;

  const monitor = createPowerMonitor({
    powerMonitor: emitter,
    now: () => currentNow,
    setTimer: (fn, ms) => {
      const id = ++timerSeq;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
    sseBackoffMs: [100, 200, 400],
    onResumeSseRecover: async ({ attempt }) => {
      sseAttempts.push(attempt);
      return attempt >= recoverOnAttempt;
    },
  });

  assert.equal(monitor.isSuspended(), false);

  emitter.emit('suspend');
  assert.equal(monitor.isSuspended(), true);

  currentNow += 5_000;
  emitter.emit('resume');
  assert.equal(monitor.isSuspended(), false);

  // Should schedule attempt 0 at 100ms
  assert.equal(timers.size, 1);
  const first = [...timers.entries()][0];
  assert.equal(first[1].ms, 100);
  timers.delete(first[0]);
  first[1].fn();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sseAttempts, [0]);

  // Should schedule attempt 1 at 200ms
  assert.equal(timers.size, 1);
  const second = [...timers.entries()][0];
  assert.equal(second[1].ms, 200);
  timers.delete(second[0]);
  second[1].fn();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sseAttempts, [0, 1]);

  // Should schedule attempt 2 at 400ms which succeeds and stops
  assert.equal(timers.size, 1);
  const third = [...timers.entries()][0];
  assert.equal(third[1].ms, 400);
  timers.delete(third[0]);
  third[1].fn();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sseAttempts, [0, 1, 2]);
  assert.equal(timers.size, 0);

  monitor.dispose();
});

test("isAllowedCoremailDownload fails closed when trustedOrigin is missing or empty", () => {
  assert.equal(isAllowedCoremailDownload(TRUSTED_ORIGIN + "/api/attachments/att-1/download"), false);
  assert.equal(isAllowedCoremailDownload(TRUSTED_ORIGIN + "/api/attachments/att-1/download", { trustedOrigin: "" }), false);
  assert.equal(isAllowedCoremailDownload(TRUSTED_ORIGIN + "/api/attachments/att-1/download", { trustedOrigin: null }), false);
});

test("retrySseRecovery clears existing pending timer before scheduling a new one", () => {
  const emitter = new EventEmitter();
  let timerSeq = 0;
  const cleared = [];
  const timers = new Map();
  const monitor = createPowerMonitor({
    powerMonitor: emitter,
    setTimer: (fn, ms) => {
      const id = ++timerSeq;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => {
      cleared.push(id);
      timers.delete(id);
    },
    sseBackoffMs: [100, 200],
    onResumeSseRecover: async () => false,
  });
  emitter.emit("suspend");
  emitter.emit("resume");
  assert.equal(timers.size, 1);
  const firstId = [...timers.keys()][0];
  monitor.retrySseRecovery();
  assert.deepEqual(cleared, [firstId]);
  assert.equal(timers.size, 1);
  monitor.dispose();
});

test('isBlockedMailWindowOpen prevents mail subframe or /api/dsh-mail/* from hijacking main workbench', () => {
  assert.equal(
    isBlockedMailWindowOpen({
      url: `${TRUSTED_ORIGIN}/settings`,
      referrerUrl: `${TRUSTED_ORIGIN}/api/dsh-mail/app/inbox`,
      trustedOrigin: TRUSTED_ORIGIN,
    }),
    true,
  );
  assert.equal(
    isBlockedMailWindowOpen({
      url: `${TRUSTED_ORIGIN}/settings`,
      referrerUrl: 'about:srcdoc',
      trustedOrigin: TRUSTED_ORIGIN,
    }),
    true,
  );
  assert.equal(
    isBlockedMailWindowOpen({
      url: `${TRUSTED_ORIGIN}/api/dsh-mail/app/compose`,
      referrerUrl: `${TRUSTED_ORIGIN}/`,
      trustedOrigin: TRUSTED_ORIGIN,
    }),
    true,
  );
  assert.equal(
    isBlockedMailWindowOpen({
      url: `${TRUSTED_ORIGIN}/settings`,
      referrerUrl: `${TRUSTED_ORIGIN}/workspace`,
      trustedOrigin: TRUSTED_ORIGIN,
    }),
    false,
  );
});
