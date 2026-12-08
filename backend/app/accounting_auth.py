from __future__ import annotations

from dataclasses import dataclass
from time import time
from copy import deepcopy
from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException, Request, status

from .config import get_settings
from . import auth as bid_auth
from .accounting_api import (
    AccountingAccessUser,
    DataAPIConfigurationError,
    DataAPIEdgeRejected,
    DataAPIIdentityConflict,
    DataAPIInvalidResponse,
    DataAPIServiceAuthRejected,
    DataAPISQLCapacityUnavailable,
    DataAPISQLUnavailable,
    DataAPIUnavailable,
    DataAPIUserNotFound,
    resolve_accounting_user,
)


settings = get_settings()


@dataclass(frozen=True)
class CurrentUser:
    eid: int
    it_user_id: int
    display_name: str
    app_role: str
    microsoft_username: str | None
    entra_object_id: str
    tenant_id: str

    def to_public_dict(self) -> dict:
        return {
            "eid": self.eid,
            "itUserId": self.it_user_id,
            "displayName": self.display_name,
            "appRole": self.app_role,
            "microsoftUsername": self.microsoft_username,
            "authMode": settings.auth_mode,
        }


def _from_access_user(
    access: AccountingAccessUser,
    *,
    tenant_id: str,
    microsoft_username: str | None,
) -> CurrentUser:
    return CurrentUser(
        eid=access.eid,
        it_user_id=access.it_user_id,
        display_name=access.display_name,
        app_role=access.app_role,
        microsoft_username=(
            microsoft_username
            or access.microsoft_username
        ),
        entra_object_id=access.entra_object_id,
        tenant_id=tenant_id,
    )


def _normalize_object_id(value: str) -> str:
    try:
        return str(UUID(value.strip()))
    except (ValueError, TypeError, AttributeError) as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="invalid_entra_object_id",
        ) from exc


def _resolve_access_user(object_id: str) -> AccountingAccessUser:
    try:
        return resolve_accounting_user(object_id)
    except DataAPIUserNotFound as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="accounting_user_not_authorized",
        ) from exc
    except DataAPIIdentityConflict as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="accounting_identity_conflict",
        ) from exc
    except DataAPIEdgeRejected as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="data_api_cloudflare_access_rejected",
        ) from exc
    except DataAPIServiceAuthRejected as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="data_api_accounting_service_auth_rejected",
        ) from exc
    except DataAPISQLCapacityUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="sql_capacity_unavailable",
        ) from exc
    except DataAPISQLUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="sql_unavailable",
        ) from exc
    except DataAPIConfigurationError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="data_api_not_configured",
        ) from exc
    except DataAPIInvalidResponse as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="invalid_data_api_identity_response",
        ) from exc
    except DataAPIUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="data_api_unavailable",
        ) from exc


def resolve_dev_user() -> CurrentUser:
    """
    Local-only authentication bypass.

    Microsoft interactive login is skipped, but the configured server-side
    Entra Object ID is still resolved through the real Accounting access API.
    This preserves the real Riggs EID, IT user ID, display name, and app role.
    """

    normalized_object_id = _normalize_object_id(
        settings.dev_auth_entra_object_id
    )

    access = _resolve_access_user(normalized_object_id)

    return _from_access_user(
        access,
        tenant_id="development",
        microsoft_username=access.microsoft_username,
    )


def resolve_entra_user(identity: dict) -> CurrentUser:
    """
    Validate the trusted OpenID Connect identity produced by Authlib and then
    resolve it to an active Riggs user through the Accounting access endpoint.

    The browser never supplies the trusted oid used here.
    """

    tenant_id = str(identity.get("tid") or "").strip()
    configured_tenant_id = settings.entra_tenant_id.strip()

    if (
        not tenant_id
        or not configured_tenant_id
        or tenant_id.lower() != configured_tenant_id.lower()
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="entra_tenant_not_authorized",
        )

    object_id = str(identity.get("oid") or "").strip()
    normalized_object_id = _normalize_object_id(object_id)

    microsoft_username = None

    for claim_name in (
        "preferred_username",
        "email",
        "upn",
    ):
        value = str(identity.get(claim_name) or "").strip()
        if value:
            microsoft_username = value
            break

    access = _resolve_access_user(normalized_object_id)

    return _from_access_user(
        access,
        tenant_id=tenant_id,
        microsoft_username=microsoft_username,
    )



