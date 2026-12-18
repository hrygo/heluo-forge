// This fixture is installed only in the disposable heluo-desktop profile.
// Read the short-lived password once from the parent's anonymous pipe.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export const inject = ['sessions', 'sessionData'];

async function recordTurn(ctx) {
  const data = await ctx.sessionData.create(randomUUID());
  let detach;
  try {
    const session = ctx.sessions.prepare(data, { mode: 'create' });
    await data.flush();
    detach = ctx.sessions.enter(session);
    ctx.sessions.announce(session);
    session.append('turn/start', { turn: 1 });
    session.append('step/start', { turn: 1, step: 1 });
    const usage = { inputTokens: 800, cacheReadTokens: 200, outputTokens: 300 };
    session.append('assistant/message', {
      turn: 1, step: 1, usage, stream: [{ type: 'chunk', time: Date.now(), chunk: { type: 'usage', usage } }],
      message: { id: randomUUID(), role: 'assistant', content: [],
        source: { kind: 'model', provider: 'test', model: 'deepseek-v4-pro' } },
    }, { surfaceOp: 'append' });
    session.append('step/end', { turn: 1, step: 1 });
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
  } finally {
    detach?.();
    await data.close();
  }
}

export function apply(ctx, config) {
  const password = readFileSync(3, 'utf8');
  if (!/^[a-f0-9-]{36}$/u.test(password)) throw new Error('Missing temporary ES credential');
  let exerciseActivity = config?.exerciseActivity;
  ctx.provide('forgeStatsPreview', {
    async search(path, body, signal) {
      // The smoke run starts with an empty local calendar. Exercise a settlement
      // after the first snapshot so only a subsequent refresh can show it.
      if (exerciseActivity) {
        exerciseActivity = false;
        await recordTurn(ctx);
      }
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
