#!/usr/bin/env python3
"""Local, authenticated backup server for Nepali Calendar.

Run:  python server.py [port] [--lan] [--allow-origin ORIGIN]
Default: http://127.0.0.1:8777 (loopback only)

The server prints a random bearer token on startup. Enter that token in the
app's Backup server settings; it is not part of the server URL. Set
NP_CAL_SERVER_TOKEN to use an existing token instead of generating one.
For an app opened as file://, pass --allow-origin null explicitly; the null
origin is never allowed implicitly. Only public app assets are served. Backup APIs require the
token, CORS is never wildcard, and backups are written with owner-only
permissions. --lan is an explicit opt-in for a trusted network; also provide
--allow-origin for the address used by the app.
"""

import argparse
import hmac
import json
import os
import re
import secrets
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent
BACKUP_DIR = Path(os.environ.get("NP_CAL_BACKUP_DIR", str(ROOT / "backups"))).resolve()
KEEP = 60
MAX_BODY = 50 * 1024 * 1024
BACKUP_WRITE_LOCK = threading.Lock()

# Do not turn this into a general static-file server. In particular, never
# serve server.py, .git, backups, dotfiles, or arbitrary user documents.
PUBLIC_FILES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/sw.js": "sw.js",
    "/manifest.webmanifest": "manifest.webmanifest",
    "/xlsx.full.min.js": "xlsx.full.min.js",
    "/icon-192.png": "icon-192.png",
    "/icon-512.png": "icon-512.png",
    "/icon.svg": "icon.svg",
}
MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
}


def backup_files():
    if not BACKUP_DIR.exists():
        return []
    files = [p for p in BACKUP_DIR.glob("backup-*.json")
             if p.is_file() and not p.is_symlink()]
    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return files


def prune():
    for old in backup_files()[KEEP:]:
        try:
            old.unlink()
        except OSError:
            pass


def atomic_write(path, body):
    """Write a backup without exposing a partially-written JSON document."""
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        os.chmod(path.parent, 0o700)
    except OSError:
        # Some platforms/filesystems do not implement POSIX modes.
        pass
    fd, temporary = tempfile.mkstemp(prefix=".npcal-", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(body)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            try:
                os.unlink(temporary)
            except OSError:
                pass


class Handler(BaseHTTPRequestHandler):
    server_version = "NepaliCalendar/2.0"
    protocol_version = "HTTP/1.1"
    token = ""
    allowed_origins = set()

    def _origin_allowed(self):
        origin = self.headers.get("Origin")
        # Requests without Origin are non-browser clients (curl, tests, etc.).
        return not origin or origin in self.allowed_origins

    def _authorized(self):
        authorization = self.headers.get("Authorization", "")
        supplied = authorization[7:] if authorization.startswith("Bearer ") else ""
        if not supplied:
            supplied = self.headers.get("X-NP-Cal-Token", "")
        if not supplied or not self.token:
            return False
        try:
            return hmac.compare_digest(supplied.encode("utf-8"), self.token.encode("utf-8"))
        except (AttributeError, UnicodeError):
            return False

    def _send(self, code, body=b"", ctype="application/json; charset=utf-8"):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Pragma", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        origin = self.headers.get("Origin")
        if origin and self._origin_allowed():
            # Reflect an explicitly configured origin; never use '*'.
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-NP-Cal-Token")
        self.end_headers()
        if self.command != "HEAD" and body:
            self.wfile.write(body)

    def _json(self, code, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False))

    def _api_allowed(self):
        if not self._origin_allowed():
            self._json(403, {"error": "origin not allowed"})
            return False
        if not self._authorized():
            self._json(401, {"error": "authentication required"})
            return False
        return True

    def do_OPTIONS(self):
        if not urlparse(self.path).path.startswith("/api/"):
            return self._json(404, {"error": "not found"})
        if not self._origin_allowed():
            return self._json(403, {"error": "origin not allowed"})
        self._send(204)

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        if path.startswith("/api/"):
            if not self._api_allowed():
                return
            if path == "/api/health":
                return self._json(200, {"ok": True, "app": "npcal", "time": int(time.time())})
            if path == "/api/backups":
                return self._json(200, {"backups": [{
                    "name": p.name,
                    "created": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(p.stat().st_mtime)),
                    "mtime": int(p.stat().st_mtime),
                    "size": p.stat().st_size,
                } for p in backup_files()]})
            if path == "/api/backup/latest":
                files = backup_files()
                if not files:
                    return self._json(404, {"error": "no backups yet"})
                try:
                    data = files[0].read_bytes()
                except OSError:
                    return self._json(500, {"error": "cannot read backup"})
                return self._send(200, data, "application/json; charset=utf-8")
            if path.startswith("/api/backup/"):
                name = path[len("/api/backup/"):]
                if not re.fullmatch(r"backup-[\w.-]+\.json", name):
                    return self._json(400, {"error": "bad name"})
                target = BACKUP_DIR / name
                if not target.is_file() or target.is_symlink():
                    return self._json(404, {"error": "not found"})
                try:
                    return self._send(200, target.read_bytes(), "application/json; charset=utf-8")
                except OSError:
                    return self._json(500, {"error": "cannot read backup"})
            return self._json(404, {"error": "not found"})

        # Exact allowlist only: no SPA fallback and no repository-root serving.
        relative = PUBLIC_FILES.get(path)
        if relative is None:
            return self._json(404, {"error": "not found"})
        candidate = ROOT / relative
        if candidate.is_symlink():
            return self._json(404, {"error": "not found"})
        target = candidate.resolve()
        try:
            target.relative_to(ROOT)
        except ValueError:
            return self._json(404, {"error": "not found"})
        if not target.is_file():
            return self._json(404, {"error": "not found"})
        try:
            self._send(200, target.read_bytes(), MIME.get(target.suffix.lower(), "application/octet-stream"))
        except OSError:
            self._json(500, {"error": "read failed"})

    # _send suppresses the response body for HEAD while preserving headers.
    do_HEAD = do_GET

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        if path != "/api/backup":
            return self._json(404, {"error": "not found"})
        if not self._api_allowed():
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            return self._json(413, {"error": "bad or too-large body"})
        body = self.rfile.read(length)
        try:
            payload = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return self._json(400, {"error": "invalid JSON"})
        if not isinstance(payload, dict) or payload.get("app") != "npcal":
            return self._json(400, {"error": "not an npcal backup"})
        if "data" in payload and not isinstance(payload["data"], dict):
            return self._json(400, {"error": "invalid backup data"})
        try:
            with BACKUP_WRITE_LOCK:
                BACKUP_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
                stamp = time.strftime("%Y%m%d-%H%M%S")
                target = BACKUP_DIR / f"backup-{stamp}.json"
                n = 1
                while target.exists():
                    target = BACKUP_DIR / f"backup-{stamp}-{n}.json"
                    n += 1
                atomic_write(target, body)
                atomic_write(BACKUP_DIR / "latest.json", body)
        except OSError:
            return self._json(500, {"error": "write failed"})
        prune()
        self._json(200, {"ok": True, "name": target.name, "size": len(body), "count": len(backup_files())})

    def log_message(self, fmt, *args):
        # Never log authorization headers or backup contents.
        msg = fmt % args
        if "/api/" in msg or "code 4" in msg or "code 5" in msg:
            sys.stderr.write("%s - %s\n" % (self.address_string(), msg))


