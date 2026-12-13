#!/bin/bash
# Runs the Tab Send extension browser e2e in a throwaway Chrome
# profile; tears everything down afterwards. Nothing here touches
# a real browser profile.
set -euo pipefail
cd "$(dirname "$0")"

TMP=/tmp/tabsend-e2e
sudo -n true 2>/dev/null || true
rm -rf "$TMP"
mkdir -p "$TMP/profile"

# self-signed cert for the fake mail.google.com (mapped via host-resolver-rules)
openssl req -x509 -newkey rsa:2048 -keyout "$TMP/key.pem" -out "$TMP/cert.pem" \
  -days 1 -nodes -subj "/CN=mail.google.com" 2>/dev/null

python3 e2e-server.py &
MOCK_PID=$!
cleanup() {
  kill $MOCK_PID $CHROME_PID 2>/dev/null || true
  sleep 1
  rm -rf "$TMP" 2>/dev/null || true
}
trap cleanup EXIT
sleep 0.7

google-chrome \
  --headless=new \
  --user-data-dir="$TMP/profile" \
  --remote-debugging-port=9334 \
  --enable-unsafe-extension-debugging \
  --host-resolver-rules="MAP mail.google.com 127.0.0.1:8901" \
  --ignore-certificate-errors \
  --no-first-run \
  --no-default-browser-check \
  --disable-gpu \
  about:blank >/dev/null 2>&1 &
CHROME_PID=$!

# wait for the devtools endpoint AND the local servers
for i in $(seq 1 50); do
  if curl -s http://127.0.0.1:9334/json/version >/dev/null 2>&1      && curl -sk https://127.0.0.1:8901/select.html >/dev/null 2>&1      && curl -s http://127.0.0.1:8902/mock/requests >/dev/null 2>&1; then break; fi
  sleep 0.2
done

NODE_TLS_REJECT_UNAUTHORIZED=0 node e2e.js
