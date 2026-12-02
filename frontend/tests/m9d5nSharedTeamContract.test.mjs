import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {OFFICE_ROLES,coreOfficeDescriptor,officeDescriptor,officeName,officeSelection,contactDescriptor,gcContacts,contactChanges} from '../src/activeProjectTeamModel.mjs';
import {buildJisChanges} from '../src/unnumberedProjectEditor.mjs';
import {saveProjectEditLanes} from '../src/projectEditorSave.mjs';
const role=key=>OFFICE_ROLES.find(r=>r.key===key);
const lookup=(key,extra={})=>({key,kind:'lookup',editable:true,selectionId:12,value:'Example Person',options:[{id:12,label:'Example Person'},{id:31,label:'Replacement'}],...extra});
test('pending office roles preserve exact integer identities, mandatory PM and allowed clears',()=>{
  const pm=lookup('pmITUserId',{allowClear:false});const d=officeDescriptor(role(pm.key),pm,12,true);
  assert.equal(officeName(d),'Example Person');assert.deepEqual(officeSelection(d,31),{ok:true,value:31});assert.deepEqual(officeSelection(d,'31'),{ok:false});assert.deepEqual(officeSelection(d,999),{ok:false});assert.deepEqual(officeSelection(d,null),{ok:false});
  assert.deepEqual(buildJisChanges({fields:[pm]},{pmITUserId:officeSelection(d,31).value}),{pmITUserId:31});
  const survey=lookup('surveyorITUserId',{allowClear:true});const s=officeDescriptor(role(survey.key),survey,12,true);
  assert.deepEqual(officeSelection(s,null),{ok:true,value:null});assert.deepEqual(buildJisChanges({fields:[survey]},{surveyorITUserId:officeSelection(s,null).value}),{surveyorITUserId:null});
});
test('numbered office selection filters role and preserves string draft then existing numeric core conversion',()=>{
  const r=role('pmITUserId');const d=coreOfficeDescriptor(r,{pmITUserId:'12'},[{sharePointId:31,projectRole:'PM',displayName:'New'},{sharePointId:32,projectRole:'PE',displayName:'Wrong role'}],{pmITUserId:12,riggsPM:'Historical'},true);
  assert.equal(officeName(d),'Historical');assert.deepEqual(d.options,[{id:'31',label:'New'}]);assert.deepEqual(officeSelection(d,'31'),{ok:true,value:'31'});assert.deepEqual(officeSelection(d,31),{ok:false});assert.deepEqual(officeSelection(d,'32'),{ok:false});assert.deepEqual(officeSelection(d,null),{ok:true,value:''});
});
test('read-only and unresolved identities cannot produce a selection mutation',()=>{
  const f=lookup('peITUserId',{selectionId:null,value:'Unresolved legacy name',editable:false,options:[]});const d=officeDescriptor(role(f.key),f,null,true);assert.equal(officeName(d),'Unresolved legacy name');assert.deepEqual(officeSelection(d,12),{ok:false});assert.deepEqual(officeSelection(d,null),{ok:false});
  assert.deepEqual(officeSelection(officeDescriptor(role(f.key),lookup(f.key,{allowClear:true}),12,false),null),{ok:false});
});
const fields=Object.fromEntries(['gcPmName','gcPmOffice','gcPmMobile','gcPmEmail','gcSuperName','gcSuperMobile','gcSuperEmail'].map(key=>[key,contactDescriptor({key,editable:true,allowClear:true},key==='gcPmName'?'Original':'',true)]));
test('GC modal stages only changed mapped contact fields; no unsupported Superintendent office or unrelated clear',()=>{
  const [pm,superintendent]=gcContacts(fields);assert.deepEqual(contactChanges(pm,{gcPmName:'Replacement',gcPmMobile:'555-0100'}),{ok:true,changes:{gcPmName:'Replacement',gcPmMobile:'555-0100'}});
  const result=contactChanges(superintendent,{gcSuperName:'New super',gcSuperEmail:'example@example.test',gcSuperOffice:'not mapped'});assert.deepEqual(result,{ok:true,changes:{gcSuperName:'New super',gcSuperEmail:'example@example.test'}});
  assert.deepEqual(contactChanges(pm,{}),{ok:true,changes:{}});assert.deepEqual(contactChanges(pm,{}, {remove:true}),{ok:true,changes:{gcPmName:''}});
});
test('readonly or nonclearable GC fields cannot be modified or indirectly removed',()=>{
 const [pm]=gcContacts({...fields,gcPmEmail:{key:'gcPmEmail',value:'legacy@example.test',canEdit:false,canClear:false}});
 assert.deepEqual(contactChanges(pm,{gcPmEmail:'other@example.test'}),{ok:false,changes:{}});assert.deepEqual(contactChanges(pm,{}, {remove:true}),{ok:false,changes:{}});
 const superContact=gcContacts(fields)[1];assert.deepEqual(contactChanges(superContact,{gcSuperMobile:'555-0101'}),{ok:false,changes:{}});
});
test('three lane save preserves order, skips clean lanes and stops after unconfirmed supplemental/core',async()=>{
 for(const failed of ['metrics','fields','core',null]){
   const events=[];const save=key=>async()=>{events.push(key);return failed!==key;};
   const r=await saveProjectEditLanes({metricsDirty:true,fieldsDirty:true,coreDirty:true,saveMetrics:save('metrics'),saveFields:save('fields'),saveCore:save('core')});
   const all=['metrics','fields','core'];assert.deepEqual(events,failed?all.slice(0,all.indexOf(failed)+1):all);assert.deepEqual(r.saved,failed?all.slice(0,all.indexOf(failed)):all);
 }
 const events=[];assert.deepEqual(await saveProjectEditLanes({metricsDirty:false,fieldsDirty:false,coreDirty:true,saveCore:async()=>{events.push('core');return true;}}),{ok:true,saved:['core']});assert.deepEqual(events,['core']);
});
test('shared team UI has no transport and controllers route the right fields',()=>{
 const read=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8');const shared=read('ActiveProjectTeamSections.jsx'),n=read('ActiveProjectEditDrawer.jsx'),p=read('UnnumberedProjectEditor.jsx');
 for(const source of [n,p]){assert.match(source,/<ActiveProjectOfficeTeam roles=\{officeRoles\}/);assert.match(source,/<ActiveProjectGcTeam contacts=\{contacts\}/);assert.match(source,/<ActiveProjectEditorLayout/);assert.match(source,/<ActiveProjectHeaderControls/);assert.match(source,/<ActiveProjectFooter/);}
 assert.match(n,/updateField\('gcpm',gcPmName\)/);assert.match(n,/jis.changeMany\(supplemental\)/);assert.match(p,/setValues\(old=>\(\{\.\.\.old,\.\.\.changes\}\)\)/);assert.doesNotMatch(shared,/fetch\(|\/api\/|gcSuperOffice/);
});
