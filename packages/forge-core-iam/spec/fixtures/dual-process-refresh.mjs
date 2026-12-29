import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateConfig } from '../../src/config.mjs';
import { FileCredentials } from '../../test/support/file-credentials.mjs';
import { createIamService } from '../../test/support/trusted-service.mjs';

const WORKER = fileURLToPath(new URL('../../test/support/refresh-worker.mjs', import.meta.url));
export const RECORD_KEY = 'heluo-iam/desktop-session';

export function configFor(mock, overrides = {}) {
  return validateConfig({
    ...mock.endpoints,
    clientId: mock.clientId,
    gatewayResource: 'https://gateway.corp.example',
    redirectUri: 'http://127.0.0.1:4567/iam/callback',
    refreshSkewSeconds: 60,
    attemptTimeoutSeconds: 30,
    httpTimeoutMs: 5000,
    ...overrides,
  }).value;
}

export async function signIn(dir, config) {
  const credentials = new FileCredentials(dir);
  const service = createIamService(config, { credentials });
  const started = await service.startSignIn();
  const response = await fetch(started.authorizationUrl, { redirect: 'manual' });
  assert.equal(response.status, 302);
  const view = await service.handleCallback(response.headers.get('location'));
  assert.equal(view.state, 'ready');
  return credentials;
}

/** Force the stored access token to look expired without touching the refresh token. */
export async function expireAccessToken(credentials) {
  await credentials.modifyRecord(RECORD_KEY, (current) => ({
    ...current,
    payload: { ...current.payload, accessExpiresAt: new Date(Date.now() - 60_000).toISOString() },
  }));
}

export async function storedGrant(credentials) {
  return (await credentials.readRecord(RECORD_KEY))?.payload;
}

export function runWorker(dir, config) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [WORKER, '--dir', dir, '--config', JSON.stringify(config)],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        resolve({ exitCode: code, ...JSON.parse(stdout) });
      } catch {
        reject(new Error(`worker produced no JSON (exit ${code}): ${stdout} ${stderr}`.slice(0, 800)));
      }
    });
  });
}
