"""Run the local Blackjack game service (HTTP + Socket.IO)."""

import os
import sys

from .application import create_app


def main():
    if len(sys.argv) > 1 and sys.argv[1] in {"migrate", "upgrade", "check"}:
        from .schema import main as schema_main

        action = "upgrade" if sys.argv[1] == "migrate" else sys.argv[1]
        sys.argv = [sys.argv[0], action]
        schema_main()
        return

    app, socketio = create_app()
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "5105"))
    socketio.run(
        app,
        host=host,
        port=port,
        debug=False,
        use_reloader=False,
        allow_unsafe_werkzeug=True,
    )


if __name__ == "__main__":
    main()
