import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const menu = read('../src/RiggsApplicationMenu.jsx');
const app = read('../src/App.jsx');
const css = read('../src/styles/01-foundations.css');
const theme = read('../src/styles/theme-tokens.css');

test('only the authenticated header R becomes the launcher; existing header nav remains', () => {
  assert.equal((app.match(/<RiggsApplicationMenu\s*\/>/g)||[]).length, 1);
  assert.match(app, /<div className="brand">\s*<RiggsApplicationMenu \/>/);
  assert.match(app, /<nav className="app-nav">/);
  assert.match(app, /className="auth-riggs-mark"/);
  assert.match(menu, /className="brand-mark riggs-app-launcher" type="button"/);
  assert.match(menu, /aria-haspopup="dialog" aria-expanded=\{open\}/);
});
test('Operations is the only destination, fixed HTTPS URL, independent tab without opener', () => {
  assert.deepEqual([...menu.matchAll(/href: '([^']+)'/g)].map(m=>m[1]), ['https://operations.riggscompanies.com/']);
  assert.match(menu, /target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(menu, /fetch\(|localStorage|sessionStorage|location\.href|Accounting|Logistics|Mechanics|Yard/);
});
test('native modal, backdrop handling, Escape, close and focus return', () => {
  assert.match(menu, /\.showModal\(\)/);
  assert.match(menu, /<dialog ref=\{dialog\}/);
  assert.match(menu, /modalBackdropProps\(close, \{native: true\}\)/);
  assert.match(menu, /onCancel=\{event => \{event\.preventDefault\(\); event\.stopPropagation\(\); close\(\);\}\}/);
  assert.match(menu, /opener\.current\?\.focus\(\)/);
  assert.match(menu, /aria-label="Close applications"/);
});
test('left drawer reuses theme and supports narrow screens and reduced motion', () => {
  const scope=css.split('/* Riggs app launcher')[1];
  assert.ok(scope);
  assert.match(scope, /inset: 0 auto 0 0/);
  assert.match(scope, /width: min\(320px, 90vw\)/);
  assert.match(scope, /prefers-reduced-motion: reduce/);
  for (const name of ['surface','text','text-strong','accent','border','muted']) {
    assert.ok(scope.includes(`var(--${name})`));
    assert.ok(theme.includes(`--${name}:`));
  }
});
