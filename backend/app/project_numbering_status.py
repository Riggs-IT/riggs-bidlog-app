"""Pilot numbering status: no provider payloads or unverified JobListID."""
from typing import Annotated, Literal
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr, model_validator

PILOT = UUID('cfe95e14-91aa-50f6-88fc-e11fd96650d5')
STATES = ('ABSENT','RESERVED','COGNITO_ARMED','COGNITO_VERIFIED','ISSP_ARMED','ISSP_OBSERVED','ISSP_VERIFIED','PROMOTED')
class NumberingStatus(BaseModel):
    model_config=ConfigDict(extra='forbid',frozen=True)
    setupId: UUID
    state: Literal['ABSENT','RESERVED','COGNITO_ARMED','COGNITO_VERIFIED','ISSP_ARMED','ISSP_OBSERVED','ISSP_VERIFIED','PROMOTED']
    operationId: UUID | None
    jobNumber: Annotated[StrictStr,Field(min_length=1,max_length=50)] | None
    draftRevision: Annotated[StrictInt,Field(gt=0)] | None
    jobListId: Annotated[StrictInt,Field(gt=0,le=2147483647)] | None
    assignmentEnabled: StrictBool=False
    @model_validator(mode='after')
    def check_identity(self):
        if self.setupId!=PILOT:
            raise ValueError('pilot scope')
        if self.state=='ABSENT':
            if any(v is not None for v in (self.operationId,self.jobNumber,self.draftRevision,self.jobListId)):
                raise ValueError('absent receipt has values')
        else:
            if self.operationId is None or self.operationId.int==0 or self.draftRevision is None or self.jobNumber is None:
                raise ValueError('receipt missing fields')
            if self.jobNumber.strip()!=self.jobNumber or not self.jobNumber.strip() or self.jobNumber in ('11111','0002147005027') or any(ord(c)<32 or ord(c)==127 for c in self.jobNumber):
                raise ValueError('protected or invalid number')
            if self.state=='PROMOTED':
                if self.jobListId is None or self.jobListId in (24,2147005027):
                    raise ValueError('promoted identity missing or protected')
            elif self.jobListId is not None:
                raise ValueError('premature job identity')
        if self.assignmentEnabled:
            raise ValueError('N6C6 dormant status cannot authorize assignment')
        return self
