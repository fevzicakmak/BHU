#!/usr/bin/env node
/**
 * BHU version-scoped Turkish screenshot gallery only. No delete, replacement, price,
 * review submission or release routes. The legacy screenshot protocol remains
 * documented in Apple OpenAPI 4.6.1, although Apple now marks it deprecated.
 *
 * Manifest: {schemaVersion:1,appId,bundleId,version,locale,families:{iPhone:[],iPad:[]}}
 * Each array has scene/path/sha256/md5/fileSize/width/height in SCENES order.
 * --reviewed-manifest-sha256 is the manually reviewed RAW JSON file SHA256.
 *
 * --plan --session .ios-signing/session.json --manifest test-artifacts/gallery.json
 *   --reviewed-manifest-sha256 HEX --output .ios-signing/gallery-plan.json
 * --apply --session .ios-signing/session.json --manifest test-artifacts/gallery.json
 *   --reviewed-manifest-sha256 HEX --plan .ios-signing/gallery-plan.json
 *   --output test-artifacts/gallery-receipt.json
 */
import { createHash } from 'node:crypto';
import { constants as FS, closeSync, fchmodSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectPNG, validateSession, validateUploadOperations } from './ios-app-store-assets.mjs';
import { RELEASE } from './ios-release-target.mjs';

export const APP_ID = '6835483226', BUNDLE = 'com.fevzicakmak.bhu', VERSION = RELEASE.version, LOCALE = 'tr';
export const SCENES = Object.freeze(['list', 'entry', 'accounts', 'stats', 'settings']);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), PRIVATE = resolve(ROOT, '.ios-signing');
const ORIGIN = 'https://api.appstoreconnect.apple.com';
const FAMILIES = Object.freeze({ iPhone: 'APP_IPHONE_61', iPad: 'APP_IPAD_PRO_3GEN_129' });
const FIELDS = 'fileName,fileSize,sourceFileChecksum,assetDeliveryState,appScreenshotSet';
const MATERIALS = new WeakMap();
export class GalleryError extends Error {
  constructor(message, details = {}) { super(message); this.name = 'GalleryError'; Object.assign(this, details); }
}
const check = (ok, message) => { if (!ok) throw new GalleryError(message); };
const sha = value => createHash('sha256').update(value).digest('hex');
function sort(value) {
  if (Array.isArray(value)) return value.map(sort);
  return value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sort(value[k])])) : value;
}
const stable = value => JSON.stringify(sort(value)), hash = value => sha(stable(value));
function rid(value) {
  check(typeof value === 'string' && /^[A-Za-z0-9_-]{1,500}={0,2}$/.test(value), 'Invalid Apple resource identifier.');
  return encodeURIComponent(value);
}
function relation(resource, name) { return resource?.relationships?.[name]?.data; }
function owner(resource, name, type, id) {
  const parent = relation(resource, name);
  check(parent?.type === type && parent.id === id, 'Apple resource parent linkage could not be verified.');
}
function collection(json, type, max = 200) {
  check(Array.isArray(json?.data) && json.data.length <= max && !json.links?.next
    && json.data.every(x => x?.type === type), 'Incomplete Apple collection.');
  const ids = new Set();
  for (const item of json.data) { rid(item.id); check(!ids.has(item.id), 'Duplicate Apple resource.'); ids.add(item.id); }
  return json.data;
}
function single(json, type) { check(json?.data?.type === type, 'Unexpected Apple resource.'); rid(json.data.id); return json.data; }
const stateOf = resource => {
  const state = resource?.attributes?.assetDeliveryState?.state;
  return ['AWAITING_UPLOAD', 'UPLOAD_COMPLETE', 'COMPLETE', 'FAILED'].includes(state) ? state : 'UNKNOWN';
};
function descriptor(image) {
  const { family, scene, path, width, height, fileSize, sha256, md5, displayType, fileName } = image;
  return { family, scene, path, width, height, fileSize, sha256, md5, displayType, fileName };
}

