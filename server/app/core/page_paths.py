"""Which page paths the site serves as written. The bot filter refuses a path outside the
page shape, one starting with a probe's prefix, and one over the length guard; seo_head
redirects a page path holding a capital to its lowercase spelling. One copy of each rule,
read by both and by the seed check (scripts/db/page_anchors.py), so the check and the
site can't disagree. It needs nothing that reads the app's settings: the seed check runs
without them."""

import re

from app.core.segments import is_text_segment

# Pure bot-signature path prefixes that pass the regex but are never legitimate
BOT_SIGNATURES = (
    # WordPress
    '/wp-admin',
    '/wp-content',
    '/wp-includes',
    '/wp-login',
    '/wp-json',
    '/wp-config',
    '/wordpress',

    # Other CMS admin panels
    '/phpmyadmin',
    '/administrator',    # Joomla
    '/typo3',            # TYPO3
    '/ghost',            # Ghost CMS
    '/drupal',
    '/joomla',
    '/magento',
    '/admin/controller',

    # Framework / stack probes
    '/laravel',
    '/symfony',
    '/codeigniter',
    '/kubernetes',
    '/terraform',
    '/jenkins',

    # System/config probes (lowercase versions that regex misses)
    '/etc/',
    '/proc/',
    '/var/',
    '/tmp/',
    '/actuator',         # Spring Boot actuator
    '/server-status',
    '/server-info',
    '/xmlrpc',
    '/kubeconfig',

    # API docs / dev tools probes
    '/swagger',
    '/scalar',
    '/v3/api-docs',
    '/api-docs',
    '/docs',           # FastAPI Swagger UI
    '/redoc',          # FastAPI ReDoc UI
    '/graphql',
    '/graphiql',
    '/playground',
    '/graphql-playground',
    '/voyager',
    '/mini-profiler-resources',
    '/debug',

    # Spring Boot / k8s management
    '/manage',
    '/management',
    '/healthz',
    '/livez',
    '/readyz',

    # Common attack endpoints
    '/shell',
    '/cmd',
    '/webshell',
    '/backdoor',
    '/phpinfo',

    # Directory listing probes
    '/static',
    '/content',
    '/files',
    '/uploads',
)

# Paths that look like normal URL segments (letters, digits, hyphens, slashes — no empty segments).
# Each '/' is a mandatory delimiter between segments so a slash-free run has exactly one
# decomposition — this keeps matching LINEAR. Do NOT rewrite as `(?:[a-z0-9\-]+/?)*`: that
# nested-quantifier form backtracks catastrophically (ReDoS) on inputs like a long alnum run
# followed by a '.' (e.g. a hashed `*.webp`), which pins the GIL and gets the worker SIGKILLed
# by uvicorn's health-check.
SPA_SAFE_PATH = re.compile(r'^/([a-z0-9\-]+(?:/[a-z0-9\-]+)*/?)?$')

# The length guard, before the shape test (which is linear already). The deepest page route
# is walkthroughs/:type/:slug; the longest real path in the sitemap is 66 characters, and
# the type and slug columns (50 and 150 characters) keep such a path to about 215, so 512
# only ever refuses absurd probe paths and never clips a real page.
MAX_PATH_LENGTH = 512


def normalize_path(path: str) -> str:
    """The path the bot filter's rules judge: lowercase, without trailing slashes."""
    return path.lower().rstrip('/') or '/'


def is_probe(normalized: str) -> bool:
    """Starts with a probe's prefix (normalize_path's spelling)."""
    return normalized.startswith(BOT_SIGNATURES)


def too_long(normalized: str) -> bool:
    return len(normalized) > MAX_PATH_LENGTH


def page_shaped(normalized: str) -> bool:
    """Lowercase letters, digits and hyphens between single slashes."""
    return bool(SPA_SAFE_PATH.match(normalized))


# A page path: ASCII letters, digits and hyphens between single slashes.
PAGE_PATH = re.compile(r'(?:/[A-Za-z0-9-]+)+')
CAPITAL = re.compile(r'[A-Z]')


def lowercase_page_path(path: str) -> str | None:
    """The lowercase spelling of a decoded page path holding a capital, without a trailing
    slash; None for one already lowercase, for the API's, and for anything that isn't a page
    path. Twin of client/src/utils/lowercasePath.ts; their test tables match row for row."""
    trimmed = path.rstrip('/')
    if not PAGE_PATH.fullmatch(trimmed) or not CAPITAL.search(trimmed):
        return None
    lowered = trimmed.lower()
    if lowered == '/api' or lowered.startswith('/api/'):
        return None
    return lowered


def served_as_written(path: str) -> str | None:
    """Why the site doesn't open a page path (decoded, as the router matches it) as written,
    or None: the path guard answers one that isn't printable text with the 404 page, seo_head
    redirects one holding a capital, and the bot filter refuses one starting with a probe's
    prefix, one over its length guard, and one outside the page shape."""
    if not is_text_segment(path):
        return "holds a character that isn't printable text, which the site answers with its 404 page"
    if lowercase_page_path(path):
        return "holds a capital, which the site redirects to its lowercase spelling"
    normalized = normalize_path(path)
    if is_probe(normalized):
        return "starts as a probe for another kind of site does, which the site refuses"
    if too_long(normalized):
        return f"is over {MAX_PATH_LENGTH} characters, which the site refuses"
    if not page_shaped(normalized):
        return ("holds something other than lowercase letters, digits and hyphens between single "
                "slashes, which the site refuses")
    return None
