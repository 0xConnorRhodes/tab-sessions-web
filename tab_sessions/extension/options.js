// Tabs — options page. CouchDB connection into chrome.storage.local.
// No default server: the URL, user, and password all come from the
// user's own deployment.

import {
  DB_NAME,
  checkConnection,
  getConfig,
} from "./couch.js";

const urlEl = document.getElementById("couchUrl");
const userEl = document.getElementById("couchUser");
const passEl = document.getElementById("couchPassword");
const statusEl = document.getElementById("status");

function setStatus(text, ok) {
  statusEl.textContent = text;
  statusEl.className = ok ? "ok" : "err";
}

function selectedClickAction() {
  const checked = document.querySelector('input[name="clickAction"]:checked');
  return checked ? checked.value : "save";
}

function setClickAction(value) {
  const radio = document.querySelector(`input[name="clickAction"][value="${value}"]`);
  if (radio) radio.checked = true;
}

async function load() {
  const cfg = await getConfig();
  const { clickAction } = await chrome.storage.local.get({ clickAction: "save" });
  urlEl.value = cfg.couchUrl;
  userEl.value = cfg.couchUser;
  passEl.value = cfg.couchPassword;
  setClickAction(clickAction);
}

async function persist() {
  await chrome.storage.local.set({
    couchUrl: urlEl.value.trim(),
    couchUser: userEl.value.trim(),
    couchPassword: passEl.value,
    clickAction: selectedClickAction(),
  });
}

// The manifest cannot know the user's CouchDB origin in advance, so
// requests to it need a host permission granted at runtime.
async function ensureOriginPermission(originBase) {
  const origin = `${originBase.replace(/\/+$/, "")}/*`;
  try {
    return await chrome.permissions.request({ origins: [origin] });
  } catch {
    return false;
  }
}

document.getElementById("save").addEventListener("click", async () => {
  await persist();
  const base = urlEl.value.trim();
  if (base && !(await ensureOriginPermission(base))) {
    setStatus("Saved, but the permission for that origin was declined; requests will fail.", false);
    return;
  }
  setStatus("Saved.", true);
});

document.getElementById("test").addEventListener("click", async () => {
  await persist();
  try {
    const info = await checkConnection();
    setStatus(`Connected. Database "${DB_NAME}" has ${info.doc_count} groups.`, true);
  } catch (err) {
    setStatus(`Could not reach CouchDB: ${err.message}`, false);
  }
});

load();
