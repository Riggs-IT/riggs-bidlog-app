import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {draftBuildingRows,draftBuildingValues,buildingCountNeedsReview,buildingsReadyForCreate,setupCreateVisible,setupCreateEnabled} from '../src/projectSetupActions.mjs';
import {setupReadiness} from '../src/projectSetupReadiness.mjs';
import {buildDraftChanges} from '../src/projectSetupAuthoring.mjs';
const form={jobName:'QA',jobType:'Tilt',purpose:'OFF',streetAddress:'QA',city:'Phoenix',state:'AZ',postalCode:'01234',estimatedDurationMonths:5,contractAmount:'10',anticipatedStartDate:'2027-01-01',gcLookupId:'140-653',pmITUserId:1,superintendentEid:2,numberOfBuildings:null,buildingNames:[]};
const directory={gcs:[{id:'140-653'}],itUsers:[{id:1}],employees:[{id:2}]};
const record={setupId:'example',revision:2};
const initialization={setupId:'example',savedRevision:2,enabled:true,canCreate:true,lanes:{FORM19:'ABSENT'}};
const args={form,record,author:true,directory,initialization,locked:false,readiness:setupReadiness(form,directory)};
test('all checklist fields including ZIP and duration required',()=>{
  assert.equal(args.readiness.filled,args.readiness.total);
  for (const patch of [{postalCode:''},{postalCode:'123'},{estimatedDurationMonths:0},{estimatedDurationMonths:121},{jobType:'PRE'},{gcLookupId:null}]) {
    const v={...form,...patch};assert.equal(setupCreateVisible({...args,form:v,readiness:setupReadiness(v,directory)}),false);
  }
});
test('creation only offered for exact saved revision, actor/role context and unused lane',()=>{
  assert.equal(setupCreateVisible(args),true);
  for (const patch of [{author:false},{directory:null},{locked:true},{initialization:{...initialization,savedRevision:1}},{initialization:{...initialization,setupId:'other'}},{initialization:{...initialization,enabled:false}},{initialization:{...initialization,lanes:{FORM19:'VERIFIED'}}}]) assert.equal(setupCreateVisible({...args,...patch}),false);
});
test('unsaved, busy, uncertain, conflict or already confirming cannot submit',()=>{
  const a={visible:true,busy:false,dirty:false,uncertain:false,conflict:false};assert.equal(setupCreateEnabled(a),true);
  for (const field of ['busy','dirty','uncertain','conflict','confirming']) assert.equal(setupCreateEnabled({...a,[field]:true}),false);
});
test('building rows update count and names in the same delta',()=>{
  const rows=[{id:null,name:'A'},{id:null,name:'B'}];const next={...form,...draftBuildingValues(rows)};
  assert.equal(next.numberOfBuildings,2);assert.deepEqual(draftBuildingRows(next),rows);
  assert.deepEqual(buildDraftChanges(form,next,new Set(['buildingNames','numberOfBuildings'])),{buildingNames:[{cognitoRowId:null,name:'A'},{cognitoRowId:null,name:'B'}],numberOfBuildings:2});
  assert.equal(draftBuildingValues([]).numberOfBuildings,null);assert.equal(buildingsReadyForCreate(next),true);
});
test('old count-only drafts never silently gain or lose names; blank or existing IDs block creation',()=>{
  assert.equal(buildingCountNeedsReview({...form,numberOfBuildings:3}),true);
  assert.equal(buildingsReadyForCreate({...form,numberOfBuildings:3}),false);
  assert.equal(buildingsReadyForCreate({...form,...draftBuildingValues([{id:null,name:' '}])}),false);
  assert.equal(buildingsReadyForCreate({...form,...draftBuildingValues([{id:'existing',name:'A'}])}),false);
  assert.deepEqual(draftBuildingRows({...form,numberOfBuildings:3}),[]);
});
test('uses existing popup, a single primary action and distinct verified-create navigation',()=>{
  const s=readFileSync(new URL('../src/ProjectSetupEditor.jsx',import.meta.url),'utf8');
  assert.match(s,/\{showCreate \? <button[\s\S]*?Create Project<\/button> : <button[\s\S]*?Save & Close/);
  assert.match(s,/<BidLogConfirmDialog open=\{createConfirm\}/);
  assert.doesNotMatch(s,/window.confirm\('Create this project/);
  assert.match(s,/result.lanes\?\.FORM19!=='VERIFIED'/);
  assert.match(s,/onCreated\?\.\(record.setupId\)/);
  assert.match(s,/<ProjectBuildingRows/);
  const w=readFileSync(new URL('../src/ActiveProjectsWorkspace.jsx',import.meta.url),'utf8');
  assert.match(w,/onCreated=\{\(\) => \{[\s\S]*?setShowAwaiting\(false\)/);
  assert.match(w,/onCreated=\{\(\) => \{[\s\S]*?loadUnnumbered\(\{fresh:true\}\)/);
});
