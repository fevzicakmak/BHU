import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { APP_ID, BUNDLE, VERSION, BUILD, ReviewError, assertReviewRequest, sanitizeReviewErrors, createReviewClient, compileReviewReadiness, compileReviewPlan, summarizeReviewPlan, inspectReview, submitReviewPlan } from '../scripts/ios-store-update-review.mjs';

// Synthetic public inputs, private contact fixtures and mocked Apple responses.
// These tests read no credential/contact files and make no network requests.
const epoch = 1800000000, sourceCommit = 'a'.repeat(40), reviewedManifestSha256 = 'b'.repeat(64);
const metadata = { name: 'BHU: Harcama ve Hesap Takibi', subtitle: 'Gelir, gider ve bakiye', publisher: 'Fevzi Çakmak', supportEmail: 'fvzckmk35@gmail.com', supportURL: 'https://fevzicakmak.github.io/BHU/support.html', privacyPolicyURL: 'https://fevzicakmak.github.io/BHU/privacy.html', description: 'Gelir ve giderlerinizi kaydedin.', promotionalText: 'Bir ana hesap ve alt hesapları ücretsiz.', keywords: 'bütçe,kaydet,takip' };
const notes = 'BHU 1.0.1 / build 6.1; store gallery and listing refresh.', whatsNew = 'Mağaza sayfası yenilendi.';
const copy = value => structuredClone(value), digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const link = (type, id) => ({ data: id === null ? null : { type, id } });
const row = (type, id, attributes = {}, relationships = {}) => ({ type, id, attributes, relationships });
const scenes = ['list', 'entry', 'accounts', 'stats', 'settings'];
function fakeStore({ draft = false, item = false, mutate = () => {} } = {}) {
  const calls = [], writes = [], records = [], app = link('apps', APP_ID);
  const version = row('appStoreVersions', 'new-version', { versionString: VERSION, platform: 'IOS', appVersionState: 'PREPARE_FOR_SUBMISSION', releaseType: 'AFTER_APPROVAL' }, { app, build: link('builds', 'new-build') });
  const preRelease = row('preReleaseVersions', 'new-marketing', { version: VERSION, platform: 'IOS' });
  const build = row('builds', 'new-build', { version: BUILD, processingState: 'VALID', expired: false }, { app, preReleaseVersion: link('preReleaseVersions', preRelease.id) });
  const contact = row('appStoreReviewDetails', 'review-contact', { notes, contactFirstName: 'Private', contactLastName: 'Fixture', contactPhone: '+15550000111', contactEmail: 'private@example.test', demoAccountRequired: false, demoAccountName: null, demoAccountPassword: null }, { appStoreVersion: link('appStoreVersions', version.id) });
  const iap = row('inAppPurchases', '6835484249', { productId: 'com.fevzicakmak.bhu.multipleaccounts', inAppPurchaseType: 'NON_CONSUMABLE', state: 'APPROVED' });
  const iapVersion = row('inAppPurchaseVersions', 'approved-iap-version', { version: 1, state: 'APPROVED' }, { inAppPurchase: link('inAppPurchases', iap.id) });
  const old = row('reviewSubmissions', 'old-complete-review', { platform: 'IOS', state: 'COMPLETE', submittedDate: '2026-11-28T09:05:42Z' }, { app });
  const submission = row('reviewSubmissions', 'new-review', { platform: 'IOS', state: 'READY_FOR_REVIEW', submittedDate: null }, { app });
  const appItem = row('reviewSubmissionItems', 'new-app-item', {}, { appStoreVersion: link('appStoreVersions', version.id), reviewSubmission: link('reviewSubmissions', submission.id), inAppPurchaseVersion: link('inAppPurchaseVersions', null) });
  const state = { version, build, preRelease, contact, iap, iapVersion, submissions: [old, ...(draft ? [submission] : [])], items: draft && item ? [appItem] : [], metadataOperations: [], buildOperations: [], sourceSalt: '', imageSalt: '', leaveUnverified: false, failAction: null, wrongPatchId: false, changedAfterStage: false, reverseImageOrder: false, afterStageMutate: null, stagedVersionState: 'READY_FOR_REVIEW', contentRights: 'DOES_NOT_USE_THIRD_PARTY_CONTENT', liveAge: { advertising: false, gambling: false, ageRatingOverride: 'NONE' }, newAge: { advertising: false, gambling: false, ageRatingOverride: 'NONE' } };
  const collection = (data, included = []) => ({ data: copy(data), included: copy(included) });
  const request = async (method, path, parameters = {}, body) => {
    calls.push({ method, path, parameters: copy(parameters), body: copy(body) }); assertReviewRequest(method, path, parameters, body);
    if (method !== 'GET') {
      const action = path === '/v1/reviewSubmissions' ? 'create' : path === '/v1/reviewSubmissionItems' ? 'item' : 'submit';
      assert.equal(records.at(-1)?.operations.at(-1)?.outcome, 'attempting', 'durable attempting record must precede mutation');
      writes.push({ method, path, body: copy(body) });
      if (action === 'create') state.submissions.push(submission);
      if (action === 'item') { state.items.push(appItem); version.attributes.appVersionState = state.stagedVersionState; if (state.changedAfterStage) state.imageSalt = 'changed-after-stage'; state.afterStageMutate?.(state); }
      if (action === 'submit' && !state.leaveUnverified) { submission.attributes.state = 'WAITING_FOR_REVIEW'; submission.attributes.submittedDate = '2027-01-15T08:00:00Z'; version.attributes.appVersionState = 'WAITING_FOR_REVIEW'; }
      if (state.failAction === action) throw new ReviewError('private raw error should never be printed', { outcome: 'unknown' });
      const result = action === 'item' ? appItem : submission;
      return { data: copy(state.wrongPatchId && action === 'submit' ? { ...result, id: 'foreign-review' } : result) };
    }
    if (path === '/v1/appStoreVersions/new-version/appStoreReviewDetail') return { data: copy(contact) };
    if (path === `/v1/apps/${APP_ID}`) return { data: row('apps', APP_ID, { bundleId: BUNDLE, primaryLocale: 'tr', contentRightsDeclaration: state.contentRights }) };
    if (path === '/v1/appInfos/live-info/ageRatingDeclaration') return { data: row('ageRatingDeclarations', 'live-age', copy(state.liveAge)) };
    if (path === '/v1/appInfos/new-info/ageRatingDeclaration') return { data: row('ageRatingDeclarations', 'new-age', copy(state.newAge)) };
    if (path === '/v1/appInfos/new-info/appInfoLocalizations') return collection([row('appInfoLocalizations', 'info-tr', { name: metadata.name, subtitle: metadata.subtitle, sourceSalt: state.sourceSalt }, { appInfo: link('appInfos', 'new-info') })], [row('appInfos', 'new-info', { state: version.attributes.appVersionState })]);
    if (path === '/v1/appScreenshotSets/iPhone-set/appScreenshots') return collection(scenes.map(scene => row('appScreenshots', 'iPhone-' + scene, { sourceFileChecksum: digest({ scene, imageSalt: state.imageSalt }), assetDeliveryState: { state: 'COMPLETE' } })));
    if (path === '/v1/appScreenshotSets/iPhone-set/relationships/appScreenshots') { const ids = scenes.map(scene => ({ type: 'appScreenshots', id: 'iPhone-' + scene })); return collection(state.reverseImageOrder ? ids.reverse() : ids); }
    if (path === '/v2/inAppPurchases/6835484249/versions') return collection([iapVersion], [iap]);
    if (path === `/v1/apps/${APP_ID}/reviewSubmissions`) return collection(state.submissions);
    if (path === '/v1/reviewSubmissions/new-review') return { data: copy(submission) };
    if (path === '/v1/reviewSubmissions/new-review/items') return collection(state.items);
    if (path === `/v1/apps/${APP_ID}/appStoreVersions`) return collection([version], [build]);
    if (path === '/v1/builds') return collection([build], [preRelease]);
    throw new Error('Unknown synthetic read: ' + path);
  };
  const dependencies = {
    async updatePlan({ stage, sourceCommit: commit, request }) { assert.equal(version.attributes.appVersionState, 'PREPARE_FOR_SUBMISSION', 'Mutating writer guard must not be called for staged READY state'); await request('GET', '/v1/appInfos/new-info/appInfoLocalizations'); return { operations: copy(stage === 'metadata' ? state.metadataOperations : state.buildOperations), planHash: digest({ stage, version, commit, sourceSalt: state.sourceSalt }), baseline: { targetVersionId: version.id, targetInfoId: 'new-info', liveInfoId: 'live-info', build: { id: build.id }, versions: [copy(version)] } }; },
    async galleryPlan({ request }) {
      assert.equal(version.attributes.appVersionState, 'PREPARE_FOR_SUBMISSION', 'Gallery mutation guard must not be called for staged READY state'); await request('GET', '/v1/appScreenshotSets/iPhone-set/appScreenshots'); await request('GET', '/v1/appScreenshotSets/iPhone-set/relationships/appScreenshots');
      const result = { sceneOrder: scenes, planHash: digest({ imageSalt: state.imageSalt }), baseline: { versionId: version.id, sets: [] }, actions: [] };
      for (const family of ['iPhone', 'iPad']) {
        const ids = scenes.map(scene => `${family}-${scene}`), setId = `${family}-set`;
        result.baseline.sets.push({ family, setId, order: ids, screenshots: ids.map(id => ({ id, state: 'COMPLETE' })) });
        result.actions.push({ family, setId, scenes: scenes.map((scene, index) => ({ scene, action: 'reuse', existingScreenshotId: ids[index] })) });
      }
      mutate(result); return result;
    },
  };
  const input = { request, metadata, notes, whatsNew, sourceCommit, reviewedManifestSha256, gallery: { manifestSha256: reviewedManifestSha256 }, nowSeconds: epoch };
  const record = value => records.push(copy(value));
  return { state, calls, writes, records, request, dependencies, input, record, submission, appItem };
}
const planFor = store => compileReviewPlan(store.input, store.dependencies);
const submit = (store, plan, extra = {}) => submitReviewPlan({ ...store.input, plan, record: store.record, wait: async () => {}, ...extra }, store.dependencies);

