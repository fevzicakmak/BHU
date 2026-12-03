#!/usr/bin/env python3
"""Diagnostic-only browser geometry checks for native screenshot automation.

Run: python tests/gallery-screenshots.py (Python Playwright + Chromium required).
The native bridge is explicitly stubbed here. These checks and browser images
are feasibility evidence; only the macOS workflow produces native candidates.
"""
import ast
import hashlib
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'test-artifacts' / 'gallery-browser-diagnostics'
SOURCES = ['app.js', 'core.js', 'styles.css', 'index.html', 'native.js', 'autocomplete.js', 'suggestions.js', 'drag.js']
VIEWS = ['list', 'entry', 'stats', 'settings']
EXPORT = """
import { fixture, galleryAutomation, prepareHarness } from './scripts/ios-app-store-screenshots.mjs';
const [family,view]=process.argv.slice(1);
console.log(JSON.stringify({fixture:fixture(family),automation:galleryAutomation(view),harness:prepareHarness(family,view)}));
"""


def digests():
    return {name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in SOURCES}


def run():
    before = digests()
    OUTPUT.mkdir(parents=True, exist_ok=True)
    results = []
    with sync_playwright() as playwright:
        executable = os.environ.get('BROWSER_EXECUTABLE') or ('/usr/bin/chromium' if Path('/usr/bin/chromium').exists() else None)
        browser = playwright.chromium.launch(executable_path=executable, headless=True, args=['--no-sandbox'])
        for family, width, height, top, bottom in [('iPhone', 402, 874, 62, 34), ('iPad', 1032, 1376, 24, 20)]:
            for view in VIEWS:
                exported = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', EXPORT, family, view], cwd=ROOT, text=True))
                raw = json.dumps(exported['fixture'], ensure_ascii=False)
                context = browser.new_context(viewport={'width': width, 'height': height})
                # Simulate only read access. Every other method is recorded and
                # rejected, and the native gate also checks those call records.
                context.add_init_script("""
                window.__galleryCalls=[];
                window.Capacitor={isNativePlatform:()=>true,getPlatform:()=> 'ios',registerPlugin:name=>new Proxy({},{get:(_,method)=>async()=>{
                  window.__galleryCalls.push('To Native -> '+name+' '+String(method));
                  if(name==='KasaStorage'&&method==='read')return {raw: RAW};
                  throw Error('Unexpected diagnostic bridge call');
                }})};
                document.addEventListener('DOMContentLoaded',()=>{
                  document.documentElement.style.setProperty('--bhu-safe-top','TOPpx');
                  document.documentElement.style.setProperty('--bhu-safe-bottom','BOTTOMpx');
                });
                """.replace('RAW', json.dumps(raw)).replace('TOPpx', str(top) + 'px').replace('BOTTOMpx', str(bottom) + 'px'))

                def route(request):
                    path = urlparse(request.request.url).path.lstrip('/') or 'index.html'
                    file = ROOT / path
                    if not file.is_file() or file.parent != ROOT:
                        request.fulfill(status=404, body='Not found')
                        return
                    body = file.read_bytes()
                    if path == 'app.js':
                        body += ('\n' + exported['automation'] + '\n').encode()
                    request.fulfill(body=body, content_type=mimetypes.guess_type(str(file))[0] or 'text/plain')

                context.route('https://bhu.test/**', route)
                page = context.new_page()
                reports, errors = [], []
                page.on('console', lambda message: reports.append(message.text) if message.text.startswith('BHU_CAPTURE_UI ') else None)
                page.on('pageerror', lambda error: errors.append(str(error)))
                page.goto('https://bhu.test/')
                for _ in range(80):
                    if len(reports) >= 3 or errors:
                        break
                    page.wait_for_timeout(100)
                assert not errors, (family, view, errors)
                assert len(reports) >= 3, (family, view, reports)
                calls = page.evaluate('window.__galleryCalls')
                assert calls == ['To Native -> KasaStorage read'], (family, view, calls)
                tree = ast.parse(exported['harness'])
                gate = next(item for item in tree.body if isinstance(item, ast.FunctionDef) and item.name == 'capture_gallery_ui')
                namespace = {'json': json, 'math': math, 're': re}
                exec(compile(ast.Module(body=[gate], type_ignores=[]), 'generated-gallery-browser-gate', 'exec'), namespace)
                safe = {'top': top, 'right': width, 'bottom': height - bottom, 'left': 0}
                proof = namespace['capture_gallery_ui']('\n'.join(calls + reports), {'safe': safe}, view)
                if view == 'entry':
                    preparation = proof.get('entryLayoutPreparation', [])
                    assert len(preparation) == 2, (family, view, 'Missing genuine form-layout waits')
                    assert all(item['stableSamples'] >= 5 and item['stableMilliseconds'] >= 500
                               and len(item['bounds']) == 4 and item['nativeInsets']['top'] == top
                               and item['nativeInsets']['bottom'] == bottom and len(item['headerBounds']) == 4
                               and len(item['viewport']) == 4 for item in preparation), (family, view, preparation)
                assert page.evaluate('device.currentRaw()') == raw
                assert page.evaluate('document.activeElement?.tagName') not in ['INPUT', 'TEXTAREA'], (family, view, 'Unexpected focused text input')
                image = family + '-' + view + '-browser-diagnostic.png'
                page.screenshot(path=str(OUTPUT / image))
                results.append({'family': family, 'view': view, 'assumedSafeBounds': safe, 'captureUI': proof, 'stubbedBridgeCalls': calls, 'browserDiagnosticImage': image})
                context.close()
                print('PASS diagnostic browser:', family, view, flush=True)
        browser.close()
    assert before == digests(), 'Production source changed during diagnostic browser checks.'
    report = {'diagnosticOnly': True, 'nativeSimulator': False, 'nativeBridgeStubbed': True, 'suitableForAppStoreUpload': False,
              'productionSourceSHA256Before': before, 'productionSourceSHA256After': digests(), 'results': results}
    (OUTPUT / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    print('PASS all eight diagnostic scene geometries; production source unchanged. Native macOS capture is still required.')


if __name__ == '__main__':
    run()
