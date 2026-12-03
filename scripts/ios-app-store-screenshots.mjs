#!/usr/bin/env node
/** Capture genuine native screenshot candidates; never signs or uploads a distribution build. */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const Core = require('../core.js');
const BUNDLE = 'com.fevzicakmak.bhu';
const SPEC = 'https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/';
const OUTPUT = join(ROOT, 'test-artifacts', 'app-store-screenshot-candidates');
const GALLERY_VIEWS = ['list', 'entry', 'stats', 'settings'];
const VIEWS = ['accounts', ...GALLERY_VIEWS, 'iap'];
// build-web.mjs intentionally adds the local Capacitor SDK tag to index.html.
// Hash that source before/after too, but compare unchanged compiled assets here.
const PRODUCTION_FILES = ['app.js', 'core.js', 'styles.css', 'native.js', 'autocomplete.js', 'suggestions.js', 'drag.js'];
const SCENES = {
  accounts: { file: '01-hesaplar.png', scope: 'Account tree and income/expense/balance summary', actions: [] },
  list: { file: '01-gelir-gider.png', scope: 'Actual transaction list, search and fictional income/expense entries', actions: ['tab-list'] },
  entry: { file: '02-gider-kaydi.png', scope: 'Actual unsaved expense form and suggestions from fictional previous entries', actions: ['tab-add', 'select-expense', 'input-draft-amount', 'input-draft-date', 'input-draft-customer'] },
  stats: { file: '04-istatistik.png', scope: 'Actual account statistics for eight fictional transactions', actions: ['tab-stats'] },
  settings: { file: '05-yedekleme.png', scope: 'Actual on-device storage notice and backup settings; no backup action invoked', actions: ['open-settings'] },
  iap: { file: '02-coklu-hesap.png', scope: 'Actual multi-account feature offer and restore control with real Apple status', actions: ['open-settings', 'open-multi-account'] },
};
const ACCEPTED = { iPhone: [[1179, 2556], [1206, 2622]], iPad: [[2064, 2752], [2048, 2732]] };
const GALLERY_TARGET = { iPhone: [1206, 2622], iPad: [2064, 2752] };
// First boot of the hosted iOS 26.5 runtime can spend over five minutes in
// Apple's Data Migration. This changes readiness time only, never acceptance.
const CAPTURE_BUDGET = { simulatorBootSeconds: 900, framebufferReadinessSeconds: 300,
  framebufferAttemptSeconds: 90, harnessSeconds: 1800, watchdogMilliseconds: 2_100_000 };
const PREFERRED = {
  iPhone: ['iPhone 18 Pro', 'iPhone 17 Pro', 'iPhone 16 Pro', 'iPhone 15 Pro', 'iPhone 14 Pro', 'iPhone 17', 'iPhone 16', 'iPhone 15'],
  iPad: ['iPad Pro 13-inch (M5)', 'iPad Pro 13-inch (M4)', 'iPad Pro (12.9-inch) (6th generation)', 'iPad Air 13-inch (M3)', 'iPad Air 13-inch (M2)'],
};

