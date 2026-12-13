"""Tests for the scoped CouchDB client: the no-credential-defaults
rule and the minimal call surface."""

import pytest
import requests

from tab_sessions_web import couch


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    for var in ("TAB_SESSIONS_WEB_COUCH_URL", "TAB_SESSIONS_WEB_COUCH_USER",
                "TAB_SESSIONS_WEB_COUCH_PASSWORD"):
        monkeypatch.delenv(var, raising=False)


def test_refuses_to_construct_without_credentials():
    with pytest.raises(RuntimeError, match="no credential defaults"):
        couch.CouchDB("tabs")


def test_refuses_with_user_but_no_password(monkeypatch):
    monkeypatch.setenv("TAB_SESSIONS_WEB_COUCH_USER", "tab-sessions-web")
    with pytest.raises(RuntimeError):
        couch.CouchDB("tabs")


def test_constructs_from_environment(monkeypatch):
    monkeypatch.setenv("TAB_SESSIONS_WEB_COUCH_URL", "http://couch.internal:5984")
    monkeypatch.setenv("TAB_SESSIONS_WEB_COUCH_USER", "tab-sessions-web")
    monkeypatch.setenv("TAB_SESSIONS_WEB_COUCH_PASSWORD", "pw")
    db = couch.CouchDB("tabs")
    assert db.db_name == "tabs"
    assert db.url == "http://couch.internal:5984"
    assert db.auth == ("tab-sessions-web", "pw")


def test_default_url_is_the_module_constant(monkeypatch):
    # The default lives once in couch.py (and env.example documents
    # it); tests reference the name, never the production address.
    assert couch._get_url() == couch.DEFAULT_COUCH_URL
    assert couch.DEFAULT_COUCH_URL.endswith(":5984")


def test_all_docs_includes_docs(monkeypatch):
    monkeypatch.setenv("TAB_SESSIONS_WEB_COUCH_USER", "u")
    monkeypatch.setenv("TAB_SESSIONS_WEB_COUCH_PASSWORD", "pw")

    class FakeResponse:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return {"rows": [
                {"id": "g1", "doc": {"_id": "g1", "type": "tab-group"}},
                {"id": "x", "doc": None},
            ]}

    class FakeSession:
        auth = None

        def get(self, url, params=None):
            assert url.endswith("/tabs/_all_docs")
            assert params == {"include_docs": "true"}
            return FakeResponse()

    db = couch.CouchDB("tabs")
    db.session = FakeSession()
    assert db.all_docs() == [{"_id": "g1", "type": "tab-group"}]


def test_delete_missing_doc_is_false(monkeypatch):
    monkeypatch.setenv("TAB_SESSIONS_WEB_COUCH_USER", "u")
    monkeypatch.setenv("TAB_SESSIONS_WEB_COUCH_PASSWORD", "pw")

    class FakeResponse:
        status_code = 404

        def raise_for_status(self):
            raise requests.HTTPError("404")

    class FakeSession:
        auth = None

        def get(self, url, params=None):
            return FakeResponse()

    db = couch.CouchDB("tabs")
    db.session = FakeSession()
    assert db.delete("gone") is False
