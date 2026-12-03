import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { APP_ID, BUNDLE, VERSION, SCENES, GalleryError, inspectGalleryManifest, createClient, assertRequest,
  compilePlan, applyPlan, reserveReceipt } from '../scripts/ios-app-store-gallery.mjs';

// Synthetic fixtures, fake five-minute JWTs and a local mock only. No credentials,
// actual screenshots, .ios-signing files or network access are used by these tests.
const ROOT = resolve(import.meta.dirname, '..'), sha = bytes => createHash('sha256').update(bytes).digest('hex');
const md5 = bytes => createHash('md5').update(bytes).digest('hex');
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function chunk(name, bytes = Buffer.alloc(0)) {
  const value = Buffer.concat([Buffer.from(name), bytes]); let crc = 0xffffffff;
  for (const b of value) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
  const head = Buffer.alloc(4), tail = Buffer.alloc(4);
  head.writeUInt32BE(bytes.length); tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([head, value, tail]);
}
function png(width, height, color = 0, colorType = 2) {
  const head = Buffer.alloc(13); head.writeUInt32BE(width); head.writeUInt32BE(height, 4); head[8] = 8; head[9] = colorType;
  const stride = width * (colorType === 6 ? 4 : 3) + 1, pixels = Buffer.alloc(stride * height, color);
  for (let row = 0; row < height; row++) pixels[row * stride] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(pixels)), chunk('IEND')]);
}
const fixtureFiles = new Map(), manifest = { schemaVersion: 1, appId: APP_ID, bundleId: BUNDLE, version: VERSION, locale: 'tr', families: {} };
for (const [family, [width, height]] of Object.entries({ iPhone: [1179, 2556], iPad: [2064, 2752] })) {
  manifest.families[family] = SCENES.map((scene, index) => {
    const bytes = png(width, height, index + 1), path = resolve(ROOT, 'test-artifacts', 'synthetic-gallery', `${family}-${scene}.png`);
    fixtureFiles.set(path, bytes);
    return { scene, path, sha256: sha(bytes), md5: md5(bytes), fileSize: bytes.length, width, height };
  });
}
const manifestBytes = Buffer.from(JSON.stringify(manifest)), reviewedManifestSha256 = sha(manifestBytes);
const gallery = () => inspectGalleryManifest(manifestBytes, reviewedManifestSha256, path => fixtureFiles.get(path));
function inspectChanged(change, read = path => fixtureFiles.get(path)) {
  const changed = structuredClone(manifest); change(changed); const bytes = Buffer.from(JSON.stringify(changed));
  return inspectGalleryManifest(bytes, sha(bytes), read);
}
const epoch = () => Math.floor(Date.now() / 1000);
function session(now = epoch()) {
  const encode = x => Buffer.from(JSON.stringify(x)).toString('base64url');
  return { appId: APP_ID, expiresAt: now + 300,
    token: `${encode({ alg: 'ES256' })}.${encode({ aud: 'appstoreconnect-v1', iat: now, exp: now + 300 })}.synthetic-signature` };
}
const rel = (type, id) => ({ data: { type, id } });
const operation = (offset, length) => ({ method: 'PUT', offset, length,
  url: 'https://store-030.blobstore.apple.com/fake?signature=synthetic-private-upload-url',
  requestHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Content-Length', value: String(length) }] });
function existingSet(family, file) {
  return { type: 'appScreenshotSets', id: `inherited-${family}`, attributes: { screenshotDisplayType: file.displayType },
    relationships: { appStoreVersionLocalization: rel('appStoreVersionLocalizations', 'locale-tr') } };
}
function existingShot(id, setId, file, changes = {}) {
  return { type: 'appScreenshots', id, attributes: { fileName: `bhu-${file.family.toLowerCase()}-hesaplar.png`, fileSize: file.fileSize,
    sourceFileChecksum: file.md5, assetDeliveryState: { state: 'COMPLETE' }, ...changes }, relationships: { appScreenshotSet: rel('appScreenshotSets', setId) } };
}
function mockApple(options = {}) {
  const lease = session(), calls = [], sets = new Map(), shots = new Map(), orders = new Map(), reads = new Map();
  let nextSet = 0, nextShot = 0, putCount = 0, postCount = 0, orderCount = 0;
  for (const set of options.sets ?? []) { sets.set(set.id, structuredClone(set)); orders.set(set.id, []); }
  for (const shot of options.shots ?? []) { shots.set(shot.id, structuredClone(shot)); orders.get(shot.relationships.appScreenshotSet.data.id).push(shot.id); }
  const json = data => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const fetchImpl = async (input, init) => {
    const url = new URL(input), payload = init.body && !Buffer.isBuffer(init.body) ? JSON.parse(init.body).data : null;
    calls.push({ path: url.pathname, method: init.method, body: payload, bytes: Buffer.isBuffer(init.body) ? Buffer.from(init.body) : null });
    assert.equal(init.redirect, 'error'); assert.ok(init.signal);
    if (url.origin !== 'https://api.appstoreconnect.apple.com') {
      assert.equal(init.method, 'PUT'); assert.ok(Buffer.isBuffer(init.body)); putCount++;
      assert.ok(!Object.keys(init.headers).some(x => x.toLowerCase() === 'authorization'));
      assert.ok(!JSON.stringify(init.headers).includes(lease.token));
      if (putCount === options.uploadFailAt) return new Response('synthetic-private-upload-url', { status: 503 });
      return new Response(null, { status: 200 });
    }
    assert.equal(init.headers.Authorization, `Bearer ${lease.token}`);
    const path = url.pathname;
    if (init.method === 'GET' && path === '/v1/apps') {
      assert.equal(url.searchParams.get('filter[bundleId]'), BUNDLE);
      return json([{ type: 'apps', id: options.appId ?? APP_ID, attributes: { bundleId: BUNDLE, primaryLocale: 'tr' } }]);
    }
    if (init.method === 'GET' && path === `/v1/apps/${APP_ID}/appStoreVersions`) {
      assert.equal(url.searchParams.get('filter[versionString]'), '1.0.1'); assert.equal(url.searchParams.get('filter[platform]'), 'IOS');
      return json([{ type: 'appStoreVersions', id: 'version-101', attributes: { versionString: options.version ?? '1.0.1', platform: 'IOS',
        appVersionState: options.draftState ?? 'PREPARE_FOR_SUBMISSION' }, relationships: { app: rel('apps', APP_ID) } }]);
    }
    if (init.method === 'GET' && path === '/v1/appStoreVersions/version-101/appStoreVersionLocalizations') {
      assert.equal(url.searchParams.get('include'), 'appStoreVersion');
      return json([{ type: 'appStoreVersionLocalizations', id: 'locale-tr', attributes: { locale: 'tr' },
        relationships: { appStoreVersion: rel('appStoreVersions', options.foreignLocale ? 'version-1-live' : 'version-101') } }]);
    }
    if (init.method === 'GET' && path === '/v1/appStoreVersionLocalizations/locale-tr/appScreenshotSets') {
      assert.equal(url.searchParams.get('include'), 'appStoreVersionLocalization'); return json([...sets.values()]);
    }
    const relationshipMatch = path.match(/^\/v1\/appScreenshotSets\/([^/]+)\/relationships\/appScreenshots$/);
    if (relationshipMatch) {
      if (init.method === 'GET') {
        const order = [...orders.get(relationshipMatch[1])];
        if (options.badOrderReadback && orderCount) order.reverse();
        return json(order.map(id => ({ type: 'appScreenshots', id })));
      }
      assert.equal(init.method, 'PATCH'); assert.equal(payload.length, 5);
      for (const item of payload) {
        assert.equal(shots.get(item.id).relationships.appScreenshotSet.data.id, relationshipMatch[1]);
        assert.equal(shots.get(item.id).attributes.assetDeliveryState.state, 'COMPLETE');
      }
      orderCount++; orders.set(relationshipMatch[1], payload.map(x => x.id)); return new Response(null, { status: 204 });
    }
    const setMatch = path.match(/^\/v1\/appScreenshotSets\/([^/]+)\/appScreenshots$/);
    if (init.method === 'GET' && setMatch) {
      assert.equal(url.searchParams.get('include'), 'appScreenshotSet');
      return json([...shots.values()].filter(s => s.relationships.appScreenshotSet.data.id === setMatch[1]));
    }
    if (init.method === 'POST' && path === '/v1/appScreenshotSets') {
      const set = { ...payload, id: `created-set-${++nextSet}` }; sets.set(set.id, set); orders.set(set.id, []);
      const result = structuredClone(set); if (options.sparseReservationParents) delete result.relationships;
      return json(result);
    }
    if (init.method === 'POST' && path === '/v1/appScreenshots') {
      postCount++;
      if (options.unknownPostAt === postCount) throw new Error('synthetic-private-upload-url');
      const size = payload.attributes.fileSize, half = Math.floor(size / 2);
      const shot = { ...payload, id: `created-shot-${++nextShot}`, attributes: { ...payload.attributes,
        assetDeliveryState: { state: 'AWAITING_UPLOAD' }, uploadOperations: [operation(half, size - half), operation(0, half)] } };
      shots.set(shot.id, shot); orders.get(shot.relationships.appScreenshotSet.data.id).push(shot.id);
      const result = structuredClone(shot);
      if (options.badReservationName) result.attributes.fileName = 'SOURCE';
      if (options.sparseReservationParents) delete result.relationships;
      if (options.missingPostOperations) delete result.attributes.uploadOperations;
      if (options.emptyPostOperations) result.attributes.uploadOperations = [];
      return json(result);
    }
    const shotMatch = path.match(/^\/v1\/appScreenshots\/([^/]+)$/);
    if (init.method === 'PATCH' && shotMatch) {
      const shot = shots.get(shotMatch[1]); assert.equal(payload.id, shot.id); assert.equal(payload.attributes.uploaded, true);
      shot.attributes.sourceFileChecksum = payload.attributes.sourceFileChecksum;
      shot.attributes.assetDeliveryState = { state: options.commitComplete ? 'COMPLETE' : 'UPLOAD_COMPLETE' };
      return json(options.sparseCommit ? { type: 'appScreenshots', id: shot.id } : shot);
    }
    if (init.method === 'GET' && shotMatch) {
      const shot = shots.get(shotMatch[1]); assert.ok(shot);
      // Before upload, GET is the explicit sparse-reservation parent check.
      if (shot.attributes.assetDeliveryState.state === 'AWAITING_UPLOAD') {
        const result = structuredClone(shot);
        if (options.emptyAwaitingGetOperations) result.attributes.uploadOperations = [];
        Object.assign(result.attributes, options.awaitingGetAttributes);
        if (options.foreignAwaitingGetParent) result.relationships.appScreenshotSet.data.id = 'foreign-set';
        return json(result);
      }
      const count = (reads.get(shot.id) ?? 0) + 1; reads.set(shot.id, count);
      shot.attributes.assetDeliveryState = { state: options.failedPoll ? 'FAILED'
        : options.pending || count <= (options.transientPolls ?? 0) ? 'UPLOAD_COMPLETE' : 'COMPLETE' };
      const result = structuredClone(shot);
      if (result.attributes.assetDeliveryState.state === 'UPLOAD_COMPLETE' && options.omitProcessingIdentity) {
        delete result.attributes.sourceFileChecksum; delete result.attributes.fileName;
      }
      if (result.attributes.assetDeliveryState.state === 'COMPLETE' && count <= (options.completeIdentityPendingReads ?? 0)) {
        for (const field of ['sourceFileChecksum', 'fileName']) {
          if (options.nullCompleteIdentity) result.attributes[field] = null;
          else delete result.attributes[field];
        }
      }
      if (options.changedChecksum) result.attributes.sourceFileChecksum = '0'.repeat(32);
      if (options.canonicalSource && result.attributes.assetDeliveryState.state === 'COMPLETE') result.attributes.fileName = 'SOURCE';
      if (options.changedProcessingSize) result.attributes.fileSize = 1;
      if (options.foreignShotParent) result.relationships.appScreenshotSet.data.id = 'foreign-set';
      return json(result);
    }
    assert.fail(`Unexpected mock request ${init.method} ${path}`);
  };
  return { lease, calls, sets, shots, orders, client: createClient(lease, { fetchImpl }) };
}
const writes = mock => mock.calls.filter(x => x.method !== 'GET');
async function planWith(mock, files = gallery()) {
  return { files, plan: await compilePlan({ request: mock.client.request, gallery: files, reviewedManifestSha256 }) };
}
function inherited(files) {
  const sets = [], shots = [];
  for (const family of ['iPhone', 'iPad']) {
    const image = files.images[family][2], set = existingSet(family, image);
    sets.push(set); shots.push(existingShot(`inherited-shot-${family}`, set.id, image));
  }
  return { sets, shots };
}
const apply = (mock, plan, files, extra = {}) => applyPlan({ client: mock.client, plan, gallery: files,
  reviewedManifestSha256, wait: async () => {}, persistReceipt: () => {}, ...extra });

test('manifest requires raw reviewed SHA, exact target, scene order, native RGB and file identities', () => {
  assert.throws(() => inspectGalleryManifest(manifestBytes, '0'.repeat(64), () => {}), /reviewed manifest/);
  assert.throws(() => inspectChanged(x => { x.version = '1.0'; }), /1.0.1/);
  assert.throws(() => inspectChanged(x => { x.families.iPhone.reverse(); }), /scene order/);
  assert.throws(() => inspectChanged(x => { x.families.iPhone.pop(); }), /exactly five/);
  assert.throws(() => inspectChanged(x => { x.families.iPhone[0].sha256 = '0'.repeat(64); }), /reviewed descriptor/);
  assert.throws(() => inspectChanged(x => { x.families.iPhone[0].path = '/tmp/outside.png'; }), /workspace/);
  assert.throws(() => inspectChanged(() => {}, path => path.includes('iPhone-list') ? png(1179, 2556, 0, 6) : fixtureFiles.get(path)), /opaque native RGB/);
  assert.throws(() => inspectChanged(x => { const first = x.families.iPhone[0]; x.families.iPhone[1] = { ...first, scene: 'entry' }; }), /distinct/);
  const files = gallery(); assert.deepEqual(files.images.iPhone.map(x => x.scene), SCENES);
  assert.equal(files.images.iPad[4].height, 2752);
});

test('plans are read-only, target only editable 1.0.1 and bind manual review plus existing order', async () => {
  for (const options of [{ appId: 'other' }, { version: '1.0' }, { draftState: 'READY_FOR_DISTRIBUTION' }, { foreignLocale: true }]) {
    const mock = mockApple(options); await assert.rejects(planWith(mock)); assert.equal(writes(mock).length, 0);
  }
  const files = gallery(), mock = mockApple(inherited(files)), { plan } = await planWith(mock, files);
  assert.equal(plan.version, '1.0.1'); assert.equal(plan.reviewedManifestSha256, reviewedManifestSha256);
  assert.deepEqual(plan.baseline.sets[0].order, ['inherited-shot-iPhone']);
  assert.deepEqual(plan.actions[0].scenes.map(x => x.action), ['upload', 'upload', 'reuse', 'upload', 'upload']);
  assert.equal(writes(mock).length, 0);
  assert.ok(!JSON.stringify(plan).includes(mock.lease.token)); assert.ok(!JSON.stringify(plan).includes('https://'));
  await assert.rejects(compilePlan({ request: mock.client.request, gallery: files }), /manually reviewed/);
});

test('inherited old account screenshot is preserved; append four each and verify exact five-scene order', async () => {
  const files = gallery(), mock = mockApple(inherited(files)), { plan } = await planWith(mock, files), saved = [];
  const receipt = await apply(mock, plan, files, { persistReceipt: x => saved.push(x) });
  assert.ok(receipt.completed); assert.equal(receipt.families.length, 2);
  assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshotSets').length, 0);
  assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshots').length, 8);
  assert.equal(mock.calls.filter(x => x.method === 'PUT').length, 16);
  for (const family of receipt.families) {
    assert.equal(family.scenes[2].screenshotId, `inherited-shot-${family.family}`);
    assert.equal(family.scenes[2].screenshotCreated, false); assert.equal(family.orderState, 'VERIFIED');
    assert.deepEqual(mock.orders.get(family.setId), family.scenes.map(x => x.screenshotId));
    assert.equal(mock.shots.get(family.scenes[2].screenshotId).attributes.fileName, `bhu-${family.family.toLowerCase()}-hesaplar.png`);
  }
  const firstOrder = mock.calls.findIndex(x => x.method === 'PATCH' && x.path.includes('/relationships/'));
  const lastCommit = mock.calls.findLastIndex(x => x.method === 'PATCH' && /^\/v1\/appScreenshots\//.test(x.path));
  assert.ok(firstOrder > lastCommit); assert.ok(saved.some(x => x.families[0].scenes[0].screenshotId === 'created-shot-1'));
  assert.ok(!JSON.stringify(receipt).includes('synthetic-private-upload-url')); assert.ok(!JSON.stringify(receipt).includes(mock.lease.token));
  assert.ok(!JSON.stringify(receipt).includes('/synthetic-gallery/'));
});

test('empty new version reserves two sets and ten files, exact bytes and whole-file checksums', async () => {
  const mock = mockApple({ sparseReservationParents: true, sparseCommit: true }), { plan, files } = await planWith(mock);
  const receipt = await apply(mock, plan, files); assert.ok(receipt.completed);
  assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshotSets').length, 2);
  assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshots').length, 10);
  const putCalls = mock.calls.filter(x => x.method === 'PUT'), images = [...files.images.iPhone, ...files.images.iPad];
  for (let i = 0; i < images.length; i++) assert.deepEqual(Buffer.concat(putCalls.slice(i * 2, i * 2 + 2).map(x => x.bytes)), images[i].data);
  const commits = mock.calls.filter(x => x.method === 'PATCH' && /^\/v1\/appScreenshots\//.test(x.path));
  assert.deepEqual(commits.map(x => x.body.attributes.sourceFileChecksum), images.map(x => x.md5));
  assert.equal(mock.calls.filter(x => x.method === 'PATCH' && x.path.includes('/relationships/')).length, 2);
});

test('sparse reservation parent verification preserves POST operations when GET returns none', async () => {
  const mock = mockApple({ sparseReservationParents: true, emptyAwaitingGetOperations: true }), { plan, files } = await planWith(mock);
  const receipt = await apply(mock, plan, files); assert.ok(receipt.completed);
  assert.equal(mock.calls.filter(x => x.method === 'PUT').length, 20);
  for (const family of receipt.families) for (const scene of family.scenes) {
    assert.equal(scene.reservationOperationSource, 'POST'); assert.equal(scene.reservationOperationCount, 2);
  }
  const firstPut = mock.calls.findIndex(x => x.method === 'PUT');
  assert.ok(mock.calls.slice(0, firstPut).some(x => x.method === 'GET' && x.path === '/v1/appScreenshots/created-shot-1'));
  assert.ok(!JSON.stringify(receipt).includes('synthetic-private-upload-url')); assert.ok(!JSON.stringify(receipt).includes(mock.lease.token));
});

test('missing POST operations can use a verified nonempty GET fallback', async () => {
  for (const options of [{ missingPostOperations: true }, { emptyPostOperations: true }]) {
    const mock = mockApple(options), { plan, files } = await planWith(mock);
    const receipt = await apply(mock, plan, files); assert.ok(receipt.completed);
    for (const family of receipt.families) for (const scene of family.scenes) {
      assert.equal(scene.reservationOperationSource, 'GET'); assert.equal(scene.reservationOperationCount, 2);
    }
  }
});

test('sparse parent GET must verify owner, filename, size and awaiting state before using POST operations', async () => {
  for (const invalid of [{ foreignAwaitingGetParent: true }, { awaitingGetAttributes: { fileName: 'SOURCE' } },
    { awaitingGetAttributes: { fileSize: 1 } }, { awaitingGetAttributes: { assetDeliveryState: { state: 'UPLOAD_COMPLETE' } } }]) {
    const mock = mockApple({ sparseReservationParents: true, emptyAwaitingGetOperations: true, ...invalid }), { plan, files } = await planWith(mock);
    await assert.rejects(apply(mock, plan, files), error => {
      const scene = error.receipt.families[0].scenes[0];
      assert.equal(scene.reservationOperationSource, 'POST'); assert.equal(scene.reservationOperationCount, 2); return true;
    });
    assert.equal(mock.calls.filter(x => x.method === 'PUT').length, 0);
    assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshots').length, 1);
  }
});

test('empty POST and GET operations fail without uploading or retrying the reservation', async () => {
  const mock = mockApple({ sparseReservationParents: true, emptyPostOperations: true, emptyAwaitingGetOperations: true }), { plan, files } = await planWith(mock);
  await assert.rejects(apply(mock, plan, files), error => {
    const scene = error.receipt.families[0].scenes[0];
    assert.equal(scene.reservationOperationSource, 'GET'); assert.equal(scene.reservationOperationCount, 0);
    assert.equal(error.receipt.failure.automaticPostRetryAllowed, false); return /upload operations/.test(error.message);
  });
  assert.equal(mock.calls.filter(x => x.method === 'PUT').length, 0);
  assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshots').length, 1);
});

test('unknown existing files, missing or foreign parents and duplicate matches fail without mutation', async () => {
  const files = gallery();
  const unknown = inherited(files); unknown.shots[0].attributes.sourceFileChecksum = '0'.repeat(32);
  const missing = inherited(files); delete missing.sets[0].relationships;
  const foreign = inherited(files); foreign.sets[0].relationships.appStoreVersionLocalization.data.id = 'other-locale';
  const duplicate = inherited(files); duplicate.shots.push({ ...structuredClone(duplicate.shots[0]), id: 'duplicate-shot' });
  for (const options of [unknown, missing, foreign, duplicate]) {
    const mock = mockApple(options); await assert.rejects(planWith(mock, files)); assert.equal(writes(mock).length, 0);
  }
});

test('stale membership/order, changed bytes and a modified plan stop before writes', async () => {
  const files = gallery(), initial = inherited(files), mock = mockApple(initial), { plan } = await planWith(mock, files);
  mock.shots.set('new-unrecognized', existingShot('new-unrecognized', initial.sets[0].id, files.images.iPhone[0], { sourceFileChecksum: '0'.repeat(32) }));
  mock.orders.get(initial.sets[0].id).push('new-unrecognized');
  await assert.rejects(apply(mock, plan, files)); assert.equal(writes(mock).length, 0);
  const clean = mockApple(), current = await planWith(clean), changed = structuredClone(current.plan);
  changed.actions[0].scenes.reverse(); await assert.rejects(apply(clean, changed, current.files), /stale/); assert.equal(writes(clean).length, 0);
  const modified = gallery(), changedBytes = modified.images.iPhone[0].data; const original = changedBytes[50]; changedBytes[50] ^= 1;
  try { await assert.rejects(apply(clean, current.plan, modified), /bytes/); assert.equal(writes(clean).length, 0); }
  finally { changedBytes[50] = original; }
  const all = gallery(), allAssets = { sets: [], shots: [] };
  for (const family of ['iPhone', 'iPad']) {
    const set = existingSet(family, all.images[family][0]); allAssets.sets.push(set);
    for (const image of all.images[family]) allAssets.shots.push(existingShot(`${family}-${image.scene}`, set.id, image));
  }
  const ordered = mockApple(allAssets), planned = await planWith(ordered, all);
  ordered.orders.get(allAssets.sets[0].id).reverse();
  await assert.rejects(apply(ordered, planned.plan, all), /stale/); assert.equal(writes(ordered).length, 0);
});

test('transient processing omission waits for COMPLETE; explicit wrong checksum and SOURCE never pass', async () => {
  const transient = mockApple({ transientPolls: 1, omitProcessingIdentity: true }), current = await planWith(transient);
  assert.ok((await apply(transient, current.plan, current.files)).completed);
  for (const options of [{ changedChecksum: true, transientPolls: 1 }, { canonicalSource: true }, { badReservationName: true }, { foreignShotParent: true }]) {
    const mock = mockApple(options), planned = await planWith(mock);
    await assert.rejects(apply(mock, planned.plan, planned.files), error => {
      assert.ok(error.receipt.families[0].scenes[0].screenshotId); assert.equal(error.receipt.completed, false); return true;
    });
    assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshots').length, 1);
    assert.equal(mock.calls.filter(x => x.method === 'PATCH' && x.path.includes('/relationships/')).length, 0);
  }
});

test('COMPLETE with temporarily missing or null identity keeps polling until fully verified', async () => {
  for (const nullCompleteIdentity of [false, true]) {
    const mock = mockApple({ completeIdentityPendingReads: 1, nullCompleteIdentity }), { plan, files } = await planWith(mock), saved = [];
    const receipt = await apply(mock, plan, files, { persistReceipt: value => saved.push(value) });
    assert.ok(receipt.completed);
    assert.ok(saved.some(value => value.families[0].scenes[0].state === 'VERIFYING_IDENTITY'));
    for (const family of receipt.families) for (const scene of family.scenes) assert.equal(scene.state, 'COMPLETE');
    assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshots').length, 10);
    assert.equal(mock.calls.filter(x => x.method === 'GET' && x.path === '/v1/appScreenshots/created-shot-1').length, 3);
  }
});

test('COMPLETE with persistently absent identity never passes verification or changes order', async () => {
  const mock = mockApple({ completeIdentityPendingReads: 10, nullCompleteIdentity: true }), { plan, files } = await planWith(mock);
  await assert.rejects(apply(mock, plan, files, { pollAttempts: 2 }), error => {
    assert.equal(error.receipt.completed, false); assert.equal(error.receipt.families[0].scenes[0].state, 'VERIFYING_IDENTITY');
    return /processing is incomplete/.test(error.message);
  });
  assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshots').length, 1);
  assert.equal(mock.calls.filter(x => x.method === 'PATCH' && x.path.includes('/relationships/')).length, 0);
});

test('explicit processing identity conflicts fail immediately even while other identity fields are absent', async () => {
  for (const invalid of [{ changedChecksum: true }, { canonicalSource: true }, { changedProcessingSize: true }, { foreignShotParent: true }]) {
    const mock = mockApple({ completeIdentityPendingReads: 1, nullCompleteIdentity: true, ...invalid }), { plan, files } = await planWith(mock);
    let waits = 0;
    await assert.rejects(apply(mock, plan, files, { wait: async () => { waits++; } }));
    assert.equal(waits, 0);
    assert.equal(mock.calls.filter(x => x.method === 'GET' && x.path === '/v1/appScreenshots/created-shot-1').length, 1);
    assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshots').length, 1);
    assert.equal(mock.calls.filter(x => x.method === 'PATCH' && x.path.includes('/relationships/')).length, 0);
  }
});

test('partial PUT failure and unknown POST outcome retain safe resource IDs and never retry', async () => {
  for (const options of [{ uploadFailAt: 3 }, { unknownPostAt: 2 }]) {
    const mock = mockApple(options), { plan, files } = await planWith(mock);
    await assert.rejects(apply(mock, plan, files), error => {
      const family = error.receipt.families[0]; assert.equal(family.setId, 'created-set-1');
      assert.equal(family.scenes[0].state, 'COMPLETE'); assert.equal(family.scenes[0].screenshotId, 'created-shot-1');
      assert.equal(family.scenes[1].screenshotId, options.uploadFailAt ? 'created-shot-2' : null);
      assert.equal(error.receipt.failure.outcome, options.uploadFailAt ? 'rejected' : 'unknown');
      assert.equal(error.receipt.failure.automaticPostRetryAllowed, false);
      assert.ok(!JSON.stringify(error.receipt).includes('synthetic-private-upload-url')); return true;
    });
    assert.equal(mock.calls.filter(x => x.method === 'POST' && x.path === '/v1/appScreenshots').length, 2);
    assert.equal(mock.calls.filter(x => x.method === 'PATCH' && x.path.includes('/relationships/')).length, 0);
    assert.equal(mock.calls.filter(x => x.method === 'PATCH' && /^\/v1\/appScreenshots\//.test(x.path)).length, 1);
  }
});

test('pending/FAILED assets and wrong relationship order produce partial receipts instead of success', async () => {
  for (const options of [{ pending: true }, { failedPoll: true }, { badOrderReadback: true }]) {
    const mock = mockApple(options), { plan, files } = await planWith(mock);
    await assert.rejects(apply(mock, plan, files, { pollAttempts: 2 }), error => {
      assert.equal(error.receipt.completed, false); assert.ok(error.receipt.failure.inspectCreatedResourcesBeforeRetry); return true;
    });
    assert.ok(!mock.calls.some(x => x.method === 'DELETE'));
  }
});

test('only screenshot routes, 1.0.1 discovery and exact five-image order bodies are allowed', () => {
  const invalid = [
    ['DELETE', '/v1/appScreenshots/shot-1'], ['POST', '/v1/reviewSubmissions'], ['POST', '/v1/appStoreVersionSubmissions'],
    ['PATCH', '/v1/apps/6835483226'], ['PATCH', '/v1/inAppPurchasePriceSchedules/id'], ['GET', '//evil.apple.com/x'],
    ['GET', `/v1/apps/${APP_ID}/appStoreVersions`, { 'filter[versionString]': '1.0', 'filter[platform]': 'IOS' }],
    ['PATCH', '/v1/appScreenshotSets/set-1/relationships/appScreenshots', {}, { data: [] }],
    ['PATCH', '/v1/appScreenshotSets/set-1/relationships/appScreenshots', {}, { data: SCENES.map(() => ({ type: 'appScreenshots', id: 'same' })) }],
  ];
  for (const args of invalid) assert.throws(() => assertRequest(...args), GalleryError);
});

test('client refuses foreign resource writes and revokes verified shot scope after a conflicting refresh', async () => {
  const files = gallery(), options = inherited(files), mock = mockApple(options);
  await planWith(mock, files); const before = mock.calls.length;
  const commit = id => ({ data: { type: 'appScreenshots', id, attributes: { uploaded: true, sourceFileChecksum: files.images.iPhone[2].md5 } } });
  await assert.rejects(mock.client.request('PATCH', '/v1/appScreenshots/foreign-shot', {}, commit('foreign-shot')), /outside/);
  const ids = SCENES.map(scene => ({ type: 'appScreenshots', id: `foreign-${scene}` }));
  await assert.rejects(mock.client.request('PATCH', '/v1/appScreenshotSets/foreign-set/relationships/appScreenshots', {}, { data: ids }), /outside/);
  await assert.rejects(mock.client.request('PATCH', '/v1/appScreenshotSets/inherited-iPhone/relationships/appScreenshots', {}, { data: ids }), /foreign/);
  assert.equal(mock.calls.length, before);
  options.foreignShotParent = true;
  await mock.client.request('GET', '/v1/appScreenshots/inherited-shot-iPhone', { include: 'appScreenshotSet' });
  const readCount = mock.calls.length;
  await assert.rejects(mock.client.request('PATCH', '/v1/appScreenshots/inherited-shot-iPhone', {}, commit('inherited-shot-iPhone')), /outside/);
  assert.equal(mock.calls.length, readCount);
});

test('applying without an explicit receipt sink, or failing its initial save, cannot mutate', async () => {
  const mock = mockApple(), { plan, files } = await planWith(mock);
  await assert.rejects(applyPlan({ client: mock.client, plan, gallery: files, reviewedManifestSha256 }), /receipt sink/);
  await assert.rejects(apply(mock, plan, files, { persistReceipt: () => { throw new Error('synthetic disk failure'); } }), /disk failure/);
  assert.equal(writes(mock).length, 0);
});

test('validated signed PUT capability is immutable and one-use, bounded by session, GET count and wall clock', async () => {
  const file = gallery().images.iPhone[0], lease = session(), now = epoch(); let time = now, wall = now * 1000, calls = 0;
  const client = createClient(lease, { now: () => time, clock: () => wall, maxGets: 2,
    fetchImpl: async () => { calls++; return new Response('{}', { status: 200 }); } });
  await assert.rejects(client.upload(operation(0, file.fileSize), file), /authorized/); assert.equal(calls, 0);
  const [op] = client.validateOperations([operation(0, file.fileSize)], file);
  assert.throws(() => { op.url = 'https://evil.example/'; }, TypeError);
  await client.upload(op, file); await assert.rejects(client.upload(op, file), /authorized/); assert.equal(calls, 1);
  const params = { 'filter[bundleId]': BUNDLE };
  await client.request('GET', '/v1/apps', params); await client.request('GET', '/v1/apps', params);
  await assert.rejects(client.request('GET', '/v1/apps', params), /budget/); assert.equal(calls, 3);
  const expired = createClient(lease, { now: () => time, clock: () => wall, fetchImpl: async () => { throw new Error('must not fetch'); } });
  wall += 240001; await assert.rejects(expired.request('GET', '/v1/apps', params), /budget/);
  time += 291; await assert.rejects(expired.request('GET', '/v1/apps', params), /expired/);
});

test('safe receipt reserves 0600 without overwrite, persists repeated valid JSON and rejects symlinks', () => {
  const directory = mkdtempSync(resolve(ROOT, 'test-artifacts', 'gallery-receipt-test-'));
  try {
    const output = resolve(directory, 'receipt.json'), receipt = reserveReceipt(output);
    receipt.write({ completed: false, longValue: 'a'.repeat(1000) }); receipt.write({ completed: true }); receipt.close();
    assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), { completed: true }); assert.equal(statSync(output).mode & 0o777, 0o600);
    assert.throws(() => reserveReceipt(output), /new private-permission/);
    const link = resolve(directory, 'link.json'); symlinkSync(output, link); assert.throws(() => reserveReceipt(link), /symlinks/);
    assert.throws(() => reserveReceipt('/tmp/unsafe-gallery-receipt.json'), /workspace/);
    const existing = resolve(directory, 'existing.json'); writeFileSync(existing, 'preserve');
    assert.throws(() => reserveReceipt(existing)); assert.equal(readFileSync(existing, 'utf8'), 'preserve');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