def normalize_origin(value, allow_null=False):
    """Return an exact HTTP(S) origin; null requires an explicit opt-in."""
    if value == "null" and allow_null:
        # file:// documents use the serialized null origin. This is opt-in via
        # --allow-origin null; bearer authentication is still mandatory.
        return "null"
    if not isinstance(value, str) or not value or value in ("*", "null"):
        raise ValueError("origin must be an exact HTTP(S) origin, not '*' or null")
    origin = value.rstrip("/")
    parsed = urlparse(origin)
    if (parsed.scheme not in ("http", "https") or not parsed.netloc or
            parsed.username or parsed.password or parsed.path or
            parsed.query or parsed.fragment):
        raise ValueError("origin must not contain credentials, a path, query, or fragment")
    return origin


def make_server(host="127.0.0.1", port=8777, token=None, extra_origins=()):
    """Construct a server with isolated authentication and CORS settings."""
    configured = type("ConfiguredHandler", (Handler,), {})
    configured.token = token or os.environ.get("NP_CAL_SERVER_TOKEN") or secrets.token_urlsafe(32)
    if isinstance(extra_origins, str):
        extra_origins = (extra_origins,)
    # extra_origins is the explicit CLI/programmatic opt-in; null is accepted
    # only on this path, never implicitly for file:// documents.
    configured.allowed_origins = {normalize_origin(origin, allow_null=True) for origin in extra_origins}
    httpd = ThreadingHTTPServer((host, port), configured)
    actual_port = httpd.server_address[1]
    configured.allowed_origins.update({
        f"http://127.0.0.1:{actual_port}", f"http://localhost:{actual_port}",
        f"http://[::1]:{actual_port}",
    })
    return httpd, configured.token


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", nargs="?", type=int, default=8777)
    parser.add_argument("--lan", action="store_true", help="bind 0.0.0.0 (explicit trusted-network opt-in)")
    parser.add_argument("--allow-origin", action="append", default=[], help="exact browser origin, or null for file:// (repeatable)")
    args = parser.parse_args()
    host = "0.0.0.0" if args.lan else "127.0.0.1"
    try:
        server, token = make_server(host, args.port, extra_origins=args.allow_origin)
    except ValueError as error:
        parser.error(str(error))
    print(f"Nepali Calendar server running at http://localhost:{args.port}" + (" (LAN)" if args.lan else ""))
    if args.lan:
        print("For another device, also pass --allow-origin with the exact app origin (for example https://user.github.io).")
    print(f"Backups folder: {BACKUP_DIR}")
    print(f"Backup token: {token}")
    print("Enter this token in the app's Backup server settings. It is not stored in the URL.")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
