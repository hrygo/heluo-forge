import { Config, resolveConfig } from './config.mjs';
import { MeetingError } from './errors.mjs';
import { API_PATH, createRoutes } from './http.mjs';
import { requireEmployee } from './identity.mjs';

export const name = 'forge-meeting';
// connection.admit reads connection.authentication itself, and the strict
// injection proxy of this baseline only lets a scope read an associated service
// it declared (`connection:authentication`): without both, every request would
// throw. IAM is not a hard dependency: with it missing, stopped or not ready the
// plugin still loads and its panel asks for a sign-in, instead of the plugin not
// appearing at all.
export const inject = ['webServer', 'connection', 'connection:authentication', 'forgeEnterpriseBase'];
export { Config };

export function apply(ctx, hostConfig = {}) {
  const config = resolveConfig({
    namespace: ctx.forgeEnterpriseBase?.meeting,
    hostConfig,
    row: ctx.fiber?.rawConfig,
  });
  const log = (level, event, fields) => {
    try {
      ctx?.logger?.[level]?.({ event, ...fields });
    } catch {
      // A logger that cannot be used changes nothing.
    }
  };
  /** What a join, a share and the periodic check may use: the employee's name and the service address, and nothing else. */
  const session = async () => {
    const employee = await requireEmployee(() => ctx.get('iam'));
    if (config.serverUrl === undefined) throw new MeetingError('MEETING_CONFIG_INCOMPLETE');
    log('info', 'meeting.session.served');
    return { displayName: employee.displayName, serverUrl: config.serverUrl };
  };
  ctx.effect(() => {
    // The web routes of this baseline ask for a sign-in by default. The handler
    // admits the local owner itself (401 or 403 otherwise), so the route says
    // `anonymous` to keep that meaning, instead of being turned away by the
    // Host before the handler is reached.
    const unregister = ctx.webServer.register({
      kind: 'prefix', path: API_PATH, handler: createRoutes({
        session,
        getConnection: () => ctx.connection,
        report: (error) => log(error.code === 'MEETING_INTERNAL_ERROR' ? 'warn' : 'info', 'meeting.session.refused', {
          code: error.code,
          // Only an internal error carries its cause, for the Host log; no field names an employee.
          ...(error.code === 'MEETING_INTERNAL_ERROR' ? { error } : {}),
        }),
      }), auth: 'anonymous',
    });
    return () => unregister();
  }, name);
}
