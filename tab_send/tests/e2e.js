#!/usr/bin/env node
// Browser e2e for the Tab Send extension, in a throwaway Chrome
// profile (deleted after; never a real profile). Follows the
// recipe in the project notes/chrome-extension-cdp-testing.md:
// CDP Extensions.loadUnpacked on the browser websocket (command-line
// --load-extension is dead on branded Chrome), extension pages opened
// via Target.createTarget / chrome.tabs.create.
//
// mail.google.com is mapped to a local HTTPS server (self-signed,
// cert errors ignored in this throwaway instance), so the test pages
// sit on an origin the manifest has host permissions for — the same
// surface the real popup uses — and the Gmail print-view helper-tab
// path runs end to end against a local fake print view.
//
// Covers: missing-token notice, selection capture (exact text),
// Readability capture, fallback capture, the Gmail print-view path
// and its login fall-through, preview pane contents, HTML checkbox
// on/off, send failure keeping the composition intact (and the
// popup staying open), a successful send actually closing a
// REAL action popup (opened with chrome.action.openPopup(), no
// window.close spy: the popup's CDP target must be gone about
// 1 second after the success status shows, on both the Send
// button and the Cmd+Enter path), and Cmd+Enter (and Ctrl+Enter)
// in the message box sending via the same path as the Send
// button while plain Enter does not send.
//
// Run: e2e.sh   (starts Chrome + the servers, then this script)

import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

const DEVTOOLS = "http://127.0.0.1:9334";
const MOCK = "https://mail.google.com:8901"; // same origin as the pages: no CORS/PNA entanglement
const PAGES = "https://mail.google.com";

// --------------------------------------------------------- CDP client

function makeCDP(ws) {
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, label } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) {
        // Transient protocol errors (context destroyed while a page
        // commits) resolve with a sentinel instead of rejecting —
        // evalIn turns the sentinel into a normal throw at its own
        // await point, where the caller's try/catch reliably sees it.
        if (/context was destroyed|context destroyed|session deleted|target closed|cannot find context/i.test(msg.error.message || "")) {
          resolve({ __cdpError: msg.error.message });
        } else {
          reject(new Error(`[${label}] ${msg.error.message}: ${msg.error.data || ""}`));
        }
      } else resolve(msg.result);
    }
  });
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const label = `${method}${sessionId ? "@" + sessionId.slice(0, 8) : ""}`;
        pending.set(id, { resolve, reject, label });
        ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
      }),
  };
}

process.on("unhandledRejection", (e) => {
  console.error("UNHANDLED REJECTION:", e.message);
  process.exit(2);
});

async function withCDP(fn) {
  const version = await (await fetch(`${DEVTOOLS}/json/version`)).json();
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener("open", res);
    ws.addEventListener("error", rej);
  });
  const cdp = makeCDP(ws);
  try {
    return await fn(cdp);
  } finally {
    ws.close();
  }
}

// ------------------------------------------------------------ helpers

// Content-tab evals race the tab's own load (a context can be
// destroyed mid-eval when the error/interstitial page commits).
// Re-attach and retry for those.
async function evalWithRetry(cdp, tabObj, expression) {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await evalIn(cdp, tabObj.session, expression);
    } catch (e) {
      if (!/context was destroyed|session deleted|target closed/i.test(e.message)) throw e;
      await sleep(400);
      try {
        tabObj.session = await attach(cdp, tabObj.targetId);
      } catch {
        /* target may be gone for good */
      }
    }
  }
  throw new Error("eval kept failing after re-attach retries");
}

async function evalIn(cdp, sessionId, expression) {
  const r = await cdp.send(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true, userGesture: true },
    sessionId
  );
  if (r && r.__cdpError) throw new Error(r.__cdpError);
  if (r.exceptionDetails) {
    throw new Error(
      `page eval failed: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`
    );
  }
  return r.result.value;
}

async function targets(cdp) {
  return (await cdp.send("Target.getTargets")).targetInfos;
}

