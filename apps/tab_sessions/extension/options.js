// Tabs — options page. CouchDB credentials into chrome.storage.local.

import {
  DEFAULT_COUCH_URL,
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
  urlEl.value = cfg.couchUrl === DEFAULT_COUCH_URL.replace(/\/+$/, "")
    ? DEFAULT_COUCH_URL
    : cfg.couchUrl || DEFAULT_COUCH_URL;
  userEl.value = cfg.couchUser;
  passEl.value = cfg.couchPassword;
  setClickAction(clickAction);
}

async function persist() {
  await chrome.storage.local.set({
    couchUrl: urlEl.value.trim() || DEFAULT_COUCH_URL,
    couchUser: userEl.value.trim(),
    couchPassword: passEl.value,
    clickAction: selectedClickAction(),
  });
}

document.getElementById("save").addEventListener("click", async () => {
  await persist();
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
