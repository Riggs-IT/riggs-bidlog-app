from __future__ import annotations

import json
import atexit
from dataclasses import dataclass
import logging
from time import perf_counter
from typing import Callable
from datetime import date
from uuid import UUID, uuid4

import httpx

from .config import get_settings


settings = get_settings()

# Deliberately log only a controlled operation name, timing, status, and
# exception type. Never log actor IDs, bearer tokens, Cloudflare headers,
# cookies, request JSON, or whole URLs/query strings.
_UPSTREAM_LOG = logging.getLogger("riggs_bid_log.upstream")
_SLOW_UPSTREAM_MS = 1000.0


def _timed_data_api_request(
    operation: str,
    send: Callable[[], httpx.Response],
) -> httpx.Response:
    started = perf_counter()
    try:
        response = send()
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        elapsed_ms = (perf_counter() - started) * 1000.0
        _UPSTREAM_LOG.warning(
            "data_api_upstream operation=%s outcome=%s exception=%s elapsed_ms=%.1f",
            operation,
            "timeout" if isinstance(exc, httpx.TimeoutException) else "transport_error",
            type(exc).__name__,
            elapsed_ms,
        )
        raise

    elapsed_ms = (perf_counter() - started) * 1000.0
    if elapsed_ms >= _SLOW_UPSTREAM_MS or response.status_code >= 500:
        _UPSTREAM_LOG.warning(
            "data_api_upstream operation=%s outcome=response http_status=%s elapsed_ms=%.1f",
            operation,
            response.status_code,
            elapsed_ms,
        )
    return response


class DataAPIError(Exception):
    pass


class DataAPIConfigurationError(DataAPIError):
    pass


class DataAPIEdgeRejected(DataAPIError):
    pass


class DataAPIServiceAuthRejected(DataAPIError):
    pass


class DataAPIUserNotFound(DataAPIError):
    pass


class DataAPIIdentityConflict(DataAPIError):
    pass


class DataAPIProjectSetupDisabled(DataAPIError):
    """AP4C read gate is off; not a missing project."""


class DataAPIProjectSetupServiceUnavailable(DataAPIError):
    """Bid Log machine-service authentication flag for AP4C is off."""


class DataAPIProjectSetupOpsDiscoveryDisabled(DataAPIError):
    """AP4E Ops discovery is independently default-off."""


class DataAPIResourceNotFound(DataAPIError):
    pass


class DataAPISQLCapacityUnavailable(DataAPIError):
    pass


class DataAPISQLUnavailable(DataAPIError):
    pass


class DataAPIUnavailable(DataAPIError):
    pass


class DataAPISharedRefreshRateLimited(DataAPIError):
    def __init__(self, retry_after_seconds: int):
        self.retry_after_seconds = retry_after_seconds
        super().__init__("Shared dashboard cache refresh is rate limited.")


class DataAPIInvalidResponse(DataAPIError):
    pass


class DataAPIRequestRejected(DataAPIError):
    def __init__(
        self,
        status_code: int,
        detail: str,
    ):
        super().__init__(
            f"Riggs Data API rejected request: "
            f"HTTP {status_code} {detail}"
        )

        self.status_code = status_code
        self.detail = detail


@dataclass(frozen=True)
class BidLogAccessUser:
    eid: int
    it_user_id: int
    display_name: str
    microsoft_username: str | None
    entra_object_id: str
    app_role: str
    employee_trade: str | None
    can_edit_billing: bool
    billing_access_source: str | None


def _build_http_client() -> httpx.Client:
    timeout = httpx.Timeout(
        connect=settings.data_api_connect_timeout_seconds,
        read=settings.data_api_read_timeout_seconds,
        write=settings.data_api_read_timeout_seconds,
        pool=settings.data_api_connect_timeout_seconds,
    )

    limits = httpx.Limits(
        max_connections=20,
        max_keepalive_connections=10,
        keepalive_expiry=30.0,
    )

    return httpx.Client(
        base_url=(
            settings.data_api_base_url
            .strip()
            .rstrip("/")
        ),
        timeout=timeout,
        limits=limits,
        headers={
            "Accept": "application/json",
            "User-Agent":
                f"riggs-bid-log/{settings.app_version}",
        },
        follow_redirects=False,
    )


_http_client: httpx.Client | None = None


def _get_http_client() -> httpx.Client:
    global _http_client

    if not settings.data_api_base_configured:
        raise DataAPIConfigurationError(
            "Riggs Data API base URL is not configured."
        )

    if _http_client is None:
        _http_client = _build_http_client()

    return _http_client


def _close_http_client() -> None:
    global _http_client

    if _http_client is not None:
        _http_client.close()
        _http_client = None


atexit.register(_close_http_client)


def _request_headers(
    *,
    include_service_auth: bool,
    request_id: str | None = None,
    actor_eid: int | None = None,
    user_bearer_token: str | None = None,
    delegated_session_id: str | None = None,
) -> dict[str, str]:

    headers = {
        "X-Request-ID": (
            request_id
            or str(uuid4())
        ),
    }

    if actor_eid is not None:
        headers[
            "X-Riggs-User-EID"
        ] = str(
            actor_eid
        )

    if user_bearer_token is not None:
        bearer_token = (
            user_bearer_token
            .strip()
        )

        if not bearer_token:
            raise DataAPIConfigurationError(
                "Delegated Microsoft user token is empty."
            )

        headers[
            "Authorization"
        ] = (
            f"Bearer {bearer_token}"
        )

    if delegated_session_id is not None:
        session_id = (
            delegated_session_id
            .strip()
        )

        if not session_id:
            raise DataAPIConfigurationError(
                "Delegated Data API session ID is empty."
            )

        headers[
            "X-Riggs-Delegated-Session"
        ] = session_id

    cf_id = (
        settings.data_api_cf_access_client_id
        .strip()
    )

    cf_secret = (
        settings.data_api_cf_access_client_secret
        .strip()
    )

    if cf_id or cf_secret:
        if not (cf_id and cf_secret):
            raise DataAPIConfigurationError(
                "Cloudflare Access credentials are "
                "partially configured."
            )

        headers[
            "CF-Access-Client-Id"
        ] = cf_id

        headers[
            "CF-Access-Client-Secret"
        ] = cf_secret

    if include_service_auth:
        token = (
            settings.data_api_client_token
            .strip()
        )

        if not token:
            raise DataAPIConfigurationError(
                "Bid Log Data API client token "
                "is not configured."
            )

        headers[
            "X-Riggs-Client-Token"
        ] = token

    return headers


def _detail(
    response: httpx.Response,
) -> str | None:

    try:
        payload = response.json()
    except ValueError:
        return None

    if not isinstance(payload, dict):
        return None

    value = payload.get("detail")

    return (
        str(value)
        if value is not None
        else None
    )


def _raise_common_failure(
    response: httpx.Response,
    *,
    operation: str,
) -> None:

    if response.status_code in {
        301,
        302,
        303,
        307,
        308,
        403,
    }:
        raise DataAPIEdgeRejected(
            f"Cloudflare Access rejected {operation}."
        )

    detail = _detail(response)

    if response.status_code == 401:
        if detail is None:
            raise DataAPIEdgeRejected(
                f"Cloudflare Access rejected {operation}."
            )

        raise DataAPIServiceAuthRejected(
            "Riggs Data API rejected Bid Log "
            f"service authentication during {operation}."
        )

    if response.status_code == 503:
        if detail == "sql_capacity_unavailable":
            raise DataAPISQLCapacityUnavailable()

        if detail == "sql_unavailable":
            raise DataAPISQLUnavailable()

        raise DataAPIUnavailable(
            f"Riggs Data API returned HTTP 503 "
            f"during {operation}."
        )

    if response.status_code >= 500:
        raise DataAPIUnavailable(
            f"Riggs Data API returned HTTP "
            f"{response.status_code} during {operation}."
        )


def _json_object(
    response: httpx.Response,
    *,
    operation: str,
) -> dict:

    try:
        payload = response.json()
    except ValueError as exc:
        raise DataAPIInvalidResponse(
            f"Invalid JSON during {operation}."
        ) from exc

    if not isinstance(payload, dict):
        raise DataAPIInvalidResponse(
            f"Invalid response structure during {operation}."
        )

    return payload


def _json_object_list(
    response: httpx.Response,
    *,
    operation: str,
) -> list[dict]:

    try:
        payload = response.json()
    except ValueError as exc:
        raise DataAPIInvalidResponse(
            f"Invalid JSON during {operation}."
        ) from exc

    if not isinstance(payload, list):
        raise DataAPIInvalidResponse(
            f"Invalid response structure during {operation}."
        )

    if not all(
        isinstance(item, dict)
        for item in payload
    ):
        raise DataAPIInvalidResponse(
            f"Invalid item structure during {operation}."
        )

    return payload


