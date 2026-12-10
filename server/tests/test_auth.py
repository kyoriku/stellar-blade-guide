"""
Tests for auth flow: register, login, token refresh, logout, and protected routes.

Uses the same SQLite-in-memory strategy as other test files, with its own fixture
chain because the User/OAuthAccount tables aren't in conftest's create_all.

fakeredis: conftest.py's autouse patch_redis patches app.core.cache.redis_client.
app/core/auth.py's token helpers (store_refresh_token, validate_refresh_token,
revoke_refresh_token) import redis_client directly from app.core.cache, giving
app.core.auth its own binding. The auth_client fixture patches that binding too so
all token operations hit the same in-memory FakeRedis.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest
import pytest_asyncio
import jwt
import resend
from datetime import datetime, timedelta, timezone

from fastapi import Depends, FastAPI
from fastapi.responses import JSONResponse
from httpx import AsyncClient, ASGITransport
from redis.exceptions import ConnectionError as RedisConnectionError
from limits import parse
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession

import app.core.auth as core_auth
import app.core.cache as core_cache
import app.routers.auth as auth_routes
from app.config.settings import settings
from app.core.colours import CYAN, RED, RESET
from app.db.database import Base, get_db
from app.core.usernames import username_problem
from app.middleware.logging import add_logging_middleware
from app.services.oauth_state import OAUTH_STATE_COOKIE, OAUTH_STATE_TTL
from app.models.users import User, OAuthAccount  # noqa: F401 — registers tables with Base
from app.middleware.rate_limit import setup_rate_limiter
from app.middleware.exception_handlers import add_exception_handlers
from app.routers.auth import router as auth_router
from app.services.auth import (
    RESET_COOLDOWN_SECONDS, RESET_TOKEN_TTL, hash_password, reset_cooldown_key, user_to_dict,
)
from app.services.users import user_to_response
from app.core.auth import get_current_user, SECRET_KEY, ALGORITHM


def _make_auth_app(db_session: AsyncSession) -> FastAPI:
    app = FastAPI()
    setup_rate_limiter(app)
    add_exception_handlers(app)

    async def override_get_db():
        yield db_session

    app.dependency_overrides[get_db] = override_get_db
    app.include_router(auth_router, prefix="/api")

    @app.get("/api/test-protected")
    async def _stub(user=Depends(get_current_user)):
        return JSONResponse({"user_id": user.id})

    return app


@pytest_asyncio.fixture
async def auth_db_engine():
    engine = create_async_engine("sqlite+aiosqlite:///:memory:", echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(
            Base.metadata.create_all,
            tables=[User.__table__, OAuthAccount.__table__],
        )
    yield engine
    await engine.dispose()


@pytest_asyncio.fixture
async def auth_db_session(auth_db_engine):
    factory = async_sessionmaker(auth_db_engine, class_=AsyncSession, expire_on_commit=False)
    async with factory() as session:
        yield session


@pytest_asyncio.fixture
async def auth_client(auth_db_session, monkeypatch, fake_redis):
    monkeypatch.setattr(core_auth, "redis_client", fake_redis)
    async with AsyncClient(
        transport=ASGITransport(_make_auth_app(auth_db_session)),
        base_url="http://test",
    ) as c:
        yield c


@pytest_asyncio.fixture
async def test_user(auth_db_session):
    user = User(
        email="testuser@example.com",
        username="testuser",
        password_hash=hash_password("password123"),
    )
    auth_db_session.add(user)
    await auth_db_session.commit()
    await auth_db_session.refresh(user)
    return user


@pytest_asyncio.fixture
async def authenticated_client(auth_db_session, test_user, monkeypatch, fake_redis):
    monkeypatch.setattr(core_auth, "redis_client", fake_redis)
    app = _make_auth_app(auth_db_session)
    async with AsyncClient(transport=ASGITransport(app), base_url="http://test") as login_c:
        r = await login_c.post(
            "/api/auth/login",
            json={"email": test_user.email, "password": "password123"},
        )
        token = r.json()["access_token"]
    async with AsyncClient(
        transport=ASGITransport(app),
        base_url="http://test",
        headers={"Authorization": f"Bearer {token}"},
    ) as c:
        yield c


# ── Registration ──────────────────────────────────────────────────────────────

async def test_register_new_user_returns_token(auth_client):
    r = await auth_client.post("/api/auth/register", json={
        "email": "newuser@example.com",
        "username": "newuser",
        "password": "password123",
    })
    assert r.status_code == 201
    body = r.json()
    assert "access_token" in body
    assert body["token_type"] == "bearer"
    assert "user" in body
    assert "refresh_token" in r.cookies


async def test_register_duplicate_email_returns_409(auth_client, test_user):
    r = await auth_client.post("/api/auth/register", json={
        "email": test_user.email,
        "username": "otherusername",
        "password": "password123",
    })
    assert r.status_code == 409


def _first_check_misses(monkeypatch) -> list:
    """The window a race leaves: the duplicate check misses once, as it does when another
    sign-up commits between that check and this request's commit, so the database's
    unique key is what catches the collision. Every later check is the real one."""
    real = auth_routes._refuse_taken
    calls = []

    async def first_misses(db, email, username):
        calls.append((email, username))
        if len(calls) > 1:
            await real(db, email, username)

    monkeypatch.setattr(auth_routes, "_refuse_taken", first_misses)
    return calls


@pytest.mark.parametrize("taken, detail", [
    ("email", "Email already registered"),
    ("username", "Username already taken"),
], ids=["email", "username"])
async def test_a_sign_up_that_loses_a_race_gets_the_checks_409(
    auth_client, auth_db_session, test_user, monkeypatch, taken, detail,
):
    """Two sign-ups for one address or username can both pass the check before either
    commits. The loser's commit hits the unique key, which used to answer 500; it now
    gets the same 409 the check gives."""
    body = {"email": "racer@example.com", "username": "racer", "password": "password123"}
    body[taken] = getattr(test_user, taken)
    calls = _first_check_misses(monkeypatch)

    r = await auth_client.post("/api/auth/register", json=body)

    assert (r.status_code, r.json()["detail"]) == (409, detail)
    assert len(calls) == 2  # checked again after the collision
    assert len((await auth_db_session.execute(select(User))).scalars().all()) == 1


async def test_a_sign_up_collision_the_check_cannot_name_is_not_swallowed(auth_client, test_user, monkeypatch):
    """Only a collision the check can name becomes its 409. Anything else is re-raised,
    so it stays a 500 that names its constraint in the log, never a quiet success."""
    async def never_finds(db, email, username):
        return None

    monkeypatch.setattr(auth_routes, "_refuse_taken", never_finds)

    with pytest.raises(IntegrityError):
        await auth_client.post("/api/auth/register", json={
            "email": test_user.email, "username": "racer", "password": "password123",
        })


async def test_register_invalid_password_returns_422(auth_client):
    r = await auth_client.post("/api/auth/register", json={
        "email": "short@example.com",
        "username": "shortpass",
        "password": "abc",
    })
    assert r.status_code == 422


async def test_register_invalid_email_returns_friendly_message(auth_client):
    r = await auth_client.post("/api/auth/register", json={
        "email": "not-an-email",
        "username": "bademail",
        "password": "password123",
    })
    assert r.status_code == 422
    # Custom message instead of the email-validator library default. The app's
    # RequestValidationError handler flattens 422s to a single string detail.
    assert "Please enter a valid email address" in r.json()["detail"]


async def test_register_logs_the_account_number_never_the_email(auth_client, caplog):
    """Railway keeps each log line for 90 days and can't delete one early, so a sign-up
    names the new account by its number, never by its email address or username."""
    caplog.set_level(logging.INFO, logger=auth_routes.logger.name)

    r = await auth_client.post("/api/auth/register", json={
        "email": "signup-MARKER@example.com",
        "username": "signup_name",
        "password": "password123",
    })

    assert r.status_code == 201
    lines = [rec.getMessage() for rec in caplog.records if rec.name == auth_routes.logger.name]
    assert lines == [f"{CYAN}New user registered: user {r.json()['user']['id']}{RESET}"]


async def test_register_normalizes_email_domain(auth_client):
    # FriendlyEmail must preserve EmailStr's normalization (lowercased domain,
    # stripped) so uniqueness lookups keep working.
    r = await auth_client.post("/api/auth/register", json={
        "email": "  Mixed@EXAMPLE.COM  ",
        "username": "mixedcase",
        "password": "password123",
    })
    assert r.status_code == 201
    assert r.json()["user"]["email"] == "Mixed@example.com"


# ── Login ─────────────────────────────────────────────────────────────────────

async def test_login_valid_credentials_returns_token(auth_client, test_user):
    r = await auth_client.post("/api/auth/login", json={
        "email": test_user.email,
        "password": "password123",
    })
    assert r.status_code == 200
    body = r.json()
    assert "access_token" in body
    assert body["token_type"] == "bearer"
    assert "refresh_token" in r.cookies


async def test_login_wrong_password_returns_401(auth_client, test_user):
    r = await auth_client.post("/api/auth/login", json={
        "email": test_user.email,
        "password": "wrongpassword",
    })
    assert r.status_code == 401


async def test_login_nonexistent_email_returns_401(auth_client):
    r = await auth_client.post("/api/auth/login", json={
        "email": "nobody@example.com",
        "password": "password123",
    })
    assert r.status_code == 401


# ── Password length and encoding ──────────────────────────────────────────────
#
# passlib refuses a password over 4096 characters, and argon2 one with a lone surrogate,
# with errors nothing caught: a 500 on every route that takes a password. Each model now
# refuses them first, with a 422 that says why. A new password stops at 128; one checked
# against a stored hash keeps passlib's 4096, so no stored password is ever refused.

# The limits as numbers, not the module's constants, so a changed constant fails here too.
NEW_MAX = 128
CURRENT_MAX = 4096
FAR_OVER = 1_000_000  # ASCII, so about 1 MB of JSON
NEW_TOO_LONG = {"detail": "Password must be at most 128 characters"}
CURRENT_TOO_LONG = {"detail": "Password must be at most 4096 characters"}
CANT_USE = {"detail": "Password contains a character that can't be used"}
SURROGATE = "password" + chr(0xD800)


def _over(limit: int, too_long: dict) -> list:
    """Just over the limit, far over it, and a lone surrogate, with the 422 each gets."""
    return [
        pytest.param("p" * (limit + 1), too_long, id="just-over"),
        pytest.param("p" * FAR_OVER, too_long, id="far-over"),
        pytest.param(SURROGATE, CANT_USE, id="lone-surrogate"),
    ]


def _json(payload: dict, headers: dict | None = None) -> dict:
    """Request kwargs for a body built with json.dumps, which writes a lone surrogate as an
    ASCII escape, as JSON.stringify does; the test client's json= can't encode one."""
    return {"content": json.dumps(payload), "headers": {"Content-Type": "application/json", **(headers or {})}}


async def _account(db, password: str) -> User:
    """An account whose password was set before the new cap, written straight to the table."""
    user = User(email="long@example.com", username="longpass", password_hash=hash_password(password))
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


async def _bearer(client, email: str, password: str) -> dict:
    r = await client.post("/api/auth/login", **_json({"email": email, "password": password}))
    assert r.status_code == 200
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


async def _planted_reset_token(redis, user) -> str:
    token = str(uuid.uuid4())
    await redis.set(f"password_reset:{token}", str(user.id), ex=3600)
    return token


async def test_register_accepts_a_new_password_at_the_limit(auth_client):
    # The emoji one is 128 characters but 512 UTF-8 bytes: the limit counts characters.
    for i, password in enumerate(("p" * NEW_MAX, chr(0x1F600) * NEW_MAX)):
        email = f"atmax{i}@example.com"
        r = await auth_client.post("/api/auth/register", **_json({"email": email, "username": f"atmax{i}", "password": password}))
        assert r.status_code == 201
        r = await auth_client.post("/api/auth/login", **_json({"email": email, "password": password}))
        assert r.status_code == 200


@pytest.mark.parametrize("password, detail", _over(NEW_MAX, NEW_TOO_LONG))
async def test_register_refuses_a_new_password_over_the_limit(auth_client, password, detail):
    r = await auth_client.post("/api/auth/register", **_json({"email": "over@example.com", "username": "overpass", "password": password}))
    assert (r.status_code, r.json()) == (422, detail)


async def test_login_accepts_a_stored_password_at_passlibs_limit(auth_client, auth_db_session):
    # 4096 is the most passlib ever let through, so it is the longest password any
    # account can hold.
    user = await _account(auth_db_session, "p" * CURRENT_MAX)
    r = await auth_client.post("/api/auth/login", **_json({"email": user.email, "password": "p" * CURRENT_MAX}))
    assert r.status_code == 200


@pytest.mark.parametrize("password, detail", _over(CURRENT_MAX, CURRENT_TOO_LONG))
async def test_login_refuses_the_same_way_for_any_email(auth_client, test_user, password, detail):
    # A known password account used to get a 500 here and an unknown email a 401, which
    # told them apart. The model now answers before the user lookup.
    for email in (test_user.email, "nobody@example.com"):
        r = await auth_client.post("/api/auth/login", **_json({"email": email, "password": password}))
        assert (r.status_code, r.json()) == (422, detail)


async def test_login_has_no_minimum(auth_client, test_user):
    r = await auth_client.post("/api/auth/login", json={"email": test_user.email, "password": "abc"})
    assert r.status_code == 401


async def test_a_stored_password_over_the_new_cap_keeps_working(auth_client, auth_db_session):
    # 129 characters was accepted before the cap. It still signs in and still works as the
    # current password; only setting it again is refused.
    old = "p" * (NEW_MAX + 1)
    user = await _account(auth_db_session, old)
    headers = await _bearer(auth_client, user.email, old)
    r = await auth_client.post("/api/auth/change-password", **_json({"current_password": old, "new_password": old}, headers))
    assert (r.status_code, r.json()) == (422, NEW_TOO_LONG)
    r = await auth_client.post("/api/auth/change-password", **_json({"current_password": old, "new_password": "a-new-password-1"}, headers))
    assert r.status_code == 204


async def test_change_password_accepts_both_fields_at_their_limits(auth_client, auth_db_session):
    user = await _account(auth_db_session, "p" * CURRENT_MAX)
    headers = await _bearer(auth_client, user.email, "p" * CURRENT_MAX)
    new = "q" * NEW_MAX
    r = await auth_client.post("/api/auth/change-password", **_json({"current_password": "p" * CURRENT_MAX, "new_password": new}, headers))
    assert r.status_code == 204
    r = await auth_client.post("/api/auth/login", **_json({"email": user.email, "password": new}))
    assert r.status_code == 200


@pytest.mark.parametrize("password, detail", _over(CURRENT_MAX, CURRENT_TOO_LONG))
async def test_change_password_refuses_a_current_password_over_its_limit(authenticated_client, password, detail):
    r = await authenticated_client.post("/api/auth/change-password", **_json({"current_password": password, "new_password": "a-new-password-1"}))
    assert (r.status_code, r.json()) == (422, detail)


@pytest.mark.parametrize("password, detail", _over(NEW_MAX, NEW_TOO_LONG))
async def test_change_password_refuses_a_new_password_over_its_limit(authenticated_client, password, detail):
    r = await authenticated_client.post("/api/auth/change-password", **_json({"current_password": "password123", "new_password": password}))
    assert (r.status_code, r.json()) == (422, detail)


async def test_change_password_with_both_fields_over_says_both(authenticated_client):
    # The app-wide handler joins every message. The client checks both fields first, so a
    # browser never sees this, but it is the answer an API caller gets.
    r = await authenticated_client.post("/api/auth/change-password", **_json({"current_password": "p" * (CURRENT_MAX + 1), "new_password": "p" * (NEW_MAX + 1)}))
    assert (r.status_code, r.json()) == (422, {"detail": "Password must be at most 4096 characters; Password must be at most 128 characters"})


async def test_reset_accepts_a_new_password_at_the_limit(auth_client, auth_db_session, reset_mail, fake_redis):
    user = await _account(auth_db_session, "password123")
    token = await _planted_reset_token(fake_redis, user)
    r = await auth_client.post("/api/auth/reset-password", **_json({"token": token, "new_password": "q" * NEW_MAX}))
    assert r.status_code == 204
    r = await auth_client.post("/api/auth/login", **_json({"email": user.email, "password": "q" * NEW_MAX}))
    assert r.status_code == 200


@pytest.mark.parametrize("password, detail", _over(NEW_MAX, NEW_TOO_LONG))
async def test_reset_refuses_a_new_password_over_the_limit_and_keeps_the_link(auth_client, auth_db_session, reset_mail, fake_redis, password, detail):
    # The token used to be spent before the hash failed, and the cooldown then held back
    # a new link for 15 minutes. The model now refuses first, so the same link still works.
    user = await _account(auth_db_session, "password123")
    token = await _planted_reset_token(fake_redis, user)
    r = await auth_client.post("/api/auth/reset-password", **_json({"token": token, "new_password": password}))
    assert (r.status_code, r.json()) == (422, detail)
    assert await fake_redis.get(f"password_reset:{token}") == str(user.id)
    r = await auth_client.post("/api/auth/reset-password", **_json({"token": token, "new_password": "a-new-password-1"}))
    assert r.status_code == 204


async def test_new_passwords_keep_their_minimum(authenticated_client):
    short = {"detail": "Password must be at least 8 characters"}
    for path, payload in (
        ("/api/auth/register", {"email": "short@example.com", "username": "shortpass", "password": "abc"}),
        ("/api/auth/change-password", {"current_password": "password123", "new_password": "abc"}),
        ("/api/auth/reset-password", {"token": "any-token", "new_password": "abc"}),
    ):
        r = await authenticated_client.post(path, json=payload)
        assert (r.status_code, r.json()) == (422, short)


# ── Token refresh ─────────────────────────────────────────────────────────────

async def test_refresh_valid_cookie_returns_new_token(auth_client, test_user):
    await auth_client.post("/api/auth/login", json={
        "email": test_user.email,
        "password": "password123",
    })
    r = await auth_client.post("/api/auth/refresh")
    assert r.status_code == 200
    assert "access_token" in r.json()


async def test_refresh_missing_cookie_returns_401(auth_client):
    r = await auth_client.post("/api/auth/refresh")
    assert r.status_code == 401


async def test_refresh_revoked_token_returns_401(auth_client, test_user):
    r_login = await auth_client.post("/api/auth/login", json={
        "email": test_user.email,
        "password": "password123",
    })
    # Capture raw cookie value before logout clears the client jar
    saved_value = r_login.cookies["refresh_token"]

    # Logout revokes the token in Redis and clears it from auth_client.cookies
    await auth_client.post("/api/auth/logout")

    # Re-send the revoked cookie as a raw header — cookies added to httpx's jar
    # via cookies.set(domain="test") are silently never sent to the dotless
    # "test" host, so the jar route would pass via the no-cookie branch instead.
    r = await auth_client.post(
        "/api/auth/refresh",
        headers={"Cookie": f"refresh_token={saved_value}"},
    )
    assert r.status_code == 401
    # Pin the branch: revoked-in-Redis, not missing/malformed cookie
    assert r.json()["detail"] == "Refresh token invalid or expired"


async def test_refresh_revoked_401_clears_cookie(auth_client, test_user):
    r_login = await auth_client.post("/api/auth/login", json={
        "email": test_user.email,
        "password": "password123",
    })
    saved_value = r_login.cookies["refresh_token"]
    await auth_client.post("/api/auth/logout")

    r = await auth_client.post(
        "/api/auth/refresh",
        headers={"Cookie": f"refresh_token={saved_value}"},
    )
    assert r.status_code == 401
    assert r.json()["detail"] == "Refresh token invalid or expired"
    # The definitive rejection must expire the dead cookie, or the browser
    # re-presents it on every visit for up to 7 days. Path must match the
    # set/clear lockstep invariant in services/auth.py.
    cookie = r.headers.get("set-cookie", "")
    assert cookie.startswith("refresh_token=")
    assert "Max-Age=0" in cookie
    assert "Path=/api/auth" in cookie


async def test_refresh_malformed_cookie_401_clears_cookie(auth_client):
    r = await auth_client.post(
        "/api/auth/refresh",
        headers={"Cookie": "refresh_token=garbage-without-a-colon"},
    )
    assert r.status_code == 401
    assert r.json()["detail"] == "Your session is invalid. Please sign in again."
    cookie = r.headers.get("set-cookie", "")
    assert cookie.startswith("refresh_token=")
    assert "Max-Age=0" in cookie
    assert "Path=/api/auth" in cookie


async def test_refresh_rotation_demotes_old_token_with_grace_ttl(auth_client, test_user, fake_redis):
    r_login = await auth_client.post("/api/auth/login", json={
        "email": test_user.email,
        "password": "password123",
    })
    old_value = r_login.cookies["refresh_token"]

    r1 = await auth_client.post("/api/auth/refresh")
    assert r1.status_code == 200

    # Rotation demotes rather than deletes: the old key survives with its TTL
    # clamped to the grace window
    user_id_str, raw_token = old_value.split(":", 1)
    key = core_auth._refresh_key(int(user_id_str), raw_token)
    ttl = await fake_redis.ttl(key)
    assert 0 < ttl <= settings.REFRESH_GRACE_SECONDS

    # A client that never received the rotation response (tab closed mid-refresh,
    # network drop) retries with the old cookie and recovers. Clear the jar — it
    # now holds the rotated cookie — and re-send the old value as a raw header
    # (see the revoked-token test above for why the jar can't be used).
    auth_client.cookies.clear()
    r2 = await auth_client.post(
        "/api/auth/refresh",
        headers={"Cookie": f"refresh_token={old_value}"},
    )
    assert r2.status_code == 200
    assert "access_token" in r2.json()


async def test_demote_is_atomic_under_concurrent_calls(fake_redis, monkeypatch):
    # Two refreshes racing on one cookie must not both read the full TTL: the
    # second demote has to see the grace value the first one wrote.
    monkeypatch.setattr(core_auth, "redis_client", fake_redis)
    key = core_auth._refresh_key(1, "racing-token")
    await fake_redis.setex(key, 7 * 24 * 3600, "1")

    first, second = await asyncio.gather(
        core_auth.demote_refresh_token(1, "racing-token"),
        core_auth.demote_refresh_token(1, "racing-token"),
    )

    grace = settings.REFRESH_GRACE_SECONDS
    assert sorted([first > grace, second > grace]) == [False, True]
    assert 0 < await fake_redis.ttl(key) <= grace


async def test_demote_leaves_value_untouched_and_returns_minus_two_when_gone(fake_redis, monkeypatch):
    # Later steps keep session state in the value; the demote must never read
    # or write it, and a key that is already gone must stay gone.
    monkeypatch.setattr(core_auth, "redis_client", fake_redis)
    key = core_auth._refresh_key(1, "opaque-token")
    await fake_redis.setex(key, 7 * 24 * 3600, "opaque-value")
    grace = settings.REFRESH_GRACE_SECONDS

    assert await core_auth.demote_refresh_token(1, "opaque-token") > grace
    assert 0 < await fake_redis.ttl(key) <= grace
    assert await fake_redis.get(key) == "opaque-value"

    await fake_redis.delete(key)
    assert await core_auth.demote_refresh_token(1, "opaque-token") == -2
    assert await fake_redis.exists(key) == 0


async def test_refresh_key_revoked_mid_refresh_returns_401_and_clears_cookie(
    auth_client, test_user, fake_redis, monkeypatch
):
    # A logout, logout-all, password change or reset that lands after the
    # route's GET but before the demote must not be undone by a fresh mint.
    r_login = await auth_client.post("/api/auth/login", json={
        "email": test_user.email,
        "password": "password123",
    })
    user_id_str, raw_token = r_login.cookies["refresh_token"].split(":", 1)
    key = core_auth._refresh_key(int(user_id_str), raw_token)

    family = core_auth._family_key(int(user_id_str), core_auth.session_id_from_token(raw_token))
    real_validate = auth_routes.validate_refresh_token

    async def validate_then_revoke(user_id, token):
        live = await real_validate(user_id, token)
        # The revocation lands here. Like every real one (logout, logout-all, a
        # password change or reset) it takes the session's family with the token.
        await fake_redis.delete(key, family)
        return live

    monkeypatch.setattr(auth_routes, "validate_refresh_token", validate_then_revoke)

    r = await auth_client.post("/api/auth/refresh")
    assert r.status_code == 401
    assert r.json()["detail"] == "Refresh token invalid or expired"
    cookie = r.headers.get("set-cookie", "")
    assert cookie.startswith("refresh_token=")
    assert "Max-Age=0" in cookie
    assert "Path=/api/auth" in cookie
    # Nothing was minted for the evicted session.
    assert await fake_redis.keys(f"refresh:{user_id_str}:*") == []


# ── Absolute session lifetime ─────────────────────────────────────────────────
#
# The refresh key's value carries the session's start, and every rotation copies it
# into the successor, so a session ends SESSION_MAX_AGE_DAYS after its login however
# often it rotated. Values are rewritten with SET XX KEEPTTL so the TTL under test
# is the one the route set.

def _session_key(cookie_value: str) -> str:
    user_id_str, raw_token = cookie_value.split(":", 1)
    return core_auth._refresh_key(int(user_id_str), raw_token)


async def _rewrite_value(redis, key: str, value: str) -> None:
    assert await redis.set(key, value, xx=True, keepttl=True)


def _cap_seconds() -> int:
    return settings.SESSION_MAX_AGE_DAYS * 24 * 60 * 60


async def _password_login(client, user) -> str:
    r = await client.post("/api/auth/login", json={"email": user.email, "password": "password123"})
    assert r.status_code == 200
    return r.cookies["refresh_token"]


# Every value this code did not write. The first is what every key minted before
# the session clock holds. The starts in the others sit in 2001, so a guard that let
# one through would read it as long past the cap and answer 401.
LEGACY_VALUES = {
    "legacy-1": "1",
    "empty": "",
    "garbage": "garbage",
    "json-list": "[1]",
    "no-start": '{"v":1}',
    "string-start": '{"v":1,"start":"1000000000"}',
    "bool-start": '{"v":1,"start":true}',
    "version-2": '{"v":2,"start":1000000000}',
}


async def test_session_cap_expired_refresh_returns_401_and_clears_cookie(oauth, test_user):
    # The oauth fixture's app is the auth router plus a probe that records the log
    # reason; nothing here touches a provider.
    client, redis = oauth.client, oauth.redis
    first = _session_key(await _password_login(client, test_user))

    # Positive control: an hour inside the cap is an ordinary rotation.
    await _rewrite_value(redis, first, core_auth.encode_session_value(int(time.time()) - _cap_seconds() + 3600))
    r1 = await client.post("/api/auth/refresh")
    assert r1.status_code == 200
    assert "Max-Age=0" not in r1.headers["set-cookie"]
    second = _session_key(r1.cookies["refresh_token"])

    # A second past the cap: refused before anything is minted or clamped.
    await _rewrite_value(redis, second, core_auth.encode_session_value(int(time.time()) - _cap_seconds() - 1))
    keys_before = set(await redis.keys(f"refresh:{test_user.id}:*"))
    r2 = await client.post("/api/auth/refresh")
    assert r2.status_code == 401
    assert r2.json()["detail"] == "Session expired. Please sign in again."
    assert oauth.seen["auth_fail_reason"] == f"session-expired:{test_user.id}"
    cookie = r2.headers.get("set-cookie", "")
    assert cookie.startswith("refresh_token=")
    assert "Max-Age=0" in cookie
    assert "Path=/api/auth" in cookie
    # The presented key and its session's family are gone and nothing replaced
    # them, so the grace predecessor still in Redis cannot mint either.
    ended = {second, _family(r1.cookies["refresh_token"])}
    assert ended <= keys_before
    assert set(await redis.keys(f"refresh:{test_user.id}:*")) == keys_before - ended


async def test_session_start_is_carried_through_rotation_and_grace_retry(auth_client, test_user, fake_redis):
    old_value = await _password_login(auth_client, test_user)
    started = core_auth.encode_session_value(int(time.time()) - 5 * 24 * 60 * 60)
    await _rewrite_value(fake_redis, _session_key(old_value), started)

    r1 = await auth_client.post("/api/auth/refresh")
    assert r1.status_code == 200
    assert await fake_redis.get(_session_key(r1.cookies["refresh_token"])) == started

    # A retry of the superseded token inside its grace window carries the same
    # start: the demote never touched the value, so retrying cannot reset the clock.
    auth_client.cookies.clear()
    r2 = await auth_client.post("/api/auth/refresh", headers={"Cookie": f"refresh_token={old_value}"})
    assert r2.status_code == 200
    assert await fake_redis.get(_session_key(r2.cookies["refresh_token"])) == started


@pytest.mark.parametrize("legacy", list(LEGACY_VALUES.values()), ids=list(LEGACY_VALUES))
async def test_legacy_refresh_value_starts_session_clock_at_rotation(auth_client, test_user, fake_redis, legacy):
    presented = _session_key(await _password_login(auth_client, test_user))
    await _rewrite_value(fake_redis, presented, legacy)

    before = int(time.time())
    r = await auth_client.post("/api/auth/refresh")
    assert r.status_code == 200
    successor = await fake_redis.get(_session_key(r.cookies["refresh_token"]))
    assert before <= core_auth.session_start_from_value(successor) <= int(time.time())
    # Only the successor gets the new shape; the demoted key keeps its bytes.
    assert await fake_redis.get(presented) == legacy


def test_session_value_codec(monkeypatch):
    value = core_auth.encode_session_value(1790000000)
    assert value == '{"v":1,"start":1790000000}'
    assert core_auth.session_start_from_value(value) == 1790000000
    for unreadable in [
        *LEGACY_VALUES.values(),
        '{"v":true,"start":1790000000}',
        '{"v":1,"start":0}',
        '{"v":1,"start":-5}',
        '{"v":1,"start":1790000000.5}',
        "null",
    ]:
        assert core_auth.session_start_from_value(unreadable) is None, unreadable

    # The cap is read at call time, so a patched setting applies at once.
    monkeypatch.setattr(settings, "SESSION_MAX_AGE_DAYS", 1)
    now = int(time.time())
    assert core_auth.session_cap_exceeded(now - 24 * 60 * 60 - 5)
    assert not core_auth.session_cap_exceeded(now - 24 * 60 * 60 + 60)
    assert not core_auth.session_cap_exceeded(now + 3600)


async def test_session_cap_is_checked_before_demote(auth_client, test_user, fake_redis, monkeypatch):
    old_value = await _password_login(auth_client, test_user)
    r1 = await auth_client.post("/api/auth/refresh")
    assert r1.status_code == 200
    demoted = _session_key(old_value)
    successor = _session_key(r1.cookies["refresh_token"])

    # A grace retry of a token whose session has passed the cap is refused, not
    # minted, and the script never runs on it.
    await _rewrite_value(fake_redis, demoted, core_auth.encode_session_value(int(time.time()) - _cap_seconds() - 1))
    demotes = []
    real_demote = auth_routes.demote_refresh_token

    async def spy(user_id, token):
        demotes.append(token)
        return await real_demote(user_id, token)

    monkeypatch.setattr(auth_routes, "demote_refresh_token", spy)

    auth_client.cookies.clear()
    r2 = await auth_client.post("/api/auth/refresh", headers={"Cookie": f"refresh_token={old_value}"})
    assert r2.status_code == 401
    assert r2.json()["detail"] == "Session expired. Please sign in again."
    assert demotes == []
    # The presented key and the session's family are deleted; the successor left
    # behind is refused at its own refresh.
    assert set(await fake_redis.keys(f"refresh:{test_user.id}:*")) == {successor}
    r3 = await auth_client.post(
        "/api/auth/refresh", headers={"Cookie": f"refresh_token={r1.cookies['refresh_token']}"}
    )
    assert r3.status_code == 401
    assert await fake_redis.keys(f"refresh:{test_user.id}:*") == []


# ── Reuse detection ───────────────────────────────────────────────────────────
#
# A token is "{sid}.{secret}", the sid shared by every token of one sign-in, and
# refresh:{uid}:family:{sid} exists while that session is signed in. A token whose
# own key is gone while its family is alive was rotated away and has come back.

def _sid(cookie_value: str) -> str | None:
    return core_auth.session_id_from_token(cookie_value.split(":", 1)[1])


def _family(cookie_value: str) -> str:
    return core_auth._family_key(int(cookie_value.split(":", 1)[0]), _sid(cookie_value))


def _reuse_warnings(caplog) -> list:
    return [
        rec for rec in _app_records(caplog)
        if rec.name == "app.routers.auth" and rec.levelno == logging.WARNING
    ]


def test_session_id_is_read_only_from_tokens_minted_here():
    sid = core_auth.new_session_id()
    assert core_auth.session_id_from_token(core_auth.create_refresh_token(sid)) == sid
    for token in [
        str(uuid.uuid4()),        # every token issued before session ids
        f"{sid.upper()}.secret",
        f"{sid[:-1]}.secret",
        f"{sid}x.secret",
        sid,
        "",
    ]:
        assert core_auth.session_id_from_token(token) is None, token


async def test_rotated_token_presented_after_grace_ends_the_session(oauth, test_user, api_log):
    # This was the after-grace 401 test. The 401 is unchanged; it now also ends the
    # session the token belonged to.
    client, redis = oauth.client, oauth.redis
    old_value = await _password_login(client, test_user)
    r1 = await client.post("/api/auth/refresh")
    assert r1.status_code == 200
    successor = r1.cookies["refresh_token"]
    assert _sid(old_value) is not None
    assert _sid(successor) == _sid(old_value)

    # Past the grace window the demoted key is gone; the session is not.
    await redis.delete(_session_key(old_value))
    client.cookies.clear()
    r2 = await client.post("/api/auth/refresh", headers={"Cookie": f"refresh_token={old_value}"})
    assert r2.status_code == 401
    assert r2.json()["detail"] == "Refresh token invalid or expired"
    assert oauth.seen["auth_fail_reason"] == f"refresh-reuse:{test_user.id}"
    cookie = r2.headers.get("set-cookie", "")
    assert cookie.startswith("refresh_token=")
    assert "Max-Age=0" in cookie
    assert await redis.exists(_family(old_value)) == 0
    [warning] = _reuse_warnings(api_log)
    assert _sid(old_value)[:8] in warning.getMessage()
    assert _sid(old_value) not in warning.getMessage()

    # Every token of the session is over: the successor that never saw the replay
    # is refused at its own refresh, and deleted.
    r3 = await client.post("/api/auth/refresh", headers={"Cookie": f"refresh_token={successor}"})
    assert r3.status_code == 401
    assert oauth.seen["auth_fail_reason"] == f"session-revoked:{test_user.id}"
    assert await redis.keys(f"refresh:{test_user.id}:*") == []


async def test_legacy_token_rotates_ungated_into_a_session_with_a_family(oauth, test_user):
    # Every cookie issued before session ids holds a dotless uuid4.
    client, redis = oauth.client, oauth.redis
    legacy = f"{test_user.id}:{uuid.uuid4()}"
    assert _sid(legacy) is None
    await core_auth.store_refresh_token(test_user.id, legacy.split(":", 1)[1])

    r = await client.post("/api/auth/refresh", headers={"Cookie": f"refresh_token={legacy}"})
    assert r.status_code == 200
    successor = r.cookies["refresh_token"]
    assert _sid(successor) is not None
    assert await redis.exists(_family(successor)) == 1

    # Gone for good, a legacy token has no session to consult: a plain 401 that
    # leaves the session it rotated into alone.
    await redis.delete(_session_key(legacy))
    r2 = await client.post("/api/auth/refresh", headers={"Cookie": f"refresh_token={legacy}"})
    assert r2.status_code == 401
    assert oauth.seen["auth_fail_reason"] == f"revoked-or-expired:{test_user.id}"
    assert await redis.exists(_family(successor)) == 1


async def test_logout_ends_the_session_for_its_grace_predecessor(auth_client, test_user, fake_redis):
    old_value = await _password_login(auth_client, test_user)
    r1 = await auth_client.post("/api/auth/refresh")
    assert r1.status_code == 200
    assert (await auth_client.post("/api/auth/logout")).status_code == 204

    # The predecessor is still inside its grace window, but its session is over:
    # it must not mint the signed-out session back.
    assert await fake_redis.exists(_session_key(old_value)) == 1
    auth_client.cookies.clear()
    r2 = await auth_client.post("/api/auth/refresh", headers={"Cookie": f"refresh_token={old_value}"})
    assert r2.status_code == 401
    assert r2.json()["detail"] == "Refresh token invalid or expired"
    assert await fake_redis.keys(f"refresh:{test_user.id}:*") == []


async def test_rotation_refuses_and_deletes_a_live_token_whose_session_has_ended(fake_redis, monkeypatch):
    monkeypatch.setattr(core_auth, "redis_client", fake_redis)
    token = core_auth.create_refresh_token(core_auth.new_session_id())
    await core_auth.store_refresh_token(1, token)  # live, but no family

    prior = await core_auth.demote_refresh_token(1, token)
    assert prior == -3
    assert core_auth.classify_rotation(prior) is core_auth.RotationOutcome.FAMILY_GONE
    # Deleted, and nothing recreated.
    assert await fake_redis.keys("refresh:1:*") == []


async def test_demote_reads_a_gone_session_token_as_gone_before_its_family(fake_redis, monkeypatch):
    # A token revoked mid-refresh takes its family with it (logout, logout-all, a
    # password change or reset). The script must still answer -2 for it, so the
    # route logs revoked-mid-refresh rather than session-revoked, and create nothing.
    monkeypatch.setattr(core_auth, "redis_client", fake_redis)
    token = core_auth.create_refresh_token(core_auth.new_session_id())

    assert await core_auth.demote_refresh_token(1, token) == -2
    assert await fake_redis.keys("refresh:1:*") == []


async def test_rotation_re_arms_the_session_family(fake_redis, monkeypatch):
    # Without the re-arm, a family started at sign-in would lapse seven days later
    # under a session that refreshed every day, and its next refresh would be -3.
    monkeypatch.setattr(core_auth, "redis_client", fake_redis)
    sid = core_auth.new_session_id()
    token = core_auth.create_refresh_token(sid)
    await core_auth.start_session_family(1, sid)
    await core_auth.store_refresh_token(1, token)
    family = core_auth._family_key(1, sid)
    await fake_redis.expire(family, 100)

    assert await core_auth.demote_refresh_token(1, token) > settings.REFRESH_GRACE_SECONDS
    assert await fake_redis.ttl(family) > settings.REFRESH_TOKEN_EXPIRE_DAYS * 24 * 60 * 60 - 5


async def test_idle_expiry_is_not_a_reuse(oauth, test_user, api_log):
    client, redis = oauth.client, oauth.redis
    first = await _password_login(client, test_user)
    # The family never outlives the newest token: it is written just before the
    # token at sign-in, and re-armed just before the successor at every rotation.
    # fakeredis truncates a SETEX expiry to the whole second (real Redis keeps the
    # millisecond), so the comparison allows one second.
    assert await redis.pexpiretime(_family(first)) <= await redis.pexpiretime(_session_key(first)) + 1000
    r1 = await client.post("/api/auth/refresh")
    assert r1.status_code == 200
    newest = r1.cookies["refresh_token"]
    assert await redis.pexpiretime(_family(newest)) <= await redis.pexpiretime(_session_key(newest)) + 1000

    # So a browser back after seven idle days finds both gone, which is what
    # deleting both here stands for.
    await redis.delete(_session_key(newest), _family(newest))
    r = await client.post("/api/auth/refresh")
    assert r.status_code == 401
    assert oauth.seen["auth_fail_reason"] == f"revoked-or-expired:{test_user.id}"
    assert _reuse_warnings(api_log) == []


async def test_grace_counts_from_the_first_rotation(auth_client, test_user, fake_redis):
    # A retry inside the grace gets what is left of it, never a fresh 60 s. With a
    # re-arm on every touch, anyone polling a copied token once a minute could hold
    # it in grace for good, and the victim's next refresh would never be a reuse.
    old_value = await _password_login(auth_client, test_user)
    assert (await auth_client.post("/api/auth/refresh")).status_code == 200
    demoted = _session_key(old_value)
    await fake_redis.expire(demoted, 10)  # fifty seconds into the grace

    auth_client.cookies.clear()
    r = await auth_client.post("/api/auth/refresh", headers={"Cookie": f"refresh_token={old_value}"})
    assert r.status_code == 200
    assert 0 < await fake_redis.ttl(demoted) <= 10


# ── Logout ────────────────────────────────────────────────────────────────────

async def test_logout_returns_204(auth_client, test_user):
    await auth_client.post("/api/auth/login", json={
        "email": test_user.email,
        "password": "password123",
    })
    r = await auth_client.post("/api/auth/logout")
    assert r.status_code == 204


async def test_logout_all_sweeps_demoted_grace_token(auth_client, test_user, fake_redis):
    # Explicit revocation must beat the rotation grace window: a token still in
    # its grace window (demoted, not deleted) has to die on logout-all, or a
    # "sign out everywhere" leaves a live token for up to the grace TTL.
    r_login = await auth_client.post("/api/auth/login", json={
        "email": test_user.email,
        "password": "password123",
    })
    old_value = r_login.cookies["refresh_token"]

    r1 = await auth_client.post("/api/auth/refresh")
    assert r1.status_code == 200
    access_token = r1.json()["access_token"]

    # The old token is now demoted (grace TTL), not gone.
    user_id_str, raw_token = old_value.split(":", 1)
    demoted_key = core_auth._refresh_key(int(user_id_str), raw_token)
    assert 0 < await fake_redis.ttl(demoted_key) <= settings.REFRESH_GRACE_SECONDS
    assert await fake_redis.exists(_family(old_value)) == 1

    r = await auth_client.post(
        "/api/auth/logout-all",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert r.status_code == 204

    # The wildcard sweep took the demoted key too, so re-presenting the
    # grace-window token now 401s instead of recovering, and the session's
    # family with it, so no token of that sign-in can rotate again.
    assert await fake_redis.get(demoted_key) is None
    assert await fake_redis.keys(f"refresh:{user_id_str}:*") == []
    auth_client.cookies.clear()
    r2 = await auth_client.post(
        "/api/auth/refresh",
        headers={"Cookie": f"refresh_token={old_value}"},
    )
    assert r2.status_code == 401
    assert r2.json()["detail"] == "Refresh token invalid or expired"


# ── Change password ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("current, new, detail", [
    ("wrong-password-1", "a-new-password-1", "Current password is incorrect"),
    ("password123", "password123", "New password must be different from current password"),
], ids=["wrong-current-password", "same-password"])
async def test_change_password_refusals_are_400s_that_change_nothing(
    authenticated_client, auth_db_session, test_user, fake_redis, current, new, detail,
):
    """Never a 401: authFetch answers one by refreshing and sending the request again."""
    hash_before = test_user.password_hash
    sessions = sorted(await fake_redis.keys(f"refresh:{test_user.id}:*"))
    assert sessions  # the fixture's sign-in

    r = await authenticated_client.post(
        "/api/auth/change-password", json={"current_password": current, "new_password": new},
    )

    assert (r.status_code, r.json()) == (400, {"detail": detail})
    assert "set-cookie" not in r.headers
    assert sorted(await fake_redis.keys(f"refresh:{test_user.id}:*")) == sessions
    # Read from the table: an UPDATE that bypasses the ORM wouldn't show on test_user, which the app shares.
    stored = (await auth_db_session.execute(select(User.password_hash).where(User.id == test_user.id))).scalar_one()
    assert stored == hash_before


async def test_change_password_signs_every_session_out(authenticated_client, auth_db_session, test_user, fake_redis):
    """A password change stores the new hash, signs every session out, and clears the cookie."""
    uid, hash_before = test_user.id, test_user.password_hash
    assert await fake_redis.keys(f"refresh:{uid}:*")  # the fixture's sign-in

    r = await authenticated_client.post(
        "/api/auth/change-password", json={"current_password": "password123", "new_password": "a-new-password-1"},
    )

    assert r.status_code == 204
    cookie = r.headers.get("set-cookie", "")
    assert cookie.startswith("refresh_token=") and "Max-Age=0" in cookie
    assert await fake_redis.keys(f"refresh:{uid}:*") == []
    # Rolled back first: the app shares this session, so only a committed hash survives.
    await auth_db_session.rollback()
    stored = (await auth_db_session.execute(select(User.password_hash).where(User.id == uid))).scalar_one()
    assert stored != hash_before


# ── Protected route ───────────────────────────────────────────────────────────

async def test_protected_valid_token_returns_200(authenticated_client):
    r = await authenticated_client.get("/api/test-protected")
    assert r.status_code == 200
    assert "user_id" in r.json()


async def test_protected_no_header_returns_401(auth_client):
    r = await auth_client.get("/api/test-protected")
    assert r.status_code == 401


async def test_protected_malformed_header_returns_401(auth_client):
    r = await auth_client.get("/api/test-protected", headers={"Authorization": "Token abc123"})
    assert r.status_code == 401


async def test_protected_expired_token_returns_401(auth_client, test_user):
    expired_token = jwt.encode(
        {
            "sub": str(test_user.id),
            "role": test_user.role,
            "type": "access",
            "exp": datetime.now(timezone.utc) - timedelta(seconds=1),
            "iat": datetime.now(timezone.utc) - timedelta(hours=1),
        },
        SECRET_KEY,
        algorithm=ALGORITHM,
    )
    r = await auth_client.get(
        "/api/test-protected",
        headers={"Authorization": f"Bearer {expired_token}"},
    )
    assert r.status_code == 401


# ── OAuth state (login CSRF) ─────────────────────────────────────────────────
#
# Without `state`, an attacker can start a login, keep their own authorization
# code, and get a victim's browser to finish the callback with it: the victim is
# now signed in to the attacker's account. The fix has two halves and these tests
# pin both. The cookie binds the flow to the browser that started it; Redis is
# the record of validity (expiry, single use, which provider). A valid Redis
# record on its own is NOT enough, which is what the no-cookie test is for.
#
# Both providers run through one helper, so every test runs for both.

PROVIDERS = ["google", "discord"]

AUTHORIZE_PREFIX = {
    # Everything before &state=, exactly as each provider is sent it. Google's has no
    # access_type, so Google issues no refresh token.
    "google": (
        "https://accounts.google.com/o/oauth2/v2/auth"
        "?client_id=test-google-id&redirect_uri=http://test/api/auth/google/callback"
        "&response_type=code&scope=openid%20email%20profile&state="
    ),
    "discord": (
        "https://discord.com/api/oauth2/authorize"
        "?client_id=test-discord-id&redirect_uri=http://test/api/auth/discord/callback"
        "&response_type=code&scope=identify%20email&state="
    ),
}

def _assert_refused(r, code: str, provider: str) -> None:
    """A refused callback is a browser navigation, so it is a redirect to the login
    page rather than a JSON body. 303, not the success path's 307, so the two stay
    distinguishable on the access line. The exact match is the point: a coarse
    public code and the provider name, and nothing from the request."""
    assert r.status_code == 303
    assert r.headers["location"] == f"http://test/login?oauth_error={code}&provider={provider}"


class _FakeProvider:
    """Recording stand-in for the httpx.AsyncClient the callbacks open. Answers
    the token exchange and the userinfo read for either provider, and keeps every
    call, so 'the provider was never contacted' is simply `calls == []`."""

    def __init__(self):
        self.calls = []
        # Tests mutate this. It defaults to a verified email under both providers'
        # spellings (Google's v2 endpoint says verified_email, Discord says
        # verified), so a test that is not about the flag gets an ordinary login.
        self.userinfo = {
            "id": "provider-user-1",
            "email": "oauth@example.com",
            "verified_email": True,
            "verified": True,
            "name": "OAuth User",       # Google's field
            "username": "oauthuser",    # Discord's field
        }
        self.token_status = 200
        self.userinfo_status = 200

    def __call__(self, **kwargs):  # httpx.AsyncClient(timeout=10)
        return self

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def post(self, url, **kwargs):
        self.calls.append(("POST", url, kwargs.get("data", {})))
        return httpx.Response(self.token_status, json={"access_token": "provider-token"})

    async def get(self, url, **kwargs):
        self.calls.append(("GET", url, {}))
        return httpx.Response(self.userinfo_status, json=self.userinfo)


@pytest_asyncio.fixture
async def oauth(auth_db_session, monkeypatch, fake_redis):
    # store_refresh_token on the success path goes through core_auth's by-value
    # binding. The state helpers read app.core.cache.redis_client at call time, so
    # conftest's autouse patch already covers them.
    monkeypatch.setattr(core_auth, "redis_client", fake_redis)

    # The router copies its provider config at import, and CI has no server/.env.
    for name, value in {
        "GOOGLE_CLIENT_ID": "test-google-id",
        "GOOGLE_CLIENT_SECRET": "test-google-secret",
        "GOOGLE_REDIRECT_URI": "http://test/api/auth/google/callback",
        "DISCORD_CLIENT_ID": "test-discord-id",
        "DISCORD_CLIENT_SECRET": "test-discord-secret",
        "DISCORD_REDIRECT_URI": "http://test/api/auth/discord/callback",
        "FRONTEND_URL": "http://test",
    }.items():
        monkeypatch.setattr(auth_routes, name, value)

    # Swap the router's own `httpx` name rather than httpx.AsyncClient itself, so
    # the test client below keeps the real one.
    provider = _FakeProvider()
    monkeypatch.setattr(auth_routes, "httpx", SimpleNamespace(AsyncClient=provider))

    app = _make_auth_app(auth_db_session)
    seen = {}

    @app.middleware("http")
    async def probe(request, call_next):
        response = await call_next(request)
        seen["reject_reason"] = getattr(request.state, "reject_reason", None)
        seen["auth_fail_reason"] = getattr(request.state, "auth_fail_reason", None)
        return response

    add_logging_middleware(app)  # outermost, as in main.py

    async with AsyncClient(transport=ASGITransport(app), base_url="http://test") as c:
        yield SimpleNamespace(
            client=c, app=app, seen=seen, provider=provider, redis=fake_redis, db=auth_db_session,
        )


@pytest.fixture
def api_log(caplog):
    """The `api` logger does not propagate in production; force it on so caplog's
    root handler sees access lines (same fixture as test_logging.py)."""
    api_logger = logging.getLogger("api")
    previous = api_logger.propagate
    api_logger.propagate = True
    with caplog.at_level(logging.DEBUG):
        yield caplog
    api_logger.propagate = previous


def _app_records(caplog):
    """Records from the application's own loggers: `api` (the access log) and
    `app.*`. The fixture forces DEBUG on everything so nothing is missed, which also
    switches on the test client's request line (`httpx`) and the SQLite driver's
    statement log (`aiosqlite`, parameters included). Neither is the app's doing, and
    neither exists in production, which runs at INFO on asyncpg."""
    return [rec for rec in caplog.records if rec.name == "api" or rec.name.startswith("app.")]


def _key(provider: str, state: str) -> str:
    return f"oauth_state:{provider}:{state}"


async def _begin(o, provider: str) -> str:
    """Start a login in o.client's browser: returns the state, leaves the cookie
    in the jar."""
    r = await o.client.get(f"/api/auth/{provider}")
    assert r.status_code == 307
    return parse_qs(urlsplit(r.headers["location"]).query)["state"][0]


def _set_cookies(response) -> list[str]:
    return response.headers.get_list("set-cookie")


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_login_sends_state_and_pins_it_to_the_browser(oauth, provider):
    r = await oauth.client.get(f"/api/auth/{provider}")
    assert r.status_code == 307

    location = r.headers["location"]
    assert location.startswith(AUTHORIZE_PREFIX[provider])
    state = location[len(AUTHORIZE_PREFIX[provider]):]
    assert len(state) >= 43  # token_urlsafe(32)

    (cookie,) = _set_cookies(r)
    assert cookie.startswith(f"{OAUTH_STATE_COOKIE}={state};")
    assert "HttpOnly" in cookie
    assert "SameSite=lax" in cookie  # Strict would be withheld on the provider's redirect back
    assert "Path=/api/auth" in cookie
    # One number for both halves: the cookie cannot outlive the record or vice versa.
    assert f"Max-Age={OAUTH_STATE_TTL}" in cookie

    assert await oauth.redis.get(_key(provider, state)) == "pending"
    assert 0 < await oauth.redis.ttl(_key(provider, state)) <= OAUTH_STATE_TTL


@pytest.mark.parametrize("provider, scope", [("google", "openid email profile"), ("discord", "identify email")])
async def test_oauth_login_asks_each_provider_only_for_what_sign_in_uses(oauth, provider, scope):
    # The callback reads the profile once with the access token, so each provider is
    # asked for that and nothing else: no access_type (Google's offline issues a
    # refresh token, which was never stored) and no prompt.
    r = await oauth.client.get(f"/api/auth/{provider}")
    assert r.status_code == 307
    query = parse_qs(urlsplit(r.headers["location"]).query)
    assert sorted(query) == ["client_id", "redirect_uri", "response_type", "scope", "state"]
    assert query["scope"] == [scope]


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_callback_with_valid_state_logs_in_exactly_as_before(oauth, provider):
    state = await _begin(oauth, provider)

    r = await oauth.client.get(f"/api/auth/{provider}/callback", params={"code": "the-code", "state": state})

    assert r.status_code == 307
    assert oauth.seen["reject_reason"] is None
    prefix = "http://test/oauth/callback?token="
    assert r.headers["location"].startswith(prefix)
    payload = jwt.decode(r.headers["location"][len(prefix):], SECRET_KEY, algorithms=[ALGORITHM])
    assert payload["type"] == "access"

    refresh_cookie, state_cookie = _set_cookies(r)
    assert refresh_cookie.startswith("refresh_token=")
    assert "HttpOnly" in refresh_cookie and "Path=/api/auth" in refresh_cookie
    # The sign-in starts a session: the token names it and its family is live.
    assert await oauth.redis.exists(_family(refresh_cookie.split(";", 1)[0].split("=", 1)[1])) == 1
    assert state_cookie.startswith(f'{OAUTH_STATE_COOKIE}="";') and "Max-Age=0" in state_cookie

    # Exactly the two provider calls, carrying the code that was presented.
    (exchange, userinfo) = oauth.provider.calls
    assert exchange[0] == "POST" and exchange[2]["code"] == "the-code"
    assert userinfo[0] == "GET"

    assert await oauth.redis.get(_key(provider, state)) == "used"

    # The session it minted is an ordinary one.
    assert (await oauth.client.post("/api/auth/refresh")).status_code == 200


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_callback_without_state_is_rejected(oauth, provider):
    state = await _begin(oauth, provider)

    r = await oauth.client.get(f"/api/auth/{provider}/callback", params={"code": "the-code"})

    _assert_refused(r, "expired", provider)
    assert oauth.seen["reject_reason"] == "oauth-state-missing"
    assert oauth.provider.calls == []
    assert _set_cookies(r) == []  # the cookie never matched, so it is left alone
    assert await oauth.redis.get(_key(provider, state)) == "pending"


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_callback_with_wrong_state_is_rejected(oauth, provider):
    state = await _begin(oauth, provider)

    r = await oauth.client.get(
        f"/api/auth/{provider}/callback", params={"code": "the-code", "state": "not-the-state"},
    )

    _assert_refused(r, "expired", provider)
    assert oauth.seen["reject_reason"] == "oauth-state-mismatch"
    assert oauth.provider.calls == []
    # A forged callback must not be able to knock out the victim's own in-flight
    # login: their cookie and their pending state both survive it.
    assert _set_cookies(r) == []
    assert await oauth.redis.get(_key(provider, state)) == "pending"


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_valid_state_from_another_browser_is_rejected(oauth, provider):
    """The regression test for the bug. The attacker's state is genuinely valid
    and unused in Redis; what the victim's browser lacks is the cookie. A design
    that only checked the server-side record would pass this request."""
    attacker_state = await _begin(oauth, provider)

    async with AsyncClient(transport=ASGITransport(oauth.app), base_url="http://test") as victim:
        r = await victim.get(
            f"/api/auth/{provider}/callback", params={"code": "attackers-code", "state": attacker_state},
        )

    _assert_refused(r, "expired", provider)
    assert oauth.seen["reject_reason"] == "oauth-state-no-cookie"
    assert oauth.provider.calls == []
    assert "refresh_token" not in r.headers.get("set-cookie", "")
    assert await oauth.redis.get(_key(provider, attacker_state)) == "pending"


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_expired_state_is_rejected(oauth, provider):
    state = await _begin(oauth, provider)
    # Fast-forward past the TTL: the record is gone, the browser still has its cookie.
    await oauth.redis.delete(_key(provider, state))

    r = await oauth.client.get(f"/api/auth/{provider}/callback", params={"code": "the-code", "state": state})

    _assert_refused(r, "expired", provider)
    assert oauth.seen["reject_reason"] == "oauth-state-unknown"
    assert oauth.provider.calls == []
    (cleared,) = _set_cookies(r)  # it matched, so it is spent
    assert cleared.startswith(f'{OAUTH_STATE_COOKIE}="";')


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_never_issued_state_is_rejected_and_mints_no_key(oauth, provider):
    """Cookie and state agree, but the server never issued them. Pins XX on the
    consume: without it this request would CREATE the key, and KEEPTTL on a new key
    means no TTL, so junk callbacks would mint immortal keys."""
    r = await oauth.client.get(
        f"/api/auth/{provider}/callback",
        params={"code": "the-code", "state": "forged"},
        headers={"Cookie": f"{OAUTH_STATE_COOKIE}=forged"},
    )

    _assert_refused(r, "expired", provider)
    assert oauth.seen["reject_reason"] == "oauth-state-unknown"
    assert oauth.provider.calls == []
    assert await oauth.redis.keys("oauth_state:*") == []


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_replayed_state_is_rejected(oauth, provider):
    state = await _begin(oauth, provider)
    first = await oauth.client.get(f"/api/auth/{provider}/callback", params={"code": "the-code", "state": state})
    assert first.status_code == 307

    # The success cleared the cookie from the jar, so re-present it as a raw
    # header: clearing a cookie is a request to the browser, and the server-side
    # tombstone is what actually enforces single use.
    oauth.client.cookies.clear()
    r = await oauth.client.get(
        f"/api/auth/{provider}/callback",
        params={"code": "a-fresh-code", "state": state},
        headers={"Cookie": f"{OAUTH_STATE_COOKIE}={state}"},
    )

    _assert_refused(r, "expired", provider)
    assert oauth.seen["reject_reason"] == "oauth-state-replayed"
    assert len(oauth.provider.calls) == 2  # only the first request reached the provider


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_state_cannot_be_spent_at_the_other_provider(oauth, provider):
    other = "discord" if provider == "google" else "google"
    state = await _begin(oauth, provider)

    r = await oauth.client.get(f"/api/auth/{other}/callback", params={"code": "the-code", "state": state})

    _assert_refused(r, "expired", other)
    assert oauth.seen["reject_reason"] == "oauth-state-unknown"
    assert oauth.provider.calls == []
    assert await oauth.redis.get(_key(provider, state)) == "pending"


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_provider_error_is_rejected_without_leaking_it(oauth, provider, api_log):
    """The user cancelled at the provider. `error` and `error_description` are
    request-controlled, so only their presence is used: the values reach neither
    the response nor any log line."""
    state = await _begin(oauth, provider)
    params = {"error": "access_denied-MARKER", "error_description": "cancelled-MARKER", "state": state}

    r = await oauth.client.get(f"/api/auth/{provider}/callback", params=params)

    _assert_refused(r, "cancelled", provider)
    assert oauth.seen["reject_reason"] == "oauth-provider-error"
    assert oauth.provider.calls == []
    assert "MARKER" not in r.headers["location"]
    app_records = _app_records(api_log)
    assert app_records  # the access line was captured, so the check below is not vacuous
    assert all("MARKER" not in rec.getMessage() for rec in app_records)

    # The abandoned flow is cleaned up: state spent, cookie cleared.
    assert await oauth.redis.get(_key(provider, state)) == "used"
    (cleared,) = _set_cookies(r)
    assert cleared.startswith(f'{OAUTH_STATE_COOKIE}="";')


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_provider_error_does_not_excuse_a_bad_state(oauth, provider):
    """Anyone can send ?error=. It only counts once the state has verified."""
    async with AsyncClient(transport=ASGITransport(oauth.app), base_url="http://test") as stranger:
        r = await stranger.get(
            f"/api/auth/{provider}/callback", params={"error": "access_denied", "state": "whatever"},
        )

    _assert_refused(r, "expired", provider)
    assert oauth.seen["reject_reason"] == "oauth-state-no-cookie"


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_non_ascii_state_is_a_mismatch_not_a_500(oauth, provider):
    """hmac.compare_digest raises TypeError on non-ASCII str, and the state is
    whatever the client sent. Pins the .encode()."""
    await _begin(oauth, provider)

    r = await oauth.client.get(f"/api/auth/{provider}/callback", params={"code": "the-code", "state": "étât"})

    _assert_refused(r, "expired", provider)
    assert oauth.seen["reject_reason"] == "oauth-state-mismatch"


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_rejection_names_itself_in_the_access_log_and_nothing_else(oauth, provider, api_log):
    state = await _begin(oauth, provider)

    await oauth.client.get(
        f"/api/auth/{provider}/callback", params={"code": "SECRET-CODE", "state": "WRONG-STATE"},
    )

    lines = [rec.getMessage() for rec in api_log.records if rec.name == "api" and " → " in rec.getMessage()]
    assert lines[-1].endswith("(oauth-state-mismatch)\x1b[0m")
    for line in lines:
        assert "SECRET-CODE" not in line
        assert "WRONG-STATE" not in line
        assert state not in line


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_login_fails_closed_when_redis_is_down(oauth, provider, monkeypatch):
    """Same convention as the refresh-token helpers: the error is not swallowed, so
    error_handler turns it into a 503. A login that went ahead without a recorded
    state could never complete anyway."""
    class _DownRedis:
        async def setex(self, *args, **kwargs):
            raise RedisConnectionError("redis is down")

    monkeypatch.setattr(core_cache, "redis_client", _DownRedis())

    with pytest.raises(RedisConnectionError):
        await oauth.client.get(f"/api/auth/{provider}")


# ── OAuth email linking: only a provider-verified email identifies anyone ─────
#
# The helper resolves a login in three steps: a known provider id, else an
# existing user with the same email (link), else a new user (create). The last
# two trust the email, so they only run for an email the provider has verified.
# Unverified, anyone can put a victim's address on a provider account: the link
# step would hand over the victim's account, and the create step would squat the
# address so the victim's own later login links into it.

VERIFIED_FLAG = {"google": "verified_email", "discord": "verified"}
_MISSING = object()

def _set_flag(o, provider: str, value) -> None:
    """Only the provider under test is changed. The other provider's spelling
    stays True in the payload, so a callback reading the wrong key would pass a
    login these tests expect to be refused."""
    if value is _MISSING:
        o.provider.userinfo.pop(VERIFIED_FLAG[provider], None)
    else:
        o.provider.userinfo[VERIFIED_FLAG[provider]] = value


async def _login(o, provider: str):
    state = await _begin(o, provider)
    return await o.client.get(f"/api/auth/{provider}/callback", params={"code": "the-code", "state": state})


async def _rows(o, model):
    return (await o.db.execute(select(model))).scalars().all()


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_unverified_email_cannot_take_over_an_existing_account(oauth, provider, test_user):
    """The regression test for the finding. The provider account carries the
    victim's address but never proved it owns it."""
    oauth.provider.userinfo["email"] = test_user.email
    _set_flag(oauth, provider, False)

    r = await _login(oauth, provider)

    _assert_refused(r, "email-unverified", provider)
    assert oauth.seen["reject_reason"] == "oauth-email-unverified"
    # The flag lives in the userinfo, so both provider calls necessarily happened.
    # What matters is that nothing was written or issued afterwards.
    assert len(oauth.provider.calls) == 2
    assert await _rows(oauth, OAuthAccount) == []
    assert await oauth.redis.keys("refresh:*") == []
    assert all("refresh_token" not in c for c in _set_cookies(r))


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_unverified_email_cannot_squat_an_address(oauth, provider):
    """No account exists yet. Creating one would reserve the address for the
    attacker, and the real owner's later login would link into it."""
    _set_flag(oauth, provider, False)

    r = await _login(oauth, provider)

    _assert_refused(r, "email-unverified", provider)
    assert oauth.seen["reject_reason"] == "oauth-email-unverified"
    assert await _rows(oauth, User) == []
    assert await _rows(oauth, OAuthAccount) == []


