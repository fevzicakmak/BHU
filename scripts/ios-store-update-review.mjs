#!/usr/bin/env node
/** Owner-authorized, version-scoped BHU App Review only. Approved IAP is read-only.
 * A reviewed gallery and exact release text must already be on the new draft.
 * No release, price, territory, privacy, screenshot or IAP mutation exists here.
 */
import { createHash } from 'node:crypto';
import { constants as FS, closeSync, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSession } from './ios-app-store-assets.mjs';
import { compileUpdatePlan, readAll, validateInputs } from './ios-store-update.mjs';
import { compilePlan as compileGalleryPlan, readGalleryManifest } from './ios-app-store-gallery.mjs';
import { RELEASE } from './ios-release-target.mjs';

export const APP_ID = '6835483226', BUNDLE = 'com.fevzicakmak.bhu', VERSION = RELEASE.version, BUILD = RELEASE.build;
const IAP = '6835484249', PRODUCT = 'com.fevzicakmak.bhu.multipleaccounts';
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), PRIVATE = resolve(ROOT, '.ios-signing');
const ORIGIN = 'https://api.appstoreconnect.apple.com', TTL = 900;
const TERMINAL = ['COMPLETE', 'COMPLETED', 'CANCELED', 'CANCELLED'];
const SENT = ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'COMPLETING', 'COMPLETE', 'COMPLETED'];
const SCENES = ['list', 'entry', 'accounts', 'stats', 'settings'];
const REVIEW_FIELDS = ['notes', 'contactFirstName', 'contactLastName', 'contactPhone', 'contactEmail', 'demoAccountRequired', 'demoAccountName', 'demoAccountPassword'];
export class ReviewError extends Error { constructor(message, details = {}) { super(message); Object.assign(this, details); } }
const check = (ok, message) => { if (!ok) throw new ReviewError(message); };
const sort = value => Array.isArray(value) ? value.map(sort) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sort(value[k])])) : value;
const stable = value => JSON.stringify(sort(value)), hash = value => createHash('sha256').update(stable(value)).digest('hex');
const relation = (row, key) => row?.relationships?.[key]?.data;
const stateOf = row => row?.attributes?.appVersionState ?? row?.attributes?.appStoreState ?? row?.attributes?.state;

/** Validate policy without reading files or changing any publication state. */
export function validatePublicationHold(value) {
  if (value === null) return null; // Older checkouts did not have a hold policy.
  check(keys(value, ['schemaVersion', 'active', 'reason', 'requestedAt', 'resumesOnlyWithNewExplicitUserAuthorization'])
    && value.schemaVersion === 1 && typeof value.active === 'boolean'
    && typeof value.reason === 'string' && value.reason.trim().length > 0 && value.reason.length <= 1000
    && typeof value.requestedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.requestedAt)
    && Number.isFinite(Date.parse(value.requestedAt + 'T00:00:00Z'))
    && new Date(value.requestedAt + 'T00:00:00Z').toISOString().slice(0, 10) === value.requestedAt
    && value.resumesOnlyWithNewExplicitUserAuthorization === true,
  'Publication hold policy is invalid; submission is blocked until it is reviewed.');
  return { ...value };
}

/** The CLI has no hold override. Read-only inspection and planning stay usable. */
export function assertPublicationAllowed(path = resolve(ROOT, 'docs/ios/publication-hold.json')) {
  let fd, policy, observed = false;
  try {
    const stat = lstatSync(path);
    observed = true;
    check(stat.isFile() && !stat.isSymbolicLink(), 'Publication hold policy must be a regular file.');
    fd = openSync(path, FS.O_RDONLY | FS.O_NOFOLLOW);
    const opened = fstatSync(fd);
    check(opened.isFile() && opened.size <= 65536, 'Publication hold policy is invalid.');
    policy = validatePublicationHold(JSON.parse(readFileSync(fd, 'utf8')));
    check(policy !== null, 'Publication hold policy is invalid.');
  } catch (error) {
    if (!observed && fd === undefined && error?.code === 'ENOENT') policy = null;
    else if (error instanceof ReviewError) throw error;
    else throw new ReviewError('Publication hold policy could not be read; submission is blocked until it is reviewed.');
  } finally { if (fd !== undefined) closeSync(fd); }
  check(policy?.active !== true,
    'App Review submission is paused by the user. Obtain new explicit authorization before submitting again; see docs/ios/PUBLICATION-HOLD.md.');
  return policy;
}

function rid(id) { check(typeof id === 'string' && /^[A-Za-z0-9_-]{1,500}={0,2}$/.test(id), 'Invalid Apple resource identifier.'); return encodeURIComponent(id); }
function keys(value, expected) { return !!value && typeof value === 'object' && !Array.isArray(value) && stable(Object.keys(value).sort()) === stable([...expected].sort()); }
function owner(row, type, id, key = 'app') { check(relation(row, key)?.type === type && relation(row, key)?.id === id, 'Apple parent relationship could not be verified.'); }
function single(json, type) { check(!json?.errors && json?.data?.type === type, 'Unexpected Apple resource.'); rid(json.data.id); return json.data; }
function exactly(rows, predicate, message) { const found = rows.filter(predicate); check(found.length === 1, message); return found[0]; }

