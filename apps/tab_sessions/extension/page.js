// Tabs — extension page (the OneTab-like group list).
//
// Reads and writes CouchDB directly. Newest groups first; each group
// shows its name (default: OneTab-style "YYYY/MM/DD H:MM AM/PM" label),
// its creation date/time (from created_at, always displayed even after
// a rename), and its tab count.

import {
  deleteGroup,
  listGroups,
  mutateGroup,
  removeTab,
} from "./couch.js";

const groupsEl = document.getElementById("groups");
const searchEl = document.getElementById("search");
const summaryEl = document.getElementById("summary");
const bannerEl = document.getElementById("banner");
const emptyEl = document.getElementById("empty");

let groups = [];

async function refresh() {
  try {
    groups = await listGroups();
    showBanner(null);
  } catch (err) {
    groups = [];
    showBanner(err);
  }
  render();
}

function showBanner(err) {
  if (!err) {
    bannerEl.classList.add("hidden");
    bannerEl.textContent = "";
    return;
  }
  bannerEl.textContent = "";
  const text = document.createElement("span");
  if (err.notConfigured) {
    text.textContent = "CouchDB credentials are not set. ";
    const btn = document.createElement("button");
    btn.id = "banner-open-options";
    btn.textContent = "Open options";
    btn.addEventListener("click", () => chrome.runtime.openOptionsPage());
    bannerEl.append(text, btn);
  } else {
    const msg = err.message || String(err);
    text.textContent = msg + (msg.includes("options") ? "" : " — retry in a moment.");
    bannerEl.appendChild(text);
  }
  bannerEl.classList.remove("hidden");
}

// Full created date+time for the meta line, e.g. "Mon Nov 17, 2026, 3:49 PM".
function createdDisplay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || "";
  return d.toLocaleString(undefined, {
    weekday: "short",
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function entryMatches(entry, q) {
  return (
    (entry.title || "").toLowerCase().includes(q) ||
    entry.url.toLowerCase().includes(q)
  );
}

function render() {
  const q = searchEl.value.trim().toLowerCase();
  groupsEl.textContent = "";
  let tabCount = 0;
  let shownGroups = 0;

  for (const group of groups) {
    const visibleTabs = q
      ? group.tabs.filter((t) => entryMatches(t, q))
      : group.tabs;
    if (visibleTabs.length === 0 && q) continue;
    shownGroups++;
    tabCount += visibleTabs.length;
    groupsEl.appendChild(groupEl(group, visibleTabs, Boolean(q)));
  }

  emptyEl.classList.toggle("hidden", shownGroups > 0);
  emptyEl.textContent = q && shownGroups === 0
    ? `No matches for “${searchEl.value.trim()}”`
    : "No saved tab groups. Click the Tab Sessions toolbar button to save the current window.";
  const totalTabs = groups.reduce((n, g) => n + g.tabs.length, 0);
  summaryEl.textContent = q
    ? `${tabCount} matching of ${totalTabs} tabs in ${groups.length} groups`
    : `${totalTabs} tabs in ${groups.length} groups`;
}

function groupEl(group, visibleTabs, searching) {
  const el = document.createElement("div");
  el.className = "group";

  // Header: name, created date/time, tab count. Click toggles actions.
  const head = document.createElement("div");
  head.className = "group-head";
  const name = document.createElement("span");
  name.className = "group-name untouched";
  name.textContent = group.name || "(unnamed)";
  const meta = document.createElement("span");
  meta.className = "group-meta";
  meta.textContent =
    `${createdDisplay(group.created_at)} · ${visibleTabs.length}` +
    (searching ? ` match${visibleTabs.length === 1 ? "" : "es"}` : " tabs");
  // Always-visible on the header itself, so dropping a whole session
  // never requires discovering the hidden actions row.
  const del = document.createElement("button");
  del.className = "group-del";
  del.textContent = "delete session";
  del.addEventListener("click", (ev) => {
    ev.stopPropagation(); // not the header's click-to-toggle
    deleteWholeGroup(group);
  });
  head.append(name, meta, del);
  head.addEventListener("click", () => {
    if (el.classList.contains("renaming")) return;
    el.classList.toggle("open");
  });
  el.appendChild(head);

  const actions = document.createElement("div");
  actions.className = "group-actions";
  actions.appendChild(actionButton("restore", () => restoreGroup(group, false)));
  actions.appendChild(
    actionButton("restore in new window", () => restoreGroup(group, true))
  );
  actions.appendChild(actionButton("restore and keep", () => restoreGroup(group, false, true)));
  actions.appendChild(actionButton("rename", () => startRename()));
  el.appendChild(actions);

  const renameRow = document.createElement("div");
  renameRow.className = "rename-row";
  const input = document.createElement("input");
  input.type = "text";
  input.value = group.name;
  const saveBtn = document.createElement("button");
  saveBtn.textContent = "Save";
  const cancelBtn = document.createElement("button");
  cancelBtn.textContent = "Cancel";
  saveBtn.addEventListener("click", () => {
    renameGroup(group, input.value.trim())
      .then(() => {
        el.classList.remove("renaming");
        return refresh();
      })
      .catch((err) => showBanner(err));
  });
  cancelBtn.addEventListener("click", () => {
    el.classList.remove("renaming");
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") saveBtn.click();
    if (ev.key === "Escape") el.classList.remove("renaming");
  });
  renameRow.append(input, saveBtn, cancelBtn);
  el.appendChild(renameRow);

  function startRename() {
    el.classList.add("renaming");
    input.focus();
    input.select();
  }

  const list = document.createElement("ul");
  list.className = "tabs";
  for (const entry of visibleTabs) {
    list.appendChild(tabEl(group, entry));
  }
  el.appendChild(list);
  return el;
}

function actionButton(label, onClick, danger = false) {
  const btn = document.createElement("button");
  btn.textContent = label;
  if (danger) btn.className = "danger";
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    onClick().catch((err) => showBanner(err));
  });
  return btn;
}

