export function contractOriginDetails(row) {
  if (row.awardClient === true) {
    return [['Contract source', 'Project award']];
  }
  if (row.setupId && row.supplierCategory) {
    return [['Contract source', 'JIS supplier contract'], ['Source version', row.sourceVersion]];
  }
  return [
    ['Contract source', 'SharePoint import'],
    ['Legacy attachments', row.hasLegacyAttachments ? 'Present in SharePoint at capture (unarchived)' : 'None recorded at capture'],
    ['Source version', row.sourceVersion],
  ];
}

export function importedCapture(rows) {
  return rows.find(row => !row.awardClient && row.setupId == null)?.capturedAtUtc;
}
