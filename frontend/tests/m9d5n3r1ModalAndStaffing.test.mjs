import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isBackdropHit,modalBackdropProps} from '../src/modalBackdrop.mjs';
import {initialStaffingSelection,staffingCommand} from '../src/setupStaffing.mjs';
const read=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8');
const node={getBoundingClientRect:()=>({left:100,right:500,top:100,bottom:500})};
const child={};
function ev({target=node,clientX=10,clientY=10,button=0,pointerId=1,isPrimary=true}={}){
  return {target,currentTarget:node,clientX,clientY,button,pointerId,isPrimary,stopped:false,prevented:false,stopPropagation(){this.stopped=true;},preventDefault(){this.prevented=true;}};
}
function gesture(props,down={},up=down,click=up){props.onPointerDown(ev(down));props.onPointerUp(ev(up));const e=ev(click);props.onClick(e);return e;}
test('a true backdrop click closes exactly once after release, not on pointerdown',()=>{
 let closed=0;const props=modalBackdropProps(()=>closed++);
 const down=ev();props.onPointerDown(down);assert.equal(closed,0);assert.equal(down.stopped,true);
 props.onPointerUp(ev());const click=ev();props.onClick(click);assert.equal(closed,1);assert.equal(click.stopped,true);assert.equal(click.prevented,true);
 props.onClick(ev());assert.equal(closed,1);
});
test('native modal backdrop requires outside coordinates; padding and inner controls remain interactive',()=>{
 let closed=0;const props=modalBackdropProps(()=>closed++,{native:true});
 assert.equal(isBackdropHit(ev({clientX:200,clientY:200}),true),false);
 assert.equal(isBackdropHit(ev({target:child}),true),false);
 gesture(props,{clientX:200,clientY:200});gesture(props,{target:child});assert.equal(closed,0);
 gesture(props);assert.equal(closed,1);
});
test('drag, cancellation, right click, secondary touch and save locks cannot dismiss',()=>{
 let closed=0;const props=modalBackdropProps(()=>closed++,{native:true});
 gesture(props,{clientX:200,clientY:200},{});gesture(props,{}, {clientX:200,clientY:200},{});
 gesture(props,{button:2});gesture(props,{isPrimary:false});gesture(props,{}, {pointerId:2},{});
 props.onPointerDown(ev());props.onPointerCancel(ev());props.onPointerUp(ev());props.onClick(ev());
 const blocked=modalBackdropProps(()=>closed++,{native:true,disabled:true});const event=gesture(blocked);assert.equal(event.stopped,true);assert.equal(closed,0);
});
test('all app-wide modal backdrops use the same guarded click semantics',()=>{
 for(const f of ['FloatingEditorShell.jsx','ProjectSetupTeamSections.jsx','ProjectFieldTeam.jsx','ProjectTeamPopup.jsx','AdministrationPowerAutomate.jsx','BidLogConfirmDialog.jsx','CsvExportDialog.jsx','ScheduleReviewInfoDrawer.jsx','OriginatingBidAttentionDrawer.jsx','ActiveBidBillingDrawer.jsx','CurrentProjectBillingDrawer.jsx','CompletedProjectBillingDrawer.jsx','App.jsx','ProjectAccountability.jsx']){
   assert.match(read(f),/\{\.\.\.modalBackdropProps\(/,f);
 }
 const planner=read('ProjectFieldTeam.jsx');assert.match(planner,/modalBackdropProps\(tryClose,\{native:true,disabled:saving\}\)/);
 assert.match(planner,/if\(inFlight.current\)return;\s*if\(pending&&!window.confirm/);
 assert.match(read('ProjectTeamPopup.jsx'),/modalBackdropProps\(close,\{native:true,disabled:saving\}\)/);
});
const current=(employeeEid,resourceRole='SUPER',isCognitoProjected=false)=>({employeeEid,employeeName:`Synthetic ${employeeEid}`,resourceRole,isCognitoProjected});
const plan=(employeeEid,scheduleId,resourceRole='SUPER',status='PLANNED')=>({employeeEid,scheduleId,resourceRole,status,employeeName:`Synthetic ${employeeEid}`,effectiveStartDate:null,effectiveEndDate:null});
test('numbered current superintendent is selected even with no Organizer plan; unrelated plans are not edited',()=>{
 const args={numbered:true,role:'SUPER',currentAssignments:[current(7)]};
 assert.deepEqual(initialStaffingSelection({...args,plans:[]}),{plan:null,employeeEid:7,employeeName:'Synthetic 7'});
 const future=plan(8,101),selected=initialStaffingSelection({...args,plans:[future]});
 assert.equal(selected.plan,null);assert.equal(selected.employeeEid,7);
 const command=staffingCommand({snapshot:{jobListId:91,revision:0,snapshotToken:'A'.repeat(64),canEdit:true,plans:[future]},resourceRole:'SUPER',plan:selected.plan,employeeEid:selected.employeeEid,startDate:'2027-01-01',endDate:'2027-03-01',operationId:'11111111-2222-4333-8444-555555555555'});
 assert.equal(command.action,'ADD');assert.equal(command.scheduleId,undefined);
});
test('matching open plan is selected by EID; completed or different-role plans cannot become the edit target',()=>{
 const matching=plan(7,103),selected=initialStaffingSelection({numbered:true,role:'SUPER',currentAssignments:[current(7)],plans:[plan(8,101),plan(7,102,'SUPER','COMPLETED'),plan(7,104,'FOREMAN'),matching]});
 assert.equal(selected.plan,matching);assert.equal(selected.plan.effectiveEndDate,null);
});
test('foreman uses the projected current person when multiple exist, not a future or unrelated employee',()=>{
 const a=current(7,'FOREMAN'),b=current(8,'FOREMAN',true),matching=plan(8,202,'FOREMAN');
 const selected=initialStaffingSelection({numbered:true,role:'FOREMAN',currentAssignments:[a,current(9),b],plans:[plan(7,201,'FOREMAN'),matching]});
 assert.equal(selected.employeeEid,8);assert.equal(selected.plan,matching);
});
test('pending keeps saved-plan behavior; numbered with no current assignment falls back to open plan; empty remains blank',()=>{
 const p=plan(8,201,'FOREMAN');
 for(const numbered of [false,true])assert.equal(initialStaffingSelection({numbered,role:'FOREMAN',plans:[p],currentAssignments:[]}).plan,p);
 assert.equal(initialStaffingSelection({numbered:false,role:'FOREMAN',plans:[p],currentAssignments:[current(7,'FOREMAN')]}).employeeEid,8);
 assert.deepEqual(initialStaffingSelection({numbered:true,role:'FOREMAN',plans:[plan(8,202,'FOREMAN','COMPLETED')]}),{plan:null,employeeEid:null,employeeName:''});
});
test('planner wires exact current assignments and initial EID to existing availability GET, no new write lane',()=>{
 const ui=read('ProjectFieldTeam.jsx');assert.match(ui,/currentAssignments=\{numberedProject&&!loading&&!error\?assignments:\[\]\}/);
 assert.match(ui,/useState\(selected.employeeEid\)/);assert.match(ui,/requestSetup\(availabilityPath\(role,eid\)/);
 assert.match(ui,/useState\(first\?\.scheduleId\?\?null\)/);assert.match(ui,/selectPlan\(null\)/);
 assert.doesNotMatch(ui,/method:\s*['"](?:POST|PATCH|PUT|DELETE)|\/staffing\/assign/);
});