// Delete that tolerates the group already being gone (deleted in the
// web view or another window at the same moment).
function deleteGroupQuiet(id) {
  return deleteGroup(id).catch((err) => {
    if (err.status !== 404) throw err;
  });
}

async function deleteWholeGroup(group) {
  if (!confirm(`Delete group "${group.name}" (${group.tabs.length} tabs)?`)) {
    return;
  }
  await deleteGroupQuiet(group._id);
  await refresh();
}

function tabEl(group, entry) {
  const li = document.createElement("li");
  const img = document.createElement("img");
  if (entry.favicon) {
    img.src = entry.favicon;
  } else {
    img.src =
      "data:image/svg+xml," +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" fill="#ddd"/></svg>'
      );
  }
  img.loading = "lazy";
  img.alt = "";
  const link = document.createElement("a");
  link.href = entry.url;
  link.textContent = entry.title || entry.url;
  link.title = entry.url;
  link.addEventListener("click", (ev) => {
    ev.preventDefault();
    restoreOne(group, entry).catch((err) => showBanner(err));
  });
  const frag = document.createElement("span");
  frag.className = "url-frag";
  try {
    frag.textContent = new URL(entry.url).hostname;
  } catch {
    frag.textContent = "";
  }
  const del = document.createElement("button");
  del.textContent = "×";
  del.title = "Remove this entry without opening it";
  del.addEventListener("click", () => {
    removeOne(group, entry).catch((err) => showBanner(err));
  });
  li.append(img, link, frag, del);
  return li;
}

// ------------------------------------------------------------ actions

async function restoreGroup(group, newWindow, keep = false) {
  const urls = group.tabs.map((t) => t.url);
  if (urls.length === 0) {
    // Nothing left to open; still honour the delete side of a normal restore.
    if (!keep) await deleteGroupQuiet(group._id);
    await refresh();
    return;
  }
  if (newWindow) {
    await chrome.windows.create({ url: urls });
  } else {
    const win = await chrome.windows.getCurrent();
    const existing = await chrome.tabs.query({ windowId: win.id });
    const start = existing.length;
    for (let i = 0; i < urls.length; i++) {
      await chrome.tabs.create({
        windowId: win.id,
        url: urls[i],
        index: start + i,
        active: false,
      });
    }
  }
  if (!keep) await deleteGroupQuiet(group._id);
  await refresh();
}

async function restoreOne(group, entry) {
  await chrome.tabs.create({ url: entry.url });
  const updated = await mutateGroup(group._id, (doc) => {
    if (!removeTab(doc, entry.url)) return null; // already gone
  });
  // Spec: restoring a single tab deletes the group if it becomes empty.
  if (updated && updated.tabs.length === 0) {
    await deleteGroupQuiet(updated._id);
  }
  await refresh();
}

async function removeOne(group, entry) {
  const updated = await mutateGroup(group._id, (doc) => {
    if (!removeTab(doc, entry.url)) return null;
  });
  // A group emptied this way is deleted outright, like OneTab's empty groups.
  if (updated && updated.tabs.length === 0) {
    await deleteGroupQuiet(updated._id);
  }
  await refresh();
}

async function renameGroup(group, newName) {
  // Rename changes ONLY the name field; created_at is untouched.
  await mutateGroup(group._id, (doc) => {
    doc.name = newName || doc.name;
  });
}

searchEl.addEventListener("input", render);
window.addEventListener("focus", refresh);
document.addEventListener("visibilitychange", () => {
  // Covers the tab being switched back to (window focus alone misses
  // in-window tab switches).
  if (document.visibilityState === "visible") refresh();
});
refresh();