// The production app supplies every label, suggestion and layout. Only real
// navigation and unsaved draft input events are automated in a disposable copy.
function galleryAutomation(view) {
  if (!GALLERY_VIEWS.includes(view)) throw new Error('Unsupported gallery scene.');
  return String.raw`
;(() => {
  const view = ${JSON.stringify(view)};
  let started = false;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const emit = report => console.log('BHU_CAPTURE_UI ' + JSON.stringify(report));
  const click = selector => {
    const element = document.querySelector(selector);
    if (!element || element.disabled) throw new Error('CAPTURE_ACTION_MISSING:' + selector);
    element.click();
  };
  const input = (id, value) => {
    const element = document.getElementById(id);
    if (!element || element.disabled || element.readOnly) throw new Error('CAPTURE_INPUT_MISSING:' + id);
    element.value = value;
    element.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const geometry = element => {
    const r = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    return { bounds: [r.top, r.right, r.bottom, r.left].map(value => Math.round(value * 100) / 100),
      visible: r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && !!hit && (element === hit || element.contains(hit)) };
  };
  const entryLayoutPreparation = [];
  const settledEntryLayout = async () => {
    const selectors = ['[data-form-type="expense"]', '#form-amount', '#form-date', '#form-customer'];
    const startedAt = performance.now();
    let previous = null, stableAt = null, stableSamples = 0, lastSample = null;
    while (performance.now() - startedAt < 30000) {
      await frame();
      // Selecting expense rerenders and focuses a production control. Let native
      // controls, fonts and any resulting scroll settle before typing the next
      // field, rather than filling the complete form in the navigation frame.
      const controls = selectors.map(selector => document.querySelector(selector));
      const measured = controls.map(element => element?.isConnected ? geometry(element) : null);
      const rootStyle = getComputedStyle(document.documentElement);
      const nativeTop = parseFloat(rootStyle.getPropertyValue('--bhu-safe-top'));
      const nativeBottom = parseFloat(rootStyle.getPropertyValue('--bhu-safe-bottom'));
      const header = document.querySelector('.topbar')?.getBoundingClientRect();
      const headerBounds = header ? [header.top, header.right, header.bottom, header.left] : [];
      const viewport = [innerWidth, innerHeight, window.visualViewport?.offsetTop || 0,
        window.visualViewport?.height || innerHeight];
      const environment = [nativeTop, nativeBottom, ...headerBounds, ...viewport];
      const valid = measured.every(item => item?.visible && item.bounds.every(Number.isFinite))
        && nativeTop > 0 && nativeBottom >= 0 && headerBounds.length === 4 && header.height > 0
        && environment.every(Number.isFinite) && document.fonts?.status !== 'loading';
      const bounds = valid ? measured.map(item => item.bounds) : null;
      const unchanged = previous && bounds && bounds.every((rect, index) => rect.every((value, axis) => Math.abs(value - previous.bounds[index][axis]) <= 0.5))
        && environment.every((value, index) => Math.abs(value - previous.environment[index]) <= 0.5);
      const now = performance.now();
      if (unchanged) stableSamples++;
      else { stableAt = valid ? now : null; stableSamples = valid ? 1 : 0; }
      // Keep only one bounded readiness sample. If a hosted simulator cannot
      // settle, its failing condition is evidence rather than an unexplained
      // timeout; no input values or persistent data are recorded here.
      lastSample = { phase: entryLayoutPreparation.length + 1,
        elapsedMilliseconds: Math.round(now - startedAt), stableSamples,
        stableMilliseconds: stableAt === null ? 0 : Math.round(now - stableAt),
        valid, unchanged: !!unchanged,
        conditions: {
          controlsConnected: controls.every(element => element?.isConnected),
          controlsVisible: measured.every(item => item?.visible),
          controlBoundsFinite: measured.every(item => item && item.bounds.every(Number.isFinite)),
          nativeTopPositive: nativeTop > 0, nativeBottomNonnegative: nativeBottom >= 0,
          headerPresent: headerBounds.length === 4 && header.height > 0,
          environmentFinite: environment.every(Number.isFinite), fontsReady: document.fonts?.status !== 'loading' },
        controls: selectors.map((selector, index) => ({ selector, connected: !!controls[index]?.isConnected,
          visible: !!measured[index]?.visible, bounds: measured[index]?.bounds || null })),
        nativeInsets: { top: Number.isFinite(nativeTop) ? nativeTop : null,
          bottom: Number.isFinite(nativeBottom) ? nativeBottom : null },
        headerBounds, viewport, fontsStatus: document.fonts?.status || 'unavailable' };
      if (valid && stableSamples >= 5 && now - stableAt >= 500) {
        return { stableSamples, stableMilliseconds: Math.round(now - stableAt),
          elapsedMilliseconds: Math.round(now - startedAt), bounds,
          nativeInsets: { top: nativeTop, bottom: nativeBottom }, headerBounds, viewport };
      }
      previous = bounds ? { bounds, environment } : null;
      await pause(80);
    }
    const error = new Error('CAPTURE_ENTRY_LAYOUT_NOT_SETTLED');
    error.captureEntryLayout = lastSample || { phase: entryLayoutPreparation.length + 1,
      elapsedMilliseconds: Math.round(performance.now() - startedAt) };
    throw error;
  };
  const attempt = async () => {
    if (started || document.readyState !== 'complete' || document.querySelector('#app-loading') || document.querySelector('#app[inert]')) return;
    started = true;
    try {
      if (view === 'settings') click('header [data-action="open-settings"]');
      else click('.nav-item[data-tab="' + (view === 'entry' ? 'add' : view) + '"]');
      if (view === 'entry') {
        click('[data-form-type="expense"]');
        entryLayoutPreparation.push(await settledEntryLayout());
        input('form-amount', '2.250,00');
        input('form-date', '2026-11-24');
        entryLayoutPreparation.push(await settledEntryLayout());
        // The production input listener opens its real suggestions. No focus()
        // or keyboard suppression is needed; the unsaved draft never commits.
        input('form-customer', 'Örnek T');
      }
      for (let sample = 0; sample < 12; sample++) {
        await frame();
        let controls, content;
        if (view === 'list') {
          controls = { search: document.querySelector('#search-input'), count: document.querySelector('.result-count'),
            expense: document.querySelector('[data-tx-id="demo-tx-8"]'), income: document.querySelector('[data-tx-id="demo-tx-7"]') };
          content = { transactions: document.querySelectorAll('.tx-row[data-tx-id]').length,
            result: controls.count?.textContent.trim(),
            income: controls.income?.querySelector('.tx-amount')?.textContent.trim(),
            expense: controls.expense?.querySelector('.tx-amount')?.textContent.trim() };
        } else if (view === 'entry') {
          controls = { expense: document.querySelector('[data-form-type="expense"]'), amount: document.querySelector('#form-amount'),
            customer: document.querySelector('#form-customer'), popup: document.querySelector('.autocomplete-popup'),
            option: document.querySelector('#form-customer-autocomplete-list [role="option"]') };
          content = { expenseSelected: controls.expense?.getAttribute('aria-pressed') === 'true', amount: controls.amount?.value,
            date: document.querySelector('#form-date')?.value, customer: controls.customer?.value,
            expanded: controls.customer?.getAttribute('aria-expanded') === 'true',
            suggestion: controls.option?.querySelector('.autocomplete-value')?.textContent.trim(),
            suggestions: document.querySelectorAll('#form-customer-autocomplete-list [role="option"]').length };
        } else if (view === 'stats') {
          const lines = [...document.querySelectorAll('.stats-line')];
          controls = { title: document.querySelector('#tab-content .section-title'),
            ...Object.fromEntries(lines.map((element, index) => ['line' + index, element])) };
          content = { title: controls.title?.textContent.trim(), lines: lines.length,
            counts: lines.slice(0, 3).map(element => element.textContent.trim()) };
        } else {
          const modal = document.querySelector('.modal');
          controls = { title: modal?.querySelector('#modal-title'), close: modal?.querySelector('[data-action="close-modal"]'),
            storage: modal?.querySelector('.storage-info'), export: modal?.querySelector('[data-action="export-data"]'),
            import: modal?.querySelector('[data-action="native-import"]') };
          content = { title: controls.title?.textContent.trim(), nativeStorage: controls.storage?.querySelector('strong')?.textContent.trim(),
            export: controls.export?.querySelector('strong')?.textContent.trim(), import: controls.import?.querySelector('strong')?.textContent.trim(),
            dialog: modal?.getAttribute('role') === 'dialog' && modal?.getAttribute('aria-labelledby') === 'modal-title' };
        }
        if (Object.values(controls).some(element => !element)) throw new Error('ACTUAL_SCENE_CONTROL_MISSING');
        const measurements = Object.fromEntries(Object.entries(controls).map(([key, element]) => [key, geometry(element)]));
        emit({ view, ready: true, tab: document.querySelector('.nav-item.active')?.dataset.tab,
          modalOpen: !!document.querySelector('.modal'), content,
          entryLayoutPreparation: view === 'entry' ? entryLayoutPreparation : undefined,
          visible: Object.fromEntries(Object.entries(measurements).map(([key, value]) => [key, value.visible])),
          bounds: Object.fromEntries(Object.entries(measurements).map(([key, value]) => [key, value.bounds])) });
        await pause(400);
      }
    } catch (error) { emit({ view, ready: false, error: String(error.message),
      ...(error.captureEntryLayout ? { entryLayoutFailure: error.captureEntryLayout } : {}) }); }
  };
  document.addEventListener('kasa:render', attempt);
  const timer = setInterval(() => { if (started) clearInterval(timer); else attempt(); }, 200);
  attempt();
})();
`;
}

