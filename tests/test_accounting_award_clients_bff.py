"""Exercise the Accounting Contracts list through its real portal HTTP adapter."""
import unittest

from backend.app.accounting_contracts_contract import ContractRow
import test_accounting_contract_documents_bff as routes_test

PILOT = 'cfe95e14-91aa-50f6-88fc-e11fd96650d5'
PATH = '/api/accounting/contracts'


def client_row(**changes):
    row = {name: None for name, field in ContractRow.model_fields.items() if field.is_required()}
    row.update(contractId=82, contractSide='CLIENT', jobName='School gym', gc='Pilot GC', revision=1,
               contractStatus='Pending Contract from GC', vendorMatchState='NOT_APPLICABLE',
               hasLegacyAttachments=False, identityChanged=False, capturedAtUtc='2026-12-08T07:20:00Z',
               needsAccountingReview=False, awardClient=True)
    return {**row, **changes}


class AccountingAwardClients(unittest.TestCase):
    def setUp(self):
        routes_test.SupplierDocumentRoutes.setUp(self)
        self.cfg.accounting_award_clients_enabled = True

    def read(self, *items, path=PATH, included=None):
        if included is None:
            included = self.user.eid == 2021 and (self.cfg.auth_mode == 'entra' or (self.cfg.auth_mode == 'dev' and self.cfg.accounting_projects_dev_read_enabled))
        body = {'authority':'LEGACY_SNAPSHOT','items':list(items)}
        if included:
            body['awardClientsIncluded'] = True
        self.response = (200, body)
        return self.client.get(path, headers={'X-Riggs-User-EID':'18'})

    def test_award_shows_the_same_read_only_client_before_setup_through_number_assignment(self):
        self.user.app_role = 'VIEWER'
        for phase in ({}, {'setupId':PILOT}, {'setupId':PILOT,'jobNumber':'1202','jobListId':801}):
            with self.subTest(phase=phase):
                result = self.read(client_row(**phase))
                self.assertEqual(result.status_code, 200, result.text)
                row, = result.json()['items']
                self.assertEqual(row['contractId'], 82)
                self.assertEqual(row['jobNumber'], phase.get('jobNumber'))
                self.assertEqual(row['contractStatus'], 'Pending Contract from GC')
                self.assertIsNone(row['contractAmount'])
                self.assertTrue(row['awardClient'])
                self.assertFalse(row['canReview'])
                self.assertIn('no-store', result.headers['cache-control'])
                req = self.requests[-1]
                self.assertEqual((req.method, dict(req.url.params)), ('GET', {'includeAwardClients':'true'}))
                self.assertEqual(req.headers['X-Riggs-User-EID'], '2021')
                self.assertEqual(req.url.path, '/v1/bid-log/accounting/contracts')
                self.assertEqual(req.headers['X-Riggs-Client-Token'], 'test-portal')
                self.assertEqual(req.headers['X-Riggs-Actor-Entra-OID'], self.user.entra_object_id)
        self.assertEqual(len(self.requests), 3)

    def test_other_authorized_users_keep_existing_legacy_wire(self):
        self.cfg.accounting_award_clients_enabled = False
        self.user.eid = 42
        imported = client_row(contractId=3, jobNumber='24506',jobListId=93)
        imported.pop('awardClient')
        supplier = client_row(contractId=4, setupId=PILOT, supplierCategory='rebarFiles', supplier='Rebar A',
                              supplierType='Rebar', contractSide='SUPPLIER', vendorMatchState='UNMATCHED',
                              needsAccountingReview=True, contractStatus='Pending PM Review')
        supplier.pop('awardClient')
        result = self.read(imported, supplier, path=PATH+'?includeAwardClients=true')
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(dict(self.requests[-1].url.params), {})
        self.assertTrue(all('awardClient' not in r for r in result.json()['items']))
        self.assertEqual(self.read(client_row()).status_code, 503)

    def test_native_reads_need_no_rollout_setting_and_do_not_enable_writes(self):
        self.cfg.accounting_award_clients_enabled = False
        self.cfg.accounting_award_client_edits_enabled = False
        self.cfg.accounting_contract_review_writes_enabled = False
        self.cfg.accounting_data_api_client_token = ''
        self.cfg.accounting_data_api_cf_access_client_id = ''
        self.cfg.accounting_data_api_cf_access_client_secret = ''
        from backend.app import accounting_routes as routes
        for role in ('ADMIN', 'ACCOUNTING', 'VIEWER'):
            self.user.app_role = role
            result = self.read(client_row(contractId=526, setupId=PILOT, jobNumber='1202', jobListId=565))
            self.assertEqual(result.status_code, 200, result.text)
            self.assertTrue(result.json()['awardClientsIncluded'])
            self.assertEqual(result.json()['items'][0]['contractId'], 526)
            self.assertNotIn('canEditClient', result.json()['items'][0])
            self.assertEqual(dict(self.requests[-1].url.params), {'includeAwardClients':'true'})
            self.assertFalse(routes.client_edits_allowed(self.user))
            self.assertFalse(routes.contract_review_allowed(self.user))
        self.user.app_role = 'ADMIN'
        self.cfg.accounting_award_client_edits_enabled = True
        self.assertFalse(routes.client_edits_allowed(self.user))

    def test_three_numbered_contracts_are_returned_without_a_read_flag(self):
        self.cfg.accounting_award_clients_enabled = False
        self.cfg.accounting_award_client_edits_enabled = False
        self.cfg.accounting_contract_review_writes_enabled = False
        suppliers = []
        for contract_id, name, category in ((524, 'Rock Solid', 'primaryConcreteFiles'),
                                             (525, 'Cemex', 'secondaryConcreteFiles')):
            row = client_row(contractId=contract_id, setupId=PILOT, jobNumber='1202', jobListId=565,
                             contractSide='SUPPLIER', supplier=name, supplierType='Concrete',
                             supplierCategory=category, vendorMatchState='UNMATCHED',
                             needsAccountingReview=True, contractStatus='Pending Contracts Review')
            row.pop('awardClient')
            suppliers.append(row)
        result = self.read(*suppliers, client_row(contractId=526, setupId=PILOT, jobNumber='1202', jobListId=565))
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual([r['contractId'] for r in result.json()['items']], [524, 525, 526])
        self.assertTrue(all(not r.get('canReview') and not r.get('canEditClient') for r in result.json()['items']))

    def test_award_scope_is_exact_pilot_and_existing_local_preview_only(self):
        self.user.eid=42
        self.assertEqual(self.read().status_code,200)
        self.assertEqual(dict(self.requests[-1].url.params),{})
        self.cfg.auth_mode='dev'; self.user.eid=2021; self.user.app_role='ADMIN'
        self.cfg.accounting_projects_dev_read_enabled=True
        result=self.read(client_row(contractId=526,setupId=PILOT,jobNumber='1202',jobListId=565))
        self.assertEqual(result.status_code,200,result.text)
        self.assertEqual(dict(self.requests[-1].url.params),{'includeAwardClients':'true'})
        self.cfg.accounting_projects_dev_read_enabled=False
        self.assertEqual(self.read().status_code,403)
        self.cfg.accounting_projects_dev_read_enabled=True; self.cfg.app_env='production'
        self.assertEqual(self.read().status_code,403)
        self.cfg.app_env='development'; self.user.app_role='OPERATIONS'
        self.assertEqual(self.read().status_code,403)
        self.assertEqual(len(self.requests),2)

    def test_invalid_joins_and_supplier_capabilities_fail_closed(self):
        for delta in ({'setupId':None,'jobListId':3,'jobNumber':'1202'},
                      {'setupId':PILOT,'jobListId':24,'jobNumber':'1202'},
                      {'setupId':PILOT,'jobListId':88,'jobNumber':'11111'},
                      {'setupId':'unknown'}, {'canReview':True}, {'needsAccountingReview':True},
                      {'supplier':'Supplier A'}, {'contractSide':'SUPPLIER'}, {'hasLegacyAttachments':True},
                      {'supplierCategory':'rebarFiles'}, {'sourceJisAmount':'100'}, {'identityChanged':True},
                      {'sourceVersion':'sharepoint-etag'}, {'awardClient':False}):
            with self.subTest(delta=delta):
                self.assertEqual(self.read(client_row(**delta)).status_code, 503)
        unnamed = client_row()
        unnamed.pop('awardClient')
        self.assertEqual(self.read(unnamed).status_code, 503)
        self.assertEqual(self.read(client_row(),client_row()).status_code, 503)

    def test_only_acknowledged_opt_in_can_report_an_empty_award_list(self):
        self.assertEqual(self.read(included=False).status_code, 503)
        self.assertEqual(self.read().json(), {'authority':'LEGACY_SNAPSHOT','awardClientsIncluded':True,'items':[]})
        self.cfg.accounting_award_clients_enabled = False
        self.assertEqual(self.read(included=False).status_code, 503)
        self.assertEqual(self.read().json(), {'authority':'LEGACY_SNAPSHOT','awardClientsIncluded':True,'items':[]})

    def test_mixed_list_preserves_imported_rows_and_native_authority(self):
        old = client_row(contractId=17, jobNumber='24506', jobListId=125, contractAmount='200.0000')
        old.pop('awardClient')
        result = self.read(old,client_row())
        self.assertEqual(result.status_code, 200, result.text)
        imported, awarded = result.json()['items']
        self.assertNotIn('awardClient', imported)
        self.assertTrue(awarded['awardClient'])
        self.assertEqual(imported['contractAmount'], '200.0000')
        self.assertIsNone(awarded['contractAmount'])
