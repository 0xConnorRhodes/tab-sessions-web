"""Tests for the Tab Sessions web blueprint.

FakeDB stands in for couch.CouchDB with the call surface the
blueprint uses (all_docs, get, update, delete). Every fixture is fake:
no test touches a real CouchDB, holds a production credential, or
names one (run-checks enforces that).

The client mounts the blueprint the way the host mounts it, through
register(): that mount contract is part of what these tests cover.
"""

import flask
import pytest

import tab_sessions_web.blueprint as app_module

PREFIX = "/tabs"


def entry(title, url):
    return {"title": title, "url": url,
            "favicon": "https://www.google.com/s2/favicons?domain=x&sz=32"}


def group(_id, created, tabs, name=None):
    return {
        "_id": _id,
        "_rev": "1-x",
        "type": "tab-group",
        "name": name or "2026/11/17 3:49 PM",
        "created_at": created,
        "tabs": tabs,
    }


class FakeDB:
    def __init__(self, docs):
        self.docs = {d["_id"]: dict(d) for d in docs}
        self.deleted = []

    def all_docs(self):
        return [dict(d) for d in self.docs.values()]

    def get(self, doc_id):
        doc = self.docs.get(doc_id)
        return dict(doc) if doc else None

    def update(self, doc):
        self.docs[doc["_id"]] = dict(doc)
        return doc

    def delete(self, doc_id):
        doc = self.docs.pop(doc_id, None)
        if doc:
            self.deleted.append(doc_id)
        return doc is not None


@pytest.fixture
def client(monkeypatch):
    docs = [
        group("g-old", "2026-11-16T10:00:00Z", [
            entry("GitHub", "https://github.com/"),
            entry("Acme", "https://www.example.com/admin"),
        ], name="2026/11/16 4:00 AM"),
        group("g-new", "2026-11-17T21:49:00Z", [
            entry("Hacker News", "https://news.ycombinator.com/"),
            entry("GitHub PR", "https://github.com/example-user/example-repo/pull/1"),
            entry("Docs", "https://docs.python.org/3/"),
        ]),
    ]
    db = FakeDB(docs)
    monkeypatch.setattr(app_module, "DB_NAME", "tabs")
    monkeypatch.setattr(app_module, "_db", lambda: db)
    app = flask.Flask(__name__)
    app_module.register(app, PREFIX)
    return app.test_client(), db


# ------------------------------------------------------------ reads

def test_mount_contract_stamps_version(client):
    tc, _ = client
    r = tc.get(PREFIX + "/")
    assert r.status_code == 200
    assert r.headers["X-Tab-Sessions-Web"] == app_module.VERSION


def test_groups_newest_first(client):
    tc, _ = client
    r = tc.get(PREFIX + "/api/groups")
    assert r.status_code == 200
    ids = [g["id"] for g in r.get_json()["groups"]]
    assert ids == ["g-new", "g-old"]
    newest = r.get_json()["groups"][0]
    assert newest["name"] == "2026/11/17 3:49 PM"
    assert newest["created_at"] == "2026-11-17T21:49:00Z"
    assert newest["tab_count"] == 3
    assert newest["tabs"][0]["title"] == "Hacker News"


def test_search_filters_tabs_and_drops_empty_groups(client):
    tc, _ = client
    r = tc.get(PREFIX + "/api/groups?q=github")
    groups = r.get_json()["groups"]
    assert [g["id"] for g in groups] == ["g-new", "g-old"]
    assert [t["title"] for t in groups[0]["tabs"]] == ["GitHub PR"]
    assert [t["title"] for t in groups[1]["tabs"]] == ["GitHub"]
    assert groups[0]["tab_count"] == 1


def test_search_matches_url_too(client):
    tc, _ = client
    r = tc.get(PREFIX + "/api/groups?q=ycombinator")
    groups = r.get_json()["groups"]
    assert len(groups) == 1
    assert groups[0]["tabs"][0]["title"] == "Hacker News"


def test_search_no_matches(client):
    tc, _ = client
    r = tc.get(PREFIX + "/api/groups?q=zzzznope")
    assert r.get_json() == {"total": 0, "groups": []}


# ------------------------------------------------------------ deletes

def test_delete_group(client):
    tc, db = client
    r = tc.post(PREFIX + "/api/groups/g-old/delete")
    assert r.status_code == 200
    assert db.deleted == ["g-old"]
    assert "g-old" not in db.docs


def test_delete_group_missing(client):
    tc, _ = client
    r = tc.post(PREFIX + "/api/groups/nope/delete")
    assert r.status_code == 404


def test_delete_tab_keeps_group(client):
    tc, db = client
    r = tc.post(PREFIX + "/api/groups/g-new/tabs/1/delete?url="
                "https%3A%2F%2Fgithub.com%2Fexample-user%2Fexample-repo%2Fpull%2F1")
    assert r.status_code == 200
    body = r.get_json()
    assert body["group_deleted"] is False
    tabs = db.docs["g-new"]["tabs"]
    assert [t["title"] for t in tabs] == ["Hacker News", "Docs"]


def test_delete_last_tab_deletes_group(client):
    tc, db = client
    r = tc.post(PREFIX + "/api/groups/g-old/tabs/1/delete?url=https%3A%2F%2Fwww.example.com%2Fadmin")
    assert r.status_code == 200
    assert r.get_json()["group_deleted"] is False
    # One tab left — deleting it empties and removes the group.
    r = tc.post(PREFIX + "/api/groups/g-old/tabs/0/delete?url=https%3A%2F%2Fgithub.com%2F")
    assert r.status_code == 200
    assert r.get_json()["group_deleted"] is True
    assert "g-old" not in db.docs


def test_delete_tab_url_mismatch_is_refused(client):
    tc, db = client
    r = tc.post(PREFIX + "/api/groups/g-new/tabs/0/delete?url=https%3A%2F%2Fwrong.com")
    assert r.status_code == 409
    # Nothing was removed.
    assert len(db.docs["g-new"]["tabs"]) == 3


def test_delete_tab_bad_index(client):
    tc, _ = client
    r = tc.post(PREFIX + "/api/groups/g-new/tabs/9/delete?url=x")
    assert r.status_code == 400


# ------------------------------------------------------------ index page

def test_index_page_serves(client):
    tc, _ = client
    r = tc.get(PREFIX + "/")
    assert r.status_code == 200
    assert b"Search tab titles and URLs" in r.data
