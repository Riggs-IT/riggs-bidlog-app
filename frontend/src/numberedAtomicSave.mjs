// One committed SQL receipt for both owned lanes. Never infer activation from values.
import {validateAuthority,CORE_KEYS} from './numberedCoreAuthority.mjs';
import {validateSupplementalAuthority,SUPPLEMENTAL_KEYS,acceptNumberedSupplemental} from './numberedSupplementalAuthority.mjs';
import {acceptNumberedCore} from './numberedCore.mjs';
const require=(ok)=>{if(!ok)throw Error('Atomic SQL save receipt could not be confirmed.');};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const outbox=(v)=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
export const bothOwned=d=>d?.coreAuthority?.mode==='SQL'&&d?.supplementalAuthority?.mode==='SQL';
export const atomicEnabled=d=>bothOwned(d)&&d.atomicSaveEnabled===true;
export const SCALAR_CORE=new Set('jobName jobType streetAddress cityStateZip retention anticipatedStartDate estimatedDurationMonths operationalContractAmount plannedStartDate plannedEndDate scheduleNotes'.split(' '));
export const SCALAR_SUP=new Set('bond closeoutEmail1 closeoutEmail2 closeoutName1 closeoutName2 comments contractFlag detailingComments leed ndaRequired ownerCityStateZip ownerEmail ownerName ownerStreetAddress parcel patchingAmount patchingSupplier primaryAggregateAmount primaryAggregateSupplier primaryConcreteAmount primaryConcreteSupplier primaryMixDesigns rebarAmount rebarSupplier scope secondaryAggregateAmount secondaryAggregateSupplier secondaryConcreteAmount secondaryConcreteSupplier secondaryMixDesigns siteworkAmount siteworkSupplier'.split(' '));
export const scalarCommand=(c,s)=>Object.keys(c??{}).every(k=>SCALAR_CORE.has(k))&&Object.keys(s??{}).every(k=>SCALAR_SUP.has(k));
export const continuationEnabled=d=>atomicEnabled(d)&&d.atomicContinuationEnabled===true;
const scalarField=f=>SCALAR_CORE.has(f.key)||SCALAR_SUP.has(f.key);
export function atomicCommand(detail,plan,operationId){
  require(atomicEnabled(detail)&&detail.writeEnabled===true&&!plan.duration);
  const core=validateAuthority(detail.coreAuthority),supplemental=validateSupplementalAuthority(detail.supplementalAuthority);
  const coreChanges=plan.core?.changes??null,supplementalChanges=Object.keys(plan.provider).length?plan.provider:null;
  require((coreChanges||supplementalChanges)&&(!coreChanges||Object.keys(coreChanges).every(k=>CORE_KEYS.has(k)))&&(!supplementalChanges||Object.keys(supplementalChanges).every(k=>SUPPLEMENTAL_KEYS.has(k))));
  if(detail.holdReason==='SYNC_PENDING')require(continuationEnabled(detail)&&scalarCommand(coreChanges,supplementalChanges));
  if(detail.entryVersion===null)require(detail.providerDetails==='NOT_LOADED'&&scalarCommand(coreChanges,supplementalChanges));
  return {action:'atomic_save',operationId,expectedEntryId:detail.cognitoEntryId,expectedJobNumber:detail.jobNumber,expectedVersion:detail.entryVersion,
    expectedCoreRevision:core.revision,expectedSupplementalRevision:supplemental.revision,coreChanges,supplementalChanges};
}
function freeze(detail,holdReason){return {...detail,holdReason,writeEnabled:false,fields:detail.fields.map(f=>({...f,editable:false}))};}
export function acceptAtomicReceipt(detail,command,r){
  require(r?.jobListId===detail.jobListId&&r.jobNumber===command.expectedJobNumber&&r.cognitoEntryId===command.expectedEntryId&&r.operationId===command.operationId&&
    typeof r.replayed==='boolean'&&r.requiresRefresh===r.replayed&&command.expectedCoreRevision===detail.coreAuthority.revision&&command.expectedSupplementalRevision===detail.supplementalAuthority.revision);
  const core=validateAuthority(r.coreAuthority),sup=validateSupplementalAuthority(r.supplementalAuthority);
  const c=r.coreChangedFields,s=r.supplementalChangedFields;
  for(const [list,delta] of [[c,command.coreChanges??{}],[s,command.supplementalChanges??{}]])require(Array.isArray(list)&&new Set(list).size===list.length&&list.every(k=>typeof k==='string'&&Object.hasOwn(delta,k)));
  const coreQueued=c.some(k=>!['plannedStartDate','plannedEndDate','scheduleNotes'].includes(k)),queued=coreQueued||s.length>0,changed=c.length+s.length>0;
  const sharepointQueued=coreQueued||s.some(k=>'bond comments scope ownerName ownerStreetAddress ownerCityStateZip ownerEmail gcPmOffice gcPmMobile gcPmEmail'.split(' ').includes(k));
  require(r.result===(changed?'SQL_SAVED':'SQL_NO_CHANGE')&&(queued?outbox(r.cognitoOutboxId):r.cognitoOutboxId===null)&&(sharepointQueued?outbox(r.sharePointOutboxId):r.sharePointOutboxId===null)&&(!queued||r.cognitoOutboxId!==r.sharePointOutboxId));
  // Validate both requested deltas and every unchanged authoritative value
  // using the established narrow receipt validators; no fabricated provider version.
  let next=acceptNumberedCore(detail,{...command,changes:command.coreChanges??{}},{...r,status:'ok',action:c.length?'core_updated':'core_no_change',coreAuthority:core,changedFields:c,queuedSync:coreQueued?['COGNITO','SHAREPOINT']:[]});
  next=acceptNumberedSupplemental(next,command.supplementalChanges??{},{...r,result:s.length?'SQL_SAVED':'SQL_NO_CHANGE',supplementalAuthority:sup,changedFields:s,queuedSync:s.length?['COGNITO']:[]});
  // Replayed receipts describe the original acceptance, not necessarily today's values.
  if(r.replayed)return freeze(detail,'REFRESH_REQUIRED');
  if(!changed)return next;
  if(continuationEnabled(detail)&&detail.writeEnabled&&scalarCommand(command.coreChanges,command.supplementalChanges)){
    // A confirmed receipt proves this editor's accepted revisions, not a new
    // provider version or permission grant. Keep only originally editable
    // scalar fields enabled while a delivery is pending. SQL rechecks every
    // subsequent command and may hold for a newly discovered lane conflict.
    const pending=queued||detail.holdReason==='SYNC_PENDING';
    const fields=next.fields.map(f=>({...f,editable:!!detail.fields.find(old=>old.key===f.key)?.editable&&(!pending||scalarField(f))}));
    return {...next,writeEnabled:fields.some(f=>f.editable),holdReason:pending?'SYNC_PENDING':null,fields};
  }
  return freeze(next,queued?'SYNC_PENDING':'REFRESH_REQUIRED');
}
export function validateAtomicStatus(detail,status){
  require(status?.jobListId===detail.jobListId&&status.jobNumber===detail.jobNumber&&status.cognitoEntryId===detail.cognitoEntryId&&
    typeof status.coreRevision==='string'&&/^[0-9a-f]{64}$/i.test(status.coreRevision)&&typeof status.supplementalRevision==='string'&&/^[0-9a-f]{16}$/i.test(status.supplementalRevision)&&['syncPending','saveBlocked','canEdit'].every(k=>typeof status[k]==='boolean'));
  return status.saveBlocked?'REVIEW':!status.canEdit?'READ_ONLY':status.syncPending?'PENDING':'READY';
}
export function validateAtomicRefresh(previous,next){
  require(bothOwned(next)&&previous.jobListId===next.jobListId&&previous.jobNumber===next.jobNumber&&previous.cognitoEntryId===next.cognitoEntryId&&(!previous.atomicActorEid||previous.atomicActorEid===next.atomicActorEid));
  return next;
}

