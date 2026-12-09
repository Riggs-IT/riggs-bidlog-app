import assert from 'node:assert/strict';
import test from 'node:test';
import {attentionContracts, nativeSupplier, readAttention, readDocuments} from '../src/accounting/contractDocuments.mjs';

const row = {contractId:17, revision:3, needsAccountingReview:true, identityChanged:false, setupId:'cfe95e14-91aa-50f6-88fc-e11fd96650d5',
  contractSide:'SUPPLIER',supplierCategory:'primaryConcreteFiles',jobNumber:null};
const attention = {contractId:17,revision:3,jobNumber:null,jobName:'Project',supplier:'Supplier A',supplierCategory:row.supplierCategory};
const file={name:'Quote.pdf',sizeBytes:175,sha256:'a'.repeat(64),addedSinceReview:true};
const docs={contractId:17, revision:3,lastReviewedRevision:2,needsAccountingReview:true, documents:[file]};
const ok=payload=>async()=>({ok:true,json:async()=>payload});

test('a native open remains available through numbering, including for a viewer',()=>{
  for(const jobNumber of [null,'1202']) assert.equal(nativeSupplier({...row,jobNumber,canReview:false}),true);
  for(const change of [{setupId:null},{setupId:'other'},{contractSide:'CLIENT'},{identityChanged:true},{supplierCategory:'legacy'},{contractId:0}])
    assert.equal(nativeSupplier({...row,...change}),false);
});
test('the bell reads a single bounded summary on the Accounting API',async()=>{
  const seen=[];
  const r=await readAttention(null,async(u,opts)=>{seen.push([u,opts]);return {ok:true,json:async()=>({items:[attention]})};});
  assert.deepEqual(r,[attention]);assert.equal(seen.length,1);
  assert.equal(seen[0][0],'/api/accounting/contracts/review-attention');
  assert.equal(seen[0][1].cache,'no-store');assert.equal(seen[0][1].credentials,'same-origin');
});
test('bell suppresses duplicate, wrong-scope, oversized or ambiguous work lists',()=>{
  for(const items of [[attention,attention],[{...attention,jobNumber:'11111'}],
      [{...attention,supplier:''}],[{...attention,supplierCategory:'bad'}],
      Array(8).fill(attention),[{...attention,contractId:Number.MAX_SAFE_INTEGER+1}]])
    assert.throws(()=>attentionContracts({items}));
});
test('contract detail requests exactly the selected contract and revision',async()=>{
  const ctrl=new AbortController();
  const data=await readDocuments(row,ctrl.signal,async(url,opts)=>{
    assert.equal(url,'/api/accounting/contracts/17/documents?expectedRevision=3');
    assert.equal(opts.signal,ctrl.signal);assert.equal(opts.credentials,'same-origin');
    return {ok:true,json:async()=>docs};
  });
  assert.deepEqual(data,docs);
});
test('an amount-only reopening has no documents added since the last review', async()=>{
  const r={...docs,documents:[{...file,addedSinceReview:false}]};
  assert.deepEqual(await readDocuments(row,null,ok(r)),r);
});
test('first review, reviewed files, and stale snapshots remain distinct',async()=>{
  const initial={...docs,lastReviewedRevision:null};
  assert.deepEqual(await readDocuments(row,null,ok(initial)),initial);
  for(const changed of [{contractId:16},{revision:4},{needsAccountingReview:false},{lastReviewedRevision:4},
       {documents:[]},{documents:[{...file,name:'root/file.pdf'}]},{documents:[{...file,sha256:'none'}]},
       {lastReviewedRevision:null,documents:[{...file,addedSinceReview:false}]}])
    await assert.rejects(readDocuments(row,null,ok({...docs,...changed})));
  await assert.rejects(readDocuments(row,null,async()=>({ok:false,status:409})),err=>err.status===409);
});
test('legacy contract selections cannot fetch evidence',async()=>{
  let n=0;
  await assert.rejects(readDocuments({...row,setupId:null},null,async()=>{n++}));
  assert.equal(n,0);
});