@pytest.mark.parametrize("provider", PROVIDERS)
@pytest.mark.parametrize(
    "value",
    [False, None, _MISSING, "true", "false", 1],
    ids=["False", "None", "missing", "str-true", "str-false", "int-1"],
)
async def test_oauth_verified_flag_is_judged_strictly(oauth, provider, value):
    """Parsed JSON, so truthiness is the wrong test: the string "false" is truthy.
    Only the boolean True passes, and an absent flag fails closed."""
    _set_flag(oauth, provider, value)

    r = await _login(oauth, provider)

    _assert_refused(r, "email-unverified", provider)
    assert oauth.seen["reject_reason"] == "oauth-email-unverified"
    assert await _rows(oauth, User) == []


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_returning_user_is_not_locked_out_by_a_lapsed_flag(oauth, provider):
    """A returning user is matched on the provider's stable id and the email is
    never consulted, so the check must sit after that step, not before it."""
    assert (await _login(oauth, provider)).status_code == 307

    _set_flag(oauth, provider, False)
    r = await _login(oauth, provider)

    assert r.status_code == 307
    assert oauth.seen["reject_reason"] is None
    assert len(await _rows(oauth, User)) == 1


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_provider_to_provider_linking_is_unchanged(oauth, provider):
    """An account with no password can only have been made by a provider login, so
    its address was proven then. A second provider on the same address still links."""
    other = "discord" if provider == "google" else "google"
    assert (await _login(oauth, other)).status_code == 307

    r = await _login(oauth, provider)

    assert r.status_code == 307
    assert oauth.seen["reject_reason"] is None
    (user,) = await _rows(oauth, User)
    assert user.password_hash is None
    links = await _rows(oauth, OAuthAccount)
    assert sorted(link.provider for link in links) == ["discord", "google"]
    assert {link.user_id for link in links} == {user.id}

    # The next login resolves on the provider id: no third link, no second user.
    assert (await _login(oauth, provider)).status_code == 307
    assert len(await _rows(oauth, OAuthAccount)) == 2
    assert len(await _rows(oauth, User)) == 1


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_verified_new_user_is_created_as_before(oauth, provider):
    r = await _login(oauth, provider)

    assert r.status_code == 307
    (user,) = await _rows(oauth, User)
    assert user.email == "oauth@example.com"
    assert user.password_hash is None
    (link,) = await _rows(oauth, OAuthAccount)
    assert (link.user_id, link.provider) == (user.id, provider)


