// Exact numbered supplemental SQL contract; never coerce amounts to JS numbers.
export const SUPPLEMENTAL_KEYS=new Set(['architectLookupId','bond','buildingNames','closeoutEmail1','closeoutEmail2','closeoutName1','closeoutName2','comments','contractFlag','detailingComments','gcPmEmail','gcPmMobile','gcPmOffice','gcSuperEmail','gcSuperMobile','gcSuperName','leed','ndaRequired','ownerCityStateZip','ownerEmail','ownerName','ownerStreetAddress','parcel','patchingAmount','patchingSupplier','primaryAggregateAmount','primaryAggregateSupplier','primaryConcreteAmount','primaryConcreteSupplier','primaryMixDesigns','rebarAmount','rebarSupplier','requiredSubmittals','scope','secondaryAggregateAmount','secondaryAggregateSupplier','secondaryConcreteAmount','secondaryConcreteSupplier','secondaryMixDesigns','siteworkAmount','siteworkSupplier','structuralEngineerLookupId']);
export const SUPPLEMENTAL_AMOUNTS=new Set([...SUPPLEMENTAL_KEYS].filter(k=>k.endsWith('Amount')));
const LOOKUPS=new Set(['architectLookupId','structuralEngineerLookupId']);
const BOOLEANS=new Set(['contractFlag','leed','ndaRequired']);
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const validRevision=v=>typeof v==='string'&&/^[a-f0-9]{16}$/i.test(v);
const validLookup=v=>typeof v==='string'&&/^206-[1-9][0-9]*$/.test(v)&&v.length<=32&&Number(v.slice(4))<=2147483647;
const stableId=v=>typeof v==='string'&&!!v.trim()&&v.length<=200;
const newId=v=>typeof v==='string'&&/^app:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export const usesSupplementalSql=detail=>detail?.supplementalAuthority?.mode==='SQL';
export function normalizeSupplementalAmount(value){
  if(typeof value!=='string'||value.length>40||!/^\d+(?:\.\d{1,4})?$/.test(value))throw Error('Enter a valid supplier amount (up to four decimal places).');
  let [whole,fraction='']=value.split('.');whole=whole.replace(/^0+(?=\d)/,'');fraction=fraction.replace(/0+$/,'');
  if(whole.length>15)throw Error('Supplier amount outside allowed range.');
  return whole+(fraction?'.'+fraction:'');
}
function validValue(k,v){
  if(v===null)return true;
  if(SUPPLEMENTAL_AMOUNTS.has(k)){try{return normalizeSupplementalAmount(v)===v;}catch{return false;}}
  if(LOOKUPS.has(k))return validLookup(v);
  if(BOOLEANS.has(k))return typeof v==='boolean';
  if(k==='requiredSubmittals')return Array.isArray(v)&&v.length<=100&&v.every(x=>typeof x==='string'&&x.trim()&&x.length<=1000)&&new Set(v).size===v.length;
  if(k==='buildingNames')return Array.isArray(v)&&v.length<=100&&v.every(x=>record(x)&&Object.keys(x).length===2&&stableId(x.id)&&typeof x.name==='string'&&x.name.length<=1000)&&new Set(v.map(x=>x.id)).size===v.length;
  return typeof v==='string'&&v.length<=20000;
}
export function validateSupplementalAuthority(a){
  if(!record(a)||a.mode!=='SQL'||!validRevision(a.revision)||!record(a.values)||Object.keys(a.values).length!==SUPPLEMENTAL_KEYS.size||[...SUPPLEMENTAL_KEYS].some(k=>!Object.hasOwn(a.values,k)||!validValue(k,a.values[k])))throw Error('Invalid SQL supplemental authority.');
  return a;
}
export function validateSupplementalDetail(detail){
  if(!Object.hasOwn(detail,'supplementalAuthority'))return detail;
  if(detail.coreAuthority?.mode!=='SQL')throw Error('Conflicting project authority.');
  const a=validateSupplementalAuthority(detail.supplementalAuthority);
  for(const key of SUPPLEMENTAL_KEYS){const matches=detail.fields.filter(f=>f.key===key);if(matches.length!==1||!same(matches[0].kind==='lookup'?matches[0].selectionId??null:matches[0].value,a.values[key]))throw Error('Incomplete SQL supplemental detail.');}
  const count=detail.fields.find(f=>f.key==='numberOfBuildings');if(!count||count.value!==(a.values.buildingNames===null?null:a.values.buildingNames.length))throw Error('Invalid SQL building count.');
  return detail;
}
export function isHistoricalSupplementalLookup(body,key,id){return usesSupplementalSql(body)&&LOOKUPS.has(key)&&validLookup(id);}
function equivalentBuildingRequest(submitted,actual,original){
  const oldIds=new Set((original??[]).map(r=>r.id));
  return Array.isArray(submitted)&&Array.isArray(actual)&&submitted.length===actual.length&&submitted.every((r,i)=>r.name===actual[i].name&&(r.id===null?newId(actual[i].id)&&!oldIds.has(actual[i].id):r.id===actual[i].id&&oldIds.has(r.id)));
}
export function acceptNumberedSupplemental(detail,changes,result){
  const before=validateSupplementalAuthority(detail.supplementalAuthority),after=validateSupplementalAuthority(result?.supplementalAuthority);
  if(!record(changes)||Object.keys(changes).some(k=>!SUPPLEMENTAL_KEYS.has(k))||result.jobListId!==detail.jobListId||result.jobNumber!==detail.jobNumber||result.cognitoEntryId!==detail.cognitoEntryId)throw Error('Supplemental save receipt could not be confirmed.');
  const changed=[...SUPPLEMENTAL_KEYS].filter(k=>!same(before.values[k],after.values[k]));
  const actual=result.changedFields;
  if(!Array.isArray(actual)||actual.length!==changed.length||new Set(actual).size!==actual.length||actual.some(k=>!changed.includes(k))||result.result!==(changed.length?'SQL_SAVED':'SQL_NO_CHANGE')||(before.revision.toUpperCase()!==after.revision.toUpperCase())!==Boolean(changed.length)||!Array.isArray(result.queuedSync)||(changed.length?result.queuedSync.length!==1||result.queuedSync[0]!=='COGNITO':result.queuedSync.length!==0))throw Error('Supplemental save receipt could not be confirmed.');
  for(const k of SUPPLEMENTAL_KEYS){const submitted=Object.hasOwn(changes,k);if(!submitted?!same(before.values[k],after.values[k]):k==='buildingNames'?!equivalentBuildingRequest(changes[k],after.values[k],before.values[k]):!same(changes[k],after.values[k]))throw Error('Supplemental save value mismatch.');}
  const derived=new Set();if(changed.includes('architectLookupId')){derived.add('architectAddress');derived.add('architectEmail');}if(changed.includes('structuralEngineerLookupId')){derived.add('structuralEngineerAddress');derived.add('structuralEngineerEmail');}
  return {...detail,supplementalAuthority:after,...(changed.length?{holdReason:'SYNC_PENDING',writeEnabled:false}:{}),fields:detail.fields.map(f=>{const next={...f};if(SUPPLEMENTAL_KEYS.has(f.key)){const v=after.values[f.key];if(f.kind==='lookup'){next.selectionId=v;if(changed.includes(f.key))next.value=f.options?.find(o=>o.id===v)?.label??null;}else next.value=v;}if(derived.has(f.key))next.value=null;if(f.key==='numberOfBuildings')next.value=after.values.buildingNames===null?null:after.values.buildingNames.length;if(changed.length)next.editable=false;return next;})};
}
// The continuation is read-only until the original, unchanged core command can
// run safely. Worker WARM/WVERIFY may change supplemental rowversion, so compare
// all accepted values, not the obsolete supplemental revision after delivery.
export async function awaitCoreContinuation({accepted,expectedCoreRevision,read,validate,wait,signal,maxAttempts=10}){
  const initial=validateSupplementalAuthority(accepted.supplementalAuthority);
  if(accepted.coreAuthority?.revision!==expectedCoreRevision)throw Error('Core revision changed');
  for(let i=0;i<maxAttempts;i++){
    if(signal?.aborted)throw Error('Continuation stopped');
    if(i)await wait(signal);
    let next;
    try{next=validate(await read(signal));}catch(e){if(signal?.aborted||e?.status!==409)throw e;continue;}
    if(signal?.aborted)throw Error('Continuation stopped');
    if(next.jobListId!==accepted.jobListId||next.cognitoEntryId!==accepted.cognitoEntryId||next.jobNumber!==accepted.jobNumber||next.coreAuthority?.revision!==expectedCoreRevision||!usesSupplementalSql(next))throw Error('Project identity or core revision changed');
    const current=validateSupplementalAuthority(next.supplementalAuthority);
    if([...SUPPLEMENTAL_KEYS].some(k=>!same(current.values[k],initial.values[k])))throw Error('Supplemental values changed');
    if(next.writeEnabled===true&&next.holdReason===null)return next;
    if(next.holdReason!=='SYNC_PENDING')throw Error('Project synchronization requires review');
  }
  throw Error('Supplemental synchronization still pending');
}
