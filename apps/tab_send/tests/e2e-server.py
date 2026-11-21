#!/usr/bin/env python3
"""Local servers for the Tab Send extension e2e (run by e2e.sh).

- HTTPS on 127.0.0.1:8901 with a self-signed cert: Chrome maps
  mail.google.com here (--host-resolver-rules), so the test pages live
  on an origin the extension has host permissions for — exactly what
  the real popup needs for chrome.scripting.executeScript. Also serves
  a fake Gmail print view for the helper-tab path.
- HTTP on 127.0.0.1:8902: the mock tabsend API; records every POST
  body and answers CORS (the extension origin isn't allow-listed on
  the real API's CORS middleware — the real API works because the
  extension has its host permission).

# Requires: nothing beyond the stdlib
"""

import json
import os
import ssl
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

PAGES_DIR = Path(__file__).parent / "pages"
CERT_DIR = Path(os.environ.get("TABSEND_E2E_DIR", "/tmp/tabsend-e2e"))
RECORD = CERT_DIR / "requests.jsonl"
HTTPS_PORT = 8901
HTTP_PORT = 8902


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "content-type, x-tabsend-token")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _json(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self._cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(200)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        raw = self.path.split("#")[0]
        path = raw.split("?")[0]
        if path in ("/mock/tabsend/health", "/tabsend/health"):
            self._json(200, {"ok": True, "token_configured": True, "gadget_socket_present": False})
            return
        if path == "/mock/requests":
            lines = RECORD.read_text().splitlines() if RECORD.exists() else []
            self._json(200, [json.loads(l) for l in lines])
            return
        # fake Gmail print view: /mail/u/<n>/?view=pt&search=all&th=<id>
        if path.startswith("/mail/u/") and "view=pt" in raw:
            if "th=loginthreadAbCd" in raw:
                page = PAGES_DIR / "gmail-print-login.html"
            else:
                page = PAGES_DIR / "gmail-print-view.html"
            self._serve_page(page, path)
            return
        self._serve_page(PAGES_DIR / path.lstrip("/"), path)

    def _serve_page(self, page, path):
        if str(page) and page.is_file():
            data = page.read_bytes()
            ctype = "text/html; charset=utf-8" if page.suffix == ".html" else "application/octet-stream"
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path not in ("/mock/tabsend/message", "/tabsend/message"):
            self.send_error(404)
            return
        length = int(self.headers.get("Content-Length", 0))
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = {"_unparseable": raw.decode(errors="replace")}
        RECORD.parent.mkdir(parents=True, exist_ok=True)
        with RECORD.open("a") as fh:
            fh.write(json.dumps({"headers": dict(self.headers), "body": parsed}) + "\n")
        self._json(200, {"status": "sent", "session_id": None, "s2_url": None, "message_bytes": length})

    def log_message(self, fmt, *args):
        pass


def main():
    CERT_DIR.mkdir(parents=True, exist_ok=True)
    httpd = ThreadingHTTPServer(("127.0.0.1", HTTP_PORT), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    httpsd = ThreadingHTTPServer(("127.0.0.1", HTTPS_PORT), Handler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(CERT_DIR / "cert.pem", CERT_DIR / "key.pem")
    httpsd.socket = ctx.wrap_socket(httpsd.socket, server_side=True)
    httpsd.serve_forever()


if __name__ == "__main__":
    main()
