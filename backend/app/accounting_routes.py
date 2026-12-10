from __future__ import annotations
from datetime import date
from typing import Annotated
from uuid import UUID
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from urllib.parse import urlsplit
from .config import get_settings
from .accounting_auth import CurrentUser, get_current_user, get_current_user_for_usage, optional_bid_user
from .accounting_api import (

    DataAPIActorNotAuthorized,
    DataAPIConfigurationError,
    DataAPIEdgeRejected,
    DataAPIInvalidResponse,
    DataAPIInvalidManualTicket,
    DataAPIInvalidTicketStatus,
    DataAPIManualJobNotFound,
    DataAPIRequestRejected,
    DataAPIServiceAuthRejected,
    DataAPISQLCapacityUnavailable,
    DataAPISQLUnavailable,
    DataAPITicketConcurrencyConflict,
    DataAPITicketNotFound,
    DataAPITicketVoided,
    DataAPIUnavailable,
    check_data_api_ready,
    create_accounting_manual_ticket,
    end_accounting_usage_session,
    get_accounting_contracts,
    get_accounting_manual_ticket_job_context,
    get_accounting_ticket_detail,
    get_accounting_ticket_history,
    get_accounting_tickets,
    get_numbering_review,
    get_numbering_status,
    record_accounting_usage_heartbeat,
    sync_accounting_tickets,
    update_accounting_ticket,
)
from .project_numbering_contract import review_allowed, assignment_allowed, NumberingRequest
from .accounting_api import get_numbering_control, request_numbering
from fastapi.exceptions import RequestValidationError
from fastapi.routing import APIRoute
from . import auth as bid_auth
from .data_api import DataAPIError as PortalDataAPIError, get_bid_log_pm_badges

settings = get_settings()
class AccountingValidationRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()
        async def safe(request):
            try:
                return await handler(request)
            except RequestValidationError:
                return JSONResponse({"detail": "accounting_invalid_request"}, status_code=422,
                                    headers={"Cache-Control": "private, no-store"})
        return safe

router = APIRouter(prefix="/api/accounting", route_class=AccountingValidationRoute)


def require_origin(request: Request):
    # Custom header prevents cross-origin form POSTs; configured public origin,
    # not forwarded Host, controls production same-origin check.
    if (request.headers.get("X-Riggs-Accounting-Write") != "1" or
            request.headers.get("Content-Type", "").split(";", 1)[0].strip().lower() != "application/json" or
            request.headers.get("Sec-Fetch-Site", "").lower() == "cross-site"):
        raise HTTPException(403, "accounting_write_origin_required")
    origin = request.headers.get("Origin")
    if origin:
        expected = urlsplit(str(request.base_url) if settings.auth_mode == "dev" else settings.entra_redirect_uri)
        actual = urlsplit(origin)
        if not expected.netloc or (actual.scheme, actual.netloc) != (expected.scheme, expected.netloc):
            raise HTTPException(403, "accounting_write_origin_required")


def _bridge_unavailable(request: Request, *, detail: str, exc: Exception):
    # One domain outage is not a reason to clear the other module's login.
    raise HTTPException(503, detail) from exc


def _accounting_delegated_session_for_write(request: Request, current_user: CurrentUser):
    # The Bridge's Accounting lane accepts best-effort attribution and durable
    # fallback. Never reuse the Bid Log handle, never send a mismatched actor.
    if settings.auth_mode == "dev":
        return None
    session_id = request.session.get("accounting_delegated_session_id")
    if request.session.get("accounting_delegated_actor_eid") != current_user.eid:
        return None
    return session_id if isinstance(session_id, str) and session_id.strip() else None


@router.get("/me")
def accounting_me(request: Request, current_user: CurrentUser = Depends(get_current_user)):
    result = current_user.to_public_dict()
    bid_user = optional_bid_user(request, current_user)
    result["canViewBidLog"] = bid_user is not None
    result["canViewAdministration"] = bool(bid_user is not None and bid_auth.can_view_administration(
        bid_user, request.session.get("entra_identity")))
    result["ticketWritesEnabled"] = bool(settings.accounting_ticket_writes_enabled and current_user.app_role in {"ADMIN", "ACCOUNTING"})
    result["numberingReviewEnabled"] = review_allowed(settings, current_user)
    result["numberingAssignmentEnabled"] = assignment_allowed(settings, current_user)
    result["projectsEnabled"] = projects_allowed(current_user)
    result["contractsEnabled"] = contracts_allowed(current_user)
    result["contractDocumentsEnabled"] = contract_documents_allowed(current_user)
    result["projectFollowupWritesEnabled"] = project_writes_allowed(current_user)
    result["sessionIdleTimeoutSeconds"] = settings.session_idle_timeout_seconds
    return result


