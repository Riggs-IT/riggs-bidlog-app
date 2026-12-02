import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToString} from 'react-dom/server';
import {createServer} from 'vite';
import {fileURLToPath} from 'node:url';
import {OFFICE_ROLES,officeDescriptor,coreOfficeDescriptor,gcContacts,contactDescriptor} from '../src/activeProjectTeamModel.mjs';

test('shared teams render compact role chips for both states and omit unauthorized actions',async t=>{
  const vite=await createServer({root:fileURLToPath(new URL('../',import.meta.url)),server:{middlewareMode:true},appType:'custom',logLevel:'silent'});t.after(()=>vite.close());
  const {ActiveProjectOfficeTeam,ActiveProjectGcTeam}=await vite.ssrLoadModule('/src/ActiveProjectTeamSections.jsx');
  const {ActiveProjectEditorLayout,ActiveProjectHeaderControls}=await vite.ssrLoadModule('/src/ActiveProjectEditorSections.jsx');
  const values={pmITUserId:'12',apmITUserId:'',peITUserId:'',surveyorITUserId:31};
  const survey={key:'surveyorITUserId',editable:true,allowClear:true,selectionId:31,value:'Survey Person',options:[{id:31,label:'Survey Person'}]};
  const pm={key:'pmITUserId',editable:true,allowClear:false,selectionId:12,value:'Manager Person',options:[{id:12,label:'Manager Person'}]};
  const numbered=OFFICE_ROLES.map(r=>r.role==='SURVEYOR'?officeDescriptor(r,survey,31,true):coreOfficeDescriptor(r,values,[{sharePointId:12,projectRole:'PM',displayName:'Manager Person'}],{},true));
  const pending=OFFICE_ROLES.map(r=>officeDescriptor(r,r.role==='SURVEYOR'?survey:r.role==='PM'?pm:null,r.role==='SURVEYOR'?31:r.role==='PM'?12:null,true));
  for(const roles of [numbered,pending]){
    const html=renderToString(React.createElement(ActiveProjectOfficeTeam,{roles,onChange:()=>{}}));assert.match(html,/Add Riggs person/);assert.match(html,/Manager Person/);assert.match(html,/Survey Person/);assert.match(html,/Surveyor/);assert.doesNotMatch(html,/<(?:select|input)\b/);
  }
  const pendingHtml=renderToString(React.createElement(ActiveProjectOfficeTeam,{roles:pending,onChange:()=>{}}));assert.doesNotMatch(pendingHtml,/Remove Manager Person from Project Manager/);assert.match(pendingHtml,/Remove Survey Person from Surveyor/);
  const view=renderToString(React.createElement(ActiveProjectOfficeTeam,{roles:pending.map(r=>({...r,canEdit:false})),onChange:()=>{}}));assert.doesNotMatch(view,/Add Riggs person|class="setup-team-remove"/);
  const contacts=gcContacts(Object.fromEntries(['gcPmName','gcPmOffice','gcPmMobile','gcPmEmail','gcSuperName','gcSuperMobile','gcSuperEmail'].map(key=>[key,contactDescriptor({key,editable:true,allowClear:true},key==='gcPmName'?'GC Manager':key==='gcSuperName'?'GC Superintendent Example':'',true)])));
  const gc=renderToString(React.createElement(ActiveProjectGcTeam,{contacts,onChange:()=>{}}));assert.match(gc,/Add GC Team member/);assert.match(gc,/GC Manager/);assert.match(gc,/GC Superintendent Example/);assert.doesNotMatch(gc,/<(?:select|input)\b|PM Office Phone/);
  const keys=['basics','location','quantities','parties','design','riggs','gc','staffing','additional','scope','reference'];const markup=renderToString(React.createElement(ActiveProjectEditorLayout,Object.fromEntries(keys.map(k=>[k,React.createElement('div',{'data-fixture':k})]))));assert.deepEqual([...markup.matchAll(/data-fixture="([^"]+)"/g)].map(m=>m[1]),keys);
  const header=renderToString(React.createElement(ActiveProjectHeaderControls,{rootRef:{current:null},onRefresh:()=>{}}));assert.match(header,/aria-label="Refresh Project"/);assert.match(header,/title="Refresh Project"/);assert.doesNotMatch(header,/>Refresh Project</);
});
