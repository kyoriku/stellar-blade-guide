"""
Cache-Control contract (app/middleware/security_headers.py).

These headers decide what shared caches are allowed to keep and for how long,
and the site has no way to reach into an edge cache other than the by-URL purge
in scripts/cache/purge_api_cache.py. So the rule underneath every test here is:
a route may only advertise an s-maxage it can actually invalidate.

The content routes can — a prod seed purges them by URL — so 30 days is safe.
/api/search cannot: its URLs carry an arbitrary ?q= and cannot be enumerated,
which is why it is absent from CACHED_PREFIXES and always will be. Its TTL is
therefore the only bound on how long a stale result can survive.

Every other /api answer is no-store. A route opts in with CACHE_AS_CONTENT or
CACHE_AS_SEARCH (app/core/http_cache.py), and a route that reads the signed-in
user never gets a public header, even marked, so a route nobody marked fails safe.

Following the house pattern, each test builds a bare app with only the layer
under test.
"""
import re
from pathlib import Path

import pytest
import pytest_asyncio
from unittest.mock import AsyncMock
from types import SimpleNamespace

from fastapi import APIRouter, Depends, FastAPI, HTTPException
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.routing import APIRoute
from httpx import ASGITransport, AsyncClient

from app.config.settings import settings
from app.core.auth import get_current_user, get_current_user_optional, require_role
from app.core.http_cache import (
    CACHE_AS_CONTENT, CACHE_AS_SEARCH, CONTENT_CACHE, SEARCH_CACHE, reads_signed_in_user,
)
from app.db.database import get_db
from app.middleware.etag import ETagMiddleware
from app.middleware.rate_limit import setup_rate_limiter
from app.middleware.security_headers import add_security_headers_middleware
from app.routers import (
    admin, auth, collectibles, comments, health, notifications, progress, search, users, walkthroughs,
)
from app.routers import search as search_route
from app.services import collectibles as collectibles_service
from scripts.cache.purge_api_cache import CACHED_PREFIXES


def _parse_cache_control(value):
    """`public, max-age=3600, s-maxage=3600` -> {'public': True, 'max-age': 3600, ...}"""
    out = {}
    for part in value.split(","):
        part = part.strip()
        if "=" in part:
            k, v = part.split("=", 1)
            out[k.strip()] = int(v) if v.strip().isdigit() else v.strip()
        elif part:
            out[part] = True
    return out


@pytest_asyncio.fixture
async def headers_client():
    """Stub routes under the real security-headers middleware. The search and content
    stubs opt in as the real routes do; the catch-all opts in to nothing."""
    app = FastAPI()

    @app.get("/api/search/", dependencies=[CACHE_AS_SEARCH])
    async def search_stub():
        return JSONResponse({"ok": True})

    for path in ("/api/collectibles/", "/api/walkthroughs/", "/api/levels/{name}",
                 "/api/collectibles/{name}", "/api/upgrades/{name}", "/api/cosmetics/{name}"):
        @app.get(path, dependencies=[CACHE_AS_CONTENT])
        async def content_stub():
            return JSONResponse({"ok": True})

    @app.get("/{full_path:path}")
    async def ok(full_path: str):
        return JSONResponse({"ok": True})

    @app.post("/{full_path:path}")
    async def created(full_path: str):
        return JSONResponse({"ok": True}, status_code=201)

    add_security_headers_middleware(app)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


async def _cc(client, path, method="get"):
    r = await getattr(client, method)(path)
    return _parse_cache_control(r.headers["cache-control"])


# ── /api/search: the TTL is the edge's only bound, and Redis uses it too ─────

async def test_search_s_maxage_matches_its_redis_ttl(headers_client):
    cc = await _cc(headers_client, "/api/search/?q=nano")
    assert cc["s-maxage"] == settings.SEARCH_CACHE_TTL


