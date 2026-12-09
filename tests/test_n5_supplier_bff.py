import unittest
from types import SimpleNamespace
from unittest.mock import patch
from uuid import UUID,uuid4
from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend.app.auth import get_current_user
from backend.app.unnumbered_project_editor import router
from backend.app import supplier_documents as d
from backend.app import data_api
import httpx
SID=UUID('a5000000-0000-4000-8000-000000000001'); PDF=b'%PDF-1.7\n%%EOF\n'
class Tests(unittest.TestCase):
 def setUp(self):
  app=FastAPI();app.include_router(router);self.user=SimpleNamespace(eid=2021,app_role='ADMIN');app.dependency_overrides[get_current_user]=lambda:self.user
  self.client=TestClient(app,raise_server_exceptions=False);self.op=uuid4();self.path=f'/api/project-setups/jis/{SID}/supplier-documents';self.upload=self.path+'/primaryConcreteFiles/'+str(self.op);self.h={'Content-Type':'application/pdf','X-Riggs-Setup-Write':'1','X-Riggs-Document-Name':'YS5wZGY'}
 def tearDown(self):self.client.close()
 def test_role_and_origin(self):
  with patch.object(d,'supplier_request') as relay:
   self.user.app_role='VIEWER';self.assertEqual(self.client.get(self.path).status_code,403);self.user.app_role='ADMIN';self.assertEqual(self.client.post(self.upload,headers={**self.h,'Sec-Fetch-Site':'cross-site'},content=PDF).status_code,403);relay.assert_not_called()
 def test_upload_and_list_actor(self):
  with patch.object(d,'supplier_request',return_value={'ok':True}) as relay:
   r=self.client.get(self.path);self.assertEqual(r.status_code,200,r.text);relay.assert_called_once_with(SID,2021);relay.reset_mock()
   r=self.client.post(self.upload,headers=self.h,content=PDF);self.assertEqual(r.status_code,200,r.text);relay.assert_called_once_with(SID,2021,op=self.op,category='primaryConcreteFiles',name='a.pdf',data=PDF)
 def test_bad_pdf_and_unknown(self):
  with patch.object(d,'supplier_request',side_effect=data_api.DataAPIRequestRejected(409,'supplier_document_review_required')) as relay:
   self.assertEqual(self.client.post(self.upload,headers=self.h,content=b'notpdf').status_code,422);relay.assert_not_called()
   self.assertEqual(self.client.post(self.upload,headers=self.h,content=PDF).status_code,409);relay.assert_called_once()
 def test_download(self):
  with patch.object(d,'supplier_download',return_value=(PDF,'café.pdf')) as relay:
   r=self.client.get(self.path+'/'+str(self.op)+'/download');self.assertEqual(r.status_code,200,r.text);self.assertEqual(r.content,PDF);self.assertIn('caf%C3%A9.pdf',r.headers['content-disposition']);relay.assert_called_once_with(SID,2021,self.op)
 def test_inline_pdf_uses_same_read_authority(self):
  endpoint=self.path+'/'+str(self.op)+'/download'
  with patch.object(d,'supplier_download',return_value=(PDF,'café.pdf')) as relay:
   r=self.client.get(endpoint+'?disposition=inline');self.assertEqual(r.status_code,200,r.text);self.assertEqual(r.content,PDF)
   self.assertEqual(r.headers['content-type'],'application/pdf');self.assertTrue(r.headers['content-disposition'].startswith('inline; '));self.assertIn("filename*=UTF-8''caf%C3%A9.pdf",r.headers['content-disposition'])
   self.assertEqual(r.headers['cache-control'],'private, no-store');self.assertEqual(r.headers['x-content-type-options'],'nosniff');relay.assert_called_once_with(SID,2021,self.op);relay.reset_mock()
   r=self.client.get(endpoint);self.assertTrue(r.headers['content-disposition'].startswith('attachment; '));relay.reset_mock()
   self.assertEqual(self.client.get(endpoint+'?disposition=redirect').status_code,422);relay.assert_not_called()
   self.user.app_role='VIEWER';self.assertEqual(self.client.get(endpoint+'?disposition=inline').status_code,403);relay.assert_not_called()
 def test_inline_upstream_hold_does_not_return_file_bytes(self):
  with patch.object(d,'supplier_download',side_effect=data_api.DataAPIRequestRejected(409,'supplier_document_review_required')):
   r=self.client.get(self.path+'/'+str(self.op)+'/download?disposition=inline');self.assertEqual(r.status_code,409);self.assertNotIn(b'%PDF-',r.content);self.assertNotIn('content-disposition',r.headers)
 def test_upstream_invalid_receipt_rejected(self):
  row={'operationId':str(self.op),'category':'primaryConcreteFiles','name':'a.pdf','size':len(PDF),'state':'VERIFIED','downloadAvailable':True,'legacyProjection':'NOT_CERTIFIED'}
  self.assertEqual(d.safe_metadata(row),row)
  for bad in ({**row,'observedId':'private'},{**row,'downloadAvailable':False},{**row,'name':'../a.pdf'}):
   with self.assertRaises(data_api.DataAPIInvalidResponse):d.safe_metadata(bad)
 def test_proxy_sends_once(self):
  calls=[]
  def send(req):calls.append(req);raise httpx.ReadTimeout('unknown',request=req)
  with httpx.Client(base_url='https://mock.invalid',transport=httpx.MockTransport(send)) as c,patch.object(data_api,'_get_http_client',return_value=c),patch.object(data_api,'_request_headers',return_value={'X-Riggs-User-EID':'2021'}):
   with self.assertRaises(data_api.DataAPIUnavailable):d.supplier_request(SID,2021,op=self.op,category='primaryConcreteFiles',name='a.pdf',data=PDF)
  self.assertEqual(len(calls),1)

 def test_cancel_route_and_origin(self):
  with patch.object(d,'supplier_cancel',return_value={'setupId':str(SID),'operationId':str(self.op),'result':'CANCELLED'}) as relay:
   h={'X-Riggs-Setup-Write':'1'};path=self.path+'/'+str(self.op)+'/cancel'
   r=self.client.post(path,headers=h,json={});self.assertEqual(r.status_code,200,r.text);relay.assert_called_once_with(SID,2021,self.op)
   r=self.client.post(path,headers={**h,'Sec-Fetch-Site':'cross-site'},json={});self.assertEqual(r.status_code,403)
 def test_suffix_contract(self):
  self.assertTrue(d.accepted_filename('a.pdf','a_01.pdf'));self.assertFalse(d.accepted_filename('a.pdf','b.pdf'))
 def test_numbered_read_routes_and_protected_scope(self):
  job=7654321;path=f'/api/project-setups/jis/numbered/{job}/supplier-documents'
  with patch.object(d,'supplier_request',return_value={'jobListId':job,'documents':[]}) as relay:
   self.assertEqual(self.client.get(path).status_code,200);relay.assert_called_once_with(job,2021)
   self.user.app_role='VIEWER';self.assertEqual(self.client.get(path).status_code,403);self.user.app_role='ADMIN'
   self.assertEqual(self.client.get(path.replace(str(job),'24')).status_code,404)
   self.assertEqual(self.client.post(path.replace(str(job),'24')+'/primaryConcreteFiles/'+str(self.op),headers=self.h,content=PDF).status_code,404)
  with patch.object(d,'supplier_download',return_value=(PDF,'café.pdf')) as relay:
   r=self.client.get(path+'/'+str(self.op)+'/download');self.assertEqual(r.status_code,200);self.assertEqual(r.content,PDF);relay.assert_called_once_with(job,2021,self.op)
 def test_numbered_inline_uses_existing_scope(self):
  job=7654321;endpoint=f'/api/project-setups/jis/numbered/{job}/supplier-documents/{self.op}/download'
  with patch.object(d,'supplier_download',return_value=(PDF,'contract.pdf')) as relay:
   r=self.client.get(endpoint+'?disposition=inline');self.assertEqual(r.status_code,200);self.assertEqual(r.content,PDF);self.assertTrue(r.headers['content-disposition'].startswith('inline; '));relay.assert_called_once_with(job,2021,self.op);relay.reset_mock()
   self.assertEqual(self.client.get(endpoint.replace(str(job),'24')+'?disposition=inline').status_code,404);relay.assert_not_called()
   self.user.app_role='VIEWER';self.assertEqual(self.client.get(endpoint+'?disposition=inline').status_code,403);relay.assert_not_called()
 def test_numbered_upstream_scope(self):
  job=7654321;body={'jobListId':job,'documents':[]};calls=[]
  def send(req):calls.append(req);return httpx.Response(200,json=body)
  with httpx.Client(base_url='https://mock.invalid',transport=httpx.MockTransport(send)) as c,patch.object(data_api,'_get_http_client',return_value=c),patch.object(data_api,'_request_headers',return_value={'X-Riggs-User-EID':'2021'}):
   self.assertEqual(d.supplier_request(job,2021),body);self.assertTrue(calls[0].url.path.endswith(f'/numbered/{job}/supplier-documents'))
   body['jobListId']=job+1
   with self.assertRaises(data_api.DataAPIInvalidResponse):d.supplier_request(job,2021)

 def test_numbered_upload_and_cancel_routes(self):
  job=7654321;path=f'/api/project-setups/jis/numbered/{job}/supplier-documents';upload=path+'/siteworkFiles/'+str(self.op)
  with patch.object(d,'supplier_request',return_value={'jobListId':job,'document':{}}) as relay:
   self.user.app_role='VIEWER';self.assertEqual(self.client.post(upload,headers=self.h,content=PDF).status_code,403);self.user.app_role='ADMIN'
   self.assertEqual(self.client.post(upload,headers={**self.h,'Sec-Fetch-Site':'cross-site'},content=PDF).status_code,403)
   self.assertEqual(self.client.post(upload,headers=self.h,content=b'bad').status_code,422);relay.assert_not_called()
   self.assertEqual(self.client.post(upload,headers=self.h,content=PDF).status_code,200);relay.assert_called_once_with(job,2021,op=self.op,category='siteworkFiles',name='a.pdf',data=PDF)
  with patch.object(d,'supplier_cancel',return_value={'jobListId':job,'operationId':str(self.op),'result':'CANCELLED'}) as relay:
   cancel=path+'/'+str(self.op)+'/cancel';h={'X-Riggs-Setup-Write':'1'}
   self.assertEqual(self.client.post(cancel,headers={**h,'Sec-Fetch-Site':'cross-site'},json={}).status_code,403);relay.assert_not_called()
   self.assertEqual(self.client.post(cancel,headers=h,json={}).status_code,200);relay.assert_called_once_with(job,2021,self.op)
 def test_numbered_mutation_receipts_exact_scope(self):
  job=7654321;row={'operationId':str(self.op),'category':'siteworkFiles','name':'a.pdf','size':len(PDF),'state':'VERIFIED','downloadAvailable':True,'legacyProjection':'NOT_CERTIFIED'};body={'jobListId':job,'document':row};calls=[]
  def send(req):calls.append(req);return httpx.Response(200,json=body)
  with httpx.Client(base_url='https://mock.invalid',transport=httpx.MockTransport(send)) as c,patch.object(data_api,'_get_http_client',return_value=c),patch.object(data_api,'_request_headers',return_value={'X-Riggs-User-EID':'2021'}):
   self.assertEqual(d.supplier_request(job,2021,op=self.op,category='siteworkFiles',name='a.pdf',data=PDF),body);self.assertEqual(len(calls),1)
   self.assertTrue(calls[0].url.path.endswith(f'/numbered/{job}/supplier-documents/siteworkFiles/{self.op}'))
   body['jobListId']=job+1
   with self.assertRaises(data_api.DataAPIInvalidResponse):d.supplier_request(job,2021,op=self.op,category='siteworkFiles',name='a.pdf',data=PDF)
   body.clear();body.update(jobListId=job,operationId=str(self.op),result='TOO_LATE');self.assertEqual(d.supplier_cancel(job,2021,self.op),body)
   body['jobListId']=job+1
   with self.assertRaises(data_api.DataAPIInvalidResponse):d.supplier_cancel(job,2021,self.op)
