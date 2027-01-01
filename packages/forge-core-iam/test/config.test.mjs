import test from 'node:test';
import assert from 'node:assert/strict';
import { Config, isConfigured, validateConfig, CONFIG_FIELDS } from '../src/config.mjs';

test('normalizes defaults without inventing IAM endpoints', () => {
  const result = validateConfig({});
  assert.ok('value' in result);
  assert.deepEqual(result.value.scopes, ['openid', 'profile', 'offline_access']);
  assert.equal(result.value.redirectPath, '/iam/callback');
  assert.equal(result.value.requireExclusive, true);
  assert.equal(result.value.refreshSkewSeconds, 60);
  assert.equal(result.value.attemptTimeoutSeconds, 300);
  assert.equal(result.value.httpTimeoutMs, 10000);
  assert.equal(Object.hasOwn(result.value, 'allowInsecureHttp'), false);
  assert.equal(result.value.issuer, '');
  assert.equal(isConfigured(result.value).ok, false);
});

test('a discovery URL plus client id and gateway audience is enough to be configured', () => {
  const result = validateConfig({
    discoveryUrl: 'https://iam.corp.example/.well-known/openid-configuration',
    clientId: 'dsh-desktop',
    gatewayResource: 'https://gateway.corp.example',
  });
  assert.ok('value' in result);
  assert.deepEqual(isConfigured(result.value), { ok: true, missing: [] });
});

test('explicit endpoints can replace discovery', () => {
  const result = validateConfig({
    issuer: 'https://iam.corp.example',
    authorizationEndpoint: 'https://iam.corp.example/authorize',
    tokenEndpoint: 'https://iam.corp.example/token',
    jwksUri: 'https://iam.corp.example/jwks',
    clientId: 'dsh-desktop',
    gatewayResource: 'https://gateway.corp.example',
  });
  assert.ok('value' in result);
  assert.equal(isConfigured(result.value).ok, true);
});

test('unknown profile keys are ignored during normalization', () => {
  const result = validateConfig({
    futureProfileOption: { enabled: true },
    managedModels: { baseURL: 'http://gateway.corp.example/v1/' },
  });
  assert.equal(result.value?.managedModels.baseURL, 'http://gateway.corp.example/v1');
  assert.equal(Object.hasOwn(result.value, 'futureProfileOption'), false);
});

test('missing endpoints stay unconfigured instead of falling back', () => {
  const result = validateConfig({ clientId: 'dsh-desktop', gatewayResource: 'https://gateway.corp.example' });
  assert.ok('value' in result);
  const check = isConfigured(result.value);
  assert.equal(check.ok, false);
  assert.deepEqual(check.missing, ['issuer', 'authorizationEndpoint', 'tokenEndpoint', 'jwksUri']);
});

test('rejects invalid enums, paths and types', () => {
  const result = validateConfig({
    redirectPath: 'iam/callback',
    scopes: ['openid', ''],
    refreshSkewSeconds: -1,
    requireExclusive: 'yes',
  });
  assert.ok('issues' in result);
  const paths = result.issues.map((entry) => entry.path[0]);
  assert.ok(paths.includes('redirectPath'));
  assert.ok(paths.includes('scopes'));
  assert.ok(paths.includes('refreshSkewSeconds'));
  assert.ok(paths.includes('requireExclusive'));
});

test('enterprise stream idle timeout and retry limit are independently validated', () => {
  const defaults = validateConfig({}).value;
  assert.equal(defaults.modelStreamIdleTimeoutMs, 630000);
  assert.equal(defaults.modelStreamMaxRetries, 5);
  const pilot = validateConfig({ modelStreamIdleTimeoutMs: 610000, modelStreamMaxRetries: 0 }).value;
  assert.equal(pilot.modelStreamIdleTimeoutMs, 610000);
  assert.equal(pilot.modelStreamMaxRetries, 0);
  assert.deepEqual(validateConfig({ modelStreamIdleTimeoutMs: 999, modelStreamMaxRetries: 6 })
    .issues.map(issue => issue.path[0]), ['modelStreamIdleTimeoutMs', 'modelStreamMaxRetries']);
});

