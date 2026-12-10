"""
Authentication routes - register, login, refresh, logout, OAuth.
"""

import functools
import logging

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from redis.exceptions import RedisError

from app.config.settings import settings
from app.db.database import get_db
from app.models.users import User, OAuthAccount
from app.core.auth import (
    create_access_token,
    validate_refresh_token,
    revoke_refresh_token,
    demote_refresh_token,
    revoke_all_refresh_tokens,
    get_current_user,
    RotationOutcome,
    classify_rotation,
    session_start_from_value,
    session_cap_exceeded,
    session_id_from_token,
    revoke_session_family,
)
from app.core.cache import redis_client
from app.core.security import limiter
from app.core.colours import CYAN, RED, RESET, YELLOW
from app.core.ids import is_row_id
from app.core.logging import exc_text, sanitize_log_field
from app.core.usernames import username_from_provider
from app.services.auth import (
    hash_password,
    verify_password,
    COOKIE_NAME,
    set_refresh_cookie,
    clear_refresh_cookie,
    clear_refresh_cookie_headers,
    _issue_tokens,
    _mint_refresh_session,
    RESET_TOKEN_TTL,
    RESET_COOLDOWN_SECONDS,
    reset_cooldown_key,
    _send_reset_email,
)
from app.services.oauth_state import (
    COOKIE_UNTOUCHED_REASONS,
    issue_oauth_state,
    consume_oauth_state,
    set_oauth_state_cookie,
    clear_oauth_state_cookie,
    clear_oauth_state_cookie_headers,
)
from app.schemas.auth import (
    RegisterRequest,
    LoginRequest,
    TokenResponse,
    ChangePasswordRequest,
    ForgotPasswordRequest,
    ResetPasswordRequest,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["auth"])

# Email / Password routes

async def _refuse_taken(db: AsyncSession, email: str, username: str) -> None:
    """The 409 for an address or username another account already has."""
    existing = await db.execute(select(User).where(User.email == email))
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Email already registered")

    existing = await db.execute(select(User).where(User.username == username))
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Username already taken")


@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("5/minute")
async def register(
    request: Request,
    response: Response,
    body: RegisterRequest,
    db: AsyncSession = Depends(get_db),
):
    await _refuse_taken(db, body.email, body.username)

    user = User(
        email=body.email,
        username=body.username,
        password_hash=hash_password(body.password),
    )
    db.add(user)
    try:
        await db.commit()
    except IntegrityError:
        # Another sign-up for this address or username committed between the check
        # above and this commit (a double submit, two tabs). It gets the check's own
        # 409; a collision the check can't name stays a 500.
        await db.rollback()
        await _refuse_taken(db, body.email, body.username)
        raise
    await db.refresh(user)

    logger.info(f"{CYAN}New user registered: user {user.id}{RESET}")
    return await _issue_tokens(user, response)


