from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID, uuid4

import httpx

from .config import get_settings
from . import data_api as shared_transport

def _get_http_client():
    try:
        return shared_transport._get_http_client()
    except shared_transport.DataAPIConfigurationError as exc:
        raise DataAPIConfigurationError("Accounting transport unavailable.") from exc



settings = get_settings()


# -----------------------------------------------------------------------------
# Exceptions
# -----------------------------------------------------------------------------

class DataAPIError(Exception):
    """Base exception for Riggs Data API client failures."""


class DataAPIConfigurationError(DataAPIError):
    """Required server-side Data API configuration is missing or invalid."""


class DataAPIEdgeRejected(DataAPIError):
    """Cloudflare Access rejected the application before the Data API."""


class DataAPIServiceAuthRejected(DataAPIError):
    """The Riggs Data API rejected the Accounting application credential."""


class DataAPIUserNotFound(DataAPIError):
    """No active Riggs identity matched the validated Entra Object ID."""


class DataAPIIdentityConflict(DataAPIError):
    """The Entra Object ID maps to conflicting Riggs identity records."""


class DataAPISQLCapacityUnavailable(DataAPIError):
    """The Data API could not acquire SQL connection capacity."""


class DataAPISQLUnavailable(DataAPIError):
    """The Data API could not reach RiggsDataHub."""


class DataAPIUnavailable(DataAPIError):
    """The Riggs Data API could not be reached or failed server-side."""


class DataAPIInvalidResponse(DataAPIError):
    """The Riggs Data API returned an unexpected response contract."""


