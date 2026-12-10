"""Accounting-owned edits on a native client agreement."""
from datetime import date
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, field_validator, model_validator


def calendar_day(value: str) -> str:
    date.fromisoformat(value)
    return value


Day = Annotated[StrictStr, Field(pattern=r'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'), AfterValidator(calendar_day)]
ClientStatus = Literal[
    'Pending Client Review', 'Pending Contracts Review', 'Pending PM Review', 'Pending Riggs Signature',
    'Contract Executed', 'Pending Contract from GC', 'Signed by Riggs/ Sent to GC', 'No Contract Required',
]
Amount = Annotated[StrictStr, Field(max_length=20, pattern=r'^(0|[1-9][0-9]{0,14})(\.[0-9]{1,4})?$')]


class ClientContractChanges(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)

    contractStatus: ClientStatus | None = None
    contractAmount: Amount | None = None
    retention: Annotated[StrictStr, Field(min_length=1, max_length=100)] | None = None

    @field_validator("retention")
    @classmethod
    def retention_text(cls, value):
        if value is not None and (value.strip()!=value or not value or len(value.encode("utf-16-le"))>200 or any(ord(c)<32 or ord(c)==127 for c in value)):
            raise ValueError("Enter the retention stated in the agreement, or clear it.")
        return value

    contractStartDate: Day | None = None
    contractReceived: Day | None = None
    contractReviewedByPM: Day | None = None
    contractReviewedByContracts: Day | None = None
    contractReviewedByLeadership: Day | None = None
    contractReturnedToClient: Day | None = None
    editedContractReturnedToRiggs: Day | None = None
    editedContractReturnedToClient: Day | None = None
    contractExecuted: Day | None = None

    @field_validator('contractStatus')
    @classmethod
    def supplied_status(cls, value: ClientStatus | None) -> ClientStatus:
        if value is None:
            raise ValueError('omit the status to preserve it')
        return value

    @model_validator(mode='after')
    def requires_changes(self):
        if not self.model_fields_set:
            raise ValueError('select at least one contract field to edit')
        return self


class ClientContractEdit(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)

    requestId: UUID
    expectedRevision: Annotated[StrictInt, Field(ge=1, lt=2147483647)]
    changes: ClientContractChanges

    @field_validator('requestId')
    @classmethod
    def nonzero(cls, value: UUID) -> UUID:
        if not value.int:
            raise ValueError('requestId must identify the edit')
        return value


class ClientContractEditReceipt(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    contractId: Annotated[StrictInt, Field(gt=0, le=9223372036854775807)]
    requestId: UUID
    revision: Annotated[StrictInt, Field(ge=2, le=2147483647)]
    replayed: StrictBool
