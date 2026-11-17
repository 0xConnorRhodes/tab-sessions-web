"""Tabs — OneTab alternative, read-and-cleanup web view.

its own vhost, and under the shared tools host. Backed by the CouchDB database
`tabs`, the same docs the Chrome extension writes.

Read and cleanup only: list groups, search tab titles/URLs, delete a
whole group, delete a single tab entry. No restore, no rename, no save
— the extension page owns those.

No app-level API key: every path sits behind the host's SSO, admins
only. Server-side CouchDB access uses credentials from the host
environment, like the other tools.

Group document schema (shared with the extension):
    {
      "_id": "<uuid>",
      "type": "tab-group",
      "name": "2026/11/17 3:49 PM",          # display name; rename changes ONLY this
      "created_at": "2026-11-17T21:49:00.000Z",  # ISO; always preserved, always displayed
      "tabs": [{"title": "...", "url": "...",
                "favicon": "https://www.google.com/s2/favicons?domain=...&sz=32"}]
    }
URLs are unique within one group (extension dedupes at save time).
"""

import os
import sys

from flask import Flask, jsonify, render_template, request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from _couch import CouchDB  # noqa: E402

app = Flask(__name__)
app.json.ensure_ascii = False

DB_NAME = os.getenv("TABS_DB", "tabs")


def _db():
    return CouchDB(DB_NAME)


def _groups(db=None):
    db = db or _db()
    docs = [d for d in db.all_docs() if d.get("type") == "tab-group"]
    docs.sort(key=lambda d: d.get("created_at", ""), reverse=True)
    return docs


def _clean(doc):
    return {
        "id": doc.get("_id"),
        "name": doc.get("name", ""),
        "created_at": doc.get("created_at", ""),
        "tab_count": len(doc.get("tabs") or []),
        "tabs": [
            {
                "title": t.get("title", ""),
                "url": t.get("url", ""),
                "favicon": t.get("favicon"),
            }
            for t in (doc.get("tabs") or [])
        ],
    }


def _matches(entry, q):
    ql = q.lower()
    return ql in (entry.get("title") or "").lower() or ql in (
        entry.get("url") or ""
    ).lower()


@app.route("/")
def index():
    return render_template("index.html")


@app.after_request
def no_cache(response):
    response.headers["Cache-Control"] = "no-cache"
    return response


@app.route("/api/groups")
def list_groups():
    q = (request.args.get("q") or "").strip()
    out = []
    for doc in _groups():
        tabs = doc.get("tabs") or []
        if q:
            tabs = [t for t in tabs if _matches(t, q)]
            if not tabs:
                continue  # search hides groups with no matching tabs
        cleaned = _clean(doc)
        cleaned["tabs"] = [
            {"title": t.get("title", ""), "url": t.get("url", ""),
             "favicon": t.get("favicon")}
            for t in tabs
        ]
        cleaned["tab_count"] = len(tabs)
        out.append(cleaned)
    return jsonify({"total": len(out), "groups": out})


@app.route("/api/groups/<group_id>/delete", methods=["POST"])
def delete_group(group_id):
    db = _db()
    doc = db.get(group_id)
    if not doc or doc.get("type") != "tab-group":
        return jsonify({"error": "not found"}), 404
    db.delete(group_id)
    return jsonify({"status": "ok"})


@app.route("/api/groups/<group_id>/tabs/<int:index>/delete", methods=["POST"])
def delete_tab(group_id, index):
    db = _db()
    doc = db.get(group_id)
    if not doc or doc.get("type") != "tab-group":
        return jsonify({"error": "not found"}), 404
    tabs = doc.get("tabs") or []
    if index < 0 or index >= len(tabs):
        return jsonify({"error": "bad index"}), 400
    expected_url = (request.args.get("url") or "").strip()
    if expected_url and tabs[index].get("url") != expected_url:
        # The group changed elsewhere since it was listed; refuse rather
        # than delete the wrong entry.
        return jsonify({"error": "entry moved — reload and retry"}), 409
    tabs.pop(index)
    doc["tabs"] = tabs
    if not tabs:
        db.delete(group_id)
        return jsonify({"status": "ok", "group_deleted": True})
    db.update(doc)
    return jsonify({"status": "ok", "group_deleted": False})
