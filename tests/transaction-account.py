"""Transaction-account regression scenarios through the rendered application.

Run: python tests/transaction-account.py
WebKit: python tests/transaction-account.py --browser webkit
Optional diagnostic baseline: --app-js /path/to/older/app.js

The web and mocked-native backends share the existing UI helpers. The native
bridge verifies JavaScript integration, not physical iOS touch or file storage.
All accounts, transactions and attachments below are synthetic.
"""
import argparse
import copy
import json
import os
from pathlib import Path
import sys
import unittest

from playwright.sync_api import expect, sync_playwright

import browser as web_checks
import native as native_checks


# Keep this override in the test router; never replace the working app.js file.
parser = argparse.ArgumentParser(add_help=False)
parser.add_argument('--app-js', type=Path)
parser.add_argument('--browser', choices=('chromium', 'webkit'), default='chromium')
options, unittest_arguments = parser.parse_known_args()
BASELINE_APP = options.app_js.read_bytes() if options.app_js else None
BACKENDS = ('web', 'mocked-native')


def fixture(with_transaction=False):
    value = native_checks.seed([('a', 'Ana hesap', None), ('b', 'Alt hesap', 'a')])
    if with_transaction:
        value['transactions'] = [{
            'id': 'existing-entry', 'kasaId': 'b', 'type': 'income',
            'amountCents': 900, 'date': '2026-12-03',
            'customerName': 'Örnek müşteri', 'description': 'Özgün kayıt',
            'attachments': [], 'createdAt': '2026-12-03T12:00:00.000Z',
        }]
    return value


class TransactionAccountTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.playwright = sync_playwright().start()
        executable = os.environ.get('BROWSER_EXECUTABLE') or (
            '/usr/bin/chromium' if Path('/usr/bin/chromium').exists() else None)
        if options.browser == 'webkit':
            cls.browser = cls.playwright.webkit.launch(
                headless=True, executable_path=os.environ.get('BHU_WEBKIT_EXECUTABLE') or None)
        else:
            cls.browser = cls.playwright.chromium.launch(
                executable_path=executable, headless=True, args=['--no-sandbox'])
        cls.completed_scenarios = 0

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.playwright.stop()
        print(f'Completed {cls.completed_scenarios} transaction-account scenarios.', flush=True)

    def open_app(self, backend, value):
        # Each subtest models one visible application. Retaining the previous
        # WebKit page can route platform focus between two synthetic windows.
        previous = getattr(self, '_scenario_context', None)
        if previous is not None:
            previous.close()
            self._scenario_context = None
        if backend == 'web':
            context, page = web_checks.setup(
                self.browser, seed=copy.deepcopy(value), viewport={'width': 393, 'height': 852},
                is_mobile=True, has_touch=True, locale='tr-TR')
        else:
            context, page = native_checks.setup_native(self.browser, value=copy.deepcopy(value))
            page.set_viewport_size({'width': 393, 'height': 852})
        self.addCleanup(context.close)
        self._scenario_context = context
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        self.addCleanup(lambda: self.assertEqual(errors, [], 'Unhandled application errors'))
        if BASELINE_APP is not None:
            context.route('https://bhu.test/app.js*', lambda route: route.fulfill(
                body=BASELINE_APP, content_type='text/javascript'))
            page.reload()
        expect(page.locator('.network-panel')).to_be_visible()
        return page

    def data(self, page, backend):
        return web_checks.data(page) if backend == 'web' else native_checks.data(page)

    def create_account(self, page, backend, name):
        helper = web_checks.create_account if backend == 'web' else native_checks.create_account
        return helper(page, name)

    def open_entry(self, page, transaction_type='income', dirty=True):
        page.locator('.nav-item[data-tab="add"]').click()
        if transaction_type != 'income':
            page.locator(f'[data-form-type="{transaction_type}"]').click()
        if dirty:
            page.locator('#form-amount').fill('1250,50')
            page.locator('#form-customer').fill('Örnek cari')
            page.locator('#form-description').fill('Korunacak açıklama')
            page.locator('#form-date').fill('2026-12-03')
            # Verify the setup itself before testing persistence. A failed
            # browser fill must not be mistaken for a successful data-entry
            # precondition followed by lost saved content.
            expect(page.locator('#form-amount')).to_have_value('1.250,50')
            expect(page.locator('#form-customer')).to_have_value('Örnek cari')
            expect(page.locator('#form-description')).to_have_value('Korunacak açıklama')
            expect(page.locator('#form-date')).to_have_value('2026-12-03')

    def save(self, page):
        expect(page.locator('#form-account')).to_have_count(0)
        expect(page.locator('button[name="saveAnother"]')).to_have_count(0)
        expect(page.locator('#transaction-form button[type="submit"]')).to_have_count(1)
        page.locator('#transaction-form button[type="submit"]').click()
        page.wait_for_function("() => !document.querySelector('[data-save]:disabled')")

    def select_active(self, page, account_id):
        page.locator('#account-menu-button').click()
        page.locator(f'.account-select[data-select-account="{account_id}"]').click()
        page.wait_for_function('(id) => state.activeKasaId === id && !saving', arg=account_id)

    def assert_entry(self, page, backend, account_id, transaction_type='income', description='Korunacak açıklama'):
        rows = self.data(page, backend)['transactions']
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['kasaId'], account_id)
        self.assertEqual(rows[0]['type'], transaction_type)
        self.assertEqual(rows[0]['amountCents'], 125050)
        self.assertEqual(rows[0]['date'], '2026-12-03')
        self.assertEqual(rows[0]['customerName'], 'Örnek cari')
        self.assertEqual(rows[0]['description'], description)
        return rows[0]

    def done(self, backend, scenario):
        type(self).completed_scenarios += 1
        print(f'PASS {backend}: {scenario}', flush=True)
        self._scenario_context.close()
        self._scenario_context = None

    def test_removed_controls_and_four_tab_navigation(self):
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                page = self.open_app(backend, fixture())
                expect(page.locator('.bottom-nav .nav-item')).to_have_count(4)
                expect(page.locator('[data-tab="projection"]')).to_have_count(1)
                expect(page.locator('[data-tab="stats"]')).to_have_count(0)
                expect(page.locator('.stats-detail, .stats-line')).to_have_count(0)
                expect(page.locator('.network-title')).to_contain_text('Alt/üst hesap şeması')
                expect(page.locator('[data-tab="network"]')).to_have_text('⌘Alt/üst hesap şeması')
                expect(page.locator('header [data-action="open-flow"]')).to_have_attribute('title', 'Alt/üst hesap şeması')
                expect(page.locator('header [data-action="open-flow"]')).to_have_attribute('aria-label', 'Alt/üst hesap şemasını aç')
                self.open_entry(page)
                expect(page.locator('#form-account')).to_have_count(0)
                expect(page.locator('[data-autocomplete-select="form-account"]')).to_have_count(0)
                expect(page.locator('button[name="saveAnother"]')).to_have_count(0)
                expect(page.locator('#form-account-label')).to_contain_text('Ana hesap')
                self.done(backend, 'four tabs and requested removals/rename')

    def test_clean_deleted_account_uses_replacement_without_reselection(self):
        for backend in BACKENDS:
            for transaction_type in ('income', 'expense'):
                with self.subTest(backend=backend, transaction_type=transaction_type):
                    page = self.open_app(backend, native_checks.seed([('a', 'Eski hesap', None)]))
                    self.open_entry(page, dirty=False)
                    page.locator('[data-tab="network"]').click()
                    page.locator('[data-drag-id="a"] [data-action="delete-account"]').click()
                    replacement = self.create_account(page, backend, 'Yeni hesap')
                    self.open_entry(page, transaction_type)
                    expect(page.locator('#form-account-label')).to_contain_text('Yeni hesap')
                    self.save(page)
                    self.assert_entry(page, backend, replacement, transaction_type)
                    expect(page.locator('#transaction-form')).to_have_count(0)
                    self.done(backend, f'clean deleted account uses active replacement: {transaction_type}')

    def test_dirty_deleted_account_preserves_fields_and_uses_active_account(self):
        for backend in BACKENDS:
            for transaction_type in ('income', 'expense'):
                with self.subTest(backend=backend, transaction_type=transaction_type):
                    page = self.open_app(backend, native_checks.seed([('a', 'Eski hesap', None)]))
                    self.open_entry(page, transaction_type)
                    page.locator('details summary').click()
                    page.locator('#file-input').set_input_files({
                        'name': 'ornek-makbuz.txt', 'mimeType': 'text/plain', 'buffer': b'abc'})
                    expect(page.locator('#form-attachments .attachment')).to_have_count(1)
                    page.locator('[data-tab="network"]').click()
                    page.locator('[data-drag-id="a"] [data-action="delete-account"]').click()
                    replacement = self.create_account(page, backend, 'Yeni hesap')
                    page.locator('.nav-item[data-tab="add"]').click()
                    expect(page.locator('#form-account-label')).to_contain_text('Yeni hesap')
                    expect(page.locator('#form-amount')).to_have_value('1.250,50')
                    expect(page.locator('#form-customer')).to_have_value('Örnek cari')
                    expect(page.locator('#form-description')).to_have_value('Korunacak açıklama')
                    expect(page.locator('#form-date')).to_have_value('2026-12-03')
                    expect(page.locator('#form-attachments .attachment')).to_have_count(1)
                    self.save(page)
                    saved = self.assert_entry(page, backend, replacement, transaction_type)
                    self.assertEqual(saved['attachments'][0]['name'], 'ornek-makbuz.txt')
                    self.assertEqual(saved['attachments'][0]['url'], 'data:text/plain;base64,YWJj')
                    self.done(backend, f'dirty deleted {transaction_type} keeps all fields and uses active account')

    def test_explicit_active_account_switch_follows_new_selection_and_keeps_draft(self):
        for backend in BACKENDS:
            for transaction_type in ('income', 'expense'):
                with self.subTest(backend=backend, transaction_type=transaction_type):
                    page = self.open_app(backend, fixture())
                    self.open_entry(page, transaction_type)
                    self.select_active(page, 'b')
                    expect(page.locator('#form-account-label')).to_contain_text('Alt hesap')
                    expect(page.locator('#form-amount')).to_have_value('1.250,50')
                    expect(page.locator('#form-description')).to_have_value('Korunacak açıklama')
                    self.save(page)
                    self.assert_entry(page, backend, 'b', transaction_type)
                    self.done(backend, f'active child account switch keeps {transaction_type} draft')

    def test_saved_transaction_returns_to_list_and_new_entry_uses_current_active_account(self):
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                page = self.open_app(backend, fixture())
                self.open_entry(page)
                self.save(page)
                expect(page.locator('#transaction-form')).to_have_count(0)
                self.assert_entry(page, backend, 'a')
                self.select_active(page, 'b')
                page.locator('.nav-item[data-tab="add"]').click()
                expect(page.locator('#form-amount')).to_have_value('')
                expect(page.locator('#form-customer')).to_have_value('')
                expect(page.locator('#form-account-label')).to_contain_text('Alt hesap')
                page.locator('#form-amount').fill('2')
                self.save(page)
                rows = self.data(page, backend)['transactions']
                self.assertEqual(len(rows), 2)
                self.assertEqual(rows[1]['kasaId'], 'b')
                self.assertEqual(rows[1]['amountCents'], 200)
                self.done(backend, 'one save returns to list; next new entry starts in active account')

    def test_keyboard_save_uses_active_account_without_secondary_selection(self):
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                page = self.open_app(backend, fixture())
                self.open_entry(page)
                self.select_active(page, 'b')
                expect(page.locator('#form-account-label')).to_contain_text('Alt hesap')
                expect(page.locator('#form-amount')).to_be_enabled()
                page.locator('#form-amount').focus()
                page.keyboard.press('Control+Enter')
                expect(page.locator('#transaction-form')).to_have_count(0)
                self.assert_entry(page, backend, 'b')
                self.done(backend, 'keyboard save uses active child account')

    def open_existing_editor(self, page):
        page.locator('[data-tab="list"]').click()
        page.locator('[data-tx-id="existing-entry"]').click()
        page.locator('[data-action="edit-transaction"]').click()
        expect(page.locator('#form-account')).to_have_count(0)
        expect(page.locator('#form-account-label')).to_contain_text('Alt hesap')

    def test_existing_edit_retains_its_account_despite_active_account_selection(self):
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                page = self.open_app(backend, fixture(with_transaction=True))
                self.open_existing_editor(page)
                page.locator('#form-amount').fill('10,00')
                page.locator('#form-description').fill('Güncellenen kayıt')
                page.locator('#account-menu-button').click()
                page.locator('.account-select[data-select-account="a"]').click()
                expect(page.locator('#form-account')).to_have_count(0)
                expect(page.locator('#form-account-label')).to_contain_text('Alt hesap')
                self.save(page)
                saved = self.data(page, backend)['transactions']
                self.assertEqual(len(saved), 1)
                self.assertEqual(saved[0]['id'], 'existing-entry')
                self.assertEqual(saved[0]['kasaId'], 'b')
                self.assertEqual(saved[0]['amountCents'], 1000)
                self.assertEqual(saved[0]['description'], 'Güncellenen kayıt')
                self.done(backend, 'existing edit keeps its original account')

    def test_stale_existing_edit_still_blocks_overwrite_after_refresh(self):
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                page = self.open_app(backend, fixture(with_transaction=True))
                self.open_existing_editor(page)
                page.locator('#form-description').fill('Kaydedilmemiş düzenleme')
                latest = self.data(page, backend)
                latest['transactions'][0]['description'] = 'Başka pencerede güncellenmiş kayıt'
                latest['revision'] = 'external-update'
                raw = json.dumps(latest, ensure_ascii=False)
                if backend == 'web':
                    page.evaluate('(raw) => localStorage.setItem("kasa-pro-data-v1", raw)', raw)
                else:
                    page.evaluate('(raw) => { window.__nativeState.raw = raw; window.__persistNativeMock(); }', raw)
                self.save(page)
                expect(page.locator('#form-error')).to_contain_text('başka bir')
                self.assertEqual(self.data(page, backend), latest)
                page.locator('[data-action="reload-data"]').click()
                self.save(page)
                expect(page.locator('#form-error')).to_contain_text('başka bir yerde değişti')
                expect(page.locator('#form-description')).to_have_value('Kaydedilmemiş düzenleme')
                self.assertEqual(self.data(page, backend), latest)
                self.done(backend, 'stale edit cannot overwrite refreshed records')


if __name__ == '__main__':
    unittest.main(argv=[sys.argv[0], *unittest_arguments], verbosity=2)
