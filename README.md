# Tab Sessions web

OneTab-style saved tab groups in CouchDB: a Flask web view plus the
Tab Sessions and Tab Send Chrome extensions.

Three components that share one workflow:

- **`src/tab_sessions_web/`** — a read-and-cleanup web view over the
  CouchDB database of saved tab groups: list groups newest-first,
  search tab titles and URLs, delete a whole group or a single entry.
  It ships as a Flask blueprint package for a shared web-tools host:
  the host calls `tab_sessions_web.register(app, url_prefix)` and
  serves the tool at that prefix behind its own SSO. The browser never
  sees CouchDB; all database access is server-side.
- **`tab_sessions/extension/`** — a Chrome extension (Manifest V3,
  load unpacked, no build step) that saves the tabs of a window or of
  all windows as one group document, with the OneTab flow of closing
  what it saved and restoring groups back into tabs later (restore,
  restore in new window, restore and keep, rename, delete).
- **`tab_send/extension/`** — a Chrome extension (Manifest V3) that
  sends the current tab's contents, with a typed message, to a
  configured HTTP endpoint. Capture runs locally in the page: exact
  selection first, then a Gmail thread through Gmail's own print view,
  then a Readability article extract, then page text. A preview pane
  shows exactly what will be sent before anything leaves the browser.

The web view and the Tab Sessions extension share one document
schema: one CouchDB document per group, `type: "tab-group"`, carrying
a display name, the original creation timestamp, and an ordered array
of `{title, url, favicon}` entries. Both sides deduplicate URLs within
a group, and both sides can edit the same documents (the extension
retries on revision conflicts; a web-view single-entry delete carries
the entry's URL as a guard and returns 409 when the group changed
under it).

## Components and setup

### The web view (Flask package)

Python 3.11+ with [uv](https://docs.astral.sh/uv/). The package has
no built-in addresses, users, or credentials: CouchDB credentials are
required configuration and it refuses to construct without them.
`env.example` shows the shape:

- `TAB_SESSIONS_WEB_COUCH_USER`, `TAB_SESSIONS_WEB_COUCH_PASSWORD`
  (required): CouchDB credentials. Use a scoped user that is a member
  of the tab-groups database only, never a server admin.
- `TAB_SESSIONS_WEB_COUCH_URL` (optional, default the local CouchDB
  address).
- `TAB_SESSIONS_WEB_DB` (optional, default `tabs`).

To serve it standalone for development:

```sh
uv run flask --app "tab_sessions_web:create_app()" run
```

or mount it from a bigger host with `register(app, url_prefix)`.
Tests run against fakes only:

```sh
uv run pytest -q
```

### The Tab Sessions extension

1. Chrome, `chrome://extensions`, enable Developer mode, **Load
   unpacked**, select `tab_sessions/extension/`.
2. Open the extension's options page and set your CouchDB URL, a
   username and a password for a database member of your tab-groups
   database. **Test connection**, then **Save**. Credentials live in
   `chrome.storage.local` only; nothing is committed anywhere.
3. The toolbar button saves the current window's tabs; the
   right-click menu adds save-all-windows and show-page-only, and the
   options page can make a plain toolbar click only show the page.

### The Tab Send extension

Tab Send sends to whatever HTTP endpoint you run that implements the
small contract it expects:

- `GET /tabsend/health` with header `x-tabsend-token: <token>`,
  answering `{"ok": true, ...}`.
- `POST /tabsend/message` with the same header and a JSON body:
  `message`, `page_title`, `page_url`, `capture_kind`
  (`selection` | `gmail` | `readability` | `fallback`),
  `captured_text`, optional `raw_html`, and `new_chat` (a boolean the
  endpoint is free to interpret). It answers non-2xx with an optional
  JSON `detail` string that the popup shows.

1. Chrome, `chrome://extensions`, enable Developer mode, **Load
   unpacked**, select `tab_send/extension/`.
2. Open the extension's options page and set your endpoint's base URL
   and token. **Test connection**, then **Save**. The endpoint's
   origin is requested as an optional host permission when you save.
3. The toolbar button (default shortcut Ctrl+Shift+M) opens the
   compose popup: type a message, check the preview, send. Optional
   checkboxes attach the page's raw HTML and mark the message as a
   new conversation on the endpoint side.

## Tests

- `tests/` — pytest suite for the web package (fakes only).
- `tab_send/tests/` — node tests for the Tab Send capture helpers
  (`npm install && npm test`, jsdom), plus `e2e.sh`: a full browser
  e2e in a throwaway Chrome profile via CDP, with `mail.google.com`
  mapped to a local HTTPS server so the Gmail print-view path runs
  end to end against a fake print view. Nothing touches a real
  browser profile.

## License

MIT; see `LICENSE`.
