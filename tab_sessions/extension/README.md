# Tab Sessions — Chrome extension

OneTab-style tab groups backed by CouchDB (database `tabs`). Chrome
only, Manifest V3, plain static files — no build step. Code name
`tab_sessions`; the web view package (`src/tab_sessions_web/`) reads
the same documents.

## Install (load unpacked)

1. Chrome → `chrome://extensions` → enable Developer mode.
2. "Load unpacked" → select **this folder**
   (`tab_sessions/extension/`). Load it straight from the checkout,
   never a copy, so updates land with a git pull + reload.
3. Open the extension's **Options**: set your CouchDB URL and a
   username/password for a user that is a member of the `tabs`
   database (a scoped member, never the admin; get them from whoever
   runs your CouchDB deployment). Saving asks for the host permission
   for that origin (the manifest cannot know it in advance). Hit
   "Test connection" to confirm, then Save. Also pick what a toolbar
   icon click does (save the window, or just show the page; default
   is save).

Credentials live in `chrome.storage.local` only — nothing is
committed and nothing leaves the profile except requests to your
CouchDB.

Note: moving the unpacked folder changes the unpacked extension id,
which clears `chrome.storage.local` — re-enter the credentials once
after moving the folder.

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

- `manifest.json` — MV3; permissions tabs/contextMenus/storage, plus
  an optional host permission for the CouchDB origin you configure.
- `background.js` — service worker: save flows, context menus, the
  click-action setting.
- `couch.js` — shared CouchDB client (basic auth from
  `chrome.storage.local`; credentials are entered once in Options and
  never live in the repo).
- `page.html/js/css` — the group list (OneTab-like).
- `options.html/js` — connection setup and the click-action choice.

## Document schema

See `CHANGELOG.org` (one level up) — one doc per group in the `tabs`
database: `type: "tab-group"`, `name` (renamable display name),
`created_at` (ISO, preserved forever), `tabs` (ordered
`{title, url, favicon}`). URLs are unique within a group (save-time
dedup); writes use read-modify-write with bounded retry on 409 so the
extension page and the web view can edit the same docs concurrently.
