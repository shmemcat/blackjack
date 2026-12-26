"""WSGI entrypoint for Gunicorn (1 worker, 1 replica, threading async mode)."""

from .application import create_app

app, socketio = create_app()
