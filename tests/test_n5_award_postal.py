import unittest
from pathlib import Path
import sys
from fastapi import HTTPException
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
from app.award_postal import validate_award_postal_payload

class AwardPostal(unittest.TestCase):
    def test_postal_required_only_for_award(self):
        for value in [None,12345,'','abcd','8530','853060','85001-abc']:
            with self.assertRaises(HTTPException) as exc: validate_award_postal_payload({'action':'Awarded','postalCode':value},queue_enabled=True)
            self.assertEqual(exc.exception.status_code,422)
        for action in ['Lost','Dead','Not Pursuing']:
            body={'action':action};validate_award_postal_payload(body,queue_enabled=False);self.assertEqual(body,{'action':action})
    def test_zip_normalized_and_direct_fallback_blocked(self):
        body={'action':'Awarded','postalCode':' 00501-1234 '};validate_award_postal_payload(body,queue_enabled=True);self.assertEqual(body['postalCode'],'00501-1234')
        with self.assertRaises(HTTPException) as exc:validate_award_postal_payload(body,queue_enabled=False)
        self.assertEqual(exc.exception.status_code,503)
    def test_bff_wires_zip_before_lifecycle_dispatch(self):
        root=Path(__file__).resolve().parents[1]/'backend/app'
        text=(root/'main.py').read_text(); start=text.index('async def bid_log_active_lifecycle_proxy('); end=text.index('@app.post',start+1)
        route=text[start:end];self.assertLess(route.index('validate_award_postal_payload(payload'),route.index('enqueue_active_bid_award('))
        self.assertIn('"postalCode": payload.get("postalCode")',(root/'data_api.py').read_text())
