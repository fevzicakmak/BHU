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
        if backend == 'web':
            context, page = web_checks.setup(
                self.browser, seed=copy.deepcopy(value), viewport={'width': 393, 'height': 852},
                is_mobile=True, has_touch=True, locale='tr-TR')
        else:
            context, page = native_checks.setup_native(self.browser, value=copy.deepcopy(value))
            page.set_viewport_size({'width': 393, 'height': 852})
        self.addCleanup(context.close)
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
        page.locator('[data-tab="add"]').click()
        if transaction_type != 'income':
            page.locator(f'[data-form-type="{transaction_type}"]').click()
        if dirty:
            page.locator('#form-amount').fill('1250,50')
            page.locator('#form-customer').fill('Örnek cari')
            page.locator('#form-description').fill('Korunacak açıklama')
            page.locator('#form-date').fill('2026-12-03')

    def save(self, page, continuing=False):
        selector = 'button[name="saveAnother"]' if continuing else '#transaction-form button[type="submit"]'
        page.locator(selector).first.click()
        page.wait_for_function("() => !document.querySelector('[data-save]:disabled')")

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

    def test_clean_deleted_account_uses_replacement_without_reselection(self):
        for backend in BACKENDS:
            for continuing in (False, True):
                with self.subTest(backend=backend, continuing=continuing):
                    page = self.open_app(backend, native_checks.seed([('a', 'Eski hesap', None)]))
                    self.open_entry(page, dirty=False)
                    page.locator('[data-tab="network"]').click()
                    page.locator('[data-drag-id="a"] [data-action="delete-account"]').click()
                    replacement = self.create_account(page, backend, 'Yeni hesap')
                    self.open_entry(page)
                    expect(page.locator('#form-account')).to_have_value(replacement)
                    self.save(page, continuing)
                    self.assert_entry(page, backend, replacement)
                    if continuing:
                        expect(page.locator('#form-amount')).to_have_value('')
                        expect(page.locator('#form-account')).to_have_value(replacement)
                    else:
                        expect(page.locator('#transaction-form')).to_have_count(0)
                    self.done(backend, f'clean deleted account, continue={continuing}')

    def test_dirty_deleted_account_preserves_fields_and_uses_active_account(self):
        for backend in BACKENDS:
            for transaction_type in ('income', 'expense'):
                for continuing in (False, True):
                    with self.subTest(backend=backend, transaction_type=transaction_type, continuing=continuing):
                        page = self.open_app(backend, native_checks.seed([('a', 'Eski hesap', None)]))
                        self.open_entry(page, transaction_type)
                        page.locator('details summary').click()
                        page.locator('#file-input').set_input_files({
                            'name': 'ornek-makbuz.txt', 'mimeType': 'text/plain', 'buffer': b'abc'})
                        expect(page.locator('#form-attachments .attachment')).to_have_count(1)
                        page.locator('[data-tab="network"]').click()
                        page.locator('[data-drag-id="a"] [data-action="delete-account"]').click()
                        replacement = self.create_account(page, backend, 'Yeni hesap')
                        page.locator('[data-tab="add"]').click()
                        expect(page.locator('#form-account')).to_have_value(replacement)
                        expect(page.locator('#form-amount')).to_have_value('1250,50')
                        expect(page.locator('#form-customer')).to_have_value('Örnek cari')
                        expect(page.locator('#form-description')).to_have_value('Korunacak açıklama')
                        expect(page.locator('#form-date')).to_have_value('2026-12-03')
                        expect(page.locator('#form-attachments .attachment')).to_have_count(1)
                        self.save(page, continuing)
                        saved = self.assert_entry(page, backend, replacement, transaction_type)
                        self.assertEqual(saved['attachments'][0]['name'], 'ornek-makbuz.txt')
                        self.assertEqual(saved['attachments'][0]['url'], 'data:text/plain;base64,YWJj')
                        self.done(backend, f'dirty deleted {transaction_type}, continue={continuing}')

    def test_explicit_active_account_switch_follows_new_selection_and_keeps_draft(self):
        for backend in BACKENDS:
            for continuing in (False, True):
                with self.subTest(backend=backend, continuing=continuing):
                    page = self.open_app(backend, fixture())
                    self.open_entry(page)
                    page.locator('#account-menu-button').click()
                    page.locator('.account-select[data-select-account="b"]').click()
                    expect(page.locator('#form-account')).to_have_value('b')
                    expect(page.locator('#form-amount')).to_have_value('1250,50')
                    expect(page.locator('#form-description')).to_have_value('Korunacak açıklama')
                    self.save(page, continuing)
                    self.assert_entry(page, backend, 'b')
                    self.done(backend, f'explicit account switch, continue={continuing}')

    def test_current_select_value_is_saved_even_without_a_change_event(self):
        for backend in BACKENDS:
            for continuing in (False, True):
                with self.subTest(backend=backend, continuing=continuing):
                    page = self.open_app(backend, fixture())
                    self.open_entry(page)
                    # Simulate a native control whose visible value changed but
                    # whose change callback has not reached the application.
                    page.locator('#form-account').evaluate("select => { select.value = 'b'; }")
                    expect(page.locator('#form-account')).to_have_value('b')
                    self.save(page, continuing)
                    self.assert_entry(page, backend, 'b')
                    self.done(backend, f'visible selection without change event, continue={continuing}')

    def open_existing_editor(self, page):
        page.locator('[data-tab="list"]').click()
        page.locator('[data-tx-id="existing-entry"]').click()
        page.locator('[data-action="edit-transaction"]').click()
        expect(page.locator('#form-account')).to_have_value('b')

    def test_existing_edit_retains_its_account_despite_active_account_selection(self):
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                page = self.open_app(backend, fixture(with_transaction=True))
                self.open_existing_editor(page)
                page.locator('#form-amount').fill('10,00')
                page.locator('#form-description').fill('Güncellenen kayıt')
                page.locator('#account-menu-button').click()
                page.locator('.account-select[data-select-account="a"]').click()
                expect(page.locator('#form-account')).to_have_value('b')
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
