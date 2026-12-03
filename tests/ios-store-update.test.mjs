import test from 'node:test';
import assert from 'node:assert/strict';
import { APP_ID, BUNDLE, VERSION, BUILD, UpdateError, assertUpdateRequest, createUpdateClient, readAll, validateInputs, compileUpdatePlan, applyUpdatePlan, summarizeUpdate } from '../scripts/ios-store-update.mjs';

const nowSeconds = 1800000000, sourceCommit = 'a'.repeat(40);
const metadata = { name: 'BHU: Harcama ve Hesap Takibi', subtitle: 'Gelir, gider ve bakiye', publisher: 'Fevzi Çakmak', supportEmail: 'fvzckmk35@gmail.com', supportURL: 'https://fevzicakmak.github.io/BHU/support.html', privacyPolicyURL: 'https://fevzicakmak.github.io/BHU/privacy.html', description: 'Gelir gider kayıtlarınızı ana ve alt hesaplarla takip edin.', keywords: 'bütçe,kasa,cari,işlem,kayıt,kaydet,masraf,defter,yedek,makbuz,çevrimdışı,takip', promotionalText: 'Bir ana hesap ve alt hesapları ücretsiz.', reviewNotes: 'Türkçe mağaza notu', productDisplayName: 'BHU Çoklu Hesap', productDescription: 'Kalıcı ek ana hesap hakkı.' };
const notes = 'BHU version 1.0.1, build 6.1. Listing refresh only.', whatsNew = 'Mağaza açıklamaları ve ekran görüntüleri güncellendi.';
const input = { metadata, notes, whatsNew, sourceCommit, nowSeconds };
const link = (type, id) => ({ data: id === null ? null : { type, id } });
const row = (type, id, attributes = {}, relationships = {}) => ({ type, id, attributes, relationships });
const copy = value => structuredClone(value);
function fakeStore({ draft = true, targetReview = true, review404 = false } = {}) {
  const calls = [], writes = [];
  const app = row('apps', APP_ID, { bundleId: BUNDLE, primaryLocale: 'tr' });
  const live = row('appStoreVersions', 'live-version', { versionString: '1.0', platform: 'IOS', appVersionState: 'READY_FOR_DISTRIBUTION', copyright: '2026 Fevzi Çakmak', releaseType: 'AFTER_APPROVAL', usesIdfa: false }, { app: link('apps', APP_ID), build: link('builds', 'old-build') });
  const target = row('appStoreVersions', 'new-version', { ...live.attributes, versionString: VERSION, appVersionState: 'PREPARE_FOR_SUBMISSION' }, { app: link('apps', APP_ID), build: link('builds', null) });
  const liveInfo = row('appInfos', 'live-info', { state: 'READY_FOR_DISTRIBUTION' }, { app: link('apps', APP_ID), primaryCategory: link('appCategories', 'FINANCE') });
  const newInfo = row('appInfos', 'new-info', { state: 'PREPARE_FOR_SUBMISSION' }, copy(liveInfo.relationships));
  const infoTr = row('appInfoLocalizations', 'info-tr==', { locale: 'tr', name: 'BHU', subtitle: 'Ana ve alt hesaplarla kasa', privacyPolicyUrl: metadata.privacyPolicyURL, privacyChoicesUrl: null }, { appInfo: link('appInfos', 'new-info') });
  const infoEn = row('appInfoLocalizations', 'info-en', { ...infoTr.attributes, locale: 'en-US', name: 'BHU' }, copy(infoTr.relationships));
  const versionTr = row('appStoreVersionLocalizations', 'version-tr', { locale: 'tr', description: 'Eski açıklama', keywords: 'hesap,harcama', promotionalText: 'Eski metin', whatsNew: null, supportUrl: metadata.supportURL, marketingUrl: null }, { appStoreVersion: link('appStoreVersions', 'new-version') });
  const versionEn = row('appStoreVersionLocalizations', 'version-en', { ...versionTr.attributes, locale: 'en-US' }, copy(versionTr.relationships));
  const publishedReview = row('appStoreReviewDetails', 'live-review', { notes: 'Old live notes', contactFirstName: 'Private', contactLastName: 'Contact', contactEmail: 'private@example.test', contactPhone: '+15550000111', demoAccountRequired: true, demoAccountName: 'private-demo', demoAccountPassword: 'private-password' }, { appStoreVersion: link('appStoreVersions', 'live-version') });
  const draftReview = row('appStoreReviewDetails', 'new-review', { ...publishedReview.attributes, notes: 'Old copied notes' }, { appStoreVersion: link('appStoreVersions', 'new-version') });
  const preRelease = row('preReleaseVersions', 'new-marketing', { version: VERSION, platform: 'IOS' });
  const build = row('builds', 'new-build', { version: BUILD, processingState: 'VALID', expired: false }, { app: link('apps', APP_ID), preReleaseVersion: link('preReleaseVersions', preRelease.id) });
  const state = { app, versions: [live, ...(draft ? [target] : [])], infos: [liveInfo, ...(draft ? [newInfo] : [])], infoLocalizations: [infoTr, infoEn], versionLocalizations: [versionTr, versionEn], targetReview: targetReview ? draftReview : null, publishedReview, build, preRelease };
  const collection = (rows, included = []) => ({ data: copy(rows), included: copy(included) });
  async function request(method, path, parameters = {}, body) {
    calls.push({ method, path, parameters: copy(parameters), body: copy(body) });
    assertUpdateRequest(method, path, body);
    if (method !== 'GET') {
      writes.push({ method, path, body: copy(body) });
      if (path === '/v1/appStoreVersions') { state.versions.push(copy(target)); state.infos.push(copy(newInfo)); return { data: copy(target) }; }
      if (path.endsWith('/relationships/build')) { state.versions.find(x => x.id === 'new-version').relationships.build = link('builds', body.data.id); return null; }
      if (path === '/v1/appStoreReviewDetails') { state.targetReview = row('appStoreReviewDetails', 'copied-review', copy(body.data.attributes), copy(body.data.relationships)); return { data: copy(state.targetReview) }; }
      const resource = [...state.infoLocalizations, ...state.versionLocalizations, ...(state.targetReview ? [state.targetReview] : [])].find(x => x.id === body.data.id);
      assert.ok(resource, 'unknown fake write'); Object.assign(resource.attributes, body.data.attributes); return { data: copy(resource) };
    }
    if (path === '/v1/apps') return collection([state.app]);
    if (path === `/v1/apps/${APP_ID}/appStoreVersions`) return collection(state.versions, [row('builds', 'old-build', { version: '5.1' }), row('builds', 'new-build', { version: BUILD })]);
    if (path === `/v1/apps/${APP_ID}/appInfos`) return collection(state.infos);
    if (path === '/v1/appInfos/new-info/appInfoLocalizations') return collection(state.infoLocalizations);
    if (path === '/v1/appStoreVersions/new-version/appStoreVersionLocalizations') return collection(state.versionLocalizations);
    if (path === '/v1/appStoreVersions/new-version/appStoreReviewDetail') {
      if (!state.targetReview && review404) throw new UpdateError('Apple request was rejected.', { outcome: 'rejected', httpStatus: 404 });
      const value = copy(state.targetReview); if (value && !parameters['fields[appStoreReviewDetails]'].includes('contactPhone')) value.attributes = { notes: value.attributes.notes }; return { data: value };
    }
    if (path === '/v1/appStoreVersions/live-version/appStoreReviewDetail') return { data: copy(state.publishedReview) };
    if (path === '/v1/builds') return collection([state.build], [state.preRelease]);
    throw new Error('unknown fake read: ' + path);
  }
  return { request, state, calls, writes, live, liveInfo, target, infoTr, versionTr };
}

