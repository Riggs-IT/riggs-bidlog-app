// Draft presentation only. The initialization command still verifies the saved
// revision, actor, award metrics, provider schema, directory identities and ARM.
export function draftBuildingRows(values) {
  return (values?.buildingNames || []).map(row=>({id:row.cognitoRowId ?? null,name:row.name ?? ''}));
}

export function draftBuildingValues(rows) {
  if (!Array.isArray(rows) || rows.length>100) throw new Error('Invalid building list.');
  return {buildingNames:rows.map(row=>({cognitoRowId:row.id ?? null,name:row.name ?? ''})),
    // Form19 requires a positive count if supplied. Empty means omitted, not zero.
    numberOfBuildings:rows.length || null};
}

export function buildingCountNeedsReview(values) {
  if (!values) return false;
  const rows=draftBuildingRows(values);
  return (values.numberOfBuildings ?? null)!==(rows.length || null);
}

export function buildingsReadyForCreate(values) {
  return !buildingCountNeedsReview(values) && draftBuildingRows(values).every(row=>
    row.id===null && typeof row.name==='string' && Boolean(row.name.trim()));
}

export function setupCreateVisible({record,form,author,directory,readiness,initialization,locked}) {
  return Boolean(record && form && author && directory && !locked &&
    initialization?.enabled===true && initialization?.canCreate===true &&
    initialization.setupId===record.setupId && initialization.savedRevision===record.revision &&
    initialization.lanes?.FORM19==='ABSENT' && readiness.filled===readiness.total &&
    readiness.unverified.length===0 && buildingsReadyForCreate(form));
}

export function setupCreateEnabled({visible,busy,dirty,uncertain,conflict,confirming=false}) {
  return visible && !busy && !dirty && !uncertain && !conflict && !confirming;
}