@router.post("/login", response_model=TokenResponse)
@limiter.limit("10/minute")
async def login(
    request: Request,
    response: Response,
    body: LoginRequest,
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(select(User).where(User.email == body.email, User.is_active == True))
    user = result.scalar_one_or_none()

    # Deliberate vague error - don't reveal whether email exists
    if not user or not user.password_hash or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid email or password")

    return await _issue_tokens(user, response)


@router.post("/refresh", response_model=TokenResponse)
@limiter.limit("30/minute")
async def refresh(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        # auth_fail_reason is picked up by the logging middleware so 401s here
        # are diagnosable from the access log (missing cookie vs dead session).
        request.state.auth_fail_reason = "no-cookie"
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="No refresh token")

    # We need user_id — encode it in the cookie value as "user_id:token"
    try:
        user_id_str, refresh_token = token.split(":", 1)
        user_id = int(user_id_str)
        if not is_row_id(user_id):
            raise ValueError  # no account has that number, and the reasons below would log it whole
    except (ValueError, AttributeError):
        request.state.auth_fail_reason = "malformed-cookie"
        # Definitive rejections clear the dead cookie, or the browser re-presents
        # it on every visit for up to 7 days. A Redis outage never reaches these
        # raises — it surfaces as error_handler's 503 — so an outage can't clear
        # anyone's cookie.
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Your session is invalid. Please sign in again.",
            headers=clear_refresh_cookie_headers(),
        )

    sid = session_id_from_token(refresh_token)

    # `is None`, not falsiness: an empty value is a legacy value, not a gone key.
    value = await validate_refresh_token(user_id, refresh_token)
    if value is None:
        # A gone token whose session is still alive was rotated away and has come
        # back after its grace window: a replay, or a browser that never received
        # the rotation response. The server cannot tell those apart, so the
        # session ends, and the DEL that detects it is the revocation. The user's
        # other sessions are untouched. A legacy token has no session to consult.
        if sid is not None and await revoke_session_family(user_id, sid):
            logger.warning(f"{YELLOW}Refresh token reuse for user {user_id}; session {sid[:8]} ended{RESET}")
            request.state.auth_fail_reason = f"refresh-reuse:{user_id}"
        else:
            request.state.auth_fail_reason = f"revoked-or-expired:{user_id}"
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token invalid or expired",
            headers=clear_refresh_cookie_headers(),
        )

    # The absolute lifetime is checked before the user SELECT and the demote, so a
    # session past it costs one GET and one DEL, holds no pooled connection, and
    # never has its key clamped or a successor minted.
    session_start = session_start_from_value(value)
    if session_start is None:
        # Every key minted before the session clock existed holds "1". Its session
        # starts at this rotation instead, so the deploy signs nobody out.
        logger.info(f"{CYAN}Legacy refresh value for user {user_id}; session clock starts now{RESET}")
    elif session_cap_exceeded(session_start):
        await revoke_refresh_token(user_id, refresh_token)
        request.state.auth_fail_reason = f"session-expired:{user_id}"
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session expired. Please sign in again.",
            headers=clear_refresh_cookie_headers(),
        )

    result = await db.execute(select(User).where(User.id == user_id, User.is_active == True))
    user = result.scalar_one_or_none()
    if not user:
        request.state.auth_fail_reason = "user-not-found"
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="User not found",
            headers=clear_refresh_cookie_headers(),
        )

    # Rotate with a grace window: demote the old token instead of revoking it,
    # so a client that never received this response can retry (logout and
    # password changes still hard-revoke).
    prior_ttl = await demote_refresh_token(user_id, refresh_token)
    outcome = classify_rotation(prior_ttl)
    if outcome is RotationOutcome.GONE:
        # The key vanished between the GET above and the demote, so a logout,
        # logout-all, password change or reset landed first; minting here would
        # hand the evicted session a fresh 7-day token.
        request.state.auth_fail_reason = f"revoked-mid-refresh:{user_id}"
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token invalid or expired",
            headers=clear_refresh_cookie_headers(),
        )
    if outcome is RotationOutcome.FAMILY_GONE:
        # The token was live but its session had ended (a reuse elsewhere in it,
        # a logout, the cap), so the script deleted it: a grace predecessor or a
        # fork must not bring a signed-out session back.
        request.state.auth_fail_reason = f"session-revoked:{user_id}"
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Refresh token invalid or expired",
            headers=clear_refresh_cookie_headers(),
        )
    if outcome is RotationOutcome.GRACE_RETRY:
        # A superseded token retried inside its grace window (lost Set-Cookie,
        # killed tab, wake double-fire), not a fresh rotation; logged so these
        # benign recoveries stay visible. A prior TTL at the grace value itself
        # is a concurrent duplicate of a rotation that just happened. The
        # session tag pairs an in-grace fork with a later reuse line.
        session_tag = f" session {sid[:8]}" if sid else ""
        logger.info(f"{CYAN}Grace-window refresh for user {user_id} (token had {prior_ttl}s left){session_tag}{RESET}")
    # The successor inherits the session's start and, for a token that names its
    # session, the session itself, so rotating never resets the absolute lifetime
    # or leaves the family. A legacy token starts a new session here.
    return await _issue_tokens(user, response, session_start=session_start, sid=sid)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("30/minute")
async def logout(request: Request, response: Response):
    token = request.cookies.get(COOKIE_NAME)
    if token:
        try:
            user_id_str, refresh_token = token.split(":", 1)
            await revoke_refresh_token(int(user_id_str), refresh_token)
        except (ValueError, AttributeError):
            pass  # Malformed cookie — just clear it
    clear_refresh_cookie(response)


