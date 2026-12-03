import {notifyWriteAuthFailure} from './writeAuthRecovery.mjs';
// AP4F: SQL draft-only workflow. No Cognito, bid-write, numbering or staffing calls.
export const EDITABLE_ROOTS = new Set([
  'jobName','numberOfBuildings','jobType','purpose','streetAddress','city','state',
  'postalCode','contractAmount','retentionPercent','anticipatedStartDate',
  'estimatedDurationMonths','gcContactInfo','projectOwnerInfo','bond','parcel',
  'scope','leed','ndaRequired','keywords','comments','buildingNames',
  'gcLookupId','pmITUserId','peITUserId','apmITUserId','superintendentEid',
  'foremanEids','additionalMemberITUserIds','surveyorITUserId',
  'architectLookupId','structuralEngineerLookupId',
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function validId(value) {return typeof value === 'string' && UUID.test(value) && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(value);}

// crypto.randomUUID() is unavailable on ordinary LAN HTTP origins in some browsers.
// getRandomValues() remains available there and is cryptographically secure.
// Never use Math.random() for a mutation/idempotency operation ID.
export function createSetupOperationId(cryptoApi = globalThis.crypto) {
  if (typeof cryptoApi?.randomUUID === 'function') return cryptoApi.randomUUID();
  if (typeof cryptoApi?.getRandomValues !== 'function') {
    const error = new Error('Secure browser randomness is unavailable.');
    error.code = 'project_setup_random_unavailable';
    throw error;
  }
  const bytes = new Uint8Array(16);
  cryptoApi.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // UUID v4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
export function mayEditActiveProject(user) {
  return Number.isSafeInteger(user?.eid) && user.eid > 0
    && ['ADMIN','OPERATIONS','MANAGEMENT_ADMIN'].includes(String(user?.appRole || '').trim().toUpperCase());
}
export function mayInspectSetup(user) {
  return user?.canReviewProjectSetup === true
    && ['ADMIN','MANAGEMENT_ADMIN'].includes(String(user?.appRole || '').trim().toUpperCase());
}
export function mayAuthor(user) {
  return mayInspectSetup(user) && user?.canEditProjectSetup === true
    && String(user?.appRole || '').trim().toUpperCase() === 'ADMIN';
}
export function awardCompleted(result) {
  return result?.action === 'Awarded' && result?.finalStatus === 'Awarded'
    && result?.transitionApplied === true && result?.cloneCreationComplete === true
    && Number.isInteger(result.expectedCloneCount) && result.expectedCloneCount >= 0
    && result.createdCloneCount === result.expectedCloneCount
    && Number.isInteger(result.sharePointItemId) && result.sharePointItemId > 0;
}
export function validateDraft(result) {
  const d = result?.setup;
  if (result?.persistence !== 'SQL_DRAFT_ONLY' || result?.externalState !== 'NOT_CONNECTED'
    || !d || !validId(d.setupId) || !validId(d.childId)
    || !Number.isInteger(d.originalBidLogId) || d.originalBidLogId <= 0
    || !Number.isInteger(d.revision) || d.revision <= 0
    || ['jobNumber','cognitoEntryId','jobListId'].some(k => d[k] !== null)
    || !d.values || Array.isArray(d.values) || !d.originatingBid
    || d.originatingBid.originalBidLogId !== d.originalBidLogId) throw new Error('Invalid draft response.');
  return d;
}
export function setupError(error) {
  const code = error?.code;
  if (error?.status === 401) return 'Your session expired. Sign in again; the last saved draft is retained.';
  if (error?.status === 403) return 'Draft editing currently requires an authorized Bid Log administrator.';
  if (code === 'project_setup_random_unavailable') return 'This browser cannot generate a secure draft operation ID. Use an updated browser or HTTPS.';
  if (code === 'project_setup_writes_disabled') return 'Project setup editing is not enabled yet. The bid award is not undone.';
  if (code === 'project_setup_reads_disabled') return 'Project setup reads are disabled. This is not an empty draft.';
  if (code === 'project_setup_award_sync_pending') return 'The awarded bid has not finished its SQL handoff yet. Retry setup only; do not award the bid again.';
  if (code === 'project_setup_award_version_changed') return 'The bid changed while setup was opening. Retry setup to load its current starting values.';
  if (code === 'project_setup_child_selection_required') return 'An existing child or job needs to be selected. Reload setup; do not create another child automatically.';
  if (error?.status === 409) return 'This draft or source changed. Your entries remain here. Reload the saved draft before making a new edit.';
  if (code === 'project_setup_invalid_identity') return 'One or more selected identities no longer match the verified directory. Refresh the directory and review the selection.';
  if (error?.status === 422) return 'Check the entered values and building count. The draft was not accepted.';
  return 'The result could not be verified. Retry setup, or retry the exact save; do not repeat the award.';
}
export async function requestSetup(path, {method='GET', body, signal, fetcher=fetch}={}) {
  const headers = {'Accept':'application/json'};
  if (method === 'GET') headers['X-Riggs-Passive-Read'] = '1';
  else {headers['Content-Type']='application/json';headers['X-Riggs-Setup-Write']='1';}
  const response = await fetcher(path, {method,headers,credentials:'same-origin',cache:'no-store',
    ...(body ? {body:JSON.stringify(body)} : {}), ...(signal ? {signal} : {})});
  let value;
  try {value = await response.json();} catch {value = null;}
  if (!response.ok) {
    notifyWriteAuthFailure(response.status, value?.detail, method);
    const error = new Error('Setup request failed.');
    error.status = response.status;
    error.code = typeof value?.detail === 'string' ? value.detail : 'project_setup_invalid_response';
    throw error;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid setup response.');
  return value;
}
export async function openSetup(intent, {operationId,signal,request=requestSetup}={}) {
  if (validId(intent?.setupId)) {
    const response = await request(`/api/project-setups/drafts/${intent.setupId}`, {signal});
    const setup = validateDraft(response);
    if (setup.setupId !== intent.setupId) throw new Error('Invalid setup identity.');
    return {setup};
  }
  const bidId = intent?.originalBidLogId;
  if (!Number.isInteger(bidId) || bidId < 1 || !validId(operationId)) throw new Error('Invalid bid identity.');
  const path = `/api/project-setups/authoring/awards/${bidId}`;
  const context = await request(path,{signal});
  if (context.persistence !== 'SQL_DRAFT_ONLY' || context.originalBidLogId !== bidId
    || context.externalState !== 'NOT_CONNECTED'
    || !Array.isArray(context.choices) || context.choices.length > 50) throw new Error('Invalid source context.');
  if (context.choices.some(c=>!validId(c.setupId)||!validId(c.childId))) throw new Error('Invalid child identity.');
  if (context.mode === 'RESUME' && context.choices.length === 1) {
    return openSetup({setupId:context.choices[0].setupId},{signal,request});
  }
  if (context.mode === 'CHOOSE_CHILD' || context.mode === 'EXISTING_JOB_REVIEW') return {context};
  if (context.mode !== 'CREATE_INITIAL' || !/^[0-9a-f]{64}$/.test(context.sourceVersion)) throw new Error('Invalid source version.');
  const response = await request(`${path}/start`,{method:'POST',signal,
    body:{expectedSourceVersion:context.sourceVersion,operationId}});
  const setup = validateDraft(response);
  if (setup.originalBidLogId !== bidId || response.externalWrites !== 0) throw new Error('Invalid saved setup.');
  return {setup,reference:context};
}
// Reject GC reassignment if a draft already contains project-specific GC history.
// Historic company overrides remain readable even though new edits are disabled.
export function gcContactContextHasData(contactInfo) {
  if (!contactInfo || typeof contactInfo !== 'object') return false;
  if (Array.isArray(contactInfo.teamMembers) && contactInfo.teamMembers.length) return true;
  for (const key of ['streetAddress','cityStateZip','generalEmail']) {
    if (contactInfo[key] !== undefined && contactInfo[key] !== null) return true;
  }
  for (const role of ['pm','superintendent']) {
    for (const key of ['name','office','mobile','email']) {
      if (contactInfo[role]?.[key] !== undefined && contactInfo[role]?.[key] !== null) return true;
    }
  }
  return false;
}

export function readPath(object,path) {return path.split('.').reduce((o,k)=>o?.[k],object);}
export function setPath(object,path,value) {
  const keys = path.split('.');
  if (keys.some(k=>['__proto__','prototype','constructor'].includes(k))) throw new Error('Invalid field.');
  const result = structuredClone(object);
  let node = result;
  for (const key of keys.slice(0,-1)) node = node[key] ||= {};
  node[keys.at(-1)] = value;
  return result;
}
const ID_FIELDS = new Set(['pmITUserId','peITUserId','apmITUserId','superintendentEid','surveyorITUserId']);
const ARRAY_ID_FIELDS = new Set(['foremanEids','additionalMemberITUserIds']);
export function validateIdentityDirectory(value) {
  if (value?.source!=='RIGGSDATAHUB_VERIFIED_REFERENCES' || value.persistence!=='SQL_DRAFT_ONLY'
    || value.externalState!=='NOT_CONNECTED'
    || JSON.stringify(value.unavailable)!==JSON.stringify(['architectLookupId','structuralEngineerLookupId']))
    throw new Error('Invalid setup identity directory.');
  for (const group of ['gcs','itUsers','employees']) {
    const records=value[group];
    if (!Array.isArray(records)||records.length>10000) throw new Error('Invalid identity directory group.');
    const ids=new Set();
    for (const record of records) {
      const id=record?.id;
      const valid=group==='gcs' ? (typeof id==='string' && /^140-[1-9][0-9]*$/.test(id))
        : (Number.isInteger(id) && id>0 && id<=2147483647);
      if (!valid || typeof record.label!=='string' || !record.label.trim() || record.label.length>255
        || ids.has(String(id))) throw new Error('Invalid or duplicate identity record.');
      ids.add(String(id));
    }
  }
  return value;
}
export function validateForm206Directory(value) {
  if (value?.source!=='RIGGSDATAHUB_FORM206_MIRROR'
    || value?.persistence!=='SQL_DRAFT_ONLY'
    || value?.externalState!=='NOT_CONNECTED'
    || value?.selectionVerification!=='COGNITO_REST_ON_DRAFT_SAVE'
    || value?.externalWrites!==0) throw new Error('Invalid Form 206 directory.');
  const seenGlobal=new Set();
  for (const field of ['architects','engineers']) {
    if (!Array.isArray(value[field]) || value[field].length>10000) throw new Error('Invalid Form 206 choices.');
    for (const choice of value[field]) {
      if (!choice || typeof choice.id!=='string' || !/^206-[1-9][0-9]*$/.test(choice.id)
        || typeof choice.label!=='string' || !choice.label.trim() || choice.label.length>255
        || seenGlobal.has(choice.id)) throw new Error('Unverified or duplicated Form 206 identity.');
      for (const [key,max] of [['email',320],['address',2000]]) {
        const item=choice[key];
        if (item!==undefined && item!==null && (typeof item!=='string' || item.length>max))
          throw new Error('Invalid Form 206 contact details.');
      }
      seenGlobal.add(choice.id);
    }
  }
  return value;
}

function normalized(path,value) {
  if (path==='architectLookupId' || path==='structuralEngineerLookupId') {
    if (value==='' || value==null) return null;
    if (typeof value!=='string' || !/^206-[1-9][0-9]*$/.test(value))
      throw new Error('Choose a verified Form 206 contact.');
    return value;
  }
  if (path==='gcLookupId') {
    if (value==='' || value==null) return null;
    if (typeof value!=='string' || !/^140-[1-9][0-9]*$/.test(value)) throw new Error('Choose a verified GC.');
    return value;
  }
  if (ID_FIELDS.has(path)) {
    if (value==='' || value==null) return null;
    if (!Number.isInteger(value) || value<1 || value>2147483647) throw new Error('Choose a verified person.');
    return value;
  }
  if (ARRAY_ID_FIELDS.has(path)) {
    if (!Array.isArray(value)||value.length>200 || new Set(value).size!==value.length ||
      value.some(id=>!Number.isInteger(id)||id<1||id>2147483647)) throw new Error('Choose verified people.');
    return value;
  }
  if (path === 'buildingNames') return value.map(v=>({cognitoRowId:v.cognitoRowId ?? null,name:v.name === '' ? null : v.name}));
  if (path === 'leed' || path === 'ndaRequired') {
    if (value === '' || value === null || value === undefined) return null;
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    throw new Error('Choose Yes, No, or Not supplied.');
  }
  if (value === '' || value === undefined || value === null) return null;
  if (['numberOfBuildings','estimatedDurationMonths'].includes(path)) {
    if (!/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value))) throw new Error('Enter a whole building count or duration.');
    const number = Number(value);
    if ((path === 'estimatedDurationMonths' && (number < 1 || number > 120)) || number > 2147483647)
      throw new Error('Duration must be 1–120 months and building count must be a supported whole number.');
    return number;
  }
  if (path === 'contractAmount' || path === 'retentionPercent') {
    const digits = path === 'retentionPercent' ? 6 : 4;
    if (!new RegExp(`^\\d+(?:\\.\\d{1,${digits}})?$`).test(String(value))) throw new Error('Enter a nonnegative decimal amount or percent.');
    if (path === 'retentionPercent' && Number(value) > 100) throw new Error('Retention must be 0–100%.');
    // Decimal stays a string; never round operational money through binary floats.
    return String(value).replace(/^0+(?=\d)/,'').replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');
  }
  return value;
}
export function buildDraftChanges(base,form,touched) {
  let result = {};
  for (const path of touched) {
    if (!EDITABLE_ROOTS.has(path.split('.')[0])) throw new Error('Unsupported draft field.');
    const desired = normalized(path,readPath(form,path));
    const previous = normalized(path,readPath(base,path));
    if (JSON.stringify(desired) !== JSON.stringify(previous)) result = setPath(result,path,desired);
  }
  return result;
}
export function applyDraftChanges(base,changes) {
  const result = structuredClone(base);
  for (const [key,value] of Object.entries(changes)) {
    result[key] = value && typeof value === 'object' && !Array.isArray(value)
      ? applyDraftChanges(base[key] || {},value) : structuredClone(value);
  }
  return result;
}
export function validateEditReceipt(value,setupId,body) {
  if (value?.setupId !== setupId || value?.operationId !== body.operationId
    || value?.persisted !== true || value?.externalWrites !== 0
    || value?.persistence !== 'SQL_DRAFT_ONLY' || value?.sharedChangesState !== 'NOT_DISPATCHED'
    || !['UPDATED','UNCHANGED'].includes(value.action) || typeof value.replayed !== 'boolean'
    || value.revision !== body.expectedRevision + (value.action === 'UPDATED' ? 1 : 0))
    throw new Error('Save receipt could not be verified.');
  return value;
}

// The award record contains a name, not a provider identity. Return a Form 140
// ID ONLY if the actor-authorized SQL directory and active Form 140 reference
// uniquely agree on that exact normalized whole name and the same 140-N ID.
// This is a verified local default, never an automatic persisted draft mutation.
export function resolveAwardedGcSelection(gcSourceLabel,identityDirectory,form140Options) {
  if (typeof gcSourceLabel!=='string' || !gcSourceLabel.trim() || gcSourceLabel.includes('¡')
      || !Array.isArray(identityDirectory?.gcs) || !Array.isArray(form140Options)) return null;
  const key=value=>String(value??'').normalize('NFC').trim()
    .replace(/\s+/gu,' ').toLocaleLowerCase('en-US');
  const target=key(gcSourceLabel);
  const matches=identityDirectory.gcs.filter(row=>
    typeof row?.id==='string' && /^140-[1-9][0-9]*$/.test(row.id)
    && key(row.label)===target);
  if (matches.length!==1) return null;
  const formMatches=form140Options.filter(row=>key(row?.name)===target);
  if (formMatches.length!==1 || formMatches[0].cognitoLookupId!==matches[0].id) return null;
  return matches[0].id;
}

// Only pristine initial drafts may receive a local default; a user selection,
// explicit clear or saved later revision is never overridden by a late response.
export function canPrefillAwardedGc(record,form,touched,lookupId) {
  return record?.revision===1 && record?.values?.gcLookupId==null && form?.gcLookupId==null
    && typeof lookupId==='string' && /^140-[1-9][0-9]*$/.test(lookupId)
    && !touched.has('gcLookupId') && !gcContactContextHasData(form?.gcContactInfo);
}

// Current Awarded reader: passive GET, for display and optional verified default.
export async function currentAwardReference(bidId,{request=requestSetup,signal}={}) {
  if (!Number.isInteger(bidId) || bidId<=0) throw new Error('Invalid bid identity.');
  const value=await request(`/api/bid-log/outcomes/${bidId}?status=Awarded`,{signal});
  if (value.originalBidLogId!==bidId || value.status!=='Awarded'
      || (value.notes!==null && (typeof value.notes!=='string'||value.notes.length>20000))
      || (value.generalContractors!==null && (typeof value.generalContractors!=='string'||value.generalContractors.length>1000)))
    throw new Error('Invalid awarded reference.');
  return {bidNotes:value.notes,gcSourceLabel:value.generalContractors};
}
