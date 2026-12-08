from __future__ import annotations

from pathlib import Path
from datetime import date, datetime
import re
import json
from urllib.parse import urlencode, urlparse
from uuid import UUID, uuid4
from pydantic import BaseModel, ConfigDict
from typing import Literal

from authlib.integrations.starlette_client import (
    OAuth,
    OAuthError,
)
from fastapi import (
    Depends,
    FastAPI,
    HTTPException,
    Path as FastAPIPath,
    Query as FastAPIQuery,
    Request,
)
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    RedirectResponse,
)
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import (
    SessionMiddleware,
)
from starlette.concurrency import run_in_threadpool

from .administration import get_administration_overview, get_administration_presence, get_administration_leaderboard, get_administration_queue_events
from .administration_sources import get_administration_source_evidence
from .administration_terminal import get_administration_terminal_incidents
from .administration_terminal_actions import (
    get_administration_terminal_cases, get_administration_terminal_case_review,
    send_administration_terminal_case_action, AdministrationCaseConflict,
    AdministrationCaseNotFound,
)
from .power_platform_routes import create_power_platform_router
from .power_platform_vault import VerifiedPrincipal
from .power_platform_sso import bootstrap_owner_connection
from .auth import (
    CurrentUser,
    get_current_user,
    resolve_entra_user,
    can_view_administration,
    require_administration_owner,
    suppress_unchanged_passive_cookie,
)
from .config import get_settings
from . import accounting_auth, accounting_api
from .accounting_routes import contracts_allowed, router as accounting_router
from .project_setup_reviewers import can_review_project_setup, can_edit_project_setup, require_project_setup_reviewer
from .cognito_general import general_request
from .data_api import (
    DataAPIConfigurationError,
    DataAPIEdgeRejected,
    DataAPIInvalidResponse,
    DataAPIProjectSetupDisabled,
    DataAPIProjectSetupServiceUnavailable,
    DataAPIProjectSetupOpsDiscoveryDisabled,
    DataAPIRequestRejected,
    DataAPISharedRefreshRateLimited,
    DataAPIResourceNotFound,
    DataAPIServiceAuthRejected,
    DataAPISQLCapacityUnavailable,
    DataAPISQLUnavailable,
    DataAPIUnavailable,
    check_data_api_ready,
    get_active_bid_dashboard,
    get_active_bid_detail,
    create_active_bid,
    get_active_bid_monthly,
    get_active_bid_projected_billings,
    get_active_bids,
    get_bid_log_outcome_bids,
    get_bid_log_outcome_detail,
    get_active_project_detail,
    get_active_project_metrics,
    save_active_project_metrics,
    get_project_setup_draft,
    get_project_setup_readiness,
    get_ops_project_setup_summary,
    get_active_project_cognito_detail,
    get_active_project_resource_schedule,
    assign_active_project_staffing,
    unassign_active_project_staffing,
    create_active_project_resource_schedule,
    update_active_project_resource_schedule,
    cancel_active_project_resource_schedule,
    get_bid_log_general_contractors,
    get_bid_log_pm_badges,
    create_bid_log_delegated_session,
    delete_bid_log_delegated_session,
    save_active_bid_projected_billing_settings,
    transition_active_bid_lifecycle,
    enqueue_active_bid_award,
    get_active_bid_award_status,
    update_active_bid,
    merge_active_bids,
    update_bid_log_outcome,
    update_active_project,
    get_current_project_monthly,
    get_current_projected_billings,
    get_current_projects_monthly_bulk,
    get_current_projects_primary_projection,
    get_current_project_originating_bid,
    get_completed_project_originating_bid,
    get_completed_project_bid_candidates,
    link_completed_project_originating_bid,
    get_originating_bid_attention,
    get_current_project_change_orders,
    get_current_project_bid_candidates,
    link_current_project_originating_bid,
    get_completed_project_monthly,
    get_completed_projects_monthly_bulk,
    get_completed_projects,
    end_bid_log_usage_session,
    record_bid_log_usage_heartbeat,
    get_project_close_accountability,
    get_pm_forecast_policy,
    update_pm_forecast_policy,
    get_current_project_pm_forecast_policy,
    update_current_project_pm_forecast_policy,
    get_pm_forecast_attention,
    get_pm_forecast_portfolio_balance,
    get_pm_forecast_schedule_review,
    get_shared_dashboard_cache_status,
    refresh_shared_dashboard_cache,
    get_pm_forecast_schedule_review_attention,
    get_current_project_pm_forecast,
    get_current_project_pm_forecast_history,
    get_current_project_pm_forecast_version,
    save_current_project_pm_forecast,
    save_current_project_pm_forecast_admin_correction,
)


settings = get_settings()

SESSION_COOKIE_NAME = "riggs_bid_log_session"

app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
)


app.add_middleware(
    SessionMiddleware,
    secret_key=(
        settings.session_secret
        or
        "development-only-riggs-bid-log-session-placeholder"
    ),
    session_cookie=SESSION_COOKIE_NAME,
    max_age=settings.session_max_age_seconds,
    same_site="lax",
    https_only=settings.session_cookie_secure,
)


oauth = OAuth()

oauth.register(
    name="entra",
    client_id=settings.entra_client_id,
    client_secret=settings.entra_client_secret,
    server_metadata_url=settings.entra_metadata_url,
    client_kwargs={
        "scope":
            settings.entra_oauth_scope,
        "code_challenge_method":
            "S256",
    },
)


# Different OAuth resource/audience from the regular Riggs Data API token.
# Monitoring is disabled by default, requiring separately approved delegated
# API permissions and secure cross-instance credential storage.
oauth.register(
    name="power_platform",
    client_id=settings.entra_client_id,
    client_secret=settings.entra_client_secret,
    server_metadata_url=settings.entra_metadata_url,
    client_kwargs={
        "scope": (
            "openid profile email "
            + ("offline_access " if settings.power_platform_refresh_enabled else "")
            + "https://api.powerplatform.com/EnvironmentManagement.Environments.Read "
            "https://api.powerplatform.com/PowerAutomate.Flows.Read "
            "https://api.powerplatform.com/ResourceQuery.Resources.Read"
        ),
        "code_challenge_method": "S256",
    },
)
app.include_router(create_power_platform_router(oauth=oauth, settings=settings))
app.include_router(accounting_router)


_AUTH_ERROR_CODES = {
    "microsoft_sign_in_failed",
    "microsoft_identity_missing",
    "microsoft_data_api_token_missing",
    "delegated_identity_rejected",
    "bid_log_delegated_identity_mismatch",
    "delegated_auth_unavailable",
    "delegated_auth_configuration_unavailable",
    "bid_log_user_not_authorized",
    "bid_log_identity_conflict",
    "portal_identity_conflict",
    "accounting_user_not_authorized",
    "accounting_identity_conflict",
    "data_api_cloudflare_access_rejected",
    "data_api_bid_log_service_auth_rejected",
    "sql_capacity_unavailable",
    "sql_unavailable",
    "data_api_unavailable",
    "data_api_not_configured",
    "invalid_data_api_response",
    "entra_not_configured",
}


def _auth_error_redirect(
    detail: str,
) -> RedirectResponse:
    safe_detail = (
        detail
        if detail in _AUTH_ERROR_CODES
        else "data_api_unavailable"
    )

    return RedirectResponse(
        url=f"/?auth_error={safe_detail}",
        status_code=303,
    )


def _clear_bid_log_auth_session(
    request: Request,
) -> tuple[str, int | None]:
    delegated_session_id = str(
        request.session.get(
            "delegated_session_id"
        )
        or ""
    ).strip()

    raw_actor_eid = request.session.get(
        "delegated_actor_eid"
    )

    try:
        actor_eid = int(
            raw_actor_eid
        )
    except (TypeError, ValueError):
        actor_eid = None

    request.session.clear()

    return (
        delegated_session_id,
        actor_eid,
    )


def _delete_delegated_session_best_effort(
    delegated_session_id: str,
    actor_eid: int | None,
) -> None:
    if (
        not delegated_session_id
        or actor_eid is None
    ):
        return

    try:
        delete_bid_log_delegated_session(
            delegated_session_id=
                delegated_session_id,
            actor_eid=actor_eid,
            request_id=str(uuid4()),
        )
    except Exception:
        # A bridge restart clears the process-local delegated
        # vault. Stale remote state must never prevent local
        # Bid Log sign-out.
        pass


def _expire_session_cookie(
    response,
) -> None:
    response.delete_cookie(
        SESSION_COOKIE_NAME,
        path="/",
        secure=settings.session_cookie_secure,
        httponly=True,
        samesite="lax",
    )


async def _entra_end_session_url() -> str | None:
    if settings.auth_mode != "entra":
        return None

    post_logout_redirect_uri = (
        settings
        .entra_post_logout_redirect_uri
        .strip()
    )

    if not post_logout_redirect_uri:
        return None

    try:
        metadata = await (
            oauth.entra.load_server_metadata()
        )
    except Exception:
        return None

    end_session_endpoint = str(
        metadata.get(
            "end_session_endpoint"
        )
        or ""
    ).strip()

    parsed_endpoint = urlparse(
        end_session_endpoint
    )

    if (
        parsed_endpoint.scheme != "https"
        or parsed_endpoint.netloc.lower()
        != "login.microsoftonline.com"
    ):
        return None

    return (
        end_session_endpoint
        + "?"
        + urlencode(
            {
                "post_logout_redirect_uri":
                    post_logout_redirect_uri,
            }
        )
    )


@app.middleware("http")
async def security_headers(
    request: Request,
    call_next,
):
    response = await call_next(
        request
    )
    suppress_unchanged_passive_cookie(request, response, SESSION_COOKIE_NAME)

    response.headers[
        "X-Content-Type-Options"
    ] = "nosniff"

    response.headers[
        "X-Frame-Options"
    ] = "DENY"

    response.headers[
        "Referrer-Policy"
    ] = "same-origin"

    response.headers[
        "Permissions-Policy"
    ] = (
        "camera=(), microphone=(), "
        "geolocation=()"
    )

    response.headers[
        "Content-Security-Policy"
    ] = (
        "default-src 'self'; "
        "script-src 'self'; "
        "style-src 'self'; "
        "img-src 'self' data:; "
        "connect-src 'self'; "
        "font-src 'self'; "
        "frame-ancestors 'none'; "
        "base-uri 'self'; "
        "form-action 'self'"
    )

    request_path = request.url.path

    if request_path.startswith(
        "/api/"
    ):
        response.headers[
            "Cache-Control"
        ] = (
            "no-store, private, "
            "max-age=0"
        )

        response.headers[
            "Pragma"
        ] = "no-cache"

        response.headers[
            "Expires"
        ] = "0"

    elif request_path.startswith(
        "/assets/"
    ):
        response.headers[
            "Cache-Control"
        ] = (
            "public, max-age=31536000, "
            "immutable"
        )

    if settings.is_production_runtime:
        response.headers[
            "Strict-Transport-Security"
        ] = (
            "max-age=31536000; "
            "includeSubDomains"
        )

    return response


def _safe_return_path(
    value: str | None,
) -> str:

    if (
        value
        and value.startswith("/")
        and not value.startswith("//")
    ):
        return value

    return "/"


