import assert from 'node:assert/strict';
import test from 'node:test';
import {contractOriginDetails, importedCapture} from '../src/accounting/contractOrigin.mjs';
import {canReview} from '../src/accounting/contractReview.mjs';
import {nativeSupplier} from '../src/accounting/contractDocuments.mjs';

const award = {contractId:82, awardClient:true, jobNumber:null, setupId:null, contractSide:'CLIENT',
  contractStatus:'Pending Contract from GC', capturedAtUtc:'award-time', canReview:false,
  needsAccountingReview:false, identityChanged:false, revision:1};
const setupId = 'cfe95e14-91aa-50f6-88fc-e11fd96650d5';

test('client origin and read-only actions follow award, draft and assigned number', () => {
  for (const stage of [{}, {setupId}, {setupId, jobNumber:'1202', jobListId:801}]) {
    const row = {...award, ...stage};
    assert.deepEqual(contractOriginDetails(row), [['Contract source', 'Project award']]);
    assert.equal(canReview(row), false);
    assert.equal(nativeSupplier(row), false);
  }
});
test('an award date cannot masquerade as a SharePoint snapshot', () => {
  const supplier = {...award, awardClient:undefined, setupId, contractSide:'SUPPLIER',
    supplierCategory:'rebarFiles', capturedAtUtc:'supplier-time'};
  const imported = {contractSide:'CLIENT', capturedAtUtc:'import-time', hasLegacyAttachments:true,
    sourceVersion:'4'};
  assert.equal(importedCapture([award,supplier]), undefined);
  assert.equal(importedCapture([award,supplier,imported]), 'import-time');
  assert.equal(contractOriginDetails(imported)[0][1], 'SharePoint import');
  assert.equal(contractOriginDetails(supplier)[0][1], 'JIS supplier contract');
});
