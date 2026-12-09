"""Small read model for the Accounting notification bell."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, field_validator, model_validator


class ContractAttentionItem(BaseModel):
    model_config = ConfigDict(extra='forbid')
    contractId: Annotated[StrictInt, Field(gt=0, le=9007199254740991)]
    revision: Annotated[StrictInt, Field(gt=0, le=2147483647)]
    jobNumber: Literal['1202'] | None
    jobName: Annotated[StrictStr, Field(max_length=4000)] | None
    supplier: Annotated[StrictStr, Field(min_length=1, max_length=1000)]
    supplierCategory: Literal['primaryConcreteFiles','secondaryConcreteFiles','primaryAggregateFiles',
                              'secondaryAggregateFiles','rebarFiles','siteworkFiles','patchingFiles']

    @field_validator('supplier')
    @classmethod
    def supplier_present(cls, value):
        if not value.strip():
            raise ValueError('Missing supplier')
        return value


class ContractReviewAttention(BaseModel):
    model_config = ConfigDict(extra='forbid')
    items: Annotated[list[ContractAttentionItem], Field(max_length=7)]

    @model_validator(mode='after')
    def unique_ordered_items(self):
        ids = [item.contractId for item in self.items]
        if ids != sorted(set(ids)) or len({item.supplierCategory for item in self.items}) != len(ids):
            raise ValueError('Duplicate or unordered contract attention records')
        return self
