"""Accounting project review metadata. Not a financial transaction contract."""
from datetime import date, datetime
from typing import Literal, Annotated
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, model_validator

Positive = Annotated[StrictInt, Field(gt=0, le=2147483647)]
Revision = Annotated[StrictInt, Field(ge=0, lt=2147483647)]
State = Literal['FOLLOW_UP', 'REVIEWED']

class ProjectRow(BaseModel):
    model_config = ConfigDict(extra='forbid')
    jobListId: Positive
    jobNumber: StrictStr
    jobName: StrictStr | None
    gc: StrictStr | None
    jobType: StrictStr | None
    purpose: StrictStr | None
    pm: StrictStr | None
    apm: StrictStr | None
    pe: StrictStr | None
    surveyor: StrictStr | None
    superintendent: StrictStr | None
    foreman: StrictStr | None
    streetAddress: StrictStr | None
    cityStateZip: StrictStr | None
    anticipatedStartDate: date | None
    durationMonths: StrictInt | None
    completed: StrictBool | None
    completionDate: date | None
    retentionRate: StrictStr | None
    operationalContractAmount: StrictStr | None
    reviewRevision: Revision
    reviewState: State | None
    followUpDate: date | None
    reviewNotes: StrictStr | None
    reviewedByEid: Positive | None
    reviewedAtUTC: datetime | None
    followUpDue: StrictBool
    reviewIdentityChanged: StrictBool

    @model_validator(mode='after')
    def check(self):
        if self.jobListId == 24 or self.jobNumber.strip() in ('', '11111'):
            raise ValueError('protected project')
        if self.reviewRevision == 0:
            if any(x is not None for x in (self.reviewState,self.followUpDate,self.reviewNotes,self.reviewedByEid,self.reviewedAtUTC)) or self.followUpDue:
                raise ValueError('invalid review')
        elif not (self.reviewState and self.reviewNotes and self.reviewedByEid and self.reviewedAtUTC):
            raise ValueError('missing review')
        if (self.reviewState=='FOLLOW_UP') != (self.followUpDate is not None) or self.followUpDue and self.reviewState!='FOLLOW_UP':
            raise ValueError('invalid follow-up')
        return self

class ProjectList(BaseModel):
    model_config = ConfigDict(extra='forbid')
    items: Annotated[list[ProjectRow], Field(max_length=2000)]
    @model_validator(mode='after')
    def unique(self):
        if len({x.jobListId for x in self.items})!=len(self.items): raise ValueError('duplicate project')
        return self

class SaveRetentionReview(BaseModel):
    model_config = ConfigDict(extra='forbid')
    jobNumber: Annotated[StrictStr, Field(min_length=1,max_length=50)]
    expectedRevision: Annotated[StrictInt, Field(ge=0,lt=2147483646)]
    operationId: UUID
    reviewState: State
    followUpDate: date | None = None
    notes: Annotated[StrictStr, Field(min_length=1,max_length=1000)]
    @model_validator(mode='after')
    def check(self):
        if self.operationId.int==0 or self.jobNumber.strip()!=self.jobNumber or not self.jobNumber or self.jobNumber=='11111' or len(self.jobNumber.encode('utf-16-le'))>100 or any(ord(c)<32 or ord(c)==127 for c in self.jobNumber): raise ValueError('invalid identity')
        if not self.notes.strip() or '\x00' in self.notes or len(self.notes.encode('utf-16-le'))>2000: raise ValueError('invalid notes')
        if (self.reviewState=='FOLLOW_UP') != (self.followUpDate is not None): raise ValueError('invalid follow-up date')
        return self

class SaveReceipt(BaseModel):
    model_config = ConfigDict(extra='forbid')
    jobListId: Positive
    revision: Positive
    operationId: UUID
    replayed: StrictBool