class UsageHeartbeat(BaseModel):
    model_config = ConfigDict(extra="forbid")
    usageSessionId: UUID
    currentPage: str | None = Field(default=None, max_length=100)
    clientActive: bool = Field(strict=True)


class UsageEnd(BaseModel):
    model_config = ConfigDict(extra="forbid")
    usageSessionId: UUID
    endReason: Annotated[str, Field(pattern=r"^(manual_logout|inactivity_timeout)$")]


def _usage_result(call):
    try:
        return call()
    except (DataAPIConfigurationError, DataAPIEdgeRejected, DataAPIServiceAuthRejected,
            DataAPIInvalidResponse, DataAPISQLCapacityUnavailable, DataAPISQLUnavailable, DataAPIUnavailable):
        raise HTTPException(503, "accounting_usage_unavailable") from None


@router.post("/usage/heartbeat", dependencies=[Depends(require_origin)])
def heartbeat(body: UsageHeartbeat, request: Request, user: CurrentUser = Depends(get_current_user_for_usage)):
    if body.clientActive and settings.auth_mode != "dev":
        bid_auth._enforce_idle_timeout(request, touch_activity=True)
    return _usage_result(lambda: record_accounting_usage_heartbeat(
        usage_session_id=str(body.usageSessionId), actor_eid=user.eid,
        it_user_id=user.it_user_id, display_name=user.display_name,
        microsoft_username=user.microsoft_username, app_role=user.app_role,
        current_page=body.currentPage, client_active=body.clientActive))


@router.post("/usage/end", dependencies=[Depends(require_origin)])
def end_usage(body: UsageEnd, user: CurrentUser = Depends(get_current_user_for_usage)):
    return _usage_result(lambda: end_accounting_usage_session(
        usage_session_id=str(body.usageSessionId), actor_eid=user.eid, end_reason=body.endReason))

def _require_admin(current_user: CurrentUser) -> CurrentUser:
    if current_user.app_role.strip().upper() != "ADMIN":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="accounting_admin_required",
        )

    return current_user


def _require_accounting_write_access(
    current_user: CurrentUser,
) -> CurrentUser:
    if not settings.accounting_ticket_writes_enabled:
        raise HTTPException(403, "accounting_ticket_writes_disabled")
    role = current_user.app_role.strip().upper()

    if role not in {"ADMIN", "ACCOUNTING"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="accounting_write_access_required",
        )

    return current_user


def _numbering_review_allowed(user: CurrentUser) -> bool:
    return review_allowed(settings,user)

@router.get('/project-numbering/review')
def accounting_numbering_review(current_user: CurrentUser = Depends(get_current_user),
        proposed_number: str | None = Query(None, alias='proposedJobNumber', min_length=1, max_length=50)):
    if not _numbering_review_allowed(current_user):
        raise HTTPException(403, 'numbering_review_forbidden')
    try:
        data=get_numbering_review(actor_eid=current_user.eid,actor_oid=current_user.entra_object_id,proposed_number=proposed_number)
        return JSONResponse(data,headers={'Cache-Control':'private, no-store'})
    except DataAPIActorNotAuthorized:
        raise HTTPException(403,'numbering_review_forbidden') from None
    except DataAPIRequestRejected as exc:
        if exc.status_code==422: raise HTTPException(422,'invalid_job_number') from None
        raise HTTPException(503,'numbering_review_unavailable') from None
    except (DataAPIConfigurationError, DataAPIEdgeRejected, DataAPIServiceAuthRejected,
            DataAPIInvalidResponse, DataAPISQLCapacityUnavailable, DataAPISQLUnavailable, DataAPIUnavailable):
        raise HTTPException(503,'numbering_review_unavailable') from None


@router.get('/project-numbering/status')
def accounting_numbering_status(current_user: CurrentUser = Depends(get_current_user)):
    if not _numbering_review_allowed(current_user):
        raise HTTPException(403,'numbering_review_forbidden')
    try:
        return JSONResponse(get_numbering_status(actor_eid=current_user.eid,actor_oid=current_user.entra_object_id),headers={'Cache-Control':'private, no-store'})
    except DataAPIActorNotAuthorized:
        raise HTTPException(403,'numbering_review_forbidden') from None
    except (DataAPIConfigurationError,DataAPIEdgeRejected,DataAPIServiceAuthRejected,DataAPIInvalidResponse,
            DataAPISQLCapacityUnavailable,DataAPISQLUnavailable,DataAPIUnavailable,DataAPIRequestRejected):
        raise HTTPException(503,'numbering_status_unavailable') from None


class AccountingManualTicketCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ticketDate: date
    jobNumber: str = Field(min_length=1, max_length=50)
    jobName: str = Field(min_length=1, max_length=250)
    supplier: str | None = Field(default=None, max_length=200)
    orderCategory: str | None = Field(default=None, max_length=50)
    orderType2: str | None = Field(default=None, max_length=250)
    poNumber: str | None = Field(default=None, max_length=50)
    costCode: str | None = Field(default=None, max_length=50)
    totalCost: float | None = Field(default=None, ge=0)
    onSiteContact: str | None = Field(default=None, max_length=300)
    additionalInformation: str | None = Field(default=None, max_length=4000)
    ticketStatus: str = Field(
        default="CONFIRMED_WITH_TICKET",
        pattern=(
            r"^(PENDING|CONFIRMED_WITH_TICKET|CONFIRMED_WITHOUT_TICKET|"
            r"WORK_NOT_DONE|REQUESTED_FROM_FIELD)$"
        ),
    )
    notes: str | None = Field(default=None, max_length=4000)


class AccountingTicketUpdateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ticketStatus: str = Field(
        pattern=(
            r"^(PENDING|CONFIRMED_WITH_TICKET|CONFIRMED_WITHOUT_TICKET|"
            r"WORK_NOT_DONE|REQUESTED_FROM_FIELD)$"
        )
    )
    notes: str | None = Field(default=None, max_length=4000)
    expectedRowVersion: str = Field(
        pattern=r"^[0-9A-Fa-f]{16}$",
    )


# -----------------------------------------------------------------------------
# Foundation verification
# -----------------------------------------------------------------------------

@router.get("/foundation/status")
def foundation_status(
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_admin(current_user)

    try:
        ready = check_data_api_ready()
    except DataAPIEdgeRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_cloudflare_access_rejected",
            exc=exc,
        )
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
        _bridge_unavailable(
            request,
            detail="data_api_not_configured",
            exc=exc,
        )
    except DataAPIInvalidResponse as exc:
        _bridge_unavailable(
            request,
            detail="invalid_data_api_response",
            exc=exc,
        )
    except DataAPIUnavailable as exc:
        _bridge_unavailable(
            request,
            detail="data_api_unavailable",
            exc=exc,
        )

    return {
        "status": "ok",
        "user": current_user.to_public_dict(),
        "dataApi": {
            "status": ready.get("status"),
            "sql": ready.get("sql"),
            "database": ready.get("database"),
        },
    }


# -----------------------------------------------------------------------------
# Accounting tickets
# -----------------------------------------------------------------------------

@router.post("/tickets/sync", dependencies=[Depends(require_origin)])
def accounting_ticket_sync(
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
):
    # Explicit sync in the integrated module is gated; no sync at mount.
    _require_accounting_write_access(current_user)

    try:
        # Keep the SQL procedure's existing business default: sync the recent
        # source window through yesterday. The procedure is idempotent and
        # refreshes source context only for unresolved work.
        return sync_accounting_tickets()
    except DataAPIEdgeRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_cloudflare_access_rejected",
            exc=exc,
        )
    except DataAPIServiceAuthRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_accounting_service_auth_rejected",
            exc=exc,
        )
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
        _bridge_unavailable(
            request,
            detail="data_api_not_configured",
            exc=exc,
        )
    except DataAPIInvalidResponse as exc:
        _bridge_unavailable(
            request,
            detail="invalid_data_api_response",
            exc=exc,
        )
    except DataAPIUnavailable as exc:
        _bridge_unavailable(
            request,
            detail="data_api_unavailable",
            exc=exc,
        )


