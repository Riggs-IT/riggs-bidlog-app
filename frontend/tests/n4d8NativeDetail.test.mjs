import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {validateNumberedJisDetail} from '../src/unnumberedProjectEditor.mjs';
import {atomicCommand} from '../src/numberedAtomicSave.mjs';
import {buildNumberedChanges,splitNumberedCore} from '../src/numberedCore.mjs';
const fixture=()=>JSON.parse(readFileSync(new URL('./fixtures-n4d8-native.json',import.meta.url),'utf8'));
const op='09000000-0000-4000-8000-000000000001';
test('SQL-native detail accepts exact synthetic Python payload and scalar save without provider version',()=>{const d=fixture();const v=validateNumberedJisDetail(d,d.jobListId);const c=atomicCommand(v,splitNumberedCore(v,buildNumberedChanges(v,{comments:'A new note'})),op);assert.equal(c.expectedVersion,null);assert.deepEqual(c.supplementalChanges,{comments:'A new note'});assert.equal(d.fields.length,95);assert.equal(d.fields.find(f=>f.key==='lender').valueAvailable,false);});
test('unavailable provider-only values never become editable or authoritative empties',()=>{for(const change of [{value:'invented'},{editable:true}]){const d=fixture();Object.assign(d.fields.find(f=>f.key==='lender'),change);assert.throws(()=>validateNumberedJisDetail(d,d.jobListId));}});
test('native null version requires both authority descriptors and forbids dependent edits',()=>{const d=fixture();assert.throws(()=>validateNumberedJisDetail({...d,providerDetails:'LOADED'},d.jobListId));assert.throws(()=>atomicCommand(d,{provider:{buildingNames:[{id:'p1',name:'A'}]}},op));});
