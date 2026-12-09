import unittest
from unittest.mock import patch
import httpx
import test_n6a_accounting_module as base
from backend.app import accounting_api as api

class AccountingSummaryTests(unittest.TestCase):
    session=base.AccountingModuleTests.session
    bid_access=base.AccountingModuleTests.bid_access
    def setUp(self):
        base.AccountingModuleTests.setUp(self)
        self.account_eid=2021;self.session()
        self.summary={'setupId':'cfe95e14-91aa-50f6-88fc-e11fd96650d5','cognitoEntryId':1202,'entryVersion':6,'jobName':'Synthetic','contractFlag':False,'verifiedFolderPath':'/Riggs/Synthetic'}
        self.read=self.stack.enter_context(patch.object(api,'_portal_read',return_value=httpx.Response(200,json=self.summary)))
    def test_signed_accounting_actor_uses_native_summary(self):
        r=self.client.get('/api/accounting/project-numbering/summary',headers={'X-Riggs-User-EID':'999'});self.assertEqual(r.status_code,200,r.text);self.assertEqual(r.json()['jobName'],'Synthetic');self.assertIs(r.json()['contractFlag'],False);self.assertEqual(r.headers['Cache-Control'],'private, no-store')
        self.read.assert_called_once_with('/v1/bid-log/accounting/numbering-project-summary',actor_eid=2021,actor_oid=base.OID)
    def test_wrong_actor_viewer_or_mutation_denied(self):
        self.account_role='VIEWER';self.assertEqual(self.client.get('/api/accounting/project-numbering/summary').status_code,403)
        self.account_role='ACCOUNTING';self.account_eid=42;self.session();self.assertEqual(self.client.get('/api/accounting/project-numbering/summary').status_code,403)
        self.assertEqual(self.client.post('/api/accounting/project-numbering/summary',json={}).status_code,405);self.read.assert_not_called()
    def test_other_identity_extra_data_and_unavailable_hold(self):
        for delta in ({'cognitoEntryId':966},{'setupId':base.OTHER},{'RawEntry':{}},{'contractFlag':'false'}):
            self.read.return_value=httpx.Response(200,json={**self.summary,**delta});self.assertEqual(self.client.get('/api/accounting/project-numbering/summary').status_code,503)
        self.read.return_value=httpx.Response(409,json={'detail':'project_setup_conflict'});self.assertEqual(self.client.get('/api/accounting/project-numbering/summary').status_code,503)
