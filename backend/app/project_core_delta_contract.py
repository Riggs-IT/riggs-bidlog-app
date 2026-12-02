"""Bounded proxy envelope; shared Data API independently validates every value."""
import json
from typing import Annotated, Literal
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, model_validator

CORE_KEYS=frozenset({'jobName','jobType','purpose','streetAddress','cityStateZip','retention','anticipatedStartDate','pmITUserId','apmITUserId','peITUserId','gcPmName','estimatedDurationMonths','surveyorITUserId','operationalContractAmount','gcLookupId','plannedStartDate','plannedEndDate','scheduleNotes'})

class CoreDeltaProxyRequest(BaseModel):
    model_config=ConfigDict(extra='forbid')
    action: Literal['core_delta']
    expectedEntryId: Annotated[StrictInt, Field(gt=0,le=2147483647)]
    expectedJobNumber: Annotated[StrictStr, Field(min_length=1,max_length=50)]
    expectedCoreRevision: Annotated[StrictStr, Field(pattern=r'^[a-fA-F0-9]{64}$')]
    changes: dict[str,StrictStr|StrictInt|None]

    @model_validator(mode='after')
    def scope(self):
        if (not self.changes or not self.changes.keys()<=CORE_KEYS or self.expectedEntryId in (966,1195,1198,1199)
                or self.expectedJobNumber=='11111' or self.expectedJobNumber!=self.expectedJobNumber.strip()
                or len(json.dumps(self.changes,ensure_ascii=False).encode('utf-16-le'))>32768):
            raise ValueError('Invalid core delta')
        return self
