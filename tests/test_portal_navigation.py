import unittest
from backend.app.portal_navigation import native_modules, safe_return_path, post_login_path


class PortalNavigationTests(unittest.TestCase):
    def test_roles_are_independent(self):
        for bid, account, expected in [(True, True, ['bid-log', 'accounting']), (True, False, ['bid-log']), (False, True, ['accounting']), (False, False, [])]:
            self.assertEqual(native_modules(bid_allowed=bid, accounting_allowed=account), expected)
        self.assertEqual(native_modules(bid_allowed='true', accounting_allowed=1), [])

    def test_login_links_allow_fixed_native_paths(self):
        for path in ['/', '/estimating', '/accounting', '/accounting/tickets', '/accounting/projects', '/accounting/contracts']:
            self.assertEqual(safe_return_path(path), path)
            if path != '/':
                self.assertEqual(safe_return_path(path + '/'), path)

    def test_redirect_rejects_arbitrary_or_external_destinations(self):
        for path in [None, '', 'https://other.example', '//other.example', '/\\other.example', '/%2Fother.example', '/api/accounting/tickets', '/accounting-other', '/accounting/contracts//', '/accounting/../api/auth/logout', '/accounting/contracts?next=https://other.example', '/operations', '/accounting/contracts\r\n']:
            self.assertEqual(safe_return_path(path), '/')

    def test_accounting_only_preserves_native_deep_links(self):
        for path in ['/accounting', '/accounting/projects', '/accounting/contracts', '/accounting/tickets']:
            self.assertEqual(post_login_path(path, bid_allowed=False, accounting_allowed=True), path)
        self.assertEqual(post_login_path('/', bid_allowed=False, accounting_allowed=True), '/accounting')

    def test_bid_only_never_lands_in_accounting(self):
        self.assertEqual(post_login_path('/accounting/contracts', bid_allowed=True, accounting_allowed=False), '/')
        self.assertEqual(post_login_path('/estimating', bid_allowed=True, accounting_allowed=False), '/estimating')

    def test_dual_role_respects_requested_module(self):
        for path in ['/accounting/contracts', '/estimating', '/']:
            self.assertEqual(post_login_path(path, bid_allowed=True, accounting_allowed=True), path)
