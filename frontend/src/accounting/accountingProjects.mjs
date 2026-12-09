// Accounting follow-up is a task, not a payment or contract amount.
import {validateNumberingStatus,numberingStateLabel} from './projectNumberingStatus.mjs';
export const PENDING_KEY='numbering-5027';
export function projectKey(row) {return row.pending?PENDING_KEY:`job-${row.jobListId}`;}
export function numberedRows(payload) {
  if(!Array.isArray(payload?.items)||payload.items.length>2000)throw new Error('Unexpected project list.');
  const seen=new Set();
  return payload.items.map(row=>{
    if(!row||!Number.isSafeInteger(row.jobListId)||row.jobListId<=0||row.jobListId===24||typeof row.jobNumber!=='string'||!row.jobNumber.trim()||row.jobNumber==='11111'||seen.has(row.jobListId)||!Number.isSafeInteger(row.reviewRevision)||row.reviewRevision<0||typeof row.followUpDue!=='boolean'||typeof row.reviewIdentityChanged!=='boolean'||![null,true,false].includes(row.completed)||![null,'FOLLOW_UP','REVIEWED'].includes(row.reviewState))throw new Error('Unexpected project list.');
    seen.add(row.jobListId);return row;
  });
}
export function pendingProject(review,status) {
  const journal=validateNumberingStatus(status);
  if(!review||!Array.isArray(review.items)||review.items.length>1||review.assignmentEnabled!==false||review.providerVerifiedNow!==false)throw new Error('Unexpected numbering review.');
  const row=review.items[0];
  if(row&&(typeof row.setupId!=='string'||row.setupId.toLowerCase()!==journal.setupId.toLowerCase()||row.originalBidLogId!==5027||row.cognitoEntryId!==1202||typeof row.setupNameAtCreation!=='string'))throw new Error('Unexpected numbering project.');
  if(journal.state==='PROMOTED')return null;
  if(journal.state==='ABSENT'&&!row)return null;
  return {pending:true,jobNumber:journal.jobNumber,jobName:row?.setupNameAtCreation??'Project numbering in progress',statusLabel:numberingStateLabel(journal.state),completed:null,gc:null,pm:null};
}
export function attentionItems(rows) {
  return rows.filter(row=>row.pending||row.followUpDue||row.reviewIdentityChanged).map(row=>({key:projectKey(row),jobNumber:row.jobNumber,jobName:row.jobName,reason:row.pending?row.statusLabel:row.reviewIdentityChanged?'Review project identity change':'Retention follow-up due'}));
}
// Pending numbering stays on top, even when a number has been reserved.
// Sort numbered projects naturally without changing their string identities.
const jobNumberOrder=new Intl.Collator('en',{numeric:true,sensitivity:'base'});
function compareProjectOrder(a,b) {
  if(!!a.pending!==!!b.pending)return a.pending?-1:1;
  if(a.pending)return 0;
  const an=/^\d+$/.test(a.jobNumber),bn=/^\d+$/.test(b.jobNumber);
  if(an!==bn)return an?-1:1;
  return jobNumberOrder.compare(b.jobNumber,a.jobNumber)||b.jobListId-a.jobListId;
}
export function filteredProjects(rows, tab, search) {
  const q=search.trim().toLowerCase();
  return rows.filter(r=>{
    const match=tab==='all'||(tab==='current'&&(r.pending||r.completed!==true))||(tab==='numbering'&&r.pending)||(tab==='active'&&!r.pending&&r.completed===false)||(tab==='completed'&&!r.pending&&r.completed===true)||(tab==='retention'&&!r.pending&&(r.reviewState!=null||r.completed===true||r.reviewIdentityChanged));
    return match&&(!q||[r.jobNumber,r.jobName,r.gc,r.pm,r.apm,r.pe,r.purpose,r.jobType,r.surveyor,r.superintendent,r.foreman,r.streetAddress,r.cityStateZip].some(x=>String(x??'').toLowerCase().includes(q)));
  }).sort(compareProjectOrder);
}
export function reviewLabel(row) {
  if(row.pending)return '—';
  if(row.reviewIdentityChanged)return 'Identity needs review';
  return row.reviewState==='FOLLOW_UP'?(row.followUpDue?'Follow-up due':'Follow-up scheduled'):row.reviewState==='REVIEWED'?'Reviewed':'Not tracked';
}

// Presentation only. Retain the actual project and review state labels.
export function projectStatus(row) {
  if(row.pending)return {label:row.statusLabel,tone:'pending'};
  if(row.completed===true)return {label:'Completed',tone:'completed'};
  if(row.completed===false)return {label:'Active',tone:'success'};
  return {label:'Status unknown',tone:'neutral'};
}
export function reviewStatus(row) {
  const label=reviewLabel(row);
  const tone=row.reviewIdentityChanged||row.followUpDue?'warning':row.reviewState==='REVIEWED'?'success':'neutral';
  return {label,tone};
}

// Accounting facets only use fields returned by its own authorized directory.
const FACETS=['pm','pe','jobType','purpose','superintendent','gc'];
export function projectFacetRows(rows,search,facets={}){
  return filteredProjects(rows,'all',search).filter(row=>FACETS.every(key=>!facets[key]||String(row[key]??'').trim()===facets[key]));
}
export function projectFacetOptions(rows,key){
  if(!FACETS.includes(key))return [];
  return [...new Set(rows.map(row=>String(row[key]??'').trim()).filter(Boolean))].sort(jobNumberOrder.compare);
}
export function projectCounts(rows){
  return Object.fromEntries(['current','all','active','completed','numbering'].map(key=>[key,filteredProjects(rows,key,'').length]));
}
