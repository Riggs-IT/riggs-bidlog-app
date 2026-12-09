import test from 'node:test';
import assert from 'node:assert/strict';
import {readSource} from './helpers/readSource.mjs';
import {formatProjectQuantity,numberingReviewChecks,sqlReviewClear} from '../src/accounting/projectNumberingReview.mjs';
test('quantity format removes only nonmeaningful decimals, retains zero and precision',()=>{
  for(const [value,expected] of [['10000.0000','10,000'],['1000.0000','1,000'],[500,'500'],['12.1250','12.125'],['0.0000','0'],['9007199254740993.0001','9,007,199,254,740,993.0001'],[null,'—'],['','—']]) assert.equal(formatProjectQuantity(value),expected);
});
test('numbering readiness details preserve every existing blocking predicate',()=>{
  const ready={verifiedCreation:true,metricsReady:true,verifiedGroup:true,verifiedFolder:true,editorOpen:true,unresolvedServices:0,pendingDeliveries:0,existingEntryRows:0,existingAwardLinks:0,latestVerifiedVersion:6};
  assert.equal(sqlReviewClear(ready),true);
  assert.ok(numberingReviewChecks(ready).every(x=>x[1]===true));
  for(const key of Object.keys(ready)){
    const row={...ready,[key]:typeof ready[key]==='boolean'?false:key==='latestVerifiedVersion'?null:1};
    assert.equal(sqlReviewClear(row),false,key);
    assert.ok(numberingReviewChecks(row).some(x=>x[1]===false),key);
  }
});
test('project detail uses report layout with no disabled input styling or editable form',()=>{
  const src=readSource(new URL('../src/accounting/AccountingProjects.jsx',import.meta.url),'utf8');
  const detail=src.slice(src.indexOf('function Details('),src.indexOf('function ProjectStatusBanner('));
  assert.match(detail,/ReportLedger/);
  assert.match(detail,/<AccountingReport/);
  assert.doesNotMatch(detail,/<(?:input|select|textarea)\b|active-project-readonly-value|CompletedBillingProgressChart|<Chart/);
  assert.match(detail,/not a confirmed Foundation balance/);
  assert.match(detail,/Reviewed does not mean retention was received or paid/);
});
test('numbering view has a single actual input, no disabled project selector or duplicate title',()=>{
  const src=readSource(new URL('../src/accounting/ProjectNumbering.jsx',import.meta.url),'utf8');
  assert.equal((src.match(/<input\b/g)||[]).length,1);
  assert.doesNotMatch(src,/<select\b|numbering-project-select|Setup name at creation/);
  assert.doesNotMatch(src,/numberingReviewChecks\(row\)|numbering-technical|Metric ID|Verified version/);
  assert.match(src,/row\.proposedNumber === number/);
  assert.match(src,/canAssign\(control,journal,row,number\)/);
});