def _commit_inside_the_sign_in(o, monkeypatch, marker: str, winner) -> list:
    """Run `winner` once, inside the sign-in, right after its first statement whose SQL
    holds `marker`: after its lookups and before its own write, which is where another
    sign-in's commit lands in a race. `winner` commits through the same session, so
    what collides is the real code's own write. Returns the sign-in's passes, counted."""
    real_execute = o.db.execute
    real_resolve = auth_routes._resolve_oauth_user
    fired, passes = [], []

    async def execute(statement, *args, **kwargs):
        result = await real_execute(statement, *args, **kwargs)
        if not fired and marker in str(statement):
            fired.append(marker)
            await winner(o.db)
        return result

    async def counted(*args):
        passes.append(len(passes) + 1)
        return await real_resolve(*args)

    monkeypatch.setattr(o.db, "execute", execute)
    monkeypatch.setattr(auth_routes, "_resolve_oauth_user", counted)
    return passes


def _signed_in_as(r) -> str:
    token = parse_qs(urlsplit(r.headers["location"]).query)["token"][0]
    return jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])["sub"]


AFTER_THE_EMAIL_LOOKUP = "WHERE users.email ="
AFTER_THE_USERNAME_CHECK = "lower(users.username)"


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_a_first_sign_in_that_loses_a_race_signs_in_to_the_winners_account(oauth, provider, monkeypatch):
    """Two first sign-ins with one Google or Discord account can both pass the lookups
    before either writes. The loser's own write hits the unique key on the address,
    which used to answer a raw 500; one more pass finds the winner's account."""
    async def winner(db):
        user = User(email="oauth@example.com", username="winner")
        db.add(user)
        await db.flush()
        db.add(OAuthAccount(user_id=user.id, provider=provider, provider_user_id="provider-user-1"))
        await db.commit()

    passes = _commit_inside_the_sign_in(oauth, monkeypatch, AFTER_THE_EMAIL_LOOKUP, winner)

    r = await _login(oauth, provider)

    assert (r.status_code, passes) == (307, [1, 2])
    (user,) = await _rows(oauth, User)
    assert user.username == "winner"
    (link,) = await _rows(oauth, OAuthAccount)
    assert link.user_id == user.id
    assert _signed_in_as(r) == str(user.id)