async def test_search_does_not_fall_through_to_the_content_branch(headers_client):
    """The bug this fixes: search took the content branch and promised shared
    caches CACHE_TTL (a month in prod) of an entry nothing can evict.

    Asserted structurally rather than by magnitude. CACHE_TTL is env-overridable
    and is 300 in this dev container, so "search is shorter than content" is not
    a property that holds everywhere — what must hold is that search is bound to
    its own TTL and does not inherit the purgeable routes' header.
    """
    search = await _cc(headers_client, "/api/search/?q=nano")
    content = await _cc(headers_client, "/api/collectibles/")
    assert search != content
    assert search["s-maxage"] == settings.SEARCH_CACHE_TTL
    assert content["s-maxage"] == settings.CACHE_TTL


async def test_search_has_no_stale_while_revalidate(headers_client):
    """SWR sanctions extra staleness beyond the TTL, and search has no
    invalidation path to bring that window to an end early."""
    cc = await _cc(headers_client, "/api/search/?q=nano")
    assert "stale-while-revalidate" not in cc


async def test_search_total_staleness_window_is_bounded_by_the_ttl(headers_client):
    """Worst case must stay ~1h at the edge, not s-maxage + 7 days."""
    cc = await _cc(headers_client, "/api/search/?q=nano")
    window = cc["s-maxage"] + cc.get("stale-while-revalidate", 0)
    assert window == settings.SEARCH_CACHE_TTL


async def test_search_is_still_publicly_cacheable(headers_client):
    """Lowering the TTL must not turn into no-store — the 1h edge cache is what
    absorbs repeated searches for the same term."""
    cc = await _cc(headers_client, "/api/search/?q=nano")
    assert cc.get("public") is True
    assert "no-store" not in cc


# ── the other branches must be untouched ─────────────────────────────────────

@pytest.mark.parametrize("path", [
    "/api/collectibles/", "/api/levels/xion", "/api/walkthroughs/",
    "/api/upgrades/gear", "/api/cosmetics/glasses", "/api/collectibles/supply-boxes",
])
async def test_purgeable_content_routes_keep_the_long_ttl(headers_client, path):
    """These are enumerable and purged by URL whenever a content deploy changes
    them, so a 30-day s-maxage remains correct for them."""
    cc = await _cc(headers_client, path)
    assert cc["s-maxage"] == settings.CACHE_TTL
    assert cc["stale-while-revalidate"] == settings.SWR_TTL


async def test_non_get_is_no_store(headers_client):
    cc = await _cc(headers_client, "/api/search/", method="post")
    assert cc == {"no-store": True}


# ── which routes may be cached: each opts in on its own route ────────────────

# Every router app/main.py mounts under the API prefix, in its order.
ROUTERS = {
    "health.router": health.router,
    "collectibles.levels_router": collectibles.levels_router,
    "collectibles.collectibles_router": collectibles.collectibles_router,
    "collectibles.upgrades_router": collectibles.upgrades_router,
    "collectibles.cosmetics_router": collectibles.cosmetics_router,
    "walkthroughs.router": walkthroughs.router,
    "auth.router": auth.router,
    "users.router": users.router,
    "comments.router": comments.router,
    "progress.router": progress.router,
    "search.router": search.router,
    "notifications.router": notifications.router,
    "admin.router": admin.router,
}

# What each /api GET route may be kept as, None for no-store. A new GET route fails
# the table test until it is listed here.
GET_ROUTE_POLICIES = {
    "/api/health": None,
    "/api/levels/{level_name}": CONTENT_CACHE,
    "/api/collectibles/": CONTENT_CACHE,
    "/api/collectibles/{type_name}": CONTENT_CACHE,
    "/api/upgrades/{type_name}": CONTENT_CACHE,
    "/api/cosmetics/{type_name}": CONTENT_CACHE,
    "/api/walkthroughs/": CONTENT_CACHE,
    "/api/walkthroughs/{walkthrough_type}": CONTENT_CACHE,
    "/api/walkthroughs/{walkthrough_type}/{slug}": CONTENT_CACHE,
    "/api/auth/google": None,
    "/api/auth/google/callback": None,
    "/api/auth/discord": None,
    "/api/auth/discord/callback": None,
    "/api/comments/{content_type}/{content_id}": None,
    "/api/progress": None,
    "/api/search/": SEARCH_CACHE,
    "/api/notifications": None,
    "/api/users/me/stats": None,
    "/api/admin/users": None,
}

