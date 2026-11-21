# Tab Send

Chrome extension (Manifest V3, load unpacked, no build step) that sends the current tab's contents to a configured HTTP endpoint with
a typed message (the counterpart API contract: POST /tabsend/message).

## Install

1. `chrome://extensions` → Developer mode → **Load unpacked** → select
   `extension/`.
2. Get the endpoint token from whoever operates the API (the same
   value its service reads from its environment).
3. Open the extension's options page, paste the token, set the API
   base to your deployment's address, hit **Save**, then **Test
   connection** (it calls `GET /tabsend/health`).
4. The keyboard shortcut (default Ctrl+Shift+M, and rebindable at
   `chrome://extensions/shortcuts`) and the toolbar button both open the
   same compose popup.

Credentials live in `chrome.storage.local` only — nothing is committed
and nothing leaves the profile except requests to the API.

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
HTML, unaltered" uploads the page's serialized HTML to s2 (capability
URL) and links it in the delivered message; the cleaned text is always
sent as well. "Send to a new side chat" starts a fresh the endpoint side chat
(a new UUID per send); unchecked, the message lands in the main chat.

## Files

- `manifest.json` — MV3; permissions: `activeTab`, `scripting`,
  `storage`, `tabs`; host permissions for `https://mail.google.com/*`
  (the print-view helper tab) and `https://api.example.com/*`.
- `popup.html/js` — compose UI: message textarea, required preview pane,
  HTML + side-chat checkboxes, send with visible errors.
- `capture.js` — capture rules + Gmail print-view extraction (also
  required by the node tests).
- `config.js` — options read/write, health check.
- `options.html/js` — API base + token, test connection.
- `vendor/Readability.js` — Mozilla Readability 0.6.0, vendored.

## Tests

- `tests/test-capture.js` — node tests for the capture helpers
  (Gmail hash parsing, print URL building, block text extraction,
  print-view extraction against a fixture). `npm test` (jsdom).
- `tests/e2e.sh` — full browser e2e in a throwaway Chrome profile via
  CDP (`Extensions.loadUnpacked`; command-line `--load-extension` is
  dead on branded Chrome — see the project notes). Maps
  `mail.google.com` to a local HTTPS server so the Gmail print-view
  path runs end to end against a fake print view, including the
  login fall-through. Nothing touches Connor's real profile.

## Debugging

Open `popup.html?captureTabId=<tab id>` as a regular tab to compose
against a specific tab without using the popup.