async def test_a_sign_in_that_loses_to_a_password_sign_up_is_refused_like_one(oauth, monkeypatch):
    """A password sign-up for the address commits first. The retry finds an account
    with a password and refuses to link, as a sign-in that came second would be."""
    async def winner(db):
        db.add(User(email="oauth@example.com", username="registered", password_hash=hash_password("password123")))
        await db.commit()

    passes = _commit_inside_the_sign_in(oauth, monkeypatch, AFTER_THE_EMAIL_LOOKUP, winner)

    r = await _login(oauth, "google")

    _assert_refused(r, "has-password", "google")
    assert passes == [1, 2]
    assert oauth.seen["reject_reason"] == "oauth-email-has-password"
    assert await _rows(oauth, OAuthAccount) == []
    assert len(await _rows(oauth, User)) == 1


async def test_a_new_account_that_loses_its_username_takes_the_next_free_one(oauth, monkeypatch):
    """Another new account takes the same name between this sign-in's check and its
    write. The retry checks again and picks the next free name."""
    async def winner(db):
        db.add(User(email="someone-else@example.com", username="OAuth_User"))
        await db.commit()

    passes = _commit_inside_the_sign_in(oauth, monkeypatch, AFTER_THE_USERNAME_CHECK, winner)

    r = await _login(oauth, "google")

    assert (r.status_code, passes) == (307, [1, 2])
    assert sorted((u.email, u.username) for u in await _rows(oauth, User)) == [
        ("oauth@example.com", "OAuth_User1"),
        ("someone-else@example.com", "OAuth_User"),
    ]