MAIN_PY = Path(__file__).resolve().parents[1] / "app" / "main.py"


def _api_routes():
    app = FastAPI()
    for router in ROUTERS.values():
        app.include_router(router, prefix=settings.API_PREFIX)
    return [r for r in app.routes if isinstance(r, APIRoute)]


def _route_policy(route):
    """The policy a route's mark asks for, None when it has none or reads the signed-in user."""
    marks = {CACHE_AS_CONTENT.dependency: CONTENT_CACHE, CACHE_AS_SEARCH.dependency: SEARCH_CACHE}
    found = [marks[d.call] for d in route.dependant.dependencies if d.call in marks]
    assert len(found) <= 1, f"{route.path} carries more than one mark"
    return None if not found or reads_signed_in_user(route.dependant) else found[0]


def test_the_routers_are_the_ones_main_mounts():
    mounted = re.findall(r"^app\.include_router\(([\w.]+), prefix=settings\.API_PREFIX\)$", MAIN_PY.read_text(), re.M)
    assert mounted == list(ROUTERS)


def test_every_api_get_route_opts_in_as_listed():
    got = {r.path: _route_policy(r) for r in _api_routes() if "GET" in r.methods}
    assert got == GET_ROUTE_POLICIES


# A stand-in for a signed-in reader; each user dependency is overridden to return it.
READER = SimpleNamespace(id=1, role="admin")


@pytest_asyncio.fixture
async def marked_client():
    """Stub routes behind the real ETag layer and security headers, in the production
    order (security headers outermost), so a 304 is checked as well as a 200."""
    app = FastAPI()

    @app.get("/api/levels/{name}", dependencies=[CACHE_AS_CONTENT])
    async def content(name: str):
        return {"level": name}

    @app.get("/api/search/", dependencies=[CACHE_AS_SEARCH])
    async def found():
        return {"results": []}

    # Under a content path, and under no prefix the site knows; neither is marked.
    @app.get("/api/levels/{name}/extra")
    async def unmarked(name: str):
        return {"extra": name}

    @app.get("/api/brand-new")
    async def brand_new():
        return {"new": True}

    # Marked, but each reads the signed-in user, under a content path.
    @app.get("/api/levels/{name}/mine", dependencies=[CACHE_AS_CONTENT])
    async def mine(name: str, user=Depends(get_current_user)):
        return {"mine": name}

    @app.get("/api/levels/{name}/maybe-mine", dependencies=[CACHE_AS_CONTENT])
    async def maybe_mine(name: str, user=Depends(get_current_user_optional)):
        return {"maybe": name}

    @app.get("/api/levels/{name}/admin", dependencies=[CACHE_AS_CONTENT, Depends(require_role("admin"))])
    async def admin_only(name: str):
        return {"admin": name}

    admin_router = APIRouter(prefix="/api/levels/staff", dependencies=[Depends(require_role("admin"))])

    @admin_router.get("/list", dependencies=[CACHE_AS_CONTENT])
    async def staff_list():
        return {"staff": True}

    app.include_router(admin_router)

    # Marked, but failing: a 404 and a 308.
    @app.get("/api/walkthroughs/gone", dependencies=[CACHE_AS_CONTENT])
    async def gone():
        raise HTTPException(status_code=404, detail="Not found")

    @app.get("/api/walkthroughs/moved", dependencies=[CACHE_AS_CONTENT])
    async def moved():
        return RedirectResponse("/api/walkthroughs/", status_code=308)

    app.dependency_overrides[get_current_user] = lambda: READER
    app.dependency_overrides[get_current_user_optional] = lambda: READER
    app.add_middleware(ETagMiddleware)
    add_security_headers_middleware(app)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