@router.get("/tickets")
def accounting_tickets(
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
    from_date: Annotated[
        date | None,
        Query(alias="fromDate"),
    ] = None,
    through_date: Annotated[
        date | None,
        Query(alias="throughDate"),
    ] = None,
    ticket_status: Annotated[
        str | None,
        Query(alias="status", max_length=64),
    ] = None,
    search: Annotated[
        str | None,
        Query(max_length=200),
    ] = None,
    include_voided: Annotated[
        bool,
        Query(alias="includeVoided"),
    ] = False,
):
    # Authentication is enforced at the Accounting application boundary.
    # This first read-only endpoint does not need to forward the actor EID.
    _ = current_user

    if from_date and through_date and from_date > through_date:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="invalid_ticket_date_range",
        )

    normalized_status = (ticket_status or "").strip().upper() or None
    normalized_search = (search or "").strip() or None

    try:
        return get_accounting_tickets(
            actor_eid=current_user.eid, actor_oid=current_user.entra_object_id,
            from_date=from_date.isoformat() if from_date else None,
            through_date=through_date.isoformat() if through_date else None,
            ticket_status=normalized_status,
            search=normalized_search,
            include_voided=include_voided,
        )
    except DataAPIActorNotAuthorized:
        raise HTTPException(403, "accounting_read_forbidden") from None
    except DataAPIEdgeRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_cloudflare_access_rejected",
            exc=exc,
        )
    except DataAPIServiceAuthRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_accounting_service_auth_rejected",
            exc=exc,
        )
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
        _bridge_unavailable(
            request,
            detail="data_api_not_configured",
            exc=exc,
        )
    except DataAPIInvalidResponse as exc:
        _bridge_unavailable(
            request,
            detail="invalid_data_api_response",
            exc=exc,
        )
    except DataAPIUnavailable as exc:
        _bridge_unavailable(
            request,
            detail="data_api_unavailable",
            exc=exc,
        )


@router.get("/tickets/manual/job-context")
def accounting_manual_ticket_job_context(
    job_number: Annotated[
        str,
        Query(alias="jobNumber", min_length=1, max_length=50),
    ],
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_accounting_write_access(current_user)

    try:
        return get_accounting_manual_ticket_job_context(
            actor_eid=current_user.eid, actor_oid=current_user.entra_object_id,
            job_number=job_number,
        )
    except DataAPIActorNotAuthorized:
        raise HTTPException(403, "accounting_read_forbidden") from None
    except DataAPIManualJobNotFound as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="accounting_job_not_found",
        ) from exc
    except DataAPIEdgeRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_cloudflare_access_rejected",
            exc=exc,
        )
    except DataAPIServiceAuthRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_accounting_service_auth_rejected",
            exc=exc,
        )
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
        _bridge_unavailable(
            request,
            detail="data_api_not_configured",
            exc=exc,
        )
    except DataAPIInvalidResponse as exc:
        _bridge_unavailable(
            request,
            detail="invalid_data_api_response",
            exc=exc,
        )
    except DataAPIUnavailable as exc:
        _bridge_unavailable(
            request,
            detail="data_api_unavailable",
            exc=exc,
        )


@router.post("/tickets/manual", status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_origin)])
def accounting_manual_ticket_create(
    create_request: AccountingManualTicketCreateRequest,
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
):
    _require_accounting_write_access(current_user)

    delegated_session_id = _accounting_delegated_session_for_write(
        request,
        current_user,
    )

    def clean(value: str | None) -> str | None:
        if value is None:
            return None
        normalized = value.strip()
        return normalized or None

    try:
        return create_accounting_manual_ticket(
            ticket_date=create_request.ticketDate.isoformat(),
            job_number=create_request.jobNumber.strip(),
            job_name=create_request.jobName.strip(),
            supplier=clean(create_request.supplier),
            order_category=clean(create_request.orderCategory),
            order_type2=clean(create_request.orderType2),
            po_number=clean(create_request.poNumber),
            cost_code=clean(create_request.costCode),
            total_cost=create_request.totalCost,
            on_site_contact=clean(create_request.onSiteContact),
            additional_information=clean(create_request.additionalInformation),
            ticket_status=create_request.ticketStatus,
            notes=clean(create_request.notes),
            actor_eid=current_user.eid,
            delegated_session_id=delegated_session_id,
        )
    except DataAPIActorNotAuthorized as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="accounting_user_not_authorized",
        ) from exc
    except DataAPIInvalidManualTicket as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="invalid_manual_accounting_ticket",
        ) from exc
    except DataAPIManualJobNotFound as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="accounting_job_not_found",
        ) from exc
    except DataAPIRequestRejected as exc:
        if exc.detail in {
            "missing_delegated_session",
            "delegated_session_expired",
            "delegated_session_actor_mismatch",
        }:
            _bridge_unavailable(
                request,
                detail=exc.detail,
                exc=exc,
            )
        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.detail,
        ) from exc
    except DataAPIEdgeRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_cloudflare_access_rejected",
            exc=exc,
        )
    except DataAPIServiceAuthRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_accounting_service_auth_rejected",
            exc=exc,
        )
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
        _bridge_unavailable(
            request,
            detail="data_api_not_configured",
            exc=exc,
        )
    except DataAPIInvalidResponse as exc:
        _bridge_unavailable(
            request,
            detail="invalid_data_api_response",
            exc=exc,
        )
    except DataAPIUnavailable as exc:
        _bridge_unavailable(
            request,
            detail="data_api_unavailable",
            exc=exc,
        )


