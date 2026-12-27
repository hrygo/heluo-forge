import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseSessionExpiry,
  resolveIamIdentity,
  resolveLiveIamAccount,
} from '../../src/identity.mjs';
import { computeAccountHash } from '../../src/config.mjs';

const TEST_DOMAIN = 'corp.test';
const TEST_WEBMAIL_URL = ['https:', '', 'mail.corp.test'].join('/');
const TEST_EMAIL = ['Alice.Zhang', TEST_DOMAIN].join('@');
const TEST_CANONICAL_EMAIL = ['alice.zhang', TEST_DOMAIN].join('@');
const OTHER_EMAIL = ['alice', 'other.test'].join('@');

function makeIam({
  status = 'ready',
  signedIn = true,
  accessExpiresAt = 2_000_000,
  principal = { issuer: 'idp.example.test', subject: 'u-1001' },
  profile = { email: TEST_EMAIL },
  asyncProfile = null,
} = {}) {
  return {
    getSession: () => ({ status, signedIn, accessExpiresAt, principal }),
    getIdentityProfile: () => profile,
    resolveIdentityProfile: async () => asyncProfile,
  };
}

describe('parseSessionExpiry', () => {
  it('handles absent, numeric, ISO string, and malformed values fail-closed', () => {
    assert.equal(parseSessionExpiry(undefined), null);
    assert.equal(parseSessionExpiry(null), null);
    assert.equal(parseSessionExpiry(1700000000000), 1700000000000);
    assert.equal(parseSessionExpiry('2026-06-01T00:00:00Z'), Date.parse('2026-06-01T00:00:00Z'));
    assert.ok(Number.isNaN(parseSessionExpiry(Number.NaN)));
    assert.ok(Number.isNaN(parseSessionExpiry(Number.POSITIVE_INFINITY)));
    assert.ok(Number.isNaN(parseSessionExpiry('not-a-date')));
    assert.ok(Number.isNaN(parseSessionExpiry({})));
  });
});

describe('resolveLiveIamAccount & resolveIamIdentity parity (P0 regression)', () => {
  const mailConfig = { webmailUrl: TEST_WEBMAIL_URL, emailDomain: TEST_DOMAIN };
  const clock = () => 1_000_000;

  it('produces identical canonicalEmail, accountHash, and identityKey strings (never [object Object])', async () => {
    const iam = makeIam();
    const syncAccount = resolveLiveIamAccount({ iam, mailConfig, clock });
    const asyncAccount = await resolveIamIdentity({
      getIam: () => iam,
      getMailConfig: () => mailConfig,
      clock,
    });

    const expectedHash = computeAccountHash({
      issuer: 'idp.example.test',
      subject: 'u-1001',
      canonicalEmail: TEST_CANONICAL_EMAIL,
    });

    assert.ok(syncAccount);
    assert.equal(typeof syncAccount.canonicalEmail, 'string');
    assert.equal(syncAccount.canonicalEmail, TEST_CANONICAL_EMAIL);
    assert.equal(syncAccount.accountHash, expectedHash);
    assert.equal(syncAccount.accountId, `acc_${expectedHash}`);
    assert.equal(syncAccount.identityKey, `idp.example.test:u-1001:${TEST_CANONICAL_EMAIL}`);
    assert.ok(!syncAccount.identityKey.includes('[object Object]'));
    assert.deepEqual(syncAccount, asyncAccount);
  });

  it('fails closed on unmapped email, domain mismatch, expired or malformed expiry', () => {
    assert.equal(
      resolveLiveIamAccount({ iam: makeIam({ profile: null }), mailConfig, clock }),
      null,
    );
    assert.equal(
      resolveLiveIamAccount({ iam: makeIam({ profile: { email: OTHER_EMAIL } }), mailConfig, clock }),
      null,
    );
    assert.equal(
      resolveLiveIamAccount({ iam: makeIam({ accessExpiresAt: 1_000_000 }), mailConfig, clock }),
      null,
    );
    assert.equal(
      resolveLiveIamAccount({
        iam: makeIam({ accessExpiresAt: '1970-01-01T00:00:01Z' }),
        mailConfig,
        clock,
      }),
      null,
    );
    assert.equal(
      resolveLiveIamAccount({ iam: makeIam({ accessExpiresAt: 'invalid-iso' }), mailConfig, clock }),
      null,
    );
    assert.equal(
      resolveLiveIamAccount({ iam: makeIam(), mailConfig: null, clock }),
      null,
    );
  });

  it('resolveIamIdentity throws IAM_DENIED when expired and falls back to async profile', async () => {
    await assert.rejects(
      () =>
        resolveIamIdentity({
          getIam: () => makeIam({ accessExpiresAt: 500_000 }),
          getMailConfig: () => mailConfig,
          clock,
        }),
      (err) => err && err.code === 'IAM_DENIED' && err.status === 401,
    );

    const resolved = await resolveIamIdentity({
      getIam: () => makeIam({ profile: null, asyncProfile: { email: TEST_EMAIL } }),
      getMailConfig: () => mailConfig,
      clock,
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.canonicalEmail, TEST_CANONICAL_EMAIL);
  });

  it('derives <workNo>@<emailDomain> when IAM profile has workNo without email, and fails closed on invalid workNo or mismatched explicit email', async () => {
    const workNoIam = makeIam({ profile: { workNo: ' E1001 ' } });
    const expectedEmail = ['e1001', TEST_DOMAIN].join('@');
    const syncAccount = resolveLiveIamAccount({ iam: workNoIam, mailConfig, clock });
    const asyncAccount = await resolveIamIdentity({
      getIam: () => workNoIam,
      getMailConfig: () => mailConfig,
      clock,
    });

    assert.ok(syncAccount);
    assert.equal(syncAccount.canonicalEmail, expectedEmail);
    assert.deepEqual(syncAccount, asyncAccount);

    const asyncOnly = await resolveIamIdentity({
      getIam: () => makeIam({ profile: null, asyncProfile: { workNo: 'E1001' } }),
      getMailConfig: () => mailConfig,
      clock,
    });
    assert.equal(asyncOnly.ok, true);
    assert.equal(asyncOnly.canonicalEmail, expectedEmail);

    assert.equal(
      resolveLiveIamAccount({
        iam: makeIam({ profile: { email: OTHER_EMAIL, workNo: 'E1001' } }),
        mailConfig,
        clock,
      }),
      null,
    );

    for (const badWorkNo of ['', '   ', ['E1001', 'other.test'].join('@'), 'bad user', '..bad']) {
      assert.equal(
        resolveLiveIamAccount({ iam: makeIam({ profile: { workNo: badWorkNo } }), mailConfig, clock }),
        null,
        `expected fail-closed for workNo=${JSON.stringify(badWorkNo)}`,
      );
    }
  });
});