# Shared signed session contains identity only; roles are resolved on every request.
def module_enabled():
    return bool(getattr(settings, "accounting_module_enabled", False))


def principal_key(user):
    return [user.eid, user.it_user_id, str(UUID(user.entra_object_id))]


def verify_pin(request, user):
    pin = request.session.get("portal_principal")
    if pin is not None and pin != principal_key(user):
        raise HTTPException(403, "portal_identity_conflict")


def optional_accounting_user(bid_user, identity=None):
    """Navigation discovery only; never used to authorize a ticket request."""
    if not module_enabled():
        return None
    try:
        user = resolve_dev_user() if settings.auth_mode == "dev" else resolve_entra_user(identity or {})
    except HTTPException:
        return None
    if bid_user is not None and principal_key(user) != principal_key(bid_user):
        return None
    return user


def _accounting_user(request: Request, *, touch: bool):
    if not module_enabled():
        raise HTTPException(404, "accounting_module_disabled")
    if settings.auth_mode == "dev":
        user = resolve_dev_user()
        # Dev resolves real roles; project writes remain Entra-only.
        try:
            bid = bid_auth.resolve_dev_user()
        except HTTPException as exc:
            if exc.detail == "bid_log_identity_conflict":
                raise HTTPException(403, "portal_identity_conflict") from None
        else:
            if principal_key(user) != principal_key(bid):
                raise HTTPException(403, "portal_identity_conflict")
        return user
    if not settings.entra_configured:
        raise HTTPException(503, "entra_not_configured")
    identity = request.session.get("entra_identity")
    if not identity:
        raise HTTPException(401, "authentication_required")
    bid_auth._enforce_session_revision(request)
    if not isinstance(identity, dict):
        raise HTTPException(401, "invalid_session")
    snapshot = deepcopy(request.session)
    bid_auth._enforce_idle_timeout(request, touch_activity=touch)
    user = resolve_entra_user(identity)
    # Older Bid-only cookies must be upgraded by /api/auth/me or a fresh login.
    if request.session.get("portal_principal") is None:
        raise HTTPException(401, "application_updated")
    verify_pin(request, user)
    if not touch and request.session == snapshot:
        request.state.passive_read_session_snapshot = snapshot
    return user


def get_current_user(request: Request) -> CurrentUser:
    # List/read polling is passive except an explicit interactive module entry.
    return _accounting_user(request, touch=request.method != "GET" or request.url.path == "/api/accounting/me")


def get_current_user_for_usage(request: Request) -> CurrentUser:
    return _accounting_user(request, touch=False)


def optional_bid_user(request, accounting_user):
    try:
        user = (bid_auth.resolve_dev_user() if settings.auth_mode == "dev" else
                bid_auth.resolve_entra_user(request.session.get("entra_identity") or {}))
    except HTTPException:
        return None
    if principal_key(user) != principal_key(accounting_user):
        return None
    return user if user.app_role in {"ADMIN", "MANAGEMENT_ADMIN", "OPERATIONS", "VIEWER"} else None


def login_accounting_user(identity, bid_user, bid_error):
    """An unavailable/absent domain is not authorization for it. A known identity
    conflict denies login; a valid Accounting-only identity can enter its module."""
    if not module_enabled():
        return None
    if bid_error is not None and not (bid_error.detail == "bid_log_user_not_authorized" or bid_error.status_code >= 500):
        raise bid_error
    try:
        account = resolve_entra_user(identity)
    except HTTPException as exc:
        if bid_user is not None and exc.detail != "accounting_identity_conflict":
            return None
        raise
    if bid_user is not None and principal_key(account) != principal_key(bid_user):
        raise HTTPException(403, "portal_identity_conflict")
    return account