test('retired accepted stream option is ignored in existing profiles', () => {
  for (const retryAcceptedStream of [true, false]) {
    const result = validateConfig({ retryAcceptedStream, futureProfileOption: true });
    assert.ok('value' in result);
    assert.equal(Object.hasOwn(result.value, 'retryAcceptedStream'), false);
    assert.equal(Object.hasOwn(result.value, 'futureProfileOption'), false);
  }
});

test('retired RP sign-out keys are ignored with a warning instead of failing startup', (t) => {
  const warnings = [];
  t.mock.method(console, 'warn', (message) => warnings.push(String(message)));
  for (const key of ['logoutMode', 'endSessionEndpoint', 'postLogoutRedirectUri']) {
    warnings.length = 0;
    const result = validateConfig({ [key]: 'synthetic-retired-sentinel' });
    assert.ok('value' in result, key);
    assert.equal(Object.hasOwn(result.value, key), false, key);
    assert.equal(warnings.length, 1, key);
    assert.ok(warnings[0].includes(key), key);
  }
});

test('rejects reserved confidential-client keys until they are implemented', () => {
  const result = validateConfig({
    clientId: 'dsh-desktop',
    authMode: 'confidential',
    clientSecretRef: 'secret://client',
  });
  assert.ok('issues' in result);
  const paths = result.issues.map((entry) => entry.path[0]);
  assert.ok(paths.includes('authMode'));
  assert.ok(paths.includes('clientSecretRef'));
});

test('the standard-schema adapter is synchronous and returns issues', () => {
  const adapter = Config['~standard'];
  assert.equal(adapter.version, 1);
  const ok = adapter.validate({ clientId: 'x' });
  assert.ok('value' in ok);
  const bad = adapter.validate({ authMode: 'nope' });
  assert.ok('issues' in bad);
  assert.ok(CONFIG_FIELDS.includes('gatewayResource'));
});

test('non-object config is rejected', () => {
  for (const input of [null, 'x', 1, []]) {
    const result = validateConfig(input);
    assert.ok('issues' in result);
  }
});
test('redirectUri must use the configured callback path', () => {
  const result = validateConfig({ redirectUri: 'https://app.example/other' });
  assert.equal('issues' in result, true);
  assert.equal(result.issues.some((issue) => issue.path.includes('redirectUri')), true);
});

test('redirectPath rejects query and fragment', () => {
  const result = validateConfig({ redirectPath: '/iam/callback?x=1' });
  assert.equal('issues' in result, true);
  assert.equal(result.issues.some((issue) => issue.path.includes('redirectPath')), true);
});

test('an absolute redirectUri matching redirectPath is accepted', () => {
  const result = validateConfig({ redirectUri: 'https://app.example/iam/callback' });
  assert.ok('value' in result);
  assert.equal(result.value.redirectUri, 'https://app.example/iam/callback');
});

test('a non-loopback redirectUri may use HTTP with the configured callback path', () => {
  const result = validateConfig({ redirectUri: 'http://app.example/iam/callback' });
  assert.equal(result.value?.redirectUri, 'http://app.example/iam/callback');
  for (const redirectUri of ['ftp://app.example/iam/callback', 'http://app.example/other', 'http://app.example/iam/callback?code=x']) {
    assert.ok(validateConfig({ redirectUri }).issues?.some((issue) => issue.path.includes('redirectUri')));
  }
});

test('revocation mode defaults to enterprise and accepts only the two defined protocols', () => {
  assert.equal(validateConfig({}).value.revocationMode, 'access_token_query');
  assert.equal(validateConfig({ revocationMode: 'rfc7009' }).value.revocationMode, 'rfc7009');
  assert.equal(validateConfig({ revocationMode: 'automatic' }).issues[0].path[0], 'revocationMode');
});