export function assertReviewRequest(method, path, parameters = {}, body) {
  check(typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !/[?#]/.test(path), 'Review API route is forbidden.');
  if (method === 'GET') {
    if (path === '/v1/apps') { check(parameters['filter[bundleId]'] === BUNDLE, 'Another app is forbidden.'); return; }
    if (path === '/v1/builds') { check(parameters['filter[app]'] === APP_ID && parameters['filter[version]'] === BUILD, 'Another build is forbidden.'); return; }
    if ([`/v1/apps/${APP_ID}`, `/v1/apps/${APP_ID}/appInfos`, `/v1/apps/${APP_ID}/appStoreVersions`, `/v1/apps/${APP_ID}/reviewSubmissions`, `/v2/inAppPurchases/${IAP}/versions`].includes(path)) return;
    const match = path.match(/^\/v1\/(appInfos|appStoreVersions|appStoreVersionLocalizations|appScreenshotSets|reviewSubmissions)\/([^/]+)(?:\/(appInfoLocalizations|ageRatingDeclaration|appStoreVersionLocalizations|appStoreReviewDetail|appScreenshotSets|appScreenshots|relationships\/appScreenshots|items))?$/);
    if (match) {
      let id; try { id = decodeURIComponent(match[2]); } catch (_) { throw new ReviewError('Review API route is forbidden.'); }
      check(rid(id) === match[2], 'Review API route is forbidden.');
      const allowed = { appInfos: ['appInfoLocalizations', 'ageRatingDeclaration'], appStoreVersions: ['appStoreVersionLocalizations', 'appStoreReviewDetail'], appStoreVersionLocalizations: ['appScreenshotSets'], appScreenshotSets: ['appScreenshots', 'relationships/appScreenshots'], reviewSubmissions: [undefined, 'items'] };
      check(allowed[match[1]]?.includes(match[3]), 'Review API route is forbidden.'); return;
    }
  }
  const data = body?.data;
  if (method === 'POST' && path === '/v1/reviewSubmissions') {
    check(keys(body, ['data']) && keys(data, ['type', 'attributes', 'relationships']) && data.type === 'reviewSubmissions' && stable(data.attributes) === stable({ platform: 'IOS' }) && stable(data.relationships) === stable({ app: { data: { type: 'apps', id: APP_ID } } }), 'Only a BHU iOS review draft may be created.'); return;
  }
  if (method === 'POST' && path === '/v1/reviewSubmissionItems') {
    check(keys(body, ['data']) && keys(data, ['type', 'relationships']) && data.type === 'reviewSubmissionItems' && keys(data.relationships, ['reviewSubmission', 'appStoreVersion']), 'Only the new app version may be included; IAP submission is forbidden.');
    for (const [key, type] of [['reviewSubmission', 'reviewSubmissions'], ['appStoreVersion', 'appStoreVersions']]) { check(keys(data.relationships[key], ['data']) && keys(data.relationships[key].data, ['type', 'id']) && data.relationships[key].data.type === type, 'Review item linkage is invalid.'); rid(data.relationships[key].data.id); } return;
  }
  const match = path.match(/^\/v1\/reviewSubmissions\/([A-Za-z0-9_-]+)$/);
  if (method === 'PATCH' && match) { check(keys(body, ['data']) && keys(data, ['type', 'id', 'attributes']) && data.type === 'reviewSubmissions' && data.id === match[1] && stable(data.attributes) === stable({ submitted: true }), 'Only submitting the verified draft is allowed.'); return; }
  throw new ReviewError('Review API route is forbidden.');
}

/** Keep codes and short titles only, including Apple's nested validation errors. */
export function sanitizeReviewErrors(json, credential = '') {
  const result = []; const seen = new Set();
  const scrub = value => String(value).split(credential || '\0').join('[credential]').replace(/eyJ[A-Za-z0-9_.-]{20,}/g, '[credential]').replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig, '[email]').replace(/\+\d[\d ()-]{7,}/g, '[phone]').replace(/https?:\/\/\S+/g, '[URL]').replace(/[\r\n\t]/g, ' ').slice(0, 180);
  function walk(value, depth = 0) {
    if (depth > 8 || result.length >= 20 || value === null || typeof value !== 'object') return;
    if (!Array.isArray(value) && (typeof value.code === 'string' || typeof value.title === 'string')) {
      const entry = { ...(typeof value.code === 'string' && /^[A-Z0-9_.-]{1,120}$/i.test(value.code) ? { code: value.code } : {}), ...(typeof value.title === 'string' ? { title: scrub(value.title) } : {}) };
      if (Object.keys(entry).length && !seen.has(stable(entry))) { seen.add(stable(entry)); result.push(entry); }
    }
    for (const child of Object.values(value)) walk(child, depth + 1);
  }
  walk(json?.errors ?? []); return result;
}
async function responseJSON(response) {
  const reader = response.body?.getReader(); check(reader, 'Apple response is invalid.'); const chunks = []; let size = 0;
  try { while (true) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength; check(size <= 2 * 1024 * 1024, 'Apple response is too large.'); chunks.push(Buffer.from(part.value)); } return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  finally { reader.releaseLock(); }
}
export function createReviewClient(session, { fetchImpl = globalThis.fetch, now = () => Math.floor(Date.now() / 1000) } = {}) {
  validateSession(session, now()); let requests = 0; const deadline = Math.min(now() + 240, session.expiresAt - 10);
  return async function request(method, path, parameters = {}, body) {
    assertReviewRequest(method, path, parameters, body); validateSession(session, now()); check(now() < deadline && ++requests <= 120, 'Review request budget expired.');
    const url = new URL(path, ORIGIN); url.search = new URLSearchParams(parameters).toString(); let response;
    try { response = await fetchImpl(url.href, { method, redirect: 'error', signal: AbortSignal.timeout(Math.min(20000, Math.max(1, (deadline - now()) * 1000))), headers: { Authorization: `Bearer ${session.token}`, Accept: 'application/json', 'Cache-Control': 'no-cache', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); }
    catch (_) { throw new ReviewError('Apple request has no definitive result; reread state before retrying.', { outcome: method === 'GET' ? 'read_failed' : 'unknown' }); }
    let json = null;
    if (response.status !== 204) { try { json = await responseJSON(response); } catch (_) { throw new ReviewError('Apple response could not be verified; reread state before retrying.', { outcome: method === 'GET' ? 'read_failed' : 'unknown' }); } }
    if (!response.ok) throw new ReviewError('Apple rejected the review request.', { outcome: 'rejected', httpStatus: response.status, validationErrors: sanitizeReviewErrors(json, session.token) });
    return json;
  };
}

async function reviewItems(request, submissionId, versionId) {
  const rows = (await readAll(request, `/v1/reviewSubmissions/${rid(submissionId)}/items`, { include: 'appStoreVersion,inAppPurchaseVersion', limit: '200' }, 'reviewSubmissionItems')).data;
  check(rows.length <= 1, 'Review draft contains extra or duplicate items; preserve and inspect it.');
  for (const item of rows) {
    owner(item, 'appStoreVersions', versionId, 'appStoreVersion');
    const parent = relation(item, 'reviewSubmission'); check(!parent || parent.type === 'reviewSubmissions' && parent.id === submissionId, 'Review item has a foreign submission parent.');
    check(Object.entries(item.relationships ?? {}).every(([key, value]) => ['appStoreVersion', 'reviewSubmission'].includes(key) || value.data == null), 'Approved IAP or another item must not be resubmitted.');
  }
  return rows.map(row => ({ id: row.id, appStoreVersionId: relation(row, 'appStoreVersion').id })).sort((a, b) => a.id.localeCompare(b.id));
}
async function readSubmission(request, id, versionId) {
  const row = single(await request('GET', `/v1/reviewSubmissions/${rid(id)}`, { 'fields[reviewSubmissions]': 'platform,state,submittedDate,app', include: 'app', 'fields[apps]': 'bundleId' }), 'reviewSubmissions');
  check(row.id === id && row.attributes?.platform === 'IOS', 'Unexpected review submission.'); owner(row, 'apps', APP_ID);
  return { id: row.id, state: row.attributes.state, submittedDate: row.attributes.submittedDate ?? null, items: await reviewItems(request, id, versionId) };
}
async function discoverSubmissions(request, versionId) {
  const rows = (await readAll(request, `/v1/apps/${APP_ID}/reviewSubmissions`, { 'fields[reviewSubmissions]': 'platform,state,submittedDate,app', include: 'app', 'fields[apps]': 'bundleId', limit: '200' }, 'reviewSubmissions')).data;
  rows.forEach(row => owner(row, 'apps', APP_ID)); const ios = rows.filter(row => row.attributes?.platform === 'IOS');
  check(ios.every(row => typeof row.attributes.state === 'string'), 'Review states are incomplete.');
  const active = ios.filter(row => !TERMINAL.includes(row.attributes.state)); check(active.length <= 1, 'Multiple active iOS review submissions exist.');
  const history = ios.filter(row => TERMINAL.includes(row.attributes.state)).map(row => ({ id: row.id, state: row.attributes.state })).sort((a, b) => a.id.localeCompare(b.id));
  return { history, draft: active.length ? await readSubmission(request, active[0].id, versionId) : null };
}
async function approvedIap(request) {
  const json = await readAll(request, `/v2/inAppPurchases/${IAP}/versions`, { 'fields[inAppPurchaseVersions]': 'version,state,inAppPurchase', include: 'inAppPurchase', 'fields[inAppPurchases]': 'productId,inAppPurchaseType,state', limit: '200' }, 'inAppPurchaseVersions');
  const version = exactly(json.data, row => row.attributes?.state === 'APPROVED', 'Existing approved IAP version was not found.'); owner(version, 'inAppPurchases', IAP, 'inAppPurchase');
  const parents = json.included.filter(row => row.type === 'inAppPurchases' && row.id === IAP); check(parents.length > 0 && parents.every(row => stable(row) === stable(parents[0])), 'Approved IAP parent is missing or ambiguous.');
  const a = parents[0].attributes; check(a?.productId === PRODUCT && a.inAppPurchaseType === 'NON_CONSUMABLE' && a.state === 'APPROVED', 'Existing permanent multi-account product changed.');
  return { id: IAP, productId: PRODUCT, versionId: version.id, state: 'APPROVED', submittedAgain: false };
}
async function reviewContact(request, versionId, expectedNotes) {
  const row = single(await request('GET', `/v1/appStoreVersions/${rid(versionId)}/appStoreReviewDetail`, { 'fields[appStoreReviewDetails]': [...REVIEW_FIELDS, 'appStoreVersion'].join(','), include: 'appStoreVersion', 'fields[appStoreVersions]': 'versionString,platform' }), 'appStoreReviewDetails'); owner(row, 'appStoreVersions', versionId, 'appStoreVersion');
  const a = row.attributes ?? {}; check(a.notes === expectedNotes, 'Review notes differ from the reviewed versioned source.');
  for (const key of ['contactFirstName', 'contactLastName', 'contactPhone', 'contactEmail']) check(typeof a[key] === 'string' && a[key].trim().length > 0, 'Private App Review contact is incomplete.');
  check(a.demoAccountRequired === false || a.demoAccountRequired === true && [a.demoAccountName, a.demoAccountPassword].every(value => typeof value === 'string' && value.length > 0), 'Private review access details are incomplete.');
  return { id: row.id, complete: true, privateFieldsOmitted: true, attributesHash: hash(a) };
}

async function copiedLegalAnswers(request, baseline) {
  const app = single(await request('GET', `/v1/apps/${APP_ID}`, { 'fields[apps]': 'bundleId,primaryLocale,contentRightsDeclaration' }), 'apps');
  check(app.id === APP_ID && app.attributes?.bundleId === BUNDLE && app.attributes.primaryLocale === 'tr' && app.attributes.contentRightsDeclaration === 'DOES_NOT_USE_THIRD_PARTY_CONTENT', 'Existing application content-rights declaration changed.');
  check(baseline.liveInfoId && baseline.targetInfoId && baseline.liveInfoId !== baseline.targetInfoId, 'Live and new app-information identities are required.');
  const declarations = [];
  for (const infoId of [baseline.liveInfoId, baseline.targetInfoId]) {
    const value = single(await request('GET', `/v1/appInfos/${rid(infoId)}/ageRatingDeclaration`), 'ageRatingDeclarations');
    const parent = relation(value, 'appInfo'); check(!parent || parent.type === 'appInfos' && parent.id === infoId, 'Age declaration has a foreign app-information parent.');
    check(value.attributes && Object.keys(value.attributes).length > 0, 'Age declaration is incomplete.'); declarations.push(value);
  }
  check(stable(declarations[0].attributes) === stable(declarations[1].attributes), 'New version age answers differ from the approved live baseline; preserve and inspect them.');
  return { contentRightsDeclaration: app.attributes.contentRightsDeclaration, unchangedAgeAnswers: true, liveDeclarationId: declarations[0].id, newDeclarationId: declarations[1].id, answersHash: hash(declarations[0].attributes) };
}

/** A fingerprint excludes ONLY the two explicitly permitted staging state fields.
 * It never changes a response supplied to another validator. Every other field,
 * parent, build, image checksum/order and private contact remains hash-bound.
 */
function readFingerprint(json, versionId, infoId, path) {
  const view = copyJSON(json);
  function resource(row) {
    if (!row || typeof row !== 'object') return;
    if (row.type === 'appStoreVersions' && row.id === versionId || row.type === 'appInfos' && row.id === infoId) {
      for (const key of row.type === 'appInfos' ? ['state', 'appStoreState'] : ['appVersionState', 'appStoreState']) {
        if (row.attributes?.[key] == null) continue;
        check(['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW'].includes(row.attributes[key]), 'Draft changed to an unsupported review state.'); delete row.attributes[key];
      }
    }
  }
  if (Array.isArray(view?.data)) view.data.forEach(resource); else resource(view?.data);
  (view?.included ?? []).forEach(resource);
  // Relationship order is the public screenshot order and must remain exact.
  if (Array.isArray(view?.data) && !path.endsWith('/relationships/appScreenshots')) view.data.sort((a, b) => `${a.type}/${a.id}`.localeCompare(`${b.type}/${b.id}`));
  if (Array.isArray(view?.included)) view.included.sort((a, b) => `${a.type}/${a.id}`.localeCompare(`${b.type}/${b.id}`));
  return hash({ data: view?.data, included: view?.included ?? [], total: view?.meta?.paging?.total ?? null });
}
const copyJSON = value => JSON.parse(JSON.stringify(value));
async function verifyReadSnapshot(request, readiness) {
  check(Array.isArray(readiness.readSnapshot) && readiness.readSnapshot.length > 0 && readiness.readSnapshot.length <= 50, 'Readiness snapshot is missing or too large.');
  for (const read of readiness.readSnapshot) {
    assertReviewRequest('GET', read.path, read.parameters); check(/^[a-f0-9]{64}$/.test(read.responseHash), 'Readiness snapshot hash is invalid.');
    const actual = await request('GET', read.path, read.parameters);
    check(readFingerprint(actual, readiness.versionId, readiness.targetInfoId, read.path) === read.responseHash, 'Metadata, build, images, legal answers or private contact changed after readiness review.');
  }
}
function assertPlan(plan, now) {
  check(plan?.schemaVersion === 1 && plan.appId === APP_ID && plan.version === VERSION && plan.build === BUILD && Number.isSafeInteger(plan.createdAt) && plan.createdAt <= now + 30 && plan.expiresAt === plan.createdAt + TTL && plan.expiresAt > now && plan.planHash === hash(materialOf(plan)), 'Private review plan is invalid or expired.');
}

/** Full read-only readiness. Reuses the separately tested metadata/build/gallery guards. */
export async function compileReviewReadiness(inputs, { updatePlan = compileUpdatePlan, galleryPlan = compileGalleryPlan } = {}) {
  const { request, metadata, notes, whatsNew, sourceCommit, gallery, reviewedManifestSha256 } = inputs;
  const desired = validateInputs({ metadata, notes, whatsNew, sourceCommit }); check(/^[a-f0-9]{64}$/.test(reviewedManifestSha256 ?? ''), 'Reviewed manifest SHA256 is required.');
  const initial = await versionState(request);
  if (initial.state === 'READY_FOR_REVIEW') {
    const previous = inputs.previousPlan; assertPlan(previous, inputs.nowSeconds ?? Math.floor(Date.now() / 1000));
    check(previous.versionId === initial.id && previous.buildId === initial.buildId && previous.sourceCommit === sourceCommit && previous.sourceInputHash === desired.inputHash && previous.reviewedManifestSha256 === reviewedManifestSha256 && gallery?.manifestSha256 === reviewedManifestSha256, 'Staged resume source, build or reviewed manifest differs.');
    const submissions = await discoverSubmissions(request, initial.id); check(submissions.draft?.state === 'READY_FOR_REVIEW' && !submissions.draft.submittedDate && submissions.draft.items.length === 1, 'Only the exact staged one-item draft may resume READY_FOR_REVIEW.');
    if (previous.submissions.draft) check(previous.submissions.draft.id === submissions.draft.id, 'Staged review draft identity changed.');
    await verifyReadSnapshot(request, previous);
    const { schemaVersion, purpose, createdAt, expiresAt, planHash, ...readiness } = previous;
    return { ...readiness, submissions };
  }
  check(initial.state === 'PREPARE_FOR_SUBMISSION', 'New version is not an editable or explicitly resumable staged draft.');
  const captured = new Map();
  async function capture(method, path, parameters = {}, body) {
    check(method === 'GET', 'Readiness is read-only.'); const result = await request(method, path, parameters, body);
    captured.set(stable({ path, parameters }), { path, parameters: copyJSON(parameters), result }); return result;
  }
  const text = await updatePlan({ ...inputs, request: capture, stage: 'metadata' }), build = await updatePlan({ ...inputs, request: capture, stage: 'build' });
  check(text.operations.length === 0 && build.operations.length === 0, 'Draft text or selected build is not ready. Apply the prepared update first.');
  const versionId = text.baseline.targetVersionId; check(versionId && versionId === build.baseline.targetVersionId && stable(text.baseline.versions) === stable(build.baseline.versions), 'Draft changed while checking metadata and build.');
  check(initial.id === versionId && build.baseline.build?.id === initial.buildId, 'Selected build identity changed during readiness checks.');
  const images = await galleryPlan({ request: capture, gallery, reviewedManifestSha256 }); check(images.baseline.versionId === versionId, 'Reviewed gallery belongs to another version.');
  check(images.actions.length === 2 && stable(images.sceneOrder) === stable(SCENES), 'Reviewed gallery families or scene order changed.');
  const galleryProof = [];
  for (const family of ['iPhone', 'iPad']) {
    const action = exactly(images.actions, row => row.family === family, 'Screenshot family is missing or ambiguous.'), set = exactly(images.baseline.sets, row => row.family === family, 'Screenshot set is missing or ambiguous.');
    check(action.setId && action.setId === set.setId && action.scenes.length === 5 && action.scenes.every((s, i) => s.scene === SCENES[i] && s.action === 'reuse' && typeof s.existingScreenshotId === 'string') && set.screenshots.length === 5 && set.screenshots.every(s => s.state === 'COMPLETE'), 'All ten reviewed screenshots must already be COMPLETE.');
    const ids = action.scenes.map(row => row.existingScreenshotId); check(new Set(ids).size === 5 && stable(ids) === stable(set.order), 'Screenshot order differs from the reviewed five-scene gallery.');
    galleryProof.push({ family, setId: action.setId, screenshotIds: ids });
  }
  const contact = await reviewContact(capture, versionId, desired.notes), iap = await approvedIap(capture), legal = await copiedLegalAnswers(capture, text.baseline), submissions = await discoverSubmissions(request, versionId);
  if (submissions.draft) check(submissions.draft.state === 'READY_FOR_REVIEW' && !submissions.draft.submittedDate, 'Existing review submission is no longer an editable draft. Inspect it without submitting again.');
  const readSnapshot = [...captured.values()].map(({ result, ...read }) => ({ ...read, responseHash: readFingerprint(result, versionId, text.baseline.targetInfoId, read.path) })).sort((a, b) => stable(a).localeCompare(stable(b)));
  return { appId: APP_ID, bundleId: BUNDLE, version: VERSION, build: BUILD, locale: 'tr', versionId, buildId: initial.buildId, targetInfoId: text.baseline.targetInfoId, sourceCommit, sourceInputHash: desired.inputHash, reviewedManifestSha256, releaseType: 'AFTER_APPROVAL', metadataPlanHash: text.planHash, buildPlanHash: build.planHash, galleryPlanHash: images.planHash, galleryProof, contact, iap, legal, submissions, readSnapshot };
}
function materialOf(plan) { const { planHash, createdAt, expiresAt, ...material } = plan ?? {}; return material; }
export async function compileReviewPlan(inputs, dependencies) {
  const now = inputs.nowSeconds ?? Math.floor(Date.now() / 1000), readiness = await compileReviewReadiness(inputs, dependencies);
  const material = { schemaVersion: 1, purpose: `BHU ${VERSION} app-version-only review submission`, ...readiness };
  return { ...material, createdAt: now, expiresAt: now + TTL, planHash: hash(material) };
}
export function summarizeReviewPlan(plan) { return { appId: APP_ID, version: VERSION, build: BUILD, versionId: plan.versionId, sourceCommit: plan.sourceCommit, reviewedManifestSha256: plan.reviewedManifestSha256, existingReviewSubmissionId: plan.submissions.draft?.id ?? null, existingAppItem: plan.submissions.draft?.items.length === 1, screenshotCounts: Object.fromEntries(plan.galleryProof.map(row => [row.family, row.screenshotIds.length])), contactComplete: plan.contact.complete, privateFieldsOmitted: true, approvedIapWillNotBeResubmitted: true, releaseType: 'AFTER_APPROVAL', ready: true }; }
async function versionState(request, expectedBuildId) {
  const json = await readAll(request, `/v1/apps/${APP_ID}/appStoreVersions`, { 'filter[versionString]': VERSION, 'filter[platform]': 'IOS', 'fields[appStoreVersions]': 'versionString,platform,appVersionState,appStoreState,releaseType,app,build', include: 'app,build', 'fields[apps]': 'bundleId', 'fields[builds]': 'version,expired,processingState', limit: '200' }, 'appStoreVersions');
  const row = exactly(json.data, row => row.attributes?.versionString === VERSION && row.attributes?.platform === 'IOS', 'New app version is missing or ambiguous.'); owner(row, 'apps', APP_ID); check(row.attributes.releaseType === 'AFTER_APPROVAL', 'Release choice changed.');
  const selected = relation(row, 'build'); check(selected?.type === 'builds', 'New version has no selected build.'); const builds = json.included.filter(row => row.type === 'builds' && row.id === selected.id); check(builds.length > 0 && builds.every(row => stable(row) === stable(builds[0])), 'Selected build is missing or ambiguous.');
  check(builds[0].attributes?.version === BUILD && builds[0].attributes.processingState === 'VALID' && builds[0].attributes.expired === false && (!expectedBuildId || selected.id === expectedBuildId), 'Selected build changed or is not valid.');
  const candidates = await readAll(request, '/v1/builds', { 'filter[app]': APP_ID, 'filter[version]': BUILD, 'fields[builds]': 'version,processingState,expired,app,preReleaseVersion', include: 'app,preReleaseVersion', 'fields[apps]': 'bundleId', 'fields[preReleaseVersions]': 'version,platform', limit: '200' }, 'builds');
  const exact = exactly(candidates.data, value => value.id === selected.id, 'Selected build identity was not found.'); owner(exact, 'apps', APP_ID);
  const marketing = relation(exact, 'preReleaseVersion'); check(marketing?.type === 'preReleaseVersions', 'Selected build marketing relationship is missing.');
  const pre = candidates.included.filter(value => value.type === 'preReleaseVersions' && value.id === marketing.id); check(pre.length > 0 && pre.every(value => stable(value) === stable(pre[0])) && pre[0].attributes?.version === VERSION && pre[0].attributes.platform === 'IOS' && exact.attributes?.version === BUILD && exact.attributes.processingState === 'VALID' && exact.attributes.expired === false, 'Selected build marketing version or processing state changed.');
  return { id: row.id, state: stateOf(row), buildId: selected.id, releaseType: row.attributes.releaseType };
}
function submitted(snapshot) { return snapshot?.submission?.items.length === 1 && SENT.includes(snapshot.submission.state) && typeof snapshot.submission.submittedDate === 'string' && Number.isFinite(Date.parse(snapshot.submission.submittedDate)) && ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_APPLE_RELEASE', 'READY_FOR_DISTRIBUTION', 'READY_FOR_SALE'].includes(snapshot.version.state); }
export async function inspectReview({ request, submissionId, expectedBuildId }) {
  const version = await versionState(request, expectedBuildId); let submission;
  if (submissionId) submission = await readSubmission(request, submissionId, version.id);
  else { const found = await discoverSubmissions(request, version.id); submission = found.draft; }
  const snapshot = { appId: APP_ID, version: { ...version, versionString: VERSION, build: BUILD }, submission, reviewSubmitted: false, approvedIapResubmitted: false, publicReleaseTriggered: false }; snapshot.reviewSubmitted = submitted(snapshot); return snapshot;
}
export async function submitReviewPlan({ plan, record, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), ...inputs }, dependencies) {
  check(typeof record === 'function', 'An explicit durable receipt sink is required before any review mutation.');
  const now = inputs.nowSeconds ?? Math.floor(Date.now() / 1000); assertPlan(plan, now);
  const fresh = await compileReviewPlan({ ...inputs, previousPlan: plan }, dependencies); check(stable(materialOf(fresh)) === stable(materialOf(plan)), 'Review plan is stale; reread and prepare a fresh plan.');
  const receipt = { schemaVersion: 1, appId: APP_ID, version: VERSION, build: BUILD, versionId: plan.versionId, sourceCommit: plan.sourceCommit, reviewedManifestSha256: plan.reviewedManifestSha256, planHash: plan.planHash, status: 'applying', reviewSubmissionId: fresh.submissions.draft?.id ?? null, reviewSubmitted: false, approvedIapResubmitted: false, publicReleaseTriggered: false, privateFieldsOmitted: true, operations: [] };
  record(receipt); // CLI reserves a new 0600 receipt before this function can write.
  async function mutate(action, method, path, body, expectedType) {
    const entry = { action, outcome: 'attempting' }; receipt.operations.push(entry); record(receipt);
    try { const json = await inputs.request(method, path, {}, body), row = single(json, expectedType); if (body.data.id) check(row.id === body.data.id, 'Write response identified another resource.'); entry.resourceId = row.id; entry.outcome = 'accepted'; record(receipt); return row; }
    catch (error) { entry.outcome = error.outcome === 'rejected' ? 'rejected' : 'unknown'; if (Number.isInteger(error.httpStatus)) entry.httpStatus = error.httpStatus; if (error.validationErrors?.length) entry.validationErrors = sanitizeReviewErrors({ errors: error.validationErrors }); record(receipt); throw error; }
  }
  try {
    if (!receipt.reviewSubmissionId) {
      const created = await mutate('createNewIosReviewDraft', 'POST', '/v1/reviewSubmissions', { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: { data: { type: 'apps', id: APP_ID } } } } }, 'reviewSubmissions');
      receipt.reviewSubmissionId = created.id; record(receipt);
    }
    let current = await readSubmission(inputs.request, receipt.reviewSubmissionId, plan.versionId); check(current.state === 'READY_FOR_REVIEW' && !current.submittedDate, 'Review draft is no longer editable.');
    if (!current.items.length) {
      await mutate('addOnlyNewAppVersion', 'POST', '/v1/reviewSubmissionItems', { data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: { data: { type: 'reviewSubmissions', id: current.id } }, appStoreVersion: { data: { type: 'appStoreVersions', id: plan.versionId } } } } }, 'reviewSubmissionItems');
      current = await readSubmission(inputs.request, current.id, plan.versionId);
    }
    check(current.state === 'READY_FOR_REVIEW' && !current.submittedDate && current.items.length === 1 && current.items[0].appStoreVersionId === plan.versionId, 'Exact single app-version item could not be verified.');
    // Directly reread the full snapshot. Read-only staging verification supports
    // READY_FOR_REVIEW without changing responses or relaxing any writer guard.
    const stagedVersion = await versionState(inputs.request, plan.buildId); check(stagedVersion.id === plan.versionId && ['PREPARE_FOR_SUBMISSION', 'READY_FOR_REVIEW'].includes(stagedVersion.state), 'Staged version changed unexpectedly.');
    await verifyReadSnapshot(inputs.request, fresh);
    current = await readSubmission(inputs.request, current.id, plan.versionId); check(current.state === 'READY_FOR_REVIEW' && !current.submittedDate && current.items.length === 1, 'Staged review package changed.');
    await mutate('submitVerifiedAppVersionOnly', 'PATCH', `/v1/reviewSubmissions/${rid(current.id)}`, { data: { type: 'reviewSubmissions', id: current.id, attributes: { submitted: true } } }, 'reviewSubmissions');
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt) await wait(1000); receipt.after = await inspectReview({ request: inputs.request, submissionId: current.id, expectedBuildId: plan.buildId }); record(receipt); if (receipt.after.reviewSubmitted) break;
    }
    check(receipt.after?.reviewSubmitted, 'Submission was accepted but final state is not verified. Inspect without submitting again.'); receipt.reviewSubmitted = true; receipt.status = 'submitted-and-verified'; record(receipt); return receipt;
  } catch (_) { receipt.status = 'stopped'; record(receipt); throw new ReviewError('Review stopped. Inspect the sanitized receipt and read Apple state before any further write; do not blindly retry.', { receipt }); }
}

