import test from 'node:test';
import assert from 'node:assert/strict';
import {readSource} from './helpers/readSource.mjs';
import {filteredProjects,projectFacetRows,projectFacetOptions,projectCounts} from '../src/accounting/accountingProjects.mjs';
const rows=[{jobListId:1,jobNumber:'00042',jobName:'Warehouse',completed:false,pm:'Alex',jobType:'Tilt',streetAddress:'123 Example',superintendent:'Sam'},{jobListId:2,jobNumber:'51',jobName:'Factory',completed:true,pm:'Alex',jobType:'CIP'},{jobListId:3,jobNumber:'60',jobName:'Unknown',completed:null,pm:'Taylor',jobType:'CIP'},{pending:true,jobNumber:null,jobName:'Pending project',completed:null}];
test('current directory includes unnumbered, active, and unknown; excludes confirmed completed',()=>{
  assert.deepEqual(filteredProjects(rows,'current','').map(r=>r.jobNumber),[null,'60','00042']);
  assert.deepEqual(projectCounts(rows),{current:3,all:4,active:1,completed:1,numbering:1});
});
test('search includes location and project team, facets combine without mutating source',()=>{
  Object.freeze(rows);
  assert.deepEqual(projectFacetRows(rows,'123 example',{pm:'Alex'}).map(r=>r.jobNumber),['00042']);
  assert.equal(projectFacetRows(rows,'Sam',{jobType:'Tilt'}).length,1);
  assert.deepEqual(projectFacetRows(rows,'',{pm:'Alex',jobType:'CIP'}).map(r=>r.jobNumber),['51']);
  assert.deepEqual(projectFacetOptions(rows,'pm'),['Alex','Taylor']);
  assert.deepEqual(projectFacetOptions(rows,'untrustedField'),[]);
  assert.equal(rows[0].jobNumber,'00042');
});
test('Accounting reuses Active Projects presentation and cannot save project information or retention',()=>{
  const source=readSource(new URL('../src/accounting/AccountingProjects.jsx',import.meta.url),'utf8');
  assert.match(source,/active-project-summary-grid/);
  assert.match(source,/active-project-table accounting-project-table/);
  assert.match(source,/ProjectTeamBadges compact/);
  assert.match(source,/className="filter-field"/);
  assert.match(source,/ProjectNumbering[^>]*enabled=\{projects.review\}/);
  assert.doesNotMatch(source,/retention-review|method:\s*['"](?:POST|PATCH|PUT|DELETE)|Save review|RetentionReview/);
});
test('job-number validator is the only planned write; actual reservation requires exact validation and server capability',()=>{
  const source=readSource(new URL('../src/accounting/ProjectNumbering.jsx',import.meta.url),'utf8');
  assert.match(source,/proposedJobNumber/);
  assert.match(source,/row\.proposedNumber === number/);
  assert.match(source,/Check number/);
  assert.match(source,/const assignReady=assignmentEnabled&&storageReady/);
  assert.match(source,/\/api\/accounting\/project-numbering\/requests/);
});
