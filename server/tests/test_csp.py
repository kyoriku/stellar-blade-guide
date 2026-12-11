"""The production CSP lets the client send error reports to one Sentry ingest host and nowhere else.

The SDK sends with fetch, which connect-src governs, so that directive alone names the host: one
organization's, never a wildcard, which would admit every Sentry customer's ingest.
"""

import re
from pathlib import Path

from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.config.settings import settings
from app.middleware.security_headers import SENTRY_INGEST_ORIGIN, add_security_headers_middleware

INGEST_HOST = re.compile(r"https://o[0-9]+\.ingest(?:\.(?:us|de))?\.sentry\.io")


async def _csp(monkeypatch, debug: bool):
    monkeypatch.setattr(settings, "DEBUG", debug)
    app = FastAPI()

    @app.get("/")
    async def page():
        return {}

    add_security_headers_middleware(app)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        return (await client.get("/")).headers.get("content-security-policy")


def test_the_ingest_origin_is_one_organizations_host():
    assert INGEST_HOST.fullmatch(SENTRY_INGEST_ORIGIN)


async def test_connect_src_adds_only_the_ingest_host(monkeypatch):
    csp = await _csp(monkeypatch, debug=False)
    directives = dict(d.strip().split(" ", 1) for d in csp.split(";") if d.strip())
    assert directives["connect-src"] == f"'self' https://cloudflareinsights.com {SENTRY_INGEST_ORIGIN}"


async def test_debug_sends_no_csp(monkeypatch):
    assert await _csp(monkeypatch, debug=True) is None


async def test_the_envelope_spec_serves_this_policy(monkeypatch):
    """e2e/specs/sentry-envelope.spec.ts serves its build under this policy, with its own fake ingest host."""
    spec = Path(__file__).resolve().parents[2] / "e2e" / "specs" / "sentry-envelope.spec.ts"
    line = re.search(r'^const CSP = "(.*)";$', spec.read_text(), re.MULTILINE)
    csp = await _csp(monkeypatch, debug=False)
    assert line is not None
    assert line[1] == csp.replace(SENTRY_INGEST_ORIGIN, "https://o0.ingest.us.invalid")
