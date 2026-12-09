import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {portalRoute, moduleKeysForUser, visibleNativeModules, accountingSectionAllowed, accountingSectionPath, portalSignInHref, LEGACY_OPERATIONS} from '../src/portalNavigation.mjs';
const read = p => readFileSync(new URL(p, import.meta.url), 'utf8');
test('existing root and accounting bookmarks plus native deep links resolve', () => {
  for (const path of ['/', '/estimating', '/estimating/']) assert.equal(portalRoute(path).module,'bid-log');
  for (const path of ['/accounting','/accounting/','/accounting/tickets']) assert.equal(portalRoute(path).section,'tickets');
  assert.deepEqual(portalRoute('/accounting/contracts/'), {module:'accounting',section:'contracts',path:'/accounting/contracts'});
  assert.equal(portalRoute('/accounting/projects').section,'projects');
  assert.equal(portalRoute('/accounting-other').module,'bid-log');
  assert.equal(portalRoute('/accounting/contracts/not-allowed').module,'bid-log');
});
test('role visibility is independent; no unregistered or external module injection', () => {
  assert.deepEqual(moduleKeysForUser('accounting',{portalModules:['accounting']}), ['accounting']);
  assert.deepEqual(moduleKeysForUser('bid-log',{portalModules:['bid-log']}), ['bid-log']);
  assert.deepEqual(moduleKeysForUser('bid-log',{portalModules:['accounting','bid-log','operations','https://evil.example','bid-log']}), ['bid-log','accounting']);
  assert.deepEqual(moduleKeysForUser('bid-log',{portalModules:[],canViewAccounting:true}), []);
  assert.deepEqual(moduleKeysForUser('accounting',{appRole:'ADMIN',canViewBidLog:false}), ['accounting']);
  assert.deepEqual(moduleKeysForUser('bid-log',{appRole:'ADMIN',canViewAccounting:false}), ['bid-log']);
  assert.deepEqual(moduleKeysForUser('bid-log',null), []);
  assert.equal(visibleNativeModules(['accounting'])[0].href,'/accounting');
  assert.equal(LEGACY_OPERATIONS.href,'https://ops.riggscompanies.com/');
});
test('Accounting section capability is never implied by role or URL', () => {
  assert.equal(accountingSectionAllowed('contracts',{appRole:'ADMIN'}),false);
  assert.equal(accountingSectionAllowed('contracts',{contractsEnabled:true}),true);
  assert.equal(accountingSectionAllowed('projects',{numberingReviewEnabled:true}),true);
  assert.equal(accountingSectionAllowed('projects',{projectsEnabled:true}),true);
  assert.equal(accountingSectionAllowed('projects',{projectsEnabled:'true'}),false);
  assert.equal(accountingSectionAllowed('tickets',null),false);
  assert.equal(accountingSectionAllowed('tickets',{appRole:'VIEWER'}),true);
  assert.equal(accountingSectionAllowed('other',{contractsEnabled:true}),false);
});
test('fixed deep links and login return targets', () => {
  for (const section of ['projects','contracts','tickets']) {
    const path=accountingSectionPath(section);
    assert.equal(portalRoute(path).section,section);
    assert.equal(portalSignInHref(path),'/api/auth/login?return_to='+encodeURIComponent(path));
  }
  assert.equal(accountingSectionPath('__proto__'),'/accounting');
  assert.equal(portalSignInHref('//evil.example'),'/api/auth/login?return_to=%2F');
});
test('single React root loads only the selected native workspace and retains authorization checks', () => {
  const main=read('../src/main.jsx');
  assert.equal((main.match(/createRoot\(/g)||[]).length,1);
  assert.match(main,/lazy\(\(\) => import\('\.\/App\.jsx'\)\)/);
  assert.match(main,/lazy\(\(\) => import\('\.\/accounting\/AccountingWorkspace\.jsx'\)\)/);
  const workspace=read('../src/accounting/AccountingWorkspace.jsx');
  assert.match(workspace,/!accountingSectionAllowed\(workspace, user\) \?/);
  assert.match(workspace,/fetch\("\/api\/accounting\/me"/);
  assert.match(workspace,/window\.addEventListener\("beforeunload", warn\)/);
  assert.match(workspace,/window\.history\.replaceState/);
  assert.match(read('../src/App.jsx'),/'\/api\/auth\/me'/);
});
