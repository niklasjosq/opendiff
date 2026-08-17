#!/usr/bin/env python3
"""Static file server for redline (Python 3 flavour).

`python3 -m http.server` is not quite enough: it guesses `.mjs` and
`.webmanifest` types from the system MIME registry, which on some machines
serves ES modules as `text/plain` and makes the browser refuse to run them.
This server ships its own MIME table, binds to loopback only, picks a free
port, and prints `REDLINE_PORT=<port>` on the first line so `start.sh` can
find out where it landed.

Usage: python3 scripts/serve.py [--root DIR] [--port N] [--host H]
"""

import argparse
import os
import socketserver
import sys
from http.server import HTTPServer, SimpleHTTPRequestHandler
from urllib.parse import unquote

MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/vnd.microsoft.icon",
    ".wasm": "application/wasm",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".pdf": "application/pdf",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".odt": "application/vnd.oasis.opendocument.text",
    ".pfb": "application/octet-stream",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".icc": "application/vnd.iccprofile",
    ".bcmap": "application/octet-stream",
}

DEFAULT_PORT = 8137
PORT_ATTEMPTS = 60


class Server(HTTPServer):
    """An HTTPServer that starts immediately.

    `HTTPServer.server_bind` looks the host up in reverse DNS to fill in
    `server_name`. On a machine behind a VPN — or with any slow resolver —
    that lookup can take half a minute, during which the launcher looks
    hung and the app looks broken. We only ever serve loopback and never
    use `server_name`, so the lookup is skipped.
    """

    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


class Handler(SimpleHTTPRequestHandler):
    #: Filled in by main(); the address the server was told to bind.
    allowed_host = "127.0.0.1"

    def guess_type(self, path):
        _, ext = os.path.splitext(str(path).lower())
        return MIME.get(ext, "application/octet-stream")

    def host_allowed(self):
        """Only answer requests addressed to this machine.

        Without this, any web page the developer visits could point a hostname
        it controls at 127.0.0.1 and read the served directory through the
        browser — DNS rebinding.
        """
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].strip("[]").lower()
        return host in ("localhost", "127.0.0.1", "::1", self.allowed_host)

    def send_head(self):
        if not self.host_allowed():
            self.send_error(403, "Forbidden")
            return None
        # Nothing beginning with a dot is part of the app, and `.git` in
        # particular holds the remote URL — which for many people carries a
        # token.
        path = self.path.split("?", 1)[0].split("#", 1)[0]
        if any(part.startswith(".") and part != "." for part in unquote(path).split("/")):
            self.send_error(403, "Forbidden")
            return None
        return super().send_head()

    def end_headers(self):
        # Dev server: never let the browser HTTP-cache a file we just edited.
        # (The service worker's Cache Storage is unaffected, so offline tests
        # still exercise the real thing.)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Service-Worker-Allowed", "/")
        super().end_headers()

    def log_message(self, fmt, *args):
        if "--quiet" not in sys.argv:
            sys.stderr.write("  %s\n" % (fmt % args))


def bind(host, port):
    """Return an HTTPServer on `port`, or on the first free port after it."""
    first_error = None
    for candidate in range(port, port + PORT_ATTEMPTS):
        try:
            return Server((host, candidate), Handler)
        except OSError as err:
            first_error = err
            continue
    raise SystemExit(f"redline: no free port in {port}..{port + PORT_ATTEMPTS}: {first_error}")


def main():
    parser = argparse.ArgumentParser(add_help=True)
    parser.add_argument("--root", default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT") or DEFAULT_PORT))
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--quiet", action="store_true")
    args = parser.parse_args()

    # SimpleHTTPRequestHandler serves the process' working directory.
    os.chdir(args.root)

    Handler.allowed_host = args.host
    server = bind(args.host, args.port)
    port = server.server_address[1]
    print(f"REDLINE_PORT={port}", flush=True)
    print(f"redline: serving {args.root} at http://{args.host}:{port}/", file=sys.stderr, flush=True)
    if args.host not in ("127.0.0.1", "localhost", "::1"):
        print(
            f"redline: WARNING - bound to {args.host}, so this folder is readable "
            "by anyone who can reach this machine.",
            file=sys.stderr,
            flush=True,
        )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
