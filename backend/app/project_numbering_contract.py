"""N6 review only. A passing SQL review never authorizes a provider write."""
from uuid import UUID
from pydantic import BaseModel, ConfigDict, StrictBool, StrictInt, StrictStr, Field, model_validator
from typing import Annotated, Literal

Count = Annotated[StrictInt, Field(ge=0)]
Positive = Annotated[StrictInt, Field(gt=0)]

class NumberingReviewRow(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    setupId: UUID
    originalBidLogId: Positive
    draftRevision: Positive
    setupNameAtCreation: StrictStr
    cognitoEntryId: Positive
    metricId: Positive | None
    metricRevision: Positive | None
    latestVerifiedVersion: Positive | None
    awardedSF: StrictStr | None
    awardedCY: StrictStr | None
    awardedPanels: Count | None
    currentSF: StrictStr | None
    currentCY: StrictStr | None
    currentPanels: Count | None
    verifiedCreation: StrictBool
    verifiedGroup: StrictBool
    verifiedFolder: StrictBool
    metricsReady: StrictBool
    editorOpen: StrictBool
    unresolvedServices: Count
    verifiedDocuments: Count
    verifiedDeliveries: Count
    pendingDeliveries: Count
    existingEntryRows: Count
    existingAwardLinks: Count
    proposedNumber: StrictStr | None
    numberConflicts: Count
    foundationMatches: Count

    @model_validator(mode='after')
    def consistency(self):
        if self.verifiedDeliveries + self.pendingDeliveries != self.verifiedDocuments:
            raise ValueError('inconsistent document counts')
        if self.proposedNumber is None and (self.numberConflicts or self.foundationMatches):
            raise ValueError('number comparison without number')
        return self

class NumberingReviewResponse(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    items: Annotated[tuple[NumberingReviewRow, ...], Field(max_length=1)]
    assignmentEnabled: StrictBool = False
    providerVerifiedNow: StrictBool = False

    @model_validator(mode='after')
    def no_write_claim(self):
        if self.assignmentEnabled or self.providerVerifiedNow:
            raise ValueError('N6 review is not assignment or provider proof')
        return self


def review_allowed(settings, user):
    """Only the exact pilot; optional explicit local read-only preview."""
    return bool(settings.n6_accounting_review_enabled and (settings.auth_mode=='entra' or (settings.auth_mode=='dev' and getattr(settings,'accounting_projects_dev_read_enabled',False) and not getattr(settings,'is_production_runtime',True)))
                and type(user.eid) is int and user.eid==2021
                and user.app_role.strip().upper() in {'ADMIN','ACCOUNTING'})


class NumberingRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    setupId: UUID
    expectedRevision: Positive
    operationId: UUID
    jobNumber: Annotated[StrictStr, Field(min_length=1, max_length=50)]
    @model_validator(mode='after')
    def exact_scope(self):
        from .project_numbering_status import PILOT
        if self.setupId != PILOT or self.operationId.int == 0 or self.jobNumber.strip() != self.jobNumber or any(ord(c)<32 or ord(c)==127 for c in self.jobNumber) or self.jobNumber in ('11111','0002147005027'):
            raise ValueError('numbering scope')
        return self


class NumberingControl(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    mode: Literal['LEGACY','PAUSED','APP']
    revision: Positive
    journalState: Literal['ABSENT','RESERVED','COGNITO_ARMED','COGNITO_VERIFIED','ISSP_ARMED','ISSP_OBSERVED','ISSP_VERIFIED','PROMOTED']
    legacyAllowed: StrictBool
    assignmentEnabled: StrictBool
    @model_validator(mode='after')
    def consistency(self):
        if self.legacyAllowed != (self.mode=='LEGACY' and self.journalState=='ABSENT') or self.mode=='LEGACY' and self.journalState!='ABSENT' or self.assignmentEnabled and (self.mode!='APP' or self.journalState!='ABSENT'):
            raise ValueError('numbering control conflict')
        return self


def assignment_allowed(settings,user):
    # Independent Entra write gate. Do not use the local dev-read exception.
    return bool(settings.auth_mode=='entra' and getattr(settings,'n6_numbering_assignment_enabled',False) and review_allowed(settings,user))