@router.get("/tickets/{ticket_tracking_id}")
def accounting_ticket_detail(
    ticket_tracking_id: int,
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
):
    _ = current_user

    try:
        return get_accounting_ticket_detail(
            actor_eid=current_user.eid, actor_oid=current_user.entra_object_id,
            ticket_tracking_id=ticket_tracking_id,
        )
    except DataAPIActorNotAuthorized:
        raise HTTPException(403, "accounting_read_forbidden") from None
    except DataAPITicketNotFound as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="accounting_ticket_not_found",
        ) from exc
    except DataAPIEdgeRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_cloudflare_access_rejected",
            exc=exc,
        )
    except DataAPIServiceAuthRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_accounting_service_auth_rejected",
            exc=exc,
        )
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
        _bridge_unavailable(
            request,
            detail="data_api_not_configured",
            exc=exc,
        )
    except DataAPIInvalidResponse as exc:
        _bridge_unavailable(
            request,
            detail="invalid_data_api_response",
            exc=exc,
        )
    except DataAPIUnavailable as exc:
        _bridge_unavailable(
            request,
            detail="data_api_unavailable",
            exc=exc,
        )


@router.get("/tickets/{ticket_tracking_id}/history")
def accounting_ticket_history(
    ticket_tracking_id: int,
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
):
    _ = current_user

    try:
        return get_accounting_ticket_history(
            actor_eid=current_user.eid, actor_oid=current_user.entra_object_id,
            ticket_tracking_id=ticket_tracking_id,
        )
    except DataAPIActorNotAuthorized:
        raise HTTPException(403, "accounting_read_forbidden") from None
    except DataAPITicketNotFound as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="accounting_ticket_not_found",
        ) from exc
    except DataAPIEdgeRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_cloudflare_access_rejected",
            exc=exc,
        )
    except DataAPIServiceAuthRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_accounting_service_auth_rejected",
            exc=exc,
        )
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
        _bridge_unavailable(
            request,
            detail="data_api_not_configured",
            exc=exc,
        )
    except DataAPIInvalidResponse as exc:
        _bridge_unavailable(
            request,
            detail="invalid_data_api_response",
            exc=exc,
        )
    except DataAPIUnavailable as exc:
        _bridge_unavailable(
            request,
            detail="data_api_unavailable",
            exc=exc,
        )



@router.patch("/tickets/{ticket_tracking_id}", dependencies=[Depends(require_origin)])
def accounting_ticket_update(
    ticket_tracking_id: int,
    update_request: AccountingTicketUpdateRequest,
    request: Request,
    current_user: CurrentUser = Depends(get_current_user),
):
    # Accounting now resolves app-specific authorization through
    # Security.RiggsApplicationAccess. ADMIN and ACCOUNTING may edit tickets;
    # VIEWER remains read-only.
    _require_accounting_write_access(current_user)

    delegated_session_id = _accounting_delegated_session_for_write(
        request,
        current_user,
    )

    try:
        return update_accounting_ticket(
            ticket_tracking_id=ticket_tracking_id,
            ticket_status=update_request.ticketStatus,
            notes=(update_request.notes.strip() if update_request.notes else None),
            expected_row_version=update_request.expectedRowVersion,
            actor_eid=current_user.eid,
            delegated_session_id=delegated_session_id,
        )
    except DataAPITicketNotFound as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="accounting_ticket_not_found",
        ) from exc
    except DataAPITicketVoided as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="accounting_ticket_voided",
        ) from exc
    except DataAPITicketConcurrencyConflict as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="accounting_ticket_changed",
        ) from exc
    except DataAPIActorNotAuthorized as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="accounting_user_not_authorized",
        ) from exc
    except DataAPIInvalidTicketStatus as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="invalid_accounting_ticket_status",
        ) from exc
    except DataAPIRequestRejected as exc:
        if exc.detail in {
            "missing_delegated_session",
            "delegated_session_expired",
            "delegated_session_actor_mismatch",
        }:
            # Delegated sessions are process-local to the bridge. If that
            # bridge-side session is gone or no longer matches the actor, the
            # Accounting login is no longer usable for writes. Clear the full
            # app session and force a fresh Microsoft login.
            _bridge_unavailable(
                request,
                detail=exc.detail,
                exc=exc,
            )

        raise HTTPException(
            status_code=exc.status_code,
            detail=exc.detail,
        ) from exc
    except DataAPIEdgeRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_cloudflare_access_rejected",
            exc=exc,
        )
    except DataAPIServiceAuthRejected as exc:
        _bridge_unavailable(
            request,
            detail="data_api_accounting_service_auth_rejected",
            exc=exc,
        )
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
        _bridge_unavailable(
            request,
            detail="data_api_not_configured",
            exc=exc,
        )
    except DataAPIInvalidResponse as exc:
        _bridge_unavailable(
            request,
            detail="invalid_data_api_response",
            exc=exc,
        )
    except DataAPIUnavailable as exc:
        _bridge_unavailable(
            request,
            detail="data_api_unavailable",
            exc=exc,
        )