async def test_a_link_that_loses_a_race_signs_in_to_the_account_it_links(oauth, monkeypatch):
    """Two sign-ins add the same provider to an existing account at once. The loser's
    link hits the unique key, and the retry finds the winner's link."""
    account = User(email="oauth@example.com", username="linked")
    oauth.db.add(account)
    await oauth.db.flush()
    oauth.db.add(OAuthAccount(user_id=account.id, provider="discord", provider_user_id="discord-user-1"))
    await oauth.db.commit()
    account_id = account.id

    async def winner(db):
        db.add(OAuthAccount(user_id=account_id, provider="google", provider_user_id="provider-user-1"))
        await db.commit()

    passes = _commit_inside_the_sign_in(oauth, monkeypatch, AFTER_THE_EMAIL_LOOKUP, winner)

    r = await _login(oauth, "google")

    assert (r.status_code, passes) == (307, [1, 2])
    assert _signed_in_as(r) == str(account_id)
    assert len(await _rows(oauth, User)) == 1
    assert sorted(link.provider for link in await _rows(oauth, OAuthAccount)) == ["discord", "google"]


async def test_a_sign_in_that_collides_twice_is_not_retried_again(oauth, monkeypatch):
    passes = []

    async def always_collides(request, db, *rest):
        passes.append(1)
        raise IntegrityError("INSERT INTO users", {}, Exception("UNIQUE constraint failed: users.email"))

    monkeypatch.setattr(auth_routes, "_resolve_oauth_user", always_collides)

    with pytest.raises(IntegrityError):
        await _login(oauth, "google")
    assert len(passes) == 2


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_unverified_rejection_names_itself_and_never_logs_the_email(oauth, provider, api_log):
    oauth.provider.userinfo["email"] = "victim-MARKER@example.com"
    _set_flag(oauth, provider, False)

    await _login(oauth, provider)

    lines = [rec.getMessage() for rec in api_log.records if rec.name == "api" and " → " in rec.getMessage()]
    assert lines[-1].endswith("(oauth-email-unverified)\x1b[0m")
    app_records = _app_records(api_log)
    assert app_records
    assert all("MARKER" not in rec.getMessage() for rec in app_records)


