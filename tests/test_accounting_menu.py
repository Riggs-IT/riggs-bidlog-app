"""Check menu discovery using a signed Bid session and the Accounting access resolver."""
import unittest
from unittest.mock import patch

import test_n6a_accounting_module as base
from backend.app import main


class AccountingMenuTests(unittest.TestCase):
    session = base.AccountingModuleTests.session
    bid_access = base.AccountingModuleTests.bid_access

    def setUp(self):
        base.AccountingModuleTests.setUp(self)
        self.stack.enter_context(patch.object(main, "settings", self.cfg))
        self.client.app.add_api_route("/api/auth/me", main.auth_me, methods=["GET"])
        self.bid_access()

    def test_native_contracts_discovery_uses_accounting_role_with_old_flags(self):
        for role in ("ACCOUNTING", "VIEWER", "ADMIN"):
            with self.subTest(role=role):
                self.account_role = role
                self.requests.clear()
                user = self.client.get("/api/auth/me").json()
                self.assertTrue(user["canViewAccounting"])
                self.assertTrue(user["canViewAccountingContracts"])
                self.assertEqual([request.url.path for request in self.requests], ["/v1/access/bid-log/accounting/resolve"])

    def test_revoked_or_mismatched_account_hides_both_destinations(self):
        for status, eid in ((200, 43), (404, 42), (503, 42)):
            with self.subTest(status=status, eid=eid):
                self.account_status = status
                self.account_eid = eid
                response = self.client.get("/api/auth/me")
                self.assertEqual(response.status_code, 200)
                self.assertFalse(response.json()["canViewAccounting"])
                self.assertFalse(response.json()["canViewAccountingContracts"])

    def test_existing_bid_session_is_upgraded_for_native_accounting(self):
        self.session(portal_principal=None)
        response = self.client.get("/api/auth/me")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["canViewAccounting"])
        self.assertTrue(response.json()["canViewAccountingContracts"])
        self.assertEqual(self.client.get("/api/accounting/me").status_code, 200)
