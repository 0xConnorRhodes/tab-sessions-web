#!/usr/bin/env node
// Node tests for the capture helpers in ../extension/capture.js:
// Gmail thread-id parsing from the hash, print-view URL building,
// block-aware text extraction, and print-view document extraction
// against local fixtures (jsdom) — the fixture replicates a Gmail
// ?view=pt document; Connor's first real Gmail send is the live test.
//
// Run: npm test  (from this folder; requires the devDependency jsdom)

import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import { JSDOM } from "jsdom";

const capture = await import(
  path.join(fileURLToPath(new URL(".", import.meta.url)), "../extension/capture.js")
);
const {
  stGmailThreadFromHash,
  stBuildGmailPrintUrl,
  stBlocksText,
  stExtractPrintView,
} = capture;

const fixtures = (name) =>
  path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", name);

async function domFromFile(name) {
  const html = fs.readFileSync(fixtures(name), "utf8");
  // url matters: the login-page detection looks at the document URL
  const url =
    name.includes("login")
      ? "https://accounts.google.com/ServiceLogin?continue=https://mail.google.com/"
      : "https://mail.google.com/mail/u/0/?view=pt&search=all&th=abc123";
  return new JSDOM(html, { url });
}

// ------------------------------------------------- gmail hash parsing

test("thread id parsed from plain label hash", () => {
  assert.deepEqual(stGmailThreadFromHash("#inbox/FwdAbCdEfGhIjKl"), {
    threadId: "FwdAbCdEfGhIjKl",
    scope: "inbox",
  });
});

test("thread id parsed from nested label hash", () => {
  assert.deepEqual(stGmailThreadFromHash("#label/Work/AbCdEfGhIjKlMnOp"), {
    threadId: "AbCdEfGhIjKlMnOp",
    scope: "label/Work",
  });
});

test("thread id parsed from search-results hash", () => {
  assert.deepEqual(stGmailThreadFromHash("#search/quarterly%20numbers/XyZ123456789"), {
    threadId: "XyZ123456789",
    scope: "search/quarterly%20numbers",
  });
});

test("no id segments → no thread (inbox list)", () => {
  assert.equal(stGmailThreadFromHash("#inbox"), null);
  assert.equal(stGmailThreadFromHash("#chats"), null);
  assert.equal(stGmailThreadFromHash(""), null);
});

test("filter-y segments are not thread ids", () => {
  assert.equal(stGmailThreadFromHash("#advanced-search/has=from%3Ame/sub=false"), null);
  assert.equal(stGmailThreadFromHash("#settings/general"), null); // too short
  assert.equal(stGmailThreadFromHash("#label/Work/some.query.here"), null); // dots
});

// ---------------------------------------------------- print URL build

test("print URL from inbox hash", () => {
  assert.equal(
    stBuildGmailPrintUrl("#inbox/FwdAbCdEfGhIjKl", "/mail/u/0/"),
    "https://mail.google.com/mail/u/0/?view=pt&search=all&th=FwdAbCdEfGhIjKl"
  );
});

test("print URL keeps the account index", () => {
  assert.equal(
    stBuildGmailPrintUrl("#sent/AbCdEfGhIjKlMn", "/mail/u/2/"),
    "https://mail.google.com/mail/u/2/?view=pt&search=all&th=AbCdEfGhIjKlMn"
  );
});

test("print URL null without a thread", () => {
  assert.equal(stBuildGmailPrintUrl("#inbox", "/mail/u/0/"), null);
});

// ------------------------------------------------------- blocks text

test("block text extraction adds newlines between blocks", () => {
  const dom = new JSDOM(
    "<div><p>First para</p><p>Second with<br>line break</p><span>tail</span></div>"
  );
  const text = stBlocksText(dom.window.document.body);
  assert.equal(text, "First para\n\nSecond with\nline break\n\ntail");
});

// --------------------------------------------------- print-view extract

test("print view: subject + all three messages with headers", async () => {
  const dom = await domFromFile("gmail-print-view.html");
  const result = stExtractPrintView(dom.window.document);
  assert.ok(result, "expected a successful extraction");
  assert.equal(result.subject, "Quarterly numbers question");
  assert.equal(result.messageCount, 3);
  assert.match(result.text, /^From: Dana Example/);
  assert.match(result.text, /Date: Thu, Nov 19, 2026 at 4:12 PM/);
  assert.match(result.text, /From: me/);
  assert.match(result.text, /Date: Fri, Nov 20, 2026 at 9:03 AM/);
  assert.match(result.text, /Sending you the export link/);
  // message boundaries preserved, sender/date header before each body
  assert.equal(result.text.split("From: ").length - 1, 3);
  // the no-date noise table was skipped
  assert.ok(!result.text.includes("Attachments area"));
});

test("print view: not-yet-loaded document → null", async () => {
  const dom = new JSDOM("<html><body><p>loading…</p></body></html>");
  assert.equal(stExtractPrintView(dom.window.document), null);
});

test("print view: login page → error", async () => {
  const dom = await domFromFile("gmail-print-login.html");
  const result = stExtractPrintView(dom.window.document);
  assert.ok(result && result.error, "expected an error object");
  assert.match(result.error, /login/i);
});
