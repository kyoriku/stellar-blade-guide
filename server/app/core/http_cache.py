"""Shared HTTP caching helpers: the conditional-request comparison, and the marks
a route opts in to caching with.

Lives in core/ rather than beside any caller. The API ETag middleware and the SPA
shell share etag_matches, and the middleware must not import from seo_head: that
would invert the layering and drag settings, the cache and the walkthroughs router
into a middleware module. The routers carry the marks, for security_headers, and
the routers must not import from the middleware package.
"""
from fastapi import Depends, Request
from fastapi.security.base import SecurityBase

# What a successful /api GET may be kept as; security_headers.py holds each one's
# header.
CONTENT_CACHE = "content"
SEARCH_CACHE = "search"


def reads_signed_in_user(dependant) -> bool:
    """Whether a route's dependencies take a credential: get_current_user, its
    optional twin and require_role all read the bearer token through HTTPBearer, a
    SecurityBase. A route that reads a cookie or a header by hand isn't seen."""
    return any(isinstance(d.call, SecurityBase) or reads_signed_in_user(d) for d in dependant.dependencies)


def _cache_as(policy: str):
    async def cache_policy(request: Request) -> None:
        # Never on a route that reads the signed-in user, even one marked by mistake.
        route = request.scope.get("route")
        if route is not None and not reads_signed_in_user(route.dependant):
            request.state.cache_policy = policy
    return Depends(cache_policy)


# A route opts in with dependencies=[CACHE_AS_CONTENT] or [CACHE_AS_SEARCH].
CACHE_AS_CONTENT = _cache_as(CONTENT_CACHE)
CACHE_AS_SEARCH = _cache_as(SEARCH_CACHE)


def etag_matches(if_none_match: str, etag: str) -> bool:
    """Weak comparison of an If-None-Match header against one ETag, per
    RFC 9110 §8.8.3.2 / §13.1.2.

    Three things a plain `==` gets wrong, all of which mean a client that
    already holds the current body is sent the whole thing again:

    - `W/"abc"` never equals `"abc"`. Intermediaries may weaken a validator
      when they transform a representation, and the weak form is what comes
      back on the next revalidation.
    - `If-None-Match` is a list. A client holding several validators for a URL
      sends `"a", "b"`, which matches neither entry as a whole string.
    - `*` matches any existing representation and is how a client asks
      "anything you have".

    Weak comparison is the correct rule for If-None-Match specifically: the
    spec reserves strong comparison for Range requests, where byte offsets have
    to refer to the identical representation. For a 304 it is enough that the
    representations are semantically equivalent.
    """
    if if_none_match.strip() == '*':
        return True
    for candidate in if_none_match.split(','):
        candidate = candidate.strip()
        if candidate.startswith('W/'):
            candidate = candidate[2:]
        if candidate == etag:
            return True
    return False
