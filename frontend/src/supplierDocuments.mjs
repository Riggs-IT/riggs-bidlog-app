// Pending project supplier originals. No provider file IDs, paths or upload retries.
import {validId,requestSetup,createSetupOperationId} from './projectSetupAuthoring.mjs';
export const MAX_SUPPLIER_PDF=20*1024*1024;
export const SUPPLIER_CATEGORIES=new Set(['primaryConcreteFiles','secondaryConcreteFiles','primaryAggregateFiles','secondaryAggregateFiles','rebarFiles','siteworkFiles','patchingFiles']);
export function supplierName(name){
  if(typeof name!=='string'||[...name].length<5||[...name].length>180||!name.toLowerCase().endsWith('.pdf')||name.trim()!==name||name.includes('..')||/[\/\\:*?"<>|\u0000-\u001f\u007f]/u.test(name))throw Error('Choose a valid PDF filename.');
  return name;
}
export function documentPath(setupId){
  if(Number.isSafeInteger(setupId)){
    if(setupId<1||setupId>2147483647||[24,2147005027].includes(setupId))throw Error('Invalid project identity.');
    return `/api/project-setups/jis/numbered/${setupId}/supplier-documents`;
  }
  if(!validId(setupId)||setupId.toLowerCase()==='b83c8aa6-558b-545e-8bf8-7779236745f8')throw Error('Invalid project identity.');
  return `/api/project-setups/jis/${setupId}/supplier-documents`;
}
export function validateDocument(row){
  if(!row||typeof row!=='object'||Object.keys(row).sort().join(',')!=='category,downloadAvailable,legacyProjection,name,operationId,size,state'||!validId(row.operationId)||!SUPPLIER_CATEGORIES.has(row.category)||!Number.isSafeInteger(row.size)||row.size<1||row.size>MAX_SUPPLIER_PDF||!['ARMED','OBSERVED','REVIEW','VERIFIED'].includes(row.state)||row.downloadAvailable!==(row.state==='VERIFIED')||row.legacyProjection!=='NOT_CERTIFIED')throw Error('Invalid document receipt.');
  supplierName(row.name);return row;
}
export function validateDocuments(body,setupId){
  if((Number.isSafeInteger(setupId)?body?.jobListId:body?.setupId)!==setupId||!Array.isArray(body.documents)||body.documents.length>1000)throw Error('Invalid document scope.');
  const rows=body.documents.map(validateDocument);if(new Set(rows.map(r=>r.operationId)).size!==rows.length)throw Error('Duplicate document receipt.');return rows;
}
export async function listDocuments(setupId,{signal,request=requestSetup}={}){
  return validateDocuments(await request(documentPath(setupId),{signal}),setupId);
}
function filenameHeader(name){return btoa(String.fromCharCode(...new TextEncoder().encode(supplierName(name)))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');}
export function acceptedFilename(requested,actual){
  supplierName(requested);supplierName(actual);
  if(requested===actual)return true;
  const stem=[...requested.slice(0,-4)].slice(0,173).join('');
  return Array.from({length:99},(_,i)=>`${stem}_${String(i+1).padStart(2,'0')}${requested.slice(-4)}`).includes(actual);
}
export async function cancelDocument(setupId,op,{request=requestSetup}={}){
  if(!validId(op))throw Error('Invalid upload identity.');
  const r=await request(`${documentPath(setupId)}/${op}/cancel`,{method:'POST',body:{}});
  if((Number.isSafeInteger(setupId)?r.jobListId:r.setupId)!==setupId||r.operationId!==op||!['CANCELLED','TOO_LATE'].includes(r.result))throw Error('Invalid cancellation receipt.');
  return r.result;
}
export async function uploadDocument(setupId,category,file,{op=createSetupOperationId(),fetcher=fetch,signal}={}){
  if(!SUPPLIER_CATEGORIES.has(category)||!validId(op)||!file||!Number.isSafeInteger(file.size)||file.size<1||file.size>MAX_SUPPLIER_PDF)throw Error('Choose a PDF up to 20 MiB.');
  const name=supplierName(file.name);
  const r=await fetcher(`${documentPath(setupId)}/${category}/${op}`,{method:'POST',body:file,credentials:'same-origin',cache:'no-store',redirect:'error',...(signal?{signal}:{}),headers:{'Accept':'application/json','Content-Type':'application/pdf','X-Riggs-Setup-Write':'1','X-Riggs-Document-Name':filenameHeader(name)}});
  if(!r.ok)throw Error('Upload outcome not verified. Do not resend an uncertain upload.');
  const body=await r.json();const row=validateDocument(body?.document);
  if((Number.isSafeInteger(setupId)?body.jobListId:body.setupId)!==setupId||row.operationId!==op||row.category!==category||!acceptedFilename(name,row.name)||row.size!==file.size)throw Error('Upload receipt mismatch. Do not resend.');
  return row;
}
export function downloadPath(setupId,row){
  validateDocument(row);if(!row.downloadAvailable)throw Error('Document is not verified.');
  return `${documentPath(setupId)}/${row.operationId}/download`;
}

// Display-only reasons. Do not relax a durable receipt fence or claim sync
// from equal names/sizes. Unrepresented legacy metadata must remain visible
// as a warning until the operator verifies the actual compatibility receipt.
export function supplierUploadBlock({available,canUpload,loading,active,rows,attempt}){
  if(!available||!canUpload)return 'Project uploads are restricted.';
  if(loading)return 'Loading documents…';
  if(active)return 'Another PDF is uploading.';
  if(!rows)return 'Document list unavailable.';
  if(attempt||rows.some(r=>r.state==='REVIEW'))return 'An earlier upload requires review. No file will be resent.';
  if(rows.some(r=>r.state!=='VERIFIED'))return 'An earlier upload is still being verified.';
  return null;
}
export function hasUnlistedAttachments(legacy,rows){
  if(!Array.isArray(legacy)||legacy.length===0)return false;
  const available=rows.filter(r=>r.state==='VERIFIED').slice();
  return legacy.some(a=>{
    const index=available.findIndex(r=>r.name===a?.name&&r.size===a?.size);
    if(index<0)return true;
    available.splice(index,1);return false;
  });
}
