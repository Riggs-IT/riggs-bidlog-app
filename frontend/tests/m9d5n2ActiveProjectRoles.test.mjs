import test from 'node:test';
import assert from 'node:assert/strict';
import {mayEditActiveProject,mayAuthor,mayInspectSetup} from '../src/projectSetupAuthoring.mjs';
test('ordinary editor roles do not imply draft authoring or billing',()=>{
 for(const appRole of ['ADMIN','OPERATIONS','MANAGEMENT_ADMIN','VIEWER','UNKNOWN']){
  const user={eid:700,appRole,canReviewProjectSetup:appRole==='ADMIN'||appRole==='MANAGEMENT_ADMIN',canEditProjectSetup:appRole==='ADMIN',canEditBilling:false};
  assert.equal(mayEditActiveProject(user),['ADMIN','OPERATIONS','MANAGEMENT_ADMIN'].includes(appRole));
  assert.equal(mayAuthor(user),appRole==='ADMIN');
  assert.equal(mayInspectSetup(user),['ADMIN','MANAGEMENT_ADMIN'].includes(appRole));
 }
 for(const eid of [0,-1,null,'701',true])assert.equal(mayEditActiveProject({eid,appRole:'ADMIN'}),false);
});
