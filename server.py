#!/usr/bin/env python3
"""Local backend for the Nepali Calendar web app.

Serves the app and stores automatic/manual backups of the app's
IndexedDB + localStorage data under ./backups/.

Run:  python server.py [port] [--lan]   (default port 8777, localhost only)
      --lan binds 0.0.0.0 so phones/other PCs on your network can reach it
      (enter this PC's LAN IP in the app's "Backup server address" field).
Open: http://localhost:8777
"""

import json
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(__file__).resolve().parent
BACKUP_DIR = ROOT / "backups"
KEEP = 60  # newest backups to retain
MAX_BODY = 50 * 1024 * 1024  # 50 MB safety cap

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
}


def backup_files():
    if not BACKUP_DIR.exists():
        return []
    files = [p for p in BACKUP_DIR.glob("backup-*.json") if p.is_file()]
    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return files


def prune():
    for old in backup_files()[KEEP:]:
        try:
            old.unlink()
        except OSError:
            pass


class Handler(BaseHTTPRequestHandler):
    server_version = "NepaliCalendar/1.0"
    protocol_version = "HTTP/1.1"

    # ---------- helpers ----------
    def _send(self, code, body=b"", ctype="application/json; charset=utf-8"):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, code, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False))

    def _path(self):
        p = unquote(urlparse(self.path).path)
        # normalise and keep inside ROOT
        rel = p.lstrip("/") or "index.html"
        target = (ROOT / rel).resolve()
        try:
            target.relative_to(ROOT)
        except ValueError:
            return None
        return target

    # ---------- routing ----------
    def do_OPTIONS(self):
        self._send(204)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            return self._json(200, {"ok": True, "app": "npcal", "time": int(time.time())})
        if path == "/api/backups":
            return self._json(200, {
                "backups": [
                    {
                        "name": p.name,
                        "created": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(p.stat().st_mtime)),
                        "mtime": int(p.stat().st_mtime),
                        "size": p.stat().st_size,
                    }
                    for p in backup_files()
                ]
            })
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
            if not target.is_file():
                return self._json(404, {"error": "not found"})
            return self._send(200, target.read_bytes(), "application/json; charset=utf-8")
        # static file
        target = self._path()
        if target is None or not target.is_file():
            # SPA-ish fallback: any unknown non-api path -> index.html
            if not path.startswith("/api/"):
                target = ROOT / "index.html"
            if target is None or not target.is_file():
                return self._json(404, {"error": "not found"})
        ctype = MIME.get(target.suffix.lower(), "application/octet-stream")
        try:
            self._send(200, target.read_bytes(), ctype)
        except OSError:
            self._json(500, {"error": "read failed"})

    def do_POST(self):
        path = urlparse(self.path).path
        if path != "/api/backup":
            return self._json(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            return self._json(413, {"error": "bad or too-large body"})
        body = self.rfile.read(length)
        try:
            payload = json.loads(body.decode("utf-8"))
        except Exception:
            return self._json(400, {"error": "invalid JSON"})
        if not isinstance(payload, dict) or payload.get("app") != "npcal":
            return self._json(400, {"error": "not an npcal backup"})
        BACKUP_DIR.mkdir(exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        target = BACKUP_DIR / f"backup-{stamp}.json"
        # avoid same-second collisions
        n = 1
        while target.exists():
            target = BACKUP_DIR / f"backup-{stamp}-{n}.json"
            n += 1
        try:
            target.write_bytes(body)
            (BACKUP_DIR / "latest.json").write_bytes(body)
        except OSError as e:
            return self._json(500, {"error": f"write failed: {e}"})
        prune()
        self._json(200, {"ok": True, "name": target.name, "size": len(body), "count": len(backup_files())})

    def log_message(self, fmt, *args):
        # quieter logs: only API calls and errors
        msg = fmt % args
        if "/api/" in msg or "code 4" in msg or "code 5" in msg:
            sys.stderr.write("%s - %s\n" % (self.address_string(), msg))


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    lan = "--lan" in sys.argv[1:]
    port = int(args[0]) if args else 8777
    host = "0.0.0.0" if lan else "127.0.0.1"
    srv = ThreadingHTTPServer((host, port), Handler)
    print(f"Nepali Calendar server running at http://localhost:{port}" + (" (LAN)" if lan else ""))
    print(f"Backups folder: {BACKUP_DIR}")
    print("Press Ctrl+C to stop.")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()


if __name__ == "__main__":
    main()
