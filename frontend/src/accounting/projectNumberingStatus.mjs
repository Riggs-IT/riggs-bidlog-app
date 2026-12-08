const pilot='cfe95e14-91aa-50f6-88fc-e11fd96650d5';
const states=Object.freeze({
  ABSENT:'Awaiting Job Number', RESERVED:'Number reserved', COGNITO_ARMED:'Cognito update awaiting verification',
  COGNITO_VERIFIED:'Cognito verified', ISSP_ARMED:'SharePoint creation awaiting verification',
  ISSP_OBSERVED:'SharePoint item observed', ISSP_VERIFIED:'SharePoint verified — SQL promotion pending', PROMOTED:'SQL project linked',
});
export function validateNumberingStatus(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || Object.keys(row).length!==7 ||
      !['setupId','state','operationId','jobNumber','draftRevision','jobListId','assignmentEnabled'].every(k=>Object.hasOwn(row,k)) ||
      typeof row.setupId!=='string' || row.setupId.toLowerCase()!==pilot || !Object.hasOwn(states,row.state) || row.assignmentEnabled!==false) throw new Error('Unexpected numbering status.');
  if(row.state==='ABSENT') {
    if([row.operationId,row.jobNumber,row.draftRevision,row.jobListId].some(v=>v!==null))throw new Error('Unexpected numbering status.');
  } else {
    if(typeof row.operationId!=='string'|| !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.operationId)||row.operationId==='00000000-0000-0000-0000-000000000000'||typeof row.jobNumber!=='string'||!row.jobNumber.length||row.jobNumber.length>50||row.jobNumber.trim()!==row.jobNumber||!row.jobNumber.trim()||/[\x00-\x1f\x7f]/.test(row.jobNumber)||['11111','0002147005027'].includes(row.jobNumber)||!Number.isSafeInteger(row.draftRevision)||row.draftRevision<1)throw new Error('Unexpected numbering status.');
    if(row.state==='PROMOTED') {
      if(!Number.isSafeInteger(row.jobListId)||row.jobListId<1||row.jobListId>2147483647||[24,2147005027].includes(row.jobListId))throw new Error('Unexpected numbered identity.');
    } else if(row.jobListId!==null)throw new Error('Unverified numbered identity.');
  }
  return row;
}
export function numberingStateLabel(state) { return states[state]??'Review required'; }