const GALLERY_PYTHON_GATE = String.raw`
def capture_gallery_ui(output, layout, view):
    forbidden = r'To Native\s*->\s+(?:KasaPurchases\s+(?:purchase|restore)|KasaStorage\s+write|KasaDocuments\s+\w+)\b'
    if re.search(forbidden, output, re.IGNORECASE):
        raise RuntimeError('A write, purchase, restoration or document action was invoked during read-only gallery capture.')
    required = {
        'list': {'search', 'count', 'expense', 'income'},
        'entry': {'expense', 'amount', 'customer', 'popup', 'option'},
        'stats': {'title', *(f'line{n}' for n in range(7))},
        'settings': {'title', 'close', 'storage', 'export', 'import'},
    }
    expected = {
        'list': {'transactions': 8, 'result': '8 işlem listeleniyor', 'income': '+₺38.600,00', 'expense': '−₺1.900,00'},
        'entry': {'expenseSelected': True, 'amount': '2.250,00', 'date': '2026-11-24', 'customer': 'Örnek T', 'expanded': True, 'suggestion': 'Örnek Tedarikçi', 'suggestions': 1},
        'stats': {'title': 'Hesap istatistikleri', 'lines': 7, 'counts': ['Toplam işlem8', 'Gelir işlemi4', 'Gider işlemi4']},
        'settings': {'title': 'Ayarlar ve yedekleme', 'nativeStorage': 'Veriler bu cihazda saklanır', 'export': 'Yedeği paylaş / Dosyalara kaydet', 'import': 'Dosyalardan yedek yükle', 'dialog': True},
    }
    if view not in required:
        raise RuntimeError('Unsupported actual gallery scene.')
    reports = []
    for line in output.splitlines():
        if 'BHU_CAPTURE_UI ' in line:
            try:
                report, _ = json.JSONDecoder().raw_decode(line.split('BHU_CAPTURE_UI ', 1)[1])
                if report.get('view') == view and report.get('ready') is True:
                    reports.append(report)
            except (ValueError, TypeError, AttributeError):
                continue
    if len(reports) < 2:
        raise RuntimeError('Waiting for two settled actual gallery measurements: '+view)
    previous = None
    for report in reports[-2:]:
        if set(report.get('bounds', {})) != required[view] or set(report.get('visible', {})) != required[view]:
            raise RuntimeError('Actual gallery scene geometry is incomplete: '+view)
        if not all(value is True for value in report['visible'].values()):
            raise RuntimeError('An actual gallery scene control is hidden or occluded: '+view)
        if report.get('content') != expected[view] or report.get('tab') != ('add' if view == 'entry' else 'network' if view == 'settings' else view) or report.get('modalOpen') is not (view == 'settings'):
            raise RuntimeError('Actual production scene does not show the expected fictional data: '+view)
        safe = layout['safe']
        for name, rect in report['bounds'].items():
            if not isinstance(rect, list) or len(rect) != 4 or any(isinstance(n, bool) or not isinstance(n, (int,float)) or not math.isfinite(n) for n in rect):
                raise RuntimeError('Actual gallery scene contains invalid geometry.')
            top,right,bottom,left = rect
            if not (bottom > top and right > left and top >= safe['top']-2 and left >= safe['left']-2 and bottom <= safe['bottom']+2 and right <= safe['right']+2):
                raise RuntimeError('Actual gallery control exceeds the native UIKit safe area: '+name)
            if previous and any(abs(n-before)>1 for n,before in zip(rect, previous['bounds'][name])):
                raise RuntimeError('Waiting for stable actual gallery geometry: '+view)
        previous = report
    return {**reports[-1], 'readOnlyBridgeCallsVerified': True}

`;

// This runs only in a disposable simulator app copy. It exercises production
// event handlers; it never changes UI text, StoreKit responses or entitlements.
const IAP_AUTOMATION = String.raw`
;(() => {
  let started = false;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const rect = element => {
    const r = element.getBoundingClientRect();
    return [r.top, r.right, r.bottom, r.left].map(value => Math.round(value * 100) / 100);
  };
  const visible = element => {
    const r = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (r.width <= 0 || r.height <= 0 || style.visibility === 'hidden' || style.display === 'none') return false;
    const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    return !!hit && (element === hit || element.contains(hit));
  };
  const emit = report => console.log('BHU_CAPTURE_UI ' + JSON.stringify(report));
  const attempt = async () => {
    if (started || document.readyState !== 'complete' || document.querySelector('#app-loading') || document.querySelector('#app[inert]')) return;
    started = true;
    try {
      const settings = document.querySelector('header [data-action="open-settings"]');
      if (!settings) throw new Error('SETTINGS_ACTION_MISSING');
      settings.click();
      await pause(100);
      const open = document.querySelector('.modal [data-action="open-multi-account"]');
      if (!open) throw new Error('MULTI_ACCOUNT_ACTION_MISSING');
      open.click();
      let settled = false;
      for (let index = 0; index < 160; index++) {
        const title = document.querySelector('#modal-title');
        const status = document.querySelector('#purchase-status');
        const purchase = document.querySelector('[data-action="purchase-multi-account"]');
        if (title?.textContent.trim() === 'Çoklu Hesap' && status?.textContent.trim() && purchase && !status.textContent.includes('Satın alma bilgileri yükleniyor') && !purchase.textContent.includes('Satın alma bilgileri yükleniyor')) { settled = true; break; }
        await pause(250);
      }
      if (!settled) throw new Error('REAL_PURCHASE_STATUS_NOT_SETTLED');
      for (let sample = 0; sample < 12; sample++) {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const modal = document.querySelector('.modal');
        const controls = {
          modal,
          title: document.querySelector('#modal-title'),
          feature: modal?.querySelector('.plan-card h3'),
          freeRule: modal?.querySelector('.plan-card > p:not(.eyebrow)'),
          restore: modal?.querySelector('[data-action="restore-purchases"]'),
          purchase: modal?.querySelector('[data-action="purchase-multi-account"]'),
        };
        if (Object.values(controls).some(element => !element)) throw new Error('REAL_PAYWALL_CONTROL_MISSING');
        const statusText = document.querySelector('#purchase-status').textContent.trim();
        const purchaseText = controls.purchase.textContent.trim();
        if (purchaseText === 'Çoklu Hesap açık') throw new Error('UNEXPECTED_ALREADY_UNLOCKED_UI');
        const featureVisible = controls.feature.textContent.includes('Ana hesaplarınızı ayrı ayrı takip edin');
        const freeRulePresent = controls.freeRule.textContent.includes('Bir ana hesap ve onun alt hesapları ücretsizdir.');
        emit({ view: 'iap', ready: featureVisible && freeRulePresent,
          statusText, purchaseText, purchaseEnabled: !controls.purchase.disabled,
          visible: Object.fromEntries(Object.entries(controls).map(([key, element]) => [key, visible(element)])),
          bounds: Object.fromEntries(Object.entries(controls).map(([key, element]) => [key, rect(element)])) });
        await pause(400);
      }
    } catch (error) { emit({ view: 'iap', ready: false, error: String(error.message) }); }
  };
  document.addEventListener('kasa:render', attempt);
  const timer = setInterval(() => { if (started) clearInterval(timer); else attempt(); }, 200);
  attempt();
})();
`;

const IAP_PYTHON_GATE = String.raw`
def capture_iap_ui(output, layout):
    if re.search(r'To Native\s*->\s+KasaPurchases\s+(?:purchase|restore)\b', output, re.IGNORECASE):
        raise RuntimeError('A purchase or restoration was invoked during read-only IAP capture.')
    if not re.search(r'To Native\s*->\s+KasaPurchases\s+getStatus\b', output, re.IGNORECASE):
        raise RuntimeError('Waiting for the real native purchase-status request.')
    reports = []
    for line in output.splitlines():
        if 'BHU_CAPTURE_UI ' in line:
            try:
                report, _ = json.JSONDecoder().raw_decode(line.split('BHU_CAPTURE_UI ', 1)[1])
                if report.get('view') == 'iap' and report.get('ready') is True:
                    reports.append(report)
            except (ValueError, TypeError, AttributeError):
                continue
    if len(reports) < 2:
        raise RuntimeError('Waiting for two settled, actual IAP UI measurements.')
    required = {'modal', 'title', 'feature', 'freeRule', 'restore', 'purchase'}
    previous = None
    for report in reports[-2:]:
        if set(report.get('bounds', {})) != required or set(report.get('visible', {})) != required:
            raise RuntimeError('Actual IAP UI geometry is incomplete.')
        if not all(report['visible'].values()) or not report.get('statusText') or not report.get('purchaseText'):
            raise RuntimeError('Actual IAP title, feature or restore controls are not visible.')
        safe = layout['safe']
        for name, rect in report['bounds'].items():
            if not isinstance(rect, list) or len(rect) != 4 or any(isinstance(n, bool) or not isinstance(n, (int,float)) or not math.isfinite(n) for n in rect):
                raise RuntimeError('Actual IAP UI contains invalid geometry.')
            top,right,bottom,left = rect
            if not (bottom > top and right > left and top >= safe['top']-2 and left >= safe['left']-2 and bottom <= safe['bottom']+2 and right <= safe['right']+2):
                raise RuntimeError('Actual IAP control exceeds the native UIKit safe area: '+name)
            if previous and any(abs(n-before)>1 for n,before in zip(rect, previous['bounds'][name])):
                raise RuntimeError('Waiting for stable actual IAP UI geometry.')
        if previous and (report['statusText'] != previous['statusText'] or report['purchaseText'] != previous['purchaseText']):
            raise RuntimeError('Waiting for a stable real Apple purchase status.')
        previous = report
    return {**reports[-1], 'nativeStatusRead': True, 'purchaseOrRestoreBridgeCallObserved': False}

`;

