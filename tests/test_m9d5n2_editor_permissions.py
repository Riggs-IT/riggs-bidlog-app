"""Ordinary project access is independent from draft authoring; no live I/O."""
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch
from uuid import uuid4
from fastapi import FastAPI
from fastapi.testclient import TestClient
from backend.app import data_api, project_setup_authoring, project_additional_members, unnumbered_project_editor
from backend.app.auth import get_current_user

SID='b83c8aa6-558b-545e-8bf8-7779236745f8'
BASE='/api/project-setups/jis/'+SID
HEADER={'X-Riggs-Setup-Write':'1','X-Riggs-User-EID':'2021'}

class Permissions(TestCase):
    def setUp(self):
        self.user=SimpleNamespace(eid=701,app_role='OPERATIONS')
        app=FastAPI()
        for module in (project_setup_authoring,project_additional_members,unnumbered_project_editor):app.include_router(module.router)
        app.dependency_overrides[get_current_user]=lambda:self.user
        self.client=TestClient(app,raise_server_exceptions=False);self.addCleanup(self.client.close)

    def test_supported_edit_routes_role_matrix(self):
        op=str(uuid4());common=dict(operationId=op,expectedRevision=2)
        requests=[('PATCH',BASE,common|dict(expectedEntryId=1199,expectedVersion=19,changes={'scope':'Synthetic'}),data_api,'request_unnumbered_project_editor'),
                  ('PATCH',BASE+'/metrics',common|dict(setSquareFootage=True,setCubicYards=False,squareFootage='0'),data_api,'request_unnumbered_project_metrics'),
                  ('PATCH',BASE+'/field-team/plans',common|dict(action='ADD',resourceRole='SUPER',employeeEid=7,startDate='2027-01-01',endDate='2027-01-02'),data_api,'request_setup_staffing'),
                  ('PUT',BASE+'/additional-members',common|dict(memberITUserIds=[11]),unnumbered_project_editor,'_roster_bridge'),
                  ('PUT',BASE+'/external-team',common|dict(contacts=[]),data_api,'request_project_external_team'),
                  ('PUT','/api/active-projects/561/additional-members',common|dict(memberITUserIds=[11]),project_additional_members,'_bridge')]
        for role,eid in [('ADMIN',701),('OPERATIONS',702),('MANAGEMENT_ADMIN',703),('VIEWER',704),('UNKNOWN',705)]:
            self.user=SimpleNamespace(eid=eid,app_role=role)
            for method,path,body,module,name in requests:
                with self.subTest(role=role,path=path),patch.object(module,name,return_value={}) as relay:
                    r=self.client.request(method,path,json=body,headers=HEADER)
                    allowed=role in {'ADMIN','OPERATIONS','MANAGEMENT_ADMIN'}
                    self.assertEqual(r.status_code,200 if allowed else 403)
                    if not allowed:relay.assert_not_called();continue
                    relay.assert_called_once()
                    if name in ('_bridge','_roster_bridge'):self.assertEqual(relay.call_args.args[2],eid)
                    else:self.assertEqual(relay.call_args.kwargs['actor_eid'],eid)

    def test_directory_mode_does_not_grant_draft_authoring(self):
        path='/api/project-setups/authoring/form206'
        with patch.object(data_api,'get_project_setup_form206_directory',return_value={}) as relay:
            self.assertEqual(self.client.get(path).status_code,403);relay.assert_not_called()
            self.assertEqual(self.client.get(path+'?projectEditor=true').status_code,200)
            relay.assert_called_once_with(actor_eid=701,project_editor=True)
        with patch.object(data_api,'start_initial_project_setup') as start:
            r=self.client.post('/api/project-setups/authoring/awards/101/start',json={'operationId':str(uuid4()),'expectedSourceVersion':'a'*64},headers=HEADER)
            self.assertEqual(r.status_code,403);start.assert_not_called()
        self.user.app_role='VIEWER'
        with patch.object(data_api,'get_project_setup_form206_directory') as relay:
            self.assertEqual(self.client.get(path+'?projectEditor=true').status_code,403);relay.assert_not_called()

    def test_bad_session_actor_denied(self):
        self.user.eid=0
        with patch.object(data_api,'request_unnumbered_project_editor') as relay:
            self.assertEqual(self.client.get(BASE).status_code,401);relay.assert_not_called()
