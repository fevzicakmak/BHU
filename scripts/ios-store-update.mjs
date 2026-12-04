#!/usr/bin/env node
/** BHU version-scoped draft update only. No submission, release, price, IAP, territory,
 * privacy, category, or screenshot mutation routes exist in this writer.
 * Plans containing copied review contacts MUST remain private (0600).
 */
import { createHash } from 'node:crypto';
import { constants as FS, closeSync, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSession } from './ios-app-store-assets.mjs';
import { RELEASE } from './ios-release-target.mjs';

export const APP_ID = '6835483226', BUNDLE = 'com.fevzicakmak.bhu', VERSION = RELEASE.version, BUILD = RELEASE.build;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), PRIVATE = resolve(ROOT, '.ios-signing');
const ORIGIN = 'https://api.appstoreconnect.apple.com', LIVE_VERSION = RELEASE.liveVersion, LIVE_BUILD = RELEASE.liveBuild, TTL = 1800;
const CREATE_LABEL = `createVersion${VERSION.replaceAll('.', '_')}`, BUILD_LABEL = `attachVerifiedBuild${BUILD.replaceAll('.', '_')}`;
const STAGES = ['create', 'metadata', 'build'];
const REVIEW_KEYS = ['contactFirstName', 'contactLastName', 'contactPhone', 'contactEmail', 'demoAccountRequired', 'demoAccountName', 'demoAccountPassword'];
const VERSION_FIELDS = 'versionString,platform,appVersionState,appStoreState,copyright,releaseType,usesIdfa,build,app';
export class UpdateError extends Error { constructor(message, details = {}) { super(message); Object.assign(this, details); } }
const check = (ok, message) => { if (!ok) throw new UpdateError(message); };
function sort(value) { return Array.isArray(value) ? value.map(sort) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sort(value[key])])) : value; }
const stable = value => JSON.stringify(sort(value)), hash = value => createHash('sha256').update(stable(value)).digest('hex');
const rel = (resource, key) => resource?.relationships?.[key]?.data;
const attrs = (resource, keys) => Object.fromEntries(keys.map(key => [key, resource?.attributes?.[key] ?? null]));
const state = resource => resource?.attributes?.state ?? resource?.attributes?.appVersionState ?? resource?.attributes?.appStoreState;
function rid(id) { check(typeof id === 'string' && /^[A-Za-z0-9_-]{1,500}={0,2}$/.test(id), 'Invalid Apple resource identifier.'); return encodeURIComponent(id); }
function one(json, type) { check(json?.data?.type === type && !json.errors, 'Unexpected Apple resource.'); rid(json.data.id); return json.data; }
function unique(values, predicate, message) { const found = values.filter(predicate); check(found.length === 1, message); return found[0]; }
function owner(resource, type, id, key = 'app') { const linked = rel(resource, key); check(linked?.type === type && linked.id === id, 'Apple resource parent could not be verified.'); }
function included(json, type, id) { const found = (json.included ?? []).filter(row => row.type === type && row.id === id); check(found.length && found.every(row => stable(row) === stable(found[0])), 'Included Apple resource is missing or ambiguous.'); return found[0]; }
function snapshot(resource) { return { id: resource.id, attributes: resource.attributes ?? {}, relationships: Object.fromEntries(Object.entries(resource.relationships ?? {}).filter(([, value]) => Object.hasOwn(value, 'data')).map(([key, value]) => [key, value.data])) }; }
function rowsSnapshot(rows) { return rows.map(snapshot).sort((a, b) => a.id.localeCompare(b.id)); }

