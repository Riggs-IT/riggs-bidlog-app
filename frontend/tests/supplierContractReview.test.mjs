import assert from 'node:assert/strict';
import test from 'node:test';
import {canReview, reviewRequest, savedReview, sendReview} from '../src/accounting/contractReview.mjs';

const row = {canReview:true, contractId:875, setupId:'native', supplierCategory:'primaryConcreteFiles',
  contractSide:'SUPPLIER', identityChanged:false, revision:4, contractStatus:'Pending PM Review',
  contractAmount:'125.0000', needsAccountingReview:true};
const id = 'cdd34707-b4ba-4b98-a703-f0a503f5dd9c';
const original = {requestId:id,expectedRevision:4,confirmReview:true};

test('eligibility follows the same contract through numbering', () => {
  for (const job of [null, '1202']) assert.ok(canReview({...row,jobNumber:job}));
  for (const change of [{canReview:false},{canReview:undefined},{contractSide:'CLIENT'},{setupId:null},
    {supplierCategory:null},{identityChanged:true},{contractId:Number.MAX_SAFE_INTEGER+1},{revision:2147483647}])
    assert.equal(canReview({...row,...change}),false);
});
test('confirm the existing values without rounding or sending them back', () => {
  assert.deepEqual(reviewRequest(row,row.contractStatus,'125',id), original);
  assert.deepEqual(reviewRequest({...row,contractAmount:null},row.contractStatus,'',id), original);
  assert.throws(()=>reviewRequest({...row,needsAccountingReview:false},row.contractStatus,'125.00',id));
});
test('clear and zero and a 19-digit new value have distinct meanings', () => {
  for(const [typed,value] of [['',null],['0','0'],['999999999999999.9999','999999999999999.9999']])
    assert.deepEqual(reviewRequest(row,'VOID',typed,id),{...original,contractStatus:'VOID',contractAmount:value});
});
test('invalid precision, signs, status and input syntax require correction', () => {
  for(const bad of ['1e3','-1','01','1.00001','1000000000000000','12,500','25\n'])
    assert.throws(()=>reviewRequest(row,row.contractStatus,bad,id));
  assert.throws(()=>reviewRequest(row,'No Contract Required','100',id));
  assert.throws(()=>reviewRequest(row,row.contractStatus,'100',''));
});
test('recover exact original from same-tab storage after a lost response', async () => {
  const body = reviewRequest(row,'Pending Contracts Review','',id);
  assert.equal(savedReview({getItem:()=>null},'k'),null);
  assert.throws(()=>savedReview({getItem:()=>'{"confirmReview":true}'},'k'));
  const retry = savedReview({getItem:()=>JSON.stringify(body)},'k');
  const attempts = [];
  const fetcher = async (url,opts) => {
    attempts.push([url,opts]);
    if (attempts.length === 1) throw Error('connection lost');
    return {ok:true,json:async()=>({contractId:875,requestId:id,revision:5,replayed:true,needsAccountingReview:false})};
  };
  await assert.rejects(sendReview(875,body,fetcher));
  assert.ok((await sendReview(875,retry,fetcher)).replayed);
  assert.deepEqual(attempts[0],attempts[1]);
  assert.equal(attempts[0][0],'/api/accounting/contracts/875/review');
  assert.equal(attempts[0][1].headers['X-Riggs-Accounting-Write'],'1');
});
test('stale edits and mismatched receipts never report success', async () => {
  await assert.rejects(sendReview(875,original,async()=>({ok:false,status:409})),err=>err.status===409);
  await assert.rejects(sendReview(875,original,async()=>({ok:true,json:async()=>({
    contractId:876,requestId:id,revision:5,replayed:false,needsAccountingReview:false})})));
});
