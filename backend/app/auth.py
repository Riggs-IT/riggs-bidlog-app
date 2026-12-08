from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass
import re
from time import time
from typing import Annotated
from uuid import UUID

from fastapi import (
    Depends,
    HTTPException,
    Request,
    status,
)

from .config import get_settings
from .data_api import (
    BidLogAccessUser,
    DataAPIConfigurationError,
    DataAPIEdgeRejected,
    DataAPIIdentityConflict,
    DataAPIInvalidResponse,
    DataAPIServiceAuthRejected,
    DataAPISQLCapacityUnavailable,
    DataAPISQLUnavailable,
    DataAPIUnavailable,
    DataAPIUserNotFound,
    resolve_bid_log_user,
)


settings = get_settings()


@dataclass(frozen=True)
class CurrentUser:
    eid: int
    it_user_id: int
    display_name: str
    app_role: str
    employee_trade: str | None
    can_edit_billing: bool
    billing_access_source: str | None
    microsoft_username: str | None
    entra_object_id: str
    tenant_id: str

    def to_public_dict(self) -> dict:
        return {
            "eid": self.eid,
            "itUserId": self.it_user_id,
            "displayName": self.display_name,
            "appRole": self.app_role,
            "employeeTrade": self.employee_trade,
            "canEditBilling": (
                self.can_edit_billing
            ),
            "billingAccessSource": (
                self.billing_access_source
            ),
            "microsoftUsername":
                self.microsoft_username,
            "authMode":
                settings.auth_mode,
        }


def _from_access_user(
    access: BidLogAccessUser,
    *,
    tenant_id: str,
    microsoft_username: str | None,
) -> CurrentUser:

    return CurrentUser(
        eid=access.eid,
        it_user_id=access.it_user_id,
        display_name=access.display_name,
        app_role=access.app_role,
        employee_trade=access.employee_trade,
        can_edit_billing=(
            access.can_edit_billing
        ),
        billing_access_source=(
            access.billing_access_source
        ),
        microsoft_username=(
            microsoft_username
            or access.microsoft_username
        ),
        entra_object_id=access.entra_object_id,
        tenant_id=tenant_id,
    )


def _normalize_oid(value: str) -> str:
    try:
        return str(
            UUID(value.strip())
        )

    except (
        ValueError,
        TypeError,
        AttributeError,
    ) as exc:

        raise HTTPException(
            status_code=401,
            detail="invalid_entra_object_id",
        ) from exc


def _resolve_access_user(
    object_id: str,
) -> BidLogAccessUser:

    try:
        return resolve_bid_log_user(
            object_id
        )

    except DataAPIUserNotFound as exc:
        raise HTTPException(
            status_code=403,
            detail="bid_log_user_not_authorized",
        ) from exc

    except DataAPIIdentityConflict as exc:
        raise HTTPException(
            status_code=403,
            detail="bid_log_identity_conflict",
        ) from exc

    except DataAPIEdgeRejected as exc:
        raise HTTPException(
            status_code=503,
            detail="data_api_cloudflare_access_rejected",
        ) from exc

    except DataAPIServiceAuthRejected as exc:
        raise HTTPException(
            status_code=503,
            detail="data_api_bid_log_service_auth_rejected",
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
            detail="invalid_data_api_identity_response",
        ) from exc

    except DataAPIUnavailable as exc:
        raise HTTPException(
            status_code=503,
            detail="data_api_unavailable",
        ) from exc


def resolve_dev_user() -> CurrentUser:
    object_id = _normalize_oid(
        settings.dev_auth_entra_object_id
    )

    access = _resolve_access_user(
        object_id
    )

    return _from_access_user(
        access,
        tenant_id="development",
        microsoft_username=(
            access.microsoft_username
        ),
    )


def resolve_entra_user(
    identity: dict,
) -> CurrentUser:

    tenant_id = str(
        identity.get("tid")
        or ""
    ).strip()

    configured_tenant = (
        settings.entra_tenant_id
        .strip()
    )

    if (
        not tenant_id
        or not configured_tenant
        or tenant_id.lower()
        != configured_tenant.lower()
    ):
        raise HTTPException(
            status_code=403,
            detail="entra_tenant_not_authorized",
        )

    object_id = _normalize_oid(
        str(
            identity.get("oid")
            or ""
        )
    )

    microsoft_username = None

    for claim in (
        "preferred_username",
        "email",
        "upn",
    ):
        value = str(
            identity.get(claim)
            or ""
        ).strip()

        if value:
            microsoft_username = value
            break

    access = _resolve_access_user(
        object_id
    )

    return _from_access_user(
        access,
        tenant_id=tenant_id,
        microsoft_username=microsoft_username,
    )