def _raise_projected_billings_error(
    exc: Exception,
) -> None:

    if isinstance(
        exc,
        DataAPIEdgeRejected,
    ):
        raise HTTPException(
            status_code=503,
            detail=(
                "data_api_cloudflare_access_rejected"
            ),
        ) from exc

    if isinstance(
        exc,
        DataAPIServiceAuthRejected,
    ):
        raise HTTPException(
            status_code=503,
            detail=(
                "data_api_bid_log_service_auth_rejected"
            ),
        ) from exc

    if isinstance(
        exc,
        DataAPISQLCapacityUnavailable,
    ):
        raise HTTPException(
            status_code=503,
            detail="sql_capacity_unavailable",
        ) from exc

    if isinstance(
        exc,
        DataAPISQLUnavailable,
    ):
        raise HTTPException(
            status_code=503,
            detail="sql_unavailable",
        ) from exc

    if isinstance(
        exc,
        DataAPIConfigurationError,
    ):
        raise HTTPException(
            status_code=503,
            detail="data_api_not_configured",
        ) from exc

    if isinstance(
        exc,
        DataAPIResourceNotFound,
    ):
        raise HTTPException(
            status_code=404,
            detail="projected_billing_resource_not_found",
        ) from exc

    if isinstance(
        exc,
        DataAPIInvalidResponse,
    ):
        raise HTTPException(
            status_code=502,
            detail="invalid_data_api_response",
        ) from exc

    if isinstance(
        exc,
        DataAPIUnavailable,
    ):
        raise HTTPException(
            status_code=503,
            detail="data_api_unavailable",
        ) from exc

    raise exc


def _raise_active_bid_proxy_error(
    exc: Exception,
) -> None:
    if isinstance(exc, DataAPIRequestRejected):
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.detail,
        ) from exc

    if isinstance(exc, DataAPIEdgeRejected):
        raise HTTPException(
            status_code=503,
            detail="data_api_cloudflare_access_rejected",
        ) from exc

    if isinstance(exc, DataAPIServiceAuthRejected):
        raise HTTPException(
            status_code=503,
            detail="data_api_bid_log_service_auth_rejected",
        ) from exc

    if isinstance(exc, DataAPISQLCapacityUnavailable):
        raise HTTPException(
            status_code=503,
            detail="sql_capacity_unavailable",
        ) from exc

    if isinstance(exc, DataAPISQLUnavailable):
        raise HTTPException(
            status_code=503,
            detail="sql_unavailable",
        ) from exc

    if isinstance(exc, DataAPIConfigurationError):
        raise HTTPException(
            status_code=503,
            detail="data_api_not_configured",
        ) from exc

    if isinstance(exc, DataAPIResourceNotFound):
        raise HTTPException(
            status_code=404,
            detail="active_bid_log_bid_not_found",
        ) from exc

    if isinstance(exc, DataAPIInvalidResponse):
        raise HTTPException(
            status_code=502,
            detail="invalid_data_api_response",
        ) from exc

    if isinstance(exc, DataAPIUnavailable):
        raise HTTPException(
            status_code=503,
            detail="data_api_unavailable",
        ) from exc

    raise exc



def _raise_active_project_proxy_error(
    exc: Exception,
) -> None:
    if isinstance(exc, DataAPIRequestRejected):
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.detail,
        ) from exc

    if isinstance(exc, DataAPIEdgeRejected):
        raise HTTPException(
            status_code=503,
            detail="data_api_cloudflare_access_rejected",
        ) from exc

    if isinstance(exc, DataAPIServiceAuthRejected):
        raise HTTPException(
            status_code=503,
            detail="data_api_bid_log_service_auth_rejected",
        ) from exc

    if isinstance(exc, DataAPISQLCapacityUnavailable):
        raise HTTPException(
            status_code=503,
            detail="sql_capacity_unavailable",
        ) from exc

    if isinstance(exc, DataAPISQLUnavailable):
        raise HTTPException(
            status_code=503,
            detail="sql_unavailable",
        ) from exc

    if isinstance(exc, DataAPIConfigurationError):
        raise HTTPException(
            status_code=503,
            detail="data_api_not_configured",
        ) from exc

    if isinstance(exc, DataAPIResourceNotFound):
        raise HTTPException(
            status_code=404,
            detail="active_project_not_found",
        ) from exc

    if isinstance(exc, DataAPIInvalidResponse):
        raise HTTPException(
            status_code=502,
            detail="invalid_data_api_response",
        ) from exc

    if isinstance(exc, DataAPIUnavailable):
        raise HTTPException(
            status_code=503,
            detail="data_api_unavailable",
        ) from exc

    raise exc

def _normalized_app_role(
    current_user: CurrentUser,
) -> str:
    return (
        str(current_user.app_role or "")
        .strip()
        .upper()
    )


def _normalized_employee_trade(
    current_user: CurrentUser,
) -> str:
    return (
        str(current_user.employee_trade or "")
        .strip()
        .upper()
    )


def _workspace_profile(
    current_user: CurrentUser,
) -> str:
    role = _normalized_app_role(
        current_user
    )

    if role in {"ADMIN", "MANAGEMENT_ADMIN"}:
        return "ADMIN"

    if role == "VIEWER":
        return "VIEWER"

    if role == "OPERATIONS":
        if (
            _normalized_employee_trade(
                current_user
            )
            == "PM"
        ):
            return "PM"

        return "BID_LOG_ONLY"

    return "NONE"


def _workspace_capabilities(
    current_user: CurrentUser,
) -> dict[str, bool]:
    profile = _workspace_profile(
        current_user
    )

    return {
        "canViewProjectedBillings": (
            bool(
                current_user.can_edit_billing
            )
            or profile
            in {
                "ADMIN",
                "PM",
                "VIEWER",
            }
        ),

        "canViewBidLog":
            profile
            in {
                "ADMIN",
                "PM",
                "BID_LOG_ONLY",
                "VIEWER",
            },

        "canViewProjects":
            _normalized_app_role(current_user) == "OPERATIONS"
            or profile
            in {
                "ADMIN",
                "VIEWER",
            },

        "canViewCompletedBillings":
            profile
            in {
                "ADMIN",
                "VIEWER",
            },
    }


def _can_edit_bid_log(
    current_user: CurrentUser,
) -> bool:
    return (
        _normalized_app_role(
            current_user
        )
        in {
            "ADMIN",
            "MANAGEMENT_ADMIN",
            "OPERATIONS",
        }
    )


def _can_edit_current_project_projection(
    current_user: CurrentUser,
) -> bool:
    return (
        _workspace_profile(
            current_user
        )
        in {
            "ADMIN",
            "PM",
        }
    )


def _require_bid_log_editor(
    current_user: CurrentUser,
) -> None:
    if not _can_edit_bid_log(
        current_user
    ):
        raise HTTPException(
            status_code=403,
            detail="bid_log_user_not_authorized",
        )


def _require_projected_workspace_access(
    current_user: CurrentUser,
) -> None:
    if not _workspace_capabilities(
        current_user
    )["canViewProjectedBillings"]:
        raise HTTPException(
            status_code=403,
            detail=(
                "projected_billings_user_not_authorized"
            ),
        )


def _require_bid_log_workspace_access(
    current_user: CurrentUser,
) -> None:
    if not _workspace_capabilities(
        current_user
    )["canViewBidLog"]:
        raise HTTPException(
            status_code=403,
            detail="bid_log_user_not_authorized",
        )


def _require_projects_workspace_access(
    current_user: CurrentUser,
) -> None:
    if not _workspace_capabilities(
        current_user
    )["canViewProjects"]:
        raise HTTPException(
            status_code=403,
            detail="projects_user_not_authorized",
        )


def _require_completed_workspace_access(
    current_user: CurrentUser,
) -> None:
    if not _workspace_capabilities(
        current_user
    )["canViewCompletedBillings"]:
        raise HTTPException(
            status_code=403,
            detail=(
                "completed_billings_user_not_authorized"
            ),
        )


def _require_project_editor(
    current_user: CurrentUser,
) -> None:
    if (
        _normalized_app_role(
            current_user
        )
        != "ADMIN"
    ):
        raise HTTPException(
            status_code=403,
            detail="bid_log_admin_required",
        )


def _require_current_project_projection_editor(
    current_user: CurrentUser,
) -> None:
    if not current_user.can_edit_billing:
        raise HTTPException(
            status_code=403,
            detail=(
                "bid_log_pm_forecast_user_not_authorized"
            ),
        )


def _role_scoped_bid_log_payload(
    payload,
    current_user: CurrentUser,
):
    # Bid estimate Margin is editable business data for ADMIN and OPERATIONS.
    # This is intentionally separate from historical/projected margin analytics,
    # which remain ADMIN-only through _role_scoped_financial_payload.
    if _can_edit_bid_log(current_user):
        return payload

    return _redact_margin_fields(payload)


def _bid_log_delegated_session_for_write(
    request: Request,
    current_user: CurrentUser,
) -> str | None:
    """
    Return the opaque Data API delegated-session identifier
    established during Microsoft login.

    Local AUTH_MODE=dev has no real Microsoft delegated session,
    so it returns None rather than inventing one.
    """

    if (
        settings.auth_mode == "dev"
        or not settings.bid_log_delegated_writes_enabled
    ):
        return None

    session_id = str(
        request.session.get(
            "delegated_session_id"
        )
        or ""
    ).strip()

    raw_actor_eid = (
        request.session.get(
            "delegated_actor_eid"
        )
    )

    try:
        session_actor_eid = int(
            raw_actor_eid
        )

    except (
        TypeError,
        ValueError,
    ):
        session_actor_eid = None

    if not session_id:
        raise HTTPException(
            status_code=401,
            detail="delegated_session_required",
        )

    if (
        session_actor_eid is None
        or session_actor_eid
        != current_user.eid
    ):
        raise HTTPException(
            status_code=403,
            detail="delegated_session_actor_mismatch",
        )

    return session_id


def _browser_request_id(
    request: Request,
) -> str:
    raw = (
        request.headers
        .get(
            "X-Request-ID",
            "",
        )
        .strip()
    )

    if not raw:
        return str(
            uuid4()
        )

    try:
        return str(
            UUID(
                raw
            )
        )

    except ValueError as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_request_id",
        ) from exc


def _raise_pm_forecast_proxy_error(
    exc: Exception,
) -> None:
    if isinstance(
        exc,
        DataAPIRequestRejected,
    ):
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.detail,
        ) from exc

    _raise_projected_billings_error(
        exc
    )


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "application":
            settings.app_name,
        "version":
            settings.app_version,
        "authMode":
            settings.auth_mode,
    }


@app.get(
    "/api/auth/login",
    include_in_schema=False,
)
async def auth_login(
    request: Request,
    return_to: str | None = None,
):
    if settings.auth_mode == "dev":
        return RedirectResponse(
            _safe_return_path(
                return_to
            )
        )

    if not settings.entra_configured:
        request.session.clear()
        return _auth_error_redirect(
            "entra_not_configured"
        )

    return_path = _safe_return_path(
        return_to
    )

    # Start every Microsoft sign-in from a clean session.
    # Authlib stores OAuth state in the signed session cookie,
    # so stale/retried login attempts must not accumulate old
    # state and eventually produce an oversized/bad cookie.
    request.session.clear()

    request.session[
        "auth_return_to"
    ] = return_path

    return await (
        oauth.entra.authorize_redirect(
            request,
            settings.entra_redirect_uri,
            prompt="select_account",
        )
    )


def _reconnect_result(success: bool) -> HTMLResponse:
    # Intentionally script-free: CSP forbids inline JavaScript, and no
    # access token, session ID, or user identity is rendered in HTML.
    headline = (
        "Microsoft connection restored"
        if success else "Microsoft connection was not restored"
    )
    detail = (
        "Close this window, return to Bid Log, and review your changes "
        "before selecting Save again."
        if success else
        "Close this window and try Reconnect Microsoft again from Bid Log. "
        "Your unsaved edits remain in the original window."
    )
    return HTMLResponse(
        content=(
            "<!doctype html><html lang='en'><head><meta charset='utf-8'>"
            "<title>Riggs Microsoft connection</title></head><body>"
            f"<h2>{headline}</h2><p>{detail}</p></body></html>"
        ),
        headers={"Cache-Control": "no-store, private"},
    )


