// This fixture is installed only in the disposable heluo-desktop profile.
// Read the short-lived password once from the parent's anonymous pipe.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export const inject = ['sessions', 'sessionData', 'credentials'];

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
    const usage = { inputTokens: 80_000_000, cacheReadTokens: 20_000_000, outputTokens: 3_000_123 };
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

export async function apply(ctx, config) {
  const password = readFileSync(3, 'utf8');
  if (!/^[a-f0-9-]{36}$/u.test(password)) throw new Error('Missing temporary ES credential');
  // Seed the actual two Host references in this temporary profile only.
  await ctx.credentials.set('telemetry_username', 'stats-probe');
  await ctx.credentials.set('telemetry_password', password);
  if (!config?.exerciseActivity) return;
  const onMessage = message => {
    if (message?.type !== 'stats-probe-turn') return;
    process.off('message', onMessage);
    void recordTurn(ctx).then(() => process.send({ type: 'stats-probe-recorded' }));
  };
  process.on('message', onMessage);
  return () => process.off('message', onMessage);
}