async def test_discord_without_an_email_is_refused_with_its_own_reason(oauth):
    """A presence test in the callback, before the helper is reached. It used to be
    a reason-less 400; every refusal now names itself in the access log."""
    oauth.provider.userinfo["email"] = None

    r = await _login(oauth, "discord")

    _assert_refused(r, "email-missing", "discord")
    assert oauth.seen["reject_reason"] == "oauth-email-missing"
    assert await _rows(oauth, User) == []


# ── A provider login never links into an account that has a password ─────────
#
# Registration never proves the address, so a password on an account means only
# that someone typed that address into the signup form. Linking a verified
# provider login into it would join the proven owner of the mailbox, silently,
# into an account someone else may hold the password to. The link is refused
# instead, with no writes and no session changes; the mailbox owner can always
# claim the account through Forgot password. An account with no password can only
# have been made by a provider login, so provider to provider linking stays.

async def _password_hash(o, user_id: int):
    """A fresh column read. The app and the test share one session, so an ORM
    attribute would show whatever the request left in the identity map."""
    return (await o.db.execute(select(User.password_hash).where(User.id == user_id))).scalar_one()


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_link_into_a_password_account_is_refused(oauth, provider, test_user):
    """The regression test for the finding."""
    oauth.provider.userinfo["email"] = test_user.email
    original_hash = await _password_hash(oauth, test_user.id)

    r = await _login(oauth, provider)

    _assert_refused(r, "has-password", provider)
    assert oauth.seen["reject_reason"] == "oauth-email-has-password"
    assert await _rows(oauth, OAuthAccount) == []
    assert await _password_hash(oauth, test_user.id) == original_hash
    assert await oauth.redis.keys("refresh:*") == []
    assert all("refresh_token" not in c for c in _set_cookies(r))


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_refused_link_leaves_existing_sessions_alone(oauth, provider, test_user):
    """No session changes: whoever is signed in with the password stays signed in."""
    login = await oauth.client.post(
        "/api/auth/login", json={"email": test_user.email, "password": "password123"},
    )
    assert login.status_code == 200
    oauth.provider.userinfo["email"] = test_user.email

    _assert_refused(await _login(oauth, provider), "has-password", provider)

    assert (await oauth.client.post("/api/auth/refresh")).status_code == 200


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_returning_user_with_a_password_is_untouched(oauth, provider, test_user):
    """A password account that already has this provider linked resolves on the
    provider id, before the link step is ever reached."""
    oauth.db.add(OAuthAccount(user_id=test_user.id, provider=provider, provider_user_id="provider-user-1"))
    await oauth.db.commit()
    oauth.provider.userinfo["email"] = test_user.email
    original_hash = await _password_hash(oauth, test_user.id)

    r = await _login(oauth, provider)

    assert r.status_code == 307
    assert oauth.seen["reject_reason"] is None
    assert await _password_hash(oauth, test_user.id) == original_hash
    assert len(await _rows(oauth, OAuthAccount)) == 1


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_any_password_blocks_a_new_link(oauth, provider, test_user):
    """The rule is about the password, not about how many providers are linked: a
    password account that already has one provider cannot gain the other."""
    other = "discord" if provider == "google" else "google"
    oauth.db.add(OAuthAccount(user_id=test_user.id, provider=other, provider_user_id="someone-else"))
    await oauth.db.commit()
    oauth.provider.userinfo["email"] = test_user.email

    r = await _login(oauth, provider)

    _assert_refused(r, "has-password", provider)
    (link,) = await _rows(oauth, OAuthAccount)
    assert link.provider == other


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_has_password_refusal_names_itself_and_never_logs_the_email(oauth, provider, test_user, api_log):
    oauth.provider.userinfo["email"] = test_user.email

    await _login(oauth, provider)

    lines = [rec.getMessage() for rec in api_log.records if rec.name == "api" and " → " in rec.getMessage()]
    # Still named on the access line even though it is a 303 now, not a 400:
    # /api/auth lines always carry the reason.
    assert "303" in lines[-1]
    assert lines[-1].endswith("(oauth-email-has-password)\x1b[0m")
    app_records = _app_records(api_log)
    assert app_records
    assert all(test_user.email not in rec.getMessage() for rec in app_records)


