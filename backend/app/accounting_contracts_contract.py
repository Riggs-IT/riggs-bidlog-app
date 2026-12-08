"""Read-only imported Contracts baseline. No ownership or write capability."""
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, StrictBool, model_validator

Positive = Annotated[StrictInt, Field(gt=0)]
class ContractRow(BaseModel):
    model_config = ConfigDict(extra='forbid')
    contractId: Positive
    jobListId: Positive
    jobNumber: StrictStr
    jobName: StrictStr | None
    gc: StrictStr | None
    pm: StrictStr | None
    apm: StrictStr | None
    pe: StrictStr | None
    contractSide: Literal['CLIENT','SUPPLIER']
    supplier: StrictStr | None
    supplierType: StrictStr | None
    vendorMatchState: Literal['NOT_APPLICABLE','EXACT_UNIQUE','NORMALIZED_REVIEW','UNMATCHED','AMBIGUOUS','MISSING','VERIFIED']
    contractStatus: Literal['Pending Client Review','Pending Contracts Review','Pending PM Review','Pending Riggs Signature','Contract Executed','Pending Contract from GC','Signed by Riggs/ Sent to GC','No Contract Required','VOID']
    contractAmount: StrictStr | None
    retention: StrictStr | None
    coi: StrictBool | None
    budget: StrictBool | None
    jisContractAmount: StrictStr | None
    foundationOriginalAmount: StrictStr | None
    foundationRevisedAmount: StrictStr | None
    hasLegacyAttachments: StrictBool
    sourceVersion: StrictStr | None
    revision: Positive
    capturedAtUtc: StrictStr
    identityChanged: StrictBool
    contractStartDate: StrictStr | None
    contractReceived: StrictStr | None
    contractReviewedByPM: StrictStr | None
    contractReviewedByContracts: StrictStr | None
    contractReviewedByLeadership: StrictStr | None
    contractReturnedToClient: StrictStr | None
    editedContractReturnedToRiggs: StrictStr | None
    editedContractReturnedToClient: StrictStr | None
    contractExecuted: StrictStr | None

    @model_validator(mode='after')
    def scope(self):
        if self.jobListId == 24 or not self.jobNumber.strip() or self.jobNumber.strip() in {'11111','1199','1202'}:
            raise ValueError('protected project')
        if self.contractSide=='CLIENT':
            if self.supplier is not None or self.supplierType is not None or self.vendorMatchState!='NOT_APPLICABLE' or self.contractStatus=='VOID':
                raise ValueError('client scope')
        elif not self.supplier or not self.supplierType or self.budget is not None or self.vendorMatchState=='NOT_APPLICABLE' or self.contractStatus=='No Contract Required' or self.foundationOriginalAmount is not None or self.foundationRevisedAmount is not None:
            raise ValueError('supplier scope')
        return self

class ContractsList(BaseModel):
    model_config = ConfigDict(extra='forbid')
    authority: Literal['LEGACY_SNAPSHOT']
    items: Annotated[list[ContractRow], Field(max_length=2000)]

    @model_validator(mode='after')
    def unique(self):
        if len({r.contractId for r in self.items})!=len(self.items):raise ValueError('duplicate contracts')
        return self