const CHECK_IAP_HARNESS = String.raw`
import ast,copy,hashlib,json,math,re,shutil,subprocess,sys,tempfile,textwrap
from pathlib import Path
source=sys.stdin.read()
ROOT=Path(sys.argv[1]); node=sys.argv[2]
tree=ast.parse(source)
gate=next(item for item in tree.body if isinstance(item,ast.FunctionDef) and item.name=='capture_iap_ui')
namespace={'json':json,'math':math,'re':re}
exec(compile(ast.Module(body=[gate],type_ignores=[]),'generated-iap-gate','exec'),namespace)
check=namespace['capture_iap_ui']; keys=['modal','title','feature','freeRule','restore','purchase']
report={'view':'iap','ready':True,'statusText':'Apple status unavailable','purchaseText':'Purchase unavailable','visible':{key:True for key in keys},'bounds':{key:[200,800,900,200] for key in keys}}
layout={'safe':{'top':32,'right':1032,'bottom':1356,'left':0}}
bridge='[log] To Native -> KasaPurchases getStatus 123'
def log(a,b=None,native=bridge):
    return native+chr(10)+'BHU_CAPTURE_UI '+json.dumps(a)+chr(10)+'BHU_CAPTURE_UI '+json.dumps(b or a)
assert check(log(report),layout)['nativeStatusRead'] is True
failures=[]
bad=copy.deepcopy(report);bad['bounds']['modal'][2]=1376;failures.append(('outside modal',log(bad)))
bad=copy.deepcopy(report);bad['visible']['restore']=False;failures.append(('hidden restore',log(bad)))
failures.append(('missing native status',log(report,native='')))
for method in ['purchase','restore']:
    failures.append((method+' invoked',log(report,native=bridge+chr(10)+'To Native -> KasaPurchases '+method+' 456')))
for name,text in failures:
    try:check(text,layout)
    except RuntimeError:pass
    else:raise SystemExit('Generated IAP gate accepted '+name)
start=source.index('        source_names = ')
end=source.index("        command(['codesign', '--force', '--deep'",start)
injection=textwrap.dedent(source[start:end])
names=['app.js','core.js','styles.css','native.js','autocomplete.js','suggestions.js','drag.js']
before={name:hashlib.sha256((ROOT/name).read_bytes()).hexdigest() for name in names}
with tempfile.TemporaryDirectory(prefix='bhu-iap-harness-check-') as folder:
    test_app=Path(folder)/'App.app';public=test_app/'public';public.mkdir(parents=True)
    for name in names:shutil.copy2(ROOT/name,public/name)
    metadata={}
    scope={'ROOT':ROOT,'test_app':test_app,'metadata':metadata,'hashlib':hashlib}
    exec(compile(injection,'generated-iap-copy-injection','exec'),scope)
    actual=(public/'app.js').read_bytes();original=(ROOT/'app.js').read_bytes()
    assert actual.startswith(original+bytes([10])), 'Automation must append an actual newline, not literal backslash-n.'
    subprocess.run([node,'--check',str(public/'app.js')],check=True)
    assert metadata['captureAutomation']['compiledSourceSHA256BeforeAutomation']==before
    outside=Path(folder)/'outside-app.js';outside.write_bytes(original)
    (public/'app.js').unlink();(public/'app.js').symlink_to(outside)
    try:exec(compile(injection,'generated-iap-copy-symlink-guard','exec'),scope)
    except RuntimeError:pass
    else:raise SystemExit('Disposable copy injection followed a resource symlink.')
    assert outside.read_bytes()==original
assert before=={name:hashlib.sha256((ROOT/name).read_bytes()).hexdigest() for name in names}
print('PASS generated IAP gate: actual native status accepted; unsafe/hidden/buy/restore rejected; appended full app.js passes node --check; symlink target and production source unchanged.')
`;