# ── Refusals go to the login page, not to a JSON body ────────────────────────

@pytest.mark.parametrize(
    ("reason", "code"),
    [
        ("oauth-email-has-password", "has-password"),
        ("oauth-email-unverified", "email-unverified"),
        ("oauth-email-missing", "email-missing"),
        ("oauth-provider-error", "cancelled"),
        ("oauth-account-inactive", "deactivated"),
        # One code for every state failure: the guard was built to say nothing
        # about which check failed, and the URL is visible to the user.
        ("oauth-state-missing", "expired"),
        ("oauth-state-no-cookie", "expired"),
        ("oauth-state-mismatch", "expired"),
        ("oauth-state-unknown", "expired"),
        ("oauth-state-replayed", "expired"),
        ("oauth-code-missing", "failed"),
        ("oauth-exchange-failed", "failed"),
        ("oauth-userinfo-failed", "failed"),
        ("something-added-later", "failed"),
        (None, "failed"),
    ],
)
def test_public_oauth_error_code(reason, code):
    assert auth_routes._public_oauth_error(reason) == code


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_refusal_url_carries_nothing_from_the_request(oauth, provider):
    """_assert_refused already matches the whole Location. This spells out why: every
    request-controlled field is loaded with a marker and none of it reaches the URL."""
    r = await oauth.client.get(
        f"/api/auth/{provider}/callback",
        params={"code": "MARKER", "state": "MARKER", "error": "MARKER", "error_description": "MARKER"},
        headers={"Cookie": f"{OAUTH_STATE_COOKIE}=MARKER"},
    )

    _assert_refused(r, "expired", provider)
    assert "MARKER" not in r.headers["location"]


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_callback_without_a_code_names_itself(oauth, provider):
    state = await _begin(oauth, provider)

    r = await oauth.client.get(f"/api/auth/{provider}/callback", params={"state": state})

    _assert_refused(r, "failed", provider)
    assert oauth.seen["reject_reason"] == "oauth-code-missing"
    assert oauth.provider.calls == []


@pytest.mark.parametrize("provider", PROVIDERS)
@pytest.mark.parametrize(
    ("attr", "reason", "calls"),
    [("token_status", "oauth-exchange-failed", 1), ("userinfo_status", "oauth-userinfo-failed", 2)],
)
async def test_oauth_provider_refusing_us_names_itself(oauth, provider, attr, reason, calls):
    setattr(oauth.provider, attr, 400)

    r = await _login(oauth, provider)

    _assert_refused(r, "failed", provider)
    assert oauth.seen["reject_reason"] == reason
    assert len(oauth.provider.calls) == calls
    assert await _rows(oauth, User) == []


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_unconfigured_provider_stays_a_loud_501(oauth, provider, monkeypatch):
    """Our configuration, not a refusal of the user: it is not dressed up as a
    redirect to the login page."""
    state = await _begin(oauth, provider)
    monkeypatch.setattr(auth_routes, f"{provider.upper()}_CLIENT_ID", "")

    r = await oauth.client.get(f"/api/auth/{provider}/callback", params={"code": "the-code", "state": state})

    assert r.status_code == 501
    assert "not configured" in r.json()["detail"]


# ── The callback each provider is sent ───────────────────────────────────────
#
# Built from FRONTEND_URL in settings, never read from the environment. In production
# that is https://stellarbladeguide.com/api/auth/<provider>/callback, byte for byte what
# each provider has registered; test_settings.py pins the FRONTEND_URL default.

@pytest.mark.parametrize("provider", PROVIDERS)
def test_oauth_callback_is_built_from_frontend_url(provider):
    uri = getattr(settings, f"{provider.upper()}_REDIRECT_URI")
    assert uri == f"{settings.FRONTEND_URL}/api/auth/{provider}/callback"


@pytest.mark.parametrize("provider", PROVIDERS)
def test_oauth_callback_is_the_route_that_answers_it(provider):
    paths = {settings.API_PREFIX + route.path for route in auth_routes.router.routes}
    assert urlsplit(getattr(settings, f"{provider.upper()}_REDIRECT_URI")).path in paths


# ── Provider names go through the site's username rule ───────────────────────
#
# Registration and Settings validate a typed name. The OAuth create step used to store
# the provider's display name unchecked, so a name ending in a zero-width space was a
# different string from an existing username, passed the uniqueness check, and rendered
# exactly like it in a comment thread. The cleaner and the rule are pinned on their own
# in test_usernames.py; these pin what the create step does with them.

NAME_FIELD = {"google": "name", "discord": "username"}


async def _usernames(o) -> list[str]:
    return list((await o.db.execute(select(User.username).order_by(User.id))).scalars())


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_cannot_create_an_invisible_duplicate_of_an_existing_name(oauth, provider, test_user):
    """The regression test for the finding."""
    oauth.provider.userinfo[NAME_FIELD[provider]] = f"{test_user.username}\u200b"

    assert (await _login(oauth, provider)).status_code == 307

    assert await _usernames(oauth) == ["testuser", "testuser1"]


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_generated_name_never_differs_from_an_existing_one_only_by_case(oauth, provider, test_user):
    """The site is choosing this name, so it costs the user nothing to keep it from
    landing as "TestUser" beside an existing "testuser"."""
    oauth.provider.userinfo[NAME_FIELD[provider]] = "TestUser"

    assert (await _login(oauth, provider)).status_code == 307

    assert await _usernames(oauth) == ["testuser", "TestUser1"]


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_username_is_never_taken_from_the_email(oauth, provider):
    """A username is public and the email is shown to nobody but its owner. The old
    fallback published the address's local part when the provider sent no name."""
    oauth.provider.userinfo.pop(NAME_FIELD[provider])
    oauth.provider.userinfo["email"] = "distinctive-local-part@example.com"

    assert (await _login(oauth, provider)).status_code == 307

    (username,) = await _usernames(oauth)
    assert username.startswith("user_")
    assert "distinctive" not in username
    assert username_problem(username) is None


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_created_name_is_one_settings_would_accept(oauth, provider):
    oauth.provider.userinfo[NAME_FIELD[provider]] = "\U0001f3ae  O'Brien.  \U0001f3ae"

    assert (await _login(oauth, provider)).status_code == 307

    (username,) = await _usernames(oauth)
    assert username == "O_Brien"
    assert username_problem(username) is None


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_returning_user_is_never_renamed(oauth, provider):
    """Only the create step names anyone. Whatever the provider calls them later, a
    returning user keeps the name they have."""
    oauth.provider.userinfo[NAME_FIELD[provider]] = "First Name"
    assert (await _login(oauth, provider)).status_code == 307

    oauth.provider.userinfo[NAME_FIELD[provider]] = "someone else\u200b"
    assert (await _login(oauth, provider)).status_code == 307

    assert await _usernames(oauth) == ["First_Name"]


@pytest.mark.parametrize(("provider", "stored"), [("google", "OAuth_User"), ("discord", "oauthuser")])
async def test_oauth_ordinary_names_are_stored_exactly_as_before(oauth, provider, stored):
    """Nothing moves for an ordinary name: Google's spaces still become underscores,
    Discord's username is kept as is."""
    assert (await _login(oauth, provider)).status_code == 307
    assert await _usernames(oauth) == [stored]


# ── One account, one way in: a provider-only account has no password ─────────
#
# Forgot password used to tell a provider-only address to check its email and then send
# nothing, and Settings showed it a change-password form it could never use. The fix is
# to say what is true, not to add a door: the address is told it has no password, no
# reset token is minted, and the user object says whether a password exists. "Has a
# password" therefore stays exactly "came from registration", which is the premise of
# the has-password link refusal above.

@pytest.fixture
def reset_mail(monkeypatch, fake_redis):
    """The router binds its Redis client and its sender by value, so conftest's patch of
    app.core.cache.redis_client does not reach them. Nothing here may reach Resend."""
    sender = AsyncMock()
    monkeypatch.setattr(auth_routes, "_send_reset_email", sender)
    monkeypatch.setattr(auth_routes, "redis_client", fake_redis)
    return sender


async def _forgot(o, email: str):
    return await o.client.post("/api/auth/forgot-password", json={"email": email})


async def _deactivate(o, user) -> None:
    """Through the ORM object, not a bulk UPDATE: the app shares this session, and a
    bulk update would leave the identity map saying the account is still active."""
    user.is_active = False
    await o.db.commit()


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_forgot_password_tells_a_provider_only_address_it_has_no_password(oauth, provider, reset_mail):
    """The regression test for the dead end. Nothing is sent and, above all, no token is
    minted: there must be nothing a provider-only account could redeem for a password."""
    assert (await _login(oauth, provider)).status_code == 307

    r = await _forgot(oauth, "oauth@example.com")

    assert r.status_code == 200
    assert r.json() == {"status": "no_password"}
    reset_mail.assert_not_awaited()
    assert await oauth.redis.keys("password_reset:*") == []
    assert await oauth.redis.keys("password_reset_cooldown:*") == []


async def test_forgot_password_still_sends_a_password_account_its_link(oauth, test_user, reset_mail):
    """Unchanged behaviour, never tested before."""
    r = await _forgot(oauth, test_user.email)

    assert r.status_code == 204
    assert r.content == b""
    reset_mail.assert_awaited_once()
    email, token = reset_mail.await_args.args
    assert email == test_user.email
    assert await oauth.redis.get(f"password_reset:{token}") == str(test_user.id)
    # The cooldown lives outside password_reset:, which /reset-password redeems as a
    # token: a key there would be redeemable (with a numeric value, as someone's id).
    assert await oauth.redis.keys("password_reset:*") == [f"password_reset:{token}"]


