"""Isolated realistic planned cash flow UI integration; no personal data."""
import json
from datetime import date, timedelta
from playwright.sync_api import sync_playwright, expect
from browser import setup, create_account, data
def run(engine):
    ctx,page=setup(engine,viewport={'width':390,'height':844},timezone_id='Europe/Istanbul',accept_downloads=True)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    create_account(page,'Test kasası')
    page.locator('[data-tab="add"]').click()
    page.locator('#form-amount').fill('220000')
    page.locator('#transaction-form button[type=submit]').click()
    expect(page.locator('#transaction-form')).to_have_count(0)
    page.locator('[data-tab="add"]').click()
    page.locator('[data-action="entry-recurring"]').click()
    page.locator('#form-amount').fill('500000')
    page.locator('#entry-frequency').select_option('once')
    future=(date.today()+timedelta(days=20)).isoformat()
    page.locator('#form-date').fill(future)
    page.locator('#form-customer').fill('Müşteri A')
    page.locator('#form-description').fill('Vadeli alacak')
    page.locator('#form-description').press('Escape')
    page.locator('.attachment-section summary').click()
    page.locator('#file-input').set_input_files({'name':'sozlesme.txt','mimeType':'text/plain','buffer':b'abc'})
    expect(page.locator('#form-attachments .attachment')).to_have_count(1)
    page.locator('#transaction-form button[type=submit]').click()
    expect(page.locator('.forecast-hero')).to_be_visible()
    p=data(page)['plans'][0]
    assert p['amountCents']==50000000 and p['customerName']=='Müşteri A' and len(p['attachments'])==1
    expect(page.locator('.forecast-hero strong')).to_contain_text('720.000')
    page.locator('[data-action="edit-plan"]').click()
    page.locator('#plan-amount').fill('450000')
    page.locator('#plan-form button[type=submit]').click()
    expect(page.locator('.forecast-hero strong')).to_contain_text('670.000')
    page.locator('[data-action="archive-plan"]').click()
    expect(page.locator('.forecast-hero strong')).to_contain_text('220.000')
    page.locator('[data-action="open-settings"]').click()
    page.locator('[data-action="open-archive"]').click()
    page.locator('[data-action="restore-plan"]').click()
    page.locator('[data-action="close-modal"]').click()
    expect(page.locator('.forecast-hero strong')).to_contain_text('670.000')
    with page.expect_download() as dl:
        page.locator('[data-action="share-projection"]').click()
    assert dl.value.suggested_filename.endswith('.csv')
    page.locator('[data-action="open-settings"]').click()
    with page.expect_download() as backup:
        page.locator('[data-action="export-data"]').click()
    payload=backup.value.path().read_bytes()
    assert json.loads(payload)['plans'][0]['customerName']=='Müşteri A'
    page.locator('[data-action="close-modal"]').click()
    page.locator('[data-action="delete-plan"]').click()
    expect(page.locator('.forecast-hero strong')).to_contain_text('220.000')
    page.locator('[data-action="open-settings"]').click()
    page.locator('#import-input').set_input_files({'name':'backup.json','mimeType':'application/json','buffer':payload})
    expect(page.locator('.modal')).to_contain_text('Planlı işlem')
    with page.expect_download():
        page.locator('[data-action="backup-before-import"]').click()
    page.locator('[data-action="confirm-import"]').click()
    expect(page.locator('.modal')).to_have_count(0)
    page.locator('[data-tab="projection"]').click()
    expect(page.locator('.forecast-hero strong')).to_contain_text('670.000')
    page.locator('#projection-count').fill('2')
    expect(page.locator('.forecast-periods tbody tr')).to_have_count(2)
    page.evaluate('window.print=()=>{window.__printed=true}')
    page.locator('[data-action="print-projection"]').click()
    assert page.evaluate('window.__printed') and not errors
    ctx.close()
    print('PASS realistic planned CRUD, attachments, archive, CSV, backup, restore, automatic projection, print',flush=True)
if __name__=='__main__':
    import sys
    with sync_playwright() as p:
        engine=(p.webkit if '--webkit' in sys.argv else p.chromium).launch(headless=True)
        run(engine)
        engine.close()