const CHECK_GALLERY_HARNESS = String.raw`
import ast,copy,hashlib,json,math,re,shutil,subprocess,sys,tempfile,textwrap
from pathlib import Path
source=sys.stdin.read(); ROOT=Path(sys.argv[1]); node=sys.argv[2]; view=sys.argv[3]
tree=ast.parse(source)
gate=next(item for item in tree.body if isinstance(item,ast.FunctionDef) and item.name=='capture_gallery_ui')
namespace={'json':json,'math':math,'re':re}
exec(compile(ast.Module(body=[gate],type_ignores=[]),'generated-gallery-gate','exec'),namespace)
check=namespace['capture_gallery_ui']
keys={'list':['search','count','expense','income'],'entry':['expense','amount','customer','popup','option'],'stats':['title',*(f'line{n}' for n in range(7))],'settings':['title','close','storage','export','import']}[view]
content={
 'list':{'transactions':8,'result':'8 işlem listeleniyor','income':'+₺38.600,00','expense':'−₺1.900,00'},
 'entry':{'expenseSelected':True,'amount':'2.250,00','date':'2026-11-24','customer':'Örnek T','expanded':True,'suggestion':'Örnek Tedarikçi','suggestions':1},
 'stats':{'title':'Hesap istatistikleri','lines':7,'counts':['Toplam işlem8','Gelir işlemi4','Gider işlemi4']},
 'settings':{'title':'Ayarlar ve yedekleme','nativeStorage':'Veriler bu cihazda saklanır','export':'Yedeği paylaş / Dosyalara kaydet','import':'Dosyalardan yedek yükle','dialog':True},
}[view]
report={'view':view,'ready':True,'tab':'add' if view=='entry' else 'network' if view=='settings' else view,'modalOpen':view=='settings','content':content,'visible':{key:True for key in keys},'bounds':{key:[200,380,240,20] for key in keys}}
layout={'safe':{'top':62,'right':402,'bottom':840,'left':0}}
def log(a,b=None,native='To Native -> KasaStorage read 123'):
 return native+chr(10)+'BHU_CAPTURE_UI '+json.dumps(a)+chr(10)+'BHU_CAPTURE_UI '+json.dumps(b or a)
assert check(log(report),layout,view)['readOnlyBridgeCallsVerified'] is True
failures=[]
bad=copy.deepcopy(report);bad['bounds'][keys[0]][2]=841+2;failures.append(('unsafe control',log(bad)))
bad=copy.deepcopy(report);bad['visible'][keys[-1]]=False;failures.append(('occluded control',log(bad)))
bad=copy.deepcopy(report);bad['bounds'][keys[0]][0]=float('nan');failures.append(('invalid geometry',log(bad)))
bad=copy.deepcopy(report);bad['bounds'][keys[0]][0]=True;failures.append(('boolean geometry',log(bad)))
bad=copy.deepcopy(report);del bad['bounds'][keys[0]];failures.append(('missing control',log(bad)))
bad=copy.deepcopy(report);bad['content']={};failures.append(('wrong content',log(bad)))
bad=copy.deepcopy(report);bad['modalOpen']=not report['modalOpen'];failures.append(('wrong modal',log(bad)))
bad=copy.deepcopy(report);bad['tab']='unrelated';failures.append(('wrong tab',log(bad)))
bad=copy.deepcopy(report);bad['bounds'][keys[0]][0]+=2;failures.append(('unstable geometry',log(report,bad)))
bad=copy.deepcopy(report);bad['ready']=False;failures.append(('only one ready sample',log(report,bad)))
for method in ['KasaPurchases purchase','KasaPurchases restore','KasaStorage write','KasaDocuments exportBackup','KasaDocuments importBackup','KasaDocuments printReport']:
 failures.append((method+' invoked',log(report,native='To Native -> '+method+' 456')))
for name,output in failures:
 try:check(output,layout,view)
 except RuntimeError:pass
 else:raise SystemExit('Generated gallery gate accepted '+name)
start=source.index('        source_names = ');end=source.index("        command(['codesign', '--force', '--deep'",start)
injection=textwrap.dedent(source[start:end]); names=['app.js','core.js','styles.css','native.js','autocomplete.js','suggestions.js','drag.js']
before={name:hashlib.sha256((ROOT/name).read_bytes()).hexdigest() for name in names}
with tempfile.TemporaryDirectory(prefix='bhu-gallery-harness-check-') as folder:
 test_app=Path(folder)/'App.app'; public=test_app/'public';public.mkdir(parents=True)
 for name in names:shutil.copy2(ROOT/name,public/name)
 metadata={};scope={'ROOT':ROOT,'test_app':test_app,'metadata':metadata,'hashlib':hashlib}
 exec(compile(injection,'generated-gallery-copy-injection','exec'),scope)
 actual=(public/'app.js').read_bytes();original=(ROOT/'app.js').read_bytes()
 assert actual.startswith(original+bytes([10])), 'Automation must append an actual newline.'
 subprocess.run([node,'--check',str(public/'app.js')],check=True)
 assert metadata['captureAutomation']['compiledSourceSHA256BeforeAutomation']==before
 assert metadata['captureAutomation']['view']==view and metadata['captureAutomation']['persistentWriteOrDocumentActionTriggered'] is False
 outside=Path(folder)/'outside-app.js';outside.write_bytes(original)
 (public/'app.js').unlink();(public/'app.js').symlink_to(outside)
 try:exec(compile(injection,'generated-gallery-symlink-guard','exec'),scope)
 except RuntimeError:pass
 else:raise SystemExit('Disposable gallery injection followed a symlink.')
 assert outside.read_bytes()==original
assert before=={name:hashlib.sha256((ROOT/name).read_bytes()).hexdigest() for name in names}
print('PASS '+view+': generated scene gate rejects hidden/unsafe/unstable/wrong UI and writes/document/purchase calls; full app.js syntax, symlink guard and unchanged source verified.')
`;

function productionDigests() {
  return Object.fromEntries([...PRODUCTION_FILES, 'index.html'].map(name => [name, createHash('sha256').update(readFileSync(join(ROOT, name))).digest('hex')]));
}

function fixture(family) {
  if (!Object.hasOwn(PREFERRED, family)) throw new Error('Unsupported screenshot fixture family.');
  const accountRows = family === 'iPhone' ? [
    ['demo-root', 'Örnek', null], ['demo-cash', 'Kasa', 'demo-root'],
  ] : [
    ['demo-root', 'Örnek İşletme', null], ['demo-cash', 'Kasa', 'demo-root'],
    ['demo-bank', 'Banka', 'demo-root'], ['demo-pos', 'POS', 'demo-root'],
  ];
  const accounts = accountRows.map(([id, name, parentId]) => ({ id, name, parentId, includeInParentTotals: true, createdAt: '2026-11-01T09:00:00.000Z' }));
  const transactions = [
    ['demo-root', 'income', 2000000, '2026-11-02', 'Örnek İşletme', 'Açılış bakiyesi'],
    ['demo-root', 'expense', 350000, '2026-11-03', 'Örnek Tedarikçi', 'Malzeme alımı'],
    ['demo-cash', 'income', 1850000, '2026-11-05', 'Örnek Müşteri', 'Satış tahsilatı'],
    ['demo-cash', 'expense', 420000, '2026-11-08', 'Örnek Tedarikçi', 'İşletme gideri'],
    ['demo-bank', 'income', 7420000, '2026-11-12', 'Örnek Müşteri', 'Hizmet bedeli'],
    ['demo-bank', 'expense', 2350000, '2026-11-16', 'Örnek İşletme', 'Kira ödemesi'],
    ['demo-pos', 'income', 3860000, '2026-11-20', 'Örnek Müşteri', 'Kartlı satış'],
    ['demo-pos', 'expense', 190000, '2026-11-23', 'Örnek İşletme', 'Banka komisyonu'],
  ].map(([kasaId, type, amountCents, date, customerName, description], index) => ({
    id: `demo-tx-${index + 1}`,
    kasaId: family === 'iPhone' ? (kasaId === 'demo-bank' ? 'demo-root' : kasaId === 'demo-pos' ? 'demo-cash' : kasaId) : kasaId,
    type, amountCents, date, customerName, description,
    attachments: [], createdAt: `${date}T12:00:00.000Z`,
  }));
  const data = Core.normalizeState({ version: 2, kasalar: accounts, transactions, activeKasaId: 'demo-root', revision: null });
  if (data.kasalar.filter(account => account.parentId === null).length !== 1) throw new Error('Screenshot fixture must remain within free single-root access.');
  return data;
}

function replaceOnce(text, before, after) {
  const first = text.indexOf(before);
  if (first < 0 || text.indexOf(before, first + before.length) >= 0) throw new Error('Native screenshot harness anchor changed; review before capturing.');
  return text.slice(0, first) + after + text.slice(first + before.length);
}

