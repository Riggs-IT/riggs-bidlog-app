// Advisory SQL checks only. This cannot authorize assignment.
export function sqlReviewClear(row) {
  return Boolean(row && row.verifiedCreation === true && row.metricsReady === true && row.verifiedGroup === true && row.verifiedFolder === true && row.editorOpen === true && Number.isInteger(row.latestVerifiedVersion) && row.latestVerifiedVersion > 0 && row.unresolvedServices === 0 && row.pendingDeliveries === 0 && row.existingEntryRows === 0 && row.existingAwardLinks === 0);
}


// Format exact decimal strings for presentation only; preserve fractional
// quantities if they are meaningful. Never round or coerce an identifier.
export function formatProjectQuantity(value) {
  if (value===null || value===undefined || value==='') return '—';
  const m=/^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value));
  if(!m)return '—';
  const fraction=(m[3]??'').replace(/0+$/,'');
  return `${m[1]}${m[2].replace(/\B(?=(\d{3})+(?!\d))/g,',')}${fraction?'.'+fraction:''}`;
}
export function numberingReviewChecks(row) {
  return [["Project created",row.verifiedCreation===true],["Award quantities",row.metricsReady===true],["Project email group",row.verifiedGroup===true],["Project folder",row.verifiedFolder===true],["No unresolved JIS edits",row.editorOpen===true],["No unresolved services",row.unresolvedServices===0],["Document compatibility",row.pendingDeliveries===0],["No existing job link",row.existingEntryRows===0&&row.existingAwardLinks===0],["Verified project version",Number.isInteger(row.latestVerifiedVersion)&&row.latestVerifiedVersion>0]];
}
