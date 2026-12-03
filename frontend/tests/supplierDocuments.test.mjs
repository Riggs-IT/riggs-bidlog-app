import test from 'node:test';import assert from 'node:assert/strict';
import {supplierName,documentPath,validateDocument,validateDocuments,uploadDocument,downloadPath} from '../src/supplierDocuments.mjs';
const sid='a5000000-0000-4000-8000-000000000001',op='a5000000-0000-4000-8000-000000000081',category='primaryConcreteFiles';
const row={operationId:op,category,name:'a.pdf',size:20,state:'VERIFIED',downloadAvailable:true,legacyProjection:'NOT_CERTIFIED'};
test('name and protected scope',()=>{assert.equal(supplierName('café.pdf'),'café.pdf');for(const x of ['../a.pdf','a.txt','a\n.pdf'])assert.throws(()=>supplierName(x));assert.throws(()=>documentPath('b83c8aa6-558b-545e-8bf8-7779236745f8'));});
test('receipt scope and duplicate rejection',()=>{assert.deepEqual(validateDocument(row),row);assert.throws(()=>validateDocument({...row,observedId:'private'}));assert.throws(()=>validateDocuments({setupId:sid,documents:[row,row]},sid));assert.throws(()=>validateDocuments({setupId:op,documents:[row]},sid));});
test('only verified receipts downloadable',()=>{assert.match(downloadPath(sid,row),/\/download$/);assert.throws(()=>downloadPath(sid,{...row,state:'REVIEW',downloadAvailable:false}));});
test('one raw upload with exact receipt',async()=>{let calls=0;const file={name:'a.pdf',size:20};const result=await uploadDocument(sid,category,file,{op,fetcher:async(url,opts)=>{calls++;assert.equal(opts.body,file);assert.equal(opts.method,'POST');assert.equal(opts.headers['X-Riggs-Document-Name'],'YS5wZGY');assert.ok(url.endsWith('/'+category+'/'+op));return {ok:true,json:async()=>({setupId:sid,document:row})};}});assert.equal(calls,1);assert.deepEqual(result,row);});
test('failed upload no retry',async()=>{let calls=0;await assert.rejects(uploadDocument(sid,category,{name:'a.pdf',size:20},{op,fetcher:async()=>{calls++;return {ok:false};}}));assert.equal(calls,1);});
test('suffix response preserves original intent',async()=>{const r=await uploadDocument(sid,category,{name:'a.pdf',size:20},{op,fetcher:async()=>({ok:true,json:async()=>({setupId:sid,document:{...row,name:'a_01.pdf'}})})});assert.equal(r.name,'a_01.pdf');await assert.rejects(uploadDocument(sid,category,{name:'a.pdf',size:20},{op,fetcher:async()=>({ok:true,json:async()=>({setupId:sid,document:{...row,name:'other.pdf'}})})}));});
test('cancel requires exact receipt and does not imply file deletion',async()=>{const {cancelDocument}=await import('../src/supplierDocuments.mjs');let calls=0;const request=async(url,opts)=>{calls++;assert.equal(opts.method,'POST');assert.ok(url.endsWith('/'+op+'/cancel'));return {setupId:sid,operationId:op,result:'TOO_LATE'};};assert.equal(await cancelDocument(sid,op,{request}),'TOO_LATE');assert.equal(calls,1);await assert.rejects(cancelDocument(sid,op,{request:async()=>({setupId:sid,operationId:sid,result:'CANCELLED'})}));});

test('upload block describes real receipt holds and releases verified lane',async()=>{
 const {supplierUploadBlock}=await import('../src/supplierDocuments.mjs');const base={available:true,canUpload:true,rows:[row]};
 assert.equal(supplierUploadBlock(base),null);assert.match(supplierUploadBlock({...base,canUpload:false}),/restricted/);
 assert.match(supplierUploadBlock({...base,rows:null}),/unavailable/);assert.match(supplierUploadBlock({...base,attempt:{op}}),/review/);
 for(const state of ['ARMED','OBSERVED','REVIEW'])assert.ok(supplierUploadBlock({...base,rows:[{...row,state}]}));
 assert.match(supplierUploadBlock({...base,active:{op}}),/uploading/);
});
test('single list preserves warning for unrepresented attachments',async()=>{
 const {hasUnlistedAttachments}=await import('../src/supplierDocuments.mjs');const meta={name:row.name,size:row.size};
 assert.equal(hasUnlistedAttachments([meta],[row]),false);
 assert.equal(hasUnlistedAttachments([meta,meta],[row]),true);
 assert.equal(hasUnlistedAttachments([meta],[]),true);
 assert.equal(hasUnlistedAttachments([meta],[{...row,state:'REVIEW'}]),true);
});
