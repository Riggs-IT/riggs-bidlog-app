"""Exercise the scoped client contract edit through the Accounting portal and mock upstream HTTP."""
import json
import unittest
from test_accounting_award_clients_bff import client_row
import test_supplier_contract_review_bff as review

PATH='/api/accounting/contracts/875/client-edit'
ID=review.BODY['requestId']


class ClientEditTests(unittest.TestCase):
    def setUp(self):
        review.ContractReviewRoutes.setUp(self)
        self.cfg.accounting_award_clients_enabled=True
        self.cfg.accounting_award_client_edits_enabled=True
        self.response=(200,dict(contractId=875,requestId=ID,revision=5,replayed=False))

    def post(self,changes,**kwargs):
        body={'requestId':ID,'expectedRevision':4,'changes':changes}
        return self.client.post(PATH,json=body,headers=kwargs.pop('headers',review.WRITE),**kwargs)

    def test_forwards_only_explicit_fields_and_verified_actor(self):
        for delta in ({'retention':'10%'},{'retention':None},{'contractAmount':None},{'contractAmount':'0'}, {'contractStatus':'No Contract Required'},
                      {'contractStartDate':'2026-12-10','contractReceived':'2026-12-08','contractExecuted':None}):
            with self.subTest(delta=delta):
                res=self.post(delta,headers={**review.WRITE,'X-Riggs-User-EID':'42'})
                self.assertEqual(res.status_code,200,res.text)
                req=self.requests[-1]
                self.assertEqual(req.url.path,'/v1/bid-log/accounting/contracts/875/client-edit')
                self.assertEqual(json.loads(req.content)['changes'],delta)
                self.assertEqual(req.headers['X-Riggs-User-EID'],'2021')
                self.assertEqual(req.headers['X-Riggs-Client-Token'],'test-portal')

    def test_permissions_and_origin(self):
        for mode,role,eid,enabled in [('dev','ACCOUNTING',2021,True),('entra','VIEWER',2021,True),('entra','ADMIN',10,True),('entra','ADMIN',2021,False)]:
            self.cfg.auth_mode=mode
            self.user.app_role=role
            self.user.eid=eid
            self.cfg.accounting_award_client_edits_enabled=enabled
            self.assertEqual(self.post({'contractAmount':None}).status_code,403)
        self.cfg.accounting_award_client_edits_enabled=True
        self.assertEqual(self.post({'contractAmount':'0'},headers={}).status_code,403)
        self.assertEqual(self.post({'contractAmount':'0'},headers={**review.WRITE,'Origin':'https://other.invalid'}).status_code,403)
        self.cfg.accounting_award_clients_enabled=False
        self.assertEqual(self.post({'contractAmount':None}).status_code,403)
        self.assertFalse(self.requests)

    def test_invalid_changes_never_pass_to_service(self):
        for delta in ({},{'contractExecuted':'2025-02-29'},{'contractReceived':False},{'contractAmount':1},
                      {'contractStatus':'VOID'},{'contractStatus':None},{'jobNumber':'12345'},{'budget':False}):
            self.assertEqual(self.post(delta).status_code,422)
        self.assertFalse(self.requests)

    def test_replay_and_mismatched_receipts(self):
        receipt=self.response[1]
        self.response=(200,{**receipt,'replayed':True})
        self.assertTrue(self.post({'contractExecuted':None}).json()['replayed'])
        for delta in ({'contractId':7},{'revision':4},{'requestId':'65df9319-ff00-4f30-a6db-fbd7efa81aa2'},{'replayed':1}):
            self.response=(200,{**receipt,**delta})
            self.assertEqual(self.post({'contractExecuted':None}).status_code,503)
        for code,detail in [(409,'project_setup_conflict'),(403,'accounting_award_client_edits_disabled'),(404,'missing')]:
            self.response=(code,{'detail':detail})
            self.assertEqual(self.post({'contractAmount':None}).status_code,code)

    def test_list_requires_opt_in_and_db_writer_approval(self):
        def fetch(row,edits=True):
            result={'authority':'LEGACY_SNAPSHOT','items':[] if row is None else [row],'awardClientsIncluded':True}
            if edits: result['clientEditsIncluded']=True
            self.response=(200,result)
            return self.client.get('/api/accounting/contracts')
        res=fetch(client_row(canEditClient=True))
        self.assertEqual(res.status_code,200,res.text)
        self.assertTrue(res.json()['items'][0]['canEditClient'])
        self.assertEqual(dict(self.requests[-1].url.params),{'includeAwardClients':'true','includeClientEdits':'true'})
        self.assertNotIn('canEditClient',fetch(client_row()).json()['items'][0])
        self.assertEqual(fetch(None,edits=False).status_code,503)
        self.user.app_role='VIEWER'
        res=fetch(client_row(),edits=False)
        self.assertEqual(res.status_code,200)
        self.assertNotIn('canEditClient',res.json()['items'][0])
        self.assertEqual(dict(self.requests[-1].url.params),{'includeAwardClients':'true'})
        self.assertEqual(fetch(client_row(canEditClient=True)).status_code,503)