function prepareHarness(family, view = 'accounts') {
  if (!VIEWS.includes(view)) throw new Error('Unsupported screenshot view.');
  const outputFamily = view === 'accounts' ? family : `${family}-${view}`;
  let source = readFileSync(join(ROOT, 'scripts', 'smoke-ios.py'), 'utf8');
  source = replaceOnce(source, 'import argparse\n', 'import argparse\nimport hashlib\n');
  source = replaceOnce(source, 'ROOT = Path(__file__).resolve().parents[1]', `ROOT = Path(${JSON.stringify(ROOT)})`);
  source = replaceOnce(source, "ARTIFACTS = ROOT / 'test-artifacts'", `ARTIFACTS = Path(${JSON.stringify(join(OUTPUT, 'raw', outputFamily))})`);
  source = replaceOnce(source, "        command(['xcrun', 'simctl', 'bootstatus', device, '-b'], limit=300,\n", `        metadata['captureEnvironmentBudgets'] = {'simulatorBootSeconds': ${CAPTURE_BUDGET.simulatorBootSeconds}, 'framebufferReadinessSeconds': ${CAPTURE_BUDGET.framebufferReadinessSeconds}, 'framebufferAttemptSeconds': ${CAPTURE_BUDGET.framebufferAttemptSeconds}, 'harnessSeconds': ${CAPTURE_BUDGET.harnessSeconds}}\n        command(['xcrun', 'simctl', 'bootstatus', device, '-b'], limit=${CAPTURE_BUDGET.simulatorBootSeconds},\n`);
  source = replaceOnce(source, "        for service, budget in (('framebuffer', 120), ('application registry', 90)):\n",
    `        for service, budget in (('framebuffer', ${CAPTURE_BUDGET.framebufferReadinessSeconds}), ('application registry', 90)):\n`);
  source = replaceOnce(source, "                    limit = min(30, max(1, ready_deadline-time.monotonic()))\n",
    `                    limit = min(${CAPTURE_BUDGET.framebufferAttemptSeconds} if service == 'framebuffer' else 30, max(1, ready_deadline-time.monotonic()))\n`);
  source = replaceOnce(source, '        if not candidates:\n',
    `        preferred = ${JSON.stringify(PREFERRED[family])}\n        candidates = sorted([(runtime, item) for runtime, item in candidates if item.get('name') in preferred], key=lambda item: preferred.index(item[1]['name']))\n        if not candidates:\n`);
  const start = source.indexOf('        fixture = {');
  const end = source.indexOf('        raw = json.dumps(fixture,', start);
  if (start < 0 || end < 0 || source.indexOf('        fixture = {', start + 1) >= 0) throw new Error('Native fixture anchor changed; no capture attempted.');
  // Capacitor may truncate console payloads: keep the invisible revision marker
  // at the start of the raw file, never in an account name shown in the image.
  const seed = `        fixture = json.loads(${JSON.stringify(JSON.stringify(fixture(family)))})\n        fixture.pop('revision', None)\n        fixture = {'revision': marker, **fixture}\n`;
  source = source.slice(0, start) + seed + source.slice(end);
  source = replaceOnce(source, "        run('install', device, str(test_app), limit=120, stage='Install signed simulator test copy')",
    "        run('status_bar', device, 'override', '--time', '9:41', '--dataNetwork', 'wifi', '--wifiMode', 'active', '--wifiBars', '3', '--batteryState', 'charged', '--batteryLevel', '100', stage='Set screenshot status bar')\n        run('install', device, str(test_app), limit=120, stage='Install signed simulator test copy')");
  source = replaceOnce(source, "            if state_file.read_text(encoding='utf-8') != raw:\n                raise RuntimeError('Launching unexpectedly replaced the seeded native snapshot.')", "            if state_file.read_bytes() != raw.encode('utf-8'):\n                raise RuntimeError('Launching unexpectedly replaced the seeded native snapshot.')");
  source = replaceOnce(source, "            record['snapshotUnchanged'] = True", "            record['snapshotUnchanged'] = True\n            record['snapshotSHA256Before'] = hashlib.sha256(raw.encode('utf-8')).hexdigest()\n            record['snapshotSHA256After'] = hashlib.sha256(state_file.read_bytes()).hexdigest()");
  if (view !== 'accounts') {
    const automation = view === 'iap' ? IAP_AUTOMATION : galleryAutomation(view);
    const gateCall = view === 'iap' ? 'capture_iap_ui' : 'capture_gallery_ui';
    const gateArguments = view === 'iap' ? '' : `, ${JSON.stringify(view)}`;
    source = replaceOnce(source, '\ndef main():\n', '\n' + (view === 'iap' ? IAP_PYTHON_GATE : GALLERY_PYTHON_GATE) + '\ndef main():\n');
    const beforeSign = "        command(['codesign', '--force', '--deep', '--sign', '-', '--timestamp=none', str(test_app)], limit=45)";
    const injection = `        source_names = ${JSON.stringify(PRODUCTION_FILES)}\n        source_hashes = {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in source_names}\n        for name in source_names:\n            resource = test_app / 'public' / name\n            if (test_app / 'public').is_symlink() or resource.is_symlink() or not resource.resolve(strict=True).is_relative_to(test_app.resolve()):\n                raise RuntimeError('Simulator-copy resource escapes the disposable application; refusing to modify it.')\n        compiled_hashes = {name: hashlib.sha256((test_app / 'public' / name).read_bytes()).hexdigest() for name in source_names}\n        if source_hashes != compiled_hashes:\n            raise RuntimeError('Compiled simulator resources do not match unchanged production source.')\n        automation = ${JSON.stringify(automation)}\n        with (test_app / 'public' / 'app.js').open('a', encoding='utf-8') as target:\n            target.write('\\n' + automation + '\\n')\n        metadata['captureAutomation'] = {'view': ${JSON.stringify(view)}, 'testCopyOnly': True, 'actions': ${JSON.stringify(SCENES[view].actions)}, 'purchaseOrRestoreTriggered': False, 'persistentWriteOrDocumentActionTriggered': False, 'productionSourceSHA256': source_hashes, 'compiledSourceSHA256BeforeAutomation': compiled_hashes, 'disposableAppJSSHA256AfterAutomation': hashlib.sha256((test_app / 'public' / 'app.js').read_bytes()).hexdigest()}\n`;
    source = replaceOnce(source, beforeSign, injection + beforeSign);
    source = replaceOnce(source, "                        safe_area_layout(output, metadata['deviceType'])\n", `                        layout_before_capture = safe_area_layout(output, metadata['deviceType'])\n                        ${gateCall}(output, layout_before_capture${gateArguments})\n`);
    const record = "                            record.update({'safeAreaLayoutVerified': True, 'safeAreaLayout': layout})";
    source = replaceOnce(source, record, record + `\n                            record['captureUI'] = ${gateCall}(log_path.read_text(encoding='utf-8', errors='replace'), layout${gateArguments})`);
  }
  // The existing native read, unchanged file, two cold launches, paint and safe-area checks stay mandatory.
  for (const gate of ['for attempt in (1, 2):', "'safeAreaLayoutVerified': True", 'NATIVE_READ.search(output)', "state_file.read_bytes() != raw.encode('utf-8')", 'safe_area_layout(output,']) {
    if (!source.includes(gate)) throw new Error('A mandatory native screenshot proof gate is missing.');
  }
  return source;
}

function command(binary, args, options = {}) {
  const result = spawnSync(binary, args, { cwd: ROOT, encoding: 'utf8', timeout: 1_200_000, stdio: 'inherit', ...options });
  if (result.error || result.status !== 0) throw new Error(`${binary} failed (${result.status ?? result.error?.code ?? 'unknown'}).`);
  return result.stdout;
}

