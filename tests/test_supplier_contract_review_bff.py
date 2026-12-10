"""Exercise the portal's real routes, model validation, and Data API adapter with a mock transport."""
import json
import unittest
from contextlib import ExitStack
from types import SimpleNamespace
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.app import accounting_api as api, accounting_routes as routes
from backend.app.config import Settings

ORIGIN = 'https://portal.example.test'
WRITE = {'Origin': ORIGIN, 'X-Riggs-Accounting-Write': '1'}
PATH = '/api/accounting/contracts/875/review'
BODY = dict(requestId='cdd34707-b4ba-4b98-a703-f0a503f5dd9c', expectedRevision=4, confirmReview=True)


class ContractReviewRoutes(unittest.TestCase):
    def setUp(self):
        self.user = SimpleNamespace(eid=2021, app_role='ACCOUNTING', entra_object_id='1ab12b64-1375-4b96-aef2-3626b9b04271')
        self.cfg = Settings(_env_file=None, auth_mode='entra', entra_redirect_uri=ORIGIN+'/callback',
                            accounting_projects_enabled=True, accounting_module_enabled=True,
                            accounting_contracts_enabled=True, accounting_contract_review_writes_enabled=True, accounting_contract_documents_enabled=True,
                            accounting_data_api_client_token='test-accounting',
                            accounting_data_api_cf_access_client_id='test-client',
                            accounting_data_api_cf_access_client_secret='test-only',
                            data_api_client_token='test-portal',data_api_cf_access_client_id='portal-id',data_api_cf_access_client_secret='portal-secret')
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.requests = []
        self.response = (200, dict(contractId=875, requestId=BODY['requestId'], revision=5,
                                   replayed=False, needsAccountingReview=False))

        def handle(request):
            self.requests.append(request)
            return httpx.Response(self.response[0], json=self.response[1])

        transport = self.stack.enter_context(httpx.Client(base_url='https://api.example.test',
                                                          transport=httpx.MockTransport(handle)))
        self.stack.enter_context(patch.object(api, '_get_http_client', return_value=transport))
        for module in (api, routes, api.shared_transport):
            self.stack.enter_context(patch.object(module, 'settings', self.cfg))
        app = FastAPI()
        app.include_router(routes.router)
        app.dependency_overrides[routes.get_current_user] = lambda: self.user
        self.client = self.stack.enter_context(TestClient(app, base_url=ORIGIN))

    def post(self, **changes):
        return self.client.post(PATH, json={**BODY, **changes}, headers=WRITE)

    def test_normal_entry_and_exact_delta(self):
        for delta in ({}, {'contractAmount':None}, {'contractAmount':'123456789012345.6789'}, {'contractStatus':'VOID'}):
            with self.subTest(delta=delta):
                response = self.post(**delta)
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json(), self.response[1])
                self.assertIn('no-store', response.headers['Cache-Control'])
                upstream = self.requests[-1]
                self.assertEqual(upstream.headers['X-Riggs-Actor-Entra-OID'],self.user.entra_object_id)
                self.assertEqual(upstream.url.path, '/v1/bid-log/accounting/contracts/875/review')
                self.assertEqual(json.loads(upstream.content), {**BODY, **delta})
                self.assertEqual(upstream.headers['X-Riggs-User-EID'], '2021')
                self.assertEqual(upstream.headers['X-Riggs-Client-Token'], 'test-portal')

    def test_viewer_dev_wrong_actor_and_disabled(self):
        for mode, role, actor, enabled in [('entra','VIEWER',2021,True),('dev','ADMIN',2021,True),
                ('entra','ACCOUNTING',42,True),('entra','ADMIN',2021,False)]:
            with self.subTest(mode=mode, role=role, actor=actor, enabled=enabled):
                self.cfg.auth_mode, self.user.app_role, self.user.eid = mode, role, actor
                self.cfg.accounting_contract_review_writes_enabled = enabled
                self.assertEqual(self.post().status_code, 403)
        self.assertFalse(self.requests)

    def test_origin_and_untrusted_body(self):
        for headers in ({}, {**WRITE, 'Origin':'https://other.example.test'}):
            self.assertEqual(self.client.post(PATH,json=BODY,headers=headers).status_code,403)
        for delta in ({'actorEid':2021}, {'confirmReview':False}, {'contractAmount':11.25},
                      {'contractStatus':None}, {'contractStatus':'No Contract Required'}):
            self.assertEqual(self.post(**delta).status_code, 422)
        self.assertFalse(self.requests)

    def test_upstream_statuses_and_replay(self):
        self.response[1]['replayed'] = True
        self.assertTrue(self.post().json()['replayed'])
        for code, detail, expected in [(403,'accounting_contract_review_writes_disabled',403),
                    (403,'project_setup_forbidden',403),(409,'project_setup_conflict',409),
                    (404,'accounting_contracts_disabled',404),(503,'sql_unavailable',503)]:
            self.response = (code, {'detail':detail})
            self.assertEqual(self.post().status_code,expected)

    def test_mismatched_or_invalid_receipt(self):
        base = self.response[1]
        for delta in ({'contractId':876}, {'requestId':'cdd34707-b4ba-4b98-a703-f0a503f5dd91'},
                      {'revision':6}, {'needsAccountingReview':True}, {'replayed':1}):
            self.response = (200, {**base, **delta})
            self.assertEqual(self.post().status_code,503)

    def test_list_capability_intersects_portal_eligibility(self):
        with patch.object(routes, 'get_accounting_contracts',
                          side_effect=lambda **_: {'items':[{'canReview':True}, {'canReview':False}]}):
            for role, enabled, allowed in [('ADMIN',True,True),('ADMIN',False,False),('VIEWER',True,False)]:
                self.user.app_role = role
                self.cfg.accounting_contract_review_writes_enabled = enabled
                rows = self.client.get('/api/accounting/contracts').json()['items']
                self.assertEqual([r['canReview'] for r in rows], [allowed, False])