function safePath(path, base) {
  const target = resolve(path), root = resolve(base); check(target.startsWith(root + sep) && target.endsWith('.json'), 'JSON path is outside its protected directory.');
  let cursor = target; while (cursor.startsWith(root)) { if (existsSync(cursor)) check(!lstatSync(cursor).isSymbolicLink(), 'Symbolic links are forbidden.'); if (cursor === root) break; cursor = dirname(cursor); } return target;
}
function readPrivate(path) {
  const p = safePath(path, PRIVATE); check(existsSync(PRIVATE) && (lstatSync(PRIVATE).mode & 0o077) === 0, 'Private directory permissions are unsafe.');
  const fd = openSync(p, FS.O_RDONLY | FS.O_NOFOLLOW); try { const stat = fstatSync(fd); check(stat.isFile() && (stat.mode & 0o077) === 0 && stat.size <= 2 * 1024 * 1024, 'Private input must be a protected regular file.'); return JSON.parse(readFileSync(fd, 'utf8')); } finally { closeSync(fd); }
}
function reserve(path, base) {
  const p = safePath(path, base); mkdirSync(dirname(p), { recursive: true, mode: 0o700 }); if (resolve(base) === PRIVATE) check((lstatSync(PRIVATE).mode & 0o077) === 0, 'Private directory permissions are unsafe.');
  const fd = openSync(p, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | FS.O_NOFOLLOW, 0o600);
  return { write(value) { const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n'); let written = 0; while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written, written); ftruncateSync(fd, bytes.length); }, close() { closeSync(fd); } };
}
function releaseInputs() {
  const root = resolve(ROOT, 'docs/ios/releases', VERSION), release = JSON.parse(readFileSync(resolve(root, 'release.json'), 'utf8'));
  check(release.version === VERSION && release.build === BUILD && release.locale === 'tr' && release.appAppleId === APP_ID && release.bundleIdentifier === BUNDLE && release.metadataFile === 'metadata.tr.json' && release.whatsNewFile === 'whatsNew.txt' && release.reviewNotesFile === 'review-notes.en.txt', 'Release source identity mismatch.');
  return { metadata: JSON.parse(readFileSync(resolve(root, 'metadata.tr.json'), 'utf8')), notes: readFileSync(resolve(root, 'review-notes.en.txt'), 'utf8'), whatsNew: readFileSync(resolve(root, 'whatsNew.txt'), 'utf8') };
}
async function main(args) {
  const mode = args.shift(); check(['--plan', '--readiness', '--submit', '--inspect'].includes(mode), 'Use --plan, --readiness, --submit or --inspect.');
  if (mode === '--submit') assertPublicationAllowed();
  const options = {};
  check(args.length % 2 === 0, 'Invalid arguments.'); for (let i = 0; i < args.length; i += 2) { check(['--session', '--manifest', '--reviewed-manifest-sha256', '--plan', '--previous-plan', '--output', '--submission-id'].includes(args[i]) && !Object.hasOwn(options, args[i]) && args[i + 1] && !args[i + 1].startsWith('-'), 'Invalid arguments.'); options[args[i]] = args[i + 1]; }
  const required = ['--session', '--output', ...(mode === '--inspect' ? [] : ['--manifest', '--reviewed-manifest-sha256']), ...(mode === '--submit' ? ['--plan'] : [])];
  check(required.every(key => options[key]) && Object.keys(options).every(key => required.includes(key) || mode === '--inspect' && key === '--submission-id' || ['--plan', '--readiness'].includes(mode) && key === '--previous-plan'), 'Missing or unexpected arguments.');
  const session = readPrivate(options['--session']), request = createReviewClient(session);
  if (mode === '--inspect') { const result = await inspectReview({ request, submissionId: options['--submission-id'] }); const out = reserve(options['--output'], resolve(ROOT, 'test-artifacts')); try { out.write(result); } finally { out.close(); } console.log(JSON.stringify(result)); return; }
  const inputs = { ...releaseInputs(), request, sourceCommit: session.sourceCommit, reviewedManifestSha256: options['--reviewed-manifest-sha256'], gallery: readGalleryManifest(options['--manifest'], options['--reviewed-manifest-sha256']), ...(options['--previous-plan'] ? { previousPlan: readPrivate(options['--previous-plan']) } : {}) };
  if (mode === '--submit') { const plan = readPrivate(options['--plan']), out = reserve(options['--output'], resolve(ROOT, 'test-artifacts')); try { console.log(JSON.stringify(await submitReviewPlan({ ...inputs, plan, record: out.write }))); } finally { out.close(); } }
  else { const plan = await compileReviewPlan(inputs), result = mode === '--plan' ? plan : summarizeReviewPlan(plan), out = reserve(options['--output'], mode === '--plan' ? PRIVATE : resolve(ROOT, 'test-artifacts')); try { out.write(result); } finally { out.close(); } console.log(JSON.stringify(summarizeReviewPlan(plan))); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(error => { console.error(error instanceof ReviewError ? error.message : 'BHU review operation failed.'); process.exitCode = 1; });
