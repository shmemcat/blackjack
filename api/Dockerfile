FROM python:3.11-slim
COPY --from=ghcr.io/astral-sh/uv:0.13.1 /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_LINK_MODE=copy PYTHONUNBUFFERED=1
COPY pyproject.toml uv.lock ./
COPY blackjack_server ./blackjack_server
RUN uv sync --locked --no-dev
ARG VERSION=development
ARG REVISION=unknown
ENV PATH="/app/.venv/bin:$PATH" \
    BLACKJACK_SERVER_VERSION=$VERSION \
    BLACKJACK_SOURCE_REVISION=$REVISION \
    BLACKJACK_AUTO_CREATE_SCHEMA=0 \
    BLACKJACK_REQUIRE_ACCOUNTS=1
RUN useradd --create-home game && mkdir -p /app/.local && chown -R game:game /app
USER game
EXPOSE 5105
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:5105/ready', timeout=2)"
CMD ["gunicorn", "--workers", "1", "--threads", "128", "--worker-class", "gthread", "--bind", "0.0.0.0:5105", "blackjack_server.wsgi:app"]
