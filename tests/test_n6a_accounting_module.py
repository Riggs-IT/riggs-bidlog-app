"""N6A synthetic route/security tests: real FastAPI dependencies, no network/SQL.
Run on a disposable candidate. No test uses production identity or credentials.
"""
import base64
import json
import os
import time
import unittest
from contextlib import ExitStack
from unittest.mock import patch, Mock

import httpx
from fastapi import FastAPI, Depends, HTTPException
from fastapi.testclient import TestClient
from itsdangerous import TimestampSigner
from starlette.middleware.sessions import SessionMiddleware

from backend.app import auth as bid, accounting_auth as account, accounting_api as api, accounting_routes as routes
from backend.app.config import Settings
from backend.app.data_api import BidLogAccessUser, DataAPIUserNotFound, DataAPIUnavailable

OID='a1111111-1111-4111-8111-111111111111'
TENANT='a2222222-2222-4222-8222-222222222222'
OTHER='a3333333-3333-4333-8333-333333333333'
COOKIE='n6a_test_session'
SECRET='synthetic-not-a-production-secret'
ORIGIN='https://portal.example.test'
WRITE={'X-Riggs-Accounting-Write':'1','Origin':ORIGIN,'Content-Type':'application/json'}

class AccountingModuleTests(unittest.TestCase):
    def setUp(self):
        self.stack=ExitStack();self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.dict(os.environ, {
            "ACCOUNTING_MODULE_ENABLED": "false", "ACCOUNTING_CONTRACTS_ENABLED": "false"
        }))
        self.cfg=Settings(_env_file=None,auth_mode='entra',entra_tenant_id=TENANT,
            entra_client_id=OTHER,entra_client_secret='test-only',entra_redirect_uri=ORIGIN+'/api/auth/callback',
            session_secret=SECRET,accounting_ticket_writes_enabled=False,
            n6_accounting_review_enabled=True, data_api_client_token='test-bid',
            data_api_cf_access_client_id='bid-edge',data_api_cf_access_client_secret='bid-edge-secret',
            accounting_data_api_client_token='test-account',accounting_data_api_cf_access_client_id='account-edge',
            accounting_data_api_cf_access_client_secret='account-edge-secret')
        for mod in (bid,account,api,routes,api.shared_transport):self.stack.enter_context(patch.object(mod,'settings',self.cfg))
        self.bid_lookup=self.stack.enter_context(patch.object(bid,'resolve_bid_log_user',side_effect=DataAPIUserNotFound()))
        self.account_role='ACCOUNTING';self.account_eid=42;self.account_oid=OID;self.account_status=200
        self.requests=[]
        self.numbering_status={"setupId":"cfe95e14-91aa-50f6-88fc-e11fd96650d5","state":"ABSENT","operationId":None,"jobNumber":None,"draftRevision":None,"jobListId":None,"assignmentEnabled":False}
        def transport(req):
            self.requests.append(req)
            if req.url.path=='/v1/access/bid-log/accounting/resolve':
                if self.account_status!=200:return httpx.Response(self.account_status,json={'detail':'accounting_user_not_found'})
                return httpx.Response(200,json={'eid':self.account_eid,'itUserId':123,'displayName':'Synthetic User','entraObjectId':self.account_oid,'appRole':self.account_role})
            if req.url.path in {'/v1/bid-log/accounting/tickets','/v1/accounting/tickets'}:return httpx.Response(200,json=[])
            if req.url.path=='/v1/accounting/tickets/17' and req.method=='PATCH':return httpx.Response(200,json={'ticketTrackingId':17})
            if req.url.path=='/v1/accounting/tickets/sync':return httpx.Response(200,json={'status':'ok'})
            if req.url.path=='/v1/bid-log/accounting/numbering-review':return httpx.Response(200,json={'items':[],'assignmentEnabled':False,'providerVerifiedNow':False})
            if req.url.path=='/v1/bid-log/accounting/numbering-status':return httpx.Response(200,json=self.numbering_status)
            if req.url.path=='/v1/accounting/usage/heartbeat':return httpx.Response(200,json={'eid':self.account_eid})
            raise AssertionError(f'Unexpected synthetic call {req.method} {req.url.path}')
        upstream=httpx.Client(base_url='https://bridge.example.test',transport=httpx.MockTransport(transport));self.addCleanup(upstream.close)
        self.stack.enter_context(patch.object(api,'_get_http_client',return_value=upstream))
        app=FastAPI();app.add_middleware(SessionMiddleware,secret_key=SECRET,session_cookie=COOKIE,https_only=True)
        app.include_router(routes.router)
        @app.get('/bid-only')
        def bid_probe(user=Depends(bid.get_current_user)):return user.to_public_dict()
        self.client=TestClient(app,base_url=ORIGIN);self.addCleanup(self.client.close)
        self.session()
    def session(self, **overrides):
        data={'entra_identity':{'oid':OID,'tid':TENANT},'session_revision':self.cfg.session_revision,
              'last_activity_at':int(time.time()),'portal_principal':[self.account_eid,123,OID]}
        data.update(overrides)
        signed=TimestampSigner(SECRET).sign(base64.b64encode(json.dumps(data).encode())).decode()
        self.client.cookies.clear()
        self.client.cookies.set(COOKIE,signed)
    def bid_access(self,eid=42,role='OPERATIONS'):
        self.bid_lookup.side_effect=None
        self.bid_lookup.return_value=BidLogAccessUser(eid,123,'Synthetic User',None,OID,role,'PM',False,None)
    def test_accounting_only_cannot_read_bid(self):
        me=self.client.get('/api/accounting/me');self.assertEqual(me.status_code,200,me.text);self.assertFalse(me.json()['canViewBidLog']);self.assertEqual(me.json()['appRole'],'ACCOUNTING');self.assertEqual(self.client.get('/bid-only').status_code,403)
        self.assertEqual(self.client.get('/api/accounting/tickets').status_code,200)
    def test_dual_access_keeps_roles_independent(self):
        self.bid_access();self.assertTrue(self.client.get('/api/accounting/me').json()['canViewBidLog']);self.assertEqual(self.client.get('/bid-only').json()['appRole'],'OPERATIONS')
    def test_administration_launcher_permission_is_the_existing_pinned_identity(self):
        self.account_eid=2021
        self.cfg.admin_owner_entra_object_id=OID
        self.session()
        self.assertFalse(self.client.get('/api/accounting/me').json()['canViewAdministration'])
        self.bid_access(eid=2021,role='ADMIN')
        self.assertTrue(self.client.get('/api/accounting/me').json()['canViewAdministration'])
        self.cfg.admin_owner_entra_object_id=OTHER
        self.assertFalse(self.client.get('/api/accounting/me').json()['canViewAdministration'])
        self.cfg.admin_owner_entra_object_id=OID
        self.bid_access(eid=2021,role='OPERATIONS')
        self.assertFalse(self.client.get('/api/accounting/me').json()['canViewAdministration'])

    def test_bid_only_no_accounting_access(self):
        self.bid_access();self.account_status=404
        self.assertEqual(self.client.get('/api/accounting/tickets').status_code,403);self.assertEqual(self.client.get('/bid-only').status_code,200)
        self.assertEqual([x.url.path for x in self.requests],['/v1/access/bid-log/accounting/resolve'])
    def test_native_profile_works_with_legacy_disabled_environment(self):
        response = self.client.get('/api/accounting/me')
        self.assertEqual(response.status_code, 200, response.text)
        self.assertTrue(response.json()['contractsEnabled'])
        self.assertEqual([r.url.path for r in self.requests], ['/v1/access/bid-log/accounting/resolve'])
    def test_native_ticket_reads_need_no_second_credential_but_writes_still_do(self):
        self.cfg.accounting_ticket_writes_enabled=True
        for token in ('',self.cfg.data_api_client_token):
            self.cfg.accounting_data_api_client_token=token
            self.assertEqual(self.client.get('/api/accounting/tickets').status_code,200)
            req=self.requests[-1]
            self.assertEqual(req.url.path,'/v1/bid-log/accounting/tickets')
            self.assertEqual(req.headers['X-Riggs-Client-Token'],'test-bid')
            self.assertEqual(req.headers['X-Riggs-User-EID'],'42')
            self.assertEqual(req.headers['X-Riggs-Actor-Entra-OID'],OID)
            self.assertEqual(self.client.patch('/api/accounting/tickets/17',headers=WRITE,json={'ticketStatus':'PENDING','expectedRowVersion':'0000000000000001'}).status_code,503)
        self.assertFalse(any(x.method=='PATCH' for x in self.requests))
    def test_domain_outage_does_not_clear_bid_cookie(self):
        self.bid_access();self.account_status=503
        self.assertEqual(self.client.get('/api/accounting/tickets').status_code,503);self.assertEqual(self.client.get('/bid-only').status_code,200)
    def test_wrong_identity_pin_or_oid_denied(self):
        self.account_eid=43
        self.assertEqual(self.client.get('/api/accounting/tickets').status_code,403)
        self.account_eid=42;self.account_oid=OTHER
        self.assertEqual(self.client.get('/api/accounting/tickets').status_code,502)
    def test_invalid_tenant_stale_session_and_missing_pin(self):
        self.session(entra_identity={'oid':OID,'tid':OTHER});self.assertEqual(self.client.get('/api/accounting/tickets').status_code,403);self.assertFalse(self.requests)
        self.session(session_revision='stale');self.assertEqual(self.client.get('/api/accounting/tickets').status_code,401)
        self.session(portal_principal=None);self.assertEqual(self.client.get('/api/accounting/tickets').status_code,401)
    def test_inactive_session_not_revived_by_heartbeat(self):
        self.session(last_activity_at=int(time.time())-self.cfg.session_idle_timeout_seconds-1)
        response=self.client.post('/api/accounting/usage/heartbeat',headers=WRITE,json={'usageSessionId':OTHER,'clientActive':True})
        self.assertEqual(response.status_code,401);self.assertFalse(self.requests)
    def test_viewer_read_only_even_when_write_enabled(self):
        self.cfg.accounting_ticket_writes_enabled=True;self.account_role='VIEWER'
        self.assertFalse(self.client.get('/api/accounting/me').json()['ticketWritesEnabled'])
        for path,method,body in [('/tickets/17','PATCH',{'ticketStatus':'PENDING','expectedRowVersion':'0000000000000001'}),('/tickets/sync','POST',{}),('/tickets/manual','POST',{'ticketDate':'2026-01-01','jobNumber':'01','jobName':'Synthetic'})]:
            self.assertEqual(self.client.request(method,'/api/accounting'+path,headers=WRITE,json=body).status_code,403)
        self.assertTrue(all(x.url.path=='/v1/access/bid-log/accounting/resolve' for x in self.requests))
    def test_ticket_write_gate_origin_and_revision(self):
        payload={'ticketStatus':'PENDING','expectedRowVersion':'0000000000000001'}
        self.assertEqual(self.client.patch('/api/accounting/tickets/17',headers=WRITE,json=payload).status_code,403)
        self.cfg.accounting_ticket_writes_enabled=True
        self.assertEqual(self.client.patch('/api/accounting/tickets/17',json=payload).status_code,403)
        self.assertEqual(self.client.patch('/api/accounting/tickets/17',headers={**WRITE,'Origin':'https://other.example.test'},json=payload).status_code,403)
        self.assertEqual(self.client.patch('/api/accounting/tickets/17',headers=WRITE,json={'ticketStatus':'PENDING'}).status_code,422)
        self.assertFalse(any(x.method=='PATCH' for x in self.requests))
    def test_server_actor_and_accounting_credential_only(self):
        self.cfg.accounting_ticket_writes_enabled=True
        self.session(delegated_session_id='bid-only-handle',delegated_actor_eid=42)
        response=self.client.patch('/api/accounting/tickets/17',headers={**WRITE,'X-Riggs-User-EID':'999','X-Riggs-Client-Token':'browser-token'},json={'ticketStatus':'PENDING','expectedRowVersion':'0000000000000001'})
        self.assertEqual(response.status_code,200,response.text)
        req=self.requests[-1];self.assertEqual(req.method,'PATCH');self.assertEqual(req.headers['X-Riggs-User-EID'],'42');self.assertEqual(req.headers['X-Riggs-Client-Token'],'test-account');self.assertEqual(req.headers['CF-Access-Client-Id'],'account-edge');self.assertNotIn('X-Riggs-Delegated-Session',req.headers)
    def test_live_role_revocation_rechecked(self):
        self.cfg.accounting_ticket_writes_enabled=True
        self.assertTrue(self.client.get('/api/accounting/me').json()['ticketWritesEnabled']);self.account_role='VIEWER'
        self.assertEqual(self.client.patch('/api/accounting/tickets/17',headers=WRITE,json={'ticketStatus':'PENDING','expectedRowVersion':'0000000000000001'}).status_code,403)
    def test_numbering_review_exact_actor_no_assign_route(self):
        self.assertEqual(self.client.get('/api/accounting/project-numbering/review').status_code,403)
        self.account_eid=2021;self.session()
        result=self.client.get('/api/accounting/project-numbering/review',params={'proposedJobNumber':'00042'});self.assertEqual(result.status_code,200,result.text);self.assertFalse(result.json()['assignmentEnabled']);self.assertEqual(self.requests[-1].url.params['proposedJobNumber'],'00042')
        self.assertEqual(self.client.post('/api/accounting/project-numbering/assign',headers=WRITE,json={}).status_code,404)
    def test_numbering_status_portal_token_actor_and_cache(self):
        self.account_eid=2021;self.session()
        url='/api/accounting/project-numbering/status'
        r=self.client.get(url,headers={'X-Riggs-User-EID':'999','X-Riggs-Client-Token':'browser-token'})
        self.assertEqual(r.status_code,200,r.text);self.assertEqual(r.json()['state'],'ABSENT');self.assertEqual(r.headers['cache-control'],'private, no-store')
        req=self.requests[-1];self.assertEqual(req.headers['X-Riggs-User-EID'],'2021');self.assertEqual(req.headers['X-Riggs-Client-Token'],'test-bid');self.assertEqual(req.headers['X-Riggs-Actor-Entra-OID'],OID)
        self.assertEqual(self.client.post(url,headers=WRITE,json={}).status_code,405)
    def test_numbering_status_viewer_nonpilot_and_revocation(self):
        url='/api/accounting/project-numbering/status'
        self.assertEqual(self.client.get(url).status_code,403)
        self.account_eid=2021;self.session();self.account_role='VIEWER'
        self.assertEqual(self.client.get(url).status_code,403)
        self.account_role='ACCOUNTING';self.account_status=404
        self.assertEqual(self.client.get(url).status_code,403)
        self.assertTrue(all(x.url.path=='/v1/access/bid-log/accounting/resolve' for x in self.requests))
    def test_numbering_status_invalid_and_unverified_identity(self):
        self.account_eid=2021;self.session();base=self.numbering_status
        for delta in ({'assignmentEnabled':True},{'jobListId':24},{'state':'PROMOTED_QA'},{'setupId':OTHER},{'intent':{}}):
            self.numbering_status={**base,**delta}
            self.assertEqual(self.client.get('/api/accounting/project-numbering/status').status_code,503)
    def test_numbering_status_promoted_independent_of_queue(self):
        self.account_eid=2021;self.session()
        self.numbering_status.update(state='PROMOTED',jobNumber='00042',operationId=OTHER,draftRevision=2,jobListId=7654321)
        r=self.client.get('/api/accounting/project-numbering/status');self.assertEqual(r.status_code,200,r.text);self.assertEqual(r.json()['jobListId'],7654321)
    def test_login_resolution_and_conflict(self):
        ident={'oid':OID,'tid':TENANT}
        user=account.login_accounting_user(ident,None,HTTPException(403,'bid_log_user_not_authorized'))
        self.assertEqual(user.app_role,'ACCOUNTING')
        self.assertIsNotNone(account.login_accounting_user(ident,None,HTTPException(503,'sql_unavailable')))
        with self.assertRaises(HTTPException):account.login_accounting_user(ident,None,HTTPException(403,'bid_log_identity_conflict'))
        self.bid_access(eid=43);different=bid.resolve_entra_user(ident)
        with self.assertRaises(HTTPException):account.login_accounting_user(ident,different,None)
    def test_unknown_role_rejected_and_no_access(self):
        self.account_role='OPERATIONS';self.assertEqual(self.client.get('/api/accounting/tickets').status_code,502)
    def test_same_origin_header_on_usage(self):
        data={'usageSessionId':OTHER,'clientActive':False,'currentPage':'Project Numbering'}
        self.assertEqual(self.client.post('/api/accounting/usage/heartbeat',json=data).status_code,403)
        self.assertEqual(self.client.post('/api/accounting/usage/heartbeat',headers=WRITE,json=data).status_code,200)
        req=self.requests[-1];self.assertEqual(req.url.path,'/v1/accounting/usage/heartbeat');self.assertFalse(json.loads(req.content)['clientActive'])

if __name__=='__main__':unittest.main()