@router.post("/logout-all", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("10/minute")
async def logout_all(
    request: Request,
    response: Response,
    current_user: User = Depends(get_current_user),
):
    """Revoke all active sessions across all devices."""
    await revoke_all_refresh_tokens(current_user.id)
    clear_refresh_cookie(response)
    logger.info(f"{CYAN}User {current_user.id} logged out of all devices{RESET}")


@router.post("/change-password", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("10/minute")
async def change_password(
    request: Request,
    response: Response,
    body: ChangePasswordRequest,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Change password. Requires current password. Revokes all existing sessions."""
    if not current_user.password_hash:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This account signs in with Google or Discord, so there's no password to change."
        )

    if not verify_password(body.current_password, current_user.password_hash):
        # 400, not 401: authFetch answers a 401 by refreshing and sending it again.
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect"
        )

    if body.current_password == body.new_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password must be different from current password"
        )

    current_user.password_hash = hash_password(body.new_password)
    await db.commit()

    # Revoke all sessions and clear cookie — user must log in again
    await revoke_all_refresh_tokens(current_user.id)
    clear_refresh_cookie(response)

    logger.info(f"{CYAN}User {current_user.id} changed their password{RESET}")


# Password reset

import uuid


async def _release_reset_cooldown(key: str) -> None:
    """Reopen an address's forgot-password window after a request that sent nothing.

    Best effort: a failure here must not change the response.
    """
    try:
        await redis_client.delete(key)
    except RedisError as e:
        logger.warning(f"{YELLOW}Could not release a password reset cooldown: {exc_text(e)}{RESET}")


# Minute limit first: slowapi stops at the first limit that fails, so a burst the
# minute limit refuses never spends the day's budget.
@router.post("/forgot-password", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("3/minute;30/day")
async def forgot_password(
    request: Request,
    body: ForgotPasswordRequest,
    db: AsyncSession = Depends(get_db),
):
    """
    Send a password reset email if the account has a password.

    204 with an empty body for a password account, an unknown address and a
    deactivated account alike, so those three cannot be told apart. The one
    exception is a provider-only account, which is told so: see below. An address
    gets one email per RESET_COOLDOWN_SECONDS; a request inside that window gets
    the same 204 and sends nothing.
    """
    result = await db.execute(select(User).where(User.email == body.email, User.is_active == True))
    user = result.scalar_one_or_none()

    if user and user.password_hash:
        # One email per address per window, atomic across both workers. A request
        # inside the window sends nothing and gets the same 204; the link this same
        # account was sent stays valid (RESET_TOKEN_TTL is longer).
        cooldown_key = reset_cooldown_key(user.email)
        if not await redis_client.set(cooldown_key, "cooldown", nx=True, ex=RESET_COOLDOWN_SECONDS):
            request.state.reject_reason = f"reset-cooldown:{user.id}"
            return
        token = str(uuid.uuid4())
        try:
            await redis_client.setex(f"password_reset:{token}", RESET_TOKEN_TTL, str(user.id))
        except RedisError:
            await _release_reset_cooldown(cooldown_key)
            raise  # still a 503: password reset fails closed, as before
        try:
            await _send_reset_email(user.email, token)
            logger.info(f"{CYAN}Password reset email sent to user {user.id}{RESET}")
        except Exception as e:
            # Not the error's text: Resend's message describes what it was sent and can
            # quote the address. Its status and type say enough to act on.
            kind = sanitize_log_field(f"{getattr(e, 'code', '-')} {getattr(e, 'error_type', '-')}", 40)
            logger.error(f"{RED}Failed to send reset email to user {user.id}: {type(e).__name__} {kind}{RESET}")
            # Don't expose email errors to the client
            await _release_reset_cooldown(cooldown_key)  # nothing went out; let a retry send
    elif user:
        # A provider-only account has no password, and never gets one: one account,
        # one way in, which is also why no reset token is minted here. "Check your
        # email" would leave this person waiting for a message that never comes, so
        # the page is told the truth instead. It does reveal that the address has an
        # account; register's "Email already registered" already tells anyone that.
        return JSONResponse({"status": "no_password"})


@router.post("/reset-password", status_code=status.HTTP_204_NO_CONTENT)
@limiter.limit("10/minute")
async def reset_password(
    request: Request,
    response: Response,
    body: ResetPasswordRequest,
    db: AsyncSession = Depends(get_db),
):
    """Reset password using the token from the email link."""
    redis_key = f"password_reset:{body.token}"
    user_id_str = await redis_client.get(redis_key)

    if not user_id_str:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Reset token is invalid or has expired"
        )

    result = await db.execute(select(User).where(User.id == int(user_id_str), User.is_active == True))
    user = result.scalar_one_or_none()

    if not user:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Reset token is invalid or has expired"
        )

    # Delete token immediately — one use only
    await redis_client.delete(redis_key)

    user.password_hash = hash_password(body.new_password)
    await db.commit()

    # Revoke all sessions — force re-login everywhere
    await revoke_all_refresh_tokens(user.id)
    clear_refresh_cookie(response)

    logger.info(f"{CYAN}User {user.id} successfully reset their password{RESET}")


# OAuth

GOOGLE_CLIENT_ID = settings.GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET = settings.GOOGLE_CLIENT_SECRET
GOOGLE_REDIRECT_URI = settings.GOOGLE_REDIRECT_URI

DISCORD_CLIENT_ID = settings.DISCORD_CLIENT_ID
DISCORD_CLIENT_SECRET = settings.DISCORD_CLIENT_SECRET
DISCORD_REDIRECT_URI = settings.DISCORD_REDIRECT_URI

FRONTEND_URL = settings.FRONTEND_URL


def _refuse_if_deactivated(request: Request, user: User) -> None:
    # Password login and /refresh already ignore a deactivated account. This path did
    # not, so a deactivated user was handed tokens that failed everywhere, and in the
    # link step gained a new provider link on the way. They have just proven who they
    # are, so unlike password login this can say what is wrong.
    if not user.is_active:
        request.state.reject_reason = "oauth-account-inactive"
        raise HTTPException(status_code=400, detail="This account has been deactivated.")


async def _get_or_create_oauth_user(
    request: Request,
    db: AsyncSession,
    provider: str,
    provider_user_id: str,
    email: str,
    email_verified: object,
    username: str | None,
    avatar_url: str | None,
) -> User:
    """_resolve_oauth_user, retried once if another sign-in wins a race.

    Two first sign-ins with one Google or Discord account, a provider sign-in and a
    sign-up for one address, or two new accounts given one username can all pass the
    lookups before either writes. The loser's write then hits a unique key. The
    winner's row is there by then, so one more pass finds it, links to it, or picks
    the next free username. A second collision stays a 500.
    """
    args = (request, db, provider, provider_user_id, email, email_verified, username, avatar_url)
    try:
        return await _resolve_oauth_user(*args)
    except IntegrityError:
        await db.rollback()
        return await _resolve_oauth_user(*args)


async def _resolve_oauth_user(
    request: Request,
    db: AsyncSession,
    provider: str,
    provider_user_id: str,
    email: str,
    email_verified: object,
    username: str | None,
    avatar_url: str | None,
) -> User:
    """
    Find existing OAuth account → return its user.
    No OAuth account but email exists → link the provider to that account.
    Neither → create new user + OAuth account.
    The last two only run for an email the provider has verified, and the link
    is refused when the existing account has a password.

    email_verified is whatever the provider's JSON held, judged here rather than
    coerced by the caller.
    """
    # 1. Existing OAuth account
    result = await db.execute(
        select(OAuthAccount).where(
            OAuthAccount.provider == provider,
            OAuthAccount.provider_user_id == provider_user_id,
        )
    )
    oauth_account = result.scalar_one_or_none()
    if oauth_account:
        result = await db.execute(select(User).where(User.id == oauth_account.user_id))
        user = result.scalar_one()
        _refuse_if_deactivated(request, user)
        return user

    # From here on the email is the only thing tying this login to a user row, so
    # it has to be one the provider vouches for. Unverified, anyone can put a
    # victim's address on a provider account: the link below would hand them the
    # victim's account, and the create further down would let them squat the
    # address, so the victim's own later login links into an account the attacker
    # also holds. Returning users never get here: they are matched on the
    # provider's stable id above, and a flag that lapsed later must not lock them out.
    #
    # `is not True`, not falsiness: this is parsed JSON, and the string "false" is
    # truthy. A missing flag is None, which fails closed.
    if email_verified is not True:
        request.state.reject_reason = "oauth-email-unverified"
        raise HTTPException(
            status_code=400,
            detail=(
                f"Your {provider.title()} account's email address isn't verified. "
                f"Verify it with {provider.title()}, then try again."
            ),
        )

    # 2. Email already registered: link the provider, unless the account has a password
    result = await db.execute(select(User).where(User.email == email))
    user = result.scalar_one_or_none()
    if user:
        # First, or a deactivated password account would be told below to sign in with
        # a password that will not work.
        _refuse_if_deactivated(request, user)
        # A password means the account came from registration, and registration never
        # proves the address. Linking would join the proven owner of this mailbox,
        # silently, into an account someone else may hold the password to. Refuse
        # instead: whoever registered signs in with the password, and the mailbox
        # owner can always claim the account through Forgot password. An account with
        # no password can only have been made by a provider login, so provider to
        # provider linking is unaffected.
        if user.password_hash is not None:
            request.state.reject_reason = "oauth-email-has-password"
            raise HTTPException(status_code=400, detail="This email is registered with a password.")
        db.add(OAuthAccount(user_id=user.id, provider=provider, provider_user_id=provider_user_id))
        await db.commit()
        return user

    # 3. Brand new user
    # The provider's name is whatever the person typed there, so it goes through the
    # same rule as a name typed here. Unchecked, a display name ending in a zero-width
    # space is a different string from an existing username, passes the uniqueness
    # check below, and renders exactly like it in a comment thread.
    base_username = username_from_provider(username)
    final_username = base_username
    suffix = 1
    while True:
        # Case-insensitive here, and only here: the site is choosing this name, so it
        # costs the user nothing to keep it from landing as "Kyoriku" beside an
        # existing "kyoriku". Lowered on both sides by the database so the comparison
        # does not depend on Python and Postgres agreeing about non-ASCII case.
        # .first(), because two existing rows may already differ only by case.
        result = await db.execute(
            select(User).where(func.lower(User.username) == func.lower(final_username))
        )
        if not result.scalars().first():
            break
        final_username = f"{base_username}{suffix}"
        suffix += 1

    user = User(email=email, username=final_username, avatar_url=avatar_url)
    db.add(user)
    await db.flush()
    db.add(OAuthAccount(user_id=user.id, provider=provider, provider_user_id=provider_user_id))
    await db.commit()
    await db.refresh(user)
    logger.info(f"{CYAN}New OAuth user created: user {user.id} via {provider}{RESET}")
    return user


async def _oauth_authorize_redirect(provider: str, authorize_url: str, params: str) -> RedirectResponse:
    """Shared by both login routes: mint the state, add it to the provider URL,
    and pin it to this browser."""
    state = await issue_oauth_state(provider)
    # token_urlsafe output is already URL-safe, so it is appended as is, after
    # exactly what the login route built.
    redirect = RedirectResponse(f"{authorize_url}?{params}&state={state}")
    set_oauth_state_cookie(redirect, state)
    return redirect


async def _require_oauth_state(request: Request, provider: str, state: str | None, error: str | None) -> None:
    """Shared by both callbacks, and the first thing each one does: nothing else
    about the request is trusted, and the provider is never contacted, until the
    state verifies."""
    reason = await consume_oauth_state(request, provider, state)
    if reason is None and error:
        # The user cancelled at the provider, or it refused. Only presence is
        # tested: `error` and `error_description` are request-controlled, so their
        # values go nowhere, not the log and not the response.
        reason = "oauth-provider-error"
    if reason is None:
        return
    request.state.reject_reason = reason
    raise HTTPException(
        status_code=400,
        detail=f"We couldn't complete {provider.title()} sign-in. Please try again.",
        headers=None if reason in COOKIE_UNTOUCHED_REASONS else clear_oauth_state_cookie_headers(),
    )


# What the login page is told about a refused callback. Deliberately coarser than
# the access-log reason: the state guard was built to say nothing about which check
# failed, and the URL is visible to the user. The client maps these codes to fixed
# sentences and never renders the parameter itself.
_PUBLIC_OAUTH_ERRORS = {
    "oauth-email-has-password": "has-password",
    "oauth-email-unverified": "email-unverified",
    "oauth-email-missing": "email-missing",
    "oauth-provider-error": "cancelled",
    "oauth-account-inactive": "deactivated",
}


def _public_oauth_error(reason: str | None) -> str:
    if reason in _PUBLIC_OAUTH_ERRORS:
        return _PUBLIC_OAUTH_ERRORS[reason]
    if reason and reason.startswith("oauth-state-"):
        return "expired"
    return "failed"


def _refusals_redirect_to_login(provider: str):
    """A refused callback is a browser navigation, so a JSON body strands the user
    on a blank page with no way back. Send them to the login page with a code it
    knows how to explain."""
    def decorate(callback):
        @functools.wraps(callback)
        async def wrapper(*args, **kwargs):
            try:
                return await callback(*args, **kwargs)
            except HTTPException as exc:
                # 5xx is our fault or our config (the 501), not a refusal: leave it
                # loud, and leave it to error_handler.
                if exc.status_code >= 500:
                    raise
                reason = getattr(kwargs["request"].state, "reject_reason", None)
                # Only a fixed code and a fixed provider name go into the URL.
                # Nothing from the request is ever echoed there.
                url = f"{FRONTEND_URL}/login?oauth_error={_public_oauth_error(reason)}&provider={provider}"
                # 303, not the success path's 307, so a refusal stays distinguishable
                # on the access line. exc.headers carries the state-cookie clear
                # where the guard set one.
                return RedirectResponse(url, status_code=303, headers=exc.headers)
        return wrapper
    return decorate


# Google

@router.get("/google")
@limiter.limit("20/minute")
async def google_login(request: Request):
    """Redirect user to Google's OAuth consent screen."""
    if not GOOGLE_CLIENT_ID:
        raise HTTPException(status_code=501, detail="Google OAuth not configured")
    # No access_type, so Google's default, online: no refresh token. The callback
    # uses the access token once, to read the profile.
    params = (
        f"client_id={GOOGLE_CLIENT_ID}"
        f"&redirect_uri={GOOGLE_REDIRECT_URI}"
        f"&response_type=code"
        f"&scope=openid%20email%20profile"
    )
    return await _oauth_authorize_redirect("google", "https://accounts.google.com/o/oauth2/v2/auth", params)


@router.get("/google/callback")
@limiter.limit("20/minute")
@_refusals_redirect_to_login("google")
async def google_callback(
    request: Request,
    response: Response,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    db: AsyncSession = Depends(get_db),
):
    await _require_oauth_state(request, "google", state, error)

    if not code:
        request.state.reject_reason = "oauth-code-missing"
        raise HTTPException(status_code=400, detail="Bad request")
    
    if not GOOGLE_CLIENT_ID:
        raise HTTPException(status_code=501, detail="Google OAuth not configured")

    # No pooled DB connection is held here — the first db.execute() happens after
    # this block exits — but that is incidental, so keep the calls bounded: any
    # DB read moved above this line would turn it into a pool-exhaustion risk.
    async with httpx.AsyncClient(timeout=10) as client:
        # Exchange code for tokens
        token_resp = await client.post(
            "https://oauth2.googleapis.com/token",
            data={
                "code": code,
                "client_id": GOOGLE_CLIENT_ID,
                "client_secret": GOOGLE_CLIENT_SECRET,
                "redirect_uri": GOOGLE_REDIRECT_URI,
                "grant_type": "authorization_code",
            },
        )
        if token_resp.status_code != 200:
            request.state.reject_reason = "oauth-exchange-failed"
            raise HTTPException(status_code=400, detail="We couldn't complete Google sign-in. Please try again.")

        google_token = token_resp.json().get("access_token")

        # Fetch user info
        userinfo_resp = await client.get(
            "https://www.googleapis.com/oauth2/v2/userinfo",
            headers={"Authorization": f"Bearer {google_token}"},
        )
        if userinfo_resp.status_code != 200:
            request.state.reject_reason = "oauth-userinfo-failed"
            raise HTTPException(status_code=400, detail="We couldn't complete Google sign-in. Please try again.")

        info = userinfo_resp.json()

    provider_user_id = info["id"]
    email = info["email"]
    # Raw on purpose. The create step cleans it, and only when it creates: a
    # returning user is never renamed. No fallback to the email, which would publish
    # part of the address as a public username.
    username = info.get("name")
    avatar_url = info.get("picture")

    # The v2 userinfo endpoint spells it verified_email. email_verified is the
    # OIDC claim name and is not what this endpoint returns.
    user = await _get_or_create_oauth_user(
        request, db, "google", provider_user_id, email, info.get("verified_email"), username, avatar_url,
    )

    # Issue tokens then redirect to frontend with access token in query param
    # (Frontend reads it once on mount, stores in memory, then removes from URL)
    access_token = create_access_token(user.id, user.role)
    refresh_cookie = await _mint_refresh_session(user)

    redirect = RedirectResponse(url=f"{FRONTEND_URL}/oauth/callback?token={access_token}")
    set_refresh_cookie(redirect, refresh_cookie)
    clear_oauth_state_cookie(redirect)
    return redirect


# Discord

@router.get("/discord")
@limiter.limit("20/minute")
async def discord_login(request: Request):
    """Redirect user to Discord's OAuth consent screen."""
    if not DISCORD_CLIENT_ID:
        raise HTTPException(status_code=501, detail="Discord OAuth not configured")
    params = (
        f"client_id={DISCORD_CLIENT_ID}"
        f"&redirect_uri={DISCORD_REDIRECT_URI}"
        f"&response_type=code"
        f"&scope=identify%20email"
    )
    return await _oauth_authorize_redirect("discord", "https://discord.com/api/oauth2/authorize", params)


@router.get("/discord/callback")
@limiter.limit("20/minute")
@_refusals_redirect_to_login("discord")
async def discord_callback(
    request: Request,
    response: Response,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    db: AsyncSession = Depends(get_db),
):
    await _require_oauth_state(request, "discord", state, error)

    if not code:
        request.state.reject_reason = "oauth-code-missing"
        raise HTTPException(status_code=400, detail="Bad request")

    if not DISCORD_CLIENT_ID:
        raise HTTPException(status_code=501, detail="Discord OAuth not configured")

    # No pooled DB connection is held here — the first db.execute() happens after
    # this block exits — but that is incidental, so keep the calls bounded: any
    # DB read moved above this line would turn it into a pool-exhaustion risk.
    async with httpx.AsyncClient(timeout=10) as client:
        # Exchange code for tokens
        token_resp = await client.post(
            "https://discord.com/api/oauth2/token",
            data={
                "code": code,
                "client_id": DISCORD_CLIENT_ID,
                "client_secret": DISCORD_CLIENT_SECRET,
                "redirect_uri": DISCORD_REDIRECT_URI,
                "grant_type": "authorization_code",
            },
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        if token_resp.status_code != 200:
            request.state.reject_reason = "oauth-exchange-failed"
            raise HTTPException(status_code=400, detail="We couldn't complete Discord sign-in. Please try again.")

        discord_token = token_resp.json().get("access_token")

        # Fetch user info
        userinfo_resp = await client.get(
            "https://discord.com/api/users/@me",
            headers={"Authorization": f"Bearer {discord_token}"},
        )
        if userinfo_resp.status_code != 200:
            request.state.reject_reason = "oauth-userinfo-failed"
            raise HTTPException(status_code=400, detail="We couldn't complete Discord sign-in. Please try again.")

        info = userinfo_resp.json()

    provider_user_id = info["id"]
    email = info.get("email")
    if not email:
        request.state.reject_reason = "oauth-email-missing"
        raise HTTPException(status_code=400, detail="Discord account must have a verified email")

    username = info.get("username")
    avatar_hash = info.get("avatar")
    avatar_url = f"https://cdn.discordapp.com/avatars/{provider_user_id}/{avatar_hash}.png" if avatar_hash else None

    user = await _get_or_create_oauth_user(
        request, db, "discord", provider_user_id, email, info.get("verified"), username, avatar_url,
    )

    access_token = create_access_token(user.id, user.role)
    refresh_cookie = await _mint_refresh_session(user)

    redirect = RedirectResponse(url=f"{FRONTEND_URL}/oauth/callback?token={access_token}")
    set_refresh_cookie(redirect, refresh_cookie)
    clear_oauth_state_cookie(redirect)
    return redirect