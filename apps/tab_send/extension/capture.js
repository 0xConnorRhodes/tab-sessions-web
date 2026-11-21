// Tab Send — capture helpers.
//
// Loaded as a classic script before popup.js (globals), injected into
// pages via chrome.scripting.executeScript({files: [...]}) before the
// capture call, and required by the node tests (UMD guard at the
// bottom). Everything here is plain, dependency-free DOM logic; the
// only external it touches is the vendored Readability global, and
// only inside stCaptureInPage.
//
// Capture rules (spec, 2026-11-20), in priority order — all capture
// happens locally in the page:
//   1. Selection: exact selection, nothing else.
//   2. Gmail: with a thread open, open Gmail's own print view
//      (background tab, done by the popup — it needs chrome.tabs) and
//      extract the whole expanded thread with sender/date headers.
//   3. Readability article text.
//   4. Fallback: document.body.innerText.
//
// Exposed functions:
//   stCaptureInPage(opts)    run in the page; selection/readability/
//                            fallback + Gmail print-URL discovery
//   stExtractPrintView(doc)  run in the print-view helper tab
//   stGmailThreadFromHash(hash) / stBuildGmailPrintUrl(hash, pathname)
//   stBlocksText(root)       block-aware text extraction (innerText
//                            without innerText — works in jsdom)

"use strict";

// A thread-id-looking final segment: old ids are 16 hex chars, newer
// ones longer alphanumeric. Anything containing "=" (advanced search
// filters), "/" or "." (search queries can hold these) is not an id.
const ST_THREAD_ID_RE = /^[A-Za-z0-9_-]{12,}$/;

