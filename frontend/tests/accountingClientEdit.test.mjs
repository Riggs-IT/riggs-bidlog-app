import assert from 'node:assert/strict';
import test from 'node:test';
import {canEditClient,clientDates,clientEditRequest,validClientRequest} from '../src/accounting/clientContractEdit.mjs';
import {savedReview,sendContractChange} from '../src/accounting/contractReview.mjs';

const id='94e0b3b9-c5ad-41d5-b585-9bcd65029470';
const row={contractId:875,revision:4,awardClient:true,canEditClient:true,contractSide:'CLIENT',identityChanged:false,
  contractStatus:'Pending Contract from GC',contractAmount:'400.0000',contractReceived:'2026-01-01'};

test('only a native authorized client can edit before draft and after numbering',()=>{
  for (const jobNumber of [null,'1202']) assert.ok(canEditClient({...row,jobNumber}));
  for (const delta of [{canEditClient:undefined},{awardClient:undefined},{contractSide:'SUPPLIER'},{identityChanged:true},{revision:2147483647}])
    assert.equal(canEditClient({...row,...delta}),false);
});
test('records only touched changes, distinguishes zero and clearing, keeps exact decimals',()=>{
  for(const value of ['0','999999999999999.9999','']) {
    const body=clientEditRequest(row,{contractAmount:value,contractStatus:row.contractStatus},id);
    assert.deepEqual(body.changes,{contractAmount:value===''?null:value});
  }
  assert.throws(()=>clientEditRequest(row,{contractAmount:'400',contractReceived:'2026-01-01'},id));
  assert.deepEqual(clientEditRequest(row,{contractStatus:'Contract Executed'},id).changes,{contractStatus:'Contract Executed'});
});
test('nine independently editable calendar dates accept leap days and explicit clears',()=>{
  assert.equal(clientDates.length,9);
  for (const [name] of clientDates) {
    const request=clientEditRequest(row,{[name]:'2028-02-29'},id);
    assert.deepEqual(request.changes,{[name]:'2028-02-29'});
    assert.deepEqual(clientEditRequest({...row,[name]:'2028-02-29'},{[name]:''},id).changes,{[name]:null});
    for(const date of ['2026-02-29','0000-01-01','2100-02-29','2026-12-01T00:00:00Z'])
      assert.throws(()=>clientEditRequest(row,{[name]:date},id));
  }
});
test('rejects invalid values and unknown properties in saved requests',()=>{
  for(const bad of [{contractStatus:'VOID'},{contractStatus:null},{contractAmount:'2.00001'},{contractAmount:2},
    {contractAmount:'1e2'},{gc:'replacement'},{revision:7},{}]) assert.throws(()=>clientEditRequest(row,bad,id));
  assert.equal(validClientRequest({requestId:id,expectedRevision:1,changes:{contractAmount:'0'},extra:1}),false);
});
test('retry after a lost acknowledgement uses the original revision and exact changed fields',async()=>{
  const body=clientEditRequest(row,{contractReceived:'',contractStatus:'Pending PM Review'},id);
  const attempts=[];
  const wire=async(path,opts)=>{
    attempts.push([path,opts]);
    if (attempts.length===1) throw Error('lost response');
    return {ok:true,json:async()=>({contractId:875,requestId:id,revision:5,replayed:true})};
  };
  await assert.rejects(sendContractChange(875,'client-edit',body,wire));
  const recovered=savedReview({getItem:()=>JSON.stringify(body)},'contract',validClientRequest);
  const receipt=await sendContractChange(875,'client-edit',recovered,wire);
  assert.ok(receipt.replayed);assert.deepEqual(attempts[0],attempts[1]);
  assert.equal(attempts[0][0],'/api/accounting/contracts/875/client-edit');
  assert.equal(attempts[0][1].headers['X-Riggs-Accounting-Write'],'1');
});