test('create stage creates only fixed new draft, preserves declarations and published version, and verifies it', async () => {
  const store = fakeStore({ draft: false }), before = copy(store.live);
  const plan = await compileUpdatePlan({ ...input, request: store.request, stage: 'create' });
  assert.equal(plan.operations.length, 1); assert.equal(plan.operations[0].body.data.attributes.releaseType, 'AFTER_APPROVAL'); assert.equal(plan.operations[0].body.data.attributes.usesIdfa, false); assert.equal(plan.operations[0].body.data.relationships.build, undefined);
  const receipts = [], result = await applyUpdatePlan({ ...input, request: store.request, plan, record: r => receipts.push(copy(r)) });
  assert.equal(result.status, 'completed'); assert.equal(result.targetVersionId, 'new-version'); assert.equal(store.writes.length, 1); assert.equal(receipts[0].operations.length, 0); assert.equal(receipts[1].operations[0].outcome, 'attempting'); assert.deepEqual(store.live, before);
});
test('create stage reuses existing editable 1.0.1 without another POST', async () => {
  const store = fakeStore(), plan = await compileUpdatePlan({ ...input, request: store.request, stage: 'create' });
  assert.deepEqual(plan.operations, []); assert.equal((await applyUpdatePlan({ ...input, request: store.request, plan })).status, 'completed'); assert.equal(store.writes.length, 0);
});
test('other active iOS draft and foreign app resources block all writes', async () => {
  for (const foreign of [false, true]) {
    const store = fakeStore({ draft: false });
    if (foreign) store.live.relationships.app = link('apps', '999');
    else store.state.versions.push(row('appStoreVersions', 'other', { ...store.live.attributes, versionString: '1.2', appVersionState: 'REJECTED' }, copy(store.live.relationships)));
    await assert.rejects(compileUpdatePlan({ ...input, request: store.request, stage: 'create' }), /parent|active/); assert.equal(store.writes.length, 0);
  }
});
test('metadata patches only new Turkish fields and existing notes, preserves URLs, other locales and private contacts', async () => {
  const store = fakeStore(), live = copy(store.live), info = copy(store.liveInfo), other = copy([store.state.infoLocalizations[1], store.state.versionLocalizations[1]]), contact = copy(store.state.targetReview.attributes);
  const plan = await compileUpdatePlan({ ...input, request: store.request, stage: 'metadata' });
  assert.equal(plan.operations.length, 3); assert.ok(plan.operations.every(op => op.method === 'PATCH'));
  assert.ok(!JSON.stringify(plan).includes('private-password')); assert.ok(!JSON.stringify(plan).includes('+15550000111')); assert.ok(!store.calls.some(call => call.path.includes('live-version/appStoreReviewDetail')));
  const result = await applyUpdatePlan({ ...input, request: store.request, plan }); assert.equal(result.status, 'completed'); assert.equal(store.infoTr.attributes.name, metadata.name); assert.equal(store.versionTr.attributes.whatsNew, whatsNew);
  assert.deepEqual(store.live, live); assert.deepEqual(store.liveInfo, info); assert.deepEqual([store.state.infoLocalizations[1], store.state.versionLocalizations[1]], other);
  assert.deepEqual({ ...store.state.targetReview.attributes, notes: contact.notes }, contact); assert.equal(store.infoTr.attributes.privacyPolicyUrl, metadata.privacyPolicyURL); assert.equal(store.versionTr.attributes.supportUrl, metadata.supportURL);
  assert.ok(store.calls.filter(call => call.path.endsWith('/appInfos')).every(call => call.parameters.include.includes('app') && call.parameters.include.includes('primaryCategory')));
});
test('missing review (404) copies live contact once privately; sanitized summaries and receipts omit it', async () => {
  const store = fakeStore({ targetReview: false, review404: true }), plan = await compileUpdatePlan({ ...input, request: store.request, stage: 'metadata' });
  const creation = plan.operations.find(op => op.method === 'POST'); assert.equal(creation.body.data.attributes.demoAccountPassword, 'private-password');
  assert.ok(JSON.stringify(plan).includes('+15550000111')); assert.ok(!JSON.stringify(summarizeUpdate(plan)).includes('+15550000111'));
  const result = await applyUpdatePlan({ ...input, request: store.request, plan }); assert.equal(result.status, 'completed'); assert.ok(!JSON.stringify(result).includes('private-password')); assert.equal(store.state.targetReview.attributes.contactPhone, '+15550000111'); assert.equal(store.writes.filter(x => x.method === 'POST').length, 1);
});
test('build stage attaches only 6.1 with marketing 1.0.1 and accepts HTTP204-style null result', async () => {
  const store = fakeStore(), plan = await compileUpdatePlan({ ...input, request: store.request, stage: 'build' });
  assert.equal(plan.operations[0].body.data.id, 'new-build'); assert.equal((await applyUpdatePlan({ ...input, request: store.request, plan })).status, 'completed'); assert.equal(store.writes.length, 1); assert.equal(store.live.relationships.build.data.id, 'old-build');
});
test('old marketing version, invalid/expired build, foreign build and old selected build cannot be attached', async () => {
  for (const alter of [store => { store.state.preRelease.attributes.version = '1.0'; }, store => { store.state.build.attributes.expired = true; }, store => { store.state.build.attributes.processingState = 'PROCESSING'; }, store => { store.state.build.relationships.app = link('apps', '999'); }, store => { store.target.relationships.build = link('builds', 'old-build'); }]) {
    const store = fakeStore(); alter(store); await assert.rejects(compileUpdatePlan({ ...input, request: store.request, stage: 'build' })); assert.equal(store.writes.length, 0);
  }
});
test('stale source, changed baseline, expired plan and unsafe UTF8 keywords fail before mutation', async () => {
  const store = fakeStore(), plan = await compileUpdatePlan({ ...input, request: store.request, stage: 'metadata' });
  await assert.rejects(applyUpdatePlan({ ...input, request: store.request, plan, sourceCommit: 'b'.repeat(40) }), /stale/);
  store.versionTr.attributes.marketingUrl = 'https://changed.example'; await assert.rejects(applyUpdatePlan({ ...input, request: store.request, plan }), /stale/);
  await assert.rejects(applyUpdatePlan({ ...input, request: store.request, plan, nowSeconds: nowSeconds + 1801 }), /expired/);
  assert.throws(() => validateInputs({ ...input, metadata: { ...metadata, keywords: 'ş'.repeat(51) } }), /UTF-8/); assert.equal(store.writes.length, 0);
});
test('changed URLs, missing parent include and ambiguity in editable appInfo fail closed', async () => {
  for (const alter of [store => { store.infoTr.attributes.privacyPolicyUrl = 'https://changed.test'; }, store => { delete store.state.infos[1].relationships.primaryCategory.data; }, store => { store.state.infos.push({ ...copy(store.state.infos[1]), id: 'ambiguous-info' }); }]) {
    const store = fakeStore(); alter(store); await assert.rejects(compileUpdatePlan({ ...input, request: store.request, stage: 'metadata' })); assert.equal(store.writes.length, 0);
  }
});
test('record failure prevents writes, and unknown creation result is never blindly retried', async () => {
  const store = fakeStore({ draft: false }), plan = await compileUpdatePlan({ ...input, request: store.request, stage: 'create' });
  await assert.rejects(applyUpdatePlan({ ...input, request: store.request, plan, record() { throw new Error('disk full'); } }), /disk full/); assert.equal(store.writes.length, 0);
  let attempts = 0; const receipts = [], request = async (...args) => { if (args[0] === 'POST') { attempts++; throw new UpdateError('unknown result', { outcome: 'unknown' }); } return store.request(...args); };
  await assert.rejects(applyUpdatePlan({ ...input, request, plan, record: r => receipts.push(copy(r)) }), error => { assert.equal(error.receipt.status, 'stopped'); assert.equal(error.receipt.operations[0].outcome, 'unknown'); return true; }); assert.equal(attempts, 1); assert.equal(receipts.at(-1).status, 'stopped');
});
test('rejected metadata operation stops with sanitized partial receipt and no later writes', async () => {
  const store = fakeStore(), plan = await compileUpdatePlan({ ...input, request: store.request, stage: 'metadata' }); let n = 0;
  const request = async (...args) => { if (args[0] === 'PATCH' && ++n === 2) throw new UpdateError('server contains private diagnostic', { outcome: 'rejected', httpStatus: 409 }); return store.request(...args); };
  await assert.rejects(applyUpdatePlan({ ...input, request, plan }), error => { assert.equal(error.receipt.operations[0].outcome, 'accepted'); assert.equal(error.receipt.operations[1].httpStatus, 409); assert.ok(!error.message.includes('private diagnostic')); return true; }); assert.equal(n, 2); assert.equal(store.writes.length, 1);
});
test('pagination retains original scope while accepting omitted/reordered CSV fields', async () => {
  const path = `/v1/apps/${APP_ID}/appStoreVersions`, parameters = { include: 'app,build', 'fields[appStoreVersions]': 'platform,versionString', limit: '200' }, calls = [];
  const request = async (method, p, q) => { calls.push(copy(q)); if (calls.length === 1) return { data: [row('appStoreVersions', 'a')], links: { next: `https://api.appstoreconnect.apple.com${path}?cursor=page2&include=build,app&fields%5BappStoreVersions%5D=versionString,platform` } }; return { data: [row('appStoreVersions', 'b')], meta: { paging: { total: 2 } } }; };
  assert.equal((await readAll(request, path, parameters, 'appStoreVersions')).data.length, 2); assert.deepEqual(calls[1], { ...parameters, cursor: 'page2' });
});
test('pagination rejects foreign origins, duplicate parameters and conflicting scope', async () => {
  const path = `/v1/apps/${APP_ID}/appStoreVersions`;
  for (const next of [`https://evil.test${path}?cursor=x`, `https://api.appstoreconnect.apple.com${path}?cursor=x&cursor=y`, `https://api.appstoreconnect.apple.com${path}?cursor=x&include=app`]) {
    await assert.rejects(readAll(async () => ({ data: [], links: { next } }), path, { include: 'app,build' }, 'appStoreVersions'));
  }
});
test('writer route and body allowlist blocks submission, release, IAP, prices, territories, galleries and live text fields', () => {
  for (const [method, path] of [['POST', '/v1/reviewSubmissions'], ['PATCH', '/v1/appStoreVersions/live-version'], ['POST', '/v1/appStoreVersionReleaseRequests'], ['POST', '/v1/appPriceSchedules'], ['PATCH', '/v1/territoryAvailabilities/x'], ['POST', '/v1/appScreenshots'], ['GET', '/v1/apps/other/appInfos']]) assert.throws(() => assertUpdateRequest(method, path, {}));
  assert.throws(() => assertUpdateRequest('PATCH', '/v1/appInfoLocalizations/x', { data: { type: 'appInfoLocalizations', id: 'x', attributes: { privacyPolicyUrl: 'https://changed.test' } } }));
  assert.throws(() => assertUpdateRequest('PATCH', '/v1/appStoreReviewDetails/x', { data: { type: 'appStoreReviewDetails', id: 'x', attributes: { contactPhone: '+15550000222' } } }));
});
test('network client checks expiration on every request, refuses redirects and never logs Apple diagnostics', async () => {
  let clock = nowSeconds; const jwt = value => Buffer.from(JSON.stringify(value)).toString('base64url'), session = { appId: APP_ID, token: `${jwt({ alg: 'ES256' })}.${jwt({ aud: 'appstoreconnect-v1', iat: nowSeconds, exp: nowSeconds + 300 })}.signature`, expiresAt: nowSeconds + 300 };
  let sent = 0; const request = createUpdateClient(session, { now: () => clock, fetchImpl: async (url, options) => { sent++; assert.equal(options.redirect, 'error'); return new Response('sensitive server content', { status: 409 }); } });
  await assert.rejects(request('GET', '/v1/apps'), error => error.message === 'Apple request was rejected.' && error.httpStatus === 409); clock += 295; await assert.rejects(request('GET', '/v1/apps')); assert.equal(sent, 1);
});
