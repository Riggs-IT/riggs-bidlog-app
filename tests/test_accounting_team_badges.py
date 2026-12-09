"""Accounting-only display-directory authorization using signed synthetic sessions."""
import unittest
from unittest.mock import patch
import test_n6a_accounting_module as base
from backend.app import accounting_routes as routes
from backend.app.data_api import DataAPIUnavailable

class AccountingTeamBadgeTests(unittest.TestCase):
    session=base.AccountingModuleTests.session
    bid_access=base.AccountingModuleTests.bid_access
    path='/api/accounting/reference/team-badges'
    def setUp(self):
        base.AccountingModuleTests.setUp(self)
        self.directory=self.stack.enter_context(patch.object(routes,'get_bid_log_pm_badges',return_value={'items':[{'pm':'Synthetic Employee','pmInitials':'SE','pmHexColor':'#FF6000','eid':99,'email':'private@example.invalid'}]}))
    def test_accounting_only_and_viewer_get_display_fields_without_bid_access(self):
        for role in ('ACCOUNTING','ADMIN','VIEWER'):
            self.account_role=role
            response=self.client.get(self.path)
            self.assertEqual(response.status_code,200,response.text)
            self.assertEqual(response.json(),{'items':[{'pm':'Synthetic Employee','pmInitials':'SE','pmHexColor':'#FF6000'}]})
            self.assertEqual(response.headers['Cache-Control'],'private, no-store')
            self.assertEqual(self.client.get('/bid-only').status_code,403)
        self.assertEqual(self.directory.call_count,3)
    def test_anonymous_revoked_and_bid_only_denied_before_directory_read(self):
        self.client.cookies.clear()
        self.assertEqual(self.client.get(self.path).status_code,401)
        self.session();self.account_status=404
        self.assertEqual(self.client.get(self.path).status_code,403)
        self.bid_access();self.assertEqual(self.client.get(self.path).status_code,403)
        self.assertEqual(self.client.get('/bid-only').status_code,200)
        self.directory.assert_not_called()
    def test_directory_unavailable_no_write_route(self):
        self.directory.side_effect=DataAPIUnavailable('synthetic')
        self.assertEqual(self.client.get(self.path).status_code,503)
        self.assertEqual(self.client.post(self.path,json={}).status_code,405)
        self.assertEqual(self.directory.call_count,1)