class DataAPIRequestRejected(DataAPIError):
    """The Data API intentionally rejected a domain/delegated request."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(
            f"Riggs Data API rejected request: HTTP {status_code} {detail}"
        )
        self.status_code = status_code
        self.detail = detail


class DataAPITicketNotFound(DataAPIError):
    """The requested Accounting ticket no longer exists."""


class DataAPITicketVoided(DataAPIError):
    """The Accounting ticket was voided by its source and cannot be edited."""


class DataAPITicketConcurrencyConflict(DataAPIError):
    """The Accounting ticket changed after the caller loaded it."""


class DataAPIActorNotAuthorized(DataAPIError):
    """The authenticated Riggs user is not authorized for the ticket write."""


class DataAPIInvalidTicketStatus(DataAPIError):
    """The requested Accounting ticket status is not valid."""


class DataAPIInvalidManualTicket(DataAPIError):
    """The requested manual/no-order Accounting ticket is invalid."""


class DataAPIManualJobNotFound(DataAPIError):
    """The requested job number could not be resolved for manual ticketing."""


# -----------------------------------------------------------------------------
# Response models
# -----------------------------------------------------------------------------

@dataclass(frozen=True)
class AccountingAccessUser:
    eid: int
    it_user_id: int
    display_name: str
    microsoft_username: str | None
    entra_object_id: str
    app_role: str


# -----------------------------------------------------------------------------
# Request / response helpers
# -----------------------------------------------------------------------------

def _request_headers(
    *,
    include_service_auth: bool,
    actor_eid: int | None = None,
    request_id: str | None = None,
    user_bearer_token: str | None = None,
    delegated_session_id: str | None = None,
) -> dict[str, str]:
    if not (settings.accounting_data_api_client_token.strip()
            and settings.accounting_data_api_cf_access_client_id.strip()
            and settings.accounting_data_api_cf_access_client_secret.strip()):
        raise DataAPIConfigurationError("Accounting credentials are incomplete.")
    if (settings.accounting_data_api_client_token.strip() == settings.data_api_client_token.strip()
            or settings.accounting_data_api_cf_access_client_id.strip() == settings.data_api_cf_access_client_id.strip()):
        raise DataAPIConfigurationError("Accounting requires independent service credentials.")
    headers = {"X-Request-ID": request_id or str(uuid4())}

    if user_bearer_token is not None:
        bearer_token = str(user_bearer_token).strip()
        if not bearer_token:
            raise DataAPIConfigurationError(
                "Delegated Microsoft user token is empty."
            )
        headers["Authorization"] = f"Bearer {bearer_token}"

    if delegated_session_id is not None:
        session_id = str(delegated_session_id).strip()
        if not session_id:
            raise DataAPIConfigurationError(
                "Delegated Data API session ID is empty."
            )
        headers["X-Riggs-Delegated-Session"] = session_id

    cf_client_id = settings.accounting_data_api_cf_access_client_id.strip()
    cf_client_secret = settings.accounting_data_api_cf_access_client_secret.strip()

    if cf_client_id or cf_client_secret:
        if not (cf_client_id and cf_client_secret):
            raise DataAPIConfigurationError(
                "Cloudflare Access credentials are only partially configured."
            )

        headers["CF-Access-Client-Id"] = cf_client_id
        headers["CF-Access-Client-Secret"] = cf_client_secret

    if include_service_auth:
        client_token = settings.accounting_data_api_client_token.strip()

        if not client_token:
            raise DataAPIConfigurationError(
                "Accounting Data API client token is not configured."
            )

        headers["X-Riggs-Client-Token"] = client_token

    if actor_eid is not None:
        if actor_eid <= 0:
            raise DataAPIConfigurationError(
                "Authenticated Riggs user EID must be positive."
            )

        headers["X-Riggs-User-EID"] = str(actor_eid)

    return headers


def _portal_headers(actor_eid,actor_oid):
    if type(actor_eid) is not int or not 0<actor_eid<=2147483647:
        raise DataAPIConfigurationError('Accounting principal unavailable.')
    try:
        oid=str(UUID(actor_oid))
        headers=shared_transport._request_headers(include_service_auth=True,actor_eid=actor_eid)
    except (ValueError,TypeError,AttributeError,shared_transport.DataAPIConfigurationError) as exc:
        raise DataAPIConfigurationError('Portal principal or connection unavailable.') from exc
    headers['X-Riggs-Actor-Entra-OID']=oid
    return headers


def _portal_read(native_path: str, *, actor_eid: int, actor_oid: str,
                 legacy_path: str | None = None, params=None):
    """Shared portal connection for native Accounting reads.

    Only the local development app can use the known old read endpoint when
    the additive Bridge route has not been installed. An authorization error,
    missing business record, or failed request is never a fallback signal.
    No mutations are retried through another service identity.
    """
    headers=_portal_headers(actor_eid,actor_oid)
    client = _get_http_client()
    response = client.get(native_path, params=params, headers=headers)
    if (legacy_path and settings.auth_mode == "dev" and not settings.is_production_runtime
            and response.status_code == 404 and _response_detail(response) == "Not Found"):
        return client.get(legacy_path, params=params,
                          headers=_request_headers(include_service_auth=True, actor_eid=actor_eid))
    if response.status_code == 403 and _response_detail(response) == "portal_accounting_forbidden":
        raise DataAPIActorNotAuthorized("Accounting access revoked or principal mismatch.")
    return response


def _response_detail(response: httpx.Response) -> str | None:
    try:
        payload = response.json()
    except ValueError:
        return None

    if not isinstance(payload, dict):
        return None

    detail = payload.get("detail")
    return str(detail) if detail is not None else None


def _raise_common_failure(
    response: httpx.Response,
    *,
    operation: str,
) -> None:
    if response.status_code in {301, 302, 303, 307, 308, 403}:
        raise DataAPIEdgeRejected(
            f"Cloudflare Access rejected the {operation} request."
        )

    detail = _response_detail(response)

    if response.status_code == 401:
        # Cloudflare Access returns an HTML/non-JSON 401 when its service
        # credentials are rejected. The Riggs Data API returns a JSON
        # {"detail": ...} response when the Accounting application token is
        # rejected. Keep those two authentication layers distinguishable.
        if detail is None:
            raise DataAPIEdgeRejected(
                f"Cloudflare Access rejected the {operation} request."
            )

        raise DataAPIServiceAuthRejected(
            f"Riggs Data API rejected Accounting service authentication "
            f"during {operation}."
        )

    if response.status_code == 503:
        if detail == "sql_capacity_unavailable":
            raise DataAPISQLCapacityUnavailable(
                "Riggs Data API SQL capacity is temporarily unavailable."
            )

        if detail == "sql_unavailable":
            raise DataAPISQLUnavailable(
                "Riggs Data API cannot currently reach RiggsDataHub."
            )

        raise DataAPIUnavailable(
            f"Riggs Data API {operation} returned HTTP 503."
        )

    if response.status_code >= 500:
        raise DataAPIUnavailable(
            f"Riggs Data API {operation} returned HTTP "
            f"{response.status_code}."
        )


def _parse_json_object(
    response: httpx.Response,
    *,
    operation: str,
) -> dict:
    try:
        payload = response.json()
    except ValueError as exc:
        raise DataAPIInvalidResponse(
            f"Riggs Data API {operation} returned invalid JSON."
        ) from exc

    if not isinstance(payload, dict):
        raise DataAPIInvalidResponse(
            f"Riggs Data API {operation} returned an invalid JSON structure."
        )

    return payload


def _parse_json_array(
    response: httpx.Response,
    *,
    operation: str,
) -> list[dict]:
    try:
        payload = response.json()
    except ValueError as exc:
        raise DataAPIInvalidResponse(
            f"Riggs Data API {operation} returned invalid JSON."
        ) from exc

    if not isinstance(payload, list) or not all(
        isinstance(item, dict)
        for item in payload
    ):
        raise DataAPIInvalidResponse(
            f"Riggs Data API {operation} returned an invalid JSON structure."
        )

    return payload


# -----------------------------------------------------------------------------
# Readiness
# -----------------------------------------------------------------------------

def check_data_api_ready() -> dict:
    """
    Verify that the Accounting backend can pass Cloudflare Access, reach the
    Riggs Data API, and that the Data API can reach RiggsDataHub.

    /ready does not require X-Riggs-Client-Token.
    """

    try:
        response = _get_http_client().get(
            "/ready",
            headers=shared_transport._request_headers(
                include_service_auth=False,
            ),
        )
    except shared_transport.DataAPIConfigurationError as exc:
        raise DataAPIConfigurationError("Portal connection unavailable.") from exc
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
            "Riggs Data API readiness check returned an unexpected status."
        )

    payload = _parse_json_object(
        response,
        operation="readiness check",
    )

    if payload.get("status") != "ok":
        raise DataAPIInvalidResponse(
            "Riggs Data API reported an unhealthy application status."
        )

    if payload.get("sql") != "connected":
        raise DataAPIInvalidResponse(
            "Riggs Data API reported SQL as unavailable."
        )

    return payload


# -----------------------------------------------------------------------------
# Accounting user resolution
# -----------------------------------------------------------------------------

def resolve_accounting_user(
    entra_object_id: str,
) -> AccountingAccessUser:
    """
    Resolve an already-authenticated Microsoft Entra Object ID through:

        POST /v1/access/bid-log/accounting/resolve

    Microsoft token validation and tenant validation happen in this application
    before this function is called.
    """

    try:
        normalized_object_id = str(UUID(entra_object_id))
    except (ValueError, TypeError, AttributeError) as exc:
        raise DataAPIInvalidResponse(
            "Invalid Microsoft Entra Object ID supplied to the Data API client."
        ) from exc

    try:
        response = _get_http_client().post(
            "/v1/access/bid-log/accounting/resolve",
            json={
                "entraObjectId": normalized_object_id,
            },
            headers=shared_transport._request_headers(
                include_service_auth=True,
            ),
        )
    except shared_transport.DataAPIConfigurationError as exc:
        raise DataAPIConfigurationError("Portal credentials are unavailable.") from exc
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API identity request timed out."
        ) from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API."
        ) from exc

    if response.status_code == 404:
        raise DataAPIUserNotFound(
            "No active Accounting user matched the Entra Object ID."
        )

    if response.status_code == 409:
        raise DataAPIIdentityConflict(
            "The Entra Object ID maps to conflicting Riggs identity records."
        )

    _raise_common_failure(
        response,
        operation="Accounting identity resolution",
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Riggs Data API Accounting identity resolution returned an "
            "unexpected status."
        )

    payload = _parse_json_object(
        response,
        operation="Accounting identity resolution",
    )

    try:
        eid = int(payload["eid"])
        it_user_id = int(payload["itUserId"])
        display_name = str(payload["displayName"]).strip()
        returned_oid = str(UUID(str(payload["entraObjectId"])))
        app_role = str(payload["appRole"]).strip().upper()

        microsoft_username_raw = payload.get("microsoftUsername")
        microsoft_username = (
            str(microsoft_username_raw).strip()
            if microsoft_username_raw
            else None
        )
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        raise DataAPIInvalidResponse(
            "Riggs Data API Accounting identity response is missing or has "
            "invalid required fields."
        ) from exc

    if eid <= 0 or it_user_id <= 0 or not display_name or app_role not in {"ADMIN", "ACCOUNTING", "VIEWER"}:
        raise DataAPIInvalidResponse(
            "Riggs Data API Accounting identity response contains invalid values."
        )

    if returned_oid != normalized_object_id:
        raise DataAPIInvalidResponse(
            "Riggs Data API Accounting identity response returned a different "
            "Entra Object ID."
        )

    return AccountingAccessUser(
        eid=eid,
        it_user_id=it_user_id,
        display_name=display_name,
        microsoft_username=microsoft_username,
        entra_object_id=returned_oid,
        app_role=app_role,
    )



# -----------------------------------------------------------------------------
# Accounting usage telemetry
# -----------------------------------------------------------------------------

def _accounting_usage_request(
    path: str,
    payload: dict,
    *,
    actor_eid: int,
    operation: str,
) -> dict:
    try:
        response = _get_http_client().post(
            path,
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                actor_eid=actor_eid,
            ),
        )
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            f"Riggs Data API {operation} request timed out."
        ) from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            f"Unable to connect to the Riggs Data API during {operation}."
        ) from exc

    _raise_common_failure(
        response,
        operation=operation,
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            f"Riggs Data API {operation} returned an unexpected status."
        )

    return _parse_json_object(
        response,
        operation=operation,
    )


def record_accounting_usage_heartbeat(
    *,
    usage_session_id: str,
    actor_eid: int,
    it_user_id: int,
    display_name: str,
    microsoft_username: str | None,
    app_role: str,
    current_page: str | None,
    client_active: bool,
) -> dict:
    return _accounting_usage_request(
        "/v1/accounting/usage/heartbeat",
        {
            "usageSessionId": usage_session_id,
            "itUserId": it_user_id,
            "displayName": display_name,
            "microsoftUsername": microsoft_username,
            "appRole": app_role,
            "currentPage": current_page,
            "clientActive": client_active,
        },
        actor_eid=actor_eid,
        operation="Accounting usage heartbeat",
    )


def end_accounting_usage_session(
    *,
    usage_session_id: str,
    actor_eid: int,
    end_reason: str,
) -> dict:
    return _accounting_usage_request(
        "/v1/accounting/usage/end",
        {
            "usageSessionId": usage_session_id,
            "endReason": end_reason,
        },
        actor_eid=actor_eid,
        operation="Accounting usage session end",
    )

# -----------------------------------------------------------------------------
# Accounting ticket dashboard
# -----------------------------------------------------------------------------

def get_accounting_tickets(
    *,
    actor_eid: int,
    actor_oid: str,
    from_date: str | None = None,
    through_date: str | None = None,
    ticket_status: str | None = None,
    search: str | None = None,
    include_voided: bool = False,
) -> list[dict]:
    """Load the read-only Accounting ticket dashboard contract."""

    params: dict[str, str] = {
        "includeVoided": "true" if include_voided else "false",
    }

    if from_date:
        params["fromDate"] = from_date

    if through_date:
        params["throughDate"] = through_date

    if ticket_status:
        params["status"] = ticket_status

    if search:
        params["search"] = search

    try:
        response = _portal_read("/v1/bid-log/accounting/tickets", legacy_path="/v1/accounting/tickets",
                                actor_eid=actor_eid, actor_oid=actor_oid, params=params)
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API ticket dashboard request timed out."
        ) from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API."
        ) from exc

    _raise_common_failure(
        response,
        operation="Accounting ticket dashboard",
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Riggs Data API Accounting ticket dashboard returned an "
            "unexpected status."
        )

    return _parse_json_array(
        response,
        operation="Accounting ticket dashboard",
    )


def sync_accounting_tickets() -> dict:
    """Refresh the Accounting ticket queue from the mirrored Ordering Center."""

    try:
        response = _get_http_client().post(
            "/v1/accounting/tickets/sync",
            json={
                "fromDate": None,
                "throughDate": None,
            },
            headers=_request_headers(
                include_service_auth=True,
            ),
        )
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API Accounting ticket sync timed out."
        ) from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API during Accounting ticket sync."
        ) from exc

    _raise_common_failure(
        response,
        operation="Accounting ticket sync",
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Riggs Data API Accounting ticket sync returned an unexpected status."
        )

    return _parse_json_object(
        response,
        operation="Accounting ticket sync",
    )


# -----------------------------------------------------------------------------
# Accounting delegated Microsoft / OBO session
# -----------------------------------------------------------------------------

def create_accounting_delegated_session(
    *,
    user_assertion: str,
    actor_eid: int,
    request_id: str,
) -> dict:
    operation = "Accounting delegated session creation"
    assertion = str(user_assertion or "").strip()

    if not assertion:
        raise DataAPIConfigurationError(
            "Microsoft Data API user token is missing."
        )

    try:
        response = _get_http_client().post(
            "/v1/accounting/delegated/session",
            headers=_request_headers(
                include_service_auth=True,
                actor_eid=actor_eid,
                request_id=request_id,
                user_bearer_token=assertion,
            ),
        )
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API delegated-session request timed out."
        ) from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API during delegated-session creation."
        ) from exc

    detail = _response_detail(response)
    if response.status_code in {401, 403} and detail in {
        "delegated_identity_rejected",
        "accounting_delegated_identity_mismatch",
        "missing_delegated_user_token",
    }:
        raise DataAPIRequestRejected(response.status_code, detail)

    _raise_common_failure(response, operation=operation)

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Unexpected Riggs Data API response during delegated-session creation."
        )

    payload = _parse_json_object(response, operation=operation)
    session_id = str(payload.get("sessionId") or "").strip()

    if not session_id:
        raise DataAPIInvalidResponse(
            "Delegated-session response did not contain a session ID."
        )

    return payload


def delete_accounting_delegated_session(
    *,
    delegated_session_id: str,
    actor_eid: int,
    request_id: str,
) -> bool:
    session_id = str(delegated_session_id or "").strip()
    if not session_id:
        return False

    try:
        response = _get_http_client().delete(
            "/v1/accounting/delegated/session",
            headers=_request_headers(
                include_service_auth=True,
                actor_eid=actor_eid,
                request_id=request_id,
                delegated_session_id=session_id,
            ),
        )
    except (httpx.TimeoutException, httpx.RequestError):
        return False

    if response.status_code in {401, 403, 404}:
        return False

    try:
        _raise_common_failure(
            response,
            operation="Accounting delegated session deletion",
        )
    except DataAPIError:
        return False

    return response.status_code == 200


# -----------------------------------------------------------------------------
# Accounting ticket detail / history
# -----------------------------------------------------------------------------

def get_accounting_ticket_detail(
    *,
    actor_eid: int,
    actor_oid: str,
    ticket_tracking_id: int,
) -> dict:
    """Load the authoritative Accounting ticket detail contract."""

    if ticket_tracking_id <= 0:
        raise DataAPIInvalidResponse(
            "Accounting ticket ID must be positive."
        )

    try:
        response = _portal_read(f"/v1/bid-log/accounting/tickets/{ticket_tracking_id}", legacy_path=f"/v1/accounting/tickets/{ticket_tracking_id}",
                                actor_eid=actor_eid, actor_oid=actor_oid)
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API ticket detail request timed out."
        ) from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API."
        ) from exc

    detail = _response_detail(response)

    if response.status_code == 404 and detail == "accounting_ticket_not_found":
        raise DataAPITicketNotFound(
            "Accounting ticket was not found."
        )

    _raise_common_failure(
        response,
        operation="Accounting ticket detail",
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Riggs Data API Accounting ticket detail returned an unexpected status."
        )

    return _parse_json_object(
        response,
        operation="Accounting ticket detail",
    )


def get_accounting_ticket_history(
    *,
    actor_eid: int,
    actor_oid: str,
    ticket_tracking_id: int,
) -> list[dict]:
    """Load the authoritative Accounting ticket audit history."""

    if ticket_tracking_id <= 0:
        raise DataAPIInvalidResponse(
            "Accounting ticket ID must be positive."
        )

    try:
        response = _portal_read(f"/v1/bid-log/accounting/tickets/{ticket_tracking_id}/history", legacy_path=f"/v1/accounting/tickets/{ticket_tracking_id}/history",
                                actor_eid=actor_eid, actor_oid=actor_oid)
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API ticket history request timed out."
        ) from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API."
        ) from exc

    detail = _response_detail(response)

    if response.status_code in {401, 403} and detail in {
        "missing_delegated_session",
        "delegated_session_expired",
        "delegated_session_actor_mismatch",
    }:
        raise DataAPIRequestRejected(response.status_code, detail)

    if response.status_code == 404 and detail == "accounting_ticket_not_found":
        raise DataAPITicketNotFound(
            "Accounting ticket was not found."
        )

    _raise_common_failure(
        response,
        operation="Accounting ticket history",
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Riggs Data API Accounting ticket history returned an unexpected status."
        )

    return _parse_json_array(
        response,
        operation="Accounting ticket history",
    )



def get_accounting_manual_ticket_job_context(
    *,
    actor_eid: int,
    actor_oid: str,
    job_number: str,
) -> dict:
    normalized_job_number = str(job_number or "").strip()
    if not normalized_job_number:
        raise DataAPIManualJobNotFound(
            "A job number is required."
        )

    try:
        response = _portal_read("/v1/bid-log/accounting/tickets/manual/job-context", legacy_path="/v1/accounting/tickets/manual/job-context",
                                actor_eid=actor_eid, actor_oid=actor_oid, params={"jobNumber": normalized_job_number})
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API manual Accounting job lookup timed out."
        ) from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API while loading manual Accounting job context."
        ) from exc

    detail = _response_detail(response)

    if response.status_code == 404 and detail == "accounting_job_not_found":
        raise DataAPIManualJobNotFound(
            "The job number was not found."
        )

    _raise_common_failure(
        response,
        operation="manual Accounting job lookup",
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Riggs Data API manual Accounting job lookup returned an unexpected status."
        )

    return _parse_json_object(
        response,
        operation="manual Accounting job lookup",
    )


def create_accounting_manual_ticket(
    *,
    ticket_date: str,
    job_number: str,
    job_name: str,
    supplier: str | None,
    order_category: str | None,
    order_type2: str | None,
    po_number: str | None,
    cost_code: str | None,
    total_cost: float | None,
    on_site_contact: str | None,
    additional_information: str | None,
    ticket_status: str,
    notes: str | None,
    actor_eid: int,
    delegated_session_id: str | None = None,
) -> dict:
    """Create an Accounting ticket that has no Ordering Center source."""

    payload = {
        "ticketDate": ticket_date,
        "jobNumber": job_number,
        "jobName": job_name,
        "supplier": supplier,
        "orderCategory": order_category,
        "orderType2": order_type2,
        "poNumber": po_number,
        "costCode": cost_code,
        "totalCost": total_cost,
        "onSiteContact": on_site_contact,
        "additionalInformation": additional_information,
        "ticketStatus": ticket_status,
        "notes": notes,
    }

    try:
        response = _get_http_client().post(
            "/v1/accounting/tickets/manual",
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                actor_eid=actor_eid,
                delegated_session_id=delegated_session_id,
            ),
        )
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API manual Accounting ticket request timed out."
        ) from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API while creating a manual Accounting ticket."
        ) from exc

    detail = _response_detail(response)

    if response.status_code == 403 and detail == "accounting_user_not_authorized":
        raise DataAPIActorNotAuthorized(
            "The authenticated Riggs user is not authorized for this Accounting action."
        )

    if response.status_code == 401 and detail == "missing_authenticated_user":
        raise DataAPIActorNotAuthorized(
            "The Data API did not receive an authenticated Riggs user."
        )

    if response.status_code in {401, 403} and detail in {
        "missing_delegated_session",
        "delegated_session_expired",
        "delegated_session_actor_mismatch",
    }:
        raise DataAPIRequestRejected(response.status_code, detail)

    if response.status_code == 400 and detail == "invalid_manual_accounting_ticket":
        raise DataAPIInvalidManualTicket(
            "Manual Accounting ticket validation failed."
        )

    _raise_common_failure(
        response,
        operation="manual Accounting ticket creation",
    )

    if response.status_code != 201:
        raise DataAPIInvalidResponse(
            "Riggs Data API manual Accounting ticket creation returned an unexpected status."
        )

    return _parse_json_object(
        response,
        operation="manual Accounting ticket creation",
    )

# -----------------------------------------------------------------------------
# Accounting ticket updates
# -----------------------------------------------------------------------------

def update_accounting_ticket(
    *,
    ticket_tracking_id: int,
    ticket_status: str,
    notes: str | None,
    expected_row_version: str | None,
    actor_eid: int,
    delegated_session_id: str | None = None,
) -> dict:
    """Update one Accounting ticket through the existing domain PATCH API."""

    if ticket_tracking_id <= 0:
        raise DataAPIInvalidResponse(
            "Accounting ticket ID must be positive."
        )

    payload = {
        "ticketStatus": ticket_status,
        "notes": notes,
        "expectedRowVersion": expected_row_version,
    }

    try:
        response = _get_http_client().patch(
            f"/v1/accounting/tickets/{ticket_tracking_id}",
            json=payload,
            headers=_request_headers(
                include_service_auth=True,
                actor_eid=actor_eid,
                delegated_session_id=delegated_session_id,
            ),
        )
    except httpx.TimeoutException as exc:
        raise DataAPIUnavailable(
            "Riggs Data API ticket update request timed out."
        ) from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable(
            "Unable to connect to the Riggs Data API."
        ) from exc

    detail = _response_detail(response)

    if response.status_code == 404 and detail == "accounting_ticket_not_found":
        raise DataAPITicketNotFound(
            "Accounting ticket was not found."
        )

    if response.status_code == 409:
        if detail == "accounting_ticket_voided":
            raise DataAPITicketVoided(
                "Accounting ticket is voided."
            )

        if detail == "accounting_ticket_changed":
            raise DataAPITicketConcurrencyConflict(
                "Accounting ticket changed before this update was saved."
            )

    if response.status_code == 403 and detail == "accounting_user_not_authorized":
        raise DataAPIActorNotAuthorized(
            "The authenticated Riggs user is not authorized for this update."
        )

    if response.status_code == 401 and detail == "missing_authenticated_user":
        raise DataAPIActorNotAuthorized(
            "The Data API did not receive an authenticated Riggs user."
        )

    if response.status_code in {401, 403} and detail in {
        "missing_delegated_session",
        "delegated_session_expired",
        "delegated_session_actor_mismatch",
    }:
        raise DataAPIRequestRejected(
            response.status_code,
            detail,
        )

    if response.status_code == 400 and detail == "invalid_accounting_ticket_status":
        raise DataAPIInvalidTicketStatus(
            "Invalid Accounting ticket status."
        )

    _raise_common_failure(
        response,
        operation="Accounting ticket update",
    )

    if response.status_code != 200:
        raise DataAPIInvalidResponse(
            "Riggs Data API Accounting ticket update returned an unexpected status."
        )

    return _parse_json_object(
        response,
        operation="Accounting ticket update",
    )


def get_numbering_review(*, actor_eid: int, actor_oid: str, proposed_number: str | None = None) -> dict:
    from .project_numbering_contract import NumberingReviewResponse
    if type(actor_eid) is not int or actor_eid != 2021:
        raise DataAPIActorNotAuthorized('N6 pilot actor required')
    params={} if proposed_number is None else {'proposedJobNumber':proposed_number}
    try:
        response=_portal_read('/v1/bid-log/accounting/numbering-review', legacy_path='/v1/project-setups/accounting/numbering-review', actor_eid=actor_eid, actor_oid=actor_oid, params=params)
    except httpx.RequestError as exc:
        raise DataAPIUnavailable('Numbering review unavailable') from exc
    if response.status_code==403 and _response_detail(response)=='project_setup_forbidden':
        raise DataAPIActorNotAuthorized('Numbering review forbidden')
    if response.status_code==422:
        raise DataAPIRequestRejected(422,'invalid_job_number')
    _raise_common_failure(response,operation='Accounting numbering review')
    if response.status_code!=200:
        raise DataAPIUnavailable('Numbering review unavailable')
    try:
        model=NumberingReviewResponse.model_validate(_parse_json_object(response,operation='Accounting numbering review'))
        if any(str(r.setupId).lower()!='cfe95e14-91aa-50f6-88fc-e11fd96650d5' or r.originalBidLogId!=5027 or r.cognitoEntryId!=1202 or r.proposedNumber!=proposed_number for r in model.items):
            raise ValueError('scope')
        return model.model_dump(mode='json')
    except ValueError as exc:
        raise DataAPIInvalidResponse('Invalid numbering review') from exc


def get_numbering_status(*, actor_eid: int, actor_oid: str) -> dict:
    from .project_numbering_status import NumberingStatus
    if type(actor_eid) is not int or actor_eid!=2021:
        raise DataAPIActorNotAuthorized('N6 pilot actor required')
    try:
        response=_portal_read('/v1/bid-log/accounting/numbering-status', legacy_path='/v1/project-setups/accounting/numbering-status', actor_eid=actor_eid, actor_oid=actor_oid)
    except httpx.RequestError as exc:
        raise DataAPIUnavailable('Numbering status unavailable') from exc
    if response.status_code==403 and _response_detail(response)=='project_setup_forbidden':
        raise DataAPIActorNotAuthorized('Numbering status forbidden')
    _raise_common_failure(response,operation='Accounting numbering status')
    if response.status_code!=200:
        raise DataAPIUnavailable('Numbering status unavailable')
    try:
        return NumberingStatus.model_validate(_parse_json_object(response,operation='Accounting numbering status')).model_dump(mode='json')
    except ValueError as exc:
        raise DataAPIInvalidResponse('Invalid numbering status') from exc


def _project_response(method, path, actor_eid, model, body=None):
    try:
        client=_get_http_client()
        headers=_request_headers(include_service_auth=True,actor_eid=actor_eid)
        response=client.get(path,headers=headers) if method=='GET' else client.post(path,headers=headers,json=body)
    except httpx.RequestError as exc:
        raise DataAPIUnavailable('Accounting projects unavailable') from exc
    if response.status_code==403 and _response_detail(response) in {'project_setup_forbidden','accounting_project_writes_disabled','accounting_contract_review_writes_disabled','accounting_award_client_edits_disabled'}:
        raise DataAPIActorNotAuthorized('Accounting project access denied')
    if response.status_code in {404,409,422}:
        raise DataAPIRequestRejected(response.status_code,'accounting_project_request_rejected')
    _raise_common_failure(response,operation='Accounting projects')
    if response.status_code!=200: raise DataAPIUnavailable('Accounting projects unavailable')
    try:
        return model.model_validate(_parse_json_object(response,operation='Accounting projects'))
    except ValueError as exc:
        raise DataAPIInvalidResponse('Invalid Accounting projects response') from exc

def get_accounting_projects(*, actor_eid, actor_oid):
    from .accounting_projects_contract import ProjectList
    try:
        response = _portal_read('/v1/bid-log/accounting/projects',
            legacy_path='/v1/project-setups/accounting/projects',
            actor_eid=actor_eid, actor_oid=actor_oid)
    except httpx.RequestError as exc:
        raise DataAPIUnavailable('Accounting projects unavailable') from exc
    if response.status_code == 403 and _response_detail(response) == 'project_setup_forbidden':
        raise DataAPIActorNotAuthorized('Accounting project access denied')
    if response.status_code in {404, 409, 422}:
        raise DataAPIRequestRejected(response.status_code, 'accounting_project_request_rejected')
    _raise_common_failure(response, operation='Accounting projects')
    if response.status_code != 200:
        raise DataAPIUnavailable('Accounting projects unavailable')
    try:
        return ProjectList.model_validate(_parse_json_object(response, operation='Accounting projects')).model_dump(mode='json')
    except ValueError as exc:
        raise DataAPIInvalidResponse('Invalid Accounting projects response') from exc


def save_accounting_retention_review(*,actor_eid,job_id,body):
    from .accounting_projects_contract import SaveReceipt
    result=_project_response('POST',f'/v1/project-setups/accounting/projects/{job_id}/retention-review',actor_eid,SaveReceipt,body.model_dump(mode='json'))
    if result.jobListId!=job_id or result.operationId!=body.operationId or result.revision!=body.expectedRevision+1:
        raise DataAPIInvalidResponse('Invalid Accounting project save receipt')
    return result.model_dump(mode='json')


def get_accounting_contracts(*, actor_eid: int, actor_oid: str | None = None, include_award_clients=False, include_client_edits=False) -> dict:
    from .accounting_contracts_contract import ContractsList
    if include_client_edits and not include_award_clients:
        raise DataAPIInvalidResponse('Client edits require award contract scope.')
    if include_award_clients:
        if actor_eid != 2021:
            raise DataAPIActorNotAuthorized('Native contract read is restricted to the pilot.')
        try:
            response = _portal_read('/v1/bid-log/accounting/contracts', actor_eid=actor_eid,
                                    actor_oid=actor_oid, params={'includeAwardClients': 'true', **({'includeClientEdits':'true'} if include_client_edits else {})})
        except httpx.RequestError as exc:
            raise DataAPIUnavailable('Accounting contracts unavailable.') from exc
        if response.status_code == 403 and _response_detail(response) == 'project_setup_forbidden':
            raise DataAPIActorNotAuthorized('Accounting contract access denied.')
        _raise_common_failure(response, operation='Accounting contracts')
        if response.status_code != 200:
            raise DataAPIUnavailable('Accounting contracts unavailable.')
        try:
            result = ContractsList.model_validate(_parse_json_object(response, operation='Accounting contracts'))
        except ValueError as exc:
            raise DataAPIInvalidResponse('Invalid Accounting contracts response.') from exc
        if result.awardClientsIncluded is not True or bool(result.clientEditsIncluded)!=include_client_edits:
            raise DataAPIInvalidResponse('Unexpected award contract capabilities.')
        return result.model_dump(mode='json')

    try:
        response = _get_http_client().get(
            "/v1/bid-log/accounting/contracts",
            headers=shared_transport._request_headers(
                include_service_auth=True, actor_eid=actor_eid
            ),
        )
    except shared_transport.DataAPIConfigurationError as exc:
        raise DataAPIConfigurationError("Portal credentials are unavailable.") from exc
    except httpx.RequestError as exc:
        raise DataAPIUnavailable("Accounting contracts unavailable.") from exc
    if response.status_code == 403 and _response_detail(response) == "project_setup_forbidden":
        raise DataAPIActorNotAuthorized("Accounting contract access denied.")
    _raise_common_failure(response, operation="Accounting contracts")
    if response.status_code != 200:
        raise DataAPIUnavailable("Accounting contracts unavailable.")
    try:
        result = ContractsList.model_validate(
            _parse_json_object(response, operation="Accounting contracts")
        )
    except ValueError as exc:
        raise DataAPIInvalidResponse("Invalid Accounting contracts response.") from exc
    if result.awardClientsIncluded or result.clientEditsIncluded:
        raise DataAPIInvalidResponse('Unexpected award contract capabilities.')
    return result.model_dump(mode="json")


def get_numbering_control(*, actor_eid):
    from .project_numbering_contract import NumberingControl
    if type(actor_eid) is not int or actor_eid != 2021:
        raise DataAPIActorNotAuthorized('N6 pilot actor required')
    return _project_response('GET','/v1/project-setups/accounting/numbering-control',actor_eid,NumberingControl).model_dump(mode='json')


def request_numbering(*, actor_eid, body):
    from .project_numbering_contract import NumberingRequest
    from .project_numbering_status import NumberingStatus
    if type(actor_eid) is not int or actor_eid != 2021 or type(body) is not NumberingRequest:
        raise DataAPIActorNotAuthorized('N6 pilot actor required')
    try:
        response = _get_http_client().post('/v1/project-setups/accounting/numbering-requests',
            headers=_request_headers(include_service_auth=True,actor_eid=actor_eid),json=body.model_dump(mode='json'))
    except httpx.RequestError as exc:
        raise DataAPIUnavailable('Numbering request status unknown; read original receipt') from exc
    if response.status_code in (409,422):
        raise DataAPIRequestRejected(response.status_code,'numbering_review_required')
    if response.status_code == 403:
        raise DataAPIActorNotAuthorized('Numbering access denied')
    _raise_common_failure(response,operation='Accounting numbering reservation')
    if response.status_code != 202:
        raise DataAPIUnavailable('Numbering request status unknown')
    try:
        model = NumberingStatus.model_validate(_parse_json_object(response,operation='Accounting numbering reservation'))
        if model.state=='ABSENT' or (model.setupId,model.operationId,model.jobNumber,model.draftRevision)!=(body.setupId,body.operationId,body.jobNumber,body.expectedRevision):
            raise ValueError('receipt identity')
        return model.model_dump(mode='json')
    except ValueError as exc:
        raise DataAPIInvalidResponse('Numbering request receipt mismatch') from exc


def get_numbering_project_summary(*, actor_eid: int, actor_oid: str) -> dict:
    from .accounting_numbering_summary_contract import NumberingProjectSummary
    from .project_numbering_status import PILOT
    if type(actor_eid) is not int or actor_eid!=2021:
        raise DataAPIActorNotAuthorized('N6 pilot actor required')
    try:
        response=_portal_read('/v1/bid-log/accounting/numbering-project-summary',actor_eid=actor_eid,actor_oid=actor_oid)
    except httpx.RequestError as exc:
        raise DataAPIUnavailable('Project summary unavailable') from exc
    if response.status_code==403 and _response_detail(response) in ('project_setup_forbidden','portal_accounting_forbidden'):
        raise DataAPIActorNotAuthorized('Project summary forbidden')
    _raise_common_failure(response,operation='Accounting project summary')
    if response.status_code!=200:
        raise DataAPIUnavailable('Project summary unavailable')
    try:
        model=NumberingProjectSummary.model_validate(_parse_json_object(response,operation='Accounting project summary'))
        if model.setupId!=PILOT or model.cognitoEntryId!=1202:
            raise ValueError('scope')
        return model.model_dump(mode='json')
    except ValueError as exc:
        raise DataAPIInvalidResponse('Invalid project summary') from exc


def _native_contract_response(method,path,actor_eid,actor_oid,model,body=None):
    headers=_portal_headers(actor_eid,actor_oid)
    try:
        client=_get_http_client()
        response=client.get(path,headers=headers) if method=='GET' else client.post(path,headers=headers,json=body)
    except httpx.RequestError as exc:
        raise DataAPIUnavailable('Accounting contract request unverified.') from exc
    if response.status_code==403:
        raise DataAPIActorNotAuthorized('Accounting contract access denied.')
    if response.status_code in {404,409,422}:
        raise DataAPIRequestRejected(response.status_code,'accounting_project_request_rejected')
    _raise_common_failure(response,operation='Accounting contracts')
    if response.status_code!=200:raise DataAPIUnavailable('Accounting contracts unavailable.')
    try:
        return model.model_validate(_parse_json_object(response,operation='Accounting contracts'))
    except ValueError as exc:raise DataAPIInvalidResponse('Invalid Accounting contract response.') from exc


def submit_contract_review(*, actor_eid, actor_oid, contract_id, body):
    from .accounting_contract_review import SupplierContractReviewReceipt

    receipt = _native_contract_response(
        'POST', f'/v1/bid-log/accounting/contracts/{contract_id}/review',
        actor_eid, actor_oid, SupplierContractReviewReceipt, body.model_dump(mode='json', exclude_unset=True),
    )
    if (receipt.contractId != contract_id or receipt.requestId != body.requestId
            or receipt.revision != body.expectedRevision + 1):
        raise DataAPIInvalidResponse('Accounting review receipt does not match the request')
    return receipt.model_dump(mode='json')


def submit_client_contract_edit(*, actor_eid, actor_oid, contract_id, body):
    from .accounting_client_contract_edit import ClientContractEditReceipt

    receipt = _native_contract_response(
        'POST', f'/v1/bid-log/accounting/contracts/{contract_id}/client-edit',
        actor_eid, actor_oid, ClientContractEditReceipt, body.model_dump(mode='json', exclude_unset=True),
    )
    if (receipt.contractId != contract_id or receipt.requestId != body.requestId
            or receipt.revision != body.expectedRevision + 1):
        raise DataAPIInvalidResponse('Client contract receipt does not match the request')
    return receipt.model_dump(mode='json')


def get_contract_review_attention(*, actor_eid, actor_oid):
    from .accounting_contract_attention import ContractReviewAttention

    return _native_contract_response('GET', '/v1/bid-log/accounting/contracts/review-attention',
                             actor_eid, actor_oid, ContractReviewAttention).model_dump(mode='json')


def get_supplier_contract_documents(*, actor_eid, actor_oid, contract_id, expected_revision):
    from .accounting_contract_documents import SupplierContractDocuments

    receipt = _native_contract_response(
        'GET', f'/v1/bid-log/accounting/contracts/{contract_id}/documents?expectedRevision={expected_revision}',
        actor_eid, actor_oid, SupplierContractDocuments,
    )
    if (receipt.contractId != contract_id or receipt.revision != expected_revision
            or any(doc.operationId is None for doc in receipt.documents)
            or len({doc.operationId for doc in receipt.documents}) != len(receipt.documents)):
        raise DataAPIInvalidResponse('Contract, revision or document identity differs from the request')
    return receipt.model_dump(mode='json')