def _enforce_session_revision(
    request: Request,
) -> None:

    session_revision = str(
        request.session.get(
            "session_revision"
        )
        or ""
    ).strip()

    if (
        session_revision
        != settings.session_revision
    ):
        request.session.clear()

        raise HTTPException(
            status_code=401,
            detail="application_updated",
        )


def _enforce_idle_timeout(
    request: Request,
    *,
    touch_activity: bool = True,
) -> None:

    now = int(time())

    last_activity = (
        request.session.get(
            "last_activity_at"
        )
    )

    if last_activity is not None:
        try:
            idle_seconds = (
                now
                - int(last_activity)
            )

        except (
            TypeError,
            ValueError,
        ):
            request.session.clear()

            raise HTTPException(
                status_code=401,
                detail="invalid_session",
            )

        if (
            idle_seconds
            > settings.session_idle_timeout_seconds
        ):
            request.session.clear()

            raise HTTPException(
                status_code=401,
                detail="session_inactive_timeout",
            )

    if not touch_activity and last_activity is None:
        request.session.clear()
        raise HTTPException(status_code=401, detail="invalid_session")

    if touch_activity:
        request.session["last_activity_at"] = now


_PASSIVE_READ_PATHS = frozenset({
    "/api/projected-billings/current-projects",
    "/api/projected-billings/current-projects/monthly",
    "/api/projected-billings/current-projects/primary-projection",
    "/api/projected-billings/dashboard-cache/status",
    "/api/admin/overview",
    "/api/admin/pm-forecast-deadline",
    "/api/admin/terminal-incidents",
    "/api/admin/presence",
    "/api/admin/leaderboard",
    "/api/admin/power-platform/status",
    "/api/admin/queue-events",
    "/api/admin/source-evidence",
    # Navigation revalidation never counts as human activity. Exact GET paths
    # only; capabilities, signed identity and idle expiry are still enforced.
    "/api/bid-log/active",
    "/api/bid-log/outcomes",
    "/api/bid-log/reference/general-contractors",
    "/api/bid-log/reference/pm-badges",
    "/api/active-projects",
    "/api/project-setups/ops/awaiting-information",
    "/api/project-setups/authoring/identities",
    "/api/projects/completed-directory",
    "/api/completed-projects",
    "/api/projected-billings/active-bids/dashboard",
    "/api/pm-forecast/portfolio-balance",
    "/api/pm-forecast/attention",
    "/api/pm-forecast/schedule-review",
    "/api/pm-forecast/schedule-review/attention",
    "/api/originating-bid/attention",
})
_PASSIVE_PROJECT_SETUP_DRAFT_PATH = re.compile(
    r"/api/project-setups/drafts/"
    r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
    r"(?:/readiness)?"
)
_PASSIVE_SETUP_AWARD_CONTEXT_PATH = re.compile(r"/api/project-setups/authoring/awards/[1-9][0-9]*")
_PASSIVE_JIS_ATOMIC_STATUS_PATH = re.compile(r"/api/project-setups/jis/numbered/[1-9][0-9]*/atomic/status")
_PASSIVE_PM_PATH = re.compile(
    r"/api/current-projects/[1-9][0-9]*/pm-forecast"
    r"(?:/policy|/history(?:/[1-9][0-9]*)?)?"
)


def is_passive_freshness_read(request: Request) -> bool:
    # This header only SUPPRESSES an activity update. It never supplies identity
    # or bypasses session revision, expiry, access resolution, or route guards.
    return (
        request.method == "GET"
        and request.headers.get("X-Riggs-Passive-Read") == "1"
        and (request.url.path in _PASSIVE_READ_PATHS
             or _PASSIVE_PM_PATH.fullmatch(request.url.path) is not None
             or _PASSIVE_JIS_ATOMIC_STATUS_PATH.fullmatch(request.url.path) is not None
             or _PASSIVE_PROJECT_SETUP_DRAFT_PATH.fullmatch(request.url.path) is not None
             or _PASSIVE_SETUP_AWARD_CONTEXT_PATH.fullmatch(request.url.path) is not None)
    )


