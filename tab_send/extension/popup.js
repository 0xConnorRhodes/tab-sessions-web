// Tab Send — popup.
//
// On open: check the token (missing → setup notice with an options
// button, never an uncaught error), capture the active tab per the
// rules in capture.js, and render the exact captured text in the
// preview pane. On send: optionally re-read the page's serialized
// HTML, POST everything to the tabsend endpoint, and close on
// success. Failures show the error text and keep the composition
// intact — nothing fails silently.

import { getConfig, healthUrl } from "./config.js";

const setupEl = document.getElementById("setup");
const badPageEl = document.getElementById("badPage");
const badPageMsg = document.getElementById("badPageMsg");
const errorEl = document.getElementById("error");
const errorMsg = document.getElementById("errorMsg");
const retryBtn = document.getElementById("retryCapture");
const formEl = document.getElementById("compose");
const messageEl = document.getElementById("message");
const kindEl = document.getElementById("captureKind");
const charsEl = document.getElementById("captureChars");
const previewEl = document.getElementById("preview");
const htmlChk = document.getElementById("attachHtml");
const newChatChk = document.getElementById("newChat");
const statusEl = document.getElementById("status");
const sendBtn = document.getElementById("send");

const KIND_LABELS = {
  selection: "selection",
  gmail: "Gmail thread (print view)",
  readability: "article (Readability)",
  fallback: "page text (fallback)",
};

let state = { tabId: null, capture: null };

function setStatus(text, cls) {
  statusEl.textContent = text;
  statusEl.className = cls || "";
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function injectHelpers(tabId, files) {
  await chrome.scripting.executeScript({ target: { tabId }, files });
}

// One capture round on a tab: inject the helper scripts, then call the
// page-context capture function. Throws when injection itself fails
// (restricted pages) — the caller shows that in the popup.
async function captureTab(tabId, { skipGmail = false } = {}) {
  await injectHelpers(tabId, ["vendor/Readability.js", "capture.js"]);
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId },
    func: (skipGmail) => stCaptureInPage({ skipGmail }),
    args: [skipGmail],
  });
  return injection.result;
}

// Gmail print view: open a background helper tab, wait for the simple
// document to render, pull the whole thread out of it, close the tab.
// Any failure resolves null → the caller falls through to Readability.
async function captureGmailViaPrintView(printUrl) {
  let helper = null;
  try {
    helper = await chrome.tabs.create({ url: printUrl, active: false });
    const helperId = helper.id;
    helper = await chrome.tabs.get(helperId);

    // Wait for the navigation to finish, then for the document to
    // actually render (the print view is server-rendered HTML, but the
    // tail can lag the load event).
    const navDeadline = Date.now() + 20000;
    while (helper.status !== "complete" && Date.now() < navDeadline) {
      await sleep(250);
      helper = await chrome.tabs.get(helperId);
    }
    await injectHelpers(helperId, ["capture.js"]);

    const extractDeadline = Date.now() + 10000;
    while (Date.now() < extractDeadline) {
      await sleep(300);
      const [injection] = await chrome.scripting.executeScript({
        target: { tabId: helperId },
        func: () => stExtractPrintView(document),
      });
      const result = injection.result;
      if (result) {
        if (result.error) return null; // print view not produced
        return result;
      }
    }
    return null;
  } catch (e) {
    console.warn("print view capture failed:", e);
    return null;
  } finally {
    if (helper) {
      try {
        await chrome.tabs.remove(helper.id);
      } catch {
        /* already gone */
      }
    }
  }
}

function renderPreview() {
  const c = state.capture;
  previewEl.textContent = c.text || "(nothing captured)";
  kindEl.textContent = KIND_LABELS[c.kind] || c.kind;
  charsEl.textContent = `${(c.text || "").length} chars`;
}

async function runCapture(skipGmail) {
  const { tabId, title, url } = await activeTabInfo();
  state.tabId = tabId;

  let capture = await captureTab(tabId, { skipGmail });
  if (capture.kind === "gmail") {
    const print = await captureGmailViaPrintView(capture.printUrl);
    if (print) {
      capture = {
        kind: "gmail",
        text: print.text,
        subject: print.subject || capture.subject || "",
      };
    } else {
      // No thread view / login page / unrecognized print view:
      // fall through to Readability per the spec.
      capture = await captureTab(tabId, { skipGmail: true });
    }
  }

  const subject = (capture.subject || "").trim();
  state.capture = {
    kind: capture.kind,
    text: capture.text,
    pageTitle: subject || title,
    pageUrl: url,
  };
  renderPreview();
}

