import logging
import re
from urllib.parse import urlparse
from fastapi import Request
from fastapi.responses import Response
from app.config.settings import settings
from app.core.colours import RED, RESET
from app.core.logging import LOG_HOST_MAX, LOG_PATH_MAX, sanitize_log_field
from app.core.page_paths import is_probe, normalize_path, page_shaped, too_long
from app.core.root_icons import root_icon_file
from app.middleware.not_found import refusal, under_api

logger = logging.getLogger("api")

REFERER_ALLOWED_HOSTS = {
    "stellarbladeguide.com",
    "www.stellarbladeguide.com",
    "localhost",
    "127.0.0.1",
}

REFERER_EXEMPT_PATHS = {
    "/api/health",
}

REFERER_EXEMPT_PREFIXES = (
    "/api/auth/",
)

ALLOWED_PREFIXES = (
    '/api/',
    '/assets/',
    '/.well-known/',
)

ALLOWED_EXACT = {
    '/robots.txt',
    '/sitemap.xml',
    # ads.txt names the sellers authorized to sell ads on the site. Like the two
    # above, it contains a '.' so SPA_SAFE_PATH rejects it, and this set is its
    # only way through.
    '/ads.txt',
}

# Punctuation a link picks up from the sentence around it, as in "(see .../levels/eidos-7.)".
TRAILING_MARKS = '.,)!'
# A . or .. segment: path syntax a browser resolves before sending, so no browser sends one.
DOT_SEGMENT = re.compile(r'/\.\.?(?=/|$)')


def _ends_in_punctuation(path: str) -> bool:
    """Whether the path as routed is a page path (ASCII, any case, never the API's) with a run of
    TRAILING_MARKS on its end, slashes among them: what a redirect to the page would serve."""
    trimmed = path.rstrip('/')
    if not trimmed.endswith(tuple(TRAILING_MARKS)) or not trimmed.isascii() or DOT_SEGMENT.search(trimmed):
        return False
    core = trimmed.rstrip('/' + TRAILING_MARKS).lower() or '/'
    return not under_api(core) and page_shaped(core)


async def _reject(request: Request, reason: str) -> Response:
    # reject_reason is printed by the logging middleware. It logs /api/ paths (so the referer
    # rule's reason shows) and, of page paths, only a GET or HEAD refused under
    # trailing-punctuation; the rest are set too, so a blank reason never has to be read as
    # "reached the router". A page request gets the client's 404 page, so someone who
    # mistypes an address still sees the site.
    request.state.reject_reason = reason
    return await refusal(request, {"error": "Not Found"})


async def bot_filter_middleware(request: Request, call_next):
    original_path = request.url.path
    normalized = normalize_path(original_path)

    # Skip in local dev (same pattern as origin_check)
    if settings.DEBUG:
        return await call_next(request)

    # Block /api/* requests with a Referer from an unrecognised domain
    if (
        original_path.startswith("/api/")
        and original_path not in REFERER_EXEMPT_PATHS
        and not original_path.startswith(REFERER_EXEMPT_PREFIXES)
    ):
        referer = request.headers.get("referer")
        if referer:
            try:
                hostname = urlparse(referer).hostname or ""
            except ValueError:
                # A malformed bracketed host (http://[x]/) makes urlparse raise. That's
                # no allowed host either, and must not become a 500 with a traceback.
                hostname = ""
            if hostname not in REFERER_ALLOWED_HOSTS:
                # The host only: it's all the rule reads, and the rest of another site's
                # address can carry its visitor's data.
                logger.warning("%sBlocked referer %s on %s%s", RED,
                               sanitize_log_field(hostname or "-", LOG_HOST_MAX),
                               sanitize_log_field(original_path, LOG_PATH_MAX), RESET)
                return await _reject(request, "referer")

    # Allow API, static assets, and SEO files (case-sensitive), the files on the path as routed:
    # request.url.path ends at a decoded ? or #, so it would take /robots.txt%3Fx for /robots.txt.
    if original_path.startswith(ALLOWED_PREFIXES) or request.scope["path"] in ALLOWED_EXACT:
        return await call_next(request)

    # The icons asked for by name at the root, judged on the path as routed (app/core/root_icons.py)
    if root_icon_file(request.scope["path"]):
        return await call_next(request)

    # Block known bot-signature paths (checked before the shape since they'd otherwise pass)
    if is_probe(normalized):
        return await _reject(request, "bot-signature")

    # The length guard (app/core/page_paths.py), before the shape test.
    if too_long(normalized):
        return await _reject(request, "path-length")

    # Allow normal-shaped URLs through to React Router
    if page_shaped(normalized):
        return await call_next(request)

    # A GET or HEAD of a page path a pasted link left punctuation on gets its own reason, which
    # the access log writes, so it shows whether real visitors arrive that way.
    if request.method in ("GET", "HEAD") and _ends_in_punctuation(request.scope["path"]):
        return await _reject(request, "trailing-punctuation")

    # Everything else (file extensions, weird chars) = probe
    return await _reject(request, "path-shape")


def add_bot_filter_middleware(app):
    app.middleware("http")(bot_filter_middleware)