def _get_service_response(
    path: str,
    *,
    operation: str,
    params: dict | None = None,
    resource_not_found: bool = False,
    timeout: httpx.Timeout | None = None,
) -> httpx.Response:

    try:
        response = _timed_data_api_request(
            operation,
            lambda: _get_http_client().get(
                path,
                params=params,
                headers=_request_headers(
                    include_service_auth=True,
                ),
                **({"timeout": timeout} if timeout is not None else {}),
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            f"Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            f"Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc

    if (
        resource_not_found
        and response.status_code == 404
    ):
        raise DataAPIResourceNotFound()

    _raise_common_failure(
        response,
        operation=operation,
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            f"Unexpected Riggs Data API response "
            f"during {operation}."
        )

    return response


def check_data_api_ready() -> dict:
    try:
        response = _get_http_client().get(
            "/ready",
            headers=_request_headers(
                include_service_auth=False,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API readiness request timed out."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API."
        ) from exc

    _raise_common_failure(
        response,
        operation="readiness check",
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected readiness response."
        )

    payload = _json_object(
        response,
        operation="readiness check",
    )

    if (
        payload.get("status") != "ok"
        or payload.get("sql") != "connected"
    ):
        raise DataAPIInvalidResponse(
            "Riggs Data API is not healthy."
        )

    return payload


def resolve_bid_log_user(
    entra_object_id: str,
) -> BidLogAccessUser:

    try:
        normalized_oid = str(
            UUID(entra_object_id)
        )

    except (
        ValueError,
        TypeError,
        AttributeError,
    ) as exc:

        raise DataAPIInvalidResponse(
            "Invalid Entra Object ID."
        ) from exc

    try:
        response = _timed_data_api_request(
            "Bid Log identity resolution",
            lambda: _get_http_client().post(
                "/v1/access/bid-log/resolve",
                json={
                    "entraObjectId": normalized_oid,
                },
                headers=_request_headers(
                    include_service_auth=True,
                ),
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Bid Log identity request timed out."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API."
        ) from exc

    if response.status_code == 404:
        raise DataAPIUserNotFound()

    if response.status_code == 409:
        raise DataAPIIdentityConflict()

    _raise_common_failure(
        response,
        operation="Bid Log identity resolution",
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Bid Log identity response."
        )

    payload = _json_object(
        response,
        operation="Bid Log identity resolution",
    )

    try:
        eid = int(payload["eid"])
        it_user_id = int(payload["itUserId"])

        display_name = str(
            payload["displayName"]
        ).strip()

        returned_oid = str(
            UUID(
                str(
                    payload[
                        "entraObjectId"
                    ]
                )
            )
        )

        app_role = str(
            payload["appRole"]
        ).strip().upper()

        username_value = (
            payload.get(
                "microsoftUsername"
            )
        )

        microsoft_username = (
            str(username_value).strip()
            if username_value
            else None
        )

        employee_trade_value = (
            payload.get(
                "employeeTrade"
            )
        )

        employee_trade = (
            str(employee_trade_value)
            .strip()
            .upper()
            if employee_trade_value
            else None
        )

        can_edit_billing_value = (
            payload["canEditBilling"]
        )

        if not isinstance(
            can_edit_billing_value,
            bool,
        ):
            raise TypeError(
                "canEditBilling must be boolean"
            )

        can_edit_billing = (
            can_edit_billing_value
        )

        billing_access_source_value = (
            payload.get(
                "billingAccessSource"
            )
        )

        billing_access_source = (
            str(
                billing_access_source_value
            )
            .strip()
            .upper()
            if billing_access_source_value
            else None
        )

    except (
        KeyError,
        TypeError,
        ValueError,
        AttributeError,
    ) as exc:

        raise DataAPIInvalidResponse(
            "Bid Log identity response has "
            "invalid required fields."
        ) from exc

    if (
        eid <= 0
        or it_user_id <= 0
        or not display_name
        or not app_role
    ):
        raise DataAPIInvalidResponse(
            "Bid Log identity response has "
            "invalid values."
        )

    if returned_oid != normalized_oid:
        raise DataAPIInvalidResponse(
            "Bid Log identity response returned "
            "a different Entra Object ID."
        )

    return BidLogAccessUser(
        eid=eid,
        it_user_id=it_user_id,
        display_name=display_name,
        microsoft_username=microsoft_username,
        entra_object_id=returned_oid,
        app_role=app_role,
        employee_trade=employee_trade,
        can_edit_billing=can_edit_billing,
        billing_access_source=(
            billing_access_source
        ),
    )


def create_bid_log_delegated_session(
    *,
    user_assertion: str,
    actor_eid: int,
    request_id: str,
) -> dict:
    operation = (
        "Bid Log delegated session creation"
    )

    assertion = str(
        user_assertion
        or ""
    ).strip()

    if not assertion:
        raise DataAPIConfigurationError(
            "Microsoft Data API user token is missing."
        )

    try:
        response = _get_http_client().post(
            "/v1/bid-log/delegated/session",
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
                user_bearer_token=assertion,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API delegated-session request "
            "timed out."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            "during delegated-session creation."
        ) from exc

    detail = _detail(
        response
    )

    if response.status_code in {
        401,
        403,
    } and detail in {
        "delegated_identity_rejected",
        "bid_log_delegated_identity_mismatch",
        "missing_delegated_user_token",
    }:
        raise DataAPIRequestRejected(
            response.status_code,
            detail,
        )

    _raise_common_failure(
        response,
        operation=operation,
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            "during delegated-session creation."
        )

    payload = _json_object(
        response,
        operation=operation,
    )

    session_id = str(
        payload.get(
            "sessionId"
        )
        or ""
    ).strip()

    if not session_id:
        raise DataAPIInvalidResponse(
            "Delegated-session response did not "
            "contain a session ID."
        )

    return payload


def delete_bid_log_delegated_session(
    *,
    delegated_session_id: str,
    actor_eid: int,
    request_id: str,
) -> bool:
    operation = (
        "Bid Log delegated session deletion"
    )

    session_id = str(
        delegated_session_id
        or ""
    ).strip()

    if not session_id:
        return False

    try:
        response = _get_http_client().delete(
            "/v1/bid-log/delegated/session",
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
                delegated_session_id=session_id,
            ),
        )

    except (
        httpx.TimeoutException,
        httpx.RequestError,
    ):
        # Logout must still succeed if the bridge is unreachable.
        return False

    if response.status_code in {
        401,
        403,
    }:
        return False

    try:
        _raise_common_failure(
            response,
            operation=operation,
        )

    except DataAPIError:
        return False

    if response.status_code != 200:
        return False

    try:
        payload = _json_object(
            response,
            operation=operation,
        )

    except DataAPIError:
        return False

    return bool(
        payload.get(
            "deleted"
        )
    )


def get_bid_log_pm_badges() -> dict:
    """Small badge-only lookup; available without Projected Billings access."""
    operation = "Bid Log PM badge directory"
    response = _get_service_response(
        "/v1/bid-log/reference/pm-badges", operation=operation,
    )
    payload = _json_object(response, operation=operation)
    if not isinstance(payload.get("items"), list):
        raise DataAPIInvalidResponse("Invalid PM badge directory response")
    for item in payload["items"]:
        if not isinstance(item, dict) or not isinstance(item.get("pm"), str):
            raise DataAPIInvalidResponse("Invalid PM badge identity")
    return payload


def get_bid_log_general_contractors() -> dict:
    operation = "Bid Log general contractor reference"

    response = _get_service_response(
        "/v1/bid-log/reference/general-contractors",
        operation=operation,
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    items = payload.get("items")

    if not isinstance(items, list):
        raise DataAPIInvalidResponse(
            "General contractor reference response is missing its items list."
        )

    if payload.get("total") != len(items):
        raise DataAPIInvalidResponse(
            "General contractor reference response has an invalid total."
        )

    return payload


def _fetch_active_bids(
    *,
    bid_status: str | None = None,
    search: str | None = None,
    limit: int = 500,
    offset: int = 0,
) -> dict:
    operation = "Active Bid Log list"

    params: dict[str, object] = {
        "limit": limit,
        "offset": offset,
    }

    if bid_status is not None and bid_status.strip():
        params["status"] = bid_status.strip()

    if search is not None and search.strip():
        params["search"] = search.strip()

    response = _get_service_response(
        "/v1/bid-log/active",
        operation=operation,
        params=params,
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    if not isinstance(payload.get("items"), list):
        raise DataAPIInvalidResponse(
            "Active Bid Log response is missing its items list."
        )

    return payload


def get_active_bid_detail(
    sharepoint_item_id: int,
) -> dict:
    operation = "Active Bid Log detail"

    response = _get_service_response(
        f"/v1/bid-log/active/{sharepoint_item_id}",
        operation=operation,
        resource_not_found=True,
    )

    return _json_object(
        response,
        operation=operation,
    )


def create_active_bid(
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
    delegated_session_id: str | None = None,
) -> dict:
    operation = "Create Active Bid Log bid"

    try:
        response = _get_http_client().post(
            "/v1/bid-log/active",
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
                delegated_session_id=
                    delegated_session_id,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc

    if response.status_code in {
        401,
        400,
        403,
        422,
    }:
        detail = _detail(response)

        if detail is None:
            detail = (
                "invalid_active_bid_create"
                if response.status_code in {400, 422}
                else "active_bid_create_rejected"
            )

        raise DataAPIRequestRejected(
            response.status_code,
            detail,
        )

    _raise_common_failure(
        response,
        operation=operation,
    )

    if response.status_code != 201:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )

    result = _json_object(
        response,
        operation=operation,
    )

    _dashboard_cache_invalidate_prefix(
        "active_bid_list:",
    )
    _dashboard_cache_invalidate_key(
        "active_bid_dashboard",
    )

    return result


def update_active_bid(
    sharepoint_item_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
    delegated_session_id: str | None = None,
) -> dict:
    operation = "Update Active Bid Log bid"

    try:
        response = _get_http_client().patch(
            f"/v1/bid-log/active/{sharepoint_item_id}",
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
                delegated_session_id=
                    delegated_session_id,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc

    if response.status_code in {
        401,
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(response)

        if detail is None:
            detail = (
                "invalid_active_bid_update"
                if response.status_code == 422
                else "active_bid_update_rejected"
            )

        raise DataAPIRequestRejected(
            response.status_code,
            detail,
        )

    _raise_common_failure(
        response,
        operation=operation,
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )

    result = _json_object(
        response,
        operation=operation,
    )

    # Active Bid edits can change values shown in both the
    # Bid Log list and the projected-billings dashboard. Keep
    # detail reads uncached so a newly opened editor always
    # receives a fresh ETag.
    _dashboard_cache_invalidate_prefix(
        "active_bid_list:",
    )
    _dashboard_cache_invalidate_key(
        "active_bid_dashboard",
    )

    return result




def merge_active_bids(
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
    delegated_session_id: str | None = None,
) -> dict:
    """Dedicated, bounded multi-SharePoint merge; ordinary edits reject Merged."""
    operation = 'Merge Active Bid Log bids'
    # Normal reads use a short timeout. Merge is a series of sequential Graph
    # writes and MUST NOT time out after only five seconds.
    timeout = httpx.Timeout(
        connect=settings.data_api_connect_timeout_seconds,
        read=90.0,
        write=settings.data_api_read_timeout_seconds,
        pool=settings.data_api_connect_timeout_seconds,
    )
    try:
        response = _get_http_client().post(
            '/v1/bid-log/active/merge',
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
                delegated_session_id=delegated_session_id,
            ),
            timeout=timeout,
        )
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable('Merge request timed out; review bids before retrying.') from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable('Merge outcome uncertain; review bids before retrying.') from exc

    if response.status_code in {400, 401, 403, 404, 409, 422, 502}:
        try:
            raw = response.json().get('detail')
        except (ValueError, AttributeError):
            raw = None
        detail = (
            json.dumps(raw, separators=(',', ':'))
            if isinstance(raw, dict)
            else str(raw or 'active_bid_merge_rejected')
        )
        raise DataAPIRequestRejected(response.status_code, detail)

    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse('Unexpected Data API response while merging bids.')
    result = _json_object(response, operation=operation)
    _dashboard_cache_invalidate_prefix('active_bid_list:')
    _dashboard_cache_invalidate_key('active_bid_dashboard')
    return result



def transition_active_bid_lifecycle(
    sharepoint_item_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
    delegated_session_id: str | None = None,
) -> dict:
    operation = "Process Active Bid Log lifecycle action"

    # A multi-GC award performs sequential SharePoint and SQL writes.  The
    # default five-second read timeout would abandon the response while the
    # server is still processing.  Scope a bounded timeout to this route only.
    timeout = httpx.Timeout(
        connect=settings.data_api_connect_timeout_seconds,
        read=90.0,
        write=settings.data_api_read_timeout_seconds,
        pool=settings.data_api_connect_timeout_seconds,
    )

    try:
        response = _timed_data_api_request(
            "active-bid-lifecycle",
            lambda: _get_http_client().post(
                f"/v1/bid-log/active/{sharepoint_item_id}/lifecycle",
                json=payload,
                headers=_request_headers(
                    include_service_auth=True,
                    request_id=request_id,
                    actor_eid=actor_eid,
                    delegated_session_id=
                        delegated_session_id,
                ),
                timeout=timeout,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc

    if response.status_code in {
        400,
        401,
        403,
        404,
        409,
        422,
        502,
        503,
    }:
        detail = None

        try:
            response_payload = response.json()
        except ValueError:
            response_payload = None

        if isinstance(response_payload, dict):
            raw_detail = response_payload.get("detail")

            if isinstance(raw_detail, dict):
                detail = json.dumps(
                    raw_detail,
                    separators=(",", ":"),
                )
            elif raw_detail is not None:
                detail = str(raw_detail)

        if detail is not None:
            raise DataAPIRequestRejected(
                response.status_code,
                detail,
            )

    _raise_common_failure(
        response,
        operation=operation,
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )

    result = _json_object(
        response,
        operation=operation,
    )

    _dashboard_cache_invalidate_prefix(
        "active_bid_list:",
    )
    _dashboard_cache_invalidate_key(
        "active_bid_dashboard",
    )

    return result




def enqueue_active_bid_award(
    sharepoint_item_id: int, payload: dict, *, actor_eid: int, request_id: str,
) -> dict:
    """One bounded SQL queue write; no delegated Graph bearer enters the queue."""
    operation = "Queue Awarded lifecycle"
    body = {
        "requestId": str(uuid4()),
        "expectedEtag": payload.get("expectedEtag"),
        "dateAwarded": payload.get("dateAwarded"),
        "winningGeneralContractor": payload.get("winningGeneralContractor"),
        "postalCode": payload.get("postalCode"),
    }
    try:
        response = _timed_data_api_request(
            "bid-award-queue",
            lambda: _get_http_client().post(
                f"/v1/bid-log/awards/requests/{sharepoint_item_id}",
                json=body,
                headers=_request_headers(include_service_auth=True,
                                         request_id=request_id, actor_eid=actor_eid),
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable("Award queue request outcome is uncertain; check status before retrying.") from exc
    if response.status_code in {400, 401, 403, 404, 409, 422, 502, 503}:
        detail = _detail(response) or "award_queue_unavailable"
        raise DataAPIRequestRejected(response.status_code, detail)
    _raise_common_failure(response, operation=operation)
    if response.status_code != 202:
        raise DataAPIInvalidResponse("Unexpected award queue response")
    result = _json_object(response, operation=operation)
    if result.get("processing") is not True or result.get("sharePointItemId") != sharepoint_item_id:
        raise DataAPIInvalidResponse("Invalid award queue acknowledgement")
    return result


def get_active_bid_award_status(sharepoint_item_id: int, *, actor_eid: int, request_id: str) -> dict:
    operation = "Read Awarded lifecycle progress"
    try:
        response = _timed_data_api_request(
            "bid-award-status",
            lambda: _get_http_client().get(
                f"/v1/bid-log/awards/requests/{sharepoint_item_id}",
                headers=_request_headers(include_service_auth=True,
                                         request_id=request_id, actor_eid=actor_eid),
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable("Award status temporarily unavailable") from exc
    if response.status_code in {400, 401, 403, 404, 409, 422, 502, 503}:
        raise DataAPIRequestRejected(response.status_code, _detail(response) or "award_status_unavailable")
    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected award status response")
    return _json_object(response, operation=operation)


def get_bid_log_outcome_bids(
    *,
    bid_status: str,
) -> dict:
    """Return the full decided-bid population for one lifecycle status."""

    operation = f"Bid Log {bid_status} list"
    page_size = 500
    offset = 0
    items: list[dict] = []
    total: int | None = None

    while total is None or offset < total:
        response = _get_service_response(
            "/v1/bid-log/bids",
            operation=operation,
            params={
                "status": bid_status,
                "limit": page_size,
                "offset": offset,
            },
        )

        payload = _json_object(
            response,
            operation=operation,
        )

        page_items = payload.get("items")

        if not isinstance(page_items, list):
            raise DataAPIInvalidResponse(
                "Historical Bid Log response is missing its items list."
            )

        try:
            page_total = int(payload.get("total"))
        except (TypeError, ValueError) as exc:
            raise DataAPIInvalidResponse(
                "Historical Bid Log response has an invalid total."
            ) from exc

        if page_total < 0:
            raise DataAPIInvalidResponse(
                "Historical Bid Log response has an invalid total."
            )

        if total is None:
            total = page_total
        elif page_total != total:
            raise DataAPIInvalidResponse(
                "Historical Bid Log total changed while paging."
            )

        items.extend(page_items)

        if not page_items:
            break

        offset += len(page_items)

        if len(page_items) < page_size:
            break

    resolved_total = total or 0

    return {
        "items": items,
        "total": resolved_total,
        "limit": len(items),
        "offset": 0,
    }


def get_bid_log_outcome_detail(
    original_bid_log_id: int,
    *,
    bid_status: str,
) -> dict:
    operation = f"Bid Log {bid_status} outcome detail"

    response = _get_service_response(
        f"/v1/bid-log/outcomes/{original_bid_log_id}",
        operation=operation,
        params={"status": bid_status},
        resource_not_found=True,
    )

    return _json_object(
        response,
        operation=operation,
    )


def update_bid_log_outcome(
    original_bid_log_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
    delegated_session_id: str | None = None,
) -> dict:
    operation = "Update decided Bid Log bid"

    try:
        response = _get_http_client().patch(
            f"/v1/bid-log/outcomes/{original_bid_log_id}",
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
                delegated_session_id=
                    delegated_session_id,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc

    if response.status_code in {
        401,
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(response)

        if detail is None:
            detail = (
                "invalid_bid_log_outcome_update"
                if response.status_code in {400, 422}
                else "bid_log_outcome_update_rejected"
            )

        raise DataAPIRequestRejected(
            response.status_code,
            detail,
        )

    _raise_common_failure(
        response,
        operation=operation,
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )

    return _json_object(
        response,
        operation=operation,
    )


def get_project_setup_draft(*, setup_id: UUID, actor_eid: int) -> dict:
    """AP4C GET by known stable SetupID; BID_LOG ADMIN rechecked by SQL.

    This deliberately is NOT an Ops discovery/list endpoint.
    """
    if not isinstance(setup_id, UUID) or setup_id.int == 0:
        raise DataAPIRequestRejected(422, "project_setup_invalid_request")
    if type(actor_eid) is not int or actor_eid <= 0:
        raise DataAPIConfigurationError("Authenticated actor EID required.")
    operation = "Project setup draft by ID"
    try:
        response = _get_http_client().get(
            f"/v1/project-setups/drafts/{setup_id}",
            headers=_request_headers(include_service_auth=True, actor_eid=actor_eid),
        )
    except (httpx.TimeoutException, httpx.RequestError):
        raise DataAPIUnavailable("Project setup read unavailable.") from None
    detail = _detail(response)
    if response.status_code == 503 and detail == "project_setup_reads_disabled":
        raise DataAPIProjectSetupDisabled()
    if response.status_code == 503 and detail == "service_auth_unavailable":
        raise DataAPIProjectSetupServiceUnavailable()
    if response.status_code in (403, 404) and detail in (
        "project_setup_forbidden", "project_setup_not_found"
    ):
        raise DataAPIRequestRejected(response.status_code, detail)
    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected project setup read response.")
    value = _json_object(response, operation=operation)
    # The bridge returns an AP4A/Pydantic-typed full draft. Validate its
    # identity and external-null status again before proxying it unchanged.
    if set(value) != {"setup", "persistence", "externalState"}:
        raise DataAPIInvalidResponse("Unexpected project setup read contract.")
    record = value.get("setup")
    try:
        if (value["persistence"] != "SQL_DRAFT_ONLY"
            or value["externalState"] != "NOT_CONNECTED"
            or not isinstance(record, dict)
            or UUID(str(record.get("setupId"))) != setup_id
            or UUID(str(record.get("childId"))).int == 0
            or type(record.get("originalBidLogId")) is not int
            or record["originalBidLogId"] <= 0
            or type(record.get("revision")) is not int
            or record["revision"] <= 0
            or any(record.get(key) is not None
                   for key in ("jobNumber", "cognitoEntryId", "jobListId"))
            or not isinstance(record.get("values"), dict)
            or not isinstance(record.get("originatingBid"), dict)
            or record["originatingBid"].get("originalBidLogId") != record["originalBidLogId"]):
            raise ValueError("invalid draft contract")
    except (ValueError, TypeError, KeyError, AttributeError):
        raise DataAPIInvalidResponse("Invalid project setup read contract.") from None
    return value


def get_project_setup_readiness(*, setup_id: UUID, actor_eid: int,
                                expected_revision: int) -> dict:
    """AP4F4F read-only, verified saved-revision assessment; not a create gate."""
    if not isinstance(setup_id, UUID) or setup_id.int == 0:
        raise DataAPIRequestRejected(422, "project_setup_invalid_request")
    if type(actor_eid) is not int or actor_eid <= 0:
        raise DataAPIConfigurationError("Authenticated actor EID required.")
    if type(expected_revision) is not int or expected_revision <= 0:
        raise DataAPIRequestRejected(422, "project_setup_invalid_request")
    try:
        response = _get_http_client().get(
            f"/v1/project-setups/drafts/{setup_id}/readiness",
            params={"expected_revision": expected_revision},
            headers=_request_headers(include_service_auth=True, actor_eid=actor_eid),
        )
    except (httpx.TimeoutException, httpx.RequestError):
        raise DataAPIUnavailable("Project setup readiness unavailable.") from None
    detail = _detail(response)
    if response.status_code == 503 and detail == "project_setup_reads_disabled":
        raise DataAPIProjectSetupDisabled()
    if response.status_code == 503 and detail == "service_auth_unavailable":
        raise DataAPIProjectSetupServiceUnavailable()
    if (response.status_code, detail) in (
        (403, "project_setup_forbidden"), (404, "project_setup_not_found"),
        (409, "project_setup_conflict"),
    ):
        raise DataAPIRequestRejected(response.status_code, detail)
    _raise_common_failure(response, operation="Project setup readiness by ID")
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected project setup readiness response.")
    data = _json_object(response, operation="Project setup readiness by ID")
    try:
        if (UUID(str(data.get("setupId"))) != setup_id
            or data.get("revision") != expected_revision
            or data.get("readiness") != "BLOCKED"
            or data.get("readyForJis") is not False
            or data.get("form19CreateAuthorized") is not False
            or data.get("canSaveIncompleteDraft") is not True
            or data.get("externalWrites") != 0
            or data.get("fieldCount") != 51
            or data.get("rootCount") != 32
            or data.get("basis") != "SAVED_SQL_REVISION"
            or not isinstance(data.get("fields"), list)
            or len(data["fields"]) != 51
            or not isinstance(data.get("missingReviewFields"), list)
            or not isinstance(data.get("blockers"), list)
            or len(data["blockers"]) < 1):
            raise ValueError("invalid readiness contract")
    except (TypeError, ValueError):
        raise DataAPIInvalidResponse("Invalid project setup readiness contract.") from None
    return data


def get_active_project_detail(
    job_list_id: int,
) -> dict:
    operation = "Active Project detail"

    response = _get_service_response(
        f"/v1/jobs/{job_list_id}/detail",
        operation=operation,
        resource_not_found=True,
    )

    return _json_object(
        response,
        operation=operation,
    )


def get_active_project_metrics(
    job_list_id: int,
    *,
    actor_eid: int,
) -> dict:
    """Read current quantities through the owner-authorized Data API procedure.

    Unlike generic service reads, this call MUST carry a session-derived actor
    EID; the SQL procedure separately checks the user's project access.
    """
    operation = "Read Active Project metrics"
    try:
        response = _timed_data_api_request(
            operation,
            lambda: _get_http_client().get(
                f"/v1/jobs/{job_list_id}/metrics",
                headers=_request_headers(
                    include_service_auth=True,
                    actor_eid=actor_eid,
                ),
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable("Active Project metrics read unavailable.") from exc

    # An OFF feature is an intentional staged release, not an error in the
    # existing Active Projects viewer. Pass through only this exact code.
    if response.status_code == 503 and _detail(response) == "project_metrics_reads_disabled":
        raise DataAPIRequestRejected(503, "project_metrics_reads_disabled")
    # A provider 403 with no machine-readable detail may be Cloudflare Access.
    if response.status_code in {400, 404, 409, 422} or (
        response.status_code == 403 and _detail(response) is not None
    ):
        raise DataAPIRequestRejected(
            response.status_code,
            _detail(response) or "project_metrics_read_rejected",
        )
    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected metrics read response.")
    payload = _json_object(response, operation=operation)
    if type(payload.get("jobListId")) is not int or payload["jobListId"] != job_list_id:
        raise DataAPIInvalidResponse("Mismatched project metrics identity.")
    return payload


def save_active_project_metrics(
    job_list_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    """One PATCH only; retries and request fingerprints belong to SQL."""
    result = _active_project_write_request(
        "PATCH",
        f"/v1/jobs/{job_list_id}/metrics",
        operation="Save Active Project metrics",
        actor_eid=actor_eid,
        request_id=request_id,
        payload=payload,
    )
    if type(result.get("jobListId")) is not int or result["jobListId"] != job_list_id:
        raise DataAPIInvalidResponse("Mismatched project metrics save identity.")
    return result


def get_active_project_cognito_detail(
    job_list_id: int, *, fresh: bool = False,
) -> dict:
    operation = "Active Project Cognito detail"

    response = _get_service_response(
        f"/v1/jobs/{job_list_id}/cognito-detail",
        operation=operation,
        **({"params": {"fresh": "true"}} if fresh else {}),
        resource_not_found=True,
    )

    return _json_object(
        response,
        operation=operation,
    )


def get_active_project_resource_schedule(
    job_list_id: int,
) -> dict:
    operation = "Active Project resource schedule"

    response = _get_service_response(
        f"/v1/jobs/{job_list_id}/resource-schedule",
        operation=operation,
        resource_not_found=True,
    )

    return _json_object(
        response,
        operation=operation,
    )


def _active_project_write_request(
    method: str,
    path: str,
    *,
    operation: str,
    actor_eid: int,
    request_id: str,
    payload: dict | None = None,
) -> dict:
    try:
        response = _get_http_client().request(
            method,
            path,
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request failed "
            f"during {operation}."
        ) from exc

    if response.status_code in {
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(response)

        if detail is None:
            detail = "active_project_staffing_write_rejected"

        raise DataAPIRequestRejected(
            response.status_code,
            detail,
        )

    _raise_common_failure(
        response,
        operation=operation,
    )

    return _json_object(
        response,
        operation=operation,
    )


def assign_active_project_staffing(
    job_list_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    body = {
        "jobListId": job_list_id,
        **payload,
    }

    result = _active_project_write_request(
        "POST",
        "/v1/staffing/assignments",
        operation="Assign Active Project staffing",
        actor_eid=actor_eid,
        request_id=request_id,
        payload=body,
    )


    _invalidate_project_dashboard_cache()
    return result


def unassign_active_project_staffing(
    job_list_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    body = {
        "jobListId": job_list_id,
        **payload,
    }

    result = _active_project_write_request(
        "POST",
        "/v1/staffing/unassignments",
        operation="Unassign Active Project staffing",
        actor_eid=actor_eid,
        request_id=request_id,
        payload=body,
    )


    _invalidate_project_dashboard_cache()
    return result


def create_active_project_resource_schedule(
    job_list_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    return _active_project_write_request(
        "POST",
        f"/v1/jobs/{job_list_id}/resource-schedule",
        operation="Create Active Project resource schedule",
        actor_eid=actor_eid,
        request_id=request_id,
        payload=payload,
    )


def update_active_project_resource_schedule(
    job_list_id: int,
    schedule_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    return _active_project_write_request(
        "PUT",
        (
            f"/v1/jobs/{job_list_id}"
            f"/resource-schedule/{schedule_id}"
        ),
        operation="Update Active Project resource schedule",
        actor_eid=actor_eid,
        request_id=request_id,
        payload=payload,
    )


def cancel_active_project_resource_schedule(
    job_list_id: int,
    schedule_id: int,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    return _active_project_write_request(
        "DELETE",
        (
            f"/v1/jobs/{job_list_id}"
            f"/resource-schedule/{schedule_id}"
        ),
        operation="Cancel Active Project resource schedule",
        actor_eid=actor_eid,
        request_id=request_id,
    )


def update_active_project(
    job_list_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    operation = "Update Active Project"

    try:
        response = _get_http_client().put(
            f"/v1/project-setups/jis/numbered/{job_list_id}/core",
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc

    if response.status_code in {
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(response)

        if detail is None:
            detail = (
                "invalid_active_project_update"
                if response.status_code == 422
                else "active_project_update_rejected"
            )

        raise DataAPIRequestRejected(
            response.status_code,
            detail,
        )

    _raise_common_failure(
        response,
        operation=operation,
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )

    result = _json_object(
        response,
        operation=operation,
    )

    _invalidate_project_dashboard_cache()

    return result

def _dashboard_http_timeout() -> httpx.Timeout:
    # The bridge can need >5 seconds to build a cold SQL snapshot. Limit the
    # longer budget to the shared dashboard endpoints, not every API call.
    return httpx.Timeout(
        connect=settings.data_api_connect_timeout_seconds,
        read=settings.data_api_dashboard_read_timeout_seconds,
        write=settings.data_api_read_timeout_seconds,
        pool=settings.data_api_connect_timeout_seconds,
    )


def _dashboard_path(path: str, fresh: bool) -> str:
    if not fresh:
        return path
    separator = "&" if "?" in path else "?"
    return f"{path}{separator}fresh=true"


def _fetch_current_projected_billings(*, shared_fresh: bool = False) -> list[dict]:
    operation = "Current Project projected billings"

    response = _get_service_response(
        _dashboard_path("/v1/bid-log/current-projects?includeCompletedBilling=true", shared_fresh),
        operation=operation,
        timeout=_dashboard_http_timeout(),
    )

    return _json_object_list(
        response,
        operation=operation,
    )


def get_current_project_monthly(
    job_list_id: int,
) -> dict:

    operation = (
        "Current Project monthly projected billings"
    )

    response = _get_service_response(
        (
            "/v1/bid-log/current-projects/"
            f"{job_list_id}/monthly"
            "?includeCompletedBilling=true"
        ),
        operation=operation,
        resource_not_found=True,
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    items = payload.get("items")

    if not isinstance(items, list):
        raise DataAPIInvalidResponse(
            "Current Project monthly response "
            "is missing its items list."
        )

    return payload


def get_active_bid_projected_billings() -> dict:
    operation = "Active Bid projected billings"

    response = _get_service_response(
        "/v1/bid-log/projected-billings",
        operation=operation,
        params={
            "limit": 500,
            "offset": 0,
        },
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    items = payload.get("items")

    if not isinstance(items, list):
        raise DataAPIInvalidResponse(
            "Active Bid projected-billings response "
            "is missing its items list."
        )

    return payload


def get_active_bid_monthly(
    sharepoint_item_id: int,
) -> dict:

    operation = (
        "Active Bid monthly projected billings"
    )

    response = _get_service_response(
        (
            "/v1/bid-log/projected-billings/"
            f"{sharepoint_item_id}/monthly"
        ),
        operation=operation,
        resource_not_found=True,
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    items = payload.get("items")

    if not isinstance(items, list):
        raise DataAPIInvalidResponse(
            "Active Bid monthly response "
            "is missing its items list."
        )

    return payload


def save_active_bid_projected_billing_settings(
    sharepoint_item_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    operation = (
        "Save Active Bid projected billing settings"
    )

    try:
        response = _get_http_client().put(
            (
                "/v1/bid-log/projected-billings/"
                f"{sharepoint_item_id}/settings"
            ),
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc

    if response.status_code in {
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(
            response
        )

        if detail is not None:
            raise DataAPIRequestRejected(
                response.status_code,
                detail,
            )

    _raise_common_failure(
        response,
        operation=operation,
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )

    result = _json_object(
        response,
        operation=operation,
    )

    if not isinstance(
        result.get("project"),
        dict,
    ):
        raise DataAPIInvalidResponse(
            "Active Bid settings response is "
            "missing project detail."
        )

    # Duration and forecast-setting edits change the projected
    # billing dashboard even when the Bid Log row itself did not
    # change. Force the next dashboard read to be authoritative.
    _dashboard_cache_invalidate_key(
        "active_bid_dashboard",
    )

    return result

def get_project_close_accountability() -> list[dict]:
    operation = "Project close accountability"

    response = _get_service_response(
        "/v1/bid-log/project-close-accountability",
        operation=operation,
    )

    return _json_object_list(
        response,
        operation=operation,
    )



def _fetch_completed_projects() -> list[dict]:
    operation = "Completed Projects"

    response = _get_service_response(
        "/v1/bid-log/completed-projects",
        operation=operation,
    )

    return _json_object_list(
        response,
        operation=operation,
    )


def get_completed_projects_monthly_bulk(
    start_month: date,
    end_month: date,
) -> dict:
    """Read bounded historical months through the existing authenticated bridge."""
    operation = "Completed Projects monthly history"
    response = _get_service_response(
        "/v1/bid-log/completed-projects/monthly",
        operation=operation,
        params={
            "startMonth": start_month.isoformat(),
            "endMonth": end_month.isoformat(),
        },
    )
    payload = _json_object(response, operation=operation)
    items = payload.get("items")
    if not isinstance(items, list):
        raise DataAPIInvalidResponse(
            "Completed monthly bulk response has no items list."
        )
    if payload.get("monthRowCount") != len(items):
        raise DataAPIInvalidResponse(
            "Completed monthly bulk count does not match its items."
        )
    observed = set()
    for item in items:
        if not isinstance(item, dict):
            raise DataAPIInvalidResponse("Invalid completed monthly item.")
        job_id = item.get("jobListId")
        month = item.get("monthStart")
        if not isinstance(job_id, int) or isinstance(job_id, bool) or job_id < 1:
            raise DataAPIInvalidResponse("Invalid completed monthly project ID.")
        if not isinstance(month, str) or len(month) < 10:
            raise DataAPIInvalidResponse("Invalid completed monthly month.")
        key = (job_id, month[:10])
        if key in observed:
            raise DataAPIInvalidResponse("Duplicate completed monthly project/month.")
        observed.add(key)
    if payload.get("projectCount") != len({p for p, _ in observed}):
        raise DataAPIInvalidResponse("Invalid completed monthly project count.")
    return payload


def get_completed_project_monthly(
    job_list_id: int,
) -> dict:
    operation = "Completed Project monthly billings"

    response = _get_service_response(
        (
            "/v1/bid-log/completed-projects/"
            f"{job_list_id}/monthly"
        ),
        operation=operation,
        resource_not_found=True,
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    items = payload.get(
        "items"
    )

    if not isinstance(
        items,
        list,
    ):
        raise DataAPIInvalidResponse(
            "Completed Project monthly response "
            "is missing its items list."
        )

    return payload



# ============================================================
# BID LOG USAGE
# ============================================================


def _bid_log_usage_request(
    path: str,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
    operation: str,
) -> dict:

    try:
        response = _timed_data_api_request(
            operation,
            lambda: _get_http_client().post(
                path,
                json=payload,
                headers=_request_headers(
                    include_service_auth=True,
                    request_id=request_id,
                    actor_eid=actor_eid,
                ),
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc


    if response.status_code in {
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(
            response
        )

        if detail is not None:
            raise DataAPIRequestRejected(
                response.status_code,
                detail,
            )


    _raise_common_failure(
        response,
        operation=operation,
    )


    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )


    return _json_object(
        response,
        operation=operation,
    )



def record_bid_log_usage_heartbeat(
    *,
    usage_session_id: str,
    actor_eid: int,
    it_user_id: int,
    display_name: str,
    microsoft_username: str | None,
    app_role: str,
    current_page: str | None,
    client_active: bool,
    request_id: str,
) -> dict:

    return _bid_log_usage_request(
        "/v1/bid-log/usage/heartbeat",
        {
            "usageSessionId":
                usage_session_id,

            "itUserId":
                it_user_id,

            "displayName":
                display_name,

            "microsoftUsername":
                microsoft_username,

            "appRole":
                app_role,

            "currentPage":
                current_page,

            "clientActive":
                client_active,
        },
        actor_eid=actor_eid,
        request_id=request_id,
        operation="Bid Log usage heartbeat",
    )



def end_bid_log_usage_session(
    *,
    usage_session_id: str,
    actor_eid: int,
    end_reason: str,
    request_id: str,
) -> dict:

    return _bid_log_usage_request(
        "/v1/bid-log/usage/end",
        {
            "usageSessionId":
                usage_session_id,

            "endReason":
                end_reason,
        },
        actor_eid=actor_eid,
        request_id=request_id,
        operation="Bid Log usage session end",
    )



# ============================================================
# PM / OPERATIONS FORECAST
# ============================================================

def get_pm_forecast_policy() -> dict:
    operation = "PM Forecast policy"

    response = _get_service_response(
        "/v1/bid-log/pm-forecast/policy",
        operation=operation,
    )

    return _json_object(
        response,
        operation=operation,
    )


def update_pm_forecast_policy(
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    operation = (
        "Update PM Forecast policy"
    )

    try:
        response = _get_http_client().put(
            "/v1/bid-log/pm-forecast/policy",
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc


    if response.status_code in {
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(
            response
        )

        if detail is not None:
            raise DataAPIRequestRejected(
                response.status_code,
                detail,
            )


    _raise_common_failure(
        response,
        operation=operation,
    )


    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )


    payload_out = _json_object(
        response,
        operation=operation,
    )


    if not isinstance(
        payload_out.get(
            "requireBaselineTotalMatch"
        ),
        bool,
    ):
        raise DataAPIInvalidResponse(
            "PM Forecast policy response is "
            "missing requireBaselineTotalMatch."
        )


    _invalidate_project_dashboard_cache()
    return payload_out


def get_current_project_pm_forecast_policy(
    job_list_id: int,
) -> dict:
    operation = (
        "Current Project PM Forecast policy"
    )

    response = _get_service_response(
        (
            "/v1/bid-log/current-projects/"
            f"{job_list_id}/pm-forecast/policy"
        ),
        operation=operation,
        resource_not_found=True,
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    if payload.get(
        "jobListId"
    ) != job_list_id:
        raise DataAPIInvalidResponse(
            "Project PM Forecast policy response "
            "has an unexpected jobListId."
        )

    if not isinstance(
        payload.get(
            "requireBaselineTotalMatch"
        ),
        bool,
    ):
        raise DataAPIInvalidResponse(
            "Project PM Forecast policy response is "
            "missing requireBaselineTotalMatch."
        )

    return payload


def _pm_forecast_write_request(
    method: str,
    path: str,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
    operation: str,
) -> dict:
    try:
        response = _get_http_client().request(
            method,
            path,
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc


    if response.status_code in {
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(
            response
        )

        if detail is not None:
            raise DataAPIRequestRejected(
                response.status_code,
                detail,
            )


    _raise_common_failure(
        response,
        operation=operation,
    )


    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )


    return _json_object(
        response,
        operation=operation,
    )


def update_current_project_pm_forecast_policy(
    job_list_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    result = _pm_forecast_write_request(
        "PUT",
        (
            "/v1/bid-log/current-projects/"
            f"{job_list_id}/pm-forecast/policy"
        ),
        payload,
        actor_eid=actor_eid,
        request_id=request_id,
        operation=(
            "Update Current Project PM Forecast policy"
        ),
    )


    _invalidate_project_dashboard_cache()
    return result


def get_pm_forecast_portfolio_balance(*, fresh: bool = False) -> list[dict]:
    """Read all active-project coverage mismatches, independent of recipients."""
    operation = "PM Forecast portfolio balance"
    response = _get_service_response(
        _dashboard_path("/v1/bid-log/pm-forecast/portfolio-balance", fresh),
        operation=operation,
        timeout=_dashboard_http_timeout(),
    )
    return _json_object_list(response, operation=operation)


def get_pm_forecast_schedule_review(*, fresh: bool = False) -> list[dict]:
    """Portfolio-wide schedule flags, without recipient information."""
    operation = "PM Forecast schedule review"
    response = _get_service_response(
        _dashboard_path("/v1/bid-log/pm-forecast/schedule-review", fresh),
        operation=operation, timeout=_dashboard_http_timeout(),
    )
    return _json_object_list(response, operation=operation)


def get_pm_forecast_schedule_review_attention(actor_eid: int) -> list[dict]:
    """Recipient-scoped schedule notifications for the authenticated EID."""
    operation = "PM Forecast schedule review attention"
    try:
        response = _timed_data_api_request(
            operation,
            lambda: _get_http_client().get(
                "/v1/bid-log/pm-forecast/schedule-review/attention",
                headers=_request_headers(include_service_auth=True, actor_eid=actor_eid),
            ),
        )
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(f"Riggs Data API timed out during {operation}.") from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(f"Unable to connect to Riggs Data API during {operation}.") from exc
    if response.status_code in {400, 403, 404, 409, 422}:
        detail = _detail(response)
        if detail is not None:
            raise DataAPIRequestRejected(response.status_code, detail)
    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse(f"Unexpected response during {operation}.")
    return _json_object_list(response, operation=operation)


def get_pm_forecast_attention(
    actor_eid: int,
) -> list[dict]:
    operation = (
        "PM Forecast attention"
    )

    try:
        response = _timed_data_api_request(
            operation,
            lambda: _get_http_client().get(
                "/v1/bid-log/pm-forecast/attention",
                headers=_request_headers(
                    include_service_auth=True,
                    actor_eid=actor_eid,
                ),
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc


    if response.status_code in {
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(
            response
        )

        if detail is not None:
            raise DataAPIRequestRejected(
                response.status_code,
                detail,
            )


    _raise_common_failure(
        response,
        operation=operation,
    )


    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )


    return _json_object_list(
        response,
        operation=operation,
    )


def get_current_project_pm_forecast(
    job_list_id: int,
) -> dict:
    operation = (
        "Current Project PM Forecast"
    )

    response = _get_service_response(
        (
            "/v1/bid-log/current-projects/"
            f"{job_list_id}/pm-forecast"
        ),
        operation=operation,
        resource_not_found=True,
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    items = payload.get("items")

    if not isinstance(items, list):
        raise DataAPIInvalidResponse(
            "Current Project PM Forecast response "
            "is missing its items list."
        )

    return payload


def get_current_project_pm_forecast_history(
    job_list_id: int,
) -> dict:
    operation = (
        "Current Project PM Forecast history"
    )

    response = _get_service_response(
        (
            "/v1/bid-log/current-projects/"
            f"{job_list_id}/pm-forecast/history"
        ),
        operation=operation,
        resource_not_found=True,
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    items = payload.get("items")

    if not isinstance(items, list):
        raise DataAPIInvalidResponse(
            "PM Forecast history response "
            "is missing its items list."
        )

    return payload


def get_current_project_pm_forecast_version(
    job_list_id: int,
    forecast_version_id: int,
) -> dict:
    operation = (
        "Current Project PM Forecast version"
    )

    response = _get_service_response(
        (
            "/v1/bid-log/current-projects/"
            f"{job_list_id}/pm-forecast/history/"
            f"{forecast_version_id}"
        ),
        operation=operation,
        resource_not_found=True,
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    items = payload.get("items")

    if not isinstance(items, list):
        raise DataAPIInvalidResponse(
            "PM Forecast version response "
            "is missing its items list."
        )

    return payload


def save_current_project_pm_forecast(
    job_list_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    operation = (
        "Save Current Project PM Forecast"
    )

    try:
        response = _get_http_client().post(
            (
                "/v1/bid-log/current-projects/"
                f"{job_list_id}/pm-forecast"
            ),
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc


    # Application-level rejections from the Data API.
    # A Cloudflare 403 normally has no Riggs JSON detail and
    # therefore falls through to _raise_common_failure().
    if response.status_code in {
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(
            response
        )

        if detail is not None:
            raise DataAPIRequestRejected(
                response.status_code,
                detail,
            )


    _raise_common_failure(
        response,
        operation=operation,
    )


    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )


    payload_out = _json_object(
        response,
        operation=operation,
    )

    items = payload_out.get(
        "items"
    )

    if not isinstance(
        items,
        list,
    ):
        raise DataAPIInvalidResponse(
            "PM Forecast save response "
            "is missing its items list."
        )

    _invalidate_project_dashboard_cache()
    return payload_out


def save_current_project_pm_forecast_admin_correction(
    job_list_id: int,
    payload: dict,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    payload_out = _pm_forecast_write_request(
        "POST",
        (
            "/v1/bid-log/current-projects/"
            f"{job_list_id}/pm-forecast/admin-correction"
        ),
        payload,
        actor_eid=actor_eid,
        request_id=request_id,
        operation=(
            "Save Current Project PM Forecast "
            "admin correction"
        ),
    )

    items = payload_out.get(
        "items"
    )

    if not isinstance(
        items,
        list,
    ):
        raise DataAPIInvalidResponse(
            "PM Forecast admin correction response "
            "is missing its items list."
        )

    _invalidate_project_dashboard_cache()
    return payload_out


# ============================================================
# ORIGINATING BID / CURRENT PROJECT LINK
# ============================================================

def _originating_bid_request(
    method: str,
    path: str,
    *,
    operation: str,
    request_id: str | None = None,
    actor_eid: int | None = None,
    params: dict | None = None,
    json_payload: dict | None = None,
) -> dict:
    try:
        response = _get_http_client().request(
            method,
            path,
            params=params,
            json=json_payload,
            headers=_request_headers(
                include_service_auth=True,
                request_id=request_id,
                actor_eid=actor_eid,
            ),
        )

    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API request timed out "
            f"during {operation}."
        ) from exc

    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API "
            f"during {operation}."
        ) from exc


    if response.status_code in {
        400,
        403,
        404,
        409,
        422,
    }:
        detail = _detail(
            response
        )

        if detail is not None:
            raise DataAPIRequestRejected(
                response.status_code,
                detail,
            )


    _raise_common_failure(
        response,
        operation=operation,
    )


    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response "
            f"during {operation}."
        )


    return _json_object(
        response,
        operation=operation,
    )


def get_current_project_originating_bid(
    job_list_id: int,
) -> dict:
    return _originating_bid_request(
        "GET",
        (
            "/v1/bid-log/current-projects/"
            f"{job_list_id}/originating-bid"
        ),
        operation=(
            "Current Project originating bid"
        ),
    )


def get_completed_project_originating_bid(job_list_id: int) -> dict:
    return _originating_bid_request(
        "GET",
        f"/v1/bid-log/completed-projects/{job_list_id}/originating-bid",
        operation="Completed Project originating bid",
    )


def get_originating_bid_attention(
    actor_eid: int,
) -> dict:
    payload = _originating_bid_request(
        "GET",
        "/v1/bid-log/originating-bid/attention",
        operation=(
            "Originating bid attention"
        ),
        actor_eid=actor_eid,
    )

    scope = payload.get("scope")
    items = payload.get("items")

    if scope not in {
        "ADMIN",
        "PM",
        "OPERATIONS_REVIEW",
        "NONE",
    }:
        raise DataAPIInvalidResponse(
            "Originating bid attention response "
            "has an invalid scope."
        )

    if (
        not isinstance(items, list)
        or not all(
            isinstance(item, dict)
            for item in items
        )
    ):
        raise DataAPIInvalidResponse(
            "Originating bid attention response "
            "is missing its items list."
        )

    for key in (
        "graceHours",
        "candidateCountBeforeGrace",
        "graceSuppressedCount",
        "attentionCount",
        "unlinkedCount",
        "reviewExceptionCount",
    ):
        value = payload.get(key)
        if (
            not isinstance(value, int)
            or isinstance(value, bool)
            or value < 0
        ):
            raise DataAPIInvalidResponse(
                "Originating bid attention response "
                f"has an invalid {key}."
            )

    if payload["attentionCount"] != len(items):
        raise DataAPIInvalidResponse(
            "Originating bid attention response "
            "count does not match its items list."
        )

    return payload



def get_current_project_change_orders(
    job_list_id: int,
) -> dict:
    payload = _originating_bid_request(
        "GET",
        (
            "/v1/bid-log/current-projects/"
            f"{job_list_id}/change-orders"
        ),
        operation=(
            "Current Project Foundation change orders"
        ),
    )


    response_job_list_id = payload.get(
        "jobListId"
    )

    job_number = payload.get(
        "jobNumber"
    )

    change_order_count = payload.get(
        "changeOrderCount"
    )

    approved_change_order_amount = payload.get(
        "approvedChangeOrderAmount"
    )

    change_order_cost_amount = payload.get(
        "changeOrderCostAmount"
    )

    items = payload.get(
        "items"
    )


    if (
        not isinstance(
            response_job_list_id,
            int,
        )
        or isinstance(
            response_job_list_id,
            bool,
        )
        or response_job_list_id
            != job_list_id
    ):
        raise DataAPIInvalidResponse(
            "Change order response has "
            "an invalid jobListId."
        )


    if (
        not isinstance(
            job_number,
            str,
        )
        or not job_number.strip()
    ):
        raise DataAPIInvalidResponse(
            "Change order response is "
            "missing jobNumber."
        )


    if (
        not isinstance(
            change_order_count,
            int,
        )
        or isinstance(
            change_order_count,
            bool,
        )
        or change_order_count < 0
    ):
        raise DataAPIInvalidResponse(
            "Change order response has "
            "an invalid changeOrderCount."
        )


    for field_name, value in (
        (
            "approvedChangeOrderAmount",
            approved_change_order_amount,
        ),
        (
            "changeOrderCostAmount",
            change_order_cost_amount,
        ),
    ):
        if (
            not isinstance(
                value,
                (
                    int,
                    float,
                ),
            )
            or isinstance(
                value,
                bool,
            )
        ):
            raise DataAPIInvalidResponse(
                "Change order response has "
                f"an invalid {field_name}."
            )


    if (
        not isinstance(
            items,
            list,
        )
        or not all(
            isinstance(
                item,
                dict,
            )
            for item in items
        )
    ):
        raise DataAPIInvalidResponse(
            "Change order response is "
            "missing its items list."
        )


    if len(items) != change_order_count:
        raise DataAPIInvalidResponse(
            "Change order response count "
            "does not match its items."
        )


    if (
        payload.get(
            "source"
        )
        != "FOUNDATION_ACTIVE_CHANGE_ORDERS"
    ):
        raise DataAPIInvalidResponse(
            "Change order response has "
            "an unexpected source."
        )


    return payload


def _get_project_bid_candidates(
    job_list_id: int,
    *,
    actor_eid: int,
    request_id: str,
    search: str | None = None,
    limit: int = 15,
    completed: bool = False,
) -> dict:
    params = {
        "limit":
            limit,
    }


    if (
        search is not None
        and search.strip()
    ):
        params[
            "search"
        ] = search.strip()


    payload = _originating_bid_request(
        "GET",
        (
            "/v1/bid-log/"
            + ("completed-projects/" if completed else "current-projects/")
            + f"{job_list_id}/bid-candidates"
        ),
        operation=(
            "Completed Project bid candidates" if completed
            else "Current Project bid candidates"
        ),
        request_id=request_id,
        actor_eid=actor_eid,
        params=params,
    )


    project = payload.get(
        "project"
    )

    items = payload.get(
        "items"
    )

    candidate_count = payload.get(
        "candidateCount"
    )


    if not isinstance(
        project,
        dict,
    ):
        raise DataAPIInvalidResponse(
            "Bid candidate response is "
            "missing project detail."
        )


    if (
        not isinstance(
            items,
            list,
        )
        or not all(
            isinstance(
                item,
                dict,
            )
            for item in items
        )
    ):
        raise DataAPIInvalidResponse(
            "Bid candidate response is "
            "missing its items list."
        )


    if (
        not isinstance(
            candidate_count,
            int,
        )
        or isinstance(
            candidate_count,
            bool,
        )
        or candidate_count < 0
    ):
        raise DataAPIInvalidResponse(
            "Bid candidate response is "
            "missing candidateCount."
        )


    return payload


def get_current_project_bid_candidates(
    job_list_id: int,
    *,
    actor_eid: int,
    request_id: str,
    search: str | None = None,
    limit: int = 15,
) -> dict:
    return _get_project_bid_candidates(
        job_list_id,
        actor_eid=actor_eid,
        request_id=request_id,
        search=search,
        limit=limit,
        completed=False,
    )


def get_completed_project_bid_candidates(
    job_list_id: int,
    *,
    actor_eid: int,
    request_id: str,
    search: str | None = None,
    limit: int = 15,
) -> dict:
    return _get_project_bid_candidates(
        job_list_id,
        actor_eid=actor_eid,
        request_id=request_id,
        search=search,
        limit=limit,
        completed=True,
    )


def link_current_project_originating_bid(
    job_list_id: int,
    original_bid_log_id: int,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    result = _originating_bid_request(
        "POST",
        (
            "/v1/bid-log/current-projects/"
            f"{job_list_id}/originating-bid"
        ),
        operation=(
            "Link Current Project originating bid"
        ),
        request_id=request_id,
        actor_eid=actor_eid,
        json_payload={
            "originalBidLogId":
                original_bid_log_id,
        },
    )


    _invalidate_project_dashboard_cache()
    _dashboard_cache_invalidate_key("active_bid_dashboard")
    return result


def link_completed_project_originating_bid(
    job_list_id: int,
    original_bid_log_id: int,
    *,
    actor_eid: int,
    request_id: str,
) -> dict:
    result = _originating_bid_request(
        "POST",
        (
            "/v1/bid-log/completed-projects/"
            f"{job_list_id}/originating-bid"
        ),
        operation=(
            "Link Completed Project originating bid"
        ),
        request_id=request_id,
        actor_eid=actor_eid,
        json_payload={
            "originalBidLogId":
                original_bid_log_id,
        },
    )


    _dashboard_cache_invalidate_key("completed_projects")
    return result




def _fetch_current_projects_primary_projection(*, shared_fresh: bool = False) -> dict:
    operation = "Current Project primary projection bulk"
    response = _get_service_response(
        _dashboard_path("/v1/bid-log/current-projects/primary-projection", shared_fresh),
        operation=operation, timeout=_dashboard_http_timeout(),
    )
    payload = _json_object(response, operation=operation)
    if (payload.get("contractVersion") != 1
            or not isinstance(payload.get("projects"), list)
            or not isinstance(payload.get("items"), list)):
        raise DataAPIInvalidResponse("Invalid PM-first portfolio response.")
    return payload


def get_current_projects_primary_projection(*, fresh: bool = False) -> dict:
    # The bridge owns the shared snapshot; do not create a second Cloud Run
    # TTL that would delay another user's successful manual rebuild.
    return _fetch_current_projects_primary_projection(shared_fresh=fresh)


def _fetch_current_projects_monthly_bulk(*, shared_fresh: bool = False) -> dict:
    operation = (
        "Current Project monthly bulk"
    )

    response = _get_service_response(
        _dashboard_path("/v1/bid-log/current-projects/monthly?includeCompletedBilling=true", shared_fresh),
        operation=operation,
        timeout=_dashboard_http_timeout(),
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    items = payload.get(
        "items"
    )

    if not isinstance(
        items,
        list,
    ):
        raise DataAPIInvalidResponse(
            "Current Project monthly bulk response "
            "is missing its items list."
        )

    return payload


def _fetch_active_bid_dashboard(*, shared_fresh: bool = False) -> dict:
    operation = (
        "Active Bid projected-billings dashboard"
    )

    response = _get_service_response(
        _dashboard_path("/v1/bid-log/projected-billings/dashboard", shared_fresh),
        operation=operation,
        timeout=_dashboard_http_timeout(),
    )

    payload = _json_object(
        response,
        operation=operation,
    )

    projects = payload.get(
        "projects"
    )

    monthly = payload.get(
        "monthly"
    )

    if not isinstance(
        projects,
        dict,
    ):
        raise DataAPIInvalidResponse(
            "Active Bid dashboard response "
            "is missing projects."
        )

    if not isinstance(
        monthly,
        list,
    ):
        raise DataAPIInvalidResponse(
            "Active Bid dashboard response "
            "is missing monthly data."
        )

    return payload


# ============================================================
# APP-LOCAL READ CACHE (other uses only)
# The six shared Projected Billings datasets now use bridge-owned snapshots.
# Other existing reads, including active-bid-list and completed-directory,
# retain the bounded process-local cache and their original invalidation.
# Detail, PM versions, policy, attention, and delegated sessions stay live.
# ============================================================

import math as _dashboard_math
import os as _dashboard_os
from .dashboard_cache import DashboardReadCache


_dashboard_read_cache = DashboardReadCache()


def _dashboard_cache_ttl_seconds() -> float:
    raw = _dashboard_os.getenv(
        "BID_LOG_DASHBOARD_CACHE_TTL_SECONDS", "30",
    ).strip()
    try:
        value = float(raw)
    except ValueError:
        return 30.0
    if not _dashboard_math.isfinite(value):
        return 30.0
    return max(0.0, min(value, 300.0))


def _dashboard_cached(key: str, loader, *, fresh: bool = False):
    return _dashboard_read_cache.get(
        key, loader, ttl=_dashboard_cache_ttl_seconds(), fresh=fresh,
    )


def _dashboard_cache_invalidate_key(key: str) -> None:
    _dashboard_read_cache.invalidate_key(key)


def _dashboard_cache_invalidate_prefix(prefix: str) -> None:
    _dashboard_read_cache.invalidate_prefix(prefix)


def _invalidate_project_dashboard_cache() -> None:
    # Invalidate read representations, not SQL policy or forecast history.
    # Legacy baseline reads and the explicit PM-first response stay separate.
    _dashboard_cache_invalidate_key("current_project_primary_projection")
    _dashboard_cache_invalidate_key("current_project_summary")
    _dashboard_cache_invalidate_key("current_project_monthly_bulk")
    _dashboard_cache_invalidate_key("completed_projects")


def get_active_bids(
    *,
    bid_status: str | None = None,
    search: str | None = None,
    limit: int = 500,
    offset: int = 0,
    fresh: bool = False,
) -> dict:
    normalized_status = bid_status.strip() if bid_status is not None else ""
    normalized_search = search.strip() if search is not None else ""
    key = (
        "active_bid_list:"
        f"{normalized_status!r}:{normalized_search!r}:{limit}:{offset}"
    )
    return _dashboard_cached(
        key,
        lambda: _fetch_active_bids(
            bid_status=normalized_status or None,
            search=normalized_search or None,
            limit=limit,
            offset=offset,
        ),
        fresh=fresh,
    )


def get_completed_projects(*, fresh: bool = False) -> list[dict]:
    return _dashboard_cached(
        "completed_projects", _fetch_completed_projects, fresh=fresh,
    )


def get_current_projected_billings(*, fresh: bool = False) -> list[dict]:
    return _fetch_current_projected_billings(shared_fresh=fresh)


def get_current_projects_monthly_bulk(*, fresh: bool = False) -> dict:
    return _fetch_current_projects_monthly_bulk(shared_fresh=fresh)


def get_active_bid_dashboard(*, fresh: bool = False) -> dict:
    return _fetch_active_bid_dashboard(shared_fresh=fresh)


# ============================================================
# SHARED BRIDGE DASHBOARD CACHE CONTROL
# ============================================================

def get_shared_dashboard_cache_status() -> dict:
    response = _get_service_response(
        "/v1/bid-log/dashboard-cache/status",
        operation="Shared dashboard cache status",
    )
    result = _json_object(response, operation="Shared dashboard cache status")
    if not isinstance(result.get("datasets"), dict):
        raise DataAPIInvalidResponse("Invalid shared dashboard cache status.")
    return result


def refresh_shared_dashboard_cache(*, actor_eid: int) -> dict:
    operation = "Shared dashboard cache refresh"
    try:
        response = _get_http_client().post(
            "/v1/bid-log/dashboard-cache/refresh",
            headers=_request_headers(include_service_auth=True, actor_eid=actor_eid),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable("Shared dashboard refresh request failed.") from exc
    if response.status_code == 429:
        if _detail(response) != "shared_dashboard_refresh_rate_limited":
            raise DataAPIInvalidResponse("Unexpected shared dashboard refresh rejection.")
        raw_retry = response.headers.get("Retry-After", "")
        try:
            retry_after = int(raw_retry)
        except ValueError:
            raise DataAPIInvalidResponse("Invalid shared dashboard cooldown response.") from None
        if retry_after < 1 or retry_after > 3600:
            raise DataAPIInvalidResponse("Invalid shared dashboard cooldown duration.")
        raise DataAPISharedRefreshRateLimited(retry_after)
    _raise_common_failure(response, operation=operation)
    if response.status_code != 202:
        raise DataAPIInvalidResponse("Unexpected shared dashboard refresh response.")
    payload = _json_object(response, operation=operation)
    if not payload.get("refreshId") or payload.get("status") not in {
        "RUNNING", "COMPLETE", "PARTIAL", "FAILED"
    }:
        raise DataAPIInvalidResponse("Invalid shared dashboard refresh receipt.")
    return payload


# Human presence is diagnostic evidence, never an authentication grant.
def get_bid_log_administration_presence(*, actor_eid: int, entra_object_id: str) -> dict:
    if type(actor_eid) is not int or actor_eid not in (2021, 176):
        raise DataAPIConfigurationError("Administration actor unavailable")
    try:
        oid = UUID(entra_object_id)
        if oid.int == 0:
            raise ValueError("empty UUID")
    except (ValueError, TypeError, AttributeError) as exc:
        raise DataAPIConfigurationError("Administration identity unavailable") from exc

    headers = _request_headers(include_service_auth=True, actor_eid=actor_eid)
    headers["X-Riggs-Actor-Entra-OID"] = str(oid)
    operation = "Bid Log Administration cross-app presence"
    try:
        response = _timed_data_api_request(
            "admin_presence",
            lambda: _get_http_client().get(
                "/v1/bid-log/admin/presence",
                headers=headers,
                timeout=httpx.Timeout(
                    connect=settings.data_api_connect_timeout_seconds,
                    read=settings.data_api_dashboard_read_timeout_seconds,
                    write=settings.data_api_read_timeout_seconds,
                    pool=settings.data_api_connect_timeout_seconds,
                ),
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable("Administration presence upstream unavailable") from exc

    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected Administration presence status")
    return _json_object(response, operation=operation)


# Session history is a bounded, owner-only aggregate, not raw tracking rows.
# Use the existing dashboard read timeout rather than the ordinary 5-second
# limit: the SQL procedure reads three history sources with an explicit cap.
def get_bid_log_administration_leaderboard(
    *, actor_eid: int, entra_object_id: str, days: int = 30, app_code: str = "ALL",
) -> dict:
    if type(actor_eid) is not int or actor_eid not in (2021, 176):
        raise DataAPIConfigurationError("Administration actor unavailable")
    try:
        oid = UUID(entra_object_id)
        if oid.int == 0:
            raise ValueError("empty UUID")
    except (ValueError, TypeError, AttributeError) as exc:
        raise DataAPIConfigurationError("Administration identity unavailable") from exc
    if type(days) is not int or days not in (0, 7, 30, 90) or app_code not in (
        "ALL", "BID_LOG", "ACCOUNTING", "OPERATIONS",
    ):
        raise ValueError("Invalid leaderboard filters")

    headers = _request_headers(include_service_auth=True, actor_eid=actor_eid)
    headers["X-Riggs-Actor-Entra-OID"] = str(oid)
    operation = "Bid Log Administration usage leaderboard"
    try:
        response = _timed_data_api_request(
            "admin_leaderboard",
            lambda: _get_http_client().get(
                "/v1/bid-log/admin/leaderboard",
                params={"days": days, "app": app_code},
                headers=headers,
                timeout=httpx.Timeout(
                    connect=settings.data_api_connect_timeout_seconds,
                    read=settings.data_api_dashboard_read_timeout_seconds,
                    write=settings.data_api_read_timeout_seconds,
                    pool=settings.data_api_connect_timeout_seconds,
                ),
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable("Administration leaderboard upstream unavailable") from exc

    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected Administration leaderboard status")
    return _json_object(response, operation=operation)


# Private Administration metrics: owner identity originates exclusively from
# the signed Entra session after require_administration_owner in main.py.
def get_bid_log_administration_monitoring(*, actor_eid: int, entra_object_id: str) -> dict:
    if type(actor_eid) is not int or actor_eid not in (2021, 176):
        raise DataAPIConfigurationError("Administration actor unavailable")
    try:
        oid = UUID(entra_object_id)
        if oid.int == 0:
            raise ValueError("empty UUID")
    except (ValueError, TypeError, AttributeError) as exc:
        raise DataAPIConfigurationError("Administration identity unavailable") from exc

    headers = _request_headers(include_service_auth=True, actor_eid=actor_eid)
    headers["X-Riggs-Actor-Entra-OID"] = str(oid)
    operation = "Bid Log Administration aggregate monitoring"
    try:
        response = _timed_data_api_request(
            "admin_monitoring",
            lambda: _get_http_client().get(
                "/v1/bid-log/admin/monitoring",
                headers=headers,
                timeout=httpx.Timeout(
                    connect=settings.data_api_connect_timeout_seconds,
                    read=settings.data_api_dashboard_read_timeout_seconds,
                    write=settings.data_api_read_timeout_seconds,
                    pool=settings.data_api_connect_timeout_seconds,
                ),
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable("Administration monitoring upstream unavailable") from exc

    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected Administration monitoring status")
    return _json_object(response, operation=operation)


# Typed, bounded read of watchdog incident evidence for the owner-only Admin UI.
def get_bid_log_administration_terminal_incidents(*, actor_eid: int, entra_object_id: str) -> dict:
    if type(actor_eid) is not int or actor_eid not in (2021, 176):
        raise DataAPIConfigurationError("Administration actor unavailable")
    try:
        oid = UUID(entra_object_id)
        if oid.int == 0:
            raise ValueError("empty UUID")
    except (ValueError, TypeError, AttributeError) as exc:
        raise DataAPIConfigurationError("Administration identity unavailable") from exc
    headers = _request_headers(include_service_auth=True, actor_eid=actor_eid)
    headers["X-Riggs-Actor-Entra-OID"] = str(oid)
    operation = "Bid Log Administration watchdog incidents"
    try:
        response = _timed_data_api_request(
            "admin_terminal_incidents",
            lambda: _get_http_client().get(
                "/v1/bid-log/admin/terminal-incidents",
                headers=headers,
                timeout=httpx.Timeout(
                    connect=settings.data_api_connect_timeout_seconds,
                    read=settings.data_api_dashboard_read_timeout_seconds,
                    write=settings.data_api_read_timeout_seconds,
                    pool=settings.data_api_connect_timeout_seconds,
                ),
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable("Administration watchdog incident upstream unavailable") from exc
    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected Administration incident status")
    return _json_object(response, operation=operation)


# Source evidence uses an explicit owner-only click, not the overview poll.
# It never trusts EID/OID from the browser and never contacts arbitrary tables.
def get_bid_log_administration_source_evidence(*, actor_eid: int, entra_object_id: str) -> dict:
    if type(actor_eid) is not int or actor_eid not in (2021, 176):
        raise DataAPIConfigurationError("Administration actor unavailable")
    try:
        oid = UUID(entra_object_id)
        if oid.int == 0:
            raise ValueError("empty UUID")
    except (ValueError, TypeError, AttributeError) as exc:
        raise DataAPIConfigurationError("Administration identity unavailable") from exc
    headers = _request_headers(include_service_auth=True, actor_eid=actor_eid)
    headers["X-Riggs-Actor-Entra-OID"] = str(oid)
    operation = "Bid Log Administration source evidence"
    try:
        response = _timed_data_api_request(
            "admin_source_evidence",
            lambda: _get_http_client().get(
                "/v1/bid-log/admin/source-evidence",
                headers=headers,
                timeout=httpx.Timeout(
                    connect=settings.data_api_connect_timeout_seconds,
                    read=settings.data_api_dashboard_read_timeout_seconds,
                    write=settings.data_api_read_timeout_seconds,
                    pool=settings.data_api_connect_timeout_seconds,
                ),
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable("Administration source evidence upstream unavailable") from exc
    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected Administration source evidence status")
    return _json_object(response, operation=operation)


# Private owner-only outbox investigation. This never forwards a browser-chosen
# identity: EID and OID originate from require_administration_owner().
def get_bid_log_administration_queue_events(
    *, actor_eid: int, entra_object_id: str, lane: str, status: str = "FAILED", limit: int = 20,
) -> dict:
    allowed = {"accounting_tickets", "cognito_staffing", "job_cognito",
               "job_sharepoint", "ordering_center", "project_forecast"}
    if type(actor_eid) is not int or actor_eid not in (2021, 176):
        raise DataAPIConfigurationError("Administration actor unavailable")
    try:
        oid = UUID(entra_object_id)
        if oid.int == 0:
            raise ValueError("empty UUID")
    except (ValueError, TypeError, AttributeError) as exc:
        raise DataAPIConfigurationError("Administration identity unavailable") from exc
    if lane not in allowed or status not in ("FAILED", "PENDING") or type(limit) is not int or not 1 <= limit <= 20:
        raise ValueError("Invalid queue event filters")

    headers = _request_headers(include_service_auth=True, actor_eid=actor_eid)
    headers["X-Riggs-Actor-Entra-OID"] = str(oid)
    operation = "Bid Log Administration outbox events"
    try:
        response = _timed_data_api_request(
            "admin_queue_events",
            lambda: _get_http_client().get(
                "/v1/bid-log/admin/queue-events",
                params={"lane": lane, "status": status, "limit": limit},
                headers=headers,
                timeout=httpx.Timeout(
                    connect=settings.data_api_connect_timeout_seconds,
                    read=settings.data_api_dashboard_read_timeout_seconds,
                    write=settings.data_api_read_timeout_seconds,
                    pool=settings.data_api_connect_timeout_seconds,
                ),
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable("Administration queue events upstream unavailable") from exc
    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected Administration queue event status")
    return _json_object(response, operation=operation)



def get_ops_project_setup_summary(*, actor_eid: int, page_size: int = 25,
                                  cursor: dict | None = None) -> dict:
    """AP4E summary only via BID_LOG credentials and trusted BFF actor EID.

    Never bridge Accounting token/queue and never parse raw ValuesJson or
    originating bid snapshots for a non-admin user.
    """
    from datetime import datetime
    if type(actor_eid) is not int or not 0 < actor_eid <= 2147483647:
        raise DataAPIConfigurationError("Authenticated EID required")
    if type(page_size) is not int or not 1 <= page_size <= 50:
        raise DataAPIRequestRejected(422, "project_setup_invalid_request")
    params = {"page_size": page_size}
    if cursor is not None:
        if not isinstance(cursor, dict) or set(cursor) != {"createdAtUTC", "setupId"}:
            raise DataAPIRequestRejected(422, "project_setup_invalid_cursor")
        try:
            dt = datetime.fromisoformat(str(cursor["createdAtUTC"]).replace("Z", "+00:00"))
            uid = UUID(str(cursor["setupId"]))
            if dt.tzinfo is None or dt.utcoffset() is None or uid.int == 0:
                raise ValueError("invalid cursor")
        except (ValueError, AttributeError, TypeError):
            raise DataAPIRequestRejected(422, "project_setup_invalid_cursor") from None
        params["after_created_at_utc"] = dt.isoformat()
        params["after_setup_id"] = str(uid)
    operation = "Ops awaiting project setup list"
    try:
        response = _get_http_client().get(
            "/v1/project-setups/ops/awaiting-information", params=params,
            headers=_request_headers(include_service_auth=True, actor_eid=actor_eid),
        )
    except (httpx.TimeoutException, httpx.RequestError):
        raise DataAPIUnavailable("Ops setup discovery unavailable") from None
    detail = _detail(response)
    if response.status_code == 503 and detail == "project_setup_reads_disabled":
        raise DataAPIProjectSetupDisabled()
    if response.status_code == 503 and detail == "project_setup_ops_discovery_disabled":
        raise DataAPIProjectSetupOpsDiscoveryDisabled()
    if response.status_code == 503 and detail == "service_auth_unavailable":
        raise DataAPIProjectSetupServiceUnavailable()
    if response.status_code == 403 and detail == "project_setup_forbidden":
        raise DataAPIRequestRejected(403, detail)
    if response.status_code == 422 and detail in (
            "project_setup_invalid_cursor", "project_setup_invalid_request"):
        raise DataAPIRequestRejected(422, detail)
    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse("Unexpected Ops setup response")
    value = _json_object(response, operation=operation)
    try:
        if set(value) != {"items", "nextCursor", "persistence"} or value["persistence"] != "SQL_DRAFT_ONLY":
            raise ValueError("unexpected response fields")
        items = value["items"]
        if not isinstance(items, list) or len(items) > page_size:
            raise ValueError("invalid items")
        ids = set()
        last = None
        required = {"setupId", "childId", "originalBidLogId", "revision", "jobName",
                    "createdAtUTC", "updatedAtUTC", "setupState", "numberingState", "externalState"}
        for item in items:
            if not isinstance(item, dict) or set(item) != required:
                raise ValueError("invalid item keys")
            sid, cid = UUID(str(item["setupId"])), UUID(str(item["childId"]))
            if sid.int == 0 or cid.int == 0 or sid in ids:
                raise ValueError("invalid item identity")
            ids.add(sid)
            if (type(item["revision"]) is not int or item["revision"] <= 0
                or type(item["originalBidLogId"]) is not int or item["originalBidLogId"] <= 0
                or (item["jobName"] is not None and
                    (type(item["jobName"]) is not str or len(item["jobName"]) > 1000))
                or item["setupState"] != "PENDING_SETUP"
                or item["numberingState"] != "AWAITING_JOB_NUMBER"
                or item["externalState"] != "NOT_CONNECTED"):
                raise ValueError("invalid state")
            created = datetime.fromisoformat(str(item["createdAtUTC"]).replace("Z", "+00:00"))
            updated = datetime.fromisoformat(str(item["updatedAtUTC"]).replace("Z", "+00:00"))
            if created.tzinfo is None or updated.tzinfo is None:
                raise ValueError("invalid dates")
            if last is not None and created < last[0]:
                raise ValueError("out of order")
            last = (created, sid)
        next_cursor = value["nextCursor"]
        if next_cursor is not None:
            if (not items or not isinstance(next_cursor, dict)
                    or set(next_cursor) != {"createdAtUTC", "setupId"}):
                raise ValueError("invalid continuation")
            next_id = UUID(str(next_cursor["setupId"]))
            next_date = datetime.fromisoformat(str(next_cursor["createdAtUTC"]).replace("Z", "+00:00"))
            if next_id != last[1] or next_date != last[0] or next_date.tzinfo is None:
                raise ValueError("invalid continuation identity")
    except (ValueError, TypeError, KeyError, AttributeError):
        raise DataAPIInvalidResponse("Invalid Ops setup summary contract") from None
    return value


# AP4F - fixed draft-authoring domain calls through the existing pooled client.
_SETUP_ERRORS = {
    401: {"missing_authenticated_user"},
    403: {"project_setup_forbidden"},
    404: {"project_setup_not_found"},
    409: {"project_setup_conflict", "project_setup_award_sync_pending",
          "project_setup_award_version_changed", "project_setup_child_selection_required"},
    422: {"project_setup_invalid_request", "project_setup_invalid_identity"},
    503: {"project_setup_reads_disabled", "project_setup_writes_disabled",
          "project_setup_award_source_unavailable", "project_setup_busy",
          "service_auth_unavailable", "sql_unavailable", "project_setup_unavailable"},
}

def _project_setup_authoring_request(method, path, *, actor_eid, body=None, persistence="SQL_DRAFT_ONLY"):
    if type(actor_eid) is not int or actor_eid <= 0:
        raise DataAPIConfigurationError("Authenticated actor required.")
    try:
        response = _get_http_client().request(method, path, json=body,
            headers=_request_headers(include_service_auth=True, actor_eid=actor_eid))
    except (httpx.TimeoutException, httpx.RequestError):
        # No automatic retry for an uncertain draft write.
        raise DataAPIUnavailable("Project setup request unavailable.") from None
    if response.status_code != 200:
        code = _detail(response)
        if code in _SETUP_ERRORS.get(response.status_code, set()):
            raise DataAPIRequestRejected(response.status_code, code)
        if response.status_code == 422:
            raise DataAPIRequestRejected(422, "project_setup_invalid_request")
        _raise_common_failure(response, operation="Project setup authoring")
        raise DataAPIInvalidResponse("Unexpected project setup response.")
    result = _json_object(response, operation="Project setup authoring")
    if result.get("persistence") != persistence:
        raise DataAPIInvalidResponse("Invalid project setup persistence.")
    return result


def get_project_setup_award_context(*, bid_id: int, actor_eid: int) -> dict:
    result = _project_setup_authoring_request("GET",
        f"/v1/project-setups/authoring/awards/{bid_id}", actor_eid=actor_eid)
    if (result.get("originalBidLogId") != bid_id
        or result.get("mode") not in {"CREATE_INITIAL", "RESUME", "CHOOSE_CHILD", "EXISTING_JOB_REVIEW"}
        or result.get("externalState") != "NOT_CONNECTED"
        or not isinstance(result.get("choices"), list) or len(result["choices"]) > 50):
        raise DataAPIInvalidResponse("Invalid award start context.")
    return result


def start_initial_project_setup(*, bid_id: int, actor_eid: int, body: dict) -> dict:
    result = _project_setup_authoring_request("POST",
        f"/v1/project-setups/authoring/awards/{bid_id}/start", actor_eid=actor_eid, body=body)
    draft = result.get("setup")
    try:
        if (result.get("action") not in {"CREATED", "RESUMED"}
                or result.get("externalState") != "NOT_CONNECTED"
                or type(result.get("externalWrites")) is not int or result["externalWrites"] != 0
                or not isinstance(draft, dict) or draft.get("originalBidLogId") != bid_id
                or not UUID(draft["setupId"]).int or not UUID(draft["childId"]).int
                or type(draft.get("revision")) is not int or draft["revision"] < 1
                or any(draft.get(k) is not None for k in ("jobNumber", "cognitoEntryId", "jobListId"))):
            raise ValueError()
    except (KeyError, ValueError, TypeError, AttributeError):
        raise DataAPIInvalidResponse("Invalid draft start response.") from None
    return result


def edit_project_setup_draft(*, setup_id: UUID, actor_eid: int, body: dict) -> dict:
    result = _project_setup_authoring_request("PATCH",
        f"/v1/project-setups/authoring/drafts/{setup_id}/edits", actor_eid=actor_eid, body=body)
    if (result.get("setupId") != str(setup_id)
            or result.get("operationId") != body["operationId"]
            or type(result.get("revision")) is not int or result["revision"] < 1
            or result.get("action") not in {"UPDATED", "UNCHANGED"}
            or type(result.get("replayed")) is not bool or result.get("persisted") is not True
            or type(result.get("externalWrites")) is not int or result["externalWrites"] != 0
            or result.get("sharedChangesState") != "NOT_DISPATCHED"):
        raise DataAPIInvalidResponse("Invalid draft edit receipt.")
    return result


# AP4F1 read-only directory. Strict response shape, no browser-chosen actor or
# provider writes. The bridge independently authorizes its SQL reference read.
def get_project_setup_identity_directory(*, actor_eid: int) -> dict:
    result = _project_setup_authoring_request(
        "GET", "/v1/project-setups/authoring/identities", actor_eid=actor_eid
    )
    if (result.get("source") != "RIGGSDATAHUB_VERIFIED_REFERENCES"
            or result.get("externalState") != "NOT_CONNECTED"
            or result.get("unavailable") != ["architectLookupId", "structuralEngineerLookupId"]):
        raise DataAPIInvalidResponse("Invalid setup identity directory contract.")
    for group in ("gcs", "itUsers", "employees"):
        values = result.get(group)
        if not isinstance(values, list) or len(values) > 10000:
            raise DataAPIInvalidResponse("Invalid setup identity directory.")
        found = set()
        for entry in values:
            if not isinstance(entry, dict) or set(entry) != {"id", "label"}:
                raise DataAPIInvalidResponse("Invalid identity choice.")
            ident, label = entry["id"], entry["label"]
            if not isinstance(label, str) or not 0 < len(label) <= 255:
                raise DataAPIInvalidResponse("Invalid directory label.")
            if group == "gcs":
                import re
                valid = isinstance(ident, str) and re.fullmatch(r"140-[1-9][0-9]*", ident) is not None
            else:
                valid = type(ident) is int and 0 < ident <= 2147483647
            if not valid or ident in found:
                raise DataAPIInvalidResponse("Invalid or duplicate directory identity.")
            found.add(ident)
    return result


# AP4F3D verified Form 206 candidate directory. The provider token stays on bridge.
def get_project_setup_form206_directory(*, actor_eid: int, project_editor: bool = False) -> dict:
    result = _project_setup_authoring_request(
        "GET", "/v1/project-setups/authoring/form206" + ("?projectEditor=true" if project_editor else ""), actor_eid=actor_eid
    )
    if (result.get("source") != "RIGGSDATAHUB_FORM206_MIRROR"
            or result.get("persistence") != "SQL_DRAFT_ONLY"
            or result.get("externalState") != "NOT_CONNECTED"
            or result.get("selectionVerification") != "COGNITO_REST_ON_DRAFT_SAVE"
            or result.get("externalWrites") != 0):
        raise DataAPIInvalidResponse("Invalid Form 206 directory contract.")
    import re
    for key in ("architects", "engineers"):
        entries = result.get(key)
        if not isinstance(entries, list) or len(entries) > 10000:
            raise DataAPIInvalidResponse("Invalid Form 206 directory group.")
        seen = set()
        for entry in entries:
            # AP4F3S: AP4F3R adds read-only contact metadata. Older deployed
            # bridge images may still return only id/label; accept BOTH shapes.
            # Fail closed on unknown keys or malformed metadata.
            allowed_keys = {"id", "label", "email", "address"}
            if (not isinstance(entry, dict)
                    or not {"id", "label"}.issubset(entry)
                    or not set(entry).issubset(allowed_keys)):
                raise DataAPIInvalidResponse("Invalid Form 206 directory entry.")
            for field, limit in (("email", 320), ("address", 2000)):
                item = entry.get(field)
                if item is not None and (type(item) is not str or len(item) > limit):
                    raise DataAPIInvalidResponse("Invalid Form 206 contact metadata.")
            ident, label = entry["id"], entry["label"]
            if (not isinstance(ident, str) or re.fullmatch(r"206-[1-9][0-9]*", ident) is None
                    or not isinstance(label, str) or not label.strip() or len(label) > 255
                    or ident in seen):
                raise DataAPIInvalidResponse("Invalid Form 206 entry identity.")
            seen.add(ident)
    if {x["id"] for x in result["architects"]} & {x["id"] for x in result["engineers"]}:
        raise DataAPIInvalidResponse("Overlapping Form 206 identity types.")
    return result


# ============================================================
# PRIVATE PM FORECAST DEADLINE — EID + SIGNED OID ARE RECHECKED IN SQL
# ============================================================

def _pm_deadline_admin_request(method: str, *, actor_eid: int,
                               entra_object_id: str, payload: dict | None = None,
                               request_id: str | None = None) -> dict:
    if type(actor_eid) is not int or actor_eid not in (2021, 176):
        raise DataAPIConfigurationError('Administrative actor unavailable')
    try:
        oid = UUID(entra_object_id)
        if not oid.int:
            raise ValueError('zero UUID')
    except (ValueError, TypeError, AttributeError) as exc:
        raise DataAPIConfigurationError('Administrative identity unavailable') from exc
    headers = _request_headers(include_service_auth=True, actor_eid=actor_eid,
                               request_id=request_id)
    headers['X-Riggs-Actor-Entra-OID'] = str(oid)
    operation = 'PM forecast deadline control'
    try:
        response = _timed_data_api_request(
            'pm_deadline_admin',
            lambda: _get_http_client().request(
                method, '/v1/bid-log/admin/pm-forecast-deadline',
                headers=headers, json=payload if method == 'POST' else None,
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError) as exc:
        raise DataAPIUnavailable('Deadline service unavailable') from exc
    if response.status_code in (400, 403, 409, 422):
        raise DataAPIRequestRejected(response.status_code,
                                     _detail(response) or 'pm_deadline_request_rejected')
    _raise_common_failure(response, operation=operation)
    if response.status_code != 200:
        raise DataAPIInvalidResponse('Unexpected deadline status')
    result = _json_object(response, operation=operation)
    if not isinstance(result.get('policy'), dict) or not isinstance(result.get('events'), list) or not isinstance(result.get('lateSubmissions'), list):
        raise DataAPIInvalidResponse('Invalid deadline response')
    return result


def get_pm_deadline_admin(*, actor_eid: int, entra_object_id: str) -> dict:
    return _pm_deadline_admin_request('GET', actor_eid=actor_eid,
                                      entra_object_id=entra_object_id)


def set_pm_deadline_admin(*, actor_eid: int, entra_object_id: str,
                          request_id: str, payload: dict) -> dict:
    if actor_eid != 2021:
        raise DataAPIConfigurationError('Deadline administrator required')
    return _pm_deadline_admin_request('POST', actor_eid=actor_eid,
                                      entra_object_id=entra_object_id,
                                      request_id=request_id, payload=payload)


# M9B: separate CREATED_UNNUMBERED contract, not the old SQL_DRAFT_ONLY envelope.
def request_unnumbered_project_editor(*, actor_eid: int, setup_id: UUID | None = None,
                                      body: dict | None = None, fresh: bool = False) -> dict:
    if type(actor_eid) is not int or actor_eid <= 0 or (body is not None and setup_id is None):
        raise DataAPIRequestRejected(422, 'project_setup_invalid_request')
    path = '/v1/project-setups/jis' + (f'/{setup_id}' if setup_id is not None else '')
    try:
        response = _get_http_client().request('PATCH' if body is not None else 'GET', path, json=body,
            **({'params': {'fresh': 'true'}} if fresh and body is None and setup_id is not None else {}),
            headers=_request_headers(include_service_auth=True, actor_eid=actor_eid))
    except (httpx.TimeoutException, httpx.RequestError):
        raise DataAPIUnavailable('Project editor request unavailable; never replay an uncertain write.') from None
    if response.status_code != 200:
        code = _detail(response)
        if code in _SETUP_ERRORS.get(response.status_code, set()):
            raise DataAPIRequestRejected(response.status_code, code)
        if response.status_code == 422:
            raise DataAPIRequestRejected(422, 'project_setup_invalid_request')
        _raise_common_failure(response, operation='Unnumbered project editor')
        raise DataAPIInvalidResponse('Invalid project editor response.')
    result = _json_object(response, operation='Unnumbered project editor')
    detail = result.get('detail') if body is not None else result
    if not isinstance(detail, dict) or detail.get('externalState') != 'CREATED_UNNUMBERED':
        raise DataAPIInvalidResponse('Invalid project editor state.')
    if setup_id is not None and (detail.get('setupId') != str(setup_id) or detail.get('jobNumber') is not None
                                or detail.get('jobListId') is not None or detail.get('cognitoEntryId') == 966):
        raise DataAPIInvalidResponse('Invalid project editor identity.')
    if body is not None and result.get('result') not in ('NO_CHANGE','VERIFIED'):
        raise DataAPIInvalidResponse('Invalid project editor receipt.')
    return result


def request_unnumbered_project_metrics(*, actor_eid: int, setup_id: UUID, body: dict | None = None) -> dict:
    """M9D2: independent SQL-only SetupID metrics request; never retry a PATCH."""
    if type(actor_eid) is not int or actor_eid <= 0 or not setup_id.int:
        raise DataAPIRequestRejected(422, 'project_setup_invalid_request')
    method = 'PATCH' if body is not None else 'GET'
    try:
        response = _get_http_client().request(method, f'/v1/project-setups/jis/{setup_id}/metrics', json=body,
            headers=_request_headers(include_service_auth=True, actor_eid=actor_eid))
    except (httpx.TimeoutException, httpx.RequestError):
        raise DataAPIUnavailable('Project metrics unavailable; never replay an uncertain write.') from None
    if response.status_code != 200:
        code = _detail(response)
        metric_errors = {
            403: {'project_metrics_forbidden'}, 404: {'project_metrics_job_not_found'},
            409: {'project_metrics_active_job_required','project_metrics_operation_conflict',
                  'project_metrics_revision_conflict','project_metrics_award_link_pending'},
            422: {'project_metrics_invalid_request'},
            503: {'project_metrics_busy','project_metrics_unavailable'},
        }
        if code in metric_errors.get(response.status_code,set()) | _SETUP_ERRORS.get(response.status_code,set()):
            raise DataAPIRequestRejected(response.status_code, code)
        if response.status_code == 422:
            raise DataAPIRequestRejected(422,'project_metrics_invalid_request')
        _raise_common_failure(response,operation='Unnumbered project metrics')
        raise DataAPIInvalidResponse('Invalid project metrics response.')
    result = _json_object(response,operation='Unnumbered project metrics')
    if (result.get('setupId') != str(setup_id) or (type(result.get('projectMetricId')) is not int or result['projectMetricId']<=0 or (str(setup_id)=='b83c8aa6-558b-545e-8bf8-7779236745f8' and result['projectMetricId']!=1))
            or type(result.get('revision')) is not int or result['revision'] < 1):
        raise DataAPIInvalidResponse('Invalid project metrics identity.')
    if body is not None and result.get('result') not in ('UPDATED','REPLAYED'):
        raise DataAPIInvalidResponse('Invalid project metrics receipt.')
    return result


def request_field_team_availability(*, actor_eid: int, role: str, employee_eid: int | None = None) -> dict:
    """M9D3A: same-origin BFF read; no browser actor or SQL/provider writes."""
    if (type(actor_eid) is not int or not 0 < actor_eid <= 2147483647 or role not in ('SUPER','FOREMAN')
            or employee_eid is not None and (type(employee_eid) is not int or not 0 < employee_eid <= 2147483647)):
        raise DataAPIRequestRejected(422, 'field_team_invalid_request')
    params = {'role': role}
    if employee_eid is not None:
        params['employeeEid'] = employee_eid
    try:
        response = _get_http_client().request('GET', '/v1/project-setups/jis/field-team/availability',
            params=params, headers=_request_headers(include_service_auth=True, actor_eid=actor_eid))
    except (httpx.TimeoutException, httpx.RequestError):
        raise DataAPIUnavailable('Field team availability unavailable.') from None
    if response.status_code != 200:
        code = _detail(response)
        allowed = {403: {'field_team_forbidden'}, 404: {'field_team_employee_not_found'},
                   422: {'field_team_invalid_request'}, 503: {'field_team_unavailable'}}
        if code in allowed.get(response.status_code,set()):
            raise DataAPIRequestRejected(response.status_code, code)
        _raise_common_failure(response, operation='Field team availability')
        raise DataAPIInvalidResponse('Invalid availability response.')
    result = _json_object(response, operation='Field team availability')
    if (result.get('role') != role or result.get('employeeEid') != employee_eid or result.get('readOnly') is not True
            or not all(isinstance(result.get(k),list) for k in ('employees','currentAssignments','schedules'))
            or employee_eid is None and (result['currentAssignments'] or result['schedules'])):
        raise DataAPIInvalidResponse('Invalid field team identity.')
    return result



def request_setup_staffing(*, actor_eid: int, setup_id: UUID | None = None, job_id: int | None = None, body: dict | None = None) -> dict:
    """SQL-only planning; preserve operation ID and never auto-retry a mutation."""
    if type(actor_eid) is not int or not 0 < actor_eid <= 2147483647:
        raise DataAPIRequestRejected(422, 'field_team_invalid_request')
    if (setup_id is None)==(job_id is None):
        raise DataAPIRequestRejected(422, 'field_team_invalid_request')
    if job_id is not None and (type(job_id) is not int or not 0 < job_id <= 2147483647 or job_id==24):
        raise DataAPIRequestRejected(404, 'field_team_plan_not_found')
    if setup_id is not None and (not isinstance(setup_id, UUID) or not setup_id.int):
        raise DataAPIRequestRejected(422, 'field_team_invalid_request')
    scope = f'numbered/{job_id}' if job_id is not None else str(setup_id)
    try:
        response = _get_http_client().request('PATCH' if body is not None else 'GET',
            f'/v1/project-setups/jis/{scope}/field-team/plans', json=body,
            headers=_request_headers(include_service_auth=True, actor_eid=actor_eid))
    except (httpx.TimeoutException, httpx.RequestError):
        raise DataAPIUnavailable('Staffing outcome unavailable; resolve the exact operation.') from None
    if response.status_code != 200:
        code = _detail(response)
        allowed = {403: {'field_team_forbidden'}, 404: {'field_team_plan_not_found'},
            409: {'field_team_revision_conflict','field_team_operation_conflict'},
            422: {'field_team_invalid_request'}, 503: {'field_team_unavailable','field_team_busy'}}
        if code in allowed.get(response.status_code,set()) | _SETUP_ERRORS.get(response.status_code,set()):
            raise DataAPIRequestRejected(response.status_code, code)
        _raise_common_failure(response, operation='Setup staffing')
        raise DataAPIInvalidResponse('Invalid staffing response.')
    result = _json_object(response, operation='Setup staffing')
    identity_ok = (type(result.get('jobListId')) is int and result['jobListId']==job_id
                   and result.get('setupId') is None) if job_id is not None else (
                   result.get('setupId')==str(setup_id) and result.get('jobListId') is None)
    if job_id is not None:
        import re
        if not isinstance(result.get('snapshotToken'),str) or not re.fullmatch(r'[0-9A-F]{64}',result['snapshotToken']):
            raise DataAPIInvalidResponse('Invalid staffing snapshot.')
    if (not identity_ok or type(result.get('revision')) is not int
            or not 0 <= result['revision'] <= 9007199254740991):
        raise DataAPIInvalidResponse('Invalid staffing identity.')
    if body is None:
        if type(result.get('canEdit')) is not bool or not isinstance(result.get('plans'),list):
            raise DataAPIInvalidResponse('Invalid staffing plans.')
    elif (result.get('operationId') != body['operationId'] or result['revision'] != body['expectedRevision'] + 1
          or type(result.get('replayed')) is not bool or type(result.get('scheduleId')) is not int
          or not 0 < result['scheduleId'] <= 9007199254740991
          or body.get('scheduleId') is not None and result['scheduleId'] != body['scheduleId']):
        raise DataAPIInvalidResponse('Invalid staffing operation receipt.')
    return result


def request_numbered_project_editor(*,actor_eid:int,job_id:int,body:dict|None=None,fresh:bool=False):
    if type(job_id) is not int or job_id<=0 or job_id==24 or type(actor_eid) is not int or actor_eid<=0:
        raise DataAPIRequestRejected(404,'project_setup_not_found')
    try:
        response=_get_http_client().request('PATCH' if body is not None else 'GET',f'/v1/project-setups/jis/numbered/{job_id}',json=body,
            **({'params':{'fresh':'true'}} if fresh and body is None else {}),headers=_request_headers(include_service_auth=True,actor_eid=actor_eid))
    except (httpx.TimeoutException,httpx.RequestError):raise DataAPIUnavailable('Project editor request unavailable; never replay an uncertain write.') from None
    if response.status_code!=200:
        code=_detail(response)
        if code in _SETUP_ERRORS.get(response.status_code,set()):raise DataAPIRequestRejected(response.status_code,code)
        if response.status_code==422:raise DataAPIRequestRejected(422,'project_setup_invalid_request')
        _raise_common_failure(response,operation='Numbered project editor')
        raise DataAPIInvalidResponse('Invalid project editor response.')
    result=_json_object(response,operation='Numbered project editor')
    if body is not None and body.get('expectedSupplementalRevision') is not None:
        # A confirmed SQL receipt is deliberately distinct from a provider
        # PATCH receipt. Never downgrade an owned command to the old result.
        authority=result.get('supplementalAuthority')
        fields=result.get('changedFields');queued=result.get('queuedSync')
        revision=authority.get('revision') if isinstance(authority,dict) else None
        if (result.get('jobListId')!=job_id or result.get('cognitoEntryId')!=body.get('expectedEntryId')
                or not isinstance(result.get('jobNumber'),str) or not result['jobNumber'].strip() or result['jobNumber']=='11111'
                or not isinstance(authority,dict) or authority.get('mode')!='SQL' or not isinstance(revision,str)
                or len(revision)!=16 or any(c not in '0123456789abcdefABCDEF' for c in revision)
                or not isinstance(authority.get('values'),dict) or len(authority['values'])!=42
                or not isinstance(fields,list) or not all(isinstance(k,str) and k in body['changes'] for k in fields)
                or len(set(fields))!=len(fields) or result.get('result')!=('SQL_SAVED' if fields else 'SQL_NO_CHANGE')
                or queued!= (['COGNITO'] if fields else [])
                or (revision.upper()!=body['expectedSupplementalRevision'].upper())!=bool(fields)):
            raise DataAPIInvalidResponse('Invalid numbered SQL supplemental receipt.')
        return result
    detail=result.get('detail') if body is not None else result
    if not isinstance(detail,dict) or detail.get('externalState')!='NUMBERED' or detail.get('jobListId')!=job_id or detail.get('setupId') is not None or detail.get('cognitoEntryId') in (966,1199) or not detail.get('jobNumber') or (body is not None and result.get('result') not in ('NO_CHANGE','VERIFIED')):
        raise DataAPIInvalidResponse('Invalid numbered project editor identity.')
    return result


def request_numbered_atomic(*,actor_eid:int,job_id:int,body:dict|None=None,receipt:bool=False):
    """Fixed typed route; receipt lookup is not an automatic write retry."""
    import re
    from .project_jis_atomic_contract import CORE_KEYS,SUPPLEMENTAL_KEYS,AtomicJisProxyRequest
    if type(job_id) is not int or not 0<job_id<=2147483647 or job_id==24 or type(actor_eid) is not int or actor_eid<=0:
        raise DataAPIRequestRejected(404,'project_setup_not_found')
    if body is not None:body=AtomicJisProxyRequest.model_validate(body).model_dump(mode='json')
    elif receipt:raise DataAPIRequestRejected(422,'project_setup_invalid_request')
    suffix='/status' if body is None else '/receipt' if receipt else ''
    try:
        response=_get_http_client().request('GET' if body is None else 'POST',f'/v1/project-setups/jis/numbered/{job_id}/atomic{suffix}',json=body,
            headers=_request_headers(include_service_auth=True,actor_eid=actor_eid))
    except (httpx.TimeoutException,httpx.RequestError):raise DataAPIUnavailable('Project save unavailable; check the original receipt, do not replay.') from None
    if response.status_code!=200:
        code=_detail(response)
        if code in _SETUP_ERRORS.get(response.status_code,set()):raise DataAPIRequestRejected(response.status_code,code)
        if response.status_code==422:raise DataAPIRequestRejected(422,'project_setup_invalid_request')
        _raise_common_failure(response,operation='Atomic project editor')
        raise DataAPIInvalidResponse('Invalid atomic project response.')
    r=_json_object(response,operation='Atomic project editor')
    def need(ok):
        if not ok:raise DataAPIInvalidResponse('Invalid atomic project receipt.')
    def revision(v,n):return isinstance(v,str) and re.fullmatch('[0-9a-fA-F]{'+str(n)+'}',v) is not None
    need(type(r.get('jobListId')) is int and r['jobListId']==job_id)
    if body is not None and r.get('result')=='RECEIPT_NOT_FOUND':
        need(receipt and set(r)=={'result','operationId','jobListId'} and r['operationId']==body['operationId'])
        return r
    need(type(r.get('cognitoEntryId')) is int and r['cognitoEntryId']>0 and r['cognitoEntryId'] not in (966,1199)
         and isinstance(r.get('jobNumber'),str) and bool(r['jobNumber'].strip()) and r['jobNumber']!='11111')
    if body is None:
        need(revision(r.get('coreRevision'),64) and revision(r.get('supplementalRevision'),16) and all(type(r.get(k)) is bool for k in ('syncPending','saveBlocked','canEdit')))
        return r
    need(r['cognitoEntryId']==body['expectedEntryId'] and r['jobNumber']==body['expectedJobNumber'] and r.get('operationId')==body['operationId'])
    need(type(r.get('replayed')) is bool and r.get('requiresRefresh') is r['replayed'] and (not receipt or r['replayed']))
    changed=False
    for lane,keys,n in (('core',CORE_KEYS,64),('supplemental',SUPPLEMENTAL_KEYS,16)):
        a=r.get(lane+'Authority');fields=r.get(lane+'ChangedFields');delta=body[lane+'Changes'] or {}
        need(isinstance(a,dict) and a.get('mode')=='SQL' and revision(a.get('revision'),n) and isinstance(a.get('values'),dict) and set(a['values'])==keys)
        need(isinstance(fields,list) and all(isinstance(k,str) and k in delta for k in fields) and len(set(fields))==len(fields))
        need((a['revision'].upper()!=body['expected'+lane.capitalize()+'Revision'].upper())==bool(fields))
        changed=changed or bool(fields)
    need(r.get('result')==('SQL_SAVED' if changed else 'SQL_NO_CHANGE'))
    core_projection=any(k not in ('plannedStartDate','plannedEndDate','scheduleNotes') for k in r['coreChangedFields'])
    sharepoint_projection=core_projection or bool(set(r['supplementalChangedFields']) & frozenset('bond comments scope ownerName ownerStreetAddress ownerCityStateZip ownerEmail gcPmOffice gcPmMobile gcPmEmail'.split()))
    for key,required in (('cognitoOutboxId',core_projection or bool(r['supplementalChangedFields'])),('sharePointOutboxId',sharepoint_projection)):
        v=r.get(key);need(isinstance(v,str) and re.fullmatch(r'[1-9][0-9]{0,18}',v) and int(v)<=9223372036854775807 if required else v is None)
    need(r['cognitoOutboxId'] is None or r['cognitoOutboxId']!=r['sharePointOutboxId'])
    return r


# External Team: typed project scope and session actor; no provider credentials in BFF.
def request_project_external_team(*,actor_eid:int,setup_id:UUID|None=None,job_id:int|None=None,body:dict|None=None):
    if (type(actor_eid) is not int or actor_eid<=0 or (setup_id is None)==(job_id is None)
            or job_id is not None and (type(job_id) is not int or not 0<job_id<=2147483647 or job_id==24)):
        raise DataAPIRequestRejected(404,'project_setup_not_found')
    scope=f'/numbered/{job_id}' if job_id is not None else f'/{setup_id}'
    try:
        response=_get_http_client().request('PUT' if body is not None else 'GET',f'/v1/project-setups/jis{scope}/external-team',json=body,
            headers=_request_headers(include_service_auth=True,actor_eid=actor_eid))
    except (httpx.TimeoutException,httpx.RequestError):
        raise DataAPIUnavailable('External team unavailable. Verify the saved list before editing again.') from None
    if response.status_code!=200:
        code=_detail(response)
        if code in _SETUP_ERRORS.get(response.status_code,set()):raise DataAPIRequestRejected(response.status_code,code)
        if response.status_code==422:raise DataAPIRequestRejected(422,'project_setup_invalid_request')
        _raise_common_failure(response,operation='External team')
        raise DataAPIInvalidResponse('Invalid external team response.')
    result=_json_object(response,operation='External team')
    if result.get('setupId')!=(str(setup_id) if setup_id is not None else None) or result.get('jobListId')!=job_id or (body is not None and result.get('operationId')!=body.get('operationId')):
        raise DataAPIInvalidResponse('External team identity mismatch.')
    return result


def request_numbered_atomic_recovery(*,actor_eid:int,job_id:int,body:dict):
    """Receipt status only. Never send a command to the mutation route."""
    from .project_jis_atomic_contract import AtomicJisRecoveryRequest
    if type(job_id) is not int or not 0<job_id<=2147483647 or job_id==24 or type(actor_eid) is not int or actor_eid<=0:
        raise DataAPIRequestRejected(404,'project_setup_not_found')
    body=AtomicJisRecoveryRequest.model_validate(body).model_dump(mode='json')
    try:
        response=_get_http_client().request('POST',f'/v1/project-setups/jis/numbered/{job_id}/atomic/recovery',json=body,
            headers=_request_headers(include_service_auth=True,actor_eid=actor_eid))
    except (httpx.TimeoutException,httpx.RequestError):
        raise DataAPIUnavailable('Project receipt unavailable.') from None
    if response.status_code!=200:
        code=_detail(response)
        if code in _SETUP_ERRORS.get(response.status_code,set()):raise DataAPIRequestRejected(response.status_code,code)
        if response.status_code==422:raise DataAPIRequestRejected(422,'project_setup_invalid_request')
        _raise_common_failure(response,operation='Atomic receipt recovery')
        raise DataAPIInvalidResponse('Invalid receipt recovery response.')
    r=_json_object(response,operation='Atomic receipt recovery')
    if (set(r)!={'result','jobListId','cognitoEntryId','jobNumber','operationId','requestHash'}
        or r['result'] not in ('RECEIPT_COMMITTED','RECEIPT_NOT_FOUND') or type(r['jobListId']) is not int or r['jobListId']!=job_id
        or type(r['cognitoEntryId']) is not int or r['cognitoEntryId']!=body['expectedEntryId'] or r['jobNumber']!=body['expectedJobNumber']
        or r['operationId']!=body['operationId'] or r['requestHash']!=body['requestHash'].upper()):
        raise DataAPIInvalidResponse('Invalid receipt recovery identity.')
    return r


def project_initialization_request(*, setup_id: UUID, actor_eid: int, body=None):
    action='initialization' if body is None else 'initialize'
    result=_project_setup_authoring_request('GET' if body is None else 'POST',
        f'/v1/project-setups/authoring/drafts/{setup_id}/{action}', actor_eid=actor_eid,
        body=body,persistence='INITIALIZATION_RECEIPT')
    lanes=result.get('lanes')
    states={'ABSENT','ARMED','OBSERVED','VERIFIED','REVIEW','DISABLED'}
    if (set(result)!={'setupId','persistence','enabled','canCreate','lanes'} or result.get('setupId')!=str(setup_id)
        or type(result.get('enabled')) is not bool or type(result.get('canCreate')) is not bool
        or not isinstance(lanes,dict) or set(lanes)!={'FORM19','GROUP','FOLDER'}
        or any(not isinstance(v,str) or v not in states for v in lanes.values())
        or (result['canCreate'] and (not result['enabled'] or lanes['FORM19']!='ABSENT'))
        or (not result['enabled'] and any(v!='DISABLED' for v in lanes.values()))):
        raise DataAPIInvalidResponse('Invalid project initialization receipt.')
    return result
