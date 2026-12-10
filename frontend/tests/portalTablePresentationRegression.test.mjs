import test from 'node:test';
import assert from 'node:assert/strict';
import {readSource} from './helpers/readSource.mjs';
const read = path => readSource(new URL(`../src/${path}`, import.meta.url),'utf8');

test('normal pivot toolbar hides sticky-only coverage despite the later general filter rule', () => {
  assert.match(read('ProjectionDisplay.css'), /\.projection-source-filter-group\s*\{[^}]*display:inline-flex/);
  assert.match(read('styles/05-project-pivot.css'), /\.project-pivot-toolbar:not\(\.floating-table-controls\)\s*>\s*\.project-pivot-sticky-coverage\s*\{\s*display:\s*none;/);
  assert.match(read('styles/05-project-pivot.css'), /\.floating-table-controls\s+\.project-pivot-sticky-coverage\s*\{\s*display:\s*inline-flex;/);
  assert.match(read('App.jsx'), /className="projection-source-filter-group"/);
  assert.match(read('ProjectBillingPivot.jsx'), /className="project-pivot-sticky-coverage projection-source-filter-group"/);
});

test('all Accounting lists use the existing sticky header and only the page scrolls vertically', () => {
  for (const name of ['AccountingWorkspace','AccountingContracts','AccountingProjects']) {
    const source = read(`accounting/${name}.jsx`);
    assert.match(source, /import useStickyTableHeader from '\.\.\/useStickyTableHeader\.js'/);
    assert.match(source, /const tableHeaderRef = useStickyTableHeader\('accounting'\)/);
    assert.match(source, /<div className="bid-log-table-wrap[^\"]*" ref=\{tableHeaderRef\}>/);
  }
  const css = read('accounting/AccountingWorkspace.css');
  assert.match(css,/\.riggs-accounting \.bid-log-table-wrap \{[^}]*max-height:none;[^}]*overflow-x:auto;overflow-y:hidden\}/);
  assert.match(css,/\.riggs-accounting \.bid-log-table-wrap :is\([^)]*\) thead th,\s*\.accounting-floating-table-header \.floating-table-header-table thead th\s*\{\s*position:static;top:auto;z-index:auto;/);
  assert.match(css,/\.accounting-floating-table-header \.floating-table-header-table \{table-layout:fixed\}/);
  assert.match(css,/\[data-theme="dark"\] \.accounting-floating-table-header \.floating-table-header-table th \{background:var\(--dark-table-head-bg\)!important/);
  const hook=read('useStickyTableHeader.js');
  assert.match(hook,/const accounting = Boolean\(wrapper.closest\('\.riggs-accounting'\)\)/);
  assert.match(hook,/floating\.classList\.add\('riggs-accounting', 'accounting-floating-table-header'\)/);
  assert.match(hook,/resizeObserver.observe\(topbar\)/);
  assert.match(hook,/floatingTableViewport.scrollLeft\s*=\s*wrapper.scrollLeft/);
  assert.match(hook,/floating.remove\(\)/);
});
