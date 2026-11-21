// Tab Sessions — background service worker.
//
// Toolbar click: save every saveable tab in the current window into a
// new CouchDB group, then open/focus the extension page — unless the
// options setting (chrome.storage.local `clickAction`) is "show", in
// which case the click only opens/focuses the page. Context menu (on
// the toolbar button): send only this tab, send all tabs from all
// windows, open the Tab Sessions page (no save).
//
// Pinned tabs are never saved and never closed. chrome:// and other
// non-http(s)/file URLs cannot be captured — they stay open and are
// left out of the group. Duplicate URLs collapse within a save, first
// occurrence wins, order preserved.

import { createGroup, faviconUrl, newGroupDoc } from "./couch.js";

const SAVEABLE_SCHEMES = new Set(["http:", "https:", "file:", "ftp:"]);

chrome.action.onClicked.addListener(async (activeTab) => {
  const { clickAction } = await chrome.storage.local.get({ clickAction: "save" });
  if (clickAction === "show") {
    await openPage();
  } else {
    await saveWindow(activeTab.windowId);
  }
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "tabs-send-this-tab",
      title: "Tab Sessions: send only this tab",
      contexts: ["action"],
    });
    chrome.contextMenus.create({
      id: "tabs-send-all-windows",
      title: "Tab Sessions: send all tabs from all windows",
      contexts: ["action"],
    });
    chrome.contextMenus.create({
      id: "tabs-open-page",
      title: "Tab Sessions: open the Tab Sessions page",
      contexts: ["action"],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "tabs-send-this-tab") {
    if (tab) saveCapture([tab]);
  } else if (info.menuItemId === "tabs-send-all-windows") {
    saveAllWindows();
  } else if (info.menuItemId === "tabs-open-page") {
    openPage();
  }
});

function isSaveable(tab) {
  if (!tab || tab.pinned || !tab.url) return false;
  let protocol;
  try {
    protocol = new URL(tab.url).protocol;
  } catch {
    return false;
  }
  return SAVEABLE_SCHEMES.has(protocol);
}

// Dedupe entries by exact URL within the save; first occurrence wins.
// Every saveable tab is closed after the write, duplicates included —
// the group keeps one entry per URL (OneTab behavior).
function capture(tabList) {
  const seen = new Set();
  const entries = [];
  const savedTabIds = [];
  for (const tab of tabList) {
    if (!isSaveable(tab)) continue;
    savedTabIds.push(tab.id);
    if (seen.has(tab.url)) continue;
    seen.add(tab.url);
    entries.push({
      title: tab.title || tab.url,
      url: tab.url,
      favicon: faviconUrl(tab.url),
    });
  }
  return { entries, savedTabIds };
}

export async function saveWindow(windowId) {
  const tabs = await chrome.tabs.query({ windowId });
  await saveCapture(tabs);
}

async function saveAllWindows() {
  const windows = await chrome.windows.getAll({ populate: true });
  const tabs = windows.flatMap((w) => w.tabs);
  await saveCapture(tabs);
}

export async function saveCapture(tabList) {
  const { entries, savedTabIds } = capture(tabList);
  if (entries.length === 0) {
    await flashBadge("0");
    return;
  }
  const doc = newGroupDoc(entries);
  try {
    await createGroup(doc);
  } catch (err) {
    if (err.notConfigured) {
      // Nothing was saved, nothing will be closed. Guide to setup.
      await flashBadge("!");
      await chrome.runtime.openOptionsPage();
      return;
    }
    throw err;
  }
  await flashBadge(String(entries.length));
  // Open the page BEFORE closing saved tabs so a window holding only
  // saved tabs never empties out and disappears.
  await openPage();
  const closable = savedTabIds.filter((id) => id != null);
  if (closable.length > 0) {
    try {
      await chrome.tabs.remove(closable);
    } catch {
      // A tab may already be gone (user closed it mid-save); leave the rest.
    }
  }
}

// Opens the extension page or focuses it if already open. Used by the
// save flows and by the "open the Tabs page" context-menu item (which
// saves nothing).
export async function openPage() {
  const url = chrome.runtime.getURL("page.html");
  const existing = await chrome.tabs.query({ url });
  if (existing.length > 0) {
    const target = existing[0];
    await chrome.tabs.update(target.id, { active: true });
    await chrome.windows.update(target.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url, active: true });
}

let badgeTimer = null;
async function flashBadge(text) {
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color: "#6c5ce7" });
  clearTimeout(badgeTimer);
  badgeTimer = setTimeout(() => {
    chrome.action.setBadgeText({ text: "" });
  }, 2000);
}
