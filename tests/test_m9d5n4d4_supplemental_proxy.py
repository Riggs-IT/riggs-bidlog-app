import unittest
from unittest.mock import patch
from pathlib import Path
import httpx
from backend.app import data_api

class Tests(unittest.TestCase):
    def setUp(self):
        self.body={'operationId':'09000000-0000-4000-8000-000000000001','expectedRevision':1,'expectedEntryId':1201,'expectedVersion':9,'expectedSupplementalRevision':'A'*16,'changes':{'primaryConcreteAmount':'999999999999999.9999','architectLookupId':None}}
        self.result={'result':'SQL_SAVED','jobListId':777,'jobNumber':'30001','cognitoEntryId':1201,'queuedSync':['COGNITO'],'changedFields':['primaryConcreteAmount','architectLookupId'],'supplementalAuthority':{'mode':'SQL','revision':'B'*16,'values':{'primaryConcreteAmount':'999999999999999.9999','architectLookupId':None,**{f'field{i}':None for i in range(40)}}}}
    def request(self,result,body=None):
        with patch.object(data_api,'_get_http_client') as client,patch.object(data_api,'_request_headers',return_value={'X-Riggs-User-EID':'176'}):
            client.return_value.request.return_value=httpx.Response(200,json=result)
            r=data_api.request_numbered_project_editor(actor_eid=176,job_id=777,body=self.body if body is None else body)
            return r,client.return_value.request.call_args
    def test_exact_decimal_and_clear_forwarded(self):
        r,call=self.request(self.result);self.assertEqual(r,self.result);self.assertEqual(call.args,('PATCH','/v1/project-setups/jis/numbered/777'));self.assertEqual(call.kwargs['json'],self.body)
    def test_bad_receipts_hold(self):
        for bad in ({**self.result,'result':'VERIFIED'},{**self.result,'cognitoEntryId':966},{**self.result,'jobListId':778},{**self.result,'changedFields':['unexpected']},{**self.result,'queuedSync':['SHAREPOINT']},{**self.result,'supplementalAuthority':dict(self.result['supplementalAuthority'],revision='A'*16)}):
            with self.subTest(bad=bad),self.assertRaises(data_api.DataAPIInvalidResponse):self.request(bad)
    def test_legacy_downgrade_not_accepted(self):
        body=dict(self.body);body.pop('expectedSupplementalRevision')
        legacy={'result':'VERIFIED','detail':{'externalState':'NUMBERED','jobListId':777,'jobNumber':'30001','setupId':None,'cognitoEntryId':1201}}
        self.assertEqual(self.request(legacy,body)[0],legacy)
        with self.assertRaises(data_api.DataAPIInvalidResponse):self.request(legacy)
        with self.assertRaises(data_api.DataAPIInvalidResponse):self.request(self.result,body)
    def test_separate_numbered_request_only(self):
        source=(Path(__file__).resolve().parents[1]/'backend/app/unnumbered_project_editor.py').read_text();self.assertIn('class NumberedSaveRequest(SaveRequest)',source);self.assertIn('body: NumberedSaveRequest,user: CurrentUser=Depends(numbered_writer)',source);self.assertIn('exclude_none=True',source)
