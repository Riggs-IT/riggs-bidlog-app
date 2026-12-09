import test from 'node:test';
import assert from 'node:assert/strict';
import {readSource} from './helpers/readSource.mjs';
import {projectStatus,reviewStatus} from '../src/accounting/accountingProjects.mjs';
const source = name=>readSource(new URL('../src/'+name, import.meta.url),'utf8');
const projects=source('accounting/AccountingProjects.jsx');
const tickets=source('accounting/AccountingWorkspace.jsx');
const styles=source('styles/10-active-projects.css');
const css=source('accounting/AccountingWorkspace.css');
test('any project row cell opens the same detail, including via keyboard',()=>{
  const row=projects.match(/<tr className="bid-log-data-row accounting-project-row active-project-data-row"[^]*?<\/tr>/)?.[0];
  assert.ok(row);
  assert.match(row,/tabIndex=\{0\}/);
  assert.match(row,/onClick=\{event=>\{lastFocus.current=event.currentTarget;setSelected\(projectKey\(row\)\);\}\}/);
  assert.match(row,/event\.key==='Enter'\|\|event\.key===' '/);
  assert.match(row,/event\.preventDefault\(\);lastFocus.current=event.currentTarget;setSelected\(projectKey\(row\)\)/);
  assert.doesNotMatch(row,/<button/);
});
test('project and follow-up labels keep actual state and do not claim payment',()=>{
  assert.deepEqual(projectStatus({completed:true}),{label:'Completed',tone:'completed'});
  assert.deepEqual(projectStatus({completed:false}),{label:'Active',tone:'success'});
  assert.deepEqual(projectStatus({completed:null}),{label:'Status unknown',tone:'neutral'});
  assert.deepEqual(projectStatus({pending:true,statusLabel:'Awaiting Job Number'}),{label:'Awaiting Job Number',tone:'pending'});
  assert.deepEqual(reviewStatus({reviewState:'REVIEWED'}),{label:'Reviewed',tone:'success'});
  assert.deepEqual(reviewStatus({reviewState:'FOLLOW_UP',followUpDue:true}),{label:'Follow-up due',tone:'warning'});
  assert.deepEqual(reviewStatus({reviewState:'FOLLOW_UP',followUpDue:false}),{label:'Follow-up scheduled',tone:'neutral'});
  assert.equal(reviewStatus({pending:true}).label,'—');
  assert.equal(reviewStatus({reviewIdentityChanged:true}).tone,'warning');
});
test('Accounting and Active Projects use the same compact banner rule',()=>{
  assert.match(styles,/\.active-project-name-cell \.project-status-pill,\s*\.riggs-accounting \.project-status-pill\s*\{[^}]*white-space:\s*nowrap;/);
  assert.match(styles,/\.active-project-name-cell \.project-status-pill\.completed,\s*\.riggs-accounting \.project-status-pill\.completed\s*\{/);
  assert.match(projects,/className=\{`project-status-pill ticket-status \$\{status\.tone\}`\}/);
  assert.equal((tickets.match(/className=\{`project-status-pill ticket-status \$\{statusClass\(/g)||[]).length,2);
});
test('ticket status column reserves room and never overrides shared no-wrap',()=>{
  assert.doesNotMatch(css,/\.ticket-status\s*\{[^}]*white-space:\s*normal/);
  assert.match(css,/\.ticket-table th:nth-child\(10\)\s*\{width:13%\}/);
  assert.match(css,/\.ticket-status-cell\s*\{white-space:nowrap;overflow-wrap:normal\}/);
  assert.match(css,/\.ticket-status-cell \.project-status-pill\s*\{[^}]*text-overflow:ellipsis/);
  assert.match(tickets,/<td className="ticket-status-cell">/);
  for(const tone of ['pending','success','confirmed','warning','danger','voided'])assert.match(css,new RegExp(`\\.ticket-status\\.${tone}\\s*\\{`));
});

test('Accounting completed uses its own blue token in both themes, distinct from pending and active',()=>{
  const projectCss=source('accounting/AccountingProjects.css');
  assert.match(projectCss,/\.riggs-accounting \.accounting-project-table\s*\{[^}]*--accounting-completed-color: #2d607f;/);
  assert.match(projectCss,/:root\[data-theme="dark"\] \.riggs-accounting \.accounting-project-table\s*\{[^}]*--accounting-completed-color: #85bde3;/);
  assert.match(projectCss,/\.riggs-accounting \.accounting-project-table \.project-status-pill\.completed\s*\{[^}]*color: var\(--accounting-completed-color\);/);
  assert.match(css,/\.ticket-status\.pending\s*\{[^}]*color: var\(--warning\);/);
  assert.match(css,/\.ticket-status\.success\s*\{[^}]*color: var\(--success\);/);
});
