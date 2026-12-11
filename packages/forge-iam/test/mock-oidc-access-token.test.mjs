import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import test from 'node:test';
import { startMockOidc } from './support/mock-oidc.mjs';

async function authorize(mock) {
  const verifier = 'isolated-mock-access-token-verifier';
  const redirectUri = 'http://127.0.0.1:17890/callback';
  const url = new URL('/authorize', mock.issuer);
  url.search = new URLSearchParams({
    client_id: mock.clientId, response_type: 'code', state: 'test-state', nonce: 'test-nonce',
    redirect_uri: redirectUri, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302);
  const code = new URL(response.headers.get('location')).searchParams.get('code');
  return requestTokens(mock, {
    grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
  });
}

async function requestTokens(mock, fields) {
  const response = await fetch(`${mock.issuer}/token`, {
    method: 'POST', body: new URLSearchParams({ client_id: mock.clientId, ...fields }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

function verifiedClaims(token, jwk) {
  const [header, payload, signature] = token.split('.');
  assert.ok(header && payload && signature, 'Expected a signed JWT access token');
  const metadata = JSON.parse(Buffer.from(header, 'base64url'));
  assert.equal(metadata.alg, 'RS256');
  assert.equal(metadata.typ, 'at+jwt');
  assert.equal(metadata.kid, jwk.kid);
  const key = createPublicKey({ key: jwk, format: 'jwk' });
  assert.equal(verify('RSA-SHA256', Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, 'base64url')), true);
  assert.equal(verify('RSA-SHA256', Buffer.from(`${header}.${payload}tampered`), key, Buffer.from(signature, 'base64url')), false);
  return JSON.parse(Buffer.from(payload, 'base64url'));
}

test('mock OIDC keeps opaque access tokens by default', async (context) => {
  const mock = await startMockOidc();
  context.after(() => mock.close());
  const tokens = await authorize(mock);
  assert.equal(tokens.access_token, 'access-1');
});

test('mock OIDC optionally signs access tokens verifiable through public JWKS, including refresh', async (context) => {
  const mock = await startMockOidc({ accessTokenFormat: 'jwt', accessAudience: 'delegra-test-iam', accessTtl: 120 });
  context.after(() => mock.close());
  const jwks = await (await fetch(`${mock.issuer}/jwks`)).json();
  assert.equal(jwks.keys.length, 1);
  assert.equal(jwks.keys[0].d, undefined);
  const tokens = await authorize(mock);
  const claims = verifiedClaims(tokens.access_token, jwks.keys[0]);
  assert.equal(claims.iss, mock.issuer);
  assert.equal(claims.sub, 'E1001');
  assert.equal(claims.aud, 'delegra-test-iam');
  assert.equal(claims.exp - claims.iat, 120);
  assert.equal(tokens.expires_in, 120);
  assert.ok(claims.jti);
  assert.notEqual(tokens.access_token, tokens.id_token);
  const refreshed = await requestTokens(mock, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token });
  const refreshedClaims = verifiedClaims(refreshed.access_token, jwks.keys[0]);
  assert.equal(refreshedClaims.sub, claims.sub);
  assert.equal(refreshedClaims.aud, claims.aud);
  assert.notEqual(refreshedClaims.jti, claims.jti);
  const userinfo = await fetch(`${mock.issuer}/userinfo`, { headers: { authorization: `Bearer ${refreshed.access_token}` } });
  assert.equal(userinfo.status, 200);
  assert.equal((await userinfo.json()).sub, claims.sub);
});

test('mock OIDC JWT signing key IDs change between instances', async (context) => {
  const first = await startMockOidc({ accessTokenFormat: 'jwt' });
  context.after(() => first.close());
  const second = await startMockOidc({ accessTokenFormat: 'jwt' });
  context.after(() => second.close());
  const firstJwks = await (await fetch(`${first.issuer}/jwks`)).json();
  const secondJwks = await (await fetch(`${second.issuer}/jwks`)).json();
  assert.notEqual(firstJwks.keys[0].kid, secondJwks.keys[0].kid);
});
