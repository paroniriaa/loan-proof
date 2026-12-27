import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { build } from '../tools/build.js';
import { handle } from '../src/api.js';
import { runtime } from './provider.js';
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
async function serve(req, res, provider) {
  try {
    const port = req.socket.localPort;
    const base = 'http://127.0.0.1:' + port;
    const url = new URL(req.url, base);
    if (
      !['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host) ||
      (req.headers.origin && ![base, 'http://localhost:' + port].includes(req.headers.origin))
    ) {
      res.writeHead(403).end();
      return;
    }
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (url.pathname.startsWith('/api/')) {
      const disconnect = new AbortController();
      res.once('close', () => {
        if (!res.writableFinished) disconnect.abort();
      });
      const chunks = [];
      let bytes = 0;
      for await (const c of req) {
        bytes += c.length;
        if (bytes > 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(c);
      }
      const r = await handle(
        new Request(url, {
          method: req.method,
          body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
          headers: { 'Accept-Language': req.headers['accept-language'] ?? '' },
          signal: disconnect.signal,
        }),
        provider,
      );
      res.writeHead(r.status, { ...headers, ...Object.fromEntries(r.headers) });
      if (r.headers.get('Content-Type')?.startsWith('application/x-ndjson')) {
        res.flushHeaders();
        await pipeline(Readable.fromWeb(r.body), res);
      } else {
        res.end(Buffer.from(await r.arrayBuffer()));
      }
      return;
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!/^[a-z0-9._/-]+$/i.test(name) || name.includes('..') || !types[extname(name)])
      throw Error();
    const file = await readFile(new URL('../dist/' + name, import.meta.url));
    res.writeHead(200, { ...headers, 'Content-Type': types[extname(name)] + '; charset=utf-8' });
    res.end(file);
  } catch {
    if (res.destroyed) return;
    if (res.headersSent) res.destroy();
    else res.writeHead(404).end('Not found');
  }
}

export function createLocalServer(provider) {
  return createServer((req, res) => serve(req, res, provider));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await build();
  const provider = await runtime(process.env);
  const port = Number(process.env.PORT || 8787);
  createLocalServer(provider).listen(port, '127.0.0.1', () =>
    console.log('Loan Proof · http://127.0.0.1:' + port + ' · ' + provider.model),
  );
}
