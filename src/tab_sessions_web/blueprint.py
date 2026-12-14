"""Tab Sessions web: a read-and-cleanup view over a CouchDB database
of saved browser tab groups.

The web half of the Tab Sessions Chrome extension
(../../tab_sessions/extension): one document per saved group, written
by the extension and consumed here. Read and cleanup only: list
groups, search tab titles/URLs, delete a whole group, delete a single
tab entry. No restore, no rename, no save; the extension page owns
those.

The shared web-tools host mounts this blueprint at a tool prefix; a
whole-vhost rewrite in front of the host keeps browser URLs clean, so
every frontend fetch is RELATIVE and routing is by prefix. The browser
never talks to CouchDB and never holds credentials: all database
access is server-side (couch.py, credentials from the host
environment, no defaults).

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

from flask import Blueprint, Flask, jsonify, render_template, request

from .couch import CouchDB

bp = Blueprint("tab_sessions_web", __name__, template_folder="templates")

# The package version, stamped on every response this blueprint
# serves. The host deploys this package by fast-forwarding a serving
# clone and restarting, so the header is the live version signal:
# `curl -I` the page and compare with the repo.
VERSION = "0.1.0"


@bp.after_request
def _version_header(response):
    response.headers["X-Tab-Sessions-Web"] = VERSION
    return response


@bp.after_request
def no_cache(response):
    response.headers["Cache-Control"] = "no-cache"
    return response


DB_NAME = os.getenv("TAB_SESSIONS_WEB_DB", "tabs")


def register(host_app, url_prefix):
    """Mount this tool on the shared web-tools host.

    The mount contract: the host calls register() with its Flask app
    and the URL prefix for this tool. The one host-level setting this
    package depends on is unescaped UTF-8 JSON, which the standalone
    app set for itself before the split; register() sets it on the
    host so responses stay byte-identical.
    """
    host_app.json.ensure_ascii = False
    host_app.register_blueprint(bp, url_prefix=url_prefix)


def create_app(url_prefix="/"):
    """Standalone development entry: a small Flask app with this
    blueprint mounted. Configuration still comes from the environment
    (see env.example); CouchDB credentials are required.
    """
    app = Flask(__name__)
    register(app, url_prefix)
    return app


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


@bp.route("/")
def index():
    # A UNIQUE template filename, not the usual index.html: the shared
    # web-tools host mounts several blueprint packages in one process,
    # and Flask resolves a template name against every blueprint's
    # folder in registration order, so a bare index.html renders
    # whichever package registered first. A name only this package
    # uses pins the page to THIS blueprint.
    return render_template("tabs.html")


@bp.route("/api/groups")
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


@bp.route("/api/groups/<group_id>/delete", methods=["POST"])
def delete_group(group_id):
    db = _db()
    doc = db.get(group_id)
    if not doc or doc.get("type") != "tab-group":
        return jsonify({"error": "not found"}), 404
    db.delete(group_id)
    return jsonify({"status": "ok"})


@bp.route("/api/groups/<group_id>/tabs/<int:index>/delete", methods=["POST"])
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
