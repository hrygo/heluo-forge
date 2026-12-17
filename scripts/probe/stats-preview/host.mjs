// This fixture is installed only in the disposable heluo-desktop profile.
// Read the short-lived password once from the parent's anonymous pipe.
import { readFileSync } from 'node:fs';

export function apply(ctx) {
  const password = readFileSync(3, 'utf8');
  if (!/^[a-f0-9-]{36}$/u.test(password)) throw new Error('Missing temporary ES credential');
  ctx.provide('forgeStatsPreview', {
    async search(path, body, signal) {
      const response = await fetch('http://127.0.0.1:19200' + path, {
        method: 'POST', redirect: 'error', signal,
        headers: {
          'content-type': 'application/json',
          authorization: 'Basic ' + Buffer.from('stats-reader:' + password).toString('base64'),
        },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error('Preview search failed');
      return response.json();
    },
  });
}
