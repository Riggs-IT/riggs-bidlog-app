"""Validate the Award-only ZIP field before dispatching any lifecycle request."""
import re
from fastapi import HTTPException


def validate_award_postal_payload(payload, *, queue_enabled):
    if str(payload.get("action") or "").strip().upper() != "AWARDED":
        return
    postal = payload.get("postalCode")
    if not isinstance(postal, str) or re.fullmatch(r"[0-9]{5}(?:-[0-9]{4})?", postal.strip()) is None:
        raise HTTPException(422, "award_postal_code_required")
    if not queue_enabled:
        raise HTTPException(503, "award_queue_required_for_postal_code")
    payload["postalCode"] = postal.strip()
