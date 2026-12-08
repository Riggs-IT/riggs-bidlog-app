import test from 'node:test';
import assert from 'node:assert/strict';
import {sqlReviewClear} from '../src/accounting/projectNumberingReview.mjs';
const clear={verifiedCreation:true,metricsReady:true,verifiedGroup:true,verifiedFolder:true,editorOpen:true,latestVerifiedVersion:5,unresolvedServices:0,pendingDeliveries:0,existingEntryRows:0,existingAwardLinks:0};
test('all SQL evidence clear',()=>assert.equal(sqlReviewClear(clear),true));
test('missing or false gates hold',()=>{for(const k of Object.keys(clear)){const r={...clear};delete r[k];assert.equal(sqlReviewClear(r),false,k)}for(const k of ['verifiedCreation','metricsReady','verifiedGroup','verifiedFolder','editorOpen'])assert.equal(sqlReviewClear({...clear,[k]:false}),false,k)});
test('unresolved receipts and identity collisions hold',()=>{for(const k of ['unresolvedServices','pendingDeliveries','existingEntryRows','existingAwardLinks'])assert.equal(sqlReviewClear({...clear,[k]:1}),false,k)});
