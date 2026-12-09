import test from 'node:test';
import assert from 'node:assert/strict';
import {readSource} from './helpers/readSource.mjs';
import {summaryMatches,folderLink,projectMailLink,contractType} from '../src/accounting/numberingSummary.mjs';
const source=name=>readSource(new URL('../src/accounting/'+name,import.meta.url),'utf8');
const row={setupId:'CFE95E14-91AA-50F6-88FC-E11FD96650D5',cognitoEntryId:1202,latestVerifiedVersion:6};
const summary={setupId:row.setupId.toLowerCase(),cognitoEntryId:1202,entryVersion:6,jobName:'Current name'};
test('all master record dialogs use the exact existing Active Projects shell and shared sizing',()=>{
  const report=source('AccountingReport.jsx');
  assert.match(report,/<FloatingEditorShell/);
  assert.match(report,/scrollSurface className=\{`bid-log-edit-drawer/);
  assert.match(report,/completed-closeout-report accounting-report-body/);
  assert.match(report,/completed-closeout-context accounting-report-fields/);
  for(const name of ['AccountingProjects.jsx','AccountingContracts.jsx','ProjectNumbering.jsx'])assert.match(source(name),/<AccountingReport/);
  const css=source('AccountingReport.css');assert.doesNotMatch(css,/[;{]\s*(?:max-)?(?:width|height):|grid-template-columns|overflow-y:/);
  const workspace=source('AccountingWorkspace.jsx');
  assert.equal((workspace.match(/<FloatingEditorShell\b/g)||[]).length,2);
  assert.equal((workspace.match(/className="bid-log-edit-drawer" scrollSurface/g)||[]).length,2);
  assert.doesNotMatch(workspace,/ticket-editor-backdrop|ticket-editor-body/);
});
test('summary only displays the reviewed project and version',()=>{
  assert.equal(summaryMatches(row,summary),true);
  for(const delta of [{setupId:'other'},{entryVersion:7},{cognitoEntryId:966},{jobName:''}])assert.equal(summaryMatches(row,{...summary,...delta}),false);
  assert.equal(summaryMatches(row,null),false);
});
test('verified Dropbox path is encoded and must match the actual folder name',()=>{
  assert.equal(folderLink('/Riggs/Example & Co','Example & Co'),'https://www.dropbox.com/home/Riggs/Example%20%26%20Co');
  for(const path of [null,'https://evil.example','//host/name','/Riggs/../Example & Co','/Riggs/Other','/Riggs\\Example & Co','/Riggs/Example & Co\n'])assert.equal(folderLink(path,'Example & Co'),null,path);
  assert.equal(projectMailLink('project@riggscompanies.com'),'mailto:project@riggscompanies.com');assert.equal(projectMailLink('external@example.com'),null);assert.equal(projectMailLink('project@riggscompanies.com?bcc=a'),null);
});
test('contract type retains false LOI and missing values independently',()=>{
  assert.equal(contractType(false),'LOI');assert.equal(contractType(true),'Contract');assert.equal(contractType(null),'—');assert.equal(contractType('false'),'—');
});
test('numbering presents business summary and a single validator instead of technical receipts',()=>{
  const screen=source('ProjectNumbering.jsx'),details=source('NumberingProjectSummary.jsx');
  assert.match(screen,/\/api\/accounting\/project-numbering\/summary/);assert.match(screen,/canAssign\(control,journal,row,number\)/);assert.doesNotMatch(screen,/numbering-technical|numberingReviewChecks|journal\.operationId|Metric ID/);
  for(const label of ['JIS contract amount','Contract type','Dropbox folder','Project email','Riggs team','GC information','Square footage (SF)'])assert.ok(details.includes(label),label);
  assert.doesNotMatch(details,/<(?:input|select|textarea)\b/);
});