// An automatic enrichment is not a new save baseline. Keep both accepted
// business revisions and every authoritative value unchanged, even when the
// user has started typing during the request. Ordinary saves keep their CAS.
export function needsAutomaticProjectDetail(detail,{loading=false,busy=false,review=false,receiptPending=false,enabled=true}={}){
  return atomicEnabled(detail)&&detail.providerDetails==='NOT_LOADED'&&!loading&&!busy&&!review&&!receiptPending&&
    detail.holdReason!=='OPERATION_REVIEW'&&!(enabled&&['SYNC_PENDING','REFRESH_REQUIRED'].includes(detail.holdReason));
}
export function acceptAutomaticProjectDetail(previous,next,draftKeys=previous.fields.filter(f=>f.editable).map(f=>f.key)){
  validateAtomicRefresh(previous,next);
  require(atomicEnabled(next)&&previous.atomicActorEid===next.atomicActorEid);
  for(const lane of ['coreAuthority','supplementalAuthority']){
    const old=previous[lane],current=next[lane];
    require(old.revision.toUpperCase()===current.revision.toUpperCase()&&Object.keys(old.values).every(k=>same(old.values[k],current.values[k])));
  }
  // Never silently discard a draft because the fresh detail narrowed rights,
  // closed a lane, or removed an editable field. Require an explicit review.
  require((!previous.writeEnabled||next.writeEnabled)&&draftKeys.every(key=>next.fields.some(n=>n.key===key&&n.editable)));
  if(next.providerDetails==='NOT_LOADED')return null; // provider unavailable; no retry loop
  require(next.providerDetails==='LOADED'&&Number.isSafeInteger(next.entryVersion)&&next.entryVersion>0);
  return next;
}
