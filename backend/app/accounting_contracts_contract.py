"""Accounting Contracts rows from the legacy import and native project workflow."""
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, StrictBool, model_serializer, model_validator

Positive = Annotated[StrictInt, Field(gt=0)]
class ContractRow(BaseModel):
    model_config = ConfigDict(extra='forbid')
    awardClient: StrictBool | None = None
    canEditClient: StrictBool = False
    contractId: Positive
    jobListId: Positive | None
    jobNumber: StrictStr | None
    setupId: StrictStr | None = None
    supplierCategory: Literal['primaryConcreteFiles','secondaryConcreteFiles','primaryAggregateFiles','secondaryAggregateFiles','rebarFiles','siteworkFiles','patchingFiles'] | None = None
    sourceJisAmount: StrictStr | None = None
    needsAccountingReview: StrictBool | None = None
    canReview: StrictBool = False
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

    @model_serializer(mode='wrap')
    def wire_fields(self, serialize):
        fields = serialize(self)
        if self.awardClient is None:
            fields.pop('awardClient', None)
        if not self.canEditClient:
            fields.pop('canEditClient', None)
        return fields

    @model_validator(mode='after')
    def scope(self):
        if 'canEditClient' in self.model_fields_set and (self.awardClient is not True or not self.canEditClient):
            raise ValueError('invalid client edit capability')
        if self.awardClient is not None:
            pilot_setup = self.setupId is not None and self.setupId.lower() == 'cfe95e14-91aa-50f6-88fc-e11fd96650d5'
            pending = self.jobListId is None and self.jobNumber is None and (self.setupId is None or pilot_setup)
            promoted = pilot_setup and self.jobListId not in (None, 24, 2147005027) and self.jobNumber == '1202'
            if (self.awardClient is not True or self.contractSide != 'CLIENT' or not (pending or promoted)
                    or self.supplierCategory is not None or self.sourceJisAmount is not None
                    or self.needsAccountingReview is not False or self.canReview or self.identityChanged
                    or self.sourceVersion is not None or self.hasLegacyAttachments):
                raise ValueError('invalid award client')
        elif self.setupId is None:
            if self.jobListId is None or self.jobListId == 24 or not self.jobNumber or not self.jobNumber.strip() or self.jobNumber.strip() in {'11111','1199','1202'} or self.supplierCategory is not None:
                raise ValueError('protected project')
        elif (self.setupId.lower() != 'cfe95e14-91aa-50f6-88fc-e11fd96650d5' or self.contractSide != 'SUPPLIER'
                or self.supplierCategory is None or self.needsAccountingReview is None
                or not ((self.jobListId is None and self.jobNumber is None) or (self.jobListId not in (None,24,2147005027) and self.jobNumber=='1202'))):
            raise ValueError('protected native project')
        if self.canReview and (self.setupId is None or self.contractSide != 'SUPPLIER' or self.identityChanged):
            raise ValueError('Invalid contract review scope')
        if self.contractSide=='CLIENT':
            if self.supplier is not None or self.supplierType is not None or self.vendorMatchState!='NOT_APPLICABLE' or self.contractStatus=='VOID':
                raise ValueError('client scope')
        elif not self.supplier or not self.supplierType or self.budget is not None or self.vendorMatchState=='NOT_APPLICABLE' or self.contractStatus=='No Contract Required' or self.foundationOriginalAmount is not None or self.foundationRevisedAmount is not None:
            raise ValueError('supplier scope')
        return self

class ContractsList(BaseModel):
    model_config = ConfigDict(extra='forbid')
    authority: Literal['LEGACY_SNAPSHOT']
    awardClientsIncluded: StrictBool = False
    clientEditsIncluded: StrictBool = False
    items: Annotated[list[ContractRow], Field(max_length=2000)]

    @model_serializer(mode='wrap')
    def wire_fields(self, serialize):
        fields = serialize(self)
        if not self.clientEditsIncluded:
            fields.pop('clientEditsIncluded', None)
        if not self.awardClientsIncluded:
            fields.pop('awardClientsIncluded', None)
        return fields

    @model_validator(mode='after')
    def unique(self):
        if 'clientEditsIncluded' in self.model_fields_set and not (self.clientEditsIncluded and self.awardClientsIncluded):
            raise ValueError('invalid client edit acknowledgement')
        if not self.clientEditsIncluded and any(row.canEditClient for row in self.items):
            raise ValueError('unexpected client edit capability')
        if 'awardClientsIncluded' in self.model_fields_set and not self.awardClientsIncluded:
            raise ValueError('invalid award acknowledgement')
        if not self.awardClientsIncluded and any(row.awardClient for row in self.items):
            raise ValueError('unexpected award client')
        if len({r.contractId for r in self.items})!=len(self.items):raise ValueError('duplicate contracts')
        return self
