"""Use the existing signed Entra session and fake upstream transport."""
from unittest import TestCase
from unittest.mock import patch
from types import SimpleNamespace
import test_n6a_accounting_module as base
from backend.app import accounting_routes as routes
from backend.app.project_numbering_contract import assignment_allowed, NumberingControl

BODY=dict(setupId='cfe95e14-91aa-50f6-88fc-e11fd96650d5',jobNumber='00042',expectedRevision=2,operationId='1299a98e-5b71-4b8b-ac89-8d0e2762c491')
URL='/api/accounting/project-numbering/requests'
class NumberingAdmissionTests(TestCase):
    session=base.AccountingModuleTests.session
    def setUp(self):
        base.AccountingModuleTests.setUp(self)
        self.account_eid=2021;self.session()
        self.receipt=dict(setupId=BODY['setupId'],jobNumber=BODY['jobNumber'],draftRevision=2,operationId=BODY['operationId'],state='RESERVED',jobListId=None,assignmentEnabled=False)
        self.send=self.stack.enter_context(patch.object(routes,'request_numbering',return_value=self.receipt))
        self.read=self.stack.enter_context(patch.object(routes,'get_numbering_control',return_value=dict(mode='APP',revision=2,journalState='ABSENT',legacyAllowed=False,assignmentEnabled=True)))
    def post(self,body=BODY,headers=base.WRITE):return self.client.post(URL,json=body,headers=headers)
    def test_gate_default_off(self):
        self.assertEqual(self.post().status_code,403);self.send.assert_not_called()
        self.assertFalse(self.client.get('/api/accounting/project-numbering/control').json()['assignmentEnabled'])
    def test_authorized_accounting_only_admission(self):
        self.cfg.n6_numbering_assignment_enabled=True
        r=self.post();self.assertEqual(r.status_code,202,r.text);self.assertEqual(r.json(),self.receipt)
        self.assertEqual(self.send.call_args.kwargs['actor_eid'],2021)
        self.assertEqual(self.send.call_args.kwargs['body'].model_dump(mode='json'),BODY)
        self.assertEqual(self.client.get('/bid-only').status_code,403)
    def test_viewer_revocation_and_wrong_actor(self):
        self.cfg.n6_numbering_assignment_enabled=True;self.account_role='VIEWER';self.assertEqual(self.post().status_code,403)
        self.account_role='ACCOUNTING';self.account_status=404;self.assertEqual(self.post().status_code,403)
        self.account_status=200;self.account_eid=42;self.session();self.assertEqual(self.post().status_code,403);self.send.assert_not_called()
    def test_origin_scope_and_extra_fields(self):
        self.cfg.n6_numbering_assignment_enabled=True
        self.assertEqual(self.post(headers={'Content-Type':'application/json'}).status_code,403)
        self.assertEqual(self.post(headers={**base.WRITE,'Origin':'https://wrong.example.test'}).status_code,403)
        self.assertEqual(self.post(body={**BODY,'actorEid':2021}).status_code,422)
        self.assertEqual(self.post(body={**BODY,'setupId':base.OTHER}).status_code,422)
        self.send.assert_not_called()
    def test_dev_cannot_assign_even_with_read_enabled(self):
        self.cfg.n6_numbering_assignment_enabled=True;self.cfg.auth_mode='dev';self.cfg.accounting_projects_enabled=True;self.cfg.accounting_projects_dev_read_enabled=True
        self.assertFalse(assignment_allowed(self.cfg,SimpleNamespace(eid=2021,app_role='ADMIN')))
    def test_bad_control_denied(self):
        with self.assertRaises(ValueError):NumberingControl(mode='LEGACY',revision=1,journalState='ISSP_ARMED',legacyAllowed=True,assignmentEnabled=False)
