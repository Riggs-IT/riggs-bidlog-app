import test from 'node:test';import assert from 'node:assert/strict';
import {numberedRows,pendingProject,attentionItems,filteredProjects,reviewLabel,projectKey} from '../src/accounting/accountingProjects.mjs';
const row={jobListId:123,jobNumber:'00042',jobName:'Sample',completed:false,gc:'GC',pm:'PM',reviewRevision:0,reviewState:null,followUpDue:false,reviewIdentityChanged:false};
const status={setupId:'cfe95e14-91aa-50f6-88fc-e11fd96650d5',state:'ABSENT',operationId:null,jobNumber:null,draftRevision:null,jobListId:null,assignmentEnabled:false};
const review={items:[{setupId:status.setupId,originalBidLogId:5027,cognitoEntryId:1202,setupNameAtCreation:'Pilot'}],assignmentEnabled:false,providerVerifiedNow:false};
test('numbered identity and leading zeros',()=>{assert.equal(numberedRows({items:[row]})[0].jobNumber,'00042');assert.throws(()=>numberedRows({items:[row,row]}));assert.throws(()=>numberedRows({items:[{...row,jobListId:24}]}))});
test('pending and promoted identity never duplicate',()=>{const p=pendingProject(review,status);assert.equal(projectKey(p),'numbering-5027');assert.equal(pendingProject({...review,items:[]},status),null);assert.equal(pendingProject(review,{...status,state:'PROMOTED',operationId:'1299a98e-5b71-4b8b-ac89-8d0e2762c491',draftRevision:2,jobNumber:'42',jobListId:123}),null)});
test('pending requires exact verified pilot and disabled assignment',()=>{assert.throws(()=>pendingProject({...review,items:[{...review.items[0],originalBidLogId:1}]},status));assert.throws(()=>pendingProject({...review,assignmentEnabled:true},status))});
test('filters preserve unknown completion status and numbered scope',()=>{const rows=[row,{...row,jobListId:124,completed:true},{...row,jobListId:125,completed:null},pendingProject(review,status)];assert.equal(filteredProjects(rows,'all','').length,4);assert.equal(filteredProjects(rows,'active','').length,1);assert.equal(filteredProjects(rows,'retention','').length,1);assert.equal(filteredProjects(rows,'numbering','').length,1);assert.equal(filteredProjects(rows,'all','00042').length,3)});
test('only actual pending or due follow-up becomes attention',()=>{assert.equal(attentionItems([row,{...row,completed:true}]).length,0);assert.equal(attentionItems([{...row,followUpDue:true,reviewState:'FOLLOW_UP'},pendingProject(review,status)]).length,2);assert.equal(attentionItems([{...row,reviewIdentityChanged:true}])[0].reason,'Review project identity change')});
test('reviewed does not claim payment',()=>{assert.equal(reviewLabel({...row,reviewState:'REVIEWED'}),'Reviewed');assert.equal(reviewLabel({...row,completed:true}),'Not tracked')});

test('pending first, then highest numeric job numbers, without changing the source list',()=>{
  const p=pendingProject(review,status);
  const jobs=[{...row,jobListId:1,jobNumber:'9'},{...row,jobListId:2,jobNumber:'0100'},{...row,jobListId:3,jobNumber:'99'},{...row,jobListId:4,jobNumber:'1000'},{...row,jobListId:5,jobNumber:'SIDE-2'},p,{...row,jobListId:6,jobNumber:'SIDE-10'}];
  Object.freeze(jobs);
  assert.deepEqual(filteredProjects(jobs,'all','').map(projectKey),['numbering-5027','job-4','job-2','job-3','job-1','job-6','job-5']);
  assert.equal(filteredProjects(jobs,'active','')[1].jobNumber,'0100');
  assert.deepEqual(filteredProjects(jobs,'all','SIDE').map(r=>r.jobNumber),['SIDE-10','SIDE-2']);
  assert.equal(jobs[0].jobNumber,'9');
});
test('reserved pending number remains first and large numbers sort without numeric coercion',()=>{
  const p={...pendingProject(review,status),jobNumber:'1'};
  const jobs=[{...row,jobListId:7,jobNumber:'9007199254740992',completed:true},{...row,jobListId:8,jobNumber:'9007199254740993',completed:true},p];
  assert.equal(filteredProjects(jobs,'all','')[0],p);
  assert.deepEqual(filteredProjects(jobs,'completed','').map(r=>r.jobListId),[8,7]);
});
