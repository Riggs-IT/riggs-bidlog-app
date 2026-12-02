import test from 'node:test';import assert from 'node:assert/strict';import {webcrypto} from 'node:crypto';
import {createRecoveryMarker,readRecoveryMarker,persistRecoveryMarker,clearRecoveryMarker,validateRecoveryStatus,atomicRejection} from '../src/numberedAtomicRecovery.mjs';
const d={jobListId:777,atomicActorEid:176,cognitoEntryId:1201,jobNumber:'30001'};
const command={action:'atomic_save',operationId:'09000000-0000-4000-8000-000000000001',expectedEntryId:1201,expectedJobNumber:'30001',expectedVersion:9,expectedCoreRevision:'A'.repeat(64),expectedSupplementalRevision:'A'.repeat(16),coreChanges:{jobName:'Example é 🚧',retention:'5%',scheduleNotes:null,operationalContractAmount:'1234.56'},supplementalChanges:{scope:'Updated é 🚧',contractFlag:false,primaryConcreteAmount:'999999999999999.9999',buildingNames:[{id:'p1',name:'A'},{id:null,name:'新'}]}};
test('canonical digest matches API, marker contains no business values',async()=>{
 const m=await createRecoveryMarker(d,command,webcrypto.subtle);assert.equal(m.requestHash,'F6F2F1988C5C3973FBD9964EA103CF5321BD83CB35A1E872B0F1F7AF6579A871');
 assert.deepEqual(Object.keys(m).sort(),['expectedEntryId','expectedJobNumber','operationId','requestHash']);
 const map=new Map(),s={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v),removeItem:k=>map.delete(k)};
 persistRecoveryMarker(d,m,s);assert.deepEqual(readRecoveryMarker(d,s),m);assert.equal(readRecoveryMarker({...d,atomicActorEid:177},s),null);
 assert.throws(()=>persistRecoveryMarker(d,m,s));clearRecoveryMarker(d,{...m,requestHash:'0'.repeat(64)},s);assert.deepEqual(readRecoveryMarker(d,s),m);
 const result={result:'RECEIPT_COMMITTED',jobListId:777,cognitoEntryId:1201,jobNumber:'30001',operationId:m.operationId,requestHash:m.requestHash};
 assert.equal(validateRecoveryStatus(d,m,result),true);assert.equal(validateRecoveryStatus(d,m,{...result,result:'RECEIPT_NOT_FOUND'}),false);assert.throws(()=>validateRecoveryStatus(d,m,{...result,jobListId:778}));
 clearRecoveryMarker(d,m,s);assert.equal(readRecoveryMarker(d,s),null);
});

test('only known atomic rejection status/code pairs dismiss the initial receipt marker',()=>{
 for(const [status,code,review] of [[409,'project_setup_conflict',true],[422,'project_setup_invalid_request',false],[422,'project_setup_invalid_identity',false],[403,'project_setup_forbidden',true],[403,'project_setup_write_origin_required',true],[404,'project_setup_not_found',true],[401,'missing_authenticated_user',true]]){
  assert.equal(atomicRejection({status,code}).review,review);
 }
 for(const error of [new Error('timeout'),{status:409},{status:422,code:'project_setup_invalid_response'},{status:503,code:'project_setup_conflict'},{status:502,code:'project_setup_invalid_request'},{status:403,code:'gateway_error'},{status:429,code:'project_setup_busy'}])assert.equal(atomicRejection(error),null);
});
test('insecure context fails before receipt marker creation or save',async()=>{
 await assert.rejects(createRecoveryMarker(d,command,null),/Receipt recovery is unavailable/);
});