# -----------------------------------------------------------------------------
# Frontend
# -----------------------------------------------------------------------------

# Explicit read preview is local-only and limited to the existing pilot admin.
from .accounting_projects_contract import SaveRetentionReview
from .accounting_api import get_accounting_projects, save_accounting_retention_review

def accounting_read_allowed(user: CurrentUser) -> bool:
    if settings.auth_mode == "entra":
        return user.app_role in {"ADMIN", "ACCOUNTING", "VIEWER"}
    return (
        settings.auth_mode == "dev"
        and not settings.is_production_runtime
        and settings.accounting_projects_dev_read_enabled
        and user.eid == 2021
        and user.app_role == "ADMIN"
    )

def projects_allowed(user):
    return accounting_read_allowed(user)

def contracts_allowed(user):
    return accounting_read_allowed(user)


@router.get("/reference/team-badges")
def accounting_team_badges(current_user: CurrentUser = Depends(get_current_user)):
    if not projects_allowed(current_user):
        raise HTTPException(403, "accounting_read_forbidden")
    try:
        payload = get_bid_log_pm_badges()
        items = payload["items"]
        # Same exact display-only identity fields used by the shared badge component.
        # Do not expose upstream employee IDs, contact data, or permissions.
        display = [{key: row.get(key) for key in ("pm", "pmInitials", "pmHexColor")}
                   for row in items]
        return JSONResponse({"items": display}, headers={"Cache-Control": "private, no-store"})
    except PortalDataAPIError:
        raise HTTPException(503, "accounting_badges_unavailable") from None


def project_writes_allowed(user):
    # Accounting Projects is a read-only directory in this release. Numbering
    # has its own validated command contract; retention editing is not enabled.
    return False


def _project_result(call):
    try:
        return JSONResponse(call(),headers={'Cache-Control':'private, no-store'})
    except DataAPIActorNotAuthorized:
        raise HTTPException(403,'accounting_project_forbidden') from None
    except DataAPIRequestRejected as exc:
        raise HTTPException(exc.status_code if exc.status_code in {404,409,422} else 503,'accounting_project_request_rejected') from None
    except (DataAPIConfigurationError,DataAPIEdgeRejected,DataAPIServiceAuthRejected,DataAPIInvalidResponse,DataAPISQLCapacityUnavailable,DataAPISQLUnavailable,DataAPIUnavailable):
        raise HTTPException(503,'accounting_projects_unavailable') from None

@router.get("/contracts")
def accounting_contracts(current_user: CurrentUser = Depends(get_current_user)):
    if not contracts_allowed(current_user):
        raise HTTPException(403, "accounting_contracts_forbidden")
    def read():
        if client_edits_allowed(current_user):
            result = get_accounting_contracts(actor_eid=current_user.eid, actor_oid=current_user.entra_object_id, include_award_clients=True, include_client_edits=True)
        # Native contract reads are a normal part of Accounting for the enrolled
        # pilot. Keep the trusted actor scope until the API/SQL reader is generalized.
        # The existing client-edit gate remains independent and unchanged.
        elif current_user.eid == 2021:
            # contracts_allowed already enforces Entra or the existing local-only
            # development read boundary; the Bridge resolves this same trusted OID.
            result = get_accounting_contracts(actor_eid=current_user.eid,
                                             actor_oid=current_user.entra_object_id,
                                             include_award_clients=True)
        else:
            result = get_accounting_contracts(actor_eid=current_user.eid)
        for row in result['items']:
            if 'canReview' in row and not contract_review_allowed(current_user):
                row['canReview'] = False
            if not client_edits_allowed(current_user):
                row.pop('canEditClient', None)
        return result
    return _project_result(read)