const EXPORT_PNG = String.raw`
import hashlib,json,sys
from pathlib import Path
from PIL import Image
source,destination,family=sys.argv[1:]
accepted={'iPhone':[(1179,2556),(1206,2622)],'iPad':[(2064,2752),(2048,2732)]}
with Image.open(source) as image:
    image.load()
    if image.format!='PNG' or image.mode not in ('RGB','RGBA') or image.size not in accepted[family]:
        raise SystemExit('Screenshot is not a supported, unscaled native PNG for the required display family.')
    if 'transparency' in image.info or (image.mode=='RGBA' and image.getchannel('A').getextrema()!=(255,255)):
        raise SystemExit('Screenshot contains transparent pixels; do not flatten or fabricate a background.')
    rgb=image.convert('RGB')
    expected=hashlib.sha256(rgb.tobytes()).hexdigest()
    options={key:image.info[key] for key in ('icc_profile','dpi') if key in image.info}
    rgb.save(destination,format='PNG',**options)
    size=image.size
with Image.open(destination) as exported:
    exported.load()
    if exported.mode!='RGB' or exported.size!=size or hashlib.sha256(exported.tobytes()).hexdigest()!=expected:
        raise SystemExit('Lossless RGB screenshot export verification failed.')
print(json.dumps({'width':size[0],'height':size[1],'mode':'RGB','opaque':True,'sourcePixelsPreserved':True,'rgbPixelSHA256':expected}))
`;

const CHECK_NATIVE_HARNESS = String.raw`
import ast,sys
source=sys.stdin.read();tree=ast.parse(source)
boot_calls=[node for node in ast.walk(tree) if isinstance(node,ast.Call) and isinstance(node.func,ast.Name) and node.func.id=='command' and node.args and isinstance(node.args[0],ast.List) and [getattr(item,'value',None) for item in node.args[0].elts[:3]]==['xcrun','simctl','bootstatus']]
assert len(boot_calls)==1
assert next(keyword.value.value for keyword in boot_calls[0].keywords if keyword.arg=='limit')==int(sys.argv[1])
readiness=[node for node in ast.walk(tree) if isinstance(node,ast.For) and isinstance(node.target,ast.Tuple) and [getattr(item,'id',None) for item in node.target.elts]==['service','budget']]
assert len(readiness)==1
readiness=readiness[0]
assert ast.literal_eval(readiness.iter)==(('framebuffer',int(sys.argv[2])),('application registry',90))
limits=[node for node in ast.walk(readiness) if isinstance(node,ast.Assign) and len(node.targets)==1 and isinstance(node.targets[0],ast.Name) and node.targets[0].id=='limit']
assert len(limits)==1
expected_limit=ast.parse(f"min({int(sys.argv[3])} if service == 'framebuffer' else 30, max(1, ready_deadline-time.monotonic()))",mode='eval').body
assert ast.dump(limits[0].value)==ast.dump(expected_limit)
class Clock:
    @staticmethod
    def monotonic(): return 100
limit_expression=compile(ast.Expression(body=limits[0].value),'generated-readiness-limit','eval')
for service,deadline,expected in [('framebuffer',1000,int(sys.argv[3])),('application registry',1000,30),('framebuffer',114,14),('application registry',100,1)]:
    assert eval(limit_expression,{'time':Clock,'service':service,'ready_deadline':deadline})==expected
framebuffer=[node for node in ast.walk(readiness) if isinstance(node,ast.If) and ast.dump(node.test)==ast.dump(ast.parse("service == 'framebuffer'",mode='eval').body)]
assert len(framebuffer)==1
framebuffer=framebuffer[0]
png_test=ast.parse("not ready_screenshot.is_file() or ready_screenshot.read_bytes()[:8] != b'\\x89PNG\\r\\n\\x1a\\n'",mode='eval').body
assert any(isinstance(node,ast.If) and ast.dump(node.test)==ast.dump(png_test) and any(isinstance(child,ast.Raise) for child in node.body) for node in framebuffer.body)
expected_screenshot=ast.parse("run('io', device, 'screenshot', '--type=png', str(ready_screenshot), limit=limit, stage=stage)",mode='eval').body
assert any(isinstance(node,ast.Call) and ast.dump(node)==ast.dump(expected_screenshot) for node in ast.walk(framebuffer))
metadata=[node for node in ast.walk(tree) if isinstance(node,ast.Assign) and len(node.targets)==1 and isinstance(node.targets[0],ast.Subscript) and isinstance(node.targets[0].value,ast.Name) and node.targets[0].value.id=='metadata' and isinstance(node.targets[0].slice,ast.Constant) and node.targets[0].slice.value=='captureEnvironmentBudgets']
assert len(metadata)==1
assert ast.literal_eval(metadata[0].value)=={'simulatorBootSeconds':int(sys.argv[1]),'framebufferReadinessSeconds':int(sys.argv[2]),'framebufferAttemptSeconds':int(sys.argv[3]),'harnessSeconds':int(sys.argv[4])}
assert "for attempt in (1, 2):" in source
assert "NATIVE_READ.search(output)" in source and "returned_fixture" in source
assert "safe_area_layout(output," in source and "'safeAreaLayoutVerified': True" in source
assert "'contentPaintDetected': True" not in source and "record['contentPaintDetected'] = True" in source
assert "state_file.read_bytes() != raw.encode('utf-8')" in source
assert "record['snapshotSHA256Before']" in source and "record['snapshotSHA256After']" in source
compile(source,'native-screenshot-harness','exec')
`;

