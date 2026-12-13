// Tab Send — options page. API base + endpoint token into
// chrome.storage.local. Test connection hits GET /tabsend/health.

import { getConfig, setConfig, checkConnection, ensureOriginPermission } from "./config.js";

const baseEl = document.getElementById("apiBase");
const tokenEl = document.getElementById("apiToken");
const statusEl = document.getElementById("status");

function setStatus(text, ok) {
  statusEl.textContent = text;
  statusEl.className = ok ? "ok" : "err";
}

async function load() {
  const cfg = await getConfig();
  baseEl.value = cfg.apiBase;
  tokenEl.value = cfg.apiToken;
}

async function save() {
  const base = baseEl.value.trim();
  await setConfig(base, tokenEl.value.trim());
  if (base && !(await ensureOriginPermission(base))) {
    setStatus("Saved, but the permission for that origin was declined; sends will fail.", false);
    return;
  }
  setStatus("Saved.", true);
}

document.getElementById("save").addEventListener("click", save);

document.getElementById("test").addEventListener("click", async () => {
  await save();
  const cfg = await getConfig();
  if (!cfg.apiBase || !cfg.apiToken.trim()) {
    setStatus("Set the endpoint base URL and token first.", false);
    return;
  }
  try {
    const health = await checkConnection(cfg);
    const socket = health.gadget_socket_present === undefined
      ? ""
      : ` Gadget socket: ${health.gadget_socket_present ? "present" : "MISSING"}.`;
    setStatus(`Connected.${socket}`, true);
  } catch (err) {
    setStatus(`Could not reach the endpoint: ${err.message}`, false);
  }
});

load();
