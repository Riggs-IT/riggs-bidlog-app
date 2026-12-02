// SQL owns these keys only after an explicit authoritative descriptor arrives.
// The old provider-only duration and full snapshot routes remain pre-cutover only.
import {buildJisChanges,referenceValue} from './unnumberedProjectEditor.mjs';
import {splitNumberedDuration} from './numberedDuration.mjs';
import {CORE_KEYS,validateAuthority,usesCoreDelta} from './numberedCoreAuthority.mjs';
import {validateSupplementalAuthority,usesSupplementalSql,SUPPLEMENTAL_AMOUNTS,normalizeSupplementalAmount} from './numberedSupplementalAuthority.mjs';
export {CORE_KEYS,validateCoreDetail,usesCoreDelta} from './numberedCoreAuthority.mjs';
const SCHEDULE=new Set(['plannedStartDate','plannedEndDate','scheduleNotes']);
const CLEARABLE=new Set(['apmITUserId','peITUserId','surveyorITUserId','gcPmName','plannedStartDate','plannedEndDate','scheduleNotes']);
const PERSON=new Set(['pmITUserId','apmITUserId','peITUserId','surveyorITUserId']);
const GC_CONTACTS=new Set(['gcPmName','gcPmOffice','gcPmMobile','gcPmEmail','gcSuperName','gcSuperMobile','gcSuperEmail']);
const same=(a,b)=>a===b;
function decimalText(value,percent){
  if(typeof value!=='string')throw Error('Enter a decimal value.');
  let raw=value.trim();if(percent&&raw.endsWith('%'))raw=raw.slice(0,-1).trim();
  if(!/^\d+(?:\.\d{1,4})?$/.test(raw)||raw.length>40)throw Error('Enter a valid decimal value.');
  let [whole,fraction='']=raw.split('.');whole=whole.replace(/^0+(?=\d)/,'');fraction=fraction.replace(/0+$/,'');
  if(percent?(whole.length>3||Number(whole)>100||(whole==='100'&&fraction)):(whole.length>12))throw Error('Amount outside allowed range.');
  return whole+(fraction?'.'+fraction:'')+(percent?'%':'');
}
function normalize(field,value){
  const k=field.key;
  if(value===null||typeof value==='string'&&!value.trim()){
    if(CLEARABLE.has(k)&&field.allowClear===true)return null;
    throw Error(`Check ${field.label}.`);
  }
  if(PERSON.has(k)||k==='gcLookupId'){
    if(!(field.options||[]).some(o=>o.id===value))throw Error(`Select a valid ${field.label}.`);
    return value;
  }
  if(k==='estimatedDurationMonths'){
    const n=typeof value==='string'&&/^\d+$/.test(value)?Number(value):value;
    if(!Number.isSafeInteger(n)||n<1||n>120)throw Error('Duration must be 1–120 months.');return n;
  }
  if(k==='retention'||k==='operationalContractAmount')return decimalText(value,k==='retention');
  if(typeof value!=='string')throw Error(`Check ${field.label}.`);
  const text=value.trim();
  if(field.kind==='choice'&&!field.choices.includes(text))throw Error(`Select a valid ${field.label}.`);
  if(field.kind==='date'&&(!/^\d{4}-\d{2}-\d{2}$/.test(text)||!Number.isFinite(Date.parse(text))||new Date(text).toISOString().slice(0,10)!==text||text.startsWith('0000')))throw Error(`Check ${field.label}.`);
  const limits={jobName:255,streetAddress:255,cityStateZip:100,gcPmName:100,scheduleNotes:1000};
  if(limits[k]&&text.length>limits[k])throw Error(`${field.label} is too long.`);
  if(k==='jobName'&&/^(TEST - AUTOMATION|RIGGS YARD(?: (?:19|20)\d{2})?)$/i.test(text))throw Error('Protected project name.');
  return text;
}
export function buildNumberedChanges(detail,values){
  if(Object.hasOwn(detail,'coreAuthority'))validateAuthority(detail.coreAuthority);
  if(Object.hasOwn(detail,'supplementalAuthority')){validateSupplementalAuthority(detail.supplementalAuthority);if(!usesCoreDelta(detail))throw Error('Conflicting project authority.');}
  if(!usesCoreDelta(detail))return buildJisChanges(detail,values);
  const sqlSupplemental=usesSupplementalSql(detail);
  const a=validateAuthority(detail.coreAuthority),changes=buildJisChanges({...detail,fields:detail.fields.filter(f=>!CORE_KEYS.has(f.key)&&!(sqlSupplemental&&SUPPLEMENTAL_AMOUNTS.has(f.key)))},values);
  if(sqlSupplemental)for(const k of SUPPLEMENTAL_AMOUNTS){if(!Object.hasOwn(values,k)||values[k]===detail.supplementalAuthority.values[k])continue;
    if(!detail.fields.find(f=>f.key===k)?.editable)throw Error('Refresh before editing supplier amounts.');
    const v=normalizeSupplementalAmount(values[k]);if(v!==detail.supplementalAuthority.values[k])changes[k]=v;
  }
  for(const key of CORE_KEYS){if(!Object.hasOwn(values,key)||same(values[key],a.values[key]))continue;
    const field=detail.fields.find(f=>f.key===key);if(!field?.editable)throw Error('Refresh before editing SQL project fields.');
    const value=normalize(field,values[key]);if(!same(value,a.values[key]))changes[key]=value;
  }
  const start=Object.hasOwn(changes,'plannedStartDate')?changes.plannedStartDate:a.values.plannedStartDate;
  const end=Object.hasOwn(changes,'plannedEndDate')?changes.plannedEndDate:a.values.plannedEndDate;
  if((Object.hasOwn(changes,'plannedStartDate')||Object.hasOwn(changes,'plannedEndDate'))&&start&&end&&end<start)throw Error('Planned end must not precede planned start.');
  if(Object.hasOwn(changes,'gcLookupId')&&([...GC_CONTACTS].some(k=>Object.hasOwn(changes,k)||String(referenceValue(detail.fields.find(f=>f.key===k))??'').trim())))throw Error('Clear and save existing GC contacts before changing the General Contractor.');
  return changes;
}
export function splitNumberedCore(detail,changes){
  if(Object.hasOwn(detail,'coreAuthority'))validateAuthority(detail.coreAuthority);
  if(Object.hasOwn(detail,'supplementalAuthority')){validateSupplementalAuthority(detail.supplementalAuthority);if(!usesCoreDelta(detail))throw Error('Conflicting project authority.');}
  if(!usesCoreDelta(detail))return {...splitNumberedDuration(detail,changes),core:null};
  const a=validateAuthority(detail.coreAuthority),provider={},delta={};
  for(const [k,v] of Object.entries(changes))(CORE_KEYS.has(k)?delta:provider)[k]=v;
  return {provider,duration:null,core:Object.keys(delta).length?{action:'core_delta',expectedEntryId:detail.cognitoEntryId,expectedJobNumber:detail.jobNumber,expectedCoreRevision:a.revision,changes:delta}:null};
}
export function acceptNumberedCore(detail,command,result){
  const before=validateAuthority(detail.coreAuthority),after=validateAuthority(result?.coreAuthority);
  const changed=Object.keys(command.changes).filter(k=>!same(before.values[k],command.changes[k]));
  const queued=changed.some(k=>!SCHEDULE.has(k));
  if(result?.status!=='ok'||result.jobListId!==detail.jobListId||result.jobNumber!==command.expectedJobNumber||result.cognitoEntryId!==command.expectedEntryId||before.revision.toLowerCase()!==command.expectedCoreRevision.toLowerCase()||
    result.action!==(changed.length?'core_updated':'core_no_change')||(after.revision.toLowerCase()!==before.revision.toLowerCase())!==Boolean(changed.length)||
    !Array.isArray(result.changedFields)||result.changedFields.length!==changed.length||new Set(result.changedFields).size!==changed.length||result.changedFields.some(k=>!changed.includes(k))||
    !Array.isArray(result.queuedSync)||(queued?result.queuedSync.length!==2||!result.queuedSync.includes('COGNITO')||!result.queuedSync.includes('SHAREPOINT'):result.queuedSync.length!==0)||
    [...CORE_KEYS].some(k=>!same(after.values[k],Object.hasOwn(command.changes,k)?command.changes[k]:before.values[k])))throw Error('SQL project save receipt could not be confirmed.');
  const gcChanged=changed.includes('gcLookupId');
  return {...detail,coreAuthority:after,jobName:after.values.jobName,
    ...(changed.length?{holdReason:queued?'SYNC_PENDING':'REFRESH_REQUIRED',writeEnabled:false}:{}),
    fields:detail.fields.map(f=>{let next={...f};if(CORE_KEYS.has(f.key)){
      const value=after.values[f.key];if(f.kind==='lookup'){next.selectionId=value;if(changed.includes(f.key))next.value=f.options?.find(o=>o.id===value)?.label??null;}else next.value=value;
    }if(gcChanged&&['gcName','gcStreetAddress','gcCityStateZip','gcEmail'].includes(f.key))next.value=f.key==='gcName'?detail.fields.find(x=>x.key==='gcLookupId')?.options?.find(o=>o.id===after.values.gcLookupId)?.label??null:null;
    if(changed.length)next.editable=false;return next;})};
}
