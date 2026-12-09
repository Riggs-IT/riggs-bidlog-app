import unittest
from unittest.mock import patch
from pydantic import ValidationError
import httpx
from backend.app import data_api
from backend.app.project_jis_atomic_contract import AtomicJisProxyRequest,CORE_KEYS,SUPPLEMENTAL_KEYS

class Tests(unittest.TestCase):
    def setUp(self):
        self.body=dict(action='atomic_save',operationId='09000000-0000-4000-8000-000000000001',expectedEntryId=1201,expectedJobNumber='30001',expectedVersion=9,expectedCoreRevision='A'*64,expectedSupplementalRevision='A'*16,coreChanges={'surveyorITUserId':None},supplementalChanges={'primaryConcreteAmount':'999999999999999.9999'})
        self.receipt=dict(result='SQL_SAVED',jobListId=777,jobNumber='30001',cognitoEntryId=1201,operationId=self.body['operationId'],replayed=False,requiresRefresh=False,coreChangedFields=['surveyorITUserId'],supplementalChangedFields=['primaryConcreteAmount'],coreAuthority={'mode':'SQL','revision':'B'*64,'values':dict.fromkeys(CORE_KEYS)},supplementalAuthority={'mode':'SQL','revision':'B'*16,'values':dict.fromkeys(SUPPLEMENTAL_KEYS)|self.body['supplementalChanges']},cognitoOutboxId='9007199254740993',sharePointOutboxId='9007199254740994',acceptedAtUTC='2026-12-01T13:00:00')
    def request(self,result,**kwargs):
        with patch.object(data_api,'_get_http_client') as client,patch.object(data_api,'_request_headers',return_value={'X-Riggs-User-EID':'176'}):
            client.return_value.request.return_value=httpx.Response(200,json=result)
            r=data_api.request_numbered_atomic(actor_eid=176,job_id=777,**kwargs)
            return r,client.return_value.request.call_args
    def test_mixed_save_identity_and_exact_amount(self):
        r,call=self.request(self.receipt,body=self.body);self.assertEqual(r,self.receipt);self.assertEqual(call.args,('POST','/v1/project-setups/jis/numbered/777/atomic'));self.assertEqual(call.kwargs['json'],self.body)
        self.assertEqual(len(CORE_KEYS),18);self.assertEqual(len(SUPPLEMENTAL_KEYS),42)
    def test_receipt_path_only_and_missing_not_success(self):
        r,call=self.request(dict(result='RECEIPT_NOT_FOUND',jobListId=777,operationId=self.body['operationId']),body=self.body,receipt=True);self.assertEqual(call.args[1],'/v1/project-setups/jis/numbered/777/atomic/receipt');self.assertEqual(r['result'],'RECEIPT_NOT_FOUND')
        with self.assertRaises(data_api.DataAPIInvalidResponse):self.request(self.receipt,body=self.body,receipt=True)
        r,_=self.request(self.receipt|dict(replayed=True,requiresRefresh=True),body=self.body,receipt=True);self.assertTrue(r['requiresRefresh'])
    def test_status_not_mutation(self):
        status=dict(jobListId=777,jobNumber='30001',cognitoEntryId=1201,coreRevision='A'*64,supplementalRevision='B'*16,syncPending=True,saveBlocked=False,canEdit=True)
        r,call=self.request(status);self.assertEqual(r,status);self.assertEqual(call.args,('GET','/v1/project-setups/jis/numbered/777/atomic/status'))
    def test_invalid_receipts_and_input(self):
        for bad in ({'jobListId':778},{'cognitoEntryId':966},{'operationId':'x'},{'coreChangedFields':['unknown']},{'cognitoOutboxId':9},{'replayed':True},{'result':'VERIFIED'},{'sharePointOutboxId':None}):
            with self.subTest(bad=bad),self.assertRaises(data_api.DataAPIInvalidResponse):self.request(self.receipt|bad,body=self.body)
        for bad in ({'actorEid':2021},{'expectedEntryId':966},{'coreChanges':{'jobNumber':'x'}},{'supplementalChanges':{'jobNumber':'x'}},{'coreChanges':{'surveyorITUserId':True}}):
            with self.assertRaises(ValidationError):AtomicJisProxyRequest.model_validate(self.body|bad)

    def test_supplemental_only_destination_receipt(self):
        for key,value,required in [('scope','New scope',True),('ownerName','New owner',True),('primaryConcreteAmount','0.0000',False)]:
            body=self.body|{'coreChanges':None,'supplementalChanges':{key:value}}
            receipt=self.receipt|{'coreChangedFields':[],'coreAuthority':self.receipt['coreAuthority']|{'revision':'A'*64},
                'supplementalChangedFields':[key],'supplementalAuthority':self.receipt['supplementalAuthority']|{'values':dict.fromkeys(SUPPLEMENTAL_KEYS)|{key:value}},
                'sharePointOutboxId':'9007199254740994' if required else None}
            self.assertEqual(self.request(receipt,body=body)[0],receipt)
            with self.assertRaises(data_api.DataAPIInvalidResponse):self.request(receipt|{'sharePointOutboxId':None if required else '9007199254740994'},body=body)

    def test_digest_recovery_only(self):
        body=dict(operationId=self.body['operationId'],expectedEntryId=1201,expectedJobNumber='30001',requestHash='A'*64)
        status=dict(result='RECEIPT_COMMITTED',jobListId=777,cognitoEntryId=1201,jobNumber='30001',operationId=body['operationId'],requestHash='A'*64)
        with patch.object(data_api,'_get_http_client') as client,patch.object(data_api,'_request_headers',return_value={'X-Riggs-User-EID':'176'}):
            http=client.return_value.request
            http.return_value=httpx.Response(200,json=status)
            self.assertEqual(data_api.request_numbered_atomic_recovery(actor_eid=176,job_id=777,body=body),status)
            self.assertEqual(http.call_args.args,('POST','/v1/project-setups/jis/numbered/777/atomic/recovery'))
            self.assertEqual(http.call_args.kwargs['json'],body)
            for bad in ({'requestHash':'B'*64},{'jobListId':778},{'cognitoEntryId':1202},{'values':{}},{'result':'SQL_SAVED'}):
                http.return_value=httpx.Response(200,json=status|bad)
                with self.assertRaises(data_api.DataAPIInvalidResponse):data_api.request_numbered_atomic_recovery(actor_eid=176,job_id=777,body=body)
    def test_former_comparison_ids_accepted_in_mock_contract(self):
        for entry in (1195,1198):
            self.assertEqual(AtomicJisProxyRequest.model_validate(self.body|{'expectedEntryId':entry}).expectedEntryId,entry)
            status=dict(jobListId=777,jobNumber='30001',cognitoEntryId=entry,coreRevision='A'*64,supplementalRevision='B'*16,syncPending=False,saveBlocked=False,canEdit=True)
            self.assertEqual(self.request(status)[0],status)
