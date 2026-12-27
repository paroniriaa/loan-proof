import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { build } from '../tools/build.js';
import { handle } from '../src/api.js';
import { runtime } from './provider.js';
await build();
const port = Number(process.env.PORT || 8787);
const provider = await runtime(process.env);
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
createServer(async (req, res) => {
  try {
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
      const chunks = [];
      for await (const c of req) {
        chunks.push(c);
        if (Buffer.concat(chunks).length > 1024) {
          res.writeHead(413).end();
          return;
        }
      }
      const r = await handle(
        new Request(url, {
          method: req.method,
          body: req.method === 'POST' ? Buffer.concat(chunks) : undefined,
        }),
        provider,
      );
      res.writeHead(r.status, { ...headers, ...Object.fromEntries(r.headers) });
      res.end(Buffer.from(await r.arrayBuffer()));
      return;
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!/^[a-z0-9._/-]+$/i.test(name) || name.includes('..') || !types[extname(name)]) throw Error();
    const file = await readFile(new URL('../dist/' + name, import.meta.url));
    res.writeHead(200, { ...headers, 'Content-Type': types[extname(name)] + '; charset=utf-8' });
    res.end(file);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, '127.0.0.1', () =>
  console.log('Loan Proof · http://127.0.0.1:' + port + ' · ' + provider.model),
);
