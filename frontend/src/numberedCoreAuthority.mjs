// Pure numbered SQL authority metadata; no provider dependencies.
export const CORE_KEYS=new Set(['jobName','jobType','purpose','streetAddress','cityStateZip','retention','anticipatedStartDate','pmITUserId','apmITUserId','peITUserId','gcPmName','estimatedDurationMonths','surveyorITUserId','operationalContractAmount','gcLookupId','plannedStartDate','plannedEndDate','scheduleNotes']);
const INTEGER=new Set(['pmITUserId','apmITUserId','peITUserId','surveyorITUserId','estimatedDurationMonths']);
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const revision=v=>typeof v==='string'&&/^[a-f0-9]{64}$/i.test(v);
const same=(a,b)=>a===b;
const positive=v=>Number.isSafeInteger(v)&&v>0&&v<=2147483647;
export function validateAuthority(a){
  if(!record(a)||a.mode!=='SQL'||!revision(a.revision)||!record(a.values)||Object.keys(a.values).length!==CORE_KEYS.size)throw Error('Invalid SQL project authority.');
  for(const k of CORE_KEYS){const v=a.values[k];if(!Object.hasOwn(a.values,k)||v!==null&&(INTEGER.has(k)?(k==='estimatedDurationMonths'?!(Number.isInteger(v)&&v>=-32768&&v<=32767):!positive(v)):typeof v!=='string')||k==='gcLookupId'&&v!==null&&!/^140-[1-9][0-9]*$/.test(v))throw Error('Invalid SQL project value.');}
  return a;
}
export function validateCoreDetail(detail){
  if(!Object.hasOwn(detail,'coreAuthority'))return detail;
  const a=validateAuthority(detail.coreAuthority);
  if(Object.hasOwn(detail,'durationAuthority')||detail.jobName!==a.values.jobName)throw Error('Conflicting project authority.');
  for(const k of CORE_KEYS){const fields=detail.fields.filter(f=>f.key===k);if(fields.length!==1||!same((fields[0].kind==='lookup'?fields[0].selectionId??null:fields[0].value),a.values[k]))throw Error('Incomplete SQL project detail.');}
  return detail;
}
export const usesCoreDelta=detail=>detail?.coreAuthority?.mode==='SQL';
