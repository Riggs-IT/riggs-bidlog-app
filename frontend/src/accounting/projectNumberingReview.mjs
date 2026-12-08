// Advisory SQL checks only. This cannot authorize assignment.
export function sqlReviewClear(row) {
  return Boolean(row && row.verifiedCreation === true && row.metricsReady === true && row.verifiedGroup === true && row.verifiedFolder === true && row.editorOpen === true && Number.isInteger(row.latestVerifiedVersion) && row.latestVerifiedVersion > 0 && row.unresolvedServices === 0 && row.pendingDeliveries === 0 && row.existingEntryRows === 0 && row.existingAwardLinks === 0);
}
