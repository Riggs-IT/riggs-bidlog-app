import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {legacyDraftFieldTeam,draftFieldTeamReady} from '../src/draftFieldTeam.mjs';
import {staffingCommand} from '../src/setupStaffing.mjs';
const id='7dfb0a9d-570a-4de4-aaca-9d36e2fb9031';
const values={superintendentEid:null,foremanEids:[]};
const plan={scheduleId:1,employeeEid:501,employeeName:'Synthetic employee',resourceRole:'SUPER',effectiveStartDate:'2027-01-01',effectiveEndDate:'2027-02-01',status:'PLANNED',eligible:true};
const state={snapshot:{setupId:id,revision:2,canEdit:true,plans:[plan]},loading:false,error:null,dialogOpen:false};
const args={setupId:id,values,state};
test('empty field team or valid dated plans can create',()=>{
 assert.equal(draftFieldTeamReady(args),true);
 assert.equal(draftFieldTeamReady({...args,state:{...state,snapshot:{...state.snapshot,plans:[]}}}),true);
});
test('legacy identities must be explicitly disposed, not silently overwritten',()=>{
 assert.equal(legacyDraftFieldTeam({superintendentEid:501,foremanEids:[502,503]}).length,3);
 assert.equal(draftFieldTeamReady({...args,values:{...values,superintendentEid:501}}),false);
 assert.equal(draftFieldTeamReady({...args,values:{...values,foremanEids:[502]}}),false);
});
test('read errors, pending dialogs and wrong revision identity deny create',()=>{
 for(const patch of [{loading:true},{error:'unavailable'},{dialogOpen:true},{snapshot:null},{snapshot:{...state.snapshot,setupId:'another'}},{snapshot:{...state.snapshot,canEdit:false}}]){
  assert.equal(draftFieldTeamReady({...args,state:{...state,...patch}}),false);
 }
});
test('invalid dates, separated staff and duplicate superintendents hold',()=>{
 for(const plans of [[{...plan,effectiveStartDate:null}],[{...plan,effectiveEndDate:'2026-01-01'}],[{...plan,eligible:false}],[plan,{...plan,scheduleId:2,employeeEid:502}]]){
  assert.equal(draftFieldTeamReady({...args,state:{...state,snapshot:{...state.snapshot,plans}}}),false);
 }
});
test('same planner rejects missing or reversed dates before sending',()=>{
 const base={snapshot:{...state.snapshot,plans:[]},resourceRole:'FOREMAN',employeeEid:502,operationId:'a99c0a9d-570a-4de4-aaca-9d36e2fb9032'};
 for(const [startDate,endDate] of [['','2027-01-01'],['2027-01-01',''],['2027-02-01','2027-01-01']])assert.throws(()=>staffingCommand({...base,startDate,endDate}));
 assert.equal(staffingCommand({...base,startDate:'2027-01-01',endDate:'2027-01-01'}).action,'ADD');
});
test('draft reuses one planner, explicit dates, saved-state gate; ordinary editor unchanged',()=>{
 const src=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8');
 const draft=src('ProjectSetupEditor.jsx'),team=src('ProjectSetupTeamSections.jsx'),planner=src('ProjectFieldTeam.jsx');
 assert.match(draft,/<ProjectFieldTeam[^>]+explicitDates=\{true\}/s);
 assert.match(draft,/setupCreateVisible\([^\n]+\) && staffingReady/);
 assert.doesNotMatch(team,/field:'(?:superintendentEid|foremanEids)'/);
 assert.match(planner,/explicitDates\?\{start:'',end:''\}:projectWindow/);
});
