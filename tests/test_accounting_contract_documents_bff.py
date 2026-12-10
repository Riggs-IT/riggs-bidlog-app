"""Authenticated read boundary and response validation on both Accounting document routes."""
from contextlib import ExitStack
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend.app import accounting_api as api, accounting_routes as routes
from backend.app.config import Settings

PREFIX = '/api/accounting/contracts'
DETAIL = PREFIX+'/17/documents?expectedRevision=3'
ATTENTION = PREFIX+'/review-attention'
ITEM = {'contractId':17, 'revision':3, 'jobNumber':None, 'jobName':'Test project', 'supplier':'Supplier A',
        'supplierCategory':'primaryConcreteFiles'}
DOC = {'operationId':'9899ba4f-f64b-47eb-b615-ff75263757f2','name':'Quote.pdf','sizeBytes':173,'sha256':'a'*64,'addedSinceReview':True}
RESULT = {'contractId':17, 'revision':3, 'lastReviewedRevision':2, 'needsAccountingReview':True,
          'documents':[DOC]}


class SupplierDocumentRoutes(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.user = SimpleNamespace(eid=2021, app_role='ACCOUNTING', entra_object_id='1ab12b64-1375-4b96-aef2-3626b9b04271')
        self.cfg = Settings(_env_file=None, auth_mode='entra',accounting_projects_enabled=True,
                            accounting_contracts_enabled=True, accounting_module_enabled=True,
                            accounting_contract_documents_enabled=True,accounting_data_api_client_token='test-accounting',
                            accounting_data_api_cf_access_client_id='id',accounting_data_api_cf_access_client_secret='secret',
                            data_api_client_token='test-portal', data_api_cf_access_client_id='portal-id',data_api_cf_access_client_secret='portal-secret')
        self.requests = []
        self.response = None
        def transport(req):
            self.requests.append(req)
            if self.response is not None:
                status, payload = self.response
            else:
                status = 200
                payload = {'items':[ITEM]} if req.url.path.endswith('/review-attention') else RESULT
            return httpx.Response(status,json=payload)
        upstream = self.stack.enter_context(httpx.Client(base_url='https://example.test', transport=httpx.MockTransport(transport)))
        self.stack.enter_context(patch.object(api,'_get_http_client',return_value=upstream))
        for mod in (api,routes,api.shared_transport): self.stack.enter_context(patch.object(mod,'settings',self.cfg))
        app = FastAPI()
        app.include_router(routes.router)
        app.dependency_overrides[routes.get_current_user] = lambda:self.user
        self.client = self.stack.enter_context(TestClient(app))

    def test_attention_and_detail_are_independent_gets(self):
        self.assertEqual(self.client.get(ATTENTION).json(),{'items':[ITEM]})
        self.assertEqual(len(self.requests),1)
        self.assertEqual(self.requests[0].url.path,'/v1/bid-log/accounting/contracts/review-attention')
        response = self.client.get(DETAIL,headers={'X-Riggs-User-EID':'42','X-Riggs-Client-Token':'untrusted'})
        self.assertEqual(response.json(),RESULT)
        self.assertIn('no-store',response.headers['cache-control'])
        self.assertEqual(self.requests[1].url.path,'/v1/bid-log/accounting/contracts/17/documents')
        self.assertEqual(dict(self.requests[1].url.params),{'expectedRevision':'3'})
        self.assertEqual(self.requests[1].headers['X-Riggs-User-EID'],'2021')
        self.assertEqual(self.requests[1].headers['X-Riggs-Client-Token'],'test-portal')
        self.assertEqual(self.requests[1].headers['X-Riggs-Actor-Entra-OID'],self.user.entra_object_id)
        self.assertTrue(all(req.method=='GET' for req in self.requests))

    def test_accounting_viewer_can_read_with_write_disabled(self):
        self.user.app_role='VIEWER'
        self.cfg.accounting_contract_review_writes_enabled=False
        self.assertEqual(self.client.get(DETAIL).status_code,200)
        self.assertEqual(self.client.get(ATTENTION).status_code,200)
        self.assertFalse(routes.contract_review_allowed(self.user))

    def test_read_gates_and_scope_block_before_forwarding(self):
        for flag in ('accounting_contract_documents_enabled',):
            setattr(self.cfg,flag,False)
            self.assertEqual(self.client.get(ATTENTION).status_code,403)
            self.assertEqual(self.client.get(DETAIL).status_code,403)
            setattr(self.cfg,flag,True)
        for mode,eid,role in [('entra',24,'ADMIN'),('dev',2021,'ADMIN'),('entra',2021,'OPERATIONS')]:
            self.cfg.auth_mode,self.user.eid,self.user.app_role=mode,eid,role
            self.assertEqual(self.client.get(ATTENTION).status_code,403)
            self.assertEqual(self.client.get(DETAIL).status_code,403)
        self.assertEqual(self.requests,[])

    def test_invalid_request_and_non_get_never_read_upstream(self):
        for uri in (PREFIX+'/17/documents',PREFIX+'/17/documents?expectedRevision=0',
                    PREFIX+'/17/documents?expectedRevision=2147483648', PREFIX+'/9007199254740992/documents?expectedRevision=1'):
            self.assertEqual(self.client.get(uri).status_code,422)
        for path in (ATTENTION,DETAIL):
            self.assertEqual(self.client.post(path,json={}).status_code,405)
        self.assertEqual(self.requests,[])

    def test_stale_absent_and_revoked_remain_distinct(self):
        for status,reason in [(409,'accounting_contract_changed'),(404,'accounting_contract_not_found'),
                              (403,'project_setup_forbidden')]:
            self.response=(status,{'detail':reason})
            self.assertEqual(self.client.get(DETAIL).status_code,status)

    def test_broken_receipt_wrong_contract_revision_or_private_fields_stay_upstream(self):
        for broken in ({**RESULT,'revision':4},{**RESULT,'contractId':18},
                       {**RESULT,'documents':[{**DOC,'providerPath':'private-value'}]},
                       {**RESULT,'documents':[{**DOC,'name':'../test.pdf'}]},
                       {**RESULT,'documents':[{**DOC,'sha256':'bad'}]}):
            self.response=(200,broken)
            response=self.client.get(DETAIL)
            self.assertEqual(response.status_code,503)
            self.assertNotIn('private-value',response.text)

    def test_duplicate_alert_and_extra_fields_rejected(self):
        for broken in ([ITEM,ITEM], [{**ITEM,'supplierId':'private-value'}], [{**ITEM,'jobNumber':'11111'}]):
            self.response=(200,{'items':broken})
            self.assertEqual(self.client.get(ATTENTION).status_code,503)