@router.get('/projects')
def accounting_projects(current_user: CurrentUser=Depends(get_current_user)):
    if not projects_allowed(current_user): raise HTTPException(403,'accounting_project_forbidden')
    return _project_result(lambda:get_accounting_projects(actor_eid=current_user.eid,actor_oid=current_user.entra_object_id))

@router.post('/projects/{job_id}/retention-review',dependencies=[Depends(require_origin)])
def accounting_project_retention_review(job_id:int,body:SaveRetentionReview,current_user:CurrentUser=Depends(get_current_user)):
    if not project_writes_allowed(current_user): raise HTTPException(403,'accounting_project_forbidden')
    if job_id<=0 or job_id==24 or job_id>2147483647: raise HTTPException(404,'accounting_project_not_found')
    return _project_result(lambda:save_accounting_retention_review(actor_eid=current_user.eid,job_id=job_id,body=body))


@router.get('/project-numbering/control')
def accounting_numbering_control(current_user: CurrentUser=Depends(get_current_user)):
    if not review_allowed(settings,current_user):
        raise HTTPException(403,'numbering_review_forbidden')
    try:
        result=get_numbering_control(actor_eid=current_user.eid)
        result['assignmentEnabled']=bool(result['assignmentEnabled'] and assignment_allowed(settings,current_user))
        return JSONResponse(result,headers={'Cache-Control':'private, no-store'})
    except DataAPIActorNotAuthorized:
        raise HTTPException(403,'numbering_review_forbidden') from None
    except (DataAPIConfigurationError,DataAPIEdgeRejected,DataAPIServiceAuthRejected,DataAPIInvalidResponse,DataAPISQLCapacityUnavailable,DataAPISQLUnavailable,DataAPIUnavailable,DataAPIRequestRejected):
        raise HTTPException(503,'numbering_control_unavailable') from None


@router.post('/project-numbering/requests',dependencies=[Depends(require_origin)],status_code=202)
def accounting_numbering_request(body: NumberingRequest, current_user: CurrentUser=Depends(get_current_user)):
    if not assignment_allowed(settings,current_user):
        raise HTTPException(403,'numbering_assignment_disabled')
    try:
        return JSONResponse(request_numbering(actor_eid=current_user.eid,body=body),status_code=202,headers={'Cache-Control':'private, no-store'})
    except DataAPIActorNotAuthorized:
        raise HTTPException(403,'numbering_review_forbidden') from None
    except DataAPIRequestRejected as exc:
        raise HTTPException(exc.status_code if exc.status_code in (409,422) else 503,'numbering_review_required') from None
    except (DataAPIConfigurationError,DataAPIEdgeRejected,DataAPIServiceAuthRejected,DataAPIInvalidResponse,DataAPISQLCapacityUnavailable,DataAPISQLUnavailable,DataAPIUnavailable):
        raise HTTPException(503,'numbering_request_read_status') from None


from .accounting_api import get_numbering_project_summary

@router.get('/project-numbering/summary')
def accounting_numbering_summary(current_user: CurrentUser = Depends(get_current_user)):
    if not _numbering_review_allowed(current_user):
        raise HTTPException(403,'numbering_review_forbidden')
    try:
        data=get_numbering_project_summary(actor_eid=current_user.eid,actor_oid=current_user.entra_object_id)
        return JSONResponse(data,headers={'Cache-Control':'private, no-store'})
    except DataAPIActorNotAuthorized:
        raise HTTPException(403,'numbering_review_forbidden') from None
    except (DataAPIConfigurationError,DataAPIEdgeRejected,DataAPIServiceAuthRejected,DataAPIInvalidResponse,
            DataAPISQLCapacityUnavailable,DataAPISQLUnavailable,DataAPIUnavailable,DataAPIRequestRejected):
        raise HTTPException(503,'numbering_summary_unavailable') from None


from .accounting_api import get_contract_review_attention, get_supplier_contract_documents, submit_client_contract_edit, submit_contract_review
from .accounting_contract_review import SupplierContractReview
from .accounting_client_contract_edit import ClientContractEdit

def contract_review_allowed(user):
    return (contracts_allowed(user) and getattr(settings, "accounting_contract_documents_enabled", False) and getattr(settings, "accounting_contract_review_writes_enabled", False)
            and settings.auth_mode == 'entra' and user.eid == 2021
            and user.app_role in {'ADMIN', 'ACCOUNTING'})