async function waitFor(cdp, predicate, label, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await predicate();
    if (found) return found;
    await sleep(200);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function attach(cdp, targetId) {
  const { sessionId } = await cdp.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  return sessionId;
}

// Create a tab. With a control session it goes through
// chrome.tabs.create (tabs API ids are what popup.html?captureTabId=
// consumes); without one, Target.createTarget. The CDP target is found
// by a unique cache-buster in the URL.
async function createTabVia(cdp, ctrlSession, url, { active = true } = {}) {
  const cb = `cb${Math.floor(Math.random() * 1e9)}`;
  // insert the cache-buster before any #fragment: a hash-attached
  // query would corrupt the Gmail thread id in the fragment
  const hashAt = url.indexOf("#");
  const base = hashAt === -1 ? url : url.slice(0, hashAt);
  const frag = hashAt === -1 ? "" : url.slice(hashAt);
  const withCb = base + (base.includes("?") ? "&" : "?") + cb + frag;
  let tabId = null;
  if (ctrlSession) {
    tabId = await evalIn(
      cdp,
      ctrlSession.session,
      `chrome.tabs.create({ url: ${JSON.stringify(withCb)}, active: ${active} }).then(t => t.id)`
    );
  } else {
    await cdp.send("Target.createTarget", { url: withCb });
  }
  const target = await waitFor(
    cdp,
    async () =>
      (await targets(cdp)).find((t) => t.type === "page" && t.url.includes(cb)),
    `tab target for ${url}`
  );
  const session = await attach(cdp, target.targetId);
  const tabObj = { tabId, targetId: target.targetId, session, url: withCb };
  await evalWithRetry(
    cdp,
    tabObj,
    `(async () => {
       const dl = Date.now() + 10000;
       while (Date.now() < dl && document.readyState !== 'complete') {
         await new Promise(r => setTimeout(r, 150));
       }
       return document.readyState;
     })()`
  );
  return tabObj;
}

async function closeTabVia(cdp, ctrlSession, tabId, targetId) {
  if (tabId != null) {
    try {
      await evalIn(cdp, ctrlSession.session, `chrome.tabs.remove(${tabId})`);
    } catch {
      /* already gone */
    }
  }
  try {
    await cdp.send("Target.closeTarget", { targetId });
  } catch {
    /* already gone */
  }
}

async function openPopup(cdp, ctrlSession, captureTabId) {
  const suffix = captureTabId ? `?captureTabId=${captureTabId}` : "";
  return createTabVia(
    cdp,
    ctrlSession,
    `chrome-extension://${ctrlSession.extId}/popup.html${suffix}`
  );
}

async function waitCaptured(cdp, session) {
  const kind = await evalIn(
    cdp,
    session,
    `(async () => {
       const dl = Date.now() + 25000;
       while (Date.now() < dl) {
         const el = document.getElementById('captureKind');
         if (el && el.textContent && el.textContent !== 'capturing…') return el.textContent;
         await new Promise(r => setTimeout(r, 150));
       }
       return 'timeout';
     })()`
  );
  if (kind === "timeout") throw new Error("capture never finished");
  return kind;
}

async function popupSend(cdp, session, message, { attachHtml = false } = {}) {
  return evalIn(
    cdp,
    session,
    `(async () => {
       const dl = Date.now() + 8000;
       while (Date.now() < dl) {
         if (document.getElementById('message')) break;
         await new Promise(r => setTimeout(r, 150));
       }
       document.getElementById('message').value = ${JSON.stringify(message)};
       document.getElementById('attachHtml').checked = ${attachHtml};
       document.getElementById('send').click();
       const dl2 = Date.now() + 15000;
       while (Date.now() < dl2) {
         const s = document.getElementById('status');
         if (s && s.textContent) return { text: s.textContent, cls: s.className };
         await new Promise(r => setTimeout(r, 120));
       }
       return { text: '(no status)', cls: '' };
     })()`
  );
}

// Open the REAL action popup (not popup.html as a tab): activate the
// content tab, then chrome.action.openPopup() for its window. The
// popup appears as a new CDP target with the bare popup.html URL.
// Returns the same {tabId, targetId, session} shape as openPopup;
// tabId is null (an action popup has no chrome.tabs id).
async function openRealPopup(cdp, ctrlSession, contentTabId) {
  const before = new Set((await targets(cdp)).map((t) => t.targetId));
  await evalIn(cdp, ctrlSession.session, `chrome.tabs.update(${contentTabId}, { active: true })`);
  const windowId = await evalIn(cdp, ctrlSession.session, `chrome.windows.getCurrent().then(w => w.id)`);
  await evalIn(cdp, ctrlSession.session, `chrome.action.openPopup({ windowId: ${windowId} })`);
  const target = await waitFor(
    cdp,
    async () =>
      (await targets(cdp)).find(
        (t) => !before.has(t.targetId) && t.url.endsWith("/popup.html")
      ),
    "real action popup target"
  );
  const session = await attach(cdp, target.targetId);
  return { tabId: null, targetId: target.targetId, session, url: target.url };
}

// Poll Target.getTargets until targetId is gone (or timeoutMs passes
// and it is still there). Returns the ms from start to first absence,
// or null when the target never went away.
async function targetGoneAfter(cdp, targetId, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!(await targets(cdp)).some((t) => t.targetId === targetId)) {
      return Date.now() - start;
    }
    await sleep(100);
  }
  return null;
}

