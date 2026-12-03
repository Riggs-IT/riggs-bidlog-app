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
