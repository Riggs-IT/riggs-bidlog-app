"""Riggs workspace discovery and post-login routing. Not an authorization layer.
The existing domain dependencies are the only authority for business actions.
"""

BID_PATHS = frozenset({'/', '/estimating'})
ACCOUNTING_PATHS = frozenset({'/accounting', '/accounting/tickets', '/accounting/projects', '/accounting/contracts'})


def native_modules(*, bid_allowed: bool, accounting_allowed: bool) -> list[str]:
    return (["bid-log"] if bid_allowed is True else []) + (["accounting"] if accounting_allowed is True else [])


def safe_return_path(value: str | None) -> str:
    # Only fixed native page paths; never a URL, API route, arbitrary fragment,
    # encoded separator or external legacy application. Existing root preserved.
    if not isinstance(value, str):
        return '/'
    path = value[:-1] if value != '/' and value.endswith('/') else value
    return path if path in BID_PATHS or path in ACCOUNTING_PATHS else '/'


def post_login_path(value: str | None, *, bid_allowed: bool, accounting_allowed: bool) -> str:
    path = safe_return_path(value)
    if accounting_allowed is True and path in ACCOUNTING_PATHS:
        return path
    if bid_allowed is True:
        return path if path in BID_PATHS else '/'
    if accounting_allowed is True:
        return '/accounting'
    # The existing login handler rejects identities with neither entitlement.
    return '/'
