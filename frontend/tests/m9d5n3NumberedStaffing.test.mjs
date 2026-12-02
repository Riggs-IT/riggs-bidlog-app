import test from 'node:test';
import assert from 'node:assert/strict';
import {staffingPath,validateStaffing,staffingCommand,validateStaffingReceipt,verifyStaffingReadback,saveStaffing,projectPlanOverlaps} from '../src/setupStaffing.mjs';
const job=91,token='A'.repeat(64),after='B'.repeat(64),op='11111111-2222-4333-8444-555555555555';
const plan={scheduleId:113,employeeEid:7,employeeName:'Synthetic employee',resourceRole:'SUPER',effectiveStartDate:'2027-02-03',effectiveEndDate:'2027-10-03',startDateOverride:'2027-02-03',endDateOverride:'2027-10-03',status:'CONFIRMED',eligible:true,notes:'Original note'};
const initial={jobListId:job,revision:0,snapshotToken:token,canEdit:true,plans:[plan]};
const args={snapshot:initial,resourceRole:'SUPER',employeeEid:7,startDate:'2027-11-01',endDate:'2027-12-01',operationId:op};
const body=staffingCommand(args);
const receipt={jobListId:job,operationId:op,revision:1,scheduleId:114,replayed:false,snapshotToken:after};
const added={...plan,scheduleId:114,status:'PLANNED',notes:null,effectiveStartDate:body.startDate,effectiveEndDate:body.endDate,startDateOverride:body.startDate,endDateOverride:body.endDate};
const saved={...initial,revision:1,snapshotToken:after,plans:[plan,added]};
test('numbered route, strict identity, incomplete plans preserved; duplicate schedule IDs rejected',()=>{
 assert.equal(staffingPath(job),`/api/project-setups/jis/numbered/${job}/field-team/plans`);
 for(const id of [24,0,'91',true,2147483648])assert.throws(()=>staffingPath(id));
 assert.equal(validateStaffing(saved,job),saved);
 assert.doesNotThrow(()=>validateStaffing({...saved,plans:[{...plan,effectiveEndDate:null,endDateOverride:null},added]},job));
 for(const v of [{...saved,jobListId:92},{...saved,snapshotToken:'bad'},{...saved,plans:[plan,plan]},{...saved,plans:[{...plan,endDateOverride:'invalid'}]}])assert.throws(()=>validateStaffing(v,job));
});
test('existing plans retain status and notes; command includes exact revision and fingerprint',()=>{
 assert.deepEqual(body,{operationId:op,expectedRevision:0,expectedSnapshot:token,resourceRole:'SUPER',action:'ADD',employeeEid:7,startDate:'2027-11-01',endDate:'2027-12-01'});
 assert.equal(staffingCommand({...args,plan,employeeEid:8}).scheduleId,113);
 assert.deepEqual(staffingCommand({...args,plan,remove:true}),{operationId:op,expectedRevision:0,expectedSnapshot:token,resourceRole:'SUPER',action:'REMOVE',scheduleId:113});
 for(const v of [{...args,startDate:plan.effectiveStartDate,endDate:plan.effectiveEndDate},{...args,endDate:''},{...args,plan:{...plan,scheduleId:999}},{...args,plan,snapshot:{...initial,plans:[{...plan,status:'COMPLETED'}]}},{...args,snapshot:{...initial,snapshotToken:'bad'}}])assert.throws(()=>staffingCommand(v));
});
test('multiple sequential superintendents, overlap warnings rather than invalid duplicate policy',()=>{
 assert.equal(staffingCommand({...args,employeeEid:8,startDate:plan.effectiveStartDate,endDate:plan.effectiveEndDate}).action,'ADD');
 assert.equal(projectPlanOverlaps([plan],'SUPER',8,'2027-10-03','2027-12-01',null).length,1);
 assert.equal(projectPlanOverlaps([plan],'SUPER',8,'2027-10-04','2027-12-01',null).length,0);
 assert.equal(projectPlanOverlaps([plan],'FOREMAN',8,'2027-02-03','2027-10-03',null).length,0);
 assert.equal(projectPlanOverlaps([plan],'FOREMAN',7,'2027-02-03','2027-10-03',null).length,1);
 assert.equal(projectPlanOverlaps([plan],'SUPER',7,'2027-02-03','2027-10-03',113).length,0);
});
test('readback uses durable receipt; legacy Organizer changes at same revision distinguished',()=>{
 assert.equal(validateStaffingReceipt(receipt,job,body),receipt);
 assert.equal(verifyStaffingReadback(saved,receipt,body),saved);
 assert.throws(()=>verifyStaffingReadback(initial,receipt,body));
 assert.throws(()=>verifyStaffingReadback({...saved,plans:[plan]},receipt,body));
 assert.throws(()=>verifyStaffingReadback({...saved,plans:[plan,{...added,endDateOverride:null}]},receipt,body));
 const superseded={...saved,snapshotToken:'C'.repeat(64),plans:[plan]};
 assert.equal(verifyStaffingReadback(superseded,receipt,body),superseded);
 for(const bad of [{...receipt,jobListId:92},{...receipt,snapshotToken:'bad'},{...receipt,revision:2}])assert.throws(()=>validateStaffingReceipt(bad,job,body));
});
test('uncertain readback retries only the original exact command',async()=>{
 const calls=[];let attempts=0;const request=async(path,opts)=>{calls.push({path,opts});if(opts.method==='PATCH')return {...receipt,replayed:attempts++>0};if(attempts===1)throw Error('unavailable');return saved;};
 await assert.rejects(saveStaffing(job,body,{request}),/readback not confirmed/);
 const result=await saveStaffing(job,body,{request});assert.equal(result.receipt.replayed,true);assert.deepEqual(calls[0],calls[2]);assert.equal(calls.length,4);
});
