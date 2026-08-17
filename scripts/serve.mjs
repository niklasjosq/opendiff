#!/usr/bin/env node
/**
 * Static file server for redline (Node flavour) — the fallback used by
 * `start.sh` when no `python3` is on PATH, and a perfectly good dev server in
 * its own right.
 *
 * Mirrors scripts/serve.py: loopback only, explicit MIME table (so `.mjs`
 * modules and `.webmanifest` are served with types browsers accept), first free
 * port from 8137 upwards, and `REDLINE_PORT=<port>` printed on stdout so the
 * launcher knows where to point the browser.
 *
 * Usage: node scripts/serve.mjs [--root DIR] [--port N] [--host H] [--quiet]
 */

import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/vnd.microsoft.icon',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.icc': 'application/vnd.iccprofile',
  '.bcmap': 'application/octet-stream',
};

const DEFAULT_PORT = 8137;
const PORT_ATTEMPTS = 60;

function parseArgs(argv) {
  const here = fileURLToPath(new URL('.', import.meta.url));
  const opts = {
    root: resolve(here, '..'),
    port: Number(process.env.PORT) || DEFAULT_PORT,
    host: '127.0.0.1',
    quiet: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') opts.root = resolve(argv[++i]);
    else if (arg === '--port') opts.port = Number(argv[++i]);
    else if (arg === '--host') opts.host = argv[++i];
    else if (arg === '--quiet') opts.quiet = true;
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));

/** Resolve a request path inside the served root, or null if it escapes. */
function resolvePath(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]);
  } catch {
    return null;
  }
  const rel = normalize(decoded).replace(/^(\.\.[/\\])+/, '');
  // Nothing beginning with a dot is part of the app, and `.git` in particular
  // holds the remote URL — which for many people carries a token.
  if (rel.split(/[/\\]/).some((part) => part.startsWith('.') && part !== '.')) return null;
  const full = join(opts.root, rel);
  if (full !== opts.root && !full.startsWith(opts.root + sep)) return null;
  return full;
}

/**
 * Only answer requests addressed to this machine by name or loopback address.
 *
 * Without this, any web page the developer visits could point a hostname it
 * controls at 127.0.0.1 and read the served directory through the browser —
 * DNS rebinding. The check costs one string comparison.
 */
function hostAllowed(host) {
  if (!host) return false;
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return name === 'localhost' || name === '127.0.0.1' || name === '::1' || name === opts.host;
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method Not Allowed');
  if (!hostAllowed(req.headers.host)) return send(res, 403, 'Forbidden');

  let path = resolvePath(req.url || '/');
  if (!path) return send(res, 403, 'Forbidden');

  try {
    let info = await stat(path);
    if (info.isDirectory()) {
      path = join(path, 'index.html');
      info = await stat(path);
    }
    const headers = {
      'Content-Type': MIME[extname(path).toLowerCase()] || 'application/octet-stream',
      'Content-Length': String(info.size),
      'Cache-Control': 'no-store',
      'Service-Worker-Allowed': '/',
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    createReadStream(path).pipe(res);
    if (!opts.quiet) process.stderr.write(`  GET ${req.url} 200\n`);
  } catch {
    if (!opts.quiet) process.stderr.write(`  GET ${req.url} 404\n`);
    send(res, 404, 'Not Found');
  }
});

let attempt = 0;
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && attempt < PORT_ATTEMPTS) {
    server.listen(opts.port + ++attempt, opts.host);
    return;
  }
  process.stderr.write(`redline: ${err.message}\n`);
  process.exit(1);
});

server.listen(opts.port, opts.host, () => {
  const { port } = server.address();
  process.stdout.write(`REDLINE_PORT=${port}\n`);
  process.stderr.write(`redline: serving ${opts.root} at http://${opts.host}:${port}/\n`);
  if (opts.host !== '127.0.0.1' && opts.host !== 'localhost' && opts.host !== '::1') {
    process.stderr.write(
      `redline: WARNING — bound to ${opts.host}, so this folder is readable by anyone who can reach this machine.\n`,
    );
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close();
    process.exit(0);
  });
}