export function assertUpdateRequest(method, path, body) {
  check(typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !/[?#]/.test(path), 'Store update route is forbidden.');
  if (method === 'GET' && ['/v1/apps', '/v1/builds', `/v1/apps/${APP_ID}/appInfos`, `/v1/apps/${APP_ID}/appStoreVersions`].includes(path)) return;
  const match = path.match(/^\/v1\/(appInfos|appStoreVersions|appInfoLocalizations|appStoreVersionLocalizations|appStoreReviewDetails)\/([^/]+)(?:\/(appInfoLocalizations|appStoreVersionLocalizations|appStoreReviewDetail|relationships\/build))?$/);
  let id; try { id = match && decodeURIComponent(match[2]); } catch (_) { throw new UpdateError('Store update route is forbidden.'); }
  if (match) {
    check(rid(id) === match[2], 'Store update route is forbidden.');
    if (method === 'GET' && (match[1] === 'appInfos' && match[3] === 'appInfoLocalizations' || match[1] === 'appStoreVersions' && ['appStoreVersionLocalizations', 'appStoreReviewDetail'].includes(match[3]))) return;
    if (method === 'PATCH') {
      if (match[1] === 'appStoreVersions' && match[3] === 'relationships/build') { check(body?.data?.type === 'builds' && Object.keys(body).join() === 'data' && Object.keys(body.data).sort().join() === 'id,type', 'Only a verified build linkage is permitted.'); rid(body.data.id); return; }
      const permitted = { appInfoLocalizations: ['name', 'subtitle'], appStoreVersionLocalizations: ['description', 'keywords', 'promotionalText', 'whatsNew'], appStoreReviewDetails: ['notes'] }[match[1]];
      check(!match[3] && permitted && body?.data?.type === match[1] && body.data.id === id && Object.keys(body).join() === 'data' && Object.keys(body.data).sort().join() === 'attributes,id,type' && Object.keys(body.data.attributes ?? {}).length > 0 && Object.entries(body.data.attributes).every(([key, value]) => permitted.includes(key) && typeof value === 'string'), 'Only scoped draft text patches are permitted.'); return;
    }
  }
  if (method === 'POST' && path === '/v1/appStoreVersions') {
    const data = body?.data, a = data?.attributes;
    check(Object.keys(body ?? {}).join() === 'data' && data?.type === 'appStoreVersions' && Object.keys(data).sort().join() === 'attributes,relationships,type' && a?.platform === 'IOS' && a.versionString === VERSION && a.releaseType === 'AFTER_APPROVAL' && Object.keys(a).every(key => ['platform', 'versionString', 'releaseType', 'copyright', 'usesIdfa'].includes(key)) && (a.copyright == null || typeof a.copyright === 'string') && (a.usesIdfa == null || typeof a.usesIdfa === 'boolean') && stable(data.relationships) === stable({ app: { data: { type: 'apps', id: APP_ID } } }), `Only the fixed BHU ${VERSION} draft may be created.`); return;
  }
  if (method === 'POST' && path === '/v1/appStoreReviewDetails') {
    const data = body?.data;
    check(Object.keys(body ?? {}).join() === 'data' && data?.type === 'appStoreReviewDetails' && Object.keys(data).sort().join() === 'attributes,relationships,type' && data.attributes && Object.keys(data.attributes).every(key => [...REVIEW_KEYS, 'notes'].includes(key)) && Object.keys(data.relationships ?? {}).join() === 'appStoreVersion' && data.relationships.appStoreVersion?.data?.type === 'appStoreVersions', 'Only copied draft review details may be created.'); rid(data.relationships.appStoreVersion.data.id); return;
  }
  throw new UpdateError('Store update route is forbidden.');
}

export function createUpdateClient(session, { fetchImpl = globalThis.fetch, now = () => Math.floor(Date.now() / 1000) } = {}) {
  validateSession(session, now()); let requests = 0; const deadline = Math.min(now() + 240, session.expiresAt - 10);
  return async function request(method, path, parameters = {}, body) {
    assertUpdateRequest(method, path, body); validateSession(session, now()); check(now() < deadline && ++requests <= 120, 'Store update request budget expired.');
    const url = new URL(path, ORIGIN); url.search = new URLSearchParams(parameters).toString(); let response;
    try { response = await fetchImpl(url.href, { method, redirect: 'error', signal: AbortSignal.timeout(Math.min(20000, Math.max(1, (deadline - now()) * 1000))), headers: { Authorization: `Bearer ${session.token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); }
    catch (_) { throw new UpdateError('Apple request has no definitive result.', { outcome: method === 'GET' ? 'read_failed' : 'unknown' }); }
    if (!response.ok) { try { await response.body?.cancel(); } catch (_) {} throw new UpdateError('Apple request was rejected.', { outcome: 'rejected', httpStatus: response.status }); }
    if (response.status === 204) return null;
    const reader = response.body?.getReader(); check(reader, 'Apple response is invalid.'); let bytes = 0; const chunks = [];
    try { while (true) { const item = await reader.read(); if (item.done) break; bytes += item.value.byteLength; if (bytes > 2 * 1024 * 1024) { await reader.cancel(); throw new Error(); } chunks.push(Buffer.from(item.value)); } return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch (_) { throw new UpdateError('Apple response could not be verified.', { outcome: method === 'GET' ? 'read_failed' : 'unknown' }); } finally { reader.releaseLock(); }
  };
}
function sameParameter(key, original, returned) {
  if (key !== 'include' && !/^fields\[[A-Za-z][A-Za-z0-9]*\]$/.test(key)) return original === returned;
  const a = original.split(','), b = returned.split(','); return a.every(Boolean) && b.every(Boolean) && new Set(a).size === a.length && new Set(b).size === b.length && a.length === b.length && b.every(value => a.includes(value));
}
export async function readAll(request, path, parameters, type) {
  const data = [], included = [], ids = new Set(), cursors = new Set(); let params = parameters;
  for (let page = 0; page < 20; page++) {
    const json = await request('GET', path, params); check(Array.isArray(json?.data) && json.data.length <= 200 && data.length + json.data.length <= 3000 && !json.errors, 'Apple collection is incomplete or too large.');
    for (const row of json.data) { check(row?.type === type && !ids.has(row.id), 'Apple collection contains unexpected or duplicate resources.'); rid(row.id); ids.add(row.id); data.push(row); }
    check(!json.included || Array.isArray(json.included), 'Included Apple collection is invalid.'); included.push(...(json.included ?? []));
    if (!json.links?.next) { const total = json.meta?.paging?.total; check(total === undefined || Number.isSafeInteger(total) && total === data.length, 'Apple collection count does not match.'); return { data, included }; }
    let url; try { url = new URL(json.links.next); } catch (_) { throw new UpdateError('Apple pagination URL is invalid.'); }
    check(url.origin === ORIGIN && !url.username && !url.password && !url.hash && url.pathname === path, 'Foreign Apple pagination is forbidden.');
    const entries = [...url.searchParams], cursor = url.searchParams.get('cursor'); check(entries.every(([key]) => key === 'cursor' || Object.hasOwn(parameters, key)) && new Set(entries.map(([key]) => key)).size === entries.length && typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 2000 && !cursors.has(cursor), 'Apple pagination query is invalid.');
    for (const [key, value] of entries) check(key === 'cursor' || sameParameter(key, parameters[key], value), 'Apple pagination changed its scope.');
    cursors.add(cursor); params = { ...parameters, cursor };
  }
  throw new UpdateError('Apple pagination exceeds the read budget.');
}
export function validateInputs({ metadata, notes, whatsNew, sourceCommit }) {
  check(/^[a-f0-9]{40}$/.test(sourceCommit ?? ''), 'A full immutable source commit is required.');
  check(metadata?.name === 'BHU: Harcama ve Hesap Takibi' && metadata.publisher === 'Fevzi Çakmak' && metadata.supportEmail === 'fvzckmk35@gmail.com' && metadata.supportURL === 'https://fevzicakmak.github.io/BHU/support.html' && metadata.privacyPolicyURL === 'https://fevzicakmak.github.io/BHU/privacy.html', 'Release metadata identity mismatch.');
  for (const [key, maximum] of Object.entries({ name: 30, subtitle: 30, description: 4000, promotionalText: 170 })) check(typeof metadata[key] === 'string' && metadata[key].trim() === metadata[key] && [...metadata[key]].length > 0 && [...metadata[key]].length <= maximum, 'Release text is empty or too long.');
  check(typeof metadata.keywords === 'string' && metadata.keywords.trim() === metadata.keywords && Buffer.byteLength(metadata.keywords, 'utf8') > 0 && Buffer.byteLength(metadata.keywords, 'utf8') <= 100, 'Keywords exceed the 100 UTF-8 byte limit.');
  check(typeof whatsNew === 'string' && whatsNew.trim().length > 0 && [...whatsNew.trim()].length <= 4000 && typeof notes === 'string' && notes.includes(VERSION) && notes.includes(BUILD) && [...notes.trim()].length > 0 && [...notes.trim()].length <= 4000, 'Release notes are incomplete or too long.');
  return { info: { name: metadata.name, subtitle: metadata.subtitle }, localization: { description: metadata.description, keywords: metadata.keywords, promotionalText: metadata.promotionalText, whatsNew: whatsNew.trim() }, notes: notes.trim(), sourceCommit, inputHash: hash({ metadata, notes, whatsNew }) };
}
async function discover(request) {
  const apps = await readAll(request, '/v1/apps', { 'filter[bundleId]': BUNDLE, 'fields[apps]': 'bundleId,primaryLocale', limit: '2' }, 'apps');
  check(apps.data.length === 1 && apps.data[0].id === APP_ID && apps.data[0].attributes?.bundleId === BUNDLE && apps.data[0].attributes?.primaryLocale === 'tr', 'Expected Turkish BHU application was not found.');
  const versions = await readAll(request, `/v1/apps/${APP_ID}/appStoreVersions`, { 'fields[appStoreVersions]': VERSION_FIELDS, include: 'app,build', 'fields[apps]': 'bundleId', 'fields[builds]': 'version', limit: '200' }, 'appStoreVersions');
  versions.data.forEach(row => { owner(row, 'apps', APP_ID); check(Object.hasOwn(row.relationships?.build ?? {}, 'data'), 'Version build relationship is incomplete.'); });
  const ios = versions.data.filter(row => row.attributes?.platform === 'IOS');
  const live = unique(ios, row => row.attributes?.versionString === LIVE_VERSION && ['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE'].includes(state(row)), `The published BHU ${LIVE_VERSION} baseline was not found.`);
  const liveBuild = rel(live, 'build'); check(liveBuild?.type === 'builds' && included(versions, 'builds', liveBuild.id).attributes?.version === LIVE_BUILD && live.attributes?.releaseType === 'AFTER_APPROVAL', 'Published build or release choice changed.');
  check(live.attributes?.copyright === null || typeof live.attributes?.copyright === 'string', 'Published copyright could not be preserved.');
  check(live.attributes?.usesIdfa == null || typeof live.attributes?.usesIdfa === 'boolean', 'Published IDFA declaration is invalid.');
  const candidates = ios.filter(row => row.attributes?.versionString === VERSION); check(candidates.length <= 1, `Multiple BHU ${VERSION} versions exist.`); const target = candidates[0] ?? null;
  if (target) {
    check(state(target) === 'PREPARE_FOR_SUBMISSION' && target.id !== live.id && target.attributes?.releaseType === live.attributes.releaseType, `BHU ${VERSION} is not the expected editable draft.`);
    check(target.attributes?.copyright === live.attributes.copyright && (target.attributes?.usesIdfa ?? null) === (live.attributes?.usesIdfa ?? null), 'New draft changed copyright or IDFA declaration.');
    const selected = rel(target, 'build'); check(selected === null || selected?.type === 'builds' && included(versions, 'builds', selected.id).attributes?.version === BUILD, 'New draft has an unexpected build.');
  }
  const inactive = ['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE', 'REPLACED_WITH_NEW_VERSION', 'REMOVED_FROM_SALE', 'DEVELOPER_REMOVED_FROM_SALE'];
  check(ios.filter(row => row.id !== target?.id && !inactive.includes(state(row))).length === 0, 'Another active iOS version blocks this update.');
  const infos = await readAll(request, `/v1/apps/${APP_ID}/appInfos`, { 'fields[appInfos]': 'state,appStoreState,app,primaryCategory', include: 'app,primaryCategory', 'fields[apps]': 'bundleId', limit: '200' }, 'appInfos');
  infos.data.forEach(row => { owner(row, 'apps', APP_ID); check(Object.hasOwn(row.relationships?.primaryCategory ?? {}, 'data'), 'App information category relationship is incomplete.'); });
  const liveInfo = unique(infos.data, row => ['READY_FOR_DISTRIBUTION', 'READY_FOR_SALE'].includes(state(row)), 'Published app information is ambiguous.');
  return { app: apps.data[0], versions: versions.data, live, target, infos: infos.data, liveInfo };
}
function patch(operations, label, type, resource, desired) {
  const changes = Object.fromEntries(Object.entries(desired).filter(([key, value]) => stable(resource.attributes?.[key] ?? null) !== stable(value)));
  if (Object.keys(changes).length) operations.push({ label, method: 'PATCH', path: `/v1/${type}/${rid(resource.id)}`, body: { data: { type, id: resource.id, attributes: changes } } });
}
async function reviewDetail(request, versionId, copyContact) {
  let json;
  try { json = await request('GET', `/v1/appStoreVersions/${rid(versionId)}/appStoreReviewDetail`, { 'fields[appStoreReviewDetails]': [...(copyContact ? REVIEW_KEYS : []), 'notes', 'appStoreVersion'].join(','), include: 'appStoreVersion', 'fields[appStoreVersions]': 'versionString,platform' }); }
  catch (error) { if (error.outcome === 'rejected' && error.httpStatus === 404) return null; throw error; }
  if (json?.data === null) return null;
  const row = one(json, 'appStoreReviewDetails'); owner(row, 'appStoreVersions', versionId, 'appStoreVersion'); return row;
}
function copiedReview(resource, notes) {
  check(resource, 'Published review contact must exist before copying it.'); const copied = attrs(resource, REVIEW_KEYS);
  for (const key of ['contactFirstName', 'contactLastName', 'contactEmail', 'contactPhone']) check(typeof copied[key] === 'string' && copied[key].length > 0, 'Published review contact is incomplete.');
  check(typeof copied.demoAccountRequired === 'boolean' && (!copied.demoAccountRequired || [copied.demoAccountName, copied.demoAccountPassword].every(value => typeof value === 'string' && value.length > 0)), 'Published review access details are incomplete.');
  return { ...copied, notes };
}
/** Returns PRIVATE plan; never print this object (it may contain copied contacts). */
export async function compileUpdatePlan({ stage, request, metadata, notes, whatsNew, sourceCommit, nowSeconds = Math.floor(Date.now() / 1000) }) {
  check(STAGES.includes(stage), 'Unknown update stage.'); const desired = validateInputs({ metadata, notes, whatsNew, sourceCommit }), found = await discover(request), operations = [];
  const baseline = { app: snapshot(found.app), versions: rowsSnapshot(found.versions), infos: rowsSnapshot(found.infos), liveVersionId: found.live.id, liveInfoId: found.liveInfo.id, targetVersionId: found.target?.id ?? null };
  if (stage === 'create') {
    if (!found.target) operations.push({ label: CREATE_LABEL, method: 'POST', path: '/v1/appStoreVersions', body: { data: { type: 'appStoreVersions', attributes: { platform: 'IOS', versionString: VERSION, releaseType: found.live.attributes.releaseType, ...attrs(found.live, ['copyright', 'usesIdfa']) }, relationships: { app: { data: { type: 'apps', id: APP_ID } } } } } });
  } else {
    check(found.target, `Create or discover BHU ${VERSION} before this stage.`);
    if (stage === 'metadata') {
      const info = unique(found.infos, row => state(row) === 'PREPARE_FOR_SUBMISSION', 'No unique editable app information for the new version.'); check(info.id !== found.liveInfo.id && stable(rel(info, 'primaryCategory')) === stable(rel(found.liveInfo, 'primaryCategory')), 'New app information category differs from the published app.'); baseline.targetInfoId = info.id;
      const ils = await readAll(request, `/v1/appInfos/${rid(info.id)}/appInfoLocalizations`, { 'fields[appInfoLocalizations]': 'locale,name,subtitle,privacyPolicyUrl,privacyChoicesUrl,appInfo', include: 'appInfo', limit: '200' }, 'appInfoLocalizations');
      ils.data.forEach(row => owner(row, 'appInfos', info.id, 'appInfo')); const il = unique(ils.data, row => row.attributes?.locale === 'tr', 'Existing Turkish draft app information is required.'); baseline.infoLocalizations = rowsSnapshot(ils.data); patch(operations, 'turkishDraftNameAndSubtitle', 'appInfoLocalizations', il, desired.info);
      const vls = await readAll(request, `/v1/appStoreVersions/${rid(found.target.id)}/appStoreVersionLocalizations`, { 'fields[appStoreVersionLocalizations]': 'locale,description,keywords,promotionalText,whatsNew,supportUrl,marketingUrl,appStoreVersion', include: 'appStoreVersion', limit: '200' }, 'appStoreVersionLocalizations');
      vls.data.forEach(row => owner(row, 'appStoreVersions', found.target.id, 'appStoreVersion')); const vl = unique(vls.data, row => row.attributes?.locale === 'tr', 'Existing Turkish draft version localization is required.');
      check(vl.attributes?.supportUrl === metadata.supportURL && il.attributes?.privacyPolicyUrl === metadata.privacyPolicyURL, 'Copied support or privacy URL differs; preserve and review it.'); baseline.versionLocalizations = rowsSnapshot(vls.data); patch(operations, 'turkishDraftVersionText', 'appStoreVersionLocalizations', vl, desired.localization);
      const review = await reviewDetail(request, found.target.id, false); baseline.review = review ? snapshot(review) : null;
      if (review) patch(operations, 'draftReviewNotesOnly', 'appStoreReviewDetails', review, { notes: desired.notes });
      else { const published = await reviewDetail(request, found.live.id, true); baseline.publishedReviewCopy = snapshot(published ?? {}); operations.push({ label: 'copyPublishedReviewContactAndNewNotes', method: 'POST', path: '/v1/appStoreReviewDetails', body: { data: { type: 'appStoreReviewDetails', attributes: copiedReview(published, desired.notes), relationships: { appStoreVersion: { data: { type: 'appStoreVersions', id: found.target.id } } } } } }); }
    } else {
      const builds = await readAll(request, '/v1/builds', { 'filter[app]': APP_ID, 'filter[version]': BUILD, 'fields[builds]': 'version,processingState,expired,preReleaseVersion,app', include: 'app,preReleaseVersion', 'fields[preReleaseVersions]': 'version,platform', 'fields[apps]': 'bundleId', limit: '200' }, 'builds');
      builds.data.forEach(row => owner(row, 'apps', APP_ID));
      const build = unique(builds.data, row => { const marketing = rel(row, 'preReleaseVersion'); if (marketing?.type !== 'preReleaseVersions') return false; const p = included(builds, 'preReleaseVersions', marketing.id); return row.attributes?.version === BUILD && p.attributes?.version === VERSION && p.attributes?.platform === 'IOS'; }, `A unique BHU ${BUILD} build for iOS ${VERSION} is required.`);
      check(build.attributes?.processingState === 'VALID' && build.attributes?.expired === false, `Build ${BUILD} is not valid and unexpired.`); baseline.build = snapshot(build); baseline.marketingVersion = snapshot(included(builds, 'preReleaseVersions', rel(build, 'preReleaseVersion').id));
      const selected = rel(found.target, 'build'); check(selected === null || selected?.type === 'builds' && selected.id === build.id, 'Another build is already selected; replacement is forbidden.');
      if (!selected) operations.push({ label: BUILD_LABEL, method: 'PATCH', path: `/v1/appStoreVersions/${rid(found.target.id)}/relationships/build`, body: { data: { type: 'builds', id: build.id } } });
    }
  }
  for (const op of operations) assertUpdateRequest(op.method, op.path, op.body);
  const material = { schemaVersion: 1, appId: APP_ID, version: VERSION, build: BUILD, stage, sourceCommit, inputHash: desired.inputHash, baseline, operations };
  return { ...material, createdAt: nowSeconds, expiresAt: nowSeconds + TTL, planHash: hash(material) };
}
export function summarizeUpdate(plan) { return { appId: APP_ID, version: VERSION, build: BUILD, stage: plan.stage, sourceCommit: plan.sourceCommit, targetVersionId: plan.baseline.targetVersionId, operations: plan.operations.map(op => ({ name: op.label, method: op.method, fields: Object.keys(op.body.data?.attributes ?? {}) })), submitsOrReleases: false, contactDataOmitted: true, pricingAndIapAndTerritoriesUntouched: true }; }
function materialOf(plan) { const { createdAt, expiresAt, planHash, ...material } = plan ?? {}; return material; }
function protectedState(plan) { return { app: plan.baseline.app, versions: plan.baseline.versions.filter(row => row.id !== plan.baseline.targetVersionId), liveInfo: plan.baseline.infos.find(row => row.id === plan.baseline.liveInfoId) }; }
function untouchedLocalizations(plan) { return { info: plan.baseline.infoLocalizations?.map(row => row.attributes.locale === 'tr' ? { ...row, attributes: Object.fromEntries(Object.entries(row.attributes).filter(([key]) => !['name', 'subtitle'].includes(key))) } : row), version: plan.baseline.versionLocalizations?.map(row => row.attributes.locale === 'tr' ? { ...row, attributes: Object.fromEntries(Object.entries(row.attributes).filter(([key]) => !['description', 'keywords', 'promotionalText', 'whatsNew'].includes(key))) } : row) }; }
export async function applyUpdatePlan({ plan, request, metadata, notes, whatsNew, sourceCommit, nowSeconds = Math.floor(Date.now() / 1000), record = () => {} }) {
  check(plan?.schemaVersion === 1 && plan.appId === APP_ID && plan.version === VERSION && plan.build === BUILD && Number.isSafeInteger(plan.createdAt) && plan.createdAt <= nowSeconds + 30 && plan.expiresAt === plan.createdAt + TTL && plan.expiresAt > nowSeconds && plan.planHash === hash(materialOf(plan)), 'Private update plan is invalid or expired.');
  const inputs = { request, metadata, notes, whatsNew, sourceCommit, nowSeconds }, fresh = await compileUpdatePlan({ ...inputs, stage: plan.stage }); check(stable(materialOf(plan)) === stable(materialOf(fresh)), 'Update plan is stale or changed; prepare a fresh plan.');
  const receipt = { schemaVersion: 1, appId: APP_ID, version: VERSION, build: BUILD, stage: fresh.stage, sourceCommit, status: 'applying', targetVersionId: fresh.baseline.targetVersionId, reviewSubmitted: false, publicReleaseTriggered: false, pricingAndIapAndTerritoriesUntouched: true, contactDataOmitted: true, operations: [] };
  record(receipt); // The CLI reserves a non-overwriting 0600 receipt BEFORE any mutation.
  try {
    for (const op of fresh.operations) {
      const entry = { name: op.label, outcome: 'attempting' }; receipt.operations.push(entry); record(receipt);
      try {
        const result = await request(op.method, op.path, {}, op.body);
        if (op.label === BUILD_LABEL) check(result === null || result?.data?.type === 'builds' && result.data.id === op.body.data.id, 'Build linkage response could not be verified.');
        else {
          const resource = one(result, op.body.data.type); if (op.body.data.id) check(resource.id === op.body.data.id, 'Write response identified another resource.');
          entry.resourceId = resource.id;
          if (op.label === CREATE_LABEL) { check(resource.attributes?.versionString === VERSION && resource.attributes?.platform === 'IOS' && state(resource) === 'PREPARE_FOR_SUBMISSION', 'Created version response could not be verified.'); const app = rel(resource, 'app'); check(!app || app.type === 'apps' && app.id === APP_ID, 'Created version has another app parent.'); receipt.targetVersionId = resource.id; }
          const parent = rel(resource, 'appStoreVersion'); check(!parent || parent.type === 'appStoreVersions' && parent.id === fresh.baseline.targetVersionId, 'Write response identified another version parent.');
        }
        entry.outcome = 'accepted'; record(receipt);
      } catch (error) { entry.outcome = error.outcome === 'rejected' ? 'rejected' : 'unknown'; if (Number.isInteger(error.httpStatus)) entry.httpStatus = error.httpStatus; record(receipt); throw error; }
    }
    const after = await compileUpdatePlan({ ...inputs, stage: fresh.stage });
    check(after.operations.length === 0 && after.baseline.targetVersionId === receipt.targetVersionId && stable(protectedState(fresh)) === stable(protectedState(after)), 'Post-write draft or published-state verification failed.');
    if (fresh.stage === 'metadata') check(after.baseline.targetInfoId === fresh.baseline.targetInfoId && stable(untouchedLocalizations(fresh)) === stable(untouchedLocalizations(after)), 'Preserved URLs or other locales changed.');
    receipt.status = 'completed'; record(receipt); return receipt;
  } catch (_) { receipt.status = 'stopped'; record(receipt); throw new UpdateError('Update stopped. Inspect the sanitized receipt and reread Apple state before preparing another plan; never blindly retry a creation.', { receipt }); }
}

function safePath(path, base) {
  const target = resolve(path), root = resolve(base); check(target.startsWith(root + sep) && target.endsWith('.json'), 'Output path is outside its protected directory.');
  let cursor = target; while (cursor.startsWith(root)) { if (existsSync(cursor)) check(!lstatSync(cursor).isSymbolicLink(), 'Symbolic links are forbidden.'); if (cursor === root) break; cursor = dirname(cursor); }
  return target;
}
function readPrivate(path) {
  const p = safePath(path, PRIVATE); check(existsSync(PRIVATE) && (lstatSync(PRIVATE).mode & 0o077) === 0, 'Private directory permissions are unsafe.');
  const fd = openSync(p, FS.O_RDONLY | FS.O_NOFOLLOW); try { const stat = fstatSync(fd); check(stat.isFile() && (stat.mode & 0o077) === 0 && stat.size <= 2 * 1024 * 1024, 'Private input must be a protected regular file.'); return JSON.parse(readFileSync(fd, 'utf8')); } finally { closeSync(fd); }
}
function reserve(path, base) {
  const p = safePath(path, base); mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
  if (resolve(base) === PRIVATE) check((lstatSync(PRIVATE).mode & 0o077) === 0, 'Private directory permissions are unsafe.');
  const fd = openSync(p, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | FS.O_NOFOLLOW, 0o600);
  return { write(value) { const buffer = Buffer.from(JSON.stringify(value, null, 2) + '\n'); let written = 0; while (written < buffer.length) written += writeSync(fd, buffer, written, buffer.length - written, written); ftruncateSync(fd, buffer.length); }, close() { closeSync(fd); } };
}
function readInputs() {
  const base = resolve(ROOT, 'docs/ios/releases', VERSION), release = JSON.parse(readFileSync(resolve(base, 'release.json'), 'utf8'));
  check(release.version === VERSION && release.build === BUILD && release.locale === 'tr' && release.appAppleId === APP_ID && release.bundleIdentifier === BUNDLE && release.metadataFile === 'metadata.tr.json' && release.whatsNewFile === 'whatsNew.txt' && release.reviewNotesFile === 'review-notes.en.txt', 'Release manifest identity mismatch.');
  return { metadata: JSON.parse(readFileSync(resolve(base, 'metadata.tr.json'), 'utf8')), notes: readFileSync(resolve(base, 'review-notes.en.txt'), 'utf8'), whatsNew: readFileSync(resolve(base, 'whatsNew.txt'), 'utf8') };
}
async function main(args) {
  const match = args.shift()?.match(/^--(plan|apply)-(create|metadata|build)$/); check(match, 'Use --plan-create/metadata/build or --apply-create/metadata/build.'); const [, mode, stage] = match, options = {};
  check(args.length % 2 === 0, 'Invalid command arguments.'); for (let i = 0; i < args.length; i += 2) { check(['--session', '--plan', '--output'].includes(args[i]) && !Object.hasOwn(options, args[i]) && args[i + 1] && !args[i + 1].startsWith('-'), 'Invalid command arguments.'); options[args[i]] = args[i + 1]; }
  check(options['--session'] && options['--output'] && Object.keys(options).length === (mode === 'plan' ? 2 : 3) && (mode !== 'apply' || options['--plan']), 'Missing or unexpected command arguments.');
  const session = readPrivate(options['--session']), inputs = { ...readInputs(), sourceCommit: session.sourceCommit, request: createUpdateClient(session) };
  if (mode === 'plan') { const plan = await compileUpdatePlan({ ...inputs, stage }), output = reserve(options['--output'], PRIVATE); try { output.write(plan); } finally { output.close(); } console.log(JSON.stringify(summarizeUpdate(plan))); }
  else {
    const plan = readPrivate(options['--plan']); check(plan.stage === stage, 'Plan stage differs from the command.'); const output = reserve(options['--output'], resolve(ROOT, 'test-artifacts'));
    try { const receipt = await applyUpdatePlan({ ...inputs, plan, record: output.write }); console.log(JSON.stringify(receipt)); } finally { output.close(); }
  }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(error => { console.error(error instanceof UpdateError ? error.message : 'BHU store update failed.'); process.exitCode = 1; });
