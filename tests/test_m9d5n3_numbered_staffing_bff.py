import unittest
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4
import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend.app.unnumbered_project_editor import router
from backend.app.auth import get_current_user
from backend.app import data_api

JOB=91
TOKEN='A'*64

def command(**kw):return dict(operationId=str(uuid4()),expectedRevision=0,expectedSnapshot=TOKEN,action='ADD',resourceRole='FOREMAN',employeeEid=7,startDate='2027-02-03',endDate='2027-10-03')|kw

class NumberedBFFTests(unittest.TestCase):
    def setUp(self):
        self.user=SimpleNamespace(eid=176,app_role='ADMIN');app=FastAPI();app.include_router(router);app.dependency_overrides[get_current_user]=lambda:self.user
        self.client=TestClient(app,raise_server_exceptions=False);self.addCleanup(self.client.close)
        self.path=f'/api/project-setups/jis/numbered/{JOB}/field-team/plans';self.headers={'X-Riggs-Setup-Write':'1','Content-Type':'application/json'}
    def test_only_approved_roles_and_trusted_session(self):
        with patch.object(data_api,'request_setup_staffing',return_value={'canEdit':True}) as relay:
            for role in ('ADMIN','OPERATIONS','MANAGEMENT_ADMIN'):
                self.user.app_role=role;body=command()
                self.assertEqual(self.client.get(self.path).status_code,200);relay.assert_called_once_with(actor_eid=176,job_id=JOB);relay.reset_mock()
                self.assertEqual(self.client.patch(self.path,json=body,headers=self.headers).status_code,200);relay.assert_called_once_with(actor_eid=176,job_id=JOB,body=body);relay.reset_mock()
            for role in ('VIEWER','ACCOUNTING',''):
                self.user.app_role=role
                self.assertEqual(self.client.get(self.path).status_code,403)
                self.assertEqual(self.client.patch(self.path,json=command(),headers=self.headers).status_code,403)
            relay.assert_not_called()
    def test_origin_and_exact_body(self):
        with patch.object(data_api,'request_setup_staffing') as relay:
            self.assertEqual(self.client.patch(self.path,json=command()).status_code,403)
            for extra in [dict(actorEid=176),dict(jobListId=JOB),dict(expectedSnapshot='bad'),dict(startDate=None)]:
                self.assertEqual(self.client.patch(self.path,json=command(**extra),headers=self.headers).status_code,422)
            protected='/api/project-setups/jis/numbered/24/field-team/plans'
            self.assertEqual(self.client.get(protected).status_code,404)
            self.assertEqual(self.client.patch(protected,json=command(),headers=self.headers).status_code,404)
            relay.assert_not_called()
    def test_transport_checks_real_identity_and_protects_job24(self):
        body=command();client=Mock()
        receipt=dict(jobListId=JOB,operationId=body['operationId'],revision=1,scheduleId=113,replayed=False,snapshotToken='B'*64)
        client.request.return_value=httpx.Response(200,json=receipt)
        with patch.object(data_api,'_get_http_client',return_value=client),patch.object(data_api,'_request_headers',return_value={'fixture':'header'}):
            for job in (24,0,True):
                with self.assertRaises(data_api.DataAPIRequestRejected):data_api.request_setup_staffing(actor_eid=176,job_id=job,body=body)
            client.request.assert_not_called()
            self.assertEqual(data_api.request_setup_staffing(actor_eid=176,job_id=JOB,body=body),receipt)
            client.request.assert_called_once_with('PATCH',f'/v1/project-setups/jis/numbered/{JOB}/field-team/plans',json=body,headers={'fixture':'header'})
            for override in (dict(jobListId=92),dict(snapshotToken='bad'),dict(setupId=str(uuid4())),dict(revision=0),dict(scheduleId=0)):
                client.request.return_value=httpx.Response(200,json=receipt|override)
                with self.assertRaises(data_api.DataAPIInvalidResponse):data_api.request_setup_staffing(actor_eid=176,job_id=JOB,body=body)