test('read-only readiness binds exact text, build and ten ordered images and omits private contacts', async () => {
  const store = fakeStore(), plan = await planFor(store), summary = summarizeReviewPlan(plan);
  assert.deepEqual(summary.screenshotCounts, { iPhone: 5, iPad: 5 }); assert.equal(summary.approvedIapWillNotBeResubmitted, true); assert.equal(plan.submissions.draft, null); assert.equal(plan.iap.state, 'APPROVED');
  assert.equal(store.writes.length, 0); for (const secret of ['+15550000111', 'private@example.test']) { assert.ok(!JSON.stringify(plan).includes(secret)); assert.ok(!JSON.stringify(summary).includes(secret)); }
});
test('creates a new review draft, adds only new app version, submits, and verifies waiting state and exact one item', async () => {
  const store = fakeStore(), plan = await planFor(store), receipt = await submit(store, plan);
  assert.equal(receipt.status, 'submitted-and-verified'); assert.equal(receipt.reviewSubmitted, true); assert.equal(receipt.approvedIapResubmitted, false); assert.equal(receipt.publicReleaseTriggered, false);
  assert.deepEqual(store.writes.map(x => x.path), ['/v1/reviewSubmissions', '/v1/reviewSubmissionItems', '/v1/reviewSubmissions/new-review']);
  assert.deepEqual(Object.keys(store.writes[1].body.data.relationships).sort(), ['appStoreVersion', 'reviewSubmission']); assert.equal(store.writes[1].body.data.relationships.appStoreVersion.data.id, 'new-version');
  assert.equal(receipt.after.submission.items.length, 1); assert.equal(receipt.after.submission.state, 'WAITING_FOR_REVIEW'); assert.ok(receipt.after.submission.submittedDate);
  assert.ok(!JSON.stringify(receipt).includes('+15550000111')); assert.equal(store.state.submissions[0].attributes.state, 'COMPLETE');
});
test('reuses an exact staged one-item draft without another creation or item POST', async () => {
  const store = fakeStore({ draft: true, item: true }), plan = await planFor(store); assert.equal(plan.submissions.draft.items.length, 1);
  const receipt = await submit(store, plan); assert.equal(receipt.reviewSubmitted, true); assert.equal(store.writes.length, 1); assert.equal(store.writes[0].method, 'PATCH');
});
test('reuses an empty exact draft and adds the app item once', async () => {
  const store = fakeStore({ draft: true }), plan = await planFor(store); await submit(store, plan); assert.deepEqual(store.writes.map(x => x.method), ['POST', 'PATCH']);
});
test('unfinished metadata or selected build blocks review mutations', async () => {
  for (const key of ['metadataOperations', 'buildOperations']) { const store = fakeStore(); store.state[key] = [{ method: 'PATCH' }]; await assert.rejects(planFor(store), /not ready/); assert.equal(store.writes.length, 0); }
});
test('missing, processing, unreviewed and incorrectly ordered screenshot scenes fail readiness', async () => {
  for (const mutate of [p => p.actions[0].scenes.pop(), p => { p.actions[0].scenes[0].action = 'upload'; }, p => { p.baseline.sets[0].screenshots[0].state = 'UPLOAD_COMPLETE'; }, p => p.baseline.sets[0].order.reverse(), p => { p.actions[0].scenes[1].existingScreenshotId = p.actions[0].scenes[0].existingScreenshotId; }, p => { p.baseline.versionId = 'foreign-version'; }]) {
    const store = fakeStore({ mutate }); await assert.rejects(planFor(store)); assert.equal(store.writes.length, 0);
  }
});
test('foreign/incomplete private contact and unapproved or changed IAP fail before writes', async () => {
  for (const mutate of [s => { s.contact.relationships.appStoreVersion = link('appStoreVersions', 'foreign'); }, s => { s.contact.attributes.contactPhone = ''; }, s => { s.contact.attributes.notes = 'changed notes'; }, s => { s.contact.attributes.demoAccountRequired = true; }, s => { s.iapVersion.attributes.state = 'READY_FOR_REVIEW'; }, s => { s.iap.attributes.productId = 'another.product'; }, s => { s.iap.attributes.state = 'PENDING'; }]) {
    const store = fakeStore(); mutate(store.state); await assert.rejects(planFor(store)); assert.equal(store.writes.length, 0);
  }
});
test('unrelated, duplicate or IAP review items cannot be resumed', async () => {
  for (const mutate of [s => { s.items[0].relationships.appStoreVersion = link('appStoreVersions', 'old-version'); }, s => { s.items[0].relationships.inAppPurchaseVersion = link('inAppPurchaseVersions', 'approved-iap-version'); }, s => { s.items.push({ ...copy(s.items[0]), id: 'duplicate-item' }); }, s => { s.items[0].relationships.reviewSubmission = link('reviewSubmissions', 'another-review'); }]) {
    const store = fakeStore({ draft: true, item: true }); mutate(store.state); await assert.rejects(planFor(store)); assert.equal(store.writes.length, 0);
  }
});
test('another active review, foreign parent and already-submitted draft cannot be submitted again', async () => {
  for (const mutate of [s => { s.submissions.push({ ...copy(s.submissions[1]), id: 'another-active' }); }, s => { s.submissions[1].relationships.app = link('apps', 'foreign-app'); }, s => { s.submissions[1].attributes.state = 'WAITING_FOR_REVIEW'; s.submissions[1].attributes.submittedDate = '2027-01-15T08:00:00Z'; }]) {
    const store = fakeStore({ draft: true, item: true }); mutate(store.state); await assert.rejects(planFor(store)); assert.equal(store.writes.length, 0);
  }
});
test('stale source, baseline, manifest and expired private plans stop before mutation', async () => {
  for (const mode of ['source', 'baseline', 'manifest', 'expired', 'plan-hash']) {
    const store = fakeStore(), plan = await planFor(store), extra = {};
    if (mode === 'source') extra.sourceCommit = 'c'.repeat(40);
    if (mode === 'baseline') store.state.sourceSalt = 'changed';
    if (mode === 'manifest') extra.reviewedManifestSha256 = 'd'.repeat(64);
    if (mode === 'expired') extra.nowSeconds = epoch + 901;
    if (mode === 'plan-hash') plan.versionId = 'foreign-version';
    await assert.rejects(submit(store, plan, extra), /stale|invalid|expired/); assert.equal(store.writes.length, 0);
  }
});
test('failure to record the initial durable receipt prevents every review mutation', async () => {
  const store = fakeStore(), plan = await planFor(store); await assert.rejects(submit(store, plan, { record() { throw Error('disk unavailable'); } }), /disk/); assert.equal(store.writes.length, 0);
});
test('exported submit requires an explicit durable receipt sink', async () => {
  const store = fakeStore(), plan = await planFor(store); await assert.rejects(submitReviewPlan({ ...store.input, plan }, store.dependencies), /durable receipt sink/); assert.equal(store.writes.length, 0);
});
test('READY_FOR_REVIEW resumes only with a valid prior snapshot and exact one-item draft', async () => {
  const store = fakeStore(), plan = await planFor(store); store.state.failAction = 'item'; await assert.rejects(submit(store, plan)); assert.equal(store.state.version.attributes.appVersionState, 'READY_FOR_REVIEW');
  store.state.failAction = null; await assert.rejects(planFor(store), /invalid|expired/);
  const resumed = await compileReviewPlan({ ...store.input, previousPlan: plan }, store.dependencies); assert.equal(resumed.submissions.draft.items.length, 1);
  const before = store.writes.length, receipt = await submit(store, resumed); assert.equal(receipt.reviewSubmitted, true); assert.equal(store.writes.length, before + 1); assert.equal(store.writes.at(-1).method, 'PATCH');
});
test('copied legal answers are read-only and must match the approved live baseline exactly', async () => {
  for (const mutate of [s => { s.contentRights = null; }, s => { s.newAge.gambling = true; }, s => { s.newAge.ageRatingOverride = 'SEVENTEEN_PLUS'; }, s => { s.newAge = {}; }]) {
    const store = fakeStore(); mutate(store.state); await assert.rejects(planFor(store), /declaration|Age|age answers/); assert.equal(store.writes.length, 0);
  }
});
test('unknown creation and item results are not retried; a fresh read discovers resumable partial state', async () => {
  for (const action of ['create', 'item']) {
    const store = fakeStore(), plan = await planFor(store); store.state.failAction = action;
    await assert.rejects(submit(store, plan), error => { assert.equal(error.receipt.status, 'stopped'); assert.equal(error.receipt.operations.at(-1).outcome, 'unknown'); assert.ok(!error.message.includes('private raw')); return true; });
    assert.equal(store.writes.filter(x => action === 'create' ? x.path === '/v1/reviewSubmissions' : x.path === '/v1/reviewSubmissionItems').length, 1);
    store.state.failAction = null; const recovery = await compileReviewPlan({ ...store.input, previousPlan: plan }, store.dependencies); assert.equal(recovery.submissions.draft.id, 'new-review'); assert.equal(recovery.submissions.draft.items.length, action === 'item' ? 1 : 0);
  }
});
test('unknown submit result is recoverable by read-only inspection, never another PATCH', async () => {
  const store = fakeStore(), plan = await planFor(store); store.state.failAction = 'submit';
  await assert.rejects(submit(store, plan)); assert.equal(store.writes.filter(x => x.method === 'PATCH').length, 1);
  const inspected = await inspectReview({ request: store.request, submissionId: 'new-review' }); assert.equal(inspected.reviewSubmitted, true); await assert.rejects(planFor(store), /editable|no longer/); assert.equal(store.writes.filter(x => x.method === 'PATCH').length, 1);
});
test('readiness changed after item staging blocks the final submission PATCH', async () => {
  const store = fakeStore(), plan = await planFor(store); store.state.changedAfterStage = true;
  await assert.rejects(submit(store, plan)); assert.equal(store.writes.filter(x => x.method === 'PATCH').length, 0); assert.equal(store.records.at(-1).reviewSubmitted, false);
});
test('staging preserves exact public screenshot order, private contact and legal-answer fingerprints', async () => {
  for (const mutate of [s => { s.reverseImageOrder = true; }, s => { s.contact.attributes.contactPhone = '+15550000999'; }, s => { s.newAge.gambling = true; }]) {
    const store = fakeStore(), plan = await planFor(store); store.state.afterStageMutate = mutate; await assert.rejects(submit(store, plan)); assert.equal(store.writes.filter(x => x.method === 'PATCH').length, 0);
  }
});
test('accepted submit without verified final state does not claim submission or retry it', async () => {
  const store = fakeStore(), plan = await planFor(store); store.state.leaveUnverified = true;
  await assert.rejects(submit(store, plan)); assert.equal(store.writes.filter(x => x.method === 'PATCH').length, 1); assert.equal(store.records.at(-1).reviewSubmitted, false); assert.equal(store.records.at(-1).status, 'stopped');
});
test('foreign submit response cannot be treated as a verified mutation', async () => {
  const store = fakeStore(), plan = await planFor(store); store.state.wrongPatchId = true;
  await assert.rejects(submit(store, plan)); assert.equal(store.records.at(-1).operations.at(-1).outcome, 'unknown'); assert.equal(store.records.at(-1).reviewSubmitted, false);
});
test('submission verification requires exact selected valid build and release choice', async () => {
  for (const mutate of [s => { s.build.attributes.version = '5.1'; }, s => { s.build.attributes.expired = true; }, s => { s.build.attributes.processingState = 'PROCESSING'; }, s => { s.preRelease.attributes.version = '1.0'; }, s => { s.preRelease.attributes.platform = 'MAC_OS'; }, s => { s.version.attributes.releaseType = 'MANUAL'; }, s => { s.version.relationships.app = link('apps', 'foreign'); }]) {
    const store = fakeStore({ draft: true, item: true }); mutate(store.state); await assert.rejects(inspectReview({ request: store.request, submissionId: 'new-review' })); assert.equal(store.writes.length, 0);
  }
});
test('post-submit inspection also binds the exact selected build ID', async () => {
  const store = fakeStore({ draft: true, item: true }); await assert.rejects(inspectReview({ request: store.request, submissionId: 'new-review', expectedBuildId: 'another-build-with-same-number' }), /Selected build/);
});
test('route allowlist forbids IAP, releases, prices, country/privacy changes and unrelated app reads', () => {
  for (const [method, path] of [['POST', '/v2/inAppPurchases/6835484249/submit'], ['POST', '/v1/appStoreVersionReleaseRequests'], ['POST', '/v1/appPriceSchedules'], ['PATCH', '/v1/appInfos/x'], ['DELETE', '/v1/reviewSubmissions/x'], ['GET', '/v1/apps/another/reviewSubmissions']]) assert.throws(() => assertReviewRequest(method, path));
  assert.throws(() => assertReviewRequest('POST', '/v1/reviewSubmissionItems', {}, { data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: link('reviewSubmissions', 'x'), inAppPurchaseVersion: link('inAppPurchaseVersions', 'iap') } } }));
  assert.throws(() => assertReviewRequest('PATCH', '/v1/reviewSubmissions/x', {}, { data: { type: 'reviewSubmissions', id: 'x', attributes: { submitted: true, release: true } } }));
});
function session(now = epoch) { const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url'); return { appId: APP_ID, expiresAt: now + 300, token: `${encode({ alg: 'ES256' })}.${encode({ aud: 'appstoreconnect-v1', iat: now, exp: now + 300 })}.synthetic-signature` }; }
test('nested Apple validation exposes only scrubbed codes/titles and no raw detail, token, URL or contact', async () => {
  const lease = session(), errors = { errors: [{ code: 'STATE_ERROR', title: 'Unable to submit', detail: 'private detail', meta: { associatedErrors: { '/v1/private': [{ code: 'ENTITY_ERROR.REQUIRED', title: `Missing private@example.test +15550000111 https://private.test/token ${lease.token}`, detail: 'another private detail' }] } } }] };
  const safe = sanitizeReviewErrors(errors, lease.token); assert.equal(safe.length, 2); const text = JSON.stringify(safe); for (const secret of ['private detail', 'private@example.test', '+15550000111', 'https://private.test', lease.token]) assert.ok(!text.includes(secret));
  const request = createReviewClient(lease, { now: () => epoch, fetchImpl: async () => new Response(JSON.stringify(errors), { status: 409 }) });
  await assert.rejects(request('POST', '/v1/reviewSubmissions', {}, { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: link('apps', APP_ID) } } }), error => { assert.equal(error.outcome, 'rejected'); assert.equal(error.httpStatus, 409); assert.deepEqual(error.validationErrors, safe); return true; });
});
test('client enforces per-request expiration, 120-request limit, no redirects and unknown outcomes', async () => {
  let now = epoch, count = 0; const lease = session(), request = createReviewClient(lease, { now: () => now, fetchImpl: async (url, options) => { count++; assert.equal(options.redirect, 'error'); assert.ok(options.signal); assert.equal(options.headers.Authorization, 'Bearer ' + lease.token); return new Response('{"data":[]}'); } });
  for (let i = 0; i < 120; i++) await request('GET', '/v1/apps', { 'filter[bundleId]': BUNDLE });
  await assert.rejects(request('GET', '/v1/apps', { 'filter[bundleId]': BUNDLE }), /budget/); assert.equal(count, 120);
  now = epoch + 295; await assert.rejects(request('GET', '/v1/apps', { 'filter[bundleId]': BUNDLE })); assert.equal(count, 120);
  const unknown = createReviewClient(session(), { now: () => epoch, fetchImpl: async () => { throw Error('private raw network error'); } });
  await assert.rejects(unknown('POST', '/v1/reviewSubmissions', {}, { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: link('apps', APP_ID) } } }), error => error.outcome === 'unknown' && !error.message.includes('private raw'));
});
