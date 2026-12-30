import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { build } from '../tools/build.js';
import { handle } from '../src/api.js';
import { runtime } from './provider.js';
// Each entry both permits a static file extension and sets its response type.
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
// Serve the built site and adapt Node HTTP requests to the shared Fetch API handler.
async function serve(req, res, provider) {
  try {
    // Resolve relative URLs and check the caller against the port the server actually bound.
    const port = req.socket.localPort;
    // Construct a loopback base from the bound port, independent of the supplied Host header.
    const base = 'http://127.0.0.1:' + port;
    // Resolve the path once before choosing the API or static file handler.
    const url = new URL(req.url, base);
    if (
      !['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host) ||
      (req.headers.origin && ![base, 'http://localhost:' + port].includes(req.headers.origin))
    ) {
      res.writeHead(403).end();
      return;
    }
    // Disable caching and MIME sniffing for both pages and API responses.
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
    if (url.pathname.startsWith('/api/')) {
      // Carry connection loss into the model calls through the request signal.
      const disconnect = new AbortController();
      // Ignore normal closes after Node has finished writing the response.
      res.once('close', () => {
        if (!res.writableFinished) disconnect.abort();
      });
      // Buffer the small action history and track its size in bytes before decoding.
      const chunks = [];
      // Count raw bytes across chunks so the request limit also applies to streamed bodies.
      let bytes = 0;
      // Check each chunk before retaining it, even when the client omitted Content-Length.
      for await (const c of req) {
        bytes += c.length;
        if (bytes > 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(c);
      }
      // Pass the request and the server's fixed provider to the shared API handler.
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
      // Flush headers early so the browser can read progress while both model paths run.
      if (r.headers.get('Content-Type')?.startsWith('application/x-ndjson')) {
        res.flushHeaders();
        await pipeline(Readable.fromWeb(r.body), res);
      } else {
        res.end(Buffer.from(await r.arrayBuffer()));
      }
      return;
    }
    // Map the homepage to the index and validate the asset path before reading from dist.
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!/^[a-z0-9._/-]+$/i.test(name) || name.includes('..') || !types[extname(name)])
      throw Error();
    // Resolve the file relative to this module so the launch directory does not matter.
    const file = await readFile(new URL('../dist/' + name, import.meta.url));
    res.writeHead(200, { ...headers, 'Content-Type': types[extname(name)] + '; charset=utf-8' });
    res.end(file);
  } catch {
    // After headers go out, a broken stream can only be closed.
    if (res.destroyed) return;
    if (res.headersSent) res.destroy();
    else res.writeHead(404).end('Not found');
  }
}

// Let callers inject a provider and choose the listening port, including in offline tests.
export function createLocalServer(provider) {
  // Route every request through the same provider for the lifetime of this server.
  return createServer((req, res) => serve(req, res, provider));
}

// Build and bind only when this file is the entry point.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await build();
  // Choose the model once and read the local port override before starting the server.
  const provider = await runtime(process.env);
  // A port override allows multiple local demo instances to run independently.
  const port = Number(process.env.PORT || 8787);
  // Listen on loopback and report the URL and model once the socket is ready.
  createLocalServer(provider).listen(port, '127.0.0.1', () =>
    console.log('Loan Proof · http://127.0.0.1:' + port + ' · ' + provider.model),
  );
}
