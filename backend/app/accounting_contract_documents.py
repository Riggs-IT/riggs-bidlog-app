"""Public, read-only metadata for verified PDFs attached to one native supplier contract."""
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, field_validator, model_validator, model_serializer


class SupplierContractDocument(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)

    name: Annotated[StrictStr, Field(min_length=5, max_length=180)]
    sizeBytes: Annotated[StrictInt, Field(ge=1, le=20 * 1024 * 1024)]
    sha256: Annotated[StrictStr, Field(min_length=64, max_length=64, pattern='^[0-9a-f]{64}$')]
    addedSinceReview: StrictBool
    operationId: UUID | None = None

    @field_validator('operationId')
    @classmethod
    def valid_operation(cls, value):
        if value is not None and not value.int:
            raise ValueError('invalid document operation')
        return value

    @model_serializer(mode='wrap')
    def wire_fields(self, serialize):
        result=serialize(self)
        if self.operationId is None:
            result.pop('operationId',None)
        return result

    @field_validator('name')
    @classmethod
    def pdf_name(cls, value: str) -> str:
        if (value != value.strip() or not value.lower().endswith('.pdf') or '..' in value
                or any(ch in '/\\:*?"<>|' or ord(ch) < 32 or ord(ch) == 127 for ch in value)):
            raise ValueError('invalid PDF filename')
        return value


class SupplierContractDocuments(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)

    contractId: Annotated[StrictInt, Field(gt=0, le=9223372036854775807)]
    revision: Annotated[StrictInt, Field(ge=1, le=2147483647)]
    lastReviewedRevision: Annotated[StrictInt, Field(ge=2, le=2147483647)] | None
    needsAccountingReview: StrictBool
    documents: Annotated[list[SupplierContractDocument], Field(min_length=1, max_length=100)]

    @model_validator(mode='after')
    def review_state(self):
        identities=[doc.operationId for doc in self.documents if doc.operationId is not None]
        if identities and (len(identities)!=len(self.documents) or len(set(identities))!=len(identities)):
            raise ValueError('inconsistent document identities')
        added = sum(doc.addedSinceReview for doc in self.documents)
        if self.lastReviewedRevision is None:
            if not self.needsAccountingReview or added != len(self.documents):
                raise ValueError('initial review state differs')
        elif (self.lastReviewedRevision > self.revision or
              (not self.needsAccountingReview and added) or
              (self.lastReviewedRevision == self.revision and self.needsAccountingReview)):
            raise ValueError('document review state differs')
        return self
