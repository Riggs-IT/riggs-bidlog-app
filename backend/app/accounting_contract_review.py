"""Accounting confirmation of a JIS supplier contract's status and agreed amount."""
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, field_validator


SupplierStatus = Literal[
    'Pending Client Review', 'Pending Contracts Review', 'Pending PM Review',
    'Pending Riggs Signature', 'Contract Executed', 'Pending Contract from GC',
    'Signed by Riggs/ Sent to GC', 'VOID',
]
AgreedAmount = Annotated[
    StrictStr, Field(max_length=20, pattern=r'^(0|[1-9][0-9]{0,14})(\.[0-9]{1,4})?$'),
]
ContractId = Annotated[StrictInt, Field(gt=0, le=9223372036854775807)]


class SupplierContractReview(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)

    requestId: UUID
    expectedRevision: Annotated[StrictInt, Field(ge=1, lt=2147483647)]
    confirmReview: StrictBool
    contractStatus: SupplierStatus | None = None
    contractAmount: AgreedAmount | None = None

    @field_validator('requestId')
    @classmethod
    def nonzero_request_id(cls, value: UUID) -> UUID:
        if not value.int:
            raise ValueError('requestId must identify this review')
        return value

    @field_validator('confirmReview')
    @classmethod
    def explicit_confirmation(cls, value: bool) -> bool:
        if not value:
            raise ValueError('review confirmation is required')
        return value

    @field_validator('contractStatus')
    @classmethod
    def supplied_status(cls, value: SupplierStatus | None) -> SupplierStatus:
        if value is None:
            raise ValueError('omit contractStatus to keep the current status')
        return value


class SupplierContractReviewReceipt(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)

    contractId: ContractId
    requestId: UUID
    revision: Annotated[StrictInt, Field(ge=2, le=2147483647)]
    replayed: StrictBool
    needsAccountingReview: StrictBool

    @field_validator('needsAccountingReview')
    @classmethod
    def confirmed(cls, value: bool) -> bool:
        if value:
            raise ValueError('receipt must confirm the reviewed revision')
        return value
