import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validAwardPostal} from '../src/awardPostal.mjs';
test('award ZIP validates exact US postal code, including leading zeros',()=>{
 for (const value of ['00501','85306','85306-1234',' 85306 ']) assert.equal(validAwardPostal(value),true);
 for (const value of [null,undefined,85306,'','8530','853066','85306-123','85306 1234','８５３０６','85001<script>']) assert.equal(validAwardPostal(value),false);
});
test('ZIP is required only in Award and included in the durable lifecycle request',()=>{
 const source=readFileSync(new URL('../src/BidLogEditDrawer.jsx',import.meta.url),'utf8');
 assert.match(source,/key: 'postalCode', label: 'ZIP Code', missing: !validAwardPostal/);
 assert.match(source,/lifecycleAction === 'Awarded' \? \{postalCode: awardPostalCode.trim\(\)\} : \{\}/);
 assert.match(source,/setAwardPostalCode\(draft\?\.awardPostalCode/);
 assert.doesNotMatch(source,/Award requires a real PM/);
 assert.match(source,/selectedLifecycleAction !== 'Awarded'[\s\S]{0,150}This is a final Bid Log lifecycle action/);
});
