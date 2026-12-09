import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const types = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.md', 'text/markdown; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'], ['.pdf', 'application/pdf'],
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'], ['.webp', 'image/webp'], ['.svg', 'image/svg+xml'],
]);
const idPattern = /^[a-f0-9-]{36}$/u;

function filename(segment) {
  try {
    const name = decodeURIComponent(segment ?? '');
    if (name && name !== '.' && name !== '..' && !/[\\/\u0000-\u001f\u007f]/u.test(name)) return name;
  } catch (error) {
    if (!(error instanceof URIError)) throw error;
  }
}

export async function startFileServer({ directory, host = '127.0.0.1', port = 0, publicBaseUrl } = {}) {
  directory ??= await mkdtemp(join(tmpdir(), 'xiaoyuan-files-'));
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const server = createServer((request, response) => {
    void serve(request, response).catch(() => {
      if (response.headersSent) response.destroy();
      else response.writeHead(500).end();
    });
  });

  async function serve(request, response) {
    // Parse the raw path so an escaped dot segment cannot be normalized into a different route.
    const [, prefix, first, second, ...extra] = (request.url ?? '').split('?')[0].split('/');
    if (prefix !== 'files' || extra.length > 0) return response.writeHead(404).end();
    if (request.method === 'POST' && second === undefined) {
      const name = filename(first);
      if (!name) return response.writeHead(400).end();
      const id = randomUUID();
      const folder = join(directory, id);
      await mkdir(folder, { mode: 0o700 });
      try {
        await pipeline(request, createWriteStream(join(folder, name), { flags: 'wx', mode: 0o600 }));
      } catch (error) {
        await rm(folder, { recursive: true, force: true });
        throw error;
      }
      const link = new URL(`/files/${id}/${encodeURIComponent(name)}`, publicBaseUrl ?? url);
      response.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify({ url: link.href }));
      return;
    }
    if (request.method !== 'GET' || !idPattern.test(first ?? '')) return response.writeHead(404).end();
    const name = filename(second);
    if (!name) return response.writeHead(404).end();
    const path = join(directory, first, name);
    let info;
    try { info = await stat(path); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (!info?.isFile()) return response.writeHead(404).end();
    response.writeHead(200, {
      'content-type': types.get(extname(name).toLowerCase()) ?? 'application/octet-stream',
      'content-length': info.size,
      'x-content-type-options': 'nosniff',
    });
    await pipeline(createReadStream(path), response);
  }

  server.listen(port, host);
  await once(server, 'listening');
  const address = server.address();
  const url = `http://${address.family === 'IPv6' ? `[${address.address}]` : address.address}:${address.port}`;
  return {
    url,
    async close() {
      if (!server.listening) return;
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    host: { type: 'string', default: '127.0.0.1' }, port: { type: 'string', default: '8787' },
    directory: { type: 'string' }, 'public-base-url': { type: 'string' },
  } });
  const server = await startFileServer({ ...values, port: Number(values.port), publicBaseUrl: values['public-base-url'] });
  console.log(`小原文件测试服务已监听 ${server.url}`);
}
