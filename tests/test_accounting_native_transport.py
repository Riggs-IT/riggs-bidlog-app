"""Synthetic portal transport tests; no real user credentials or network."""
import unittest
from unittest.mock import patch
import httpx
from backend.app import accounting_api as api
from backend.app.config import Settings
OID='a1111111-1111-4111-8111-111111111111'
NATIVE='/v1/bid-log/accounting/tickets'
LEGACY='/v1/accounting/tickets'

class NativeTransportTests(unittest.TestCase):
    def setUp(self):
        self.cfg=Settings(_env_file=None,auth_mode='entra',data_api_client_token='portal-test',data_api_cf_access_client_id='portal-id',data_api_cf_access_client_secret='portal-secret',accounting_data_api_client_token='account-test',accounting_data_api_cf_access_client_id='account-id',accounting_data_api_cf_access_client_secret='account-secret')
        self.requests=[];self.status=200;self.payload=[]
        def respond(req):
            self.requests.append(req)
            if req.url.path==NATIVE:return httpx.Response(self.status,json=self.payload)
            return httpx.Response(200,json=[])
        self.client=httpx.Client(base_url='https://example.invalid',transport=httpx.MockTransport(respond));self.addCleanup(self.client.close)
        for mod in (api,api.shared_transport):
            p=patch.object(mod,'settings',self.cfg);p.start();self.addCleanup(p.stop)
        p=patch.object(api,'_get_http_client',return_value=self.client);p.start();self.addCleanup(p.stop)
    def read(self):return api.get_accounting_tickets(actor_eid=42,actor_oid=OID,from_date='2026-12-01',include_voided=True)
    def test_native_path_and_principal(self):
        self.cfg.accounting_data_api_client_token=''
        self.assertEqual(self.read(),[])
        req=self.requests[0];self.assertEqual(req.url.path,NATIVE);self.assertEqual(req.headers['X-Riggs-Actor-Entra-OID'],OID);self.assertEqual(req.headers['X-Riggs-User-EID'],'42');self.assertEqual(req.headers['X-Riggs-Client-Token'],'portal-test');self.assertEqual(req.url.params['fromDate'],'2026-12-01');self.assertEqual(req.url.params['includeVoided'],'true')
    def test_only_local_missing_route_fallback(self):
        self.status=404;self.payload={'detail':'Not Found'};self.cfg.auth_mode='dev'
        self.assertEqual(self.read(),[])
        self.assertEqual([r.url.path for r in self.requests],[NATIVE,LEGACY]);self.assertEqual(self.requests[-1].headers['X-Riggs-Client-Token'],'account-test')
    def test_no_fallback_in_entra_or_production(self):
        self.status=404;self.payload={'detail':'Not Found'}
        for mode,env in [('entra','development'),('dev','production')]:
            self.cfg.auth_mode=mode;self.cfg.app_env=env;self.requests.clear()
            with self.assertRaises(api.DataAPIError):self.read()
            self.assertEqual([r.url.path for r in self.requests],[NATIVE])
    def test_no_local_fallback_for_business_denials(self):
        self.cfg.auth_mode='dev'
        for status,detail in [(403,'portal_accounting_forbidden'),(401,'invalid_client'),(503,'sql_unavailable'),(404,'accounting_ticket_not_found')]:
            self.status=status;self.payload={'detail':detail};self.requests.clear()
            with self.assertRaises(api.DataAPIError):self.read()
            self.assertEqual([r.url.path for r in self.requests],[NATIVE])
    def test_invalid_principal_rejected_before_io(self):
        for eid,oid in [(0,OID),(42,'bad'),(True,OID)]:
            with self.assertRaises(api.DataAPIConfigurationError):api.get_accounting_tickets(actor_eid=eid,actor_oid=oid)
        self.assertFalse(self.requests)
    def test_no_legacy_secret_borrowing_for_write(self):
        self.cfg.accounting_data_api_client_token=self.cfg.data_api_client_token
        with self.assertRaises(api.DataAPIConfigurationError):api._request_headers(include_service_auth=True,actor_eid=42)