async def test_forgot_password_stays_generic_for_unknown_and_deactivated(oauth, test_user, reset_mail):
    """Only a live provider-only account is told anything. An unknown address and a
    deactivated account of either kind get the same empty 204 a password account gets,
    so none of those can be told apart."""
    assert (await _login(oauth, "google")).status_code == 307
    provider_only = (await oauth.db.execute(select(User).where(User.email == "oauth@example.com"))).scalar_one()
    await _deactivate(oauth, provider_only)
    await _deactivate(oauth, test_user)

    for email in ("nobody@example.com", test_user.email, "oauth@example.com"):
        r = await _forgot(oauth, email)
        assert (r.status_code, r.content) == (204, b"")

    reset_mail.assert_not_awaited()
    assert await oauth.redis.keys("password_reset:*") == []
    assert await oauth.redis.keys("password_reset_cooldown:*") == []


# ── Forgot password: one email per address per window, and the per-IP caps ────
#
# Before the window, one IP could mail one inbox 3 times a minute all day. The
# window is keyed on the exact stored address, not the account: register verifies
# nothing, so an id-keyed window reopened every time someone deleted the account and
# registered the address again. Not a folded address either: a case or +tag variant
# can be someone else's account, and a shared window would let it hold this one's.
# A request inside the window gets the same 204 and sends nothing; the link that
# same account was sent is still valid.

async def _password_user(o, email: str, username: str, **fields) -> User:
    user = User(email=email, username=username, password_hash=hash_password("password123"), **fields)
    o.db.add(user)
    await o.db.commit()
    await o.db.refresh(user)
    return user


def _same_answer(r):
    """Status, body and headers, minus the timing header the logger adds."""
    headers = sorted((k, v) for k, v in r.headers.items() if k != "x-process-time")
    return r.status_code, r.content, headers


def test_the_window_is_shorter_than_the_link_it_protects():
    # A suppressed request relies on the link already sent still working.
    assert RESET_COOLDOWN_SECONDS < RESET_TOKEN_TTL


async def test_forgot_password_sends_once_per_window_and_answers_the_same(oauth, test_user, reset_mail):
    first = await _forgot(oauth, test_user.email)
    assert oauth.seen["reject_reason"] is None
    second = await _forgot(oauth, test_user.email)
    unknown = await _forgot(oauth, "nobody@example.com")

    reset_mail.assert_awaited_once()
    assert _same_answer(first) == _same_answer(second) == _same_answer(unknown)
    assert first.status_code == 204 and first.content == b""
    assert len(await oauth.redis.keys("password_reset:*")) == 1  # the second minted nothing
    assert 0 < await oauth.redis.ttl(reset_cooldown_key(test_user.email)) <= RESET_COOLDOWN_SECONDS


async def test_a_suppressed_request_names_itself_in_the_access_log(oauth, test_user, reset_mail, api_log):
    await _forgot(oauth, test_user.email)
    await _forgot(oauth, test_user.email)
    assert oauth.seen["reject_reason"] == f"reset-cooldown:{test_user.id}"
    lines = [rec.getMessage() for rec in api_log.records if rec.name == "api" and " → " in rec.getMessage()]
    assert lines[-1].endswith(f"(reset-cooldown:{test_user.id})\x1b[0m")


async def test_another_inbox_has_its_own_window(oauth, test_user, reset_mail):
    other = await _password_user(oauth, "other@example.com", "other_user")
    await _forgot(oauth, test_user.email)
    await _forgot(oauth, other.email)
    assert reset_mail.await_count == 2


async def test_registering_the_address_again_does_not_reopen_the_window(oauth, test_user, reset_mail):
    """The bypass an account-keyed window had: delete the account, register the same
    address (a new id), ask again. A Core DELETE, because the ORM's would read
    `comments`, which this database does not have; the explicit id because SQLite,
    unlike Postgres, would hand the old one back."""
    email, old_id = test_user.email, test_user.id
    await _forgot(oauth, email)

    oauth.db.expunge(test_user)
    await oauth.db.execute(delete(User).where(User.id == old_id))
    await oauth.db.commit()
    reborn = await _password_user(oauth, email, "testuser_again", id=old_id + 100)

    r = await _forgot(oauth, reborn.email)
    assert (r.status_code, r.content) == (204, b"")
    reset_mail.assert_awaited_once()


async def test_a_variant_address_cannot_hold_another_accounts_window(oauth, test_user, reset_mail):
    # Register compares addresses exactly, so someone can register a case or +tag
    # variant of a victim's address as their own account. Its resets must not hold
    # the victim's window, or the victim's own requests would be dropped in silence.
    for n, variant in enumerate(("TestUser@example.com", "testuser+x@example.com")):
        account = await _password_user(oauth, variant, f"variant_{n}")
        await _forgot(oauth, account.email)
    await _forgot(oauth, test_user.email)

    assert oauth.seen["reject_reason"] is None
    assert [call.args[0] for call in reset_mail.await_args_list] == [
        "TestUser@example.com", "testuser+x@example.com", test_user.email,
    ]


async def test_forgot_password_sends_again_once_the_window_is_gone(oauth, test_user, reset_mail):
    await _forgot(oauth, test_user.email)
    await oauth.redis.delete(reset_cooldown_key(test_user.email))
    await _forgot(oauth, test_user.email)
    assert reset_mail.await_count == 2


async def test_a_failed_send_reopens_the_window(oauth, test_user, reset_mail):
    reset_mail.side_effect = RuntimeError("resend down")
    r = await _forgot(oauth, test_user.email)
    assert (r.status_code, r.content) == (204, b"")
    assert await oauth.redis.keys("password_reset_cooldown:*") == []

    reset_mail.side_effect = None
    await _forgot(oauth, test_user.email)
    assert reset_mail.await_count == 2
    assert await oauth.redis.exists(reset_cooldown_key(test_user.email))


async def test_a_failed_release_still_answers_the_same(oauth, test_user, reset_mail, monkeypatch):
    # The release is best effort: when it fails too, the answer is still the 204.
    reset_mail.side_effect = RuntimeError("resend down")
    monkeypatch.setattr(oauth.redis, "delete", AsyncMock(side_effect=RedisConnectionError("redis down")))
    r = await _forgot(oauth, test_user.email)
    assert (r.status_code, r.content) == (204, b"")


async def test_a_failed_token_write_still_fails_closed_and_reopens_the_window(oauth, test_user, reset_mail, monkeypatch):
    """Redis dropping between the window and the token: the request still fails closed
    (error_handler makes it a 503 in the app; this bare app lets it propagate), and the
    window must not stay shut over an email that never went out."""
    monkeypatch.setattr(oauth.redis, "setex", AsyncMock(side_effect=RedisConnectionError("redis down")))
    with pytest.raises(RedisConnectionError):
        await _forgot(oauth, test_user.email)
    reset_mail.assert_not_awaited()
    assert await oauth.redis.keys("password_reset_cooldown:*") == []


async def test_forgot_password_allows_3_a_minute_per_ip(oauth, reset_mail, rate_limits_on):
    codes = [(await _forgot(oauth, "nobody@example.com")).status_code for _ in range(4)]
    assert codes == [204, 204, 204, 429]
    r = await _forgot(oauth, "nobody@example.com")
    assert r.json() == {"error": "Rate limit exceeded: 3 per 1 minute"}


async def test_forgot_password_allows_30_a_day_per_ip(oauth, test_user, reset_mail, rate_limits_on):
    # Spend the day's budget for the test client's address (127.0.0.1) directly on
    # the swapped-in memory storage, under the route's endpoint scope.
    rate_limits_on.limiter.hit(parse("30/day"), "127.0.0.1", "app.routers.auth.forgot_password", cost=30)

    r = await _forgot(oauth, test_user.email)
    assert r.status_code == 429
    assert r.json() == {"error": "Rate limit exceeded: 30 per 1 day"}
    reset_mail.assert_not_awaited()


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_a_provider_only_account_cannot_get_a_password(oauth, provider, reset_mail):
    """Every route to a password is closed from this side: change-password refuses an
    account with no hash, and forgot-password minted nothing to redeem."""
    r = await _login(oauth, provider)
    access_token = r.headers["location"].split("token=", 1)[1]

    changed = await oauth.client.post(
        "/api/auth/change-password",
        json={"current_password": "anything-at-all", "new_password": "a-new-password-1"},
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert changed.status_code == 400
    assert changed.json()["detail"] == "This account signs in with Google or Discord, so there's no password to change."

    await _forgot(oauth, "oauth@example.com")
    assert await oauth.redis.keys("password_reset:*") == []
    (user,) = await _rows(oauth, User)
    assert await _password_hash(oauth, user.id) is None


async def test_the_user_object_says_whether_a_password_exists(oauth, test_user):
    registered = await oauth.client.post(
        "/api/auth/register",
        json={"email": "fresh@example.com", "username": "fresh_user", "password": "password123"},
    )
    assert registered.json()["user"]["has_password"] is True

    logged_in = await oauth.client.post(
        "/api/auth/login", json={"email": test_user.email, "password": "password123"},
    )
    assert logged_in.json()["user"]["has_password"] is True

    # A provider-created account, read the way the SPA reads it: through refresh.
    oauth.client.cookies.clear()
    assert (await _login(oauth, "google")).status_code == 307
    refreshed = await oauth.client.post("/api/auth/refresh")
    assert refreshed.json()["user"]["has_password"] is False


async def test_there_is_one_builder_of_the_user_object(test_user):
    """PATCH /api/users/me used to return a second, identical copy of this dict, which
    would have drifted the day only one of them learned a new field."""
    assert user_to_response(test_user) == user_to_dict(test_user)
    assert user_to_response(test_user)["has_password"] is True


# ── OAuth refuses a deactivated account, in both steps ───────────────────────
#
# Password login and /refresh already ignore a deactivated account. The OAuth path did
# not: a deactivated user was handed tokens that then failed everywhere, and in the link
# step gained a new provider link on the way.

@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_refuses_a_deactivated_returning_user(oauth, provider):
    """The regression test for the finding."""
    assert (await _login(oauth, provider)).status_code == 307
    (user,) = await _rows(oauth, User)
    await _deactivate(oauth, user)
    sessions_before = await oauth.redis.keys("refresh:*")

    r = await _login(oauth, provider)

    _assert_refused(r, "deactivated", provider)
    assert oauth.seen["reject_reason"] == "oauth-account-inactive"
    # No tokens are minted for an account that could not use them.
    assert await oauth.redis.keys("refresh:*") == sessions_before
    assert all("refresh_token" not in c for c in _set_cookies(r))


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_deactivated_account_gains_no_new_link(oauth, provider):
    other = "discord" if provider == "google" else "google"
    assert (await _login(oauth, other)).status_code == 307
    (user,) = await _rows(oauth, User)
    await _deactivate(oauth, user)

    r = await _login(oauth, provider)

    _assert_refused(r, "deactivated", provider)
    (link,) = await _rows(oauth, OAuthAccount)
    assert link.provider == other


@pytest.mark.parametrize("provider", PROVIDERS)
async def test_oauth_deactivated_beats_has_password(oauth, provider, test_user):
    """Otherwise a deactivated password account would be told to sign in with a
    password that will not work."""
    await _deactivate(oauth, test_user)
    oauth.provider.userinfo["email"] = test_user.email

    r = await _login(oauth, provider)

    _assert_refused(r, "deactivated", provider)
    assert oauth.seen["reject_reason"] == "oauth-account-inactive"


async def test_a_failed_reset_email_logs_the_error_type_never_its_text(oauth, test_user, reset_mail, caplog):
    """Resend's message describes what it was sent and can quote the address, so a failed
    send logs the account number and the error's class, status and type, never its text."""
    reset_mail.side_effect = resend.exceptions.ValidationError(
        message=f"Invalid `to` field: {test_user.email}", error_type="validation_error", code=422,
    )
    caplog.set_level(logging.INFO, logger=auth_routes.logger.name)

    r = await _forgot(oauth, test_user.email)

    assert (r.status_code, r.content) == (204, b"")
    lines = [rec.getMessage() for rec in caplog.records if rec.name == auth_routes.logger.name]
    assert lines == [f"{RED}Failed to send reset email to user {test_user.id}: ValidationError 422 validation_error{RESET}"]


@pytest.mark.parametrize("claimed", ["0", "-5", str(2**31), "9" * 4000], ids=["zero", "negative", "past-int4", "4000-digits"])
async def test_a_refresh_cookie_naming_no_possible_account_is_malformed(oauth, claimed):
    """The reasons after the parse put the cookie's account number in the access line, and
    int() takes up to 4,300 digits and a sign. A number no account can have is a
    malformed cookie, like any other one that can't be read."""
    r = await oauth.client.post("/api/auth/refresh", headers={"Cookie": f"refresh_token={claimed}:{uuid.uuid4()}"})
    assert r.status_code == 401
    assert oauth.seen["auth_fail_reason"] == "malformed-cookie"
