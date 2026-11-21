// Tab Send — shared config (options stored in chrome.storage.local
// only, never in the repo).

export const DEFAULT_API_BASE = "https://api.example.com";
export const ENDPOINT_TOKEN_HINT =
  "the token your API deployment issues to you";

export async function getConfig() {
  const stored = await chrome.storage.local.get({
    apiBase: DEFAULT_API_BASE,
    apiToken: "",
  });
  return stored;
}

export async function setConfig(apiBase, apiToken) {
  await chrome.storage.local.set({ apiBase, apiToken });
}

export function healthUrl(apiBase) {
  return apiBase.replace(/\/+$/, "") + "/tabsend/health";
}

export async function checkConnection(cfg) {
  const res = await fetch(healthUrl(cfg.apiBase), {
    headers: { "x-tabsend-token": cfg.apiToken.trim() },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    const detail =
      data && data.detail ? `: ${JSON.stringify(data.detail)}` : "";
    throw new Error(`HTTP ${res.status}${detail}`);
  }
  const body = await res.json();
  if (!body.ok) throw new Error("Health endpoint answered but ok=false");
  return body;
}
