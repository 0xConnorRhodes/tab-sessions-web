# Tab Send

Chrome extension (Manifest V3, load unpacked, no build step) that
sends the current tab's contents to your configured HTTP endpoint
with a typed message. The endpoint contract it expects is at the
bottom of the repo README (`/tabsend/health`, `/tabsend/message`).

## Install

1. `chrome://extensions` → Developer mode → **Load unpacked** → select
   `tab_send/extension/`.
2. Get the endpoint token from whoever operates your endpoint (the
   same value its service reads from its environment).
3. Open the extension's options page, set the endpoint's base URL,
   paste the token, hit **Save** (saving requests the host permission
   for that origin), then **Test connection** (it calls
   `GET /tabsend/health`).
4. The keyboard shortcut (default Ctrl+Shift+M, and rebindable at
   `chrome://extensions/shortcuts`) and the toolbar button both open
   the same compose popup.

Credentials live in `chrome.storage.local` only — nothing is
committed and nothing leaves the profile except requests to the
endpoint you configured.

## What gets captured

All capture happens locally in the page, in priority order:

1. **Selection** — text selected on the page, exactly, nothing else.
2. **Gmail thread** — with a thread open on mail.google.com, the popup
   opens Gmail's own print view (`?view=pt`) in a background tab,
   extracts the whole expanded thread (sender + date header before each
   message), and closes the helper tab. No thread open, or the print
   view can't be produced (login page, unknown layout) → rule 3.
3. **Readability** — vendored Mozilla Readability extract of the article.
4. **Fallback** — `document.body.innerText`.

`chrome://` and other non-http(s) pages are skipped with a notice.

The preview pane shows the exact captured text, its kind, and its
character count before anything is sent. "Also attach the page's raw
HTML, unaltered" includes the page's serialized HTML in the POST body
(the endpoint can store or link it as it likes); the cleaned text is
always sent as well. "Send to a new conversation" flags the message
with `new_chat: true` for the endpoint to interpret.

## Files

- `manifest.json` — MV3; permissions: `activeTab`, `scripting`,
  `storage`, `tabs`; host permission for `https://mail.google.com/*`
  (the print-view helper tab) and an optional host permission for the
  endpoint origin you configure.
- `popup.html/js` — compose UI: message textarea, required preview pane,
  HTML + new-conversation checkboxes, send with visible errors.
- `capture.js` — capture rules + Gmail print-view extraction (also
  required by the node tests).
- `config.js` — options read/write, health check, the runtime origin
  permission.
- `options.html/js` — endpoint base + token, test connection.
- `vendor/Readability.js` — Mozilla Readability 0.6.0, vendored.

## Tests

- `tests/test-capture.js` — node tests for the capture helpers
  (Gmail hash parsing, print URL building, block text extraction,
  print-view extraction against a fixture). `npm test` (jsdom).
- `tests/e2e.sh` — full browser e2e in a throwaway Chrome profile via
  CDP (`Extensions.loadUnpacked`; command-line `--load-extension` is
  dead on branded Chrome). Maps `mail.google.com` to a local HTTPS
  server so the Gmail print-view path runs end to end against a fake
  print view, including the login fall-through. Nothing touches a
  real browser profile.

## Debugging

Open `popup.html?captureTabId=<tab id>` as a regular tab to compose
against a specific tab without using the popup.
