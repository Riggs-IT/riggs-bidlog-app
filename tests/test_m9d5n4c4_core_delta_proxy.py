import unittest
from pathlib import Path
from pydantic import ValidationError
from backend.app.project_core_delta_contract import CoreDeltaProxyRequest, CORE_KEYS

class Tests(unittest.TestCase):
    def command(self,changes,**kw):return CoreDeltaProxyRequest.model_validate(dict(action='core_delta',expectedEntryId=1201,expectedJobNumber='30001',expectedCoreRevision='A'*64,changes=changes)|kw)
    def test_exact_keys_and_clear(self):
        self.assertEqual(len(CORE_KEYS),18)
        self.assertEqual(self.command({'surveyorITUserId':None,'operationalContractAmount':'123.1234','pmITUserId':123}).model_dump()['changes'],{'surveyorITUserId':None,'operationalContractAmount':'123.1234','pmITUserId':123})
    def test_deny_unbounded_or_untrusted_values(self):
        for v in ({},{'jobNumber':'999'},{'coreGCReviewVerified':True},{'pmITUserId':True},{'operationalContractAmount':1.25},{'jobName':'x'*20000},{'surveyorITUserId':{} }):
            with self.assertRaises(ValidationError):self.command(v)
        for v in ({'actorEid':1},{'expectedEntryId':966},{'expectedEntryId':1199},{'expectedJobNumber':'11111'},{'expectedCoreRevision':'0'*32}):
            with self.assertRaises(ValidationError):self.command({'jobName':'New'},**v)
    def test_route_existing_proxy_auth_wiring(self):
        source=(Path(__file__).resolve().parents[1]/'backend/app/main.py').read_text()
        self.assertIn('CoreDeltaProxyRequest.model_validate',source)
        self.assertIn('_same_origin_json',source)
        self.assertIn('core_delta',source)
    def test_former_comparison_ids_accepted_in_mock_contract(self):
        for entry in (1195,1198):
            self.assertEqual(self.command({'jobName':'Synthetic only'},expectedEntryId=entry).expectedEntryId,entry)