async def _twice(client, path):
    """The 200, then the 304 its ETag earns."""
    first = await client.get(path)
    assert first.status_code == 200 and "etag" in first.headers, path
    again = await client.get(path, headers={"If-None-Match": first.headers["etag"]})
    assert again.status_code == 304 and again.headers["etag"] == first.headers["etag"], path
    return first, again


@pytest.mark.parametrize("path", ["/api/levels/eidos-7/extra", "/api/brand-new"])
async def test_a_get_route_nobody_marked_gets_no_store(marked_client, path):
    for r in await _twice(marked_client, path):
        assert r.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("path", [
    "/api/levels/eidos-7/mine", "/api/levels/eidos-7/maybe-mine",
    "/api/levels/eidos-7/admin", "/api/levels/staff/list",
])
async def test_a_signed_in_route_under_a_content_path_gets_no_store_even_marked(marked_client, path):
    for r in await _twice(marked_client, path):
        assert r.headers["cache-control"] == "no-store"


async def test_a_marked_route_keeps_its_header_on_a_304(marked_client):
    for r in await _twice(marked_client, "/api/levels/eidos-7"):
        assert _parse_cache_control(r.headers["cache-control"]) == {
            "public": True, "max-age": 3600, "s-maxage": settings.CACHE_TTL,
            "stale-while-revalidate": settings.SWR_TTL,
        }
    for r in await _twice(marked_client, "/api/search/"):
        assert _parse_cache_control(r.headers["cache-control"]) == {
            "public": True, "max-age": settings.SEARCH_CACHE_TTL, "s-maxage": settings.SEARCH_CACHE_TTL,
        }


@pytest.mark.parametrize("path,status", [("/api/walkthroughs/gone", 404), ("/api/walkthroughs/moved", 308)])
async def test_a_marked_route_that_fails_gets_no_store(marked_client, path, status):
    r = await marked_client.get(path, follow_redirects=False)
    assert (r.status_code, r.headers["cache-control"]) == (status, "no-store")


@pytest_asyncio.fixture
async def content_routes_client(monkeypatch):
    """The real content routers behind the ETag layer and security headers, each
    route's Redis read a hit, so no database is reached. The hit comes back as a
    response, so no response model applies to the stand-in body."""
    async def hit(*args, **kwargs):
        return JSONResponse({"cached": True})

    for module in (collectibles, collectibles_service, walkthroughs):
        monkeypatch.setattr(module, "get_cache", hit)

    app = FastAPI()
    setup_rate_limiter(app)
    for name, router in ROUTERS.items():
        if name.startswith(("collectibles.", "walkthroughs.")):
            app.include_router(router, prefix=settings.API_PREFIX)

    async def override_get_db():
        yield AsyncMock()

    app.dependency_overrides[get_db] = override_get_db
    app.add_middleware(ETagMiddleware)
    add_security_headers_middleware(app)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


@pytest.mark.parametrize("path", [
    "/api/levels/eidos-7", "/api/collectibles/", "/api/collectibles/documents",
    "/api/upgrades/gear", "/api/cosmetics/glasses", "/api/walkthroughs/",
    "/api/walkthroughs/main-story", "/api/walkthroughs/main-story/eve-protocol",
])
async def test_each_real_content_route_sends_the_content_header(content_routes_client, path):
    for r in await _twice(content_routes_client, path):
        assert _parse_cache_control(r.headers["cache-control"]) == {
            "public": True, "max-age": 3600, "s-maxage": settings.CACHE_TTL,
            "stale-while-revalidate": settings.SWR_TTL,
        }


def test_every_content_route_is_one_the_purge_reaches():
    """A route may only advertise an s-maxage it can invalidate: every content route
    sits under the purge's prefixes, and search under none of them."""
    for route in _api_routes():
        policy = _route_policy(route)
        if policy == CONTENT_CACHE:
            assert route.path.startswith(CACHED_PREFIXES), route.path
        elif policy == SEARCH_CACHE:
            assert not route.path.startswith(CACHED_PREFIXES), route.path


# ── files at the root: no hash in their names, so never a year ───────────────

