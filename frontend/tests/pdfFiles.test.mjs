import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pdfFileActions} from '../src/pdfFiles.mjs';
import {downloadPath} from '../src/supplierDocuments.mjs';
const sid='a5000000-0000-4000-8000-000000000001', op='a5000000-0000-4000-8000-000000000081';
const row={operationId:op,category:'primaryConcreteFiles',name:'test.pdf',size:20,state:'VERIFIED',downloadAvailable:true,legacyProjection:'NOT_CERTIFIED'};
test('existing verified receipt opens the same authenticated route in browser mode',()=>{
  const href=downloadPath(sid,row);assert.deepEqual(pdfFileActions(href),{viewHref:href+'?disposition=inline',downloadHref:href});
  assert.throws(()=>downloadPath(sid,{...row,state:'REVIEW',downloadAvailable:false}));
});
test('unsafe and ambiguous link input never becomes a browser link',()=>{
  for(const href of [null,'','https://www.dropbox.com/secret','//example.com/api/file/download','/api/a/../download','/api/a%2f../download','/api/a/download?disposition=attachment','/api/a/download#abc','/api/a\\download','/api/a/download\n','/api/download'])assert.equal(pdfFileActions(href),null, String(href));
});
test('one Open button launches a compact native chooser; view and download retain the verified URLs',()=>{
  const source=readFileSync(new URL('../src/PdfFiles.jsx',import.meta.url),'utf8');
  assert.match(source,/className="n5-pdf-open"[\s\S]*?>Open<\/button>/);
  assert.match(source,/showModal\(\)/);assert.match(source,/<dialog[\s\S]*?className="n5-pdf-dialog"/);
  assert.match(source,/onCancel=\{e=>\{e.preventDefault\(\);e.stopPropagation\(\);close\(\);/);
  assert.match(source,/onClose=\{\(\)=>trigger.current\?\.focus\(\)\}/);
  assert.match(source,/target="_blank" rel="noopener noreferrer"/);assert.match(source,/href=\{actions.downloadHref\} download/);assert.doesNotMatch(source,/<iframe|<object|<embed|createObjectURL/);
});
