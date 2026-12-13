"""Tab Sessions web: a Flask blueprint package.

A read-and-cleanup web view over a CouchDB database of saved browser
tab groups, the same documents the Tab Sessions Chrome extension
(../tab_sessions/extension) writes. The shared web-tools host mounts
it by calling tab_sessions_web.register(host_app, url_prefix), or by
registering tab_sessions_web.bp itself with that url_prefix.
"""

from .blueprint import VERSION, bp, create_app, register

__all__ = ["VERSION", "bp", "create_app", "register"]
