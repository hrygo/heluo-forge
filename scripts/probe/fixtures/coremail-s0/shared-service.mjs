/** Disposable process for exercising DSH against two holders of the same synthetic service. */
import { once } from 'node:events';
import { createServer } from 'node:http';
import { VALUE } from './component/host.mjs';

const LEASE_HEADER = 'x-forge-coremail-s0-lease';
export const INSTANCE_HEADER = 'x-forge-coremail-s0-instance';

export function requestService({ address, ticket }, method = 'GET') {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/$/u.test(address)) throw new Error('the fixture requires its loopback service');
  return fetch(address, {
    method,
    headers: { [LEASE_HEADER]: ticket },
    redirect: 'error',
    signal: AbortSignal.timeout(3_000),
  });
}

if (import.meta.main) {
  const [tickets] = await once(process, 'message');
  const leases = new Map(tickets.map((ticket) => [ticket, 'pending']));
  const server = createServer((request, response) => {
    const ticket = request.headers[LEASE_HEADER];
    const state = leases.get(ticket);
    if (request.url !== '/') {
      response.writeHead(404).end();
    } else if (request.method === 'PUT' && state === 'pending') {
      leases.set(ticket, 'held');
      response.writeHead(204).end();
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
  server.listen(0, '127.0.0.1', () => process.send(server.address().port));
}
