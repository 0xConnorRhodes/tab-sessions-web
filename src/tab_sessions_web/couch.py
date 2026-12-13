"""CouchDB client for the Tab Sessions web package.

A thin wrapper over CouchDB's REST API carrying exactly the surface
the blueprint uses (all_docs, get, update, delete). One deliberate
rule, inherited from the web-tools estate after the December 2026
CouchDB lockout incident: there are no credential defaults here. The
shared helper this was derived from defaulted the user to the CouchDB
admin, which let a test authenticate to production CouchDB as the
admin. This client reads its credentials from the environment the
host provides and refuses to construct without them:

- TAB_SESSIONS_WEB_COUCH_URL (default: the local CouchDB address)
- TAB_SESSIONS_WEB_COUCH_USER (required)
- TAB_SESSIONS_WEB_COUCH_PASSWORD (required)

The production user is scoped: a member of the tab-groups database
only, never a server admin. The host passes the values through its
environment; see env.example for the shape.
"""

import os

import requests

DEFAULT_COUCH_URL = "http://127.0.0.1:5984"


def _get_url():
    return os.environ.get("TAB_SESSIONS_WEB_COUCH_URL",
                          DEFAULT_COUCH_URL).rstrip("/")


def _get_auth():
    user = os.environ.get("TAB_SESSIONS_WEB_COUCH_USER")
    password = os.environ.get("TAB_SESSIONS_WEB_COUCH_PASSWORD")
    if not user or password is None:
        raise RuntimeError(
            "TAB_SESSIONS_WEB_COUCH_USER and TAB_SESSIONS_WEB_COUCH_PASSWORD "
            "must be set in the environment; this package has no "
            "credential defaults")
    return (user, password)


class CouchDB:
    """Minimal CouchDB client for the tab-group documents."""

    def __init__(self, db_name, url=None, auth=None):
        self.db_name = db_name
        self.url = (url or _get_url()).rstrip("/")
        self.auth = auth or _get_auth()
        self.session = requests.Session()
        self.session.auth = self.auth

    def _db_url(self, path=""):
        return f"{self.url}/{self.db_name}/{path}".rstrip("/")

    def all_docs(self):
        """Every document in the database (rows carry the full doc)."""
        resp = self.session.get(self._db_url("_all_docs"),
                                params={"include_docs": "true"})
        resp.raise_for_status()
        rows = resp.json().get("rows", [])
        return [row.get("doc") for row in rows if row.get("doc")]

    def get(self, doc_id):
        resp = self.session.get(self._db_url(doc_id))
        if resp.status_code == 404:
            return None
        resp.raise_for_status()
        return resp.json()

    def update(self, doc):
        resp = self.session.put(self._db_url(doc["_id"]), json=doc)
        resp.raise_for_status()
        doc["_rev"] = resp.json().get("rev", doc.get("_rev"))
        return doc

    def delete(self, doc_id):
        """Remove one document by id, resolving the current rev first
        so a delete after a concurrent edit elsewhere still lands."""
        doc = self.get(doc_id)
        if doc is None:
            return False
        resp = self.session.delete(
            self._db_url(doc_id), params={"rev": doc["_rev"]})
        resp.raise_for_status()
        return True
