"""Bounded BFF proxy for the atomic JIS command. Data API revalidates all values."""
from typing import Annotated, Any, Literal
from uuid import UUID
import json
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, model_validator
from .project_core_delta_contract import CORE_KEYS

SUPPLEMENTAL_KEYS=frozenset(['architectLookupId','bond','buildingNames','closeoutEmail1','closeoutEmail2','closeoutName1','closeoutName2','comments','contractFlag','detailingComments','gcPmEmail','gcPmMobile','gcPmOffice','gcSuperEmail','gcSuperMobile','gcSuperName','leed','ndaRequired','ownerCityStateZip','ownerEmail','ownerName','ownerStreetAddress','parcel','patchingAmount','patchingSupplier','primaryAggregateAmount','primaryAggregateSupplier','primaryConcreteAmount','primaryConcreteSupplier','primaryMixDesigns','rebarAmount','rebarSupplier','requiredSubmittals','scope','secondaryAggregateAmount','secondaryAggregateSupplier','secondaryConcreteAmount','secondaryConcreteSupplier','secondaryMixDesigns','siteworkAmount','siteworkSupplier','structuralEngineerLookupId'])

class AtomicJisProxyRequest(BaseModel):
    model_config=ConfigDict(extra='forbid')
    action: Literal['atomic_save']
    operationId: UUID
    expectedEntryId: Annotated[StrictInt, Field(gt=0,le=2147483647)]
    expectedJobNumber: Annotated[StrictStr, Field(min_length=1,max_length=50)]
    expectedCoreRevision: Annotated[StrictStr, Field(pattern=r'^[A-Fa-f0-9]{64}$')]
    expectedSupplementalRevision: Annotated[StrictStr, Field(pattern=r'^[A-Fa-f0-9]{16}$')]
    expectedVersion: Annotated[StrictInt, Field(gt=0,le=2147483647)] | None
    coreChanges: dict[str,StrictStr|StrictInt|None] | None=None
    supplementalChanges: dict[str,Any] | None=None

    @model_validator(mode='after')
    def validate_scope(self):
        if (not self.operationId.int or self.expectedEntryId in (966,1195,1198,1199)
                or self.expectedJobNumber=='11111' or self.expectedJobNumber!=self.expectedJobNumber.strip()
                or len(self.expectedJobNumber.encode('utf-16-le'))>100 or not (self.coreChanges or self.supplementalChanges)):
            raise ValueError('Invalid atomic project identity or delta')
        for delta,allowed,max_bytes in ((self.coreChanges,CORE_KEYS,32768),(self.supplementalChanges,SUPPLEMENTAL_KEYS,524288)):
            if delta is not None and (not delta or not delta.keys()<=allowed or len(json.dumps(delta,ensure_ascii=False,allow_nan=False).encode('utf-16-le'))>max_bytes):
                raise ValueError('Invalid atomic project fields')
        if self.supplementalChanges is not None and len(json.dumps(self.supplementalChanges,ensure_ascii=False,allow_nan=False).encode('utf-8'))>262144:
            raise ValueError('Invalid atomic supplemental size')
        return self


class AtomicJisRecoveryRequest(BaseModel):
    """Read-only receipt lookup; no business payload retained by the browser."""
    model_config=ConfigDict(extra='forbid')
    operationId: UUID
    expectedEntryId: Annotated[StrictInt, Field(gt=0,le=2147483647)]
    expectedJobNumber: Annotated[StrictStr, Field(min_length=1,max_length=50)]
    requestHash: Annotated[StrictStr, Field(pattern=r'^[a-fA-F0-9]{64}$')]

    @model_validator(mode='after')
    def identity(self):
        if (not self.operationId.int or self.expectedEntryId in (966,1195,1198,1199)
                or self.expectedJobNumber=='11111' or self.expectedJobNumber!=self.expectedJobNumber.strip()
                or len(self.expectedJobNumber.encode('utf-16-le'))>100):
            raise ValueError('Invalid atomic receipt identity')
        return self