test('a gateway console URL and credential guide URL are optional but must be absolute http(s)', () => {
  const ok = validateConfig({
    clientId: 'c',
    discoveryUrl: 'https://iam.example/.well-known',
    gatewayConsoleUrl: 'https://uag.example/console',
    gatewayCredentialGuideUrl: 'https://docs.example/gateway-key-guide?step=1#create',
  });
  assert.equal(ok.issues, undefined);
  assert.equal(ok.value.gatewayConsoleUrl, 'https://uag.example/console');
  assert.equal(ok.value.gatewayCredentialGuideUrl, 'https://docs.example/gateway-key-guide?step=1#create');
  const badConsole = validateConfig({ gatewayConsoleUrl: 'javascript:alert(1)' });
  assert.equal(badConsole.issues[0].path[0], 'gatewayConsoleUrl');
  const badGuide = validateConfig({ gatewayCredentialGuideUrl: 'javascript:alert(1)' });
  assert.equal(badGuide.issues[0].path[0], 'gatewayCredentialGuideUrl');
  const badConsoleUserinfo = validateConfig({ gatewayConsoleUrl: ['https://', 'u:p', '@uag.example/console'].join('') });
  assert.equal(badConsoleUserinfo.issues[0].path[0], 'gatewayConsoleUrl');
  const badGuideUserinfo = validateConfig({ gatewayCredentialGuideUrl: ['https://', 'u:p', '@docs.example/guide'].join('') });
  assert.equal(badGuideUserinfo.issues[0].path[0], 'gatewayCredentialGuideUrl');
  assert.deepEqual(validateConfig({}).value.gatewayConsoleUrl, '');
  assert.deepEqual(validateConfig({}).value.gatewayCredentialGuideUrl, '');
});

test('a gateway audience is no longer required to configure IAM', () => {
  const result = validateConfig({
    clientId: 'c',
    issuer: 'https://iam.example',
    authorizationEndpoint: 'https://iam.example/authorize',
    tokenEndpoint: 'https://iam.example/token',
    jwksUri: 'https://iam.example/jwks',
  });
  assert.equal(result.issues, undefined);
  assert.equal(isConfigured(result.value).ok, true);
  assert.deepEqual(isConfigured(result.value).missing, []);
});

test('scopes must keep openid because the flow verifies an ID token', () => {
  const result = validateConfig({ scopes: ['profile', 'offline_access'] });
  assert.ok('issues' in result);
  assert.ok(result.issues.some((entry) => entry.path[0] === 'scopes' && entry.message.includes('openid')));
});

test('the callback path cannot overlap the authenticated management API', () => {
  for (const redirectPath of ['/api/forge-iam', '/api/forge-iam/callback']) {
    const result = validateConfig({ redirectPath });
    assert.ok('issues' in result);
    assert.ok(result.issues.some((entry) => entry.path[0] === 'redirectPath'));
  }
});

test('redirectPath rejects the site root and trailing slashes', () => {
  for (const redirectPath of ['/', '/iam/callback/']) {
    const result = validateConfig({ redirectPath });
    assert.ok(result.issues.some((entry) => entry.path[0] === 'redirectPath'), redirectPath);
  }
});

test('maxContextWindow defaults to 256000 and enforces safe integer >= MIN_CONTEXT_WINDOW (32769)', () => {
  assert.equal(validateConfig({}).value.maxContextWindow, 256000);
  assert.equal(validateConfig({ maxContextWindow: 32769 }).value.maxContextWindow, 32769);
  assert.equal(validateConfig({ maxContextWindow: 512000 }).value.maxContextWindow, 512000);
  for (const bad of [0, -1, 1, 32768, 1.5, '256K', Number.MAX_SAFE_INTEGER + 1]) {
    const res = validateConfig({ maxContextWindow: bad });
    assert.ok(res.issues, `expected validation issue for ${String(bad)}`);
    assert.deepEqual(res.issues.map(i => i.path[0]), ['maxContextWindow']);
    assert.match(res.issues[0].message, />= 32769/u);
  }
});

test('auxiliaryModel defaults to empty string, trims valid model IDs, and rejects whitespace or invalid values', () => {
  assert.equal(validateConfig({}).value.auxiliaryModel, '');
  assert.equal(validateConfig({ auxiliaryModel: '' }).value.auxiliaryModel, '');
  assert.equal(validateConfig({ auxiliaryModel: 'deepseek-v3-fast' }).value.auxiliaryModel, 'deepseek-v3-fast');
  assert.equal(validateConfig({ auxiliaryModel: '  aux-model@v1  ' }).value.auxiliaryModel, 'aux-model@v1');
  for (const bad of ['   ', '\t\n', 'x'.repeat(201), 123, {}, []]) {
    const res = validateConfig({ auxiliaryModel: bad });
    assert.ok(res.issues, `expected validation issue for ${JSON.stringify(bad)}`);
    assert.deepEqual(res.issues.map(i => i.path[0]), ['auxiliaryModel']);
  }
});
