// Tab Send — options page. API base + endpoint token into
// chrome.storage.local. Test connection hits GET /tabsend/health.

import { DEFAULT_API_BASE, getConfig, setConfig, checkConnection } from "./config.js";

const baseEl = document.getElementById("apiBase");
const tokenEl = document.getElementById("apiToken");
const statusEl = document.getElementById("status");

function setStatus(text, ok) {
  statusEl.textContent = text;
  statusEl.className = ok ? "ok" : "err";
}

async function load() {
  const cfg = await getConfig();
  baseEl.value = cfg.apiBase || DEFAULT_API_BASE;
  tokenEl.value = cfg.apiToken;
}

async function save() {
  await setConfig(baseEl.value.trim() || DEFAULT_API_BASE, tokenEl.value.trim());
  setStatus("Saved.", true);
}

document.getElementById("save").addEventListener("click", save);

document.getElementById("test").addEventListener("click", async () => {
  await save();
  try {
    const health = await checkConnection(await getConfig());
    setStatus(
      `Connected. Endpoint gadget socket: ${health.gadget_socket_present ? "present" : "MISSING"}.`,
      true
    );
  } catch (err) {
    setStatus(`Could not reach the endpoint: ${err.message}`, false);
  }
});

load();
