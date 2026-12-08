"""Money entry through actual DOM events in Chromium/WebKit; native bridge cases use a mock."""
import argparse
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import browser as web
import native as native

parser = argparse.ArgumentParser()
parser.add_argument('--browser', choices=['chromium', 'webkit'], default='chromium')
args = parser.parse_args()
ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / 'test-artifacts' / 'ui-refresh-2026-12-05'
ART.mkdir(parents=True, exist_ok=True)
results = []

with sync_playwright() as p:
    if args.browser == 'webkit':
        browser = p.webkit.launch(headless=True, **({'executable_path': os.environ['BHU_WEBKIT_EXECUTABLE']} if os.environ.get('BHU_WEBKIT_EXECUTABLE') else {}))
    else:
        executable = os.environ.get('BROWSER_EXECUTABLE') or ('/usr/bin/chromium' if Path('/usr/bin/chromium').exists() else None)
        browser = p.chromium.launch(headless=True, executable_path=executable, args=['--no-sandbox'])

    active_context = None

    def open_app(backend):
        global active_context
        if active_context is not None:
            active_context.close()
            active_context = None
        if backend == 'web':
            context, page = web.setup(browser, seed=native.seed(), viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, locale='tr-TR')
        else:
            context, page = native.setup_native(browser)
            page.set_viewport_size({'width': 390, 'height': 844})
        active_context = context
        errors = []
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.locator('[data-tab="add"]').click()
        expect(page.locator('#form-account')).to_have_count(0)
        expect(page.locator('#transaction-form button[type="submit"]')).to_have_count(1)
        return context, page, errors

    def records(page, backend):
        return (web.data(page) if backend == 'web' else native.data(page))['transactions']

    def save(page, successful=True):
        page.locator('#transaction-form button[type="submit"]').click()
        if successful:
            expect(page.locator('#transaction-form')).to_have_count(0)
        else:
            expect(page.locator('#form-error')).not_to_have_text('')

    def done(context, page, errors, backend, name):
        assert not errors, errors
        results.append({'backend': backend, 'scenario': name, 'passed': True})
        print('PASS', backend, name, flush=True)
        global active_context
        context.close()
        active_context = None

    def paste(page, selector, text):
        # Exercise the clipboard event handler without accessing the system clipboard.
        page.locator(selector).evaluate("""(input, text) => {
          const event = new Event('paste', {bubbles:true,cancelable:true});
          Object.defineProperty(event, 'clipboardData', {value:{getData:()=>text}});
          input.dispatchEvent(event);
        }""", text)

    for backend in ('web', 'mocked-native'):
        context, page, errors = open_app(backend)
        amount = page.locator('#form-amount')
        amount.press_sequentially('1234')
        expect(amount).to_have_value('1.234,00')
        assert amount.evaluate('(e)=>e.selectionStart') == 5
        amount.press_sequentially(',56')
        expect(amount).to_have_value('1.234,56')
        save(page)
        expect(page.locator('#transaction-form')).to_have_count(0)
        assert len(records(page, backend)) == 1 and records(page, backend)[0]['amountCents'] == 123456
        expect(page.locator('#tab-content')).to_be_focused()
        page.wait_for_function('window.scrollY === 0')
        if backend == 'web':
            page.locator('.nav-item[data-tab="add"]').tap()
        else:
            page.locator('.nav-item[data-tab="add"]').click()
        expect(page.locator('#transaction-form')).to_have_count(1)
        expect(page.locator('#form-amount')).to_have_value('')
        assert len(records(page, backend)) == 1
        done(context, page, errors, backend, 'digit-by-digit TL saves exactly and touch navigation works after returning to list')

        context, page, errors = open_app(backend)
        amount = page.locator('#form-amount')
        amount.press_sequentially('12.50')
        expect(amount).to_have_value('12,50')
        amount.select_text()
        paste(page, '#form-amount', '1.250,75')
        expect(amount).to_have_value('1.250,75')
        amount.select_text()
        paste(page, '#form-amount', '2500.50')
        expect(amount).to_have_value('2.500,50')
        save(page)
        assert records(page, backend)[0]['amountCents'] == 250050
        done(context, page, errors, backend, 'decimal dot keyboard and grouped/legacy paste')

        context, page, errors = open_app(backend)
        amount = page.locator('#form-amount')
        amount.fill('7')
        amount.select_text()
        malformed = '00000000000000001,23x'
        if args.browser == 'chromium':
            context.grant_permissions(['clipboard-read', 'clipboard-write'], origin='https://bhu.test')
            page.evaluate('(text) => navigator.clipboard.writeText(text)', malformed)
            amount.press('Control+V')
        else:
            paste(page, '#form-amount', malformed)
        expect(amount).to_have_value(malformed)
        expect(amount).to_have_attribute('aria-invalid', 'true')
        save(page, successful=False)
        assert records(page, backend) == []
        amount.select_text()
        paste(page, '#form-amount', '000000000000000000123')
        expect(amount).to_have_value('123,00')
        save(page)
        assert records(page, backend)[0]['amountCents'] == 12300
        done(context, page, errors, backend, 'overlong clipboard text is never truncated into another valid amount')

        context, page, errors = open_app(backend)
        amount = page.locator('#form-amount')
        amount.fill('1234,56')
        expect(amount).to_have_value('1.234,56')
        amount.evaluate('(e)=>e.setSelectionRange(2,2)')
        amount.press('Backspace')
        expect(amount).to_have_value('234,56')
        amount.evaluate('(e)=>e.setSelectionRange(0,3)')
        amount.press_sequentially('25')
        expect(amount).to_have_value('25,56')
        amount.evaluate('(e)=>e.setSelectionRange(3,5)')
        amount.press_sequentially('70')
        expect(amount).to_have_value('25,70')
        amount.select_text()
        amount.press('Backspace')
        expect(amount).to_have_value('')
        amount.press_sequentially('0,05')
        expect(amount).to_have_value('0,05')
        save(page)
        assert records(page, backend)[0]['amountCents'] == 5
        done(context, page, errors, backend, 'caret/whole/fraction selection and delete-all')

        context, page, errors = open_app(backend)
        for invalid in ('12x', '1.23.4', '0', '10.000.000.000,01'):
            page.locator('#form-amount').fill(invalid)
            save(page, successful=False)
            expect(page.locator('#transaction-form')).to_have_count(1)
            assert records(page, backend) == []
            assert page.locator('#form-error').inner_text()
        page.locator('#form-amount').fill('10.000.000.000,00')
        expect(page.locator('#form-amount')).to_have_value('10.000.000.000,00')
        save(page)
        assert records(page, backend)[0]['amountCents'] == 1000000000000
        done(context, page, errors, backend, 'invalid/zero/overflow never saved; maximum exact')

        context, page, errors = open_app(backend)
        web.calculate(page, ['1','0','0','0','+','2','3','4',',','5','6','='])
        expect(page.locator('#form-amount')).to_have_value('1.234,56')
        save(page)
        assert records(page, backend)[0]['amountCents'] == 123456
        page.locator('[data-tab="add"]').click()
        page.locator('#form-amount').fill('5')
        page.locator('[data-form-type="expense"]').click()
        expect(page.locator('#form-amount')).to_have_value('5,00')
        save(page)
        page.locator('[data-action="toggle-filters"]').click()
        minimum = page.locator('#min-amount')
        minimum.press_sequentially('1000')
        expect(minimum).to_have_value('1.000,00')
        expect(page.locator('[data-tx-id]')).to_have_count(1)
        minimum.fill('0')
        expect(minimum).to_have_value('0,00')
        expect(page.locator('[data-tx-id]')).to_have_count(2)
        maximum = page.locator('#max-amount')
        maximum.press_sequentially('100')
        expect(maximum).to_have_value('100,00')
        expect(page.locator('[data-tx-id]')).to_have_count(1)
        minimum.fill('1000')
        expect(page.locator('.inline-error')).to_contain_text('Minimum tutar')
        maximum.fill('2000')
        expect(maximum).to_have_value('2.000,00')
        expect(page.locator('[data-tx-id]')).to_have_count(1)
        assert len(records(page, backend)) == 2
        done(context, page, errors, backend, 'calculator and live min/max filters keep amounts exact')

        context, page, errors = open_app(backend)
        page.locator('#form-amount').evaluate("""input => {
          input.value='1250.50';input.setSelectionRange(7,7);
          input.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true,inputType:'insertCompositionText',data:'1250.50'}));
          input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'1250.50'}));
        }""")
        expect(page.locator('#form-amount')).to_have_value('1.250,50')
        page.locator('#form-customer').fill('Örnek Müşteri')
        expect(page.locator('#form-customer')).to_have_value('Örnek Müşteri')
        page.locator('#form-description').fill('Biçim denemesi')
        expect(page.locator('#form-description')).to_have_value('Biçim denemesi')
        page.locator('[data-form-type="expense"]').click()
        expect(page.locator('#form-amount')).to_have_value('1.250,50')
        for width in (320, 390, 768):
            page.set_viewport_size({'width': width, 'height': 900})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
            assert page.locator('#form-date').evaluate('(e)=>e.getBoundingClientRect().right<=innerWidth+1')
        page.set_viewport_size({'width':390,'height':844})
        page.screenshot(path=str(ART / f'form-{backend}-{args.browser}.png'), full_page=True)
        expect(page.locator('#form-customer')).to_have_value('Örnek Müşteri')
        expect(page.locator('#form-description')).to_have_value('Biçim denemesi')
        save(page)
        entry = records(page, backend)[0]
        assert entry['amountCents'] == 125050 and entry['type'] == 'expense'
        assert entry['customerName'] == 'Örnek Müşteri' and entry['description'] == 'Biçim denemesi', repr(entry)
        done(context, page, errors, backend, 'composition fallback, re-render preservation and 320/390/768 layout')

    browser.close()
(ART / f'money-{args.browser}.json').write_text(json.dumps({'engine': args.browser,'scenarios':results,'passed':True,'nativeCasesUseMock':True},ensure_ascii=False,indent=2)+'\n')
print(f'Completed {len(results)} money UI scenarios in {args.browser}.', flush=True)
