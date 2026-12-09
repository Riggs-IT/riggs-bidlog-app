"""Uses the existing Accounting cookie and mock upstream harness."""
import unittest
from unittest.mock import patch
import test_n6a_accounting_module as base
WRITE=base.WRITE
from backend.app import accounting_routes as routes
from backend.app.project_numbering_contract import review_allowed
from types import SimpleNamespace

BODY=dict(jobNumber='00042',expectedRevision=0,operationId='1299a98e-5b71-4b8b-ac89-8d0e2762c491',reviewState='FOLLOW_UP',followUpDate='2026-12-05',notes='Check receipt')
class ProjectsTests(unittest.TestCase):
    session=base.AccountingModuleTests.session
    bid_access=base.AccountingModuleTests.bid_access
    def setUp(self):
        base.AccountingModuleTests.setUp(self);self.cfg.accounting_projects_enabled=True
        self.read=self.stack.enter_context(patch.object(routes,'get_accounting_projects',return_value={'items':[]}))
        self.save=self.stack.enter_context(patch.object(routes,'save_accounting_retention_review',return_value={'jobListId':123,'revision':1,'operationId':BODY['operationId'],'replayed':False}))
    def test_projects_accounting_only(self):
        self.assertEqual(self.client.get('/api/accounting/projects').status_code,200);self.read.assert_called_once_with(actor_eid=42,actor_oid=base.OID)
        self.assertEqual(self.client.get('/bid-only').status_code,403)
    def test_projects_viewer_can_read_not_write(self):
        self.account_role='VIEWER';self.cfg.accounting_project_followup_writes_enabled=True
        self.assertEqual(self.client.get('/api/accounting/projects').status_code,200)
        self.assertEqual(self.client.post('/api/accounting/projects/123/retention-review',json=BODY,headers=WRITE).status_code,403);self.save.assert_not_called()
    def test_projects_gate_and_revocation(self):
        self.cfg.accounting_projects_enabled=False;self.assertEqual(self.client.get('/api/accounting/projects').status_code,200)
        self.cfg.accounting_project_followup_writes_enabled=True;self.assertEqual(self.client.post('/api/accounting/projects/123/retention-review',json=BODY,headers=WRITE).status_code,403);self.save.assert_not_called()
        self.read.reset_mock();self.account_status=404;self.assertEqual(self.client.get('/api/accounting/projects').status_code,403);self.read.assert_not_called()
    def test_projects_write_gate(self):
        self.assertEqual(self.client.post('/api/accounting/projects/123/retention-review',json=BODY,headers=WRITE).status_code,403);self.save.assert_not_called()
    def test_projects_write_origin_and_actor(self):
        self.cfg.accounting_project_followup_writes_enabled=True
        self.assertEqual(self.client.post('/api/accounting/projects/123/retention-review',json=BODY).status_code,403)
        self.assertEqual(self.client.post('/api/accounting/projects/123/retention-review',json={**BODY,'actorEid':1},headers=WRITE).status_code,422)
        r=self.client.post('/api/accounting/projects/123/retention-review',json=BODY,headers=WRITE);self.assertEqual(r.status_code,403,r.text);self.save.assert_not_called();self.assertFalse(self.client.get('/api/accounting/me').json()['projectFollowupWritesEnabled'])
    def test_projects_dev_preview_only(self):
        user=SimpleNamespace(eid=2021,app_role='ADMIN');self.cfg.auth_mode='dev';self.cfg.accounting_project_followup_writes_enabled=True
        self.assertFalse(routes.projects_allowed(user));self.assertFalse(review_allowed(self.cfg,user))
        self.cfg.accounting_projects_dev_read_enabled=True;self.assertTrue(routes.projects_allowed(user));self.assertTrue(review_allowed(self.cfg,user));self.assertFalse(routes.project_writes_allowed(user))
        self.cfg.app_env='production';self.assertFalse(routes.projects_allowed(user));self.assertFalse(review_allowed(self.cfg,user))
