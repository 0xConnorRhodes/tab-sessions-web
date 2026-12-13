# Tab Sessions web

OneTab-style saved tab groups in CouchDB: a Flask web view plus the
Tab Sessions Chrome extension.

Two components that share one workflow:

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

## Tests

- `tests/` — pytest suite for the web package (fakes only).

## License

MIT; see `LICENSE`.
