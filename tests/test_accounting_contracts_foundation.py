import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import httpx

import test_n6a_accounting_module as base
from backend.app import accounting_api as api, accounting_routes as routes

URL = "/api/accounting/contracts"
UPSTREAM_PATH = "/v1/project-setups/accounting/contracts"


class ContractListTests(unittest.TestCase):
    session = base.AccountingModuleTests.session
    bid_access = base.AccountingModuleTests.bid_access

    def setUp(self):
        base.AccountingModuleTests.setUp(self)
        self.cfg.accounting_contracts_enabled = True
        self.cfg.accounting_projects_enabled = False
        self.reader_requests = []
        existing_client = api._get_http_client()

        def respond(request):
            if request.url.path == UPSTREAM_PATH:
                self.reader_requests.append(request)
                return httpx.Response(200, json={"authority": "LEGACY_SNAPSHOT", "items": []})
            return existing_client.send(request)

        client = httpx.Client(base_url=existing_client.base_url, transport=httpx.MockTransport(respond))
        self.addCleanup(client.close)
        self.stack.enter_context(patch.object(api, "_get_http_client", return_value=client))

    def test_entra_roles_read_without_bid_or_projects(self):
        for role in ["ACCOUNTING", "ADMIN", "VIEWER"]:
            with self.subTest(role=role):
                self.account_role = role
                me = self.client.get("/api/accounting/me").json()
                self.assertTrue(me["contractsEnabled"])
                self.assertFalse(me["projectsEnabled"])
                response = self.client.get(URL, headers={"X-Riggs-User-EID": "9999"})
                self.assertEqual(response.status_code, 200, response.text)
                self.assertEqual(response.json(), {"authority": "LEGACY_SNAPSHOT", "items": []})
                self.assertIn("no-store", response.headers["Cache-Control"])
                request = self.reader_requests[-1]
                self.assertEqual(request.method, "GET")
                self.assertEqual(request.headers["X-Riggs-User-EID"], "42")
                self.assertEqual(request.headers["X-Riggs-Client-Token"], self.cfg.accounting_data_api_client_token)
        self.assertEqual(len(self.reader_requests), 3)
        self.assertEqual(self.client.get("/bid-only").status_code, 403)

    def test_module_and_contracts_gates(self):
        self.cfg.accounting_contracts_enabled = False
        self.assertFalse(self.client.get("/api/accounting/me").json()["contractsEnabled"])
        self.assertEqual(self.client.get(URL).status_code, 403)
        self.cfg.accounting_module_enabled = False
        self.assertEqual(self.client.get(URL).status_code, 404)
        self.assertFalse(self.reader_requests)

    def test_revocation_idle_and_signed_out(self):
        self.account_status = 404
        self.assertEqual(self.client.get(URL).status_code, 403)
        self.account_status = 200
        self.session(last_activity_at=int(time.time()) - self.cfg.session_idle_timeout_seconds - 1)
        self.assertEqual(self.client.get(URL).status_code, 401)
        self.client.cookies.clear()
        self.assertEqual(self.client.get(URL).status_code, 401)
        self.assertFalse(self.reader_requests)

    def test_contracts_registers_only_get(self):
        for method in ["POST", "PATCH", "PUT", "DELETE"]:
            self.assertEqual(self.client.request(method, URL).status_code, 405)
        self.assertFalse(self.reader_requests)

    def test_dev_remains_scoped_to_the_local_pilot(self):
        self.cfg.auth_mode = "dev"
        user = SimpleNamespace(eid=2021, app_role="ADMIN")
        self.assertFalse(routes.contracts_allowed(user))
        self.cfg.accounting_projects_dev_read_enabled = True
        self.assertTrue(routes.contracts_allowed(user))
        self.assertFalse(routes.contracts_allowed(SimpleNamespace(eid=42, app_role="ADMIN")))
        self.cfg.app_env = "production"
        self.assertFalse(routes.contracts_allowed(user))
