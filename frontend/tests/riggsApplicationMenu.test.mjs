import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createServer} from 'vite';
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
const menu = read('../src/RiggsApplicationMenu.jsx');
const app = read('../src/App.jsx');
const css = read('../src/styles/01-foundations.css');
const theme = read('../src/styles/theme-tokens.css');

test('only the authenticated header R becomes the launcher; existing header nav remains', () => {
  assert.equal((app.match(/<RiggsApplicationMenu\b[^>]*\/>/g)||[]).length, 1);
  assert.match(app, /<div className="brand">\s*<RiggsApplicationMenu\b[^>]*\/>/);
  assert.match(app, /<nav className="app-nav">/);
  assert.match(app, /className="auth-riggs-mark"/);
  assert.match(menu, /className="brand-mark riggs-app-launcher" type="button"/);
  assert.match(menu, /aria-haspopup="dialog" aria-expanded=\{open\}/);
});
test('Bid Log always opens native Contracts and preserves same-tab navigation', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: {middlewareMode: true}, appType: 'custom', logLevel: 'silent',
  });
  t.after(() => vite.close());
  const {default: Menu} = await vite.ssrLoadModule('/src/RiggsApplicationMenu.jsx');
  const ops = ['Operations', 'https://ops.riggscompanies.com/'];
  const accounting = ['Accounting', '/accounting/contracts'];
  const links = props => {
    const html = renderToStaticMarkup(React.createElement(Menu, props));
    assert.doesNotMatch(html, /target=|window\.open/);
    return [...html.matchAll(/<a href="([^"]+)"[^>]*><span>([^<]+)<\/span>/g)]
      .map(([, href, label]) => [label, href]);
  };
  assert.deepEqual(links({canViewAccounting: true, canViewAccountingContracts: true}),
    [accounting, ops]);
  assert.deepEqual(links({canViewAccounting: true}), [accounting, ops]);
  assert.deepEqual(links({}), [accounting, ops]);
  assert.deepEqual(links({canViewAccounting: false, canViewAccountingContracts: false}), [accounting, ops]);
  assert.deepEqual(links({canViewAccounting: false, canViewAccountingContracts: true}), [accounting, ops]);
  assert.deepEqual(links({currentModule: 'accounting', canViewBidLog: false}), [ops]);
  assert.deepEqual(links({currentModule: 'accounting', canViewBidLog: true}), [['Bid Log', '/'], ops]);
  const admin=['Administration','/administration'];
  assert.deepEqual(links({canViewAdministration:true}), [accounting, admin, ops]);
  assert.deepEqual(links({canViewAdministration:'true'}), [accounting, ops]);
  assert.deepEqual(links({currentModule:'accounting',canViewAdministration:true}), [['Bid Log','/'],admin,ops]);
  assert.deepEqual(links({currentModule:'administration',canViewAdministration:true}), [['Bid Log','/'],accounting,ops]);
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
