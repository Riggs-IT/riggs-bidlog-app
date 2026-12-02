// Presentation adapters only. A descriptor carries the original lane's ID type
// and field permissions. No name matching may create an identity.
export const OFFICE_ROLES=[
  {key:'pmITUserId',role:'PM',label:'Project Manager'},
  {key:'apmITUserId',role:'APM',label:'Assistant PM'},
  {key:'peITUserId',role:'PE',label:'Project Engineer'},
  {key:'surveyorITUserId',role:'SURVEYOR',label:'Surveyor'},
];
export const GC_ROLES=[
  {role:'PM',label:'GC Project Manager',keys:['gcPmName','gcPmOffice','gcPmMobile','gcPmEmail']},
  {role:'SUPER',label:'GC Superintendent',keys:['gcSuperName','gcSuperMobile','gcSuperEmail']},
];
export const present=value=>value!==null&&value!==undefined&&String(value).trim()!=='';
export function officeDescriptor(role,field,value,enabled){
  return {...role,value,options:field?.options??[],canEdit:!!(enabled&&field?.editable),
    canClear:field?.allowClear===true,clearValue:null,
    currentLabel:field&&value===(field.selectionId??null)?field.value??'':''};
}
export function coreOfficeDescriptor(role,values,people,job,enabled){
  const value=values?.[role.key]??'';
  const options=people.filter(p=>String(p?.projectRole||'').toUpperCase()===role.role&&p.sharePointId!=null&&p.displayName)
    .map(p=>({id:String(p.sharePointId),label:p.displayName}));
  const savedName={PM:'riggsPM',APM:'apm',PE:'riggsPE'}[role.role];
  return {...role,value,options,canEdit:!!enabled,canClear:true,clearValue:'',
    currentLabel:String(job?.[role.key]??'')===value?job?.[savedName]??'':''};
}
export function officeName(d){
  return d.options.find(o=>String(o.id)===String(d.value))?.label||d.currentLabel||
    (present(d.value)?`Unverified ID ${d.value}`:'');
}
export function officeSelection(d,id){
  if(!d?.canEdit)return {ok:false};
  if(id===null)return d.canClear?{ok:true,value:d.clearValue}:{ok:false};
  const option=d.options.find(o=>o.id===id);
  return option?{ok:true,value:option.id}:{ok:false};
}
export function contactDescriptor(field,value,enabled,key=field?.key){
  return {key,value:value??'',canEdit:!!(enabled&&field?.editable),canClear:field?.allowClear===true};
}
export function gcContacts(fields){
  return GC_ROLES.map(role=>({...role,fields:role.keys.map(key=>fields[key]??{key,value:'',canEdit:false,canClear:false})}));
}
export function contactChanges(contact,draft,{remove=false}={}){
  const changes={};
  for(const f of contact.fields){
    const value=remove?'':String(draft[f.key]??f.value??'');
    if(value===String(f.value??''))continue;
    if(!f.canEdit||(!value.trim()&&(value!==''||!f.canClear)))return {ok:false,changes:{}};
    changes[f.key]=value;
  }
  // Do not permit newly staged orphan phone/email fields or a nameless new contact.
  if(!remove&&Object.keys(changes).length&& !contact.fields.some(f=>present(f.value))&&!String(draft[contact.keys[0]]??contact.fields[0].value??'').trim())return {ok:false,changes:{}};
  return {ok:true,changes};
}