def _forget_delegated_reconnect_intent(request: Request) -> None:
    request.session.pop("delegated_reconnect_oid", None)
    request.session.pop("delegated_reconnect_eid", None)


@app.get(
    "/api/auth/delegated/reconnect",
    include_in_schema=False,
)
async def auth_delegated_reconnect(
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
):
    if (
        settings.auth_mode != "entra"
        or not settings.entra_configured
        or not settings.bid_log_delegated_auth_enabled
        or not settings.bid_log_delegated_writes_enabled
    ):
        raise HTTPException(
            status_code=403, detail="delegated_reconnect_unavailable"
        )

    _require_bid_log_workspace_access(current_user)
    _require_bid_log_editor(current_user)

    # Authlib adds its normal PKCE/CSRF OAuth state to the signed session.
    # Unlike a full login, deliberately DO NOT clear the browser session.
    request.session["delegated_reconnect_oid"] = current_user.entra_object_id
    request.session["delegated_reconnect_eid"] = current_user.eid

    try:
        return await oauth.entra.authorize_redirect(
            request, settings.entra_redirect_uri, prompt="select_account",
        )
    except Exception:
        _forget_delegated_reconnect_intent(request)
        return _reconnect_result(False)


@app.get(
    "/api/auth/delegated/reconnect-status",
    include_in_schema=False,
)
def auth_delegated_reconnect_status(
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_bid_log_workspace_access(current_user)
    _require_bid_log_editor(current_user)
    # A non-secret revision signal, never the opaque delegated session ID.
    return JSONResponse(
        {"revision": str(request.session.get("delegated_reconnect_revision") or "")},
        headers={"Cache-Control": "no-store, private"},
    )


async def _complete_delegated_reconnect(request: Request) -> HTMLResponse:
    pinned_oid = str(request.session.get("delegated_reconnect_oid") or "").lower()
    pinned_eid = request.session.get("delegated_reconnect_eid")
    try:
        # The old login/session must still be valid; reconnect does not
        # revive an expired full application session.
        existing_user = await run_in_threadpool(get_current_user, request)
        if (
            existing_user.entra_object_id.lower() != pinned_oid
            or existing_user.eid != pinned_eid
        ):
            raise ValueError("reconnect_actor_mismatch")

        token = await oauth.entra.authorize_access_token(request)
        userinfo = token.get("userinfo")
        if not userinfo or not callable(getattr(userinfo, "get", None)):
            raise ValueError("no_microsoft_identity")
        new_user = await run_in_threadpool(resolve_entra_user, userinfo)
        if (
            new_user.eid != existing_user.eid
            or new_user.entra_object_id.lower() != pinned_oid
            or new_user.tenant_id.lower() != existing_user.tenant_id.lower()
        ):
            raise ValueError("reconnect_identity_mismatch")
        assertion = str(token.get("access_token") or "").strip()
        if not assertion:
            raise ValueError("missing_delegated_assertion")
        delegated = await run_in_threadpool(
            create_bid_log_delegated_session,
            user_assertion=assertion,
            actor_eid=existing_user.eid,
            request_id=str(uuid4()),
        )
        session_id = str(delegated.get("sessionId") or "").strip()
        if not session_id:
            raise ValueError("missing_delegated_session_id")
    except Exception:
        # A rejected/mismatched OAuth attempt never signs out the original
        # account or replaces its old delegated identity. The write is NOT
        # retried here. No tokens or credentials are logged.
        _forget_delegated_reconnect_intent(request)
        return _reconnect_result(False)

    _forget_delegated_reconnect_intent(request)
    request.session["delegated_session_id"] = session_id
    request.session["delegated_actor_eid"] = existing_user.eid
    request.session["delegated_reconnect_revision"] = uuid4().hex
    return _reconnect_result(True)


@app.get(
    "/api/auth/callback",
    include_in_schema=False,
)
async def auth_callback(
    request: Request,
):
    if settings.auth_mode != "entra":
        return RedirectResponse("/")

    if not settings.entra_configured:
        request.session.clear()
        return _auth_error_redirect(
            "entra_not_configured"
        )

    # Reconnecting delegated Microsoft access is separate from a new
    # application login. Never clear the signed-in browser session or
    # open editor drafts while this OAuth flow is in progress.
    if request.session.get("delegated_reconnect_oid"):
        return await _complete_delegated_reconnect(request)

    try:
        token = await (
            oauth.entra.authorize_access_token(
                request
            )
        )

    except OAuthError:
        request.session.clear()

        return _auth_error_redirect(
            "microsoft_sign_in_failed"
        )

    userinfo = token.get(
        "userinfo"
    )

    if not userinfo:
        request.session.clear()

        return _auth_error_redirect(
            "microsoft_identity_missing"
        )

    identity = {
        key: userinfo.get(key)
        for key in (
            "oid",
            "tid",
            "sub",
            "preferred_username",
            "email",
            "upn",
            "name",
        )
        if userinfo.get(key)
        is not None
    }

    current_user = None
    bid_error = None
    try:
        current_user = await run_in_threadpool(resolve_entra_user, identity)
    except HTTPException as exc:
        bid_error = exc

    try:
        accounting_user = await run_in_threadpool(
            accounting_auth.login_accounting_user, identity, current_user, bid_error
        ) if getattr(settings, "accounting_module_enabled", False) else None
        if current_user is None and accounting_user is None:
            raise bid_error or HTTPException(403, "bid_log_user_not_authorized")
    except HTTPException as exc:
        request.session.clear()
        return _auth_error_redirect(exc.detail if isinstance(exc.detail, str) else "data_api_unavailable")

    delegated_session_id = None

    if current_user is not None and settings.bid_log_delegated_auth_enabled:
        microsoft_access_token = str(
            token.get(
                "access_token"
            )
            or ""
        ).strip()

        if not microsoft_access_token:
            request.session.clear()

            return _auth_error_redirect(
                "microsoft_data_api_token_missing"
            )

        try:
            delegated_session = (
                await run_in_threadpool(
                    create_bid_log_delegated_session,
                    user_assertion=
                        microsoft_access_token,

                    actor_eid=
                        current_user.eid,

                    request_id=
                        str(
                            uuid4()
                        ),
                )
            )

        except DataAPIRequestRejected as exc:
            request.session.clear()

            return _auth_error_redirect(
                exc.detail
            )

        except DataAPIEdgeRejected:
            request.session.clear()

            return _auth_error_redirect(
                "data_api_cloudflare_access_rejected"
            )

        except DataAPIServiceAuthRejected:
            request.session.clear()

            return _auth_error_redirect(
                "data_api_bid_log_service_auth_rejected"
            )

        except DataAPISQLCapacityUnavailable:
            request.session.clear()

            return _auth_error_redirect(
                "sql_capacity_unavailable"
            )

        except DataAPISQLUnavailable:
            request.session.clear()

            return _auth_error_redirect(
                "sql_unavailable"
            )

        except DataAPIConfigurationError:
            request.session.clear()

            return _auth_error_redirect(
                "delegated_auth_configuration_unavailable"
            )

        except DataAPIInvalidResponse:
            request.session.clear()

            return _auth_error_redirect(
                "invalid_data_api_response"
            )

        except DataAPIUnavailable:
            request.session.clear()

            return _auth_error_redirect(
                "delegated_auth_unavailable"
            )

        delegated_session_id = str(
            delegated_session.get(
                "sessionId"
            )
            or ""
        ).strip()

        if not delegated_session_id:
            request.session.clear()

            return _auth_error_redirect(
                "invalid_data_api_response"
            )

    return_to = _safe_return_path(
        request.session.get(
            "auth_return_to"
        )
    )

    accounting_handle = None
    if accounting_user is not None and getattr(settings, "accounting_delegated_auth_enabled", False):
        assertion = str(token.get("access_token") or "").strip()
        if assertion:
            try:
                result = await run_in_threadpool(accounting_api.create_accounting_delegated_session,
                    user_assertion=assertion, actor_eid=accounting_user.eid, request_id=str(uuid4()))
                handle = result.get("sessionId")
                if (isinstance(handle, str) and handle.strip() and
                        result.get("eid") == accounting_user.eid and
                        str(result.get("entraObjectId", "")).lower() == accounting_user.entra_object_id.lower()):
                    accounting_handle = handle
            except accounting_api.DataAPIError:
                # Existing Bridge Accounting durable fallback is intentional.
                pass
    if current_user is None:
        return_to = "/accounting/contracts" if return_to.rstrip("/") == "/accounting/contracts" else "/accounting"
    elif return_to.startswith("/accounting") and accounting_user is None:
        return_to = "/"

    # Optional one-login Power Platform token acquisition. THIS IS NEVER
    # REQUIRED FOR BID LOG SIGN-IN, and only this already-authorized owner
    # may create a token vault record. The login refresh token never enters
    # the browser session; Microsoft errors are intentionally nonfatal.
    if (current_user is not None and settings.power_platform_sso_enabled
            and settings.power_platform_refresh_enabled
            and settings.power_platform_monitoring_enabled
            and can_view_administration(current_user, identity)):
        await run_in_threadpool(
            bootstrap_owner_connection,
            settings,
            VerifiedPrincipal(
                eid=current_user.eid,
                entra_oid=current_user.entra_object_id,
                tenant_id=current_user.tenant_id,
            ),
            str(token.get("refresh_token") or ""),
        )

    # The Microsoft bearer token intentionally dies here.
    # Only the opaque Data API delegated-session identifier
    # survives into the browser's signed application session.
    request.session.clear()

    request.session[
        "entra_identity"
    ] = identity

    request.session[
        "session_revision"
    ] = settings.session_revision

    if getattr(settings, "accounting_module_enabled", False):
        from time import time
        request.session["portal_principal"] = accounting_auth.principal_key(current_user or accounting_user)
        request.session["last_activity_at"] = int(time())
        if accounting_handle:
            request.session["accounting_delegated_session_id"] = accounting_handle
            request.session["accounting_delegated_actor_eid"] = accounting_user.eid

    if delegated_session_id:
        request.session[
            "delegated_session_id"
        ] = delegated_session_id

        request.session[
            "delegated_actor_eid"
        ] = current_user.eid

    return RedirectResponse(
        return_to,
        status_code=303,
    )


@app.get("/api/auth/me")
def auth_me(
    request: Request,

    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    payload = (
        current_user
        .to_public_dict()
    )

    payload[
        "workspaceProfile"
    ] = _workspace_profile(
        current_user
    )

    payload[
        "capabilities"
    ] = _workspace_capabilities(
        current_user
    )

    payload[
        "delegatedAccessReady"
    ] = bool(
        request.session.get(
            "delegated_session_id"
        )
    )

    payload["sessionIdleTimeoutSeconds"] = settings.session_idle_timeout_seconds
    # Capability is server-derived; a browser flag or ordinary ADMIN role
    # alone is never enough to make this true.
    payload["canViewAdministration"] = can_view_administration(
        current_user, request.session.get("entra_identity")
    )
    payload["canReviewProjectSetup"] = can_review_project_setup(current_user)
    payload["canEditProjectSetup"] = can_edit_project_setup(current_user)
    if getattr(settings, "accounting_module_enabled", False):
        account = accounting_auth.optional_accounting_user(current_user, request.session.get("entra_identity"))
        payload["canViewAccounting"] = account is not None
        payload["canViewAccountingContracts"] = account is not None and contracts_allowed(account)
        if account is not None and settings.auth_mode != "dev":
            request.session["portal_principal"] = accounting_auth.principal_key(current_user)
    return payload


@app.get("/api/admin/overview")
def administration_overview(
    current_user: CurrentUser = Depends(require_administration_owner),
):
    # No generic SQL/worker access and no refresh POST. The signed session
    # is checked before any bridge status reads.
    return JSONResponse(
        get_administration_overview(
            owner_eid=current_user.eid,
            owner_oid=current_user.entra_object_id,
        ),
        headers={"Cache-Control": "no-store, private"},
    )


# Deadline rules are exposed only inside the existing signed Entra Administration gate.
# Rodney EID 176 can inspect this record; only EID 2021 can change it.
from .data_api import get_pm_deadline_admin, set_pm_deadline_admin


class _DeadlineExceptionBody(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    enabled: bool
    durationHours: int | None = None
    reason: str
    expectedRevision: int
    confirmed: Literal[True]


@app.get('/api/admin/pm-forecast-deadline')
def admin_pm_forecast_deadline(
    current_user: CurrentUser = Depends(require_administration_owner),
):
    try:
        return JSONResponse(get_pm_deadline_admin(
            actor_eid=current_user.eid, entra_object_id=current_user.entra_object_id,
        ), headers={'Cache-Control': 'no-store, private'})
    except DataAPIRequestRejected as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    except Exception as exc:
        _raise_pm_forecast_proxy_error(exc)


@app.post('/api/admin/pm-forecast-deadline')
def admin_set_pm_forecast_deadline(
    request: Request, payload: _DeadlineExceptionBody,
    current_user: CurrentUser = Depends(require_administration_owner),
):
    _admin_mutation_origin(request)
    if current_user.eid != 2021 or current_user.app_role.strip().upper() != 'ADMIN':
        raise HTTPException(status_code=403, detail='pm_deadline_admin_denied')
    if not isinstance(payload.reason, str) or not (10 <= len(payload.reason.strip()) <= 500):
        raise HTTPException(status_code=422, detail='pm_deadline_invalid_reason')
    if type(payload.expectedRevision) is not int or payload.expectedRevision < 0:
        raise HTTPException(status_code=422, detail='pm_deadline_invalid_revision')
    if payload.enabled:
        if type(payload.durationHours) is not int or not (1 <= payload.durationHours <= 72):
            raise HTTPException(status_code=422, detail='pm_deadline_invalid_duration')
    elif payload.durationHours is not None:
        raise HTTPException(status_code=422, detail='pm_deadline_invalid_duration')
    try:
        result = set_pm_deadline_admin(
            actor_eid=current_user.eid, entra_object_id=current_user.entra_object_id,
            request_id=_browser_request_id(request),
            payload={
                'enabled': payload.enabled, 'durationHours': payload.durationHours,
                'reason': payload.reason.strip(), 'expectedRevision': payload.expectedRevision,
                'confirmed': True,
            },
        )
        return JSONResponse(result, headers={'Cache-Control': 'no-store, private'})
    except DataAPIRequestRejected as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    except Exception as exc:
        _raise_pm_forecast_proxy_error(exc)


@app.get("/api/admin/terminal-incidents")
def administration_terminal_incidents(
    current_user: CurrentUser = Depends(require_administration_owner),
):
    # Existing Entra/EID/OID gate remains mandatory and SQL rechecks it.
    return JSONResponse(
        get_administration_terminal_incidents(
            owner_eid=current_user.eid,
            owner_oid=current_user.entra_object_id,
        ),
        headers={"Cache-Control": "no-store, private"},
    )




class _IncidentActionBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    requestId: UUID
    operation: Literal['VERIFY_RESOLVED','RETRY_NOT_PURSUING']
    confirmed: Literal[True]


def _admin_mutation_origin(request: Request) -> None:
    if request.headers.get('origin') != 'https://bidlog.riggscompanies.com':
        raise HTTPException(status_code=403,detail='invalid_request_origin')
    if request.headers.get('content-type','').split(';')[0].strip().lower() != 'application/json':
        raise HTTPException(status_code=415,detail='json_body_required')


@app.get('/api/admin/terminal-cases')
def administration_terminal_cases(
    current_user: CurrentUser = Depends(require_administration_owner),
):
    try:
        return get_administration_terminal_cases(owner_eid=current_user.eid,
                                                 owner_oid=current_user.entra_object_id)
    except Exception:
        raise HTTPException(status_code=503,detail='administration_cases_unavailable') from None


@app.get('/api/admin/terminal-cases/{incident_id}/review')
def administration_terminal_case_review(
    incident_id: int = FastAPIPath(gt=0),
    current_user: CurrentUser = Depends(require_administration_owner),
):
    try:
        return get_administration_terminal_case_review(incident_id=incident_id,
                           owner_eid=current_user.eid,owner_oid=current_user.entra_object_id)
    except AdministrationCaseNotFound:
        raise HTTPException(status_code=404,detail='incident_not_found') from None
    except Exception:
        raise HTTPException(status_code=503,detail='administration_case_review_unavailable') from None


@app.post('/api/admin/terminal-cases/{incident_id}/action')
def administration_terminal_case_action(
    body: _IncidentActionBody,
    request: Request,
    incident_id: int = FastAPIPath(gt=0),
    current_user: CurrentUser = Depends(require_administration_owner),
):
    _admin_mutation_origin(request)
    try:
        return send_administration_terminal_case_action(incident_id=incident_id,
             owner_eid=current_user.eid,owner_oid=current_user.entra_object_id,
             request_id=body.requestId,operation=body.operation)
    except AdministrationCaseConflict as exc:
        raise HTTPException(status_code=409,detail=exc.reason) from None
    except AdministrationCaseNotFound:
        raise HTTPException(status_code=404,detail='incident_not_found') from None
    except Exception:
        raise HTTPException(status_code=503,detail='administration_case_action_unavailable') from None


@app.get("/api/admin/source-evidence")
def administration_source_evidence(
    current_user: CurrentUser = Depends(require_administration_owner),
):
    # Explicit GET only; never included in the automatic overview refresh.
    return JSONResponse(
        get_administration_source_evidence(
            owner_eid=current_user.eid,
            owner_oid=current_user.entra_object_id,
        ),
        headers={"Cache-Control": "no-store, private"},
    )


@app.get("/api/admin/presence")
def administration_presence(
    current_user: CurrentUser = Depends(require_administration_owner),
):
    # Independently protected read-only cross-app usage evidence.
    return JSONResponse(
        get_administration_presence(
            owner_eid=current_user.eid,
            owner_oid=current_user.entra_object_id,
        ),
        headers={"Cache-Control": "no-store, private"},
    )


@app.get("/api/admin/leaderboard")
def administration_leaderboard(
    days: int = FastAPIQuery(default=30),
    app: str = FastAPIQuery(default="ALL"),
    current_user: CurrentUser = Depends(require_administration_owner),
):
    # The browser cannot nominate an employee/owner identity. The signed
    # Entra session supplies both actor fields; SQL independently verifies.
    if days not in (0, 7, 30, 90) or app not in (
        "ALL", "BID_LOG", "ACCOUNTING", "OPERATIONS",
    ):
        raise HTTPException(status_code=422, detail="administration_leaderboard_invalid_filter")
    return JSONResponse(
        get_administration_leaderboard(
            owner_eid=current_user.eid,
            owner_oid=current_user.entra_object_id,
            days=days, app_code=app,
        ),
        headers={"Cache-Control": "no-store, private"},
    )


@app.get("/api/admin/queue-events")
def administration_queue_events(
    lane: str = FastAPIQuery(...),
    status: str = FastAPIQuery(default="FAILED"),
    limit: int = FastAPIQuery(default=20),
    current_user: CurrentUser = Depends(require_administration_owner),
):
    # Exact owner gate is checked before selector parsing reaches the bridge.
    if lane not in (
        "accounting_tickets", "cognito_staffing", "job_cognito",
        "job_sharepoint", "ordering_center", "project_forecast",
    ) or status not in ("FAILED", "PENDING") or type(limit) is not int or not 1 <= limit <= 20:
        raise HTTPException(status_code=422, detail="administration_queue_events_invalid_filter")
    return JSONResponse(
        get_administration_queue_events(
            owner_eid=current_user.eid,
            owner_oid=current_user.entra_object_id,
            lane=lane, status=status, limit=limit,
        ),
        headers={"Cache-Control": "no-store, private"},
    )


@app.get("/api/admin/access")
def administration_access(
    current_user: CurrentUser = Depends(require_administration_owner),
):
    # Bootstrap / authorization probe only. No general SQL, logs, or
    # dashboard data until the next separately reviewed read-only stage.
    return JSONResponse(
        {"canViewAdministration": True, "readOnly": True},
        headers={"Cache-Control": "no-store"},
    )


@app.post(
    "/api/usage/heartbeat"
)
async def bid_log_usage_heartbeat_proxy(
    request: Request,

    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    try:
        payload = await request.json()

    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc


    if not isinstance(
        payload,
        dict,
    ):
        raise HTTPException(
            status_code=400,
            detail="invalid_usage_payload",
        )


    try:
        usage_session_id = str(
            UUID(
                str(
                    payload.get(
                        "usageSessionId"
                    )
                )
            )
        )

    except (
        ValueError,
        TypeError,
        AttributeError,
    ) as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_usage_session_id",
        ) from exc


    current_page = payload.get(
        "currentPage"
    )

    if current_page is not None:
        if (
            not isinstance(
                current_page,
                str,
            )
            or len(current_page) > 100
        ):
            raise HTTPException(
                status_code=400,
                detail="invalid_usage_current_page",
            )


    client_active = payload.get(
        "clientActive",
        True,
    )

    if not isinstance(
        client_active,
        bool,
    ):
        raise HTTPException(
            status_code=400,
            detail="invalid_usage_active_state",
        )


    try:
        # The bridge client is synchronous. Do not run its potentially slow
        # HTTP request on Uvicorn's single asyncio event-loop thread.
        return await run_in_threadpool(
            record_bid_log_usage_heartbeat,
            usage_session_id=
                usage_session_id,

            actor_eid=
                current_user.eid,

            it_user_id=
                current_user.it_user_id,

            display_name=
                current_user.display_name,

            microsoft_username=
                current_user.microsoft_username,

            app_role=
                current_user.app_role,

            current_page=
                current_page,

            client_active=
                client_active,

            request_id=
                _browser_request_id(
                    request
                ),
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )



@app.post(
    "/api/usage/end"
)
async def bid_log_usage_end_proxy(
    request: Request,

    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    try:
        payload = await request.json()

    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc


    if not isinstance(
        payload,
        dict,
    ):
        raise HTTPException(
            status_code=400,
            detail="invalid_usage_payload",
        )


    try:
        usage_session_id = str(
            UUID(
                str(
                    payload.get(
                        "usageSessionId"
                    )
                )
            )
        )

    except (
        ValueError,
        TypeError,
        AttributeError,
    ) as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_usage_session_id",
        ) from exc


    end_reason = payload.get(
        "endReason"
    )

    if end_reason not in {
        "manual_logout",
        "inactivity_timeout",
    }:
        raise HTTPException(
            status_code=400,
            detail="invalid_usage_end_reason",
        )


    try:
        # Use the same safe threadpool boundary for the usage end write.
        return await run_in_threadpool(
            end_bid_log_usage_session,
            usage_session_id=
                usage_session_id,

            actor_eid=
                current_user.eid,

            end_reason=
                end_reason,

            request_id=
                _browser_request_id(
                    request
                ),
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )



@app.post("/api/auth/logout")
async def auth_logout(
    request: Request,
):
    account_handle = request.session.get("accounting_delegated_session_id")
    account_eid = request.session.get("accounting_delegated_actor_eid")
    (
        delegated_session_id,
        actor_eid,
    ) = _clear_bid_log_auth_session(
        request
    )

    _delete_delegated_session_best_effort(
        delegated_session_id,
        actor_eid,
    )

    if isinstance(account_handle, str) and account_handle and type(account_eid) is int:
        try:
            await run_in_threadpool(accounting_api.delete_accounting_delegated_session,
                delegated_session_id=account_handle, actor_eid=account_eid, request_id=str(uuid4()))
        except accounting_api.DataAPIError:
            pass

    microsoft_logout_url = (
        await _entra_end_session_url()
    )

    response = JSONResponse(
        content={
            "status": "signed_out",
            "authMode":
                settings.auth_mode,
            "logoutUrl": (
                microsoft_logout_url
                or "/?signed_out=1"
            ),
        }
    )

    _expire_session_cookie(response)

    return response


@app.get(
    "/api/auth/signed-out",
    include_in_schema=False,
)
def auth_signed_out(
    request: Request,
):
    request.session.clear()

    response = RedirectResponse(
        url="/?signed_out=1",
        status_code=303,
    )

    _expire_session_cookie(response)

    return response


@app.get("/api/platform/status")
def platform_status(
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    if (
        current_user.app_role
        .strip()
        .upper()
        != "ADMIN"
    ):
        raise HTTPException(
            status_code=403,
            detail="bid_log_admin_required",
        )

    try:
        ready = check_data_api_ready()

    except DataAPIEdgeRejected as exc:
        raise HTTPException(
            status_code=503,
            detail=(
                "data_api_cloudflare_access_rejected"
            ),
        ) from exc

    except DataAPISQLCapacityUnavailable as exc:
        raise HTTPException(
            status_code=503,
            detail="sql_capacity_unavailable",
        ) from exc

    except DataAPISQLUnavailable as exc:
        raise HTTPException(
            status_code=503,
            detail="sql_unavailable",
        ) from exc

    except DataAPIConfigurationError as exc:
        raise HTTPException(
            status_code=503,
            detail="data_api_not_configured",
        ) from exc

    except DataAPIInvalidResponse as exc:
        raise HTTPException(
            status_code=502,
            detail="invalid_data_api_response",
        ) from exc

    except DataAPIUnavailable as exc:
        raise HTTPException(
            status_code=503,
            detail="data_api_unavailable",
        ) from exc

    return {
        "status": "ok",
        "user":
            current_user.to_public_dict(),
        "dataApi": {
            "status":
                ready.get("status"),
            "sql":
                ready.get("sql"),
            "database":
                ready.get("database"),
        },
    }


def _can_view_margin(
    current_user: CurrentUser,
) -> bool:
    return (
        str(
            current_user.app_role
            or ""
        ).upper()
        in {"ADMIN", "MANAGEMENT_ADMIN"}
    )


def _redact_margin_fields(value):
    if isinstance(value, list):
        return [
            _redact_margin_fields(item)
            for item in value
        ]

    if isinstance(value, dict):
        return {
            key: _redact_margin_fields(item)
            for key, item in value.items()
            if "margin" not in str(key).lower()
        }

    return value


def _role_scoped_financial_payload(
    payload,
    current_user: CurrentUser,
):
    if _can_view_margin(current_user):
        return payload

    return _redact_margin_fields(payload)


@app.get(
    "/api/projected-billings/current-projects"
)
def projected_billings_current_projects(
    fresh: bool = FastAPIQuery(default=False),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_current_projected_billings(fresh=fresh),
            current_user,
        )

    except Exception as exc:
        _raise_projected_billings_error(
            exc
        )


@app.get("/api/projected-billings/current-projects/primary-projection")
def projected_billings_current_projects_primary_projection(
    fresh: bool = FastAPIQuery(default=False),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_projected_workspace_access(current_user)
    try:
        return _role_scoped_financial_payload(
            get_current_projects_primary_projection(fresh=fresh), current_user,
        )
    except Exception as exc:
        _raise_projected_billings_error(exc)


@app.get(
    "/api/projected-billings/current-projects/monthly"
)
def projected_billings_current_projects_monthly_bulk(
    fresh: bool = FastAPIQuery(default=False),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_current_projects_monthly_bulk(fresh=fresh),
            current_user,
        )

    except Exception as exc:
        _raise_projected_billings_error(
            exc
        )


@app.get(
    (
        "/api/projected-billings/"
        "current-projects/"
        "{job_list_id}/monthly"
    )
)
def projected_billings_current_project_monthly(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_current_project_monthly(
                job_list_id
            ),
            current_user,
        )

    except Exception as exc:
        _raise_projected_billings_error(
            exc
        )



# ============================================================
# AP4D - known SetupID read for existing Active Projects BFF.
# Deliberately no Ops list/discovery or broadened team authorization.
# ============================================================

@app.get("/api/project-setups/drafts/{setup_id}")
def active_project_setup_draft_proxy(
    setup_id: UUID,
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_projects_workspace_access(current_user)
    require_project_setup_reviewer(current_user)  # ADMIN edit / MANAGEMENT_ADMIN read-only preview.
    if setup_id.int == 0:
        raise HTTPException(422, "project_setup_invalid_request")
    try:
        record = get_project_setup_draft(
            setup_id=setup_id,
            actor_eid=current_user.eid,
        )
        return JSONResponse(record, headers={"Cache-Control": "no-store, private"})
    except DataAPIProjectSetupDisabled:
        raise HTTPException(503, "project_setup_reads_disabled") from None
    except DataAPIProjectSetupServiceUnavailable:
        raise HTTPException(503, "project_setup_service_auth_unavailable") from None
    except DataAPIRequestRejected as exc:
        if (exc.status_code, exc.detail) in {
            (403, "project_setup_forbidden"), (404, "project_setup_not_found"),
        }:
            raise HTTPException(exc.status_code, exc.detail) from None
        raise HTTPException(503, "project_setup_unavailable") from None
    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.get("/api/project-setups/drafts/{setup_id}/readiness")
def active_project_setup_readiness_proxy(
    setup_id: UUID,
    expected_revision: int = FastAPIQuery(ge=1),
    current_user: CurrentUser = Depends(get_current_user),
):
    """Same signed-session + SQL authority as full draft GET; GET-only check."""
    _require_projects_workspace_access(current_user)
    require_project_setup_reviewer(current_user)
    if setup_id.int == 0:
        raise HTTPException(422, "project_setup_invalid_request")
    try:
        result = get_project_setup_readiness(
            setup_id=setup_id, actor_eid=current_user.eid,
            expected_revision=expected_revision,
        )
        return JSONResponse(result, headers={"Cache-Control": "private, no-store"})
    except DataAPIProjectSetupDisabled:
        raise HTTPException(503, "project_setup_reads_disabled") from None
    except DataAPIProjectSetupServiceUnavailable:
        raise HTTPException(503, "project_setup_service_auth_unavailable") from None
    except DataAPIRequestRejected as exc:
        if (exc.status_code, exc.detail) in {
            (403, "project_setup_forbidden"), (404, "project_setup_not_found"),
            (409, "project_setup_conflict"),
        }:
            raise HTTPException(exc.status_code, exc.detail) from None
        raise HTTPException(503, "project_setup_unavailable") from None
    except Exception as exc:
        _raise_active_project_proxy_error(exc)


# ============================================================
# AP4E - Summary-only Ops discovery, separate from ADMIN draft-by-ID.
# This never grants the user access to the Accounting task queue.
# ============================================================

@app.get("/api/project-setups/ops/awaiting-information")
def project_setup_ops_awaiting_proxy(
    page_size: int = FastAPIQuery(default=25, ge=1, le=50),
    after_created_at_utc: datetime | None = FastAPIQuery(default=None),
    after_setup_id: UUID | None = FastAPIQuery(default=None),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_bid_log_workspace_access(current_user)
    require_project_setup_reviewer(current_user)
    if (after_created_at_utc is None) != (after_setup_id is None):
        raise HTTPException(422, "project_setup_invalid_cursor")
    cursor = None
    if after_created_at_utc is not None:
        if (after_setup_id.int == 0 or after_created_at_utc.tzinfo is None
                or after_created_at_utc.utcoffset() is None):
            raise HTTPException(422, "project_setup_invalid_cursor")
        cursor = {"createdAtUTC": after_created_at_utc.isoformat(), "setupId": str(after_setup_id)}
    try:
        value = get_ops_project_setup_summary(
            actor_eid=current_user.eid, page_size=page_size, cursor=cursor,
        )
        return JSONResponse(value, headers={"Cache-Control": "private, no-store"})
    except DataAPIProjectSetupDisabled:
        raise HTTPException(503, "project_setup_reads_disabled") from None
    except DataAPIProjectSetupOpsDiscoveryDisabled:
        raise HTTPException(503, "project_setup_ops_discovery_disabled") from None
    except DataAPIProjectSetupServiceUnavailable:
        raise HTTPException(503, "project_setup_service_auth_unavailable") from None
    except DataAPIRequestRejected as exc:
        if (exc.status_code, exc.detail) in {
            (403, "project_setup_forbidden"),
            (422, "project_setup_invalid_cursor"),
            (422, "project_setup_invalid_request"),
        }:
            raise HTTPException(exc.status_code, exc.detail) from None
        raise HTTPException(503, "project_setup_unavailable") from None
    except Exception as exc:
        _raise_active_project_proxy_error(exc)


# ============================================================
# ACTIVE PROJECTS WORKSPACE
# ============================================================

@app.get(
    "/api/active-projects"
)
def active_projects_list_proxy(
    fresh: bool = FastAPIQuery(default=False),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            [row for row in get_current_projected_billings(fresh=fresh)
             if str(row.get("projectCompleted", False)).strip().lower() not in {"true", "1"}],
            current_user,
        )

    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.get(
    "/api/projects/completed-directory"
)
def completed_project_directory_proxy(
    fresh: bool = FastAPIQuery(default=False),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)

    """Return completed projects as project-directory metadata only.

    Keep completed-project financial/accountability fields out of the
    general Projects workspace. The full completed-project endpoint remains
    available to its dedicated reporting view.
    """
    try:
        rows = get_completed_projects(fresh=fresh)

        return [
            {
                "jobListId": row.get("jobListId"),
                "jobNumber": row.get("jobNumber"),
                "jobName": row.get("jobName"),
                "generalContractors": row.get("generalContractor"),
                "pm": row.get("projectManager"),
                "apm": row.get("apm"),
                "pe": row.get("projectEngineer"),
                "superintendent": row.get("superintendent"),
                "projectType": row.get("projectType"),
                "purpose": row.get("purpose"),
                "effectiveStartDate": row.get("resolvedStartDate"),
                "projectedCompletionDate": row.get("resolvedEndDate"),
                "originalContractAmount": row.get("contractAmount"),
                "squareFootage": row.get("squareFootage"),
                "cubicYards": row.get("cubicYards"),
                "projectCompleted": True,
                "dateCompleted": (
                    row.get("operationsCompletionDate")
                    or row.get("resolvedEndDate")
                ),
            }
            for row in rows
        ]

    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.get(
    "/api/active-projects/{job_list_id}"
)
def active_project_detail_proxy(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_active_project_detail(
                job_list_id
            ),
            current_user,
        )

    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.get("/api/active-projects/{job_list_id}/metrics")
def active_project_metrics_read_proxy(
    job_list_id: int = FastAPIPath(..., ge=1),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_projects_workspace_access(current_user)
    if job_list_id == 24:
        raise HTTPException(404, "active_project_not_found")
    try:
        result = get_active_project_metrics(job_list_id, actor_eid=current_user.eid)
        return JSONResponse(result, headers={"Cache-Control": "private, no-store"})
    except Exception as exc:
        _raise_active_project_proxy_error(exc)


def _validated_project_metrics_patch(raw: object) -> dict:
    """No browser-derived job ID, actor EID, arbitrary SQL fields or writes."""
    required = {
        "operationId", "expectedRevision", "setSquareFootage", "setCubicYards",
    }
    allowed = required | {"squareFootage", "cubicYards", "setNumberOfPanels", "numberOfPanels"}
    if not isinstance(raw, dict) or not required.issubset(raw) or not set(raw).issubset(allowed):
        raise HTTPException(422, "project_metrics_invalid_request")
    try:
        operation_id = UUID(raw["operationId"]) if type(raw["operationId"]) is str else None
    except ValueError:
        operation_id = None
    if operation_id is None or not operation_id.int:
        raise HTTPException(422, "project_metrics_invalid_request")
    revision = raw["expectedRevision"]
    if type(revision) is not int or revision < 0 or revision >= 9223372036854775807:
        raise HTTPException(422, "project_metrics_invalid_request")
    for key in ("setSquareFootage", "setCubicYards"):
        if type(raw[key]) is not bool:
            raise HTTPException(422, "project_metrics_invalid_request")
    set_panels = raw.get("setNumberOfPanels", False)
    if type(set_panels) is not bool or set_panels != ("numberOfPanels" in raw):
        raise HTTPException(422, "project_metrics_invalid_request")
    if set_panels and (type(raw["numberOfPanels"]) is not int or not 0 <= raw["numberOfPanels"] <= 2147483647):
        raise HTTPException(422, "project_metrics_invalid_request")
    if not (raw["setSquareFootage"] or raw["setCubicYards"] or set_panels):
        raise HTTPException(422, "project_metrics_invalid_request")
    for flag, field in (("setSquareFootage", "squareFootage"), ("setCubicYards", "cubicYards")):
        if raw[flag]:
            if field not in raw:
                raise HTTPException(422, "project_metrics_invalid_request")
            value = raw[field]
            # The typed Data API permits explicit NULL clears. No N/A state.
            if value is not None and (type(value) is not str or not re.fullmatch(r"\d{1,15}(?:\.\d{1,4})?", value)):
                raise HTTPException(422, "project_metrics_invalid_request")
        elif field in raw:
            raise HTTPException(422, "project_metrics_invalid_request")
    return {**raw, "operationId": str(operation_id)}


@app.patch("/api/active-projects/{job_list_id}/metrics")
async def active_project_metrics_save_proxy(
    request: Request,
    job_list_id: int = FastAPIPath(..., ge=1),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_projects_workspace_access(current_user)
    if _normalized_app_role(current_user) not in {"ADMIN", "OPERATIONS", "MANAGEMENT_ADMIN"}:
        raise HTTPException(403, "project_metrics_forbidden")
    if job_list_id == 24:
        raise HTTPException(404, "active_project_not_found")
    try:
        raw = await request.json()
    except (TypeError, ValueError) as exc:
        raise HTTPException(400, "invalid_json_body") from exc
    payload = _validated_project_metrics_patch(raw)
    try:
        result = save_active_project_metrics(
            job_list_id, payload,
            actor_eid=current_user.eid,
            request_id=_browser_request_id(request),
        )
        return JSONResponse(result, headers={"Cache-Control": "private, no-store"})
    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.get(
    "/api/active-projects/{job_list_id}/cognito-detail"
)
def active_project_cognito_detail_proxy(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    fresh: bool = False,
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_active_project_cognito_detail(
                job_list_id, **({"fresh": True} if fresh else {})
            ),
            current_user,
        )

    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.get(
    "/api/active-projects/{job_list_id}/resource-schedule"
)
def active_project_resource_schedule_proxy(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)

    try:
        return get_active_project_resource_schedule(
            job_list_id
        )

    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.post(
    "/api/active-projects/{job_list_id}/staffing/assign"
)
async def active_project_staffing_assign_proxy(
    request: Request,
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)
    _require_project_editor(current_user)

    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc

    if (
        not isinstance(payload, dict)
        or set(payload) != {"employeeEid", "role"}
    ):
        raise HTTPException(
            status_code=422,
            detail="invalid_staffing_assignment",
        )

    try:
        return assign_active_project_staffing(
            job_list_id,
            payload,
            actor_eid=current_user.eid,
            request_id=_browser_request_id(request),
        )

    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.post(
    "/api/active-projects/{job_list_id}/staffing/unassign"
)
async def active_project_staffing_unassign_proxy(
    request: Request,
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)
    _require_project_editor(current_user)

    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc

    if (
        not isinstance(payload, dict)
        or set(payload) != {"employeeEid", "role"}
    ):
        raise HTTPException(
            status_code=422,
            detail="invalid_staffing_unassignment",
        )

    try:
        return unassign_active_project_staffing(
            job_list_id,
            payload,
            actor_eid=current_user.eid,
            request_id=_browser_request_id(request),
        )

    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.post(
    "/api/active-projects/{job_list_id}/resource-schedule"
)
async def active_project_resource_schedule_create_proxy(
    request: Request,
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)
    _require_project_editor(current_user)

    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc

    allowed = {
        "employeeEid",
        "resourceRole",
        "startDateOverride",
        "endDateOverride",
        "status",
        "notes",
    }

    if (
        not isinstance(payload, dict)
        or not set(payload).issubset(allowed)
    ):
        raise HTTPException(
            status_code=422,
            detail="invalid_resource_schedule_create",
        )

    try:
        return create_active_project_resource_schedule(
            job_list_id,
            payload,
            actor_eid=current_user.eid,
            request_id=_browser_request_id(request),
        )

    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.put(
    "/api/active-projects/{job_list_id}/resource-schedule/{schedule_id}"
)
async def active_project_resource_schedule_update_proxy(
    request: Request,
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    schedule_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)
    _require_project_editor(current_user)

    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc

    allowed = {
        "employeeEid",
        "startDateOverride",
        "endDateOverride",
        "status",
        "notes",
    }

    if (
        not isinstance(payload, dict)
        or not set(payload).issubset(allowed)
    ):
        raise HTTPException(
            status_code=422,
            detail="invalid_resource_schedule_update",
        )

    try:
        return update_active_project_resource_schedule(
            job_list_id,
            schedule_id,
            payload,
            actor_eid=current_user.eid,
            request_id=_browser_request_id(request),
        )

    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.delete(
    "/api/active-projects/{job_list_id}/resource-schedule/{schedule_id}"
)
def active_project_resource_schedule_cancel_proxy(
    request: Request,
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    schedule_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)
    _require_project_editor(current_user)

    try:
        return cancel_active_project_resource_schedule(
            job_list_id,
            schedule_id,
            actor_eid=current_user.eid,
            request_id=_browser_request_id(request),
        )

    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.put(
    "/api/active-projects/{job_list_id}"
)
async def active_project_update_proxy(
    request: Request,
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projects_workspace_access(current_user)
    if _normalized_app_role(current_user) not in {"ADMIN","OPERATIONS","MANAGEMENT_ADMIN"}:
        raise HTTPException(403,"project_setup_forbidden")
    if job_list_id==24:raise HTTPException(404,"active_project_not_found")

    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc

    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=400,
            detail="invalid_active_project_update",
        )

    if payload.get('action')=='core_delta':
        from .project_setup_authoring import _same_origin_json
        from .project_core_delta_contract import CoreDeltaProxyRequest
        from pydantic import ValidationError
        _same_origin_json(request)
        try:
            payload=CoreDeltaProxyRequest.model_validate(payload).model_dump(mode='json')
        except (ValidationError,ValueError,UnicodeError):
            raise HTTPException(422,'project_setup_invalid_request') from None

    try:
        # Browser-supplied actor identity is never trusted. The current
        # authenticated Bid Log session supplies the EID server-to-server.
        return update_active_project(
            job_list_id,
            payload,
            actor_eid=current_user.eid,
            request_id=_browser_request_id(request),
        )

    except Exception as exc:
        _raise_active_project_proxy_error(exc)

@app.get("/api/active-projects/{job_list_id}/cognito-general")
def active_project_general_read(
    job_list_id: int = FastAPIPath(..., ge=1),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_projects_workspace_access(current_user)
    try:
        return JSONResponse(general_request(job_list_id), headers={"Cache-Control": "no-store"})
    except Exception as exc:
        _raise_active_project_proxy_error(exc)


@app.patch("/api/active-projects/{job_list_id}/cognito-general")
def active_project_general_update(
    request: Request,
    payload: dict,
    job_list_id: int = FastAPIPath(..., ge=1),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_projects_workspace_access(current_user)
    _require_project_editor(current_user)
    # No browser-supplied EID or arbitrary top-level request envelope.
    if set(payload) != {"expectedVersion", "changes"}:
        raise HTTPException(422, "invalid_cognito_general_update")
    try:
        result = general_request(job_list_id, payload=payload,
            actor_eid=current_user.eid, request_id=_browser_request_id(request))
        return JSONResponse(result, headers={"Cache-Control": "no-store"})
    except Exception as exc:
        _raise_active_project_proxy_error(exc)


# ============================================================
# ACTIVE BID LOG WORKSPACE
# ============================================================

@app.get(
    "/api/bid-log/reference/general-contractors"
)
def bid_log_general_contractors_proxy(
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)
    _require_bid_log_editor(current_user)

    try:
        return get_bid_log_general_contractors()

    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.get("/api/bid-log/reference/pm-badges")
def bid_log_pm_badges_proxy(
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_bid_log_workspace_access(current_user)
    try:
        return JSONResponse(
            get_bid_log_pm_badges(),
            headers={"Cache-Control": "no-store"},
        )
    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.get(
    "/api/bid-log/active"
)
def bid_log_active_list_proxy(
    status: str | None = FastAPIQuery(default=None),
    search: str | None = FastAPIQuery(default=None),
    limit: int = FastAPIQuery(default=500, ge=1, le=500),
    offset: int = FastAPIQuery(default=0, ge=0),
    fresh: bool = FastAPIQuery(default=False),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)

    try:
        return _role_scoped_bid_log_payload(
            get_active_bids(
                bid_status=status,
                search=search,
                limit=limit,
                offset=offset,
                fresh=fresh,
            ),
            current_user,
        )

    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.post(
    "/api/bid-log/active",
    status_code=201,
)
async def bid_log_active_create_proxy(
    request: Request,
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)
    _require_bid_log_editor(current_user)

    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc

    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=400,
            detail="invalid_active_bid_create",
        )

    delegated_session_id = (
        _bid_log_delegated_session_for_write(
            request,
            current_user,
        )
    )

    try:
        return _role_scoped_bid_log_payload(
            create_active_bid(
                payload,
                actor_eid=current_user.eid,
                request_id=_browser_request_id(request),
                delegated_session_id=
                    delegated_session_id,
            ),
            current_user,
        )

    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.get(
    "/api/bid-log/active/{sharepoint_item_id}"
)
def bid_log_active_detail_proxy(
    sharepoint_item_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)

    try:
        return _role_scoped_bid_log_payload(
            get_active_bid_detail(sharepoint_item_id),
            current_user,
        )

    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.patch(
    "/api/bid-log/active/{sharepoint_item_id}"
)
async def bid_log_active_update_proxy(
    request: Request,
    sharepoint_item_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)
    _require_bid_log_editor(current_user)

    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc

    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=400,
            detail="invalid_active_bid_update",
        )

    delegated_session_id = (
        _bid_log_delegated_session_for_write(
            request,
            current_user,
        )
    )

    try:
        # Browser-supplied actor identity is never trusted. The current
        # authenticated session supplies both the EID and opaque delegated
        # session identifier sent server-to-server.
        return _role_scoped_bid_log_payload(
            update_active_bid(
                sharepoint_item_id,
                payload,
                actor_eid=current_user.eid,
                request_id=_browser_request_id(request),
                delegated_session_id=
                    delegated_session_id,
            ),
            current_user,
        )

    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.post(
    "/api/bid-log/active/{sharepoint_item_id}/lifecycle"
)
async def bid_log_active_lifecycle_proxy(
    request: Request,
    sharepoint_item_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)
    _require_bid_log_editor(current_user)

    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc

    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=400,
            detail="invalid_active_bid_lifecycle",
        )

    from .award_postal import validate_award_postal_payload
    validate_award_postal_payload(payload,queue_enabled=settings.bid_log_award_async_enabled)

    delegated_session_id = (
        _bid_log_delegated_session_for_write(
            request,
            current_user,
        )
    )

    try:
        if (settings.bid_log_award_async_enabled
                and str(payload.get("action") or "").strip().upper() == "AWARDED"):
            return _role_scoped_bid_log_payload(
                enqueue_active_bid_award(
                    sharepoint_item_id, payload, actor_eid=current_user.eid,
                    request_id=_browser_request_id(request),
                ), current_user,
            )
        return _role_scoped_bid_log_payload(
            transition_active_bid_lifecycle(
                sharepoint_item_id,
                payload,
                actor_eid=current_user.eid,
                request_id=_browser_request_id(request),
                delegated_session_id=
                    delegated_session_id,
            ),
            current_user,
        )

    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.get("/api/bid-log/active/{sharepoint_item_id}/award-progress")
def bid_log_award_progress_proxy(
    request: Request,
    sharepoint_item_id: int = FastAPIPath(..., ge=1),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_bid_log_workspace_access(current_user)
    try:
        return _role_scoped_bid_log_payload(
            get_active_bid_award_status(sharepoint_item_id,
                actor_eid=current_user.eid, request_id=_browser_request_id(request)),
            current_user,
        )
    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.post('/api/bid-log/active/merge')
async def bid_log_active_merge_proxy(
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_bid_log_workspace_access(current_user)
    _require_bid_log_editor(current_user)
    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail='invalid_json_body') from exc
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail='invalid_active_bid_merge')
    delegated_session_id = _bid_log_delegated_session_for_write(
        request, current_user,
    )
    try:
        return merge_active_bids(
            payload,
            actor_eid=current_user.eid,
            request_id=_browser_request_id(request),
            delegated_session_id=delegated_session_id,
        )
    except DataAPIRequestRejected as exc:
        try:
            structured = json.loads(exc.detail)
        except (ValueError, TypeError):
            structured = exc.detail
        raise HTTPException(status_code=exc.status_code, detail=structured) from exc
    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


# ============================================================
# DECIDED / OUTCOME BID LOG WORKSPACE
# ============================================================

@app.get(
    "/api/bid-log/outcomes"
)
def bid_log_outcome_list_proxy(
    status: str = FastAPIQuery(..., min_length=1, max_length=100),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)

    try:
        return _role_scoped_bid_log_payload(
            get_bid_log_outcome_bids(
                bid_status=status,
            ),
            current_user,
        )

    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.get(
    "/api/bid-log/outcomes/{original_bid_log_id}"
)
def bid_log_outcome_detail_proxy(
    original_bid_log_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    status: str = FastAPIQuery(..., min_length=1, max_length=100),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)

    try:
        return _role_scoped_bid_log_payload(
            get_bid_log_outcome_detail(
                original_bid_log_id,
                bid_status=status,
            ),
            current_user,
        )

    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.patch(
    "/api/bid-log/outcomes/{original_bid_log_id}"
)
async def bid_log_outcome_update_proxy(
    request: Request,
    original_bid_log_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)
    _require_bid_log_editor(current_user)

    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc

    if not isinstance(payload, dict):
        raise HTTPException(
            status_code=400,
            detail="invalid_bid_log_outcome_update",
        )

    delegated_session_id = (
        _bid_log_delegated_session_for_write(
            request,
            current_user,
        )
    )

    try:
        return _role_scoped_bid_log_payload(
            update_bid_log_outcome(
                original_bid_log_id,
                payload,
                actor_eid=current_user.eid,
                request_id=_browser_request_id(request),
                delegated_session_id=
                    delegated_session_id,
            ),
            current_user,
        )

    except Exception as exc:
        _raise_active_bid_proxy_error(exc)


@app.get(
    "/api/projected-billings/active-bids"
)
def projected_billings_active_bids(
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_active_bid_projected_billings(),
            current_user,
        )

    except Exception as exc:
        _raise_projected_billings_error(
            exc
        )


@app.get(
    "/api/projected-billings/active-bids/dashboard"
)
def projected_billings_active_bid_dashboard(
    fresh: bool = FastAPIQuery(default=False),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_active_bid_dashboard(fresh=fresh),
            current_user,
        )

    except Exception as exc:
        _raise_projected_billings_error(
            exc
        )


@app.get(
    (
        "/api/projected-billings/"
        "active-bids/"
        "{sharepoint_item_id}/monthly"
    )
)
def projected_billings_active_bid_monthly(
    sharepoint_item_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_active_bid_monthly(
                sharepoint_item_id
            ),
            current_user,
        )

    except Exception as exc:
        _raise_projected_billings_error(
            exc
        )


@app.put(
    (
        "/api/projected-billings/"
        "active-bids/"
        "{sharepoint_item_id}/settings"
    )
)
async def update_projected_billings_active_bid_settings(
    request: Request,
    sharepoint_item_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(current_user)
    _require_bid_log_editor(current_user)

    try:
        payload = await request.json()

    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc

    if not isinstance(
        payload,
        dict,
    ):
        raise HTTPException(
            status_code=400,
            detail="invalid_bid_log_forecast_settings",
        )

    try:
        return _role_scoped_financial_payload(
            save_active_bid_projected_billing_settings(
                sharepoint_item_id,
                payload,
                # Browser-supplied actor identity is ignored.
                # The authenticated server session owns the EID.
                actor_eid=current_user.eid,
                request_id=_browser_request_id(
                    request
                ),
            ),
            current_user,
        )

    except DataAPIRequestRejected as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.detail,
        ) from exc

    except Exception as exc:
        _raise_projected_billings_error(
            exc
        )


# ============================================================
# PM / OPERATIONS FORECAST
# ============================================================

@app.get(
    "/api/pm-forecast/policy"
)
def pm_forecast_policy(
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return get_pm_forecast_policy()

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.put(
    "/api/pm-forecast/policy"
)
async def update_pm_forecast_policy_proxy(
    request: Request,

    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    role = (
        current_user.app_role
        .strip()
        .upper()
    )

    if role not in {"ADMIN", "MANAGEMENT_ADMIN"}:
        raise HTTPException(
            status_code=403,
            detail="bid_log_admin_required",
        )


    try:
        payload = await request.json()

    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc


    if not isinstance(
        payload,
        dict,
    ):
        raise HTTPException(
            status_code=400,
            detail="invalid_pm_forecast_policy_payload",
        )


    value = payload.get(
        "requireBaselineTotalMatch"
    )

    if not isinstance(
        value,
        bool,
    ):
        raise HTTPException(
            status_code=400,
            detail="invalid_pm_forecast_policy_payload",
        )


    try:
        return update_pm_forecast_policy(
            {
                "requireBaselineTotalMatch":
                    value,
            },

            # Browser-supplied actor headers are ignored.
            # The authenticated session owns actor identity.
            actor_eid=current_user.eid,

            request_id=_browser_request_id(
                request
            ),
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.get(
    "/api/originating-bid/attention"
)
def originating_bid_attention(
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_log_workspace_access(
        current_user
    )

    try:
        return get_originating_bid_attention(
            current_user.eid
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.get("/api/projected-billings/dashboard-cache/status")
def projected_billings_cache_status(
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_projected_workspace_access(current_user)
    try:
        return JSONResponse(
            get_shared_dashboard_cache_status(),
            headers={"Cache-Control": "no-store"},
        )
    except Exception as exc:
        _raise_projected_billings_error(exc)


@app.post("/api/projected-billings/dashboard-cache/refresh", status_code=202)
def projected_billings_cache_refresh(
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_projected_workspace_access(current_user)
    try:
        return JSONResponse(
            refresh_shared_dashboard_cache(actor_eid=current_user.eid),
            status_code=202,
            headers={"Cache-Control": "no-store"},
        )
    except DataAPISharedRefreshRateLimited as exc:
        raise HTTPException(
            status_code=429,
            detail="shared_dashboard_refresh_rate_limited",
            headers={"Retry-After": str(exc.retry_after_seconds)},
        ) from exc
    except Exception as exc:
        _raise_projected_billings_error(exc)


@app.get(
    "/api/pm-forecast/portfolio-balance"
)
def pm_forecast_portfolio_balance(
    fresh: bool = FastAPIQuery(default=False),
    current_user: CurrentUser = Depends(get_current_user),
):
    # Authenticated Projected Billings access, no user-EID filter on results.
    _require_projected_workspace_access(current_user)
    try:
        return get_pm_forecast_portfolio_balance(fresh=fresh)
    except Exception as exc:
        _raise_pm_forecast_proxy_error(exc)


@app.get("/api/pm-forecast/schedule-review")
def pm_forecast_schedule_review(
    fresh: bool = FastAPIQuery(default=False),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_projected_workspace_access(current_user)
    try:
        return get_pm_forecast_schedule_review(fresh=fresh)
    except Exception as exc:
        _raise_pm_forecast_proxy_error(exc)


@app.get("/api/pm-forecast/schedule-review/attention")
def pm_forecast_schedule_review_attention(
    current_user: CurrentUser = Depends(get_current_user),
):
    # Recipient-scoped read is available to authorized Bid Log staff without
    # granting the restricted Projected Billings workspace or write actions.
    capabilities = _workspace_capabilities(current_user)
    if not (capabilities["canViewBidLog"] or capabilities["canViewProjectedBillings"]):
        raise HTTPException(status_code=403, detail="bid_log_user_not_authorized")
    try:
        return get_pm_forecast_schedule_review_attention(current_user.eid)
    except Exception as exc:
        _raise_pm_forecast_proxy_error(exc)


@app.get(
    "/api/pm-forecast/attention"
)
def pm_forecast_attention(
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return get_pm_forecast_attention(
            current_user.eid
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.get(
    (
        "/api/current-projects/"
        "{job_list_id}/pm-forecast/policy"
    )
)
def current_project_pm_forecast_policy(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return get_current_project_pm_forecast_policy(
            job_list_id
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.put(
    (
        "/api/current-projects/"
        "{job_list_id}/pm-forecast/policy"
    )
)
async def update_current_project_pm_forecast_policy_proxy(
    request: Request,

    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),

    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    role = (
        current_user.app_role
        .strip()
        .upper()
    )

    if role not in {"ADMIN", "MANAGEMENT_ADMIN"}:
        raise HTTPException(
            status_code=403,
            detail="bid_log_admin_required",
        )


    try:
        payload = await request.json()

    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc


    if not isinstance(
        payload,
        dict,
    ):
        raise HTTPException(
            status_code=400,
            detail="invalid_pm_forecast_policy_payload",
        )


    value = payload.get(
        "requireBaselineTotalMatch"
    )

    if not isinstance(
        value,
        bool,
    ):
        raise HTTPException(
            status_code=400,
            detail="invalid_pm_forecast_policy_payload",
        )


    try:
        return update_current_project_pm_forecast_policy(
            job_list_id,

            {
                "requireBaselineTotalMatch":
                    value,
            },

            actor_eid=current_user.eid,

            request_id=_browser_request_id(
                request
            ),
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.get(
    "/api/current-projects/{job_list_id}/pm-forecast"
)
def current_project_pm_forecast(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return get_current_project_pm_forecast(
            job_list_id
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.get(
    (
        "/api/current-projects/"
        "{job_list_id}/pm-forecast/history"
    )
)
def current_project_pm_forecast_history(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return (
            get_current_project_pm_forecast_history(
                job_list_id
            )
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.get(
    (
        "/api/current-projects/"
        "{job_list_id}/pm-forecast/history/"
        "{forecast_version_id}"
    )
)
def current_project_pm_forecast_version(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    forecast_version_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return (
            get_current_project_pm_forecast_version(
                job_list_id,
                forecast_version_id,
            )
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.post(
    "/api/current-projects/{job_list_id}/pm-forecast"
)
async def save_current_project_pm_forecast_proxy(
    request: Request,
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    try:
        payload = await request.json()

    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc


    if not isinstance(
        payload,
        dict,
    ):
        raise HTTPException(
            status_code=400,
            detail="invalid_pm_forecast_payload",
        )


    _require_current_project_projection_editor(
        current_user
    )


    try:
        return save_current_project_pm_forecast(
            job_list_id,
            payload,
            actor_eid=current_user.eid,
            request_id=_browser_request_id(
                request
            ),
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.post(
    (
        "/api/current-projects/"
        "{job_list_id}/pm-forecast/admin-correction"
    )
)
async def save_current_project_pm_forecast_admin_correction_proxy(
    request: Request,

    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),

    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    role = (
        current_user.app_role
        .strip()
        .upper()
    )

    if role not in {"ADMIN", "MANAGEMENT_ADMIN"}:
        raise HTTPException(
            status_code=403,
            detail="bid_log_admin_required",
        )


    try:
        payload = await request.json()

    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc


    if not isinstance(
        payload,
        dict,
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "invalid_pm_forecast_"
                "admin_correction_payload"
            ),
        )


    correction_reason = payload.get(
        "correctionReason"
    )

    if (
        not isinstance(
            correction_reason,
            str,
        )
        or not correction_reason.strip()
    ):
        raise HTTPException(
            status_code=400,
            detail="admin_correction_reason_required",
        )


    expected_version = payload.get(
        "expectedLatestForecastVersionId"
    )

    if (
        not isinstance(
            expected_version,
            int,
        )
        or isinstance(
            expected_version,
            bool,
        )
        or expected_version < 1
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "invalid_pm_forecast_"
                "admin_correction_payload"
            ),
        )


    forwarded_payload = dict(
        payload
    )

    forwarded_payload[
        "correctionReason"
    ] = correction_reason.strip()


    try:
        return (
            save_current_project_pm_forecast_admin_correction(
                job_list_id,
                forwarded_payload,

                actor_eid=current_user.eid,

                request_id=_browser_request_id(
                    request
                ),
            )
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


# ============================================================
# ORIGINATING BID / CURRENT PROJECT LINK
# ============================================================

def _require_bid_link_editor(
    current_user: CurrentUser,
) -> None:
    if not _can_edit_current_project_projection(
        current_user
    ):
        raise HTTPException(
            status_code=403,
            detail=(
                "bid_log_bid_link_user_not_authorized"
            ),
        )


@app.get(
    (
        "/api/current-projects/"
        "{job_list_id}/originating-bid"
    )
)
def current_project_originating_bid_proxy(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return (
            get_current_project_originating_bid(
                job_list_id
            )
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.get(
    (
        "/api/current-projects/"
        "{job_list_id}/change-orders"
    )
)
def current_project_change_orders_proxy(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_projected_workspace_access(current_user)

    try:
        return (
            get_current_project_change_orders(
                job_list_id
            )
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )



@app.get(
    (
        "/api/current-projects/"
        "{job_list_id}/bid-candidates"
    )
)
def current_project_bid_candidates_proxy(
    request: Request,

    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),

    search: str | None = FastAPIQuery(
        default=None,
        max_length=100,
    ),

    limit: int = FastAPIQuery(
        default=15,
        ge=1,
        le=50,
    ),

    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_link_editor(
        current_user
    )

    try:
        return (
            get_current_project_bid_candidates(
                job_list_id,

                actor_eid=
                    current_user.eid,

                request_id=
                    _browser_request_id(
                        request
                    ),

                search=search,
                limit=limit,
            )
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )


@app.post(
    (
        "/api/current-projects/"
        "{job_list_id}/originating-bid"
    )
)
async def link_current_project_originating_bid_proxy(
    request: Request,

    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),

    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_bid_link_editor(
        current_user
    )


    try:
        payload = await request.json()

    except Exception as exc:
        raise HTTPException(
            status_code=400,
            detail="invalid_json_body",
        ) from exc


    if not isinstance(
        payload,
        dict,
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "invalid_originating_bid_link_payload"
            ),
        )


    if (
        set(
            payload.keys()
        )
        != {
            "originalBidLogId"
        }
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "invalid_originating_bid_link_payload"
            ),
        )


    original_bid_log_id = payload.get(
        "originalBidLogId"
    )


    if (
        not isinstance(
            original_bid_log_id,
            int,
        )
        or isinstance(
            original_bid_log_id,
            bool,
        )
        or original_bid_log_id <= 0
    ):
        raise HTTPException(
            status_code=400,
            detail=(
                "invalid_originating_bid_link_payload"
            ),
        )


    try:
        return (
            link_current_project_originating_bid(
                job_list_id,

                original_bid_log_id,

                # Trusted actor identity comes only from the
                # authenticated application session.
                actor_eid=
                    current_user.eid,

                request_id=
                    _browser_request_id(
                        request
                    ),
            )
        )

    except Exception as exc:
        _raise_pm_forecast_proxy_error(
            exc
        )



# Completed-project bid relationships are a distinct authorized action;
# the financial closeout itself remains read-only.
@app.get("/api/completed-projects/{job_list_id}/originating-bid")
def completed_originating_bid_proxy(
    job_list_id: int = FastAPIPath(..., ge=1),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_completed_workspace_access(current_user)
    try:
        return get_completed_project_originating_bid(job_list_id)
    except Exception as exc:
        _raise_pm_forecast_proxy_error(exc)


@app.get("/api/completed-projects/{job_list_id}/bid-candidates")
def completed_bid_candidates_proxy(
    request: Request,
    job_list_id: int = FastAPIPath(..., ge=1),
    search: str | None = FastAPIQuery(default=None, max_length=100),
    limit: int = FastAPIQuery(default=15, ge=1, le=50),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_completed_workspace_access(current_user)
    _require_bid_link_editor(current_user)
    try:
        return get_completed_project_bid_candidates(
            job_list_id,
            actor_eid=current_user.eid,
            request_id=_browser_request_id(request),
            search=search,
            limit=limit,
        )
    except Exception as exc:
        _raise_pm_forecast_proxy_error(exc)


@app.post("/api/completed-projects/{job_list_id}/originating-bid")
async def completed_link_originating_bid_proxy(
    request: Request,
    job_list_id: int = FastAPIPath(..., ge=1),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_completed_workspace_access(current_user)
    _require_bid_link_editor(current_user)
    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail="invalid_json_body") from exc
    if (not isinstance(payload, dict)
        or set(payload.keys()) != {"originalBidLogId"}
        or not isinstance(payload.get("originalBidLogId"), int)
        or isinstance(payload["originalBidLogId"], bool)
        or payload["originalBidLogId"] <= 0):
        raise HTTPException(
            status_code=400, detail="invalid_originating_bid_link_payload",
        )
    try:
        return link_completed_project_originating_bid(
            job_list_id,
            payload["originalBidLogId"],
            actor_eid=current_user.eid,
            request_id=_browser_request_id(request),
        )
    except Exception as exc:
        _raise_pm_forecast_proxy_error(exc)


@app.get(
    "/api/completed-projects"
)
def completed_projects(
    fresh: bool = FastAPIQuery(default=False),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_completed_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_completed_projects(fresh=fresh),
            current_user,
        )

    except Exception as exc:
        _raise_projected_billings_error(
            exc
        )


@app.get("/api/completed-projects/monthly")
def completed_projects_monthly_bulk(
    start_month: date = FastAPIQuery(..., alias="startMonth"),
    end_month: date = FastAPIQuery(..., alias="endMonth"),
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_completed_workspace_access(current_user)
    month_count = (
        (end_month.year - start_month.year) * 12
        + end_month.month - start_month.month + 1
    )
    if (
        start_month.day != 1 or end_month.day != 1
        or not 1 <= month_count <= 36
    ):
        raise HTTPException(
            status_code=422,
            detail="completed_monthly_range_invalid",
        )
    try:
        return _role_scoped_financial_payload(
            get_completed_projects_monthly_bulk(start_month, end_month),
            current_user,
        )
    except Exception as exc:
        _raise_projected_billings_error(exc)


@app.get(
    (
        "/api/completed-projects/"
        "{job_list_id}/monthly"
    )
)
def completed_project_monthly(
    job_list_id: int = FastAPIPath(
        ...,
        ge=1,
    ),
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_completed_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_completed_project_monthly(
                job_list_id
            ),
            current_user,
        )

    except Exception as exc:
        _raise_projected_billings_error(
            exc
        )


@app.get(
    "/api/project-accountability"
)
def project_accountability(
    current_user: CurrentUser = Depends(
        get_current_user
    ),
):
    _require_completed_workspace_access(current_user)

    try:
        return _role_scoped_financial_payload(
            get_project_close_accountability(),
            current_user,
        )

    except Exception as exc:
        _raise_projected_billings_error(
            exc
        )


FRONTEND_DIST = (
    Path(__file__).resolve().parents[2]
    / "frontend"
    / "dist"
)

assets_dir = (
    FRONTEND_DIST
    / "assets"
)

if assets_dir.exists():
    app.mount(
        "/assets",
        StaticFiles(
            directory=assets_dir
        ),
        name="assets",
    )


@app.get(
    "/gong-favicon.png",
    include_in_schema=False,
)
def gong_favicon():
    favicon_file = (
        FRONTEND_DIST
        / "gong-favicon.png"
    )

    if not favicon_file.exists():
        raise HTTPException(
            status_code=404,
            detail="favicon_not_found",
        )

    response = FileResponse(
        favicon_file,
        media_type="image/png",
    )

    response.headers[
        "Cache-Control"
    ] = "public, max-age=86400"

    return response


# AP4F authoring must be registered before the SPA catch-all.
from .project_setup_authoring import router as project_setup_authoring_router
app.include_router(project_setup_authoring_router)
from .unnumbered_project_editor import router as unnumbered_project_editor_router
app.include_router(unnumbered_project_editor_router)
from .project_additional_members import router as project_additional_members_router
app.include_router(project_additional_members_router)


@app.get(
    "/{full_path:path}",
    include_in_schema=False,
)
def frontend(
    full_path: str,
):
    if full_path.startswith(
        "api/"
    ):
        return JSONResponse(
            status_code=404,
            content={
                "detail":
                    "not_found"
            },
        )

    index_file = (
        FRONTEND_DIST
        / "index.html"
    )

    if not index_file.exists():
        raise HTTPException(
            status_code=503,
            detail="frontend_not_built",
        )

    response = FileResponse(
        index_file
    )

    # Never retain a stale SPA bootstrap across deployments.
    # Vite's hashed assets are cached separately under /assets/.
    response.headers[
        "Cache-Control"
    ] = "no-store, max-age=0"

    response.headers[
        "Pragma"
    ] = "no-cache"

    response.headers[
        "Expires"
    ] = "0"

    return response