async function activeTabInfo() {
  // Debug/e2e affordance: open popup.html?captureTabId=<id> in a full
  // tab to compose against another tab (the popup otherwise captures
  // the active tab of its own window).
  const forced = new URLSearchParams(location.search).get("captureTabId");
  if (forced) {
    const tab = await chrome.tabs.get(Number(forced));
    return { tabId: tab.id, title: tab.title || "", url: tab.url || "" };
  }
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  if (!tab) throw new Error("No active tab found.");
  return { tabId: tab.id, title: tab.title || "", url: tab.url || "" };
}

function showBadPage(url) {
  const scheme = (url.match(/^[a-z][a-z0-9+.-]*:/i) || ["this page"])[0];
  badPageMsg.textContent =
    `This page can't be sent — only http(s) pages can be captured (${scheme.replace(/:$/, "")}).`;
  badPageEl.hidden = false;
}

function showError(text) {
  errorMsg.textContent = text;
  errorEl.hidden = false;
  formEl.hidden = true;
}

async function init() {
  const cfg = await getConfig();
  if (!cfg.apiBase.trim() || !cfg.apiToken.trim()) {
    setupEl.hidden = false;
    return;
  }

  let tab;
  try {
    tab = await activeTabInfo();
  } catch (e) {
    showError(e.message);
    return;
  }
  if (!/^https?:/i.test(tab.url)) {
    showBadPage(tab.url);
    return;
  }

  formEl.hidden = false;
  setStatus("Capturing…");
  try {
    await runCapture(false);
    setStatus("");
  } catch (e) {
    showError(`Capture failed: ${e.message}`);
  }
}

// ------------------------------------------------------------- send

async function readRawHtml() {
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: state.tabId },
    func: () => document.documentElement.outerHTML,
  });
  return injection.result || "";
}

async function send(event) {
  event.preventDefault();
  const message = messageEl.value.trim();
  if (!message) {
    setStatus("Type a message first.", "err");
    messageEl.focus();
    return;
  }
  const cfg = await getConfig();
  sendBtn.disabled = true;
  setStatus("Sending…");

  let rawHtml = null;
  if (htmlChk.checked) {
    try {
      rawHtml = await readRawHtml();
    } catch (e) {
      sendBtn.disabled = false;
      setStatus(`Could not read the page HTML: ${e.message}`, "err");
      return;
    }
  }

  const c = state.capture;
  let res;
  try {
    res = await fetch(`${cfg.apiBase.replace(/\/+$/, "")}/tabsend/message`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tabsend-token": cfg.apiToken.trim(),
      },
      body: JSON.stringify({
        message,
        page_title: c.pageTitle,
        page_url: c.pageUrl,
        capture_kind: c.kind,
        captured_text: c.text || "",
        raw_html: rawHtml,
        new_chat: newChatChk.checked,
      }),
    });
  } catch (e) {
    sendBtn.disabled = false;
    setStatus(`Could not reach ${cfg.apiBase}: ${e.message}`, "err");
    return;
  }

  if (!res.ok) {
    const data = await res.json().catch(() => null);
    const detail =
      (data && (typeof data.detail === "string" ? data.detail : JSON.stringify(data.detail))) ||
      res.statusText;
    sendBtn.disabled = false;
    setStatus(`Send failed (HTTP ${res.status}): ${detail}`, "err");
    return;
  }

  setStatus("Sent.", "ok");
  [...formEl.elements].forEach((el) => (el.disabled = true));
  setTimeout(closePopup, 1000);
}

// Close after a successful send. window.close() alone did not tear
// down the real action popup on some Chrome installs (2026-12-01:
// popup stayed open after a successful send, click and Cmd+Enter
// alike, and had to be closed manually), even though the same call
// closes popup.html opened as a plain tab and an action popup opened
// via chrome.action.openPopup() in the e2e's Chromium. So the
// popup's browsing context in a real toolbar-opened popup is not
// reliably script-closable. chrome.action.closePopup() (Chrome 127+)
// is the dedicated API for closing the action popup and does not
// depend on script-closability. Call it first, then window.close()
// as the fallback for popup.html opened as a plain tab (the debug/e2e
// affordance), where there is no action popup to close.
async function closePopup() {
  try {
    await chrome.action?.closePopup();
  } catch {
    /* no action popup open in this context */
  }
  window.close();
}

setupEl.querySelector("#openOptions").addEventListener("click", () =>
  chrome.runtime.openOptionsPage()
);
retryBtn.addEventListener("click", async () => {
  errorEl.hidden = true;
  formEl.hidden = false;
  setStatus("Capturing…");
  try {
    await runCapture(false);
    setStatus("");
  } catch (e) {
    showError(`Capture failed: ${e.message}`);
  }
});
formEl.addEventListener("submit", send);
messageEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    if (!sendBtn.disabled) formEl.requestSubmit();
  }
});

init();
