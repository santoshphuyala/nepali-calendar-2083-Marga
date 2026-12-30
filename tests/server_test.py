#!/usr/bin/env python3
"""Integration tests for the local backup server (standard library only)."""

import concurrent.futures
import http.client
import json
import stat
import tempfile
import threading
import unittest
from pathlib import Path

import server


class BackupServerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.old_backup_dir = server.BACKUP_DIR
        server.BACKUP_DIR = Path(self.temp.name) / "backups"
        self.httpd, self.token = server.make_server("127.0.0.1", 0, token="test-token")
        self.port = self.httpd.server_address[1]
        self.httpd.RequestHandlerClass.allowed_origins = {
            f"http://127.0.0.1:{self.port}", "https://app.example"
        }
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=3)
        server.BACKUP_DIR = self.old_backup_dir
        self.temp.cleanup()

    def request(self, method, path, body=None, token=None, origin=None):
        headers = {}
        if token is not None:
            headers["Authorization"] = "Bearer " + token
        if origin is not None:
            headers["Origin"] = origin
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        connection.request(method, path, body=body, headers=headers)
        response = connection.getresponse()
        data = response.read()
        result = response.status, dict(response.getheaders()), data
        connection.close()
        return result

    def test_static_allowlist_and_bearer_auth(self):
        status, _, _ = self.request("GET", "/server.py")
        self.assertEqual(status, 404)
        status, _, body = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn(b"Nepali", body)
        status, _, _ = self.request("GET", "/api/health")
        self.assertEqual(status, 401)
        status, _, _ = self.request("GET", "/api/health", token="wrong")
        self.assertEqual(status, 401)
        status, _, body = self.request("GET", "/api/health", token=self.token)
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["ok"])

    def test_authenticated_backup_round_trip_and_cors(self):
        payload = {"app": "npcal", "kind": "server-backup", "data": {"items": []}}
        status, _, body = self.request("POST", "/api/backup", payload, token=self.token)
        self.assertEqual(status, 200, body)
        files = list(server.BACKUP_DIR.glob("backup-*.json"))
        self.assertEqual(len(files), 1)
        self.assertEqual(stat.S_IMODE(files[0].stat().st_mode), 0o600)
        status, _, body = self.request("GET", "/api/backup/latest", token=self.token)
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["data"]["items"], [])
        status, _, _ = self.request("GET", "/api/backup/latest", token=self.token,
                                    origin="https://evil.example")
        self.assertEqual(status, 403)
        status, headers, _ = self.request("OPTIONS", "/api/backup", origin="https://app.example")
        self.assertEqual(status, 204)
        self.assertEqual(headers.get("Access-Control-Allow-Origin"), "https://app.example")
        self.assertNotEqual(headers.get("Access-Control-Allow-Origin"), "*")

    def test_invalid_backup_is_rejected(self):
        status, _, _ = self.request("POST", "/api/backup", {"app": "other"}, token=self.token)
        self.assertEqual(status, 400)
        status, _, _ = self.request("POST", "/api/backup", {"app": "npcal", "data": []}, token=self.token)
        self.assertEqual(status, 400)

    def test_wildcard_origin_is_rejected(self):
        with self.assertRaises(ValueError):
            server.normalize_origin("*")
        with self.assertRaises(ValueError):
            server.normalize_origin("https://user:pass@app.example")
        status, headers, _ = self.request("GET", "/api/health", token=self.token,
                                         origin="https://evil.example")
        self.assertEqual(status, 403)
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    def test_null_origin_requires_explicit_opt_in(self):
        status, _, _ = self.request("GET", "/api/health", token=self.token, origin="null")
        self.assertEqual(status, 403)
        handler = self.httpd.RequestHandlerClass
        old_origins = handler.allowed_origins
        handler.allowed_origins = set(old_origins) | {"null"}
        try:
            status, headers, _ = self.request("GET", "/api/health", token=self.token, origin="null")
            self.assertEqual(status, 200)
            self.assertEqual(headers.get("Access-Control-Allow-Origin"), "null")
            status, _, _ = self.request("GET", "/api/health", origin="null")
            self.assertEqual(status, 401)
        finally:
            handler.allowed_origins = old_origins
        self.assertEqual(server.normalize_origin("null", allow_null=True), "null")
        with self.assertRaises(ValueError):
            server.normalize_origin("null")

    def test_unicode_token_and_head(self):
        handler = self.httpd.RequestHandlerClass
        old_token = handler.token
        handler.token = "tökén-token"
        try:
            status, headers, body = self.request("HEAD", "/api/health", token=handler.token)
            self.assertEqual(status, 200)
            self.assertEqual(body, b"")
            self.assertGreater(int(headers["Content-Length"]), 0)
            status, _, _ = self.request("GET", "/api/health", token="wrong")
            self.assertEqual(status, 401)
        finally:
            handler.token = old_token
        status, headers, body = self.request("HEAD", "/", token=None)
        self.assertEqual(status, 200)
        self.assertEqual(body, b"")
        self.assertGreater(int(headers["Content-Length"]), 0)

    def test_backup_and_static_symlinks_are_not_served(self):
        server.BACKUP_DIR.mkdir(parents=True)
        outside = Path(self.temp.name) / "outside.json"
        outside.write_text('{"private": true}', encoding="utf-8")
        link = server.BACKUP_DIR / "backup-20260101-000000.json"
        link.symlink_to(outside)
        status, _, _ = self.request("GET", f"/api/backup/{link.name}", token=self.token)
        self.assertEqual(status, 404)
        status, _, _ = self.request("GET", "/api/backup/latest", token=self.token)
        self.assertEqual(status, 404)

        old_root = server.ROOT
        old_public_files = server.PUBLIC_FILES
        try:
            static_root = Path(self.temp.name) / "static"
            static_root.mkdir()
            (static_root / "index.html").symlink_to(outside)
            server.ROOT = static_root
            server.PUBLIC_FILES = {"/": "index.html"}
            status, _, _ = self.request("GET", "/")
            self.assertEqual(status, 404)
        finally:
            server.ROOT = old_root
            server.PUBLIC_FILES = old_public_files

    def test_concurrent_backups_do_not_collide_or_corrupt(self):
        payloads = [{"app": "npcal", "kind": "server-backup",
                     "data": {"sequence": sequence}} for sequence in range(8)]
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(payloads)) as pool:
            results = list(pool.map(
                lambda payload: self.request("POST", "/api/backup", payload, token=self.token),
                payloads,
            ))
        self.assertTrue(all(status == 200 for status, _, _ in results), results)
        files = list(server.BACKUP_DIR.glob("backup-*.json"))
        self.assertEqual(len(files), len(payloads))
        sequences = {json.loads(path.read_text(encoding="utf-8"))["data"]["sequence"]
                     for path in files}
        self.assertEqual(sequences, set(range(len(payloads))))
        latest = json.loads((server.BACKUP_DIR / "latest.json").read_text(encoding="utf-8"))
        self.assertIn(latest["data"]["sequence"], sequences)


if __name__ == "__main__":
    unittest.main()
