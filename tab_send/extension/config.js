// Tab Send — shared config (options stored in chrome.storage.local
// only, never in the repo). No default endpoint: the API base comes
// from the user's own deployment; the token from its operator.

export const ENDPOINT_TOKEN_HINT =
  "the token your endpoint's operator issues";

export async function getConfig() {
  const stored = await chrome.storage.local.get({ apiBase: "", apiToken: "" });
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

// The manifest cannot know the user's endpoint origin in advance, so
// fetches to it need a host permission granted at runtime. Call this
// once per saved base; resolves false when the user declined.
export async function ensureOriginPermission(apiBase) {
  const origin = `${apiBase.replace(/\/+$/, "")}/*`;
  try {
    return await chrome.permissions.request({ origins: [origin] });
  } catch {
    return false;
  }
}