function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check') {
    const samples = Object.fromEntries(Object.keys(PREFERRED).map(family => [family, fixture(family)]));
    if (JSON.stringify(Core.totals(samples.iPhone.transactions)) !== JSON.stringify(Core.totals(samples.iPad.transactions))) throw new Error('Family fixtures must preserve the same income, expense and balance totals.');
    for (const family of Object.keys(PREFERRED)) for (const view of VIEWS) command('python3', ['-c', CHECK_NATIVE_HARNESS,
      String(CAPTURE_BUDGET.simulatorBootSeconds), String(CAPTURE_BUDGET.framebufferReadinessSeconds),
      String(CAPTURE_BUDGET.framebufferAttemptSeconds), String(CAPTURE_BUDGET.harnessSeconds)],
      { input: prepareHarness(family, view), stdio: ['pipe', 'inherit', 'inherit'] });
    command('python3', ['-c', CHECK_IAP_HARNESS, ROOT, process.execPath], { input: prepareHarness('iPad', 'iap'), stdio: ['pipe', 'inherit', 'inherit'] });
    for (const view of GALLERY_VIEWS) {
      command('python3', ['-c', CHECK_GALLERY_HARNESS, ROOT, process.execPath, view], { input: prepareHarness('iPhone', view), stdio: ['pipe', 'inherit', 'inherit'] });
      new Function(galleryAutomation(view));
    }
    new Function(IAP_AUTOMATION);
    command('python3', ['-c', 'import sys; compile(sys.stdin.read(), "lossless-screenshot-export", "exec")'], { input: EXPORT_PNG, stdio: ['pipe', 'inherit', 'inherit'] });
    console.log(JSON.stringify({ checked: true, views: VIEWS, galleryMatrix: Object.keys(PREFERRED).flatMap(family => GALLERY_VIEWS.map(view => ({ family, view }))), fixtures: Object.fromEntries(Object.entries(samples).map(([family, data]) => [family, { sampleAccounts: data.kasalar.length, freeRootAccounts: data.kasalar.filter(account => account.parentId === null).length, sampleTransactions: data.transactions.length, totals: Core.totals(data.transactions) }])), productionSourceSHA256: productionDigests(), sourceHarnessFileUnmodified: true, acceptedPortraitDimensions: ACCEPTED }));
    return;
  }
  const options = {};
  if (args.length % 2) throw new Error('Screenshot arguments require option/value pairs.');
  for (let index = 0; index < args.length; index += 2) {
    if (!['--app', '--family', '--view'].includes(args[index]) || Object.hasOwn(options, args[index])) throw new Error('Unsupported or duplicate screenshot argument.');
    options[args[index]] = args[index + 1];
  }
  const family = options['--family'];
  const view = options['--view'] || 'accounts';
  if (!options['--app'] || !Object.hasOwn(PREFERRED, family) || !VIEWS.includes(view)) throw new Error('Usage: node scripts/ios-app-store-screenshots.mjs --app <Debug simulator App.app> --family iPhone|iPad [--view accounts|list|entry|stats|settings|iap]; or --check. Workflow gallery mode expands to four independent new scenes.');
  if (process.platform !== 'darwin') throw new Error('Native capture requires macOS and an installed matching Xcode/iOS Simulator runtime.');
  const app = resolve(ROOT, options['--app']);
  const data = fixture(family);
  const productionBefore = productionDigests();
  if (!isAbsolute(app) || !app.endsWith('.app') || !existsSync(join(app, 'Info.plist'))) throw new Error('Compiled simulator application was not found.');
  const outputFamily = view === 'accounts' ? family : `${family}-${view}`;
  const dir = join(OUTPUT, outputFamily), raw = join(OUTPUT, 'raw', outputFamily);
  if (existsSync(dir) || existsSync(raw)) throw new Error('Capture output already exists; use a fresh job instead of accepting stale screenshots.');
  mkdirSync(dir, { recursive: true });
  mkdirSync(raw, { recursive: true });
  const temporary = mkdtempSync(join(tmpdir(), 'bhu-store-screenshot-'));
  try {
    const harness = join(temporary, 'capture.py');
    writeFileSync(harness, prepareHarness(family, view), { mode: 0o600 });
    command('python3', [harness, app, BUNDLE, '--device-family', family, '--timeout', String(CAPTURE_BUDGET.harnessSeconds)], { timeout: CAPTURE_BUDGET.watchdogMilliseconds });
    const evidence = JSON.parse(readFileSync(join(raw, 'native-ios-startup.json'), 'utf8'));
    if (evidence.bundleId !== BUNDLE || evidence.deviceFamily !== family || evidence.launches?.length !== 2 || evidence.launches.some(item => !item.nativeRead || !item.fixtureReturnedToJS || !item.contentPaintDetected || !item.safeAreaLayoutVerified || !item.snapshotUnchanged || !/^[a-f0-9]{64}$/.test(item.snapshotSHA256Before || '') || item.snapshotSHA256Before !== item.snapshotSHA256After)) throw new Error('Required native screenshot proof is incomplete.');
    if (view === 'iap' && (!evidence.captureAutomation?.testCopyOnly || evidence.captureAutomation.purchaseOrRestoreTriggered !== false || evidence.launches.some(item => item.captureUI?.ready !== true))) throw new Error('Actual native IAP UI capture proof is incomplete.');
    if (GALLERY_VIEWS.includes(view) && (!evidence.captureAutomation?.testCopyOnly || evidence.captureAutomation.view !== view || evidence.captureAutomation.purchaseOrRestoreTriggered !== false || evidence.captureAutomation.persistentWriteOrDocumentActionTriggered !== false || evidence.launches.some(item => item.captureUI?.view !== view || item.captureUI.ready !== true || item.captureUI.readOnlyBridgeCallsVerified !== true))) throw new Error('Actual native gallery scene proof is incomplete.');
    const productionAfter = productionDigests();
    if (JSON.stringify(productionBefore) !== JSON.stringify(productionAfter)) throw new Error('Production source changed during screenshot capture.');
    const name = SCENES[view].file;
    const destination = join(dir, name);
    const exported = command('python3', ['-c', EXPORT_PNG, join(raw, 'native-ios-startup.png'), destination, family], { stdio: ['ignore', 'pipe', 'inherit'] });
    const pixels = JSON.parse(exported);
    if (GALLERY_VIEWS.includes(view) && (pixels.width !== GALLERY_TARGET[family][0] || pixels.height !== GALLERY_TARGET[family][1])) throw new Error('Gallery screenshots must match the approved account-image display dimensions; select a matching simulator, never resize.');
    const report = { bundleId: BUNDLE, sourceCommit: process.env.GITHUB_SHA || null, nativeSimulator: true, simulatorModel: evidence.deviceType,
      sdk: evidence.activeSDK, runtime: evidence.runtime, family, view, buildConfiguration: 'Debug', productionSourceModified: false,
      captureEnvironmentBudgets: evidence.captureEnvironmentBudgets,
      productionSourceSHA256Before: productionBefore, productionSourceSHA256After: productionAfter,
      disposableCopyAutomation: view === 'accounts' ? null : evidence.captureAutomation,
      syntheticSampleOnly: true, freeRootAccounts: data.kasalar.filter(account => account.parentId === null).length,
      accountCount: data.kasalar.length, transactionCount: data.transactions.length, storeKitEntitlementBypass: false,
      capture: 'Actual simctl framebuffer after native file read and stable UIKit/DOM safe-area checks', coldLaunchesVerified: 2,
      nativeEvidence: evidence.launches.map(item => ({ nativeRead: item.nativeRead, fixtureReturnedToJS: item.fixtureReturnedToJS, contentPaintDetected: item.contentPaintDetected, safeAreaLayoutVerified: item.safeAreaLayoutVerified, snapshotUnchanged: item.snapshotUnchanged, snapshotSHA256Before: item.snapshotSHA256Before, snapshotSHA256After: item.snapshotSHA256After, captureUI: item.captureUI || null })),
      screenshot: name, screenshotSHA256: createHash('sha256').update(readFileSync(destination)).digest('hex'), ...pixels,
      specification: SPEC, screenshotScope: SCENES[view].scope,
      iapUI: view === 'iap' ? evidence.launches.at(-1).captureUI : null, requiresVisualReview: true,
      galleryUI: GALLERY_VIEWS.includes(view) ? evidence.launches.at(-1).captureUI : null,
      doesNotVerify: ['Scenes outside this capture', 'Real-device StoreKit purchase or restoration', 'Hardware protection', 'App Store review or release approval'] };
    writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
    if (JSON.stringify(productionBefore) !== JSON.stringify(productionDigests())) throw new Error('Production source changed during screenshot capture.');
  }
}

export { fixture, galleryAutomation, prepareHarness, GALLERY_VIEWS };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(`Screenshot capture stopped: ${error.message}`); process.exitCode = 1; }
}