@pytest.mark.parametrize("path", [
    "/robots.txt", "/sitemap.xml", "/ads.txt",
    "/favicon.ico", "/apple-touch-icon.png", "/apple-touch-icon-precomposed.png",
    "/apple-touch-icon-152x152.png", "/apple-touch-icon-152x152-precomposed.png",
])
async def test_root_files_and_icons_get_six_hours(headers_client, path):
    cc = await _cc(headers_client, path)
    assert cc == {"public": True, "max-age": 21600}


@pytest.mark.parametrize("path", [
    "/Favicon.ico", "/favicon.ico/", "/favicon.png", "/apple-touch-icon-152x120.png",
    "/favicon.ico%3Fx",  # the icon rule reads the path as routed, never cut short
])
async def test_a_name_near_a_root_icon_stays_no_cache(headers_client, path):
    cc = await _cc(headers_client, path)
    assert cc == {"no-cache": True}


@pytest.mark.parametrize("path", ["/robots.txt%3Fx", "/sitemap.xml%23x", "/ads.txt%3Fx"])
async def test_a_root_file_with_an_escaped_mark_gets_no_cache(headers_client, path):
    # The app answers these with a page, not the file: judged on the path as routed, never cut short.
    cc = await _cc(headers_client, path)
    assert cc == {"no-cache": True}


async def test_a_root_file_with_a_query_string_keeps_six_hours(headers_client):
    for path in ("/robots.txt?v=1", "/sitemap.xml?v=1", "/ads.txt?v=1"):
        assert await _cc(headers_client, path) == {"public": True, "max-age": 21600}, path


async def test_a_root_file_spelled_with_escapes_keeps_six_hours(headers_client):
    # The path as routed is decoded, so /robots%2Etxt is the file.
    for path in ("/robots%2Etxt", "/sitemap%2Exml", "/ads%2Etxt"):
        assert await _cc(headers_client, path) == {"public": True, "max-age": 21600}, path


# ── /assets: a year, the favicons 6 hours ────────────────────────────────────

@pytest.mark.parametrize("path", ["/assets/favicon/favicon.svg", "/assets/favicon/apple-touch-icon.png"])
async def test_the_favicon_paths_get_six_hours(headers_client, path):
    # The icons the pages link: no hash in their names, like the files at the root.
    cc = await _cc(headers_client, path)
    assert cc == {"public": True, "max-age": 21600}


@pytest.mark.parametrize("path", ["/assets/index-7yxlAZ1J.js", "/assets/favicon.svg", "/assets/favicons/favicon.svg"])
async def test_other_assets_keep_a_year(headers_client, path):
    cc = await _cc(headers_client, path)
    assert cc == {"public": True, "max-age": 31536000, "immutable": True}


# ── the drift guard ──────────────────────────────────────────────────────────

@pytest_asyncio.fixture
async def search_app_client():
    """Real search router behind the real middleware, so the advertised header
    and the actual Redis write can be compared against each other."""
    app = FastAPI()
    setup_rate_limiter(app)
    app.include_router(search_route.router, prefix="/api")
    add_security_headers_middleware(app)

    mock_db = AsyncMock()

    async def override_get_db():
        yield mock_db

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        yield c


async def test_advertised_s_maxage_equals_the_ttl_actually_written_to_redis(
    search_app_client, monkeypatch
):
    """The invariant worth pinning: not that two constants are equal, but that
    the number handed to shared caches is the number the cache entry actually
    lives for. These are set in different modules and would otherwise drift
    silently — a longer header than TTL is precisely the stale-result bug.
    """
    captured = {}

    async def fake_set_cache(key, value, ttl=None):
        captured["ttl"] = ttl
        return True

    monkeypatch.setattr(search_route, "_execute_search", AsyncMock(return_value=([], None)))
    monkeypatch.setattr(search_route, "get_cache", AsyncMock(return_value=None))
    monkeypatch.setattr(search_route, "set_cache", fake_set_cache)

    r = await search_app_client.get("/api/search/?q=nano")
    assert r.status_code == 200
    cc = _parse_cache_control(r.headers["cache-control"])
    assert captured["ttl"] == cc["s-maxage"]
