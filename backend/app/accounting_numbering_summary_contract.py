"""Display-only summary for the already authorized pending numbering project."""
from typing import Annotated
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field, StrictStr, StrictInt, StrictBool

Text = Annotated[StrictStr, Field(max_length=1024)]
Positive = Annotated[StrictInt, Field(gt=0)]

class NumberingProjectSummary(BaseModel):
    model_config = ConfigDict(extra='forbid', frozen=True)
    setupId: UUID
    cognitoEntryId: Positive
    entryVersion: Positive
    jobName: Text
    jobType: Text | None = None
    purpose: Text | None = None
    streetAddress: Text | None = None
    cityStateZip: Text | None = None
    anticipatedStartDate: Text | None = None
    durationMonths: StrictInt | None = None
    operationalContractAmount: Text | None = None
    contractFlag: StrictBool | None = None
    retention: Text | None = None
    gc: Text | None = None
    gcStreetAddress: Text | None = None
    gcCityStateZip: Text | None = None
    gcEmail: Text | None = None
    gcPmName: Text | None = None
    gcPmEmail: Text | None = None
    gcPmMobile: Text | None = None
    gcSuperName: Text | None = None
    gcSuperEmail: Text | None = None
    gcSuperMobile: Text | None = None
    pm: Text | None = None
    apm: Text | None = None
    pe: Text | None = None
    surveyor: Text | None = None
    superintendent: Text | None = None
    foreman: Text | None = None
    projectEmail: Text | None = None
    folderName: Text | None = None
    verifiedFolderPath: Text | None = None
