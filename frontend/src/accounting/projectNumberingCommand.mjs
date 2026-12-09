import {sqlReviewClear} from './projectNumberingReview.mjs';
const PILOT='cfe95e14-91aa-50f6-88fc-e11fd96650d5';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const states=['ABSENT','RESERVED','COGNITO_ARMED','COGNITO_VERIFIED','ISSP_ARMED','ISSP_OBSERVED','ISSP_VERIFIED','PROMOTED'];
export const pendingKey='riggs.accounting.numbering.5027';
export function validateControl(row){
  if(!row||Object.keys(row).length!==5||!['APP','PAUSED','LEGACY'].includes(row.mode)||!Number.isSafeInteger(row.revision)||row.revision<1||!states.includes(row.journalState)||typeof row.legacyAllowed!=='boolean'||typeof row.assignmentEnabled!=='boolean'||row.legacyAllowed!==(row.mode==='LEGACY'&&row.journalState==='ABSENT')||(row.mode==='LEGACY'&&row.journalState!=='ABSENT')||(row.assignmentEnabled&&(row.mode!=='APP'||row.journalState!=='ABSENT')))throw new Error('Numbering control unavailable.');
  return row;
}
export function canAssign(control,journal,row,number){
  return Boolean(control?.assignmentEnabled===true&&control.mode==='APP'&&control.journalState==='ABSENT'&&journal?.state==='ABSENT'&&sqlReviewClear(row)&&typeof number==='string'&&number.length>0&&row.proposedNumber===number&&row.numberConflicts===0&&row.foundationMatches===0&&row.setupId?.toLowerCase()===PILOT);
}
export function validatePending(body){
  if(!body||Object.keys(body).length!==4||body.setupId!==PILOT||typeof body.operationId!=='string'||!uuid.test(body.operationId)||body.operationId==='00000000-0000-0000-0000-000000000000'||typeof body.jobNumber!=='string'||!body.jobNumber.length||body.jobNumber.length>50||body.jobNumber.trim()!==body.jobNumber||/[\x00-\x1f\x7f]/.test(body.jobNumber)||['11111','0002147005027'].includes(body.jobNumber)||!Number.isSafeInteger(body.expectedRevision)||body.expectedRevision<1)throw new Error('Numbering request identity unavailable.');
  return body;
}
export function commandBody(row,number,existing,newId){
  const body={setupId:PILOT,expectedRevision:row.draftRevision,jobNumber:number,operationId:existing?.operationId??newId};
  validatePending(body);
  if(existing){validatePending(existing);if(existing.jobNumber!==body.jobNumber||existing.expectedRevision!==body.expectedRevision||existing.setupId!==body.setupId)throw new Error('An earlier numbering request needs review. Do not assign another number.');}
  return body;
}
export function receiptMatches(status,body){
  return Boolean(status?.state!=='ABSENT'&&status?.setupId?.toLowerCase()===body.setupId&&status.operationId?.toLowerCase()===body.operationId.toLowerCase()&&status.jobNumber===body.jobNumber&&status.draftRevision===body.expectedRevision);
}
