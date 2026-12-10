import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {needsAutomaticProjectDetail,acceptAutomaticProjectDetail,atomicCommand} from '../src/numberedAtomicSave.mjs';
import {validateNumberedJisDetail} from '../src/unnumberedProjectEditor.mjs';
import {buildNumberedChanges,splitNumberedCore} from '../src/numberedCore.mjs';
const native=()=>JSON.parse(readFileSync(new URL('./fixtures-n4d8-native.json',import.meta.url),'utf8'));
const full=()=>{
 const result=native();result.providerDetails='LOADED';result.entryVersion=10;
 Object.assign(result.fields.find(f=>f.key==='lender'),{valueAvailable:true,value:'Example lender'});
 return validateNumberedJisDetail(result,result.jobListId);
};
test('owned native detail requests automatic read for both editors and viewers',()=>{
 assert.equal(needsAutomaticProjectDetail(native()),true);
 assert.equal(needsAutomaticProjectDetail(native(),{enabled:false}),true);
 assert.equal(needsAutomaticProjectDetail(full()),false);
 assert.equal(needsAutomaticProjectDetail({...native(),atomicSaveEnabled:false}),false);
 assert.equal(needsAutomaticProjectDetail({...native(),supplementalAuthority:undefined}),false);
});
test('automatic hydration does not compete with save or recovery/status polling',()=>{
 for(const key of ['loading','busy','review','receiptPending'])assert.equal(needsAutomaticProjectDetail(native(),{[key]:true}),false);
 for(const holdReason of ['SYNC_PENDING','REFRESH_REQUIRED','OPERATION_REVIEW'])assert.equal(needsAutomaticProjectDetail({...native(),holdReason}),false);
});
test('fresh information becomes available without a new authoritative snapshot or a write',()=>{
 const old=native(),fresh=full(); const next=acceptAutomaticProjectDetail(old,fresh,[]);
 assert.equal(next.fields.find(f=>f.key==='lender').value,'Example lender');
 assert.equal(next.entryVersion,10);assert.deepEqual(old.coreAuthority,next.coreAuthority);assert.deepEqual(old.supplementalAuthority,next.supplementalAuthority);
 assert.equal(old.fields.find(f=>f.key==='lender').valueAvailable,false);
});
test('draft typed during the read remains a delta against the same revision',()=>{
 const old=native(),fresh=full(),draft={comments:'Typing during loading'};
 const before=structuredClone(draft);
 const next=acceptAutomaticProjectDetail(old,fresh,Object.keys(draft));
 const changes=buildNumberedChanges(next,draft);
 const command=atomicCommand(next,splitNumberedCore(next,changes),'09000000-0000-4000-8000-000000000001');
 assert.deepEqual(draft,before);assert.deepEqual(changes,draft);assert.deepEqual(command.supplementalChanges,draft);
 assert.equal(command.expectedVersion,10);assert.equal(command.expectedSupplementalRevision,old.supplementalAuthority.revision);
});
test('unavailable provider response does not replace the native detail or invent empty data',()=>{assert.equal(acceptAutomaticProjectDetail(native(),native(),[]),null);});
test('identity, actor, revisions, authority and unexpected value changes cannot silently rebase',()=>{
 const old=native();
 for(const changed of [d=>d.jobListId++,d=>d.jobNumber='other',d=>d.cognitoEntryId++,d=>d.atomicActorEid++,d=>d.coreAuthority.revision='0'.repeat(64),d=>d.supplementalAuthority.revision='0'.repeat(16),d=>d.supplementalAuthority.values.comments='different',d=>d.atomicSaveEnabled=false,d=>d.writeEnabled=false]){
  const fresh=full();changed(fresh);assert.throws(()=>acceptAutomaticProjectDetail(old,fresh,[]));
 }
});
test('only an actual draft losing editability blocks hydration; unknown queued draft uses conservative guard',()=>{
 const fresh=full();fresh.fields.find(f=>f.key==='comments').editable=false;
 assert.equal(acceptAutomaticProjectDetail(native(),fresh,[]),fresh);
 assert.throws(()=>acceptAutomaticProjectDetail(native(),fresh,['comments']));
 assert.throws(()=>acceptAutomaticProjectDetail(native(),fresh));
});
test('hook uses one passive fresh GET with cancellation and compare-and-set; normal drawer has no source-selection button',()=>{
 const hook=readFileSync(new URL('../src/useNumberedProjectJis.js',import.meta.url),'utf8');
 const section=hook.slice(hook.indexOf('// Load the supplementary information automatically'),hook.indexOf('  const dirty='));
 assert.match(section,/requestSetup\(path\+'\?fresh=true',\{signal:abort.signal\}\)/);
 assert.doesNotMatch(section,/setValues\(|method:|setCycle\(|setTimeout\(enrich/);
 assert.match(section,/!saving.current/);assert.match(section,/detailRef.current===detail/);assert.match(section,/setDetail\(old=>old===detail\?enriched:old\)/);assert.match(section,/abort.abort\(\)/);
 const drawer=readFileSync(new URL('../src/ActiveProjectEditDrawer.jsx',import.meta.url),'utf8');
 assert.doesNotMatch(drawer,/Load legacy details|SQL project values loaded/);
 const field=readFileSync(new URL('../src/ProjectEditorField.jsx',import.meta.url),'utf8');
 assert.doesNotMatch(field,/Not loaded from legacy system/);assert.match(field,/valueAvailable===false.*value=\{unavailableText\}/);
});
