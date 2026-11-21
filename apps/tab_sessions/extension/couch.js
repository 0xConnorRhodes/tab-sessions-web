// Shared CouchDB client for the Tab Sessions extension. Used by both the
// background service worker (module import) and the extension page.
//
// Credentials live in chrome.storage.local, entered once on the options
// page. Nothing is hard-coded: the repo must never contain a CouchDB
// credential.

export const DB_NAME = "tabs";
export const DEFAULT_COUCH_URL = "https://db.example.com";

const STORAGE_KEYS = ["couchUrl", "couchUser", "couchPassword"];

export class CouchError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function b64(str) {
  // UTF-8-safe base64 for the Basic auth header.
  return btoa(String.fromCharCode(...new TextEncoder().encode(str)));
}

export async function getConfig() {
  const stored = await chrome.storage.local.get(STORAGE_KEYS);
  return {
    couchUrl: (stored.couchUrl || DEFAULT_COUCH_URL).replace(/\/+$/, ""),
    couchUser: stored.couchUser || "",
    couchPassword: stored.couchPassword || "",
  };
}

export function configComplete(cfg) {
  return Boolean(cfg.couchUser && cfg.couchPassword);
}

async function request(path, opts = {}, retried = false) {
  const cfg = await getConfig();
  if (!configComplete(cfg)) {
    // Distinguishable from network/auth failures: callers guide the user
    // to the options page instead of surfacing a raw error.
    const err = new CouchError(
      "CouchDB credentials are not set",
      0
    );
    err.notConfigured = true;
    throw err;
  }
  const headers = { Accept: "application/json" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  headers.Authorization = `Basic ${b64(`${cfg.couchUser}:${cfg.couchPassword}`)}`;
  const resp = await fetch(`${cfg.couchUrl}/${DB_NAME}${path}`, {
    method: opts.method || (opts.body !== undefined ? "POST" : "GET"),
    headers,
    body: opts.body,
    credentials: "omit",
  });
  if (resp.status === 401) {
    throw new CouchError("CouchDB rejected the credentials", 401);
  }
  if (!resp.ok) {
    let detail = "";
    try {
      detail = (await resp.json()).error || "";
    } catch {
      // non-JSON body
    }
    if (resp.status === 409 && !retried) {
      throw new CouchError("conflict", 409);
    }
    throw new CouchError(
      `CouchDB ${resp.status}${detail ? ` (${detail})` : ""}`,
      resp.status
    );
  }
  if (resp.status === 204) return null;
  return resp.json();
}

export async function checkConnection() {
  return request("/", {}, true); // GET /<db> — db info incl. doc_count
}

export async function listGroups() {
  const data = await request("/_all_docs?include_docs=true");
  return data.rows
    .map((row) => row.doc)
    .filter((doc) => doc && doc.type === "tab-group")
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

export function getGroup(id) {
  return request(`/${encodeURIComponent(id)}`, {}, true);
}

export async function createGroup(doc) {
  // PUT with a client-generated id so the caller knows the group's id
  // before the write resolves.
  const result = await request(`/${encodeURIComponent(doc._id)}`, {
    method: "PUT",
    body: JSON.stringify(doc),
  });
  doc._rev = result.rev;
  return doc;
}

// Resolves the current rev itself, so a delete after a concurrent
// edit elsewhere still lands. A 404 means the group is already gone.
export async function deleteGroup(id, rev) {
  if (!rev) {
    const doc = await request(`/${encodeURIComponent(id)}`, {}, true);
    rev = doc._rev;
  }
  return request(
    `/${encodeURIComponent(id)}?rev=${encodeURIComponent(rev)}`,
    { method: "DELETE" }
  );
}

// Read-modify-write with a bounded retry on revision conflicts (the
// extension page and the web view can edit the same doc).
export async function mutateGroup(id, mutator, attempts = 5) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    const doc = await getGroup(id);
    if (!doc || doc.type !== "tab-group") {
      throw new CouchError("group is gone", 404);
    }
    const outcome = mutator(doc);
    if (outcome === null) return null; // mutator aborted the write
    try {
      const result = await request(`/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(doc),
      });
      doc._rev = result.rev;
      return doc;
    } catch (err) {
      lastErr = err;
      if (err.status !== 409) throw err;
    }
  }
  throw lastErr;
}

// Remove one entry by URL (URLs are unique within a group thanks to
// save-time dedup). Returns false when the entry is no longer there.
export function removeTab(doc, url) {
  const idx = doc.tabs.findIndex((t) => t.url === url);
  if (idx === -1) return false;
  doc.tabs.splice(idx, 1);
  return true;
}

// -------------------------------------------------------------- doc shape

// OneTab-style default group label: "2026/11/17 3:49 PM".
export function oneTabLabel(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  let h = date.getHours();
  const ampm = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  const min = String(date.getMinutes()).padStart(2, "0");
  return `${y}/${m}/${d} ${h}:${min} ${ampm}`;
}

export function newGroupDoc(tabEntries) {
  const now = new Date();
  return {
    _id: crypto.randomUUID(),
    type: "tab-group",
    name: oneTabLabel(now),
    created_at: now.toISOString(),
    tabs: tabEntries, // [{title, url, favicon}] in capture order
  };
}

// Google's favicon service, same source OneTab uses. A plain URL works
// identically in the extension page and on tabs.example.com, with
// no per-page capture step at save time.
export function faviconUrl(pageUrl) {
  let host;
  try {
    host = new URL(pageUrl).hostname;
  } catch {
    return null;
  }
  return `https://www.google.com/s2/favicons?domain=${host}&sz=32`;
}
