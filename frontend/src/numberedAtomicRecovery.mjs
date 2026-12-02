// Read-only recovery marker. No project business values or tokens persisted.
// Python hashes canonical JSON using UTF-16LE. UI deltas are already normalized
// by buildNumberedChanges; server still normalizes and verifies independently.
const positive=v=>Number.isSafeInteger(v)&&v>0&&v<=2147483647;
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)&&v!=='00000000-0000-0000-0000-000000000000';
const hex64=v=>typeof v==='string'&&/^[a-f0-9]{64}$/i.test(v);
function canonical(v){
  if(Array.isArray(v))return '['+v.map(canonical).join(',')+']';
  if(v!==null&&typeof v==='object')return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k])).join(',')+'}';
  if(v===null||typeof v==='string'||typeof v==='boolean'||Number.isSafeInteger(v))return JSON.stringify(v);
  throw Error('Invalid receipt digest input.');
}
export function recoveryKey(detail){
  if(!positive(detail?.jobListId)||detail.jobListId===24||!positive(detail.atomicActorEid))throw Error('Invalid receipt recovery context.');
  return `riggs:jis:pending:v1:${detail.atomicActorEid}:${detail.jobListId}`;
}
export function validateRecoveryMarker(detail,marker){
  if(!marker||Object.keys(marker).sort().join(',')!=='expectedEntryId,expectedJobNumber,operationId,requestHash'||!uuid(marker.operationId)||!hex64(marker.requestHash)||marker.expectedEntryId!==detail.cognitoEntryId||marker.expectedJobNumber!==detail.jobNumber)throw Error('Invalid pending receipt identity.');
  return marker;
}
export async function createRecoveryMarker(detail,command,subtle=globalThis.crypto?.subtle){
  recoveryKey(detail);
  if(!subtle||command.action!=='atomic_save'||!uuid(command.operationId)||command.expectedEntryId!==detail.cognitoEntryId||command.expectedJobNumber!==detail.jobNumber)throw Error('Receipt recovery is unavailable.');
  const data={schemaVersion:1,action:command.action,jobListId:detail.jobListId,actorEid:detail.atomicActorEid,
    operationId:command.operationId.toLowerCase(),expectedEntryId:command.expectedEntryId,expectedJobNumber:command.expectedJobNumber,
    expectedVersion:command.expectedVersion,expectedCoreRevision:command.expectedCoreRevision.toUpperCase(),expectedSupplementalRevision:command.expectedSupplementalRevision.toUpperCase(),
    coreChanges:command.coreChanges,supplementalChanges:command.supplementalChanges};
  const json=canonical(data),bytes=new Uint8Array(json.length*2);
  for(let i=0;i<json.length;i++){const c=json.charCodeAt(i);bytes[i*2]=c&255;bytes[i*2+1]=c>>>8;}
  const requestHash=Array.from(new Uint8Array(await subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('').toUpperCase();
  return validateRecoveryMarker(detail,{operationId:data.operationId,expectedEntryId:data.expectedEntryId,expectedJobNumber:data.expectedJobNumber,requestHash});
}
export function readRecoveryMarker(detail,storage=globalThis.sessionStorage){
  const raw=storage.getItem(recoveryKey(detail));
  return raw===null?null:validateRecoveryMarker(detail,JSON.parse(raw));
}
export function persistRecoveryMarker(detail,marker,storage=globalThis.sessionStorage){
  validateRecoveryMarker(detail,marker);
  const key=recoveryKey(detail);
  if(storage.getItem(key)!==null)throw Error('An earlier operation still requires receipt recovery.');
  storage.setItem(key,JSON.stringify(marker));
  if(storage.getItem(key)!==JSON.stringify(marker))throw Error('Receipt recovery storage unavailable.');
}
export function clearRecoveryMarker(detail,marker,storage=globalThis.sessionStorage){
  const current=readRecoveryMarker(detail,storage);
  if(current&&current.operationId===marker.operationId&&current.requestHash===marker.requestHash)storage.removeItem(recoveryKey(detail));
}
export function validateRecoveryStatus(detail,marker,result){
  validateRecoveryMarker(detail,marker);
  if(!result||!['RECEIPT_COMMITTED','RECEIPT_NOT_FOUND'].includes(result.result)||result.jobListId!==detail.jobListId||result.cognitoEntryId!==marker.expectedEntryId||result.jobNumber!==marker.expectedJobNumber||result.operationId!==marker.operationId||result.requestHash!==marker.requestHash.toUpperCase())throw Error('Receipt recovery response mismatch.');
  return result.result==='RECEIPT_COMMITTED';
}

// Only exact rejection codes from the authenticated atomic route/BFF qualify.
// Unknown HTTP responses, transport failures, malformed receipts and every 5xx
// remain ambiguous. This classifier is for the initial POST, never recovery.
export function atomicRejection(error){
  const code=error?.code,status=error?.status;
  if(status===409&&code==='project_setup_conflict')return {review:true,message:'Save rejected: project information changed. Review and reload current values before saving again.'};
  if(status===422&&['project_setup_invalid_request','project_setup_invalid_identity'].includes(code))return {review:false,message:'Save rejected: check the entered values or selected identities. Your draft has been retained.'};
  if(status===403&&['project_setup_forbidden','project_setup_write_origin_required'].includes(code))return {review:true,message:'Save rejected: editing is not authorized. Reload after checking access.'};
  if(status===404&&code==='project_setup_not_found')return {review:true,message:'Save rejected: the project is no longer available. Reload project information.'};
  if(status===401&&code==='missing_authenticated_user')return {review:true,message:'Save rejected: authentication is required. Sign in again and reload.'};
  return null;
}