def suppress_unchanged_passive_cookie(request: Request, response, cookie_name: str) -> None:
    snapshot = getattr(request.state, "passive_read_session_snapshot", None)
    if snapshot is None or response.status_code == 401 or request.session != snapshot:
        return
    # SessionMiddleware may re-sign an unchanged session on every response.
    # An old polling response must not replace a more recent human-activity
    # cookie (or resurrect it after logout). Clear/revision-failure cookies stay.
    prefix = (cookie_name + "=").encode("ascii")
    response.raw_headers[:] = [
        (name, value) for name, value in response.raw_headers
        if not (name.lower() == b"set-cookie" and value.startswith(prefix))
    ]


def get_current_user(
    request: Request,
) -> CurrentUser:

    if settings.auth_mode == "dev":
        return resolve_dev_user()

    if not settings.entra_configured:
        raise HTTPException(
            status_code=503,
            detail="entra_not_configured",
        )

    identity = request.session.get(
        "entra_identity"
    )

    if identity:
        _enforce_session_revision(
            request
        )

    if not identity:
        raise HTTPException(
            status_code=401,
            detail="authentication_required",
        )

    if not isinstance(
        identity,
        dict,
    ):
        request.session.clear()

        raise HTTPException(
            status_code=401,
            detail="invalid_session",
        )

    passive = is_passive_freshness_read(request)
    snapshot = deepcopy(request.session) if passive else None
    _enforce_idle_timeout(request, touch_activity=not passive)
    user = resolve_entra_user(identity)
    pin = request.session.get("portal_principal")
    if pin is not None and pin != [user.eid, user.it_user_id, user.entra_object_id]:
        raise HTTPException(403, "portal_identity_conflict")
    if passive and request.session == snapshot:
        request.state.passive_read_session_snapshot = snapshot
    return user


AuthenticatedUser = Annotated[
    CurrentUser,
    Depends(get_current_user),
]


# Deliberately separate from the business ADMIN / MANAGEMENT_ADMIN profiles.
# A server-pinned OID is required in addition to current RiggsDataHub EID
# resolution, the signed Entra session, tenant, and active BID_LOG role.
def _uuid_or_none(value: object) -> UUID | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = UUID(value.strip())
        return parsed if parsed.int else None
    except (ValueError, TypeError, AttributeError):
        return None


def can_view_administration(
    user: CurrentUser,
    signed_entra_identity: object,
) -> bool:
    if settings.auth_mode != "entra" or not settings.entra_configured:
        return False

    # Exactly two approved, immutable Riggs identities. MANAGEMENT_ADMIN alone
    # never confers access, and Rodney's business/financial role is unchanged.
    role = user.app_role.strip().upper()
    if (user.eid, role) == (2021, "ADMIN"):
        configured_pin = _uuid_or_none(settings.admin_owner_entra_object_id)
    elif (user.eid, role) == (176, "MANAGEMENT_ADMIN"):
        configured_pin = _uuid_or_none(
            getattr(settings, "admin_secondary_entra_object_id", "")
        )
    else:
        return False

    if not isinstance(signed_entra_identity, dict):
        return False

    configured_tenant = _uuid_or_none(settings.entra_tenant_id)
    current_oid = _uuid_or_none(user.entra_object_id)
    session_oid = _uuid_or_none(signed_entra_identity.get("oid"))
    current_tenant = _uuid_or_none(user.tenant_id)
    session_tenant = _uuid_or_none(signed_entra_identity.get("tid"))

    # Missing/invalid configuration, any identity disagreement, and a
    # different tenant all deny. The regular get_current_user() resolver
    # independently requires SQL's Entra OID to equal the validated OID.
    return bool(
        configured_pin is not None
        and configured_tenant is not None
        and configured_pin == current_oid == session_oid
        and configured_tenant == current_tenant == session_tenant
    )


def require_administration_owner(
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
) -> CurrentUser:
    if not can_view_administration(
        current_user, request.session.get("entra_identity")
    ):
        raise HTTPException(
            status_code=403,
            detail="administration_not_authorized",
        )
    return current_user