const previewOf = (cdp, session) =>
  evalIn(
    cdp,
    session,
    `(async () => {
       const dl = Date.now() + 8000;
       while (Date.now() < dl && !document.getElementById('preview')) {
         await new Promise(r => setTimeout(r, 150));
       }
       return {
         preview: document.getElementById('preview').textContent,
         kind: document.getElementById('captureKind').textContent,
         chars: document.getElementById('captureChars').textContent,
       };
     })()`
  );

async function recordedRequests() {
  const r = await fetch("https://127.0.0.1:8901/mock/requests"); // node side: no host mapping
  return r.json();
}

// --------------------------------------------------------------- main

const results = [];
const ok = (name, extra = "") => {
  results.push(name);
  console.log(`✔ ${name}${extra ? " — " + extra : ""}`);
};

await withCDP(async (cdp) => {
  // 1. load the unpacked extension
  const loaded = await cdp.send("Extensions.loadUnpacked", {
    path: new URL("../extension", import.meta.url).pathname,
  });
  const extId = loaded.id;
  ok("extension loaded", extId);

  // 2. options page as the control surface (full chrome.* access)
  const ctrl = await createTabVia(cdp, null, `chrome-extension://${extId}/options.html`);
  const ctrlSession = { session: ctrl.session, targetId: ctrl.targetId, tabId: ctrl.tabId, extId };
  await sleep(500);

  // ---- A. missing token → setup notice, no uncaught error
  let popup = await openPopup(cdp, ctrlSession);
  const setupHidden = await evalIn(
    cdp,
    popup.session,
    `(async () => {
       const dl = Date.now() + 8000;
       while (Date.now() < dl) {
         const el = document.getElementById('setup');
         if (el && !el.hidden) return false;
         await new Promise(r => setTimeout(r, 150));
       }
       const el = document.getElementById('setup');
       return el ? el.hidden : 'page never rendered';
     })()`
  );
  assert.equal(setupHidden, false, "setup notice should be visible without token");
  await closeTabVia(cdp, ctrlSession, popup.tabId, popup.targetId);
  ok("missing token shows the options notice");

  // 3. configure: point at the local mock. Storage set directly, then
  // the host permission for the endpoint origin granted the way the
  // real options page does it (chrome.permissions.request needs a
  // user gesture; Runtime.evaluate's userGesture flag provides one).
  await evalIn(
    cdp,
    ctrlSession.session,
    `chrome.storage.local.set({ apiBase: '${MOCK}', apiToken: 'e2e-test-token' })`
  );
  const granted = await evalIn(
    cdp,
    ctrlSession.session,
    `chrome.permissions.request({ origins: ['${MOCK}/*'] })
       .then((ok) => (ok ? "granted" : "declined"))
       .catch((e) => "error: " + e.message)`
  );
  assert.equal(granted, "granted", `endpoint origin permission: ${granted}`);
  ok("endpoint origin permission granted");

  // ---- B. selection capture: exact selection, nothing else
  const selTab = await createTabVia(cdp, ctrlSession, `${PAGES}/select.html`);
  await evalWithRetry(
    cdp,
    selTab,
    `(async () => {
       const dl = Date.now() + 8000;
       while (Date.now() < dl) {
         const el = document.getElementById('sel');
         if (el) {
           const r = document.createRange();
           r.selectNodeContents(el);
           const s = window.getSelection();
           s.removeAllRanges();
           s.addRange(r);
           return true;
         }
         await new Promise(r => setTimeout(r, 100));
       }
       return false;
     })()`
  );
  popup = await openPopup(cdp, ctrlSession, selTab.tabId);
  await waitCaptured(cdp, popup.session);
  let view = await previewOf(cdp, popup.session);
  const EXACT = "The exact selection text for the e2e check, nothing more.";
  assert.equal(view.preview, EXACT, "preview must be exactly the selection");
  assert.equal(view.kind, "selection");
  let status = await popupSend(cdp, popup.session, "e2e: selection send");
  assert.equal(status.cls, "ok", `send should succeed: ${status.text}`);
  await closeTabVia(cdp, ctrlSession, popup.tabId, popup.targetId);

  let reqs = await recordedRequests();
  assert.equal(reqs.length, 1);
  let body = reqs[0].body;
  assert.equal(body.captured_text, EXACT);
  assert.equal(body.capture_kind, "selection");
  assert.equal(body.raw_html, null);
  assert.equal(body.new_chat, false);
  assert.equal(body.message, "e2e: selection send");
  assert.equal(reqs[0].headers["x-tabsend-token"], "e2e-test-token");
  ok("selection capture sends exactly the selection", `${EXACT.length} chars`);

  // ---- C. Readability capture + raw HTML attachment
  const artTab = await createTabVia(cdp, ctrlSession, `${PAGES}/article.html`);
  await sleep(400);
  popup = await openPopup(cdp, ctrlSession, artTab.tabId);
  await waitCaptured(cdp, popup.session);
  view = await previewOf(cdp, popup.session);
  assert.equal(view.kind, "article (Readability)", `kind was: ${view.kind}`);
  // Readability puts the h1 in article.title, not the extracted content
  assert.match(view.preview, /shelf break current reverses seasonally/);
  assert.ok(!view.preview.includes("ignore completely"), "nav/aside noise should be gone");
  assert.ok(view.preview.length > 400, "article text should be substantial");
  status = await popupSend(cdp, popup.session, "e2e: article send", { attachHtml: true });
  assert.equal(status.cls, "ok", status.text);
  await closeTabVia(cdp, ctrlSession, popup.tabId, popup.targetId);

  reqs = await recordedRequests();
  assert.equal(reqs.length, 2);
  body = reqs[1].body;
  assert.equal(body.capture_kind, "readability");
  assert.ok(body.captured_text.includes("moorings"), "article body captured");
  assert.ok(
    body.raw_html && body.raw_html.includes("Deep water currents"),
    "raw HTML attached when the checkbox is on"
  );
  ok("readability capture + raw HTML attach", `${body.captured_text.length} chars of article, HTML attached`);

  // ---- D. sparse page → fallback
  const sparseTab = await createTabVia(cdp, ctrlSession, `${PAGES}/sparse.html`);
  await sleep(400);
  popup = await openPopup(cdp, ctrlSession, sparseTab.tabId);
  await waitCaptured(cdp, popup.session);
  view = await previewOf(cdp, popup.session);
  assert.equal(view.kind, "page text (fallback)", `kind was: ${view.kind}`);
  assert.equal(view.preview, "hi\n\nthere");
  status = await popupSend(cdp, popup.session, "e2e: fallback send");
  assert.equal(status.cls, "ok", status.text);
  await closeTabVia(cdp, ctrlSession, popup.tabId, popup.targetId);

  reqs = await recordedRequests();
  assert.equal(reqs.length, 3);
  assert.equal(reqs[2].body.capture_kind, "fallback");
  assert.equal(reqs[2].body.raw_html, null);
  ok("sparse page falls back to visible page text");

  // ---- E. Gmail thread → print view helper tab → whole thread
  const gmTab = await createTabVia(cdp, ctrlSession, `${PAGES}/gmail-thread.html#inbox/threadAbCdEfGh`);
  await sleep(400);
  popup = await openPopup(cdp, ctrlSession, gmTab.tabId);
  const gmKind = await waitCaptured(cdp, popup.session);
  assert.equal(gmKind, "Gmail thread (print view)", `kind was: ${gmKind}`);
  view = await previewOf(cdp, popup.session);
  assert.match(view.preview, /From: Dana Example/);
  assert.match(view.preview, /Date: Thu, Nov 19, 2026 at 4:12 PM/);
  assert.match(view.preview, /Sending you the export link/);
  assert.equal(view.preview.split("From: ").length - 1, 3, "all three messages present");
  status = await popupSend(cdp, popup.session, "e2e: gmail thread send");
  assert.equal(status.cls, "ok", status.text);
  await closeTabVia(cdp, ctrlSession, popup.tabId, popup.targetId);

  reqs = await recordedRequests();
  assert.equal(reqs.length, 4);
  body = reqs[3].body;
  assert.equal(body.capture_kind, "gmail");
  assert.equal(body.page_title, "Quarterly numbers question");
  assert.ok(body.captured_text.startsWith("From: Dana Example"));
  assert.ok(!body.captured_text.includes("[message one"), "real body, not the collapsed stub");
  ok("gmail thread captured via local fake print view", `${body.captured_text.length} chars, 3 messages`);

  // ---- F. print view hits login → fall through to fallback
  const loginTab = await createTabVia(
    cdp,
    ctrlSession,
    `${PAGES}/gmail-thread-login.html#inbox/loginthreadAbCd`
  );
  await sleep(400);
  popup = await openPopup(cdp, ctrlSession, loginTab.tabId);
  const loginKind = await waitCaptured(cdp, popup.session);
  assert.equal(loginKind, "page text (fallback)", `kind was: ${loginKind}`);
  view = await previewOf(cdp, popup.session);
  assert.match(view.preview, /tiny page body for the fallback path/);
  await closeTabVia(cdp, ctrlSession, popup.tabId, popup.targetId);
  ok("print-view login falls through to plain page text");

  // ---- G. send failure: error text shown, composition kept
  await evalIn(
    cdp,
    ctrlSession.session,
    `chrome.storage.local.set({ apiBase: 'http://127.0.0.1:59999' })`
  );
  popup = await openPopup(cdp, ctrlSession, sparseTab.tabId);
  await waitCaptured(cdp, popup.session);
  status = await popupSend(cdp, popup.session, "e2e: failure keeps me");
  assert.equal(status.cls, "err", `expected error status, got: ${status.text}`);
  assert.match(status.text, /Could not reach/);
  const kept = await evalIn(
    cdp,
    popup.session,
    `({ msg: document.getElementById('message').value,
        preview: document.getElementById('preview').textContent,
        disabled: document.getElementById('send').disabled })`
  );
  assert.equal(kept.msg, "e2e: failure keeps me", "typed message must survive failure");
  assert.equal(kept.preview, "hi\n\nthere", "preview must survive failure");
  assert.equal(kept.disabled, false, "send button must be re-enabled");
  await sleep(1600);
  assert.ok(
    (await targets(cdp)).some((t) => t.targetId === popup.targetId),
    "failed send must not auto-close the popup (its target must still exist)"
  );
  await closeTabVia(cdp, ctrlSession, popup.tabId, popup.targetId);
  ok("send failure shows the error and keeps the composition");

  // ---- H. successful send actually closes a REAL action popup:
  // no close spy, the popup's CDP target must be gone ~1s after the
  // success status shows.
  await evalIn(
    cdp,
    ctrlSession.session,
    `chrome.storage.local.set({ apiBase: '${MOCK}' })`
  );
  popup = await openRealPopup(cdp, ctrlSession, sparseTab.tabId);
  await waitCaptured(cdp, popup.session);
  await evalIn(
    cdp,
    popup.session,
    `document.getElementById('message').value = 'e2e: auto-close send';
     document.getElementById('send').click(); 'clicked'`
  );
  const okAt = await waitFor(
    cdp,
    async () => {
      try {
        const t = await evalIn(cdp, popup.session, `document.getElementById('status').textContent`);
        return t === "Sent." ? Date.now() : null;
      } catch {
        return null; // target already gone
      }
    },
    "success status in the real popup"
  );
  const goneMs = await targetGoneAfter(cdp, popup.targetId);
  assert.ok(goneMs !== null, "real action popup target must be gone after a successful send (button)");
  assert.ok(goneMs <= 2500, `real popup should close about 1s after the success status, target took ${goneMs}ms after the status was seen`);
  reqs = await recordedRequests();
  assert.equal(reqs.length, 5);
  assert.equal(reqs[4].body.message, "e2e: auto-close send");
  ok("successful send closes the real action popup (Send button)", `target gone ${goneMs}ms after click, status 'Sent.' seen first`);

  // ---- I. Cmd+Enter sends (and closes the real popup); plain Enter does not
  popup = await openRealPopup(cdp, ctrlSession, sparseTab.tabId);
  await waitCaptured(cdp, popup.session);
  const cmdResult = await evalIn(
    cdp,
    popup.session,
    `(async () => {
       const ta = document.getElementById('message');
       ta.focus();
       ta.value = 'e2e: cmd-enter send';
       ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
       await new Promise(r => setTimeout(r, 600));
       const plainStatus = document.getElementById('status').textContent;
       ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
       return { plainStatus };
     })()`
  );
  assert.equal(cmdResult.plainStatus, '', `plain Enter must not send, status was: ${cmdResult.plainStatus}`);
  assert.ok(
    (await targets(cdp)).some((t) => t.targetId === popup.targetId),
    'plain Enter must leave the real popup open'
  );
  const cmdGoneMs = await targetGoneAfter(cdp, popup.targetId);
  assert.ok(cmdGoneMs !== null, 'real action popup target must be gone after a Cmd+Enter send');
  reqs = await recordedRequests();
  assert.equal(reqs.length, 6);
  assert.equal(reqs[5].body.message, 'e2e: cmd-enter send');
  ok('Cmd+Enter sends and closes the real action popup, plain Enter does not', `target gone ${cmdGoneMs}ms after Cmd+Enter poll`);

  // ---- J. Ctrl+Enter also sends
  popup = await openPopup(cdp, ctrlSession, sparseTab.tabId);
  await waitCaptured(cdp, popup.session);
  const ctrlResult = await evalIn(
    cdp,
    popup.session,
    `(async () => {
       const ta = document.getElementById('message');
       ta.focus();
       ta.value = 'e2e: ctrl-enter send';
       ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
       const dl = Date.now() + 15000;
       while (Date.now() < dl) {
         const s = document.getElementById('status');
         if (s && s.className === 'ok') return { text: s.textContent, cls: s.className };
         await new Promise(r => setTimeout(r, 120));
       }
       return { text: document.getElementById('status').textContent, cls: document.getElementById('status').className };
     })()`
  );
  assert.equal(ctrlResult.cls, 'ok', `Ctrl+Enter should send: ${ctrlResult.text}`);
  await closeTabVia(cdp, ctrlSession, popup.tabId, popup.targetId);
  reqs = await recordedRequests();
  assert.equal(reqs.length, 7);
  assert.equal(reqs[6].body.message, 'e2e: ctrl-enter send');
  ok('Ctrl+Enter sends');

  await closeTabVia(cdp, ctrlSession, ctrl.tabId, ctrl.targetId);
});

console.log(`\nall ${results.length} e2e checks passed`);
