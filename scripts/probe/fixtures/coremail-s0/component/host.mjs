import { randomUUID } from 'node:crypto';

export const name = 'forge-coremail-s0-component';
export const inject = ['shellEnv', 'tools', 'webServer'];
export const TOOL = 'forge_coremail_s0_fixture';
export const SHELL_MARKER = 'DSH_FORGE_COREMAIL_S0_SESSION';
export const ROUTE = '/api/forge-coremail-s0-fixture';
export const GRANT_HEADER = 'x-forge-coremail-s0-grant';
export const VALUE = 'synthetic-grant-accepted';
export const EXPECTED_FAILURE = 'synthetic failure after resource attachment';
let pending;

/** Queue a synthetic grant for the next in-memory load in this probe process. */
export function prepare(owner, { failAfterResource = false, readValue = () => VALUE, release } = {}) {
  if (!owner) throw new TypeError('fixture requires an owning Agent');
  let active = true;
  const grant = {
    calls: 0,
    failAfterResource,
    readValue,
    ticket: randomUUID(),
    granted: () => active,
    withdraw: () => { active = false; },
    release,
    allows: (agent) => active && agent === owner,
    use(agent) {
      if (!grant.allows(agent)) throw new Error('synthetic grant unavailable');
      grant.calls += 1;
      return readValue();
    },
  };
  pending = grant;
  return grant;
}

export function apply(ctx) {
  const grant = pending;
  pending = undefined;
  if (!grant?.granted()) throw new Error('fixture started without a grant');
  if (grant.release) {
    ctx.effect(() => async () => {
      grant.withdraw();
      await grant.release();
    });
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: ROUTE,
    async resource(request) {
      if (!grant.granted() || request.headers.get(GRANT_HEADER) !== grant.ticket) {
        return new Response('', { status: 403 });
      }
      return new Response(await grant.readValue());
    },
  }));
  if (grant.failAfterResource) throw new Error(EXPECTED_FAILURE);
  ctx.tools.register({
    name: TOOL,
    description: 'Synthetic Forge lifecycle fixture',
    parameters: { type: 'object', additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: (_args, execution) => grant.use(execution?.agent),
  });
  ctx.shellEnv.register({
    name,
    variables: { [SHELL_MARKER]: { description: 'Synthetic marker scoped to the fixture owner' } },
    resolve: (execution) => grant.allows(execution?.agent) ? { [SHELL_MARKER]: VALUE } : {},
  });
}