function stGmailThreadFromHash(hash) {
  // "#inbox/AbCdEf123...", "#label/Foo/AbCdEf123...", "#search/q/AbC..."
  // → last segment when it looks like a thread id and there is a label
  // part before it. "#inbox" (list), "#advanced-search/x=y", "#chats"
  // → null (no thread open).
  const parts = (hash || "").replace(/^#/, "").split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const id = parts[parts.length - 1];
  if (!ST_THREAD_ID_RE.test(id)) return null;
  return { threadId: id, scope: parts.slice(0, -1).join("/") };
}

function stBuildGmailPrintUrl(hash, pathname) {
  // Gmail's own print view: /mail/u/<n>/?view=pt&search=all&th=<id>
  // ("print this thread", the page the print button opens; it expands
  // collapsed messages). search=all works regardless of the label the
  // thread was opened from; th= alone identifies the thread.
  const thread = stGmailThreadFromHash(hash);
  if (!thread) return null;
  const m = (pathname || "").match(/^\/mail\/u\/(\d+)/);
  const account = m ? m[1] : "0";
  return (
    "https://mail.google.com/mail/u/" + account +
    "/?view=pt&search=all&th=" + encodeURIComponent(thread.threadId)
  );
}

// Block-aware text extraction: like innerText (newlines between block
// elements, <br> honored) but pure DOM, so it works in jsdom and on
// detached subtrees. Collapses trailing whitespace runs.
function stBlocksText(root) {
  const BLOCK = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DIV", "DL", "DT",
    "FIGCAPTION", "FIGURE", "FOOTER", "H1", "H2", "H3", "H4", "H5", "H6",
    "HEADER", "LI", "MAIN", "OL", "P", "PRE", "SECTION", "TABLE", "TR",
    "UL",
  ]);
  let out = "";
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        out += child.nodeValue;
      } else if (child.nodeType === 1) {
        const tag = child.tagName;
        if (tag === "BR") {
          out += "\n";
          continue;
        }
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") continue;
        const block = BLOCK.has(tag);
        if (block && out && !out.endsWith("\n")) out += "\n";
        walk(child);
        if (block && !out.endsWith("\n")) out += "\n";
        if (block && !out.endsWith("\n\n")) out += "\n";
      }
    }
  };
  walk(root);
  return out
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Runs in the ACTIVE TAB (injected with the Readability global already
// present). Returns one of:
//   {kind: "selection", text}
//   {kind: "gmail", printUrl, subject}   popup opens the helper tab
//   {kind: "readability", text}
//   {kind: "fallback", text}
function stCaptureInPage(opts) {
  opts = opts || {};
  const sel = ((window.getSelection() || {}).toString() || "").trim();
  if (sel) return { kind: "selection", text: sel };

  let gmail = null;
  if (!opts.skipGmail && location.hostname === "mail.google.com") {
    const printUrl = stBuildGmailPrintUrl(location.hash, location.pathname);
    if (printUrl) {
      // Best-effort subject from the open thread's heading; the print
      // view re-derives it authoritatively.
      const subject =
        (document.querySelector("h2.hP") || {}).textContent?.trim() || "";
      gmail = { kind: "gmail", printUrl, subject };
    }
  }
  if (gmail) return gmail;

  try {
    const article = new Readability(document.cloneNode(true)).parse();
    if (article && article.content) {
      const holder = document.implementation.createHTMLDocument("");
      holder.body.innerHTML = article.content;
      const text = stBlocksText(holder.body);
      if (text.length >= 200) return { kind: "readability", text };
    }
  } catch (e) {
    /* fall through to plain text */
  }
  return {
    kind: "fallback",
    text: ((document.body || {}).innerText || "").trim(),
  };
}

// Runs in the PRINT-VIEW HELPER TAB. The Gmail print page is a simple
// document: one heading for the subject, then one table per message
// whose first row holds the sender (left cell) and date (right cell)
// and whose later rows hold the body. Collapsed messages are expanded
// here — that is why we go through the print view at all.
//
// Returns:
//   null                     page not loaded/recognized yet — caller polls
//   {error}                  print view cannot be produced (login page)
//   {subject, text, messageCount}
function stExtractPrintView(doc) {
  doc = doc || document;
  const body = doc.body;
  if (!body) return null;

  // Login interstitials never become print views, whatever their size —
  // detect before the length gate.
  const href = ((doc.defaultView || {}).location || {}).href || "";
  if (/accounts\.google\.com|ServiceLogin/.test(href)) {
    return { error: "Gmail print view landed on a login page" };
  }

  const plain = (body.innerText || body.textContent || "").trim();
  if (plain.length < 200) return null; // still loading

  if (/\bSign in\b/.test(plain.slice(0, 300))) {
    return { error: "Gmail print view requires a login" };
  }

  // Subject: the page heading if there is one, else the tab title
  // ("... - Gmail" suffix stripped).
  let subject = "";
  const h1 = doc.querySelector("h1");
  if (h1 && h1.textContent.trim()) {
    subject = h1.textContent.trim();
  } else {
    subject = (doc.title || "").replace(/\s*-\s*Gmail\s*$/, "").trim();
  }

  const DATEISH = /\d{4}|\b(AM|PM)\b|\b(?:min|sec|hr)s?\b|\bago\b/i;
  const messages = [];
  for (const table of body.querySelectorAll("table")) {
    const rows = table.querySelectorAll("tr");
    if (!rows.length) continue;
    const cells = rows[0].querySelectorAll("td,th");
    if (cells.length < 2) continue;
    const cellText = [...cells].map((c) =>
      (c.innerText || c.textContent || "").replace(/\s+/g, " ").trim()
    );
    const header = cellText.join(" ");
    if (!DATEISH.test(header)) continue; // not a message header row
    let bodyText = "";
    for (const row of [...rows].slice(1)) {
      bodyText += stBlocksText(row) + "\n";
    }
    messages.push({
      sender: cellText[0],
      date: cellText[cellText.length - 1],
      body: bodyText.trim(),
    });
  }
  if (!messages.length) return null; // not a print view we understand

  const text = messages
    .map((m) => "From: " + m.sender + "\nDate: " + m.date + "\n\n" + m.body)
    .join("\n\n");

  return { subject, text, messageCount: messages.length };
}

if (typeof module === "object" && typeof module.exports === "object") {
  module.exports = {
    stGmailThreadFromHash,
    stBuildGmailPrintUrl,
    stBlocksText,
    stCaptureInPage,
    stExtractPrintView,
  };
}
