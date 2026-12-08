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

    def test_landing_page_tracks_the_resolved_account_and_contracts_flag(self):
        self.cfg.accounting_contracts_enabled = False
        user = self.client.get("/api/auth/me").json()
        self.assertTrue(user["canViewAccounting"])
        self.assertFalse(user["canViewAccountingContracts"])
        self.cfg.accounting_contracts_enabled = True
        for role in ("ACCOUNTING", "VIEWER", "ADMIN"):
            with self.subTest(role=role):
                self.account_role = role
                self.requests.clear()
                user = self.client.get("/api/auth/me").json()
                self.assertTrue(user["canViewAccounting"])
                self.assertTrue(user["canViewAccountingContracts"])
                self.assertEqual([request.url.path for request in self.requests], ["/v1/access/accounting/resolve"])

    def test_revoked_or_mismatched_account_hides_both_destinations(self):
        self.cfg.accounting_contracts_enabled = True
        for status, eid in ((200, 43), (404, 42), (503, 42)):
            with self.subTest(status=status, eid=eid):
                self.account_status = status
                self.account_eid = eid
                response = self.client.get("/api/auth/me")
                self.assertEqual(response.status_code, 200)
                self.assertFalse(response.json()["canViewAccounting"])
                self.assertFalse(response.json()["canViewAccountingContracts"])

    def test_disabled_module_does_not_lookup_accounting(self):
        self.cfg.accounting_module_enabled = False
        self.cfg.accounting_contracts_enabled = True
        response = self.client.get("/api/auth/me")
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json().get("canViewAccounting", False))
        self.assertFalse(response.json().get("canViewAccountingContracts", False))
        self.assertEqual(self.requests, [])
