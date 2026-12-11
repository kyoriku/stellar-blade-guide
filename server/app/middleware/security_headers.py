from starlette.middleware.trustedhost import TrustedHostMiddleware
from fastapi import FastAPI, Request, Response
from app.config.settings import settings
from app.core.http_cache import CONTENT_CACHE, SEARCH_CACHE
from app.core.root_icons import root_icon_file


def add_trusted_host_middleware(app: FastAPI):
    """Validate the Host header against settings.ALLOWED_HOSTS (anti-spoofing)."""
    app.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=settings.ALLOWED_HOSTS,
    )


# The ingest host from the client's Sentry DSN, the one place a reported error is sent: one
# organization's host, never a wildcard (tests/test_csp.py).
SENTRY_INGEST_ORIGIN = "https://o4511836633432064.ingest.us.sentry.io"


def add_security_headers_middleware(app: FastAPI):
    CSP = (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com; "
        "style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data: https://res.cloudinary.com https://img.stellarbladeguide.com https://lh3.googleusercontent.com https://cdn.discordapp.com; "
        f"connect-src 'self' https://cloudflareinsights.com {SENTRY_INGEST_ORIGIN}; "
        "font-src 'self'; "
        "base-uri 'self'; "
        "form-action 'self'; "
        "frame-src 'none'; "
        "frame-ancestors 'none'; "
        "object-src 'none';"
    )

    @app.middleware("http")
    async def apply_security_headers(request: Request, call_next):
        response: Response = await call_next(request)

        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Cross-Origin-Opener-Policy"] = "same-origin"
        response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
        response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["Permissions-Policy"] = "geolocation=(), microphone=(), camera=(), payment=()"
        if not settings.DEBUG:
            response.headers["Content-Security-Policy"] = CSP

        # Tell bots not to index /api/ responses
        if request.url.path.startswith("/api/"):
            response.headers["X-Robots-Tag"] = "noindex"

        # Cache-Control — treat 304 like its 200 so conditional GETs stay cacheable
        if request.method in ("GET", "HEAD") and response.status_code in (200, 304):
            if request.url.path.startswith("/assets/"):
                # seo_head's reload script, for an older build's page, sets its own no-store.
                if response.headers.get("Cache-Control") != "no-store":
                    if request.url.path.startswith("/assets/favicon/"):
                        # The icons the pages link have no hash in their names: 6 hours, as for the root icons, never a year.
                        response.headers["Cache-Control"] = "public, max-age=21600"
                    else:
                        response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
            elif request.scope["path"] in ("/robots.txt", "/sitemap.xml", "/ads.txt") or root_icon_file(request.scope["path"]):
                # 6 hours, never a year: these names carry no hash.
                # On the path as routed: request.url.path would take the page at /robots.txt%3Fx for the file.
                response.headers["Cache-Control"] = "public, max-age=21600"
            elif request.url.path.startswith("/api/"):
                # No-store unless the route opted in with CACHE_AS_CONTENT or
                # CACHE_AS_SEARCH (core/http_cache.py), which a route that reads the
                # signed-in user never can. So a route nobody marked is never kept by
                # a browser or the edge, under a content path included.
                policy = getattr(request.state, "cache_policy", None)
                if policy == CONTENT_CACHE:
                    response.headers[
                        "Cache-Control"] = f"public, max-age=3600, s-maxage={settings.CACHE_TTL}, stale-while-revalidate={settings.SWR_TTL}"
                elif policy == SEARCH_CACHE:
                    # Every other cached route is purged by URL when a content
                    # deploy changes it, so a 30-day s-maxage is safe there. Search
                    # is not: its URLs carry an arbitrary ?q= and cannot be
                    # enumerated, so it is absent from CACHED_PREFIXES and no purge
                    # reaches its edge copies. Results are derived from content, so
                    # any content deploy stales them. A deploy clears search:* from
                    # Redis after each COMMIT and again before its purge, so what
                    # can outlast one is the edge's and browsers' copies, each
                    # fresh for at most SEARCH_CACHE_TTL (an hour), instead of a
                    # month.
                    #
                    # stale-while-revalidate is dropped for the same reason: 7 days
                    # of sanctioned staleness has no invalidation path to end it.
                    response.headers["Cache-Control"] = (
                        f"public, max-age={settings.SEARCH_CACHE_TTL}, "
                        f"s-maxage={settings.SEARCH_CACHE_TTL}"
                    )
                else:
                    response.headers["Cache-Control"] = "no-store"
            else:
                response.headers["Cache-Control"] = "no-cache"
        else:
            response.headers["Cache-Control"] = "no-store"

        return response
