import test from 'node:test';
import assert from 'node:assert/strict';
import {readSource} from './helpers/readSource.mjs';
const read=name=>readSource(new URL('../src/'+name,import.meta.url),'utf8');
const ws=read('accounting/AccountingWorkspace.jsx');
const contracts=read('accounting/AccountingContracts.jsx');
const projects=read('accounting/AccountingProjects.jsx');
const numbering=read('accounting/ProjectNumbering.jsx');
const css=read('accounting/AccountingWorkspace.css');
test('existing shared header refresh dispatches to the current workspace only',()=>{
  assert.match(ws,/import \{RefreshButton\} from "..\/ViewControls.jsx"/);
  const header=ws.slice(ws.indexOf('<div className="topbar-actions">'),ws.indexOf('<main className="page-shell">'));
  assert.match(header,/<RefreshButton/);
  assert.match(header,/refreshTickets\(ticketFilters\);else if\(workspace === "projects"\)void accountingProjects.refresh\(\);else accountingContracts.refresh\(\)/);
  assert.ok(header.indexOf('<RefreshButton')<header.indexOf('className="current-user"'));
  assert.match(contracts,/function useAccountingContracts\(user,active\)/);
  assert.match(contracts,/active&&user\?\.contractsEnabled===true/);
  assert.match(contracts,/ctrl.abort\(\)/);
  assert.doesNotMatch(ws,/ticket-refresh-button/);
  assert.doesNotMatch(contracts,/>\s*Refresh\s*<|Refreshing….*Refresh/);
  assert.doesNotMatch(projects,/<button[^>]*>Refresh<\/button>.*<\/div><\/div>/);
  assert.match(numbering,/headerActions=\{<RefreshButton/);
});
test('Contracts uses the Active Projects row-open interaction without a separate View button',()=>{
  assert.match(contracts,/<tr key=\{r.contractId\} className="bid-log-data-row active-project-data-row" tabIndex=\{0\}/);
  assert.match(contracts,/onClick=\{e=>\{lastFocus.current=e.currentTarget;setFromBell\(false\);setSelected\(r.contractId\);/);
  assert.match(contracts,/e.key==='Enter'\|\|e.key===' '/);
  assert.match(contracts,/lastFocus.current\?\.focus\(\)/);
  assert.doesNotMatch(contracts,/contracts-view|>View<|View details<\/span>/);
  assert.match(projects,/onClick=\{event=>\{lastFocus.current=event.currentTarget;setSelected\(projectKey\(row\)\)/);
  assert.match(ws,/onClick=\{\(\) => onEdit\(ticket\)\}/);
});
test('all three lists reuse bid-log-table and page-height scrolling',()=>{
  assert.match(contracts,/className="bid-log-table active-project-table contracts-table"/);
  assert.match(projects,/className="bid-log-table active-project-table accounting-project-table"/);
  assert.match(ws,/className="bid-log-table ticket-table"/);
  assert.match(css,/\.riggs-accounting \.bid-log-table-wrap \{width:100%;max-width:100%;max-height:none;min-height:0;overflow-x:auto;overflow-y:hidden\}/);
  assert.doesNotMatch(read('accounting/AccountingProjects.css'),/accounting-project-table-wrap|max-height:min\(70vh/);
  assert.doesNotMatch(read('accounting/AccountingContracts.css'),/contracts-overflow|max-height:min\(70vh/);
  assert.match(css,/font-size:var\(--riggs-list-text-size\);font-weight:400/);
  assert.match(css,/font-weight:var\(--riggs-list-heading-weight\)/);
});
test('direct project and ticket routes load the same native Accounting workspace',()=>{
  assert.match(read('main.jsx'),/contracts\|projects\|tickets/);
  assert.match(ws,/accounting\\\/projects/);
  assert.match(ws,/section === "projects" \? "\/accounting\/projects" : "\/accounting\/tickets"/);
});
