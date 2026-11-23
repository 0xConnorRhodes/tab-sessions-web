# Tab Sessions — Chrome extension

OneTab-style tab groups backed by CouchDB (database `tabs`). Chrome
only, Manifest V3, plain static files — no build step. Code name
`tab_sessions`; the web view package keeps its name.

## Install (load unpacked)

1. Chrome → `chrome://extensions` → enable Developer mode.
2. "Load unpacked" → select **this folder**
   (the repo's extension folder — load it straight from the checkout,
   never a copy, so updates land with a git pull + reload).
3. Open the extension's **Options**: set the CouchDB username
   (from whoever runs your CouchDB deployment; do not print or commit
   them anywhere). Set the server URL to your deployment's address.
   Hit "Test connection" to confirm, then Save. Also pick what a
   toolbar icon click does (save the window, or just show the page;
   default is save).

Note: the folder rename from apps/tabs changes the unpacked extension
id, which clears chrome.storage.local — re-enter the credentials once
after switching to the new folder.

## Use

- Toolbar button: save every saveable tab in the current window into a
  new group, then open this extension's page — unless Options is set
  to "Just show the Tab Sessions page", in which case it only
  opens/focuses the page.
- Right-click the toolbar button: "save window" (save this window's
  tabs as a session), "save all windows" (save every window's tabs as
  one session), "display tabs page" (open the page, no save).
- If CouchDB credentials are not set, saves never touch the database
  or close tabs: the extension page shows a banner with an "Open
  options" button, and save actions open the options page directly.
- Pinned tabs are never saved or closed. chrome:// and similar pages
  are skipped (they stay open). Duplicate URLs collapse within one
  save.
- Extension page: search, per-group restore / restore in new window /
  restore and keep / rename / delete session, per-tab click-to-restore
  and × to remove without opening. Normal restore deletes what it
  opened from CouchDB; "restore and keep" leaves the group.

## Files

- `manifest.json` — MV3; host permission for
  `https://db.example.com/*`, permissions tabs/contextMenus/storage.
- `background.js` — service worker: save flows, context menus, the
  click-action setting.
- `couch.js` — shared CouchDB client (basic auth from
  `chrome.storage.local`; credentials are entered once in Options and
  never live in the repo).
- `page.html/js/css` — the group list (OneTab-like).
- `options.html/js` — credential setup and the click-action choice.

## Document schema

See changelog.org — one doc per group in the `tabs` database:
`type: "tab-group"`, `name` (renamable display name), `created_at`
(ISO, preserved forever), `tabs` (ordered `{title, url, favicon}`).
