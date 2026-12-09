import test from 'node:test';
import assert from 'node:assert/strict';
import {validateControl,canAssign,commandBody,receiptMatches} from '../src/accounting/projectNumberingCommand.mjs';
const id='cfe95e14-91aa-50f6-88fc-e11fd96650d5',op='1299a98e-5b71-4b8b-ac89-8d0e2762c491';
const row={setupId:id,draftRevision:2,proposedNumber:'001202',verifiedCreation:true,metricsReady:true,verifiedGroup:true,verifiedFolder:true,editorOpen:true,latestVerifiedVersion:6,unresolvedServices:0,pendingDeliveries:0,existingEntryRows:0,existingAwardLinks:0,numberConflicts:0,foundationMatches:0};
const control={mode:'APP',revision:1,journalState:'ABSENT',legacyAllowed:false,assignmentEnabled:true};
const journal={state:'ABSENT'};
test('assignment requires both control and fresh exact number review',()=>{
  assert.equal(canAssign(validateControl(control),journal,row,'001202'),true);
  assert.equal(canAssign({...control,mode:'PAUSED'},journal,row,'001202'),false);
  assert.equal(canAssign(control,{state:'RESERVED'},row,'001202'),false);
  assert.equal(canAssign(control,journal,{...row,foundationMatches:1},'001202'),false);
  assert.equal(canAssign(control,journal,{...row,numberConflicts:1},'001202'),false);
  assert.equal(canAssign(control,journal,row,'1202'),false);
});
test('invalid or contradictory control fails closed',()=>{
  assert.throws(()=>validateControl({...control,mode:'PAUSED'}));
  assert.throws(()=>validateControl({...control,mode:'LEGACY',legacyAllowed:true,journalState:'ISSP_ARMED',assignmentEnabled:false}));
  assert.throws(()=>validateControl({...control,revision:'1'}));
});
test('retry retains number including leading zeros and original request id',()=>{
  const first=commandBody(row,'001202',null,op);
  assert.deepEqual(commandBody(row,'001202',first,'00000000-0000-0000-0000-000000000001'),first);
  assert.throws(()=>commandBody(row,'1202',first,op));
  assert.throws(()=>commandBody({...row,draftRevision:3},'001202',first,op));
});
test('only exact non-absent receipt clears retained request',()=>{
  const body=commandBody(row,'001202',null,op),status={state:'RESERVED',setupId:id,jobNumber:'001202',draftRevision:2,operationId:op};
  assert.equal(receiptMatches(status,body),true);
  assert.equal(receiptMatches({...status,state:'ABSENT'},body),false);
  assert.equal(receiptMatches({...status,jobNumber:'1202'},body),false);
  assert.equal(receiptMatches({...status,operationId:id},body),false);
});
