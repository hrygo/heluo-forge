/** Disposable process for exercising DSH against two holders of the same synthetic service. */
import { once } from 'node:events';
import { createServer } from 'node:http';
import { VALUE } from './component/host.mjs';

export const LEASE_HEADER = 'x-forge-coremail-s0-lease';
export const INSTANCE_HEADER = 'x-forge-coremail-s0-instance';
export const SESSION_HEADER = 'x-forge-coremail-s0-session';

export function requestService({ address, ticket }, method = 'GET', { timeoutMs = 3_000, sessionId } = {}) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/$/u.test(address)) throw new Error('the fixture requires its loopback service');
  const headers = { [LEASE_HEADER]: ticket };
  if (sessionId !== undefined) headers[SESSION_HEADER] = sessionId;
  return fetch(address, {
    method,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
}

if (import.meta.main) {
  const [initial] = await once(process, 'message');
  const { tickets, delayedTicket } = Array.isArray(initial) ? { tickets: initial } : initial;
  const leases = new Map(tickets.map((ticket) => [ticket, 'pending']));
  let delayedResponse;
  const server = createServer((request, response) => {
    const ticket = request.headers[LEASE_HEADER];
    const state = leases.get(ticket);
    if (request.url !== '/') {
      response.writeHead(404).end();
    } else if (request.method === 'PUT' && state === 'pending') {
      leases.set(ticket, 'held');
      if (ticket === delayedTicket) {
        delayedResponse = response;
        response.once('close', () => { delayedResponse = undefined; });
        process.send({ type: 'lease-response-held' }, (error) => {
          if (error) response.destroy();
        });
      } else {
        response.writeHead(204).end();
      }
    } else if (request.method === 'GET' && state === 'held') {
      response.writeHead(200, { [INSTANCE_HEADER]: String(process.pid) }).end(VALUE);
    } else if (request.method === 'DELETE' && state === 'held') {
      leases.set(ticket, 'released');
      response.writeHead(204).end();
      if ([...leases.values()].every((value) => value === 'released')) {
        server.close(() => process.disconnect());
      }
    } else {
      response.writeHead(403).end();
    }
  });
  if (delayedTicket !== undefined) {
    process.on('message', (message) => {
      if (message?.type !== 'release-lease-response' || delayedResponse === undefined) return;
      const response = delayedResponse;
      delayedResponse = undefined;
      response.writeHead(204).end();
    });
    process.once('disconnect', () => {
      server.close();
      server.closeAllConnections();
    });
  }
  server.listen(0, '127.0.0.1', () => process.send(server.address().port));
}