function workspacePath(path, { privateOnly = false, outsidePrivate = false } = {}) {
  check(typeof path === 'string' && path.length > 0 && !path.includes('\0'), 'Invalid workspace file path.');
  const absolute = resolve(ROOT, path), part = relative(ROOT, absolute);
  check(part && part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part), 'File must remain in the BHU workspace.');
  if (privateOnly) check(absolute.startsWith(PRIVATE + sep), 'Session and plan files must remain under .ios-signing.');
  if (outsidePrivate) check(absolute !== PRIVATE && !absolute.startsWith(PRIVATE + sep), 'Safe receipt must be outside private session files.');
  let current = ROOT;
  for (const piece of part.split(sep)) {
    current = resolve(current, piece);
    try { check(!lstatSync(current).isSymbolicLink(), 'Workspace file symlinks are forbidden.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return absolute;
}
function readWorkspaceFile(path, { privateOnly = false, max = 131072 } = {}) {
  const absolute = workspacePath(path, { privateOnly }), info = lstatSync(absolute);
  check(info.isFile() && info.size <= max && (!privateOnly || !(info.mode & 0o077)), 'Input file is missing or has unsafe permissions or size.');
  let fd;
  try { fd = openSync(absolute, FS.O_RDONLY | FS.O_NOFOLLOW); return readFileSync(fd); }
  catch (_) { throw new GalleryError('Input file could not be read.'); }
  finally { if (fd !== undefined) closeSync(fd); }
}
function exactKeys(value, keys) { return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(','); }

/** The optional reader is only for synthetic in-memory tests; the CLI uses safe local reads. */
export function inspectGalleryManifest(bytes, reviewedManifestSha256, readImage = path => readWorkspaceFile(path, { max: 10 * 1024 * 1024 })) {
  check(Buffer.isBuffer(bytes) && bytes.length > 0 && bytes.length <= 131072
    && /^[a-f0-9]{64}$/.test(reviewedManifestSha256 ?? '') && sha(bytes) === reviewedManifestSha256, 'Manually reviewed manifest SHA256 does not match the exact manifest bytes.');
  let manifest;
  try { manifest = JSON.parse(bytes.toString('utf8')); } catch (_) { throw new GalleryError('Gallery manifest is not valid JSON.'); }
  check(exactKeys(manifest, ['schemaVersion', 'appId', 'bundleId', 'version', 'locale', 'families']) && manifest.schemaVersion === 1
    && manifest.appId === APP_ID && manifest.bundleId === BUNDLE && manifest.version === VERSION && manifest.locale === LOCALE
    && exactKeys(manifest.families, Object.keys(FAMILIES)), `Manifest must target only Turkish BHU ${VERSION}.`);
  const images = {};
  for (const [family, displayType] of Object.entries(FAMILIES)) {
    const entries = manifest.families[family];
    check(Array.isArray(entries) && entries.length === SCENES.length, 'Each screenshot family needs exactly five reviewed scenes.');
    const seen = new Set();
    images[family] = entries.map((entry, index) => {
      check(exactKeys(entry, ['scene', 'path', 'sha256', 'md5', 'fileSize', 'width', 'height']) && entry.scene === SCENES[index]
        && /^[a-f0-9]{64}$/.test(entry.sha256 ?? '') && /^[a-f0-9]{32}$/.test(entry.md5 ?? '')
        && Number.isSafeInteger(entry.fileSize) && Number.isSafeInteger(entry.width) && Number.isSafeInteger(entry.height), 'Manifest scene order or image descriptor is invalid.');
      const path = workspacePath(entry.path); check(path.toLowerCase().endsWith('.png'), 'Manifest images must be explicit PNG files.');
      let inspected;
      try { inspected = inspectPNG(readImage(path), family, path); } catch (_) { throw new GalleryError('Manifest screenshot is not a valid opaque native RGB PNG.'); }
      check(['sha256', 'md5', 'fileSize', 'width', 'height'].every(key => entry[key] === inspected[key]), 'Manifest screenshot bytes do not match their reviewed descriptor.');
      check(!seen.has(inspected.md5), 'Every scene must use a distinct screenshot.'); seen.add(inspected.md5);
      return Object.freeze({ ...inspected, scene: entry.scene, displayType,
        fileName: `bhu-${family.toLowerCase()}-${String(index + 1).padStart(2, '0')}-${entry.scene}.png` });
    });
    Object.freeze(images[family]);
  }
  const gallery = Object.freeze({ manifestSha256: reviewedManifestSha256, images: Object.freeze(images) });
  MATERIALS.set(gallery, { bytes: Buffer.from(bytes), descriptors: Object.fromEntries(Object.keys(FAMILIES).map(f => [f, images[f].map(descriptor)])) });
  return gallery;
}
export function readGalleryManifest(path, reviewedManifestSha256) {
  return inspectGalleryManifest(readWorkspaceFile(path), reviewedManifestSha256);
}
function validateGallery(gallery, reviewedManifestSha256) {
  const material = MATERIALS.get(gallery);
  check(material && /^[a-f0-9]{64}$/.test(reviewedManifestSha256 ?? '') && reviewedManifestSha256 === gallery.manifestSha256
    && sha(material.bytes) === reviewedManifestSha256, 'A manually reviewed manifest SHA256 is required for this gallery.');
  for (const family of Object.keys(FAMILIES)) {
    check(gallery.images[family].length === SCENES.length, 'Reviewed gallery changed.');
    for (const [index, image] of gallery.images[family].entries()) {
      check(stable(descriptor(image)) === stable(material.descriptors[family][index]) && Buffer.isBuffer(image.data)
        && sha(image.data) === image.sha256 && createHash('md5').update(image.data).digest('hex') === image.md5, 'Screenshot bytes no longer match the reviewed gallery.');
    }
  }
}

/** Lexical allowlist; discovered resource IDs and parents are checked before use. */
export function assertRequest(method, path, parameters = {}, body) {
  check(typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') && !/[?#]/.test(path), 'Gallery API route is forbidden.');
  if (method === 'GET' && path === '/v1/apps') {
    check(parameters['filter[bundleId]'] === BUNDLE, 'Another application is forbidden.'); return;
  }
  if (method === 'POST' && path === '/v1/appScreenshotSets') {
    check(body?.data?.type === 'appScreenshotSets' && Object.values(FAMILIES).includes(body.data.attributes?.screenshotDisplayType)
      && body.data.relationships?.appStoreVersionLocalization?.data?.type === 'appStoreVersionLocalizations', 'Screenshot set reservation is invalid.'); return;
  }
  if (method === 'POST' && path === '/v1/appScreenshots') {
    check(body?.data?.type === 'appScreenshots' && /^bhu-(?:iphone|ipad)-0[1-5]-(?:list|entry|accounts|stats|settings)\.png$/.test(body.data.attributes?.fileName ?? '')
      && Number.isSafeInteger(body.data.attributes?.fileSize) && body.data.attributes.fileSize > 0
      && body.data.relationships?.appScreenshotSet?.data?.type === 'appScreenshotSets', 'Screenshot reservation is invalid.'); return;
  }
  const segments = path.slice(1).split('/');
  check([3, 4, 5].includes(segments.length) && segments[0] === 'v1', 'Gallery API route is forbidden.');
  let id; try { id = decodeURIComponent(segments[2]); } catch (_) { throw new GalleryError('Gallery API route is forbidden.'); }
  check(rid(id) === segments[2], 'Gallery API route is forbidden.');
  const resource = segments[1], tail = segments.slice(3).join('/');
  if (method === 'GET') {
    const allowed = { apps: ['appStoreVersions'], appStoreVersions: ['appStoreVersionLocalizations'],
      appStoreVersionLocalizations: ['appScreenshotSets'], appScreenshotSets: ['appScreenshots', 'relationships/appScreenshots'], appScreenshots: [''] };
    check(allowed[resource]?.includes(tail), 'Gallery API route is forbidden.');
    if (resource === 'apps') check(id === APP_ID && parameters['filter[versionString]'] === VERSION
      && parameters['filter[platform]'] === 'IOS', `Only the BHU ${VERSION} iOS draft is allowed.`);
    return;
  }
  check(method === 'PATCH', 'Gallery API route is forbidden.');
  if (resource === 'appScreenshots' && !tail) {
    check(body?.data?.type === 'appScreenshots' && body.data.id === id
      && exactKeys(body.data.attributes, ['uploaded', 'sourceFileChecksum']) && body.data.attributes.uploaded === true
      && /^[a-f0-9]{32}$/.test(body.data.attributes.sourceFileChecksum), 'Screenshot upload commit is invalid.'); return;
  }
  check(resource === 'appScreenshotSets' && tail === 'relationships/appScreenshots' && Array.isArray(body?.data)
    && body.data.length === SCENES.length && new Set(body.data.map(x => x?.id)).size === SCENES.length
    && body.data.every(x => x?.type === 'appScreenshots' && typeof x.id === 'string'), 'Only a five-screenshot gallery order update is allowed.');
  for (const item of body.data) rid(item.id);
}
async function readJSON(response) {
  const reader = response.body?.getReader(); check(reader, 'Apple response is invalid.');
  const chunks = []; let total = 0;
  try {
    while (true) { const part = await reader.read(); if (part.done) break; total += part.value.byteLength; check(total <= 1024 * 1024, 'Apple response is too large.'); chunks.push(Buffer.from(part.value)); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (_) { throw new GalleryError('Apple response could not be verified.'); }
  finally { reader.releaseLock(); }
}

export function createClient(session, { fetchImpl = globalThis.fetch, now = () => Math.floor(Date.now() / 1000), clock = () => Date.now(), maxGets = 150 } = {}) {
  validateSession(session, now());
  check(Number.isSafeInteger(maxGets) && maxGets > 0 && maxGets <= 150, 'Invalid gallery read budget.');
  const deadline = Math.min(clock() + 240000, (session.expiresAt - 10) * 1000), capabilities = new WeakMap();
  let gets = 0, count = 0, versionId = null, localizationId = null;
  const scopedSets = new Map(), scopedShots = new Map();
  // Resource capabilities are learned only through the fixed target's verified
  // parent chain. A syntactically valid foreign ID never authorizes a write.
  function assertScope(method, path, body) {
    const pieces = path.slice(1).split('/'), resource = pieces[1], id = pieces[2] ? decodeURIComponent(pieces[2]) : null;
    if (method === 'POST') {
      if (resource === 'appScreenshotSets') check(body.data.relationships.appStoreVersionLocalization.data.id === localizationId && localizationId, `Screenshot set is outside the verified BHU ${VERSION} localization.`);
      else check(scopedSets.has(body.data.relationships.appScreenshotSet.data.id), `Screenshot reservation is outside a verified BHU ${VERSION} set.`);
      return;
    }
    if (resource === 'appStoreVersions') check(id === versionId && versionId, `Version resource is outside the verified BHU ${VERSION} draft.`);
    if (resource === 'appStoreVersionLocalizations') check(id === localizationId && localizationId, `Localization resource is outside the verified BHU ${VERSION} draft.`);
    if (resource === 'appScreenshotSets') {
      check(scopedSets.has(id), `Screenshot set is outside the verified BHU ${VERSION} draft.`);
      if (method === 'PATCH') check(body.data.every(x => scopedShots.get(x.id)?.verified && scopedShots.get(x.id).setId === id), 'Gallery order contains an unverified or foreign screenshot.');
    }
    if (resource === 'appScreenshots') check(scopedShots.has(id) && scopedSets.has(scopedShots.get(id).setId)
      && (method !== 'PATCH' || scopedShots.get(id).verified), `Screenshot is outside the verified BHU ${VERSION} draft.`);
  }
  function learnScope(method, path, body, json) {
    // Invalid responses are returned to the caller for safe ID recording and
    // strict validation, but must not grant a capability for a subsequent write.
    try {
      const pieces = path.slice(1).split('/'), resource = pieces[1], id = pieces[2] ? decodeURIComponent(pieces[2]) : null;
      if (method === 'GET' && resource === 'apps' && pieces[3] === 'appStoreVersions') {
        versionId = null; localizationId = null; scopedSets.clear(); scopedShots.clear();
        const values = collection(json, 'appStoreVersions'); check(values.length === 1, 'Expected one target version.');
        const value = values[0]; owner(value, 'app', 'apps', APP_ID);
        const states = [value.attributes?.appVersionState, value.attributes?.appStoreState].filter(x => x != null);
        check(value.attributes?.versionString === VERSION && value.attributes?.platform === 'IOS' && states.length
          && states.every(x => x === 'PREPARE_FOR_SUBMISSION'), 'Expected editable target version.');
        if (versionId !== value.id) { localizationId = null; scopedSets.clear(); scopedShots.clear(); }
        versionId = value.id;
      } else if (method === 'GET' && resource === 'appStoreVersions') {
        localizationId = null; scopedSets.clear(); scopedShots.clear();
        const values = collection(json, 'appStoreVersionLocalizations', 50).filter(x => x.attributes?.locale === LOCALE);
        check(values.length === 1, 'Expected one target localization.'); owner(values[0], 'appStoreVersion', 'appStoreVersions', versionId);
        if (localizationId !== values[0].id) { scopedSets.clear(); scopedShots.clear(); }
        localizationId = values[0].id;
      } else if (method === 'GET' && resource === 'appStoreVersionLocalizations') {
        scopedSets.clear();
        const values = collection(json, 'appScreenshotSets');
        for (const value of values) owner(value, 'appStoreVersionLocalization', 'appStoreVersionLocalizations', localizationId);
        for (const value of values) if (Object.values(FAMILIES).includes(value.attributes?.screenshotDisplayType)) scopedSets.set(value.id, value.attributes.screenshotDisplayType);
      } else if (method === 'GET' && resource === 'appScreenshotSets' && pieces[3] === 'appScreenshots') {
        for (const [shotId, scope] of scopedShots) if (scope.setId === id) scopedShots.delete(shotId);
        const values = collection(json, 'appScreenshots', 10);
        for (const value of values) owner(value, 'appScreenshotSet', 'appScreenshotSets', id);
        for (const value of values) scopedShots.set(value.id, { setId: id, verified: true });
      } else if (method === 'POST' && resource === 'appScreenshotSets') {
        const value = single(json, 'appScreenshotSets');
        check(value.attributes?.screenshotDisplayType === body.data.attributes.screenshotDisplayType, 'Wrong reserved display.');
        owner(value, 'appStoreVersionLocalization', 'appStoreVersionLocalizations', localizationId);
        scopedSets.set(value.id, value.attributes.screenshotDisplayType);
      } else if (method === 'POST' && resource === 'appScreenshots') {
        const value = single(json, 'appScreenshots'), setId = body.data.relationships.appScreenshotSet.data.id;
        check(value.attributes?.fileName === body.data.attributes.fileName && value.attributes?.fileSize === body.data.attributes.fileSize, 'Wrong reserved file.');
        const parent = relation(value, 'appScreenshotSet');
        if (parent !== undefined) owner(value, 'appScreenshotSet', 'appScreenshotSets', setId);
        scopedShots.set(value.id, { setId, verified: parent !== undefined });
      } else if (method === 'GET' && resource === 'appScreenshots') {
        const scope = scopedShots.get(id); scopedShots.set(id, { ...scope, verified: false });
        const value = single(json, 'appScreenshots');
        check(value.id === id, 'Wrong screenshot.'); owner(value, 'appScreenshotSet', 'appScreenshotSets', scope.setId);
        scopedShots.set(id, { ...scope, verified: true });
      }
    } catch (_) { /* Caller performs definitive response validation. */ }
  }
  const remaining = method => {
    validateSession(session, now());
    check(clock() < deadline && ++count <= 250 && (method !== 'GET' || ++gets <= maxGets), 'Gallery request budget expired.');
    return Math.min(20000, Math.max(1, deadline - clock()));
  };
  return {
    validateOperations(operations, image) {
      let checked;
      try { checked = validateUploadOperations(operations, image, session.token); } catch (_) { throw new GalleryError('Apple upload operations failed validation.'); }
      for (const operation of checked) capabilities.set(operation, image.sha256);
      return checked;
    },
    async request(method, path, parameters = {}, body) {
      assertRequest(method, path, parameters, body); assertScope(method, path, body); const timeout = remaining(method), url = new URL(path, ORIGIN);
      url.search = new URLSearchParams(parameters).toString(); let response;
      try { response = await fetchImpl(url.href, { method, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { Authorization: `Bearer ${session.token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) }); }
      catch (_) { throw new GalleryError('Gallery API request has no definitive result.', { outcome: method === 'GET' ? 'read_failed' : 'unknown' }); }
      if (!response.ok) {
        try { await response.body?.cancel(); } catch (_) {}
        throw new GalleryError('Gallery API request was rejected.', { outcome: 'rejected', httpStatus: response.status });
      }
      try { const json = response.status === 204 ? null : await readJSON(response); learnScope(method, path, body, json); return json; }
      catch (_) { throw new GalleryError('Gallery API response could not be verified.', { outcome: method === 'GET' ? 'read_failed' : 'unknown' }); }
    },
    async upload(operation, image) {
      check(capabilities.get(operation) === image.sha256 && sha(image.data) === image.sha256, 'Upload operation was not authorized for these screenshot bytes.');
      capabilities.delete(operation); const timeout = remaining('PUT'); let response;
      try { response = await fetchImpl(operation.url, { method: 'PUT', redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: operation.headers, body: image.data.subarray(operation.offset, operation.offset + operation.length) }); }
      catch (_) { throw new GalleryError('Screenshot bytes upload has no definitive result.', { outcome: 'unknown' }); }
      if (!response.ok) {
        try { await response.body?.cancel(); } catch (_) {}
        throw new GalleryError('Screenshot bytes upload was rejected.', { outcome: 'rejected', httpStatus: response.status });
      }
      try { await response.body?.cancel(); } catch (_) {}
    },
  };
}

async function readOrder(request, setId) {
  return collection(await request('GET', `/v1/appScreenshotSets/${rid(setId)}/relationships/appScreenshots`, { limit: '10' }), 'appScreenshots', 10).map(x => x.id);
}
async function readScreenshots(request, setId) {
  const shots = collection(await request('GET', `/v1/appScreenshotSets/${rid(setId)}/appScreenshots`,
    { 'fields[appScreenshots]': FIELDS, include: 'appScreenshotSet', limit: '10' }), 'appScreenshots', 10);
  for (const shot of shots) owner(shot, 'appScreenshotSet', 'appScreenshotSets', setId);
  return shots;
}
async function readSets(request, localizationId) {
  const sets = collection(await request('GET', `/v1/appStoreVersionLocalizations/${rid(localizationId)}/appScreenshotSets`,
    { 'fields[appScreenshotSets]': 'screenshotDisplayType,appStoreVersionLocalization', include: 'appStoreVersionLocalization', limit: '200' }), 'appScreenshotSets');
  for (const set of sets) owner(set, 'appStoreVersionLocalization', 'appStoreVersionLocalizations', localizationId);
  return sets;
}
async function discover(request) {
  const apps = collection(await request('GET', '/v1/apps', { 'filter[bundleId]': BUNDLE, 'fields[apps]': 'bundleId,primaryLocale', limit: '2' }), 'apps', 2);
  check(apps.length === 1 && apps[0].id === APP_ID && apps[0].attributes?.bundleId === BUNDLE && apps[0].attributes?.primaryLocale === LOCALE, 'Expected Turkish BHU application was not found.');
  const versions = collection(await request('GET', `/v1/apps/${APP_ID}/appStoreVersions`, { 'filter[versionString]': VERSION, 'filter[platform]': 'IOS',
    'fields[appStoreVersions]': 'versionString,platform,appStoreState,appVersionState,app', include: 'app', limit: '200' }), 'appStoreVersions');
  check(versions.length === 1 && versions[0].attributes?.versionString === VERSION && versions[0].attributes?.platform === 'IOS', `Expected BHU ${VERSION} iOS draft was not found.`);
  const version = versions[0]; owner(version, 'app', 'apps', APP_ID);
  const states = [version.attributes.appVersionState, version.attributes.appStoreState].filter(x => x != null);
  check(states.length && states.every(x => x === 'PREPARE_FOR_SUBMISSION'), `Screenshot changes require the editable ${VERSION} draft.`);
  const locales = collection(await request('GET', `/v1/appStoreVersions/${rid(version.id)}/appStoreVersionLocalizations`,
    { 'fields[appStoreVersionLocalizations]': 'locale,appStoreVersion', include: 'appStoreVersion', limit: '50' }), 'appStoreVersionLocalizations', 50);
  const matchingLocales = locales.filter(x => x.attributes?.locale === LOCALE);
  check(matchingLocales.length === 1, 'Expected Turkish version localization was not found.');
  const localization = matchingLocales[0]; owner(localization, 'appStoreVersion', 'appStoreVersions', version.id);
  const sets = await readSets(request, localization.id), selected = [];
  for (const [family, displayType] of Object.entries(FAMILIES)) {
    const matches = sets.filter(x => x.attributes?.screenshotDisplayType === displayType);
    check(matches.length <= 1, 'Multiple screenshot sets have the same target display type.');
    const set = matches[0] ?? null, shots = set ? await readScreenshots(request, set.id) : [], order = set ? await readOrder(request, set.id) : [];
    check(stable([...order].sort()) === stable(shots.map(x => x.id).sort()), 'Screenshot collection and relationship order disagree.');
    selected.push({ family, displayType, setId: set?.id ?? null, order,
      screenshots: shots.map(x => ({ id: x.id, fileName: x.attributes?.fileName ?? null, fileSize: x.attributes?.fileSize ?? null,
        md5: x.attributes?.sourceFileChecksum?.toLowerCase() ?? null, state: stateOf(x) })).sort((a, b) => a.id.localeCompare(b.id)) });
  }
  return { appId: APP_ID, bundleId: BUNDLE, version: VERSION, versionId: version.id, locale: LOCALE, localizationId: localization.id,
    state: 'PREPARE_FOR_SUBMISSION', sets: selected,
    preservedOtherSets: sets.filter(x => !Object.values(FAMILIES).includes(x.attributes?.screenshotDisplayType))
      .map(x => ({ id: x.id, displayType: x.attributes?.screenshotDisplayType ?? null })).sort((a, b) => a.id.localeCompare(b.id)) };
}

export async function compilePlan({ request, gallery, reviewedManifestSha256 }) {
  validateGallery(gallery, reviewedManifestSha256);
  const baseline = await discover(request), actions = [];
  for (const [family, displayType] of Object.entries(FAMILIES)) {
    const set = baseline.sets.find(x => x.family === family), used = new Set();
    const scenes = gallery.images[family].map(image => {
      const existing = set.screenshots.filter(x => x.fileSize === image.fileSize && x.md5 === image.md5);
      check(existing.length <= 1, 'Duplicate existing screenshots must be inspected manually.');
      if (existing.length) {
        check(existing[0].state === 'COMPLETE', 'Existing screenshot processing must finish before making a new plan.');
        used.add(existing[0].id);
      }
      return { scene: image.scene, action: existing.length ? 'reuse' : 'upload', existingScreenshotId: existing[0]?.id ?? null };
    });
    check(used.size === set.screenshots.length, 'Unrecognized existing screenshots are preserved; inspect the target set before continuing.');
    actions.push({ family, displayType, setId: set.setId, scenes });
  }
  const material = { schemaVersion: 1, appId: APP_ID, bundleId: BUNDLE, version: VERSION, locale: LOCALE,
    reviewedManifestSha256, sceneOrder: SCENES, baseline,
    images: Object.fromEntries(Object.keys(FAMILIES).map(f => [f, gallery.images[f].map(descriptor)])), actions };
  return { ...material, planHash: hash(material) };
}
function safeReceipt(plan) {
  return { schemaVersion: 1, appId: APP_ID, version: VERSION, locale: LOCALE, reviewedManifestSha256: plan.reviewedManifestSha256,
    versionId: plan.baseline.versionId, localizationId: plan.baseline.localizationId,
    planHash: plan.planHash, completed: false,
    families: plan.actions.map(a => ({ family: a.family, displayType: a.displayType, setId: a.setId, setCreated: false,
      orderState: 'NOT_STARTED', desiredOrder: [], scenes: a.scenes.map((s, index) => ({ scene: s.scene,
        fileName: plan.images[a.family][index].fileName, sha256: plan.images[a.family][index].sha256, md5: plan.images[a.family][index].md5,
        fileSize: plan.images[a.family][index].fileSize, screenshotId: s.existingScreenshotId, screenshotCreated: false,
        reservationOperationCount: null, reservationOperationSource: null,
        state: s.action === 'reuse' ? 'COMPLETE' : 'NOT_STARTED' })) })),
    doesNotVerify: ['App Review submission or approval', 'Search ranking', 'StoreKit purchases', 'Public storefront propagation'] };
}
function samePlan(plan, fresh) {
  const { planHash, ...material } = plan ?? {};
  return planHash === hash(material) && stable(plan) === stable(fresh);
}
function processed(resource, image, setId, { reservation = false, reused = false, waitForIdentity = false } = {}) {
  owner(resource, 'appScreenshotSet', 'appScreenshotSets', setId);
  const attr = resource.attributes ?? {}, state = stateOf(resource);
  check(attr.fileSize === image.fileSize, 'Apple screenshot size differs from the reviewed file.');
  if (reservation) check(attr.fileName === image.fileName && state === 'AWAITING_UPLOAD', 'Screenshot reservation differs from the exact planned file.');
  if (attr.sourceFileChecksum != null) check(typeof attr.sourceFileChecksum === 'string'
    && attr.sourceFileChecksum.toLowerCase() === image.md5, 'Apple screenshot checksum differs from the reviewed file.');
  // SOURCE normalization was observed only for IAP review assets, never for app
  // screenshots. Do not silently accept it for newly reserved screenshots.
  if (!reused && attr.fileName != null) check(attr.fileName === image.fileName, 'Apple screenshot name differs from the reserved file.');
  check(['AWAITING_UPLOAD', 'UPLOAD_COMPLETE', 'COMPLETE', 'FAILED'].includes(state), 'Apple screenshot processing state is unrecognized.');
  check(state !== 'FAILED', 'Apple reported failed screenshot processing.');
  // Apple can publish COMPLETE before its checksum or filename becomes visible.
  // Only the upload poll may wait for these absent fields; every final check
  // still requires the full identity and every explicit mismatch above fails.
  if (state === 'COMPLETE' && waitForIdentity && (attr.sourceFileChecksum == null || (!reused && attr.fileName == null))) return 'VERIFYING_IDENTITY';
  if (state === 'COMPLETE') check(typeof attr.sourceFileChecksum === 'string' && attr.sourceFileChecksum.toLowerCase() === image.md5
    && (reused || attr.fileName === image.fileName), 'Completed Apple screenshot identity could not be verified.');
  return state;
}
async function readShot(request, id, { uploadOperations = false } = {}) {
  const shot = single(await request('GET', `/v1/appScreenshots/${rid(id)}`,
    { 'fields[appScreenshots]': FIELDS + (uploadOperations ? ',uploadOperations' : ''), include: 'appScreenshotSet' }), 'appScreenshots');
  check(shot.id === id, 'Apple returned another screenshot.'); return shot;
}

export async function applyPlan({ client, plan, gallery, reviewedManifestSha256, wait = ms => new Promise(r => setTimeout(r, ms)),
  pollAttempts = 10, persistReceipt }) {
  check(typeof persistReceipt === 'function', 'An explicitly reserved durable receipt sink is required before applying a gallery.');
  check(Number.isSafeInteger(pollAttempts) && pollAttempts > 0 && pollAttempts <= 10, 'Invalid gallery polling budget.');
  const fresh = await compilePlan({ request: client.request, gallery, reviewedManifestSha256 });
  check(samePlan(plan, fresh), 'Gallery plan is stale or was changed.');
  const receipt = safeReceipt(fresh), save = () => persistReceipt(structuredClone(receipt));
  save();
  try {
    for (const action of fresh.actions) {
      const family = receipt.families.find(x => x.family === action.family);
      if (!family.setId) {
        family.orderState = 'CREATING_SET'; save();
        const created = single(await client.request('POST', '/v1/appScreenshotSets', {}, { data: { type: 'appScreenshotSets',
          attributes: { screenshotDisplayType: action.displayType }, relationships: {
            appStoreVersionLocalization: { data: { type: 'appStoreVersionLocalizations', id: fresh.baseline.localizationId } } } } }), 'appScreenshotSets');
        family.setId = created.id; family.setCreated = true; family.orderState = 'SET_RESERVED'; save();
        check(created.attributes?.screenshotDisplayType === action.displayType, 'Created screenshot display type differs from the plan.');
        const parent = relation(created, 'appStoreVersionLocalization');
        if (parent !== undefined) owner(created, 'appStoreVersionLocalization', 'appStoreVersionLocalizations', fresh.baseline.localizationId);
        else {
          const reread = (await readSets(client.request, fresh.baseline.localizationId)).filter(x => x.id === created.id);
          check(reread.length === 1 && reread[0].attributes?.screenshotDisplayType === action.displayType, 'Created screenshot set could not be verified in its planned localization.');
        }
      }
      for (const [index, scene] of action.scenes.entries()) {
        const item = family.scenes[index], image = gallery.images[action.family][index];
        if (scene.action === 'reuse') continue;
        item.state = 'RESERVING_SCREENSHOT'; save();
        let shot = single(await client.request('POST', '/v1/appScreenshots', {}, { data: { type: 'appScreenshots',
          attributes: { fileName: image.fileName, fileSize: image.fileSize }, relationships: {
            appScreenshotSet: { data: { type: 'appScreenshotSets', id: family.setId } } } } }), 'appScreenshots');
        // The reservation response owns its upload instructions. A later parent
        // verification GET may return an empty array, so keep the POST operations.
        let reservationOperations = shot.attributes?.uploadOperations;
        const needsOperations = reservationOperations == null || (Array.isArray(reservationOperations) && reservationOperations.length === 0);
        item.screenshotId = shot.id; item.screenshotCreated = true; item.state = stateOf(shot);
        item.reservationOperationSource = 'POST';
        item.reservationOperationCount = Array.isArray(reservationOperations) ? reservationOperations.length : null; save();
        // Sparse linkage still requires a strict parent and file identity check
        // before any upload capability is validated or used.
        if (relation(shot, 'appScreenshotSet') === undefined || needsOperations) {
          if (relation(shot, 'appScreenshotSet') !== undefined) processed(shot, image, family.setId, { reservation: true });
          shot = await readShot(client.request, shot.id, { uploadOperations: true });
          processed(shot, image, family.setId, { reservation: true });
          if (needsOperations) {
            reservationOperations = shot.attributes?.uploadOperations;
            item.reservationOperationSource = 'GET';
            item.reservationOperationCount = Array.isArray(reservationOperations) ? reservationOperations.length : null; save();
          }
        }
        processed(shot, image, family.setId, { reservation: true });
        check(typeof client.validateOperations === 'function' && typeof client.upload === 'function', 'Validated upload capability is unavailable.');
        const operations = client.validateOperations(reservationOperations, image);
        item.state = 'UPLOADING'; save();
        for (const operation of operations) await client.upload(operation, image);
        item.state = 'COMMITTING'; save();
        const committed = single(await client.request('PATCH', `/v1/appScreenshots/${rid(shot.id)}`, {}, { data: {
          type: 'appScreenshots', id: shot.id, attributes: { uploaded: true, sourceFileChecksum: image.md5 } } }), 'appScreenshots');
        check(committed.id === shot.id, 'Upload commit returned another screenshot.');
        // Commit bodies can be sparse. Verify supplied identity fields, and always
        // read back after upload even when the commit itself reports COMPLETE.
        if (relation(committed, 'appScreenshotSet') !== undefined) owner(committed, 'appScreenshotSet', 'appScreenshotSets', family.setId);
        if (committed.attributes?.fileSize != null) check(committed.attributes.fileSize === image.fileSize, 'Upload commit returned a different file size.');
        if (committed.attributes?.fileName != null) check(committed.attributes.fileName === image.fileName, 'Upload commit returned a different file name.');
        if (committed.attributes?.sourceFileChecksum != null) check(typeof committed.attributes.sourceFileChecksum === 'string'
          && committed.attributes.sourceFileChecksum.toLowerCase() === image.md5, 'Upload commit returned a different checksum.');
        item.state = stateOf(committed); save();
        for (let attempt = 0; attempt < pollAttempts; attempt++) {
          check(item.state !== 'FAILED', 'Apple reported failed screenshot processing.');
          if (attempt > 0) await wait(2000);
          const checked = await readShot(client.request, shot.id);
          item.state = processed(checked, image, family.setId, { waitForIdentity: true }); save();
          if (item.state === 'COMPLETE') break;
        }
        check(item.state === 'COMPLETE', 'Screenshot processing is incomplete; inspect the receipt resource IDs before retrying.');
      }
      family.desiredOrder = family.scenes.map(x => x.screenshotId); save();
    }
    // Verify every existing and new file again before changing either order.
    for (const family of receipt.families) {
      for (const [index, item] of family.scenes.entries()) {
        const checked = await readShot(client.request, item.screenshotId);
        check(processed(checked, gallery.images[family.family][index], family.setId,
          { reused: !item.screenshotCreated }) === 'COMPLETE', 'Every screenshot must be COMPLETE before ordering.');
      }
      const shots = await readScreenshots(client.request, family.setId);
      check(stable(shots.map(x => x.id).sort()) === stable([...family.desiredOrder].sort()), 'Screenshot membership changed before ordering; no order update was made.');
      for (const [index, item] of family.scenes.entries()) check(processed(shots.find(x => x.id === item.screenshotId),
        gallery.images[family.family][index], family.setId, { reused: !item.screenshotCreated }) === 'COMPLETE', 'Screenshot changed before ordering.');
    }
    for (const family of receipt.families) {
      family.orderState = 'UPDATING_ORDER'; save();
      await client.request('PATCH', `/v1/appScreenshotSets/${rid(family.setId)}/relationships/appScreenshots`, {}, {
        data: family.desiredOrder.map(id => ({ type: 'appScreenshots', id })) });
      family.orderState = 'VERIFYING_ORDER'; save();
      check(stable(await readOrder(client.request, family.setId)) === stable(family.desiredOrder), 'Apple screenshot order readback differs from the exact planned order.');
      const shots = await readScreenshots(client.request, family.setId);
      check(shots.length === SCENES.length && stable(shots.map(x => x.id).sort()) === stable([...family.desiredOrder].sort()), 'Ordered screenshot membership could not be verified.');
      for (const [index, item] of family.scenes.entries()) {
        const checked = shots.find(x => x.id === item.screenshotId);
        check(processed(checked, gallery.images[family.family][index], family.setId,
          { reused: !item.screenshotCreated }) === 'COMPLETE', 'Ordered screenshot is not COMPLETE.');
      }
      family.orderState = 'VERIFIED'; save();
    }
    receipt.completed = true; save(); return receipt;
  } catch (error) {
    receipt.failure = { message: error instanceof GalleryError ? error.message : 'Gallery preparation stopped.',
      outcome: error.outcome ?? 'stopped', ...(Number.isInteger(error.httpStatus) ? { httpStatus: error.httpStatus } : {}),
      inspectCreatedResourcesBeforeRetry: true, automaticPostRetryAllowed: false };
    try { save(); } catch (_) {}
    throw new GalleryError(receipt.failure.message, { receipt });
  }
}

function parse(argv) {
  const mode = argv[0]; check(['--plan', '--apply'].includes(mode), 'Use --plan or --apply.');
  const allowed = ['--session', '--manifest', '--reviewed-manifest-sha256', '--output', ...(mode === '--apply' ? ['--plan'] : [])], args = {};
  check(argv.length === allowed.length * 2 + 1, 'Invalid gallery arguments.');
  for (let i = 1; i < argv.length; i += 2) {
    check(allowed.includes(argv[i]) && !Object.hasOwn(args, argv[i]) && argv[i + 1] && !argv[i + 1].startsWith('--'), 'Invalid gallery argument.');
    args[argv[i]] = argv[i + 1];
  }
  return { mode, args };
}
function readPrivateJSON(path) {
  try { return JSON.parse(readWorkspaceFile(path, { privateOnly: true }).toString('utf8')); }
  catch (error) { if (error instanceof GalleryError) throw error; throw new GalleryError('Private JSON could not be read.'); }
}
export function reserveReceipt(path) {
  const absolute = workspacePath(path, { outsidePrivate: true }); mkdirSync(dirname(absolute), { recursive: true });
  let fd;
  try {
    fd = openSync(absolute, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | FS.O_NOFOLLOW, 0o600); fchmodSync(fd, 0o600);
    return { write(value) { const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
      let offset = 0; while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset, offset);
      ftruncateSync(fd, bytes.length); fsyncSync(fd); },
      close() { if (fd !== undefined) { closeSync(fd); fd = undefined; } } };
  } catch (_) { if (fd !== undefined) closeSync(fd); throw new GalleryError('A new private-permission safe receipt file is required before mutations.'); }
}
function writePrivatePlan(path, plan) {
  const absolute = workspacePath(path, { privateOnly: true }); mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  let fd;
  try { fd = openSync(absolute, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | FS.O_NOFOLLOW, 0o600); fchmodSync(fd, 0o600); writeFileSync(fd, JSON.stringify(plan, null, 2) + '\n'); fsyncSync(fd); }
  catch (_) { throw new GalleryError('A new private gallery plan file is required.'); }
  finally { if (fd !== undefined) closeSync(fd); }
}
async function main(argv) {
  const { mode, args } = parse(argv), reviewedManifestSha256 = args['--reviewed-manifest-sha256'];
  const gallery = readGalleryManifest(args['--manifest'], reviewedManifestSha256), session = readPrivateJSON(args['--session']);
  const client = createClient(session, { maxGets: mode === '--plan' ? 100 : 150 });
  if (mode === '--plan') {
    const plan = await compilePlan({ request: client.request, gallery, reviewedManifestSha256 }); writePrivatePlan(args['--output'], plan);
    console.log(JSON.stringify({ planned: true, appId: APP_ID, version: VERSION, locale: LOCALE, reviewedManifestSha256,
      planHash: plan.planHash, actions: plan.actions })); return;
  }
  const plan = readPrivateJSON(args['--plan']), receipt = reserveReceipt(args['--output']);
  try {
    receipt.write({ schemaVersion: 1, appId: APP_ID, version: VERSION, completed: false, state: 'PREFLIGHT' });
    const result = await applyPlan({ client, plan, gallery, reviewedManifestSha256, persistReceipt: value => receipt.write(value) });
    console.log(JSON.stringify(result));
  } catch (error) {
    if (!error.receipt) receipt.write({ schemaVersion: 1, appId: APP_ID, version: VERSION, completed: false,
      failure: { message: error instanceof GalleryError ? error.message : 'Gallery preparation stopped before mutations.', outcome: 'stopped' } });
    else console.log(JSON.stringify(error.receipt));
    throw error;
  } finally { receipt.close(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof GalleryError ? error.message : 'Gallery preparation failed without publishing private data.'); process.exitCode = 1;
});