@router.post('/contracts/{contract_id}/review', dependencies=[Depends(require_origin)])
def accounting_contract_review(contract_id: int, body: SupplierContractReview,
                               current_user: CurrentUser = Depends(get_current_user)):
    if not contract_review_allowed(current_user):
        raise HTTPException(403, 'accounting_contract_review_forbidden')
    if not 0 < contract_id < 2**63:
        raise HTTPException(422, 'accounting_invalid_request')
    return _project_result(lambda: submit_contract_review(
        actor_eid=current_user.eid, actor_oid=current_user.entra_object_id, contract_id=contract_id, body=body,
    ))


def client_edits_allowed(user):
    return (contracts_allowed(user) and getattr(settings, "accounting_award_clients_enabled", False)
            and getattr(settings, "accounting_award_client_edits_enabled", False) and settings.auth_mode == 'entra'
            and user.eid == 2021 and user.app_role in {'ADMIN', 'ACCOUNTING'})


@router.post('/contracts/{contract_id}/client-edit', dependencies=[Depends(require_origin)])
def accounting_client_contract_edit(contract_id: int, body: ClientContractEdit,
                                    current_user: CurrentUser = Depends(get_current_user)):
    if not client_edits_allowed(current_user):
        raise HTTPException(403, 'accounting_client_contract_edit_forbidden')
    if not 0 < contract_id < 2**63:
        raise HTTPException(422, 'accounting_invalid_request')
    return _project_result(lambda: submit_client_contract_edit(
        actor_eid=current_user.eid, actor_oid=current_user.entra_object_id, contract_id=contract_id, body=body,
    ))


def contract_documents_allowed(user):
    return (contracts_allowed(user) and getattr(settings, "accounting_contract_documents_enabled", False)
            and settings.auth_mode == 'entra' and user.eid == 2021)


@router.get('/contracts/review-attention')
def accounting_contract_attention(current_user: CurrentUser = Depends(get_current_user)):
    if not contract_documents_allowed(current_user):
        raise HTTPException(403, 'accounting_contract_documents_forbidden')
    return _project_result(lambda: get_contract_review_attention(actor_eid=current_user.eid, actor_oid=current_user.entra_object_id))


@router.get('/contracts/{contract_id}/documents')
def accounting_contract_documents(contract_id: int,
                                  expectedRevision: int = Query(ge=1, le=2147483647),
                                  current_user: CurrentUser = Depends(get_current_user)):
    if not contract_documents_allowed(current_user):
        raise HTTPException(403, 'accounting_contract_documents_forbidden')
    if not 0 < contract_id <= 9007199254740991:
        raise HTTPException(422, 'accounting_invalid_request')
    return _project_result(lambda: get_supplier_contract_documents(
        actor_eid=current_user.eid, actor_oid=current_user.entra_object_id, contract_id=contract_id, expected_revision=expectedRevision,
    ))


from .accounting_api import _portal_headers
from .supplier_documents import verified_pdf_download, SLOTS
from .pdf_delivery import PdfDisposition, pdf_response
from . import data_api as portal_data_api

@router.get('/contracts/{contract_id}/documents/{expected_revision}/{operation_id}/download')
def accounting_contract_download(contract_id:int,expected_revision:int,operation_id:UUID,
                                 current_user:CurrentUser=Depends(get_current_user),disposition:PdfDisposition='attachment'):
    if not contract_documents_allowed(current_user):raise HTTPException(403,'accounting_contract_documents_forbidden')
    if not 0<contract_id<=9007199254740991 or not 0<expected_revision<=2147483647 or not operation_id.int:
        raise HTTPException(422,'accounting_invalid_request')
    if not SLOTS.acquire(blocking=False):raise HTTPException(503,'supplier_document_busy')
    try:
        headers=_portal_headers(current_user.eid,current_user.entra_object_id)
        path=f'/v1/bid-log/accounting/contracts/{contract_id}/documents/{expected_revision}/{operation_id}/download'
        data,name=verified_pdf_download(path,headers,accounting=True)
        return pdf_response(data,name,disposition)
    except portal_data_api.DataAPIRequestRejected as exc:
        raise HTTPException(exc.status_code,exc.detail) from None
    except DataAPIActorNotAuthorized:
        raise HTTPException(403,'accounting_contract_documents_forbidden') from None
    except Exception:raise HTTPException(503,'supplier_document_unavailable') from None
    finally:SLOTS.release()
