import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
function isolated(body, release) {
  const env = { ...process.env };
  delete env.BHU_STORE_RELEASE;
  if (release !== undefined) env.BHU_STORE_RELEASE = release;
  return spawnSync(process.execPath, ['--input-type=module', '-e', body], {
    cwd: ROOT, env, encoding: 'utf8', timeout: 15000
  });
}
function passes(body, release) {
  const result = isolated(`import assert from 'node:assert/strict';\n${body}`, release);
  assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error));
}
const imports = `
import { RELEASE } from './scripts/ios-release-target.mjs';
import * as update from './scripts/ios-store-update.mjs';
import * as gallery from './scripts/ios-app-store-gallery.mjs';
import * as review from './scripts/ios-store-update-review.mjs';
`;
const createBody = `version => ({data:{type:'appStoreVersions', attributes:{versionString:version,platform:'IOS',releaseType:'AFTER_APPROVAL'},relationships:{app:{data:{type:'apps',id:'6835483226'}}}}})`;
const fixture = `
const link = (type,id) => ({data:id === null ? null : {type,id}});
const row = (type,id,attributes,relationships={}) => ({type,id,attributes,relationships});
function store({liveVersion='1.0.1',liveBuild='6.1',extra=[]}={}) {
  const calls=[], writes=[];
  const app=row('apps',update.APP_ID,{bundleId:update.BUNDLE,primaryLocale:'tr'});
  const live=row('appStoreVersions','live-101',{versionString:liveVersion,platform:'IOS',appVersionState:'READY_FOR_DISTRIBUTION',copyright:'2026 Fevzi Çakmak',releaseType:'AFTER_APPROVAL',usesIdfa:false},{app:link('apps',update.APP_ID),build:link('builds','live-build')});
  const old=row('appStoreVersions','replaced-100',{...live.attributes,versionString:'1.0',appVersionState:'REPLACED_WITH_NEW_VERSION'},{app:link('apps',update.APP_ID),build:link('builds','old-build')});
  const info=row('appInfos','live-info',{state:'READY_FOR_DISTRIBUTION'},{app:link('apps',update.APP_ID),primaryCategory:link('appCategories','FINANCE')});
  async function request(method,path,params,body) {
    calls.push({method,path,params,body});
    if(method !== 'GET') {writes.push({method,path,body});throw Error('Planning must not mutate Apple');}
    if(path==='/v1/apps') return {data:structuredClone([app])};
    if(path==='/v1/apps/'+update.APP_ID+'/appStoreVersions') return {data:structuredClone([live,old,...extra]),included:[row('builds','live-build',{version:liveBuild}),row('builds','old-build',{version:'5.1'})]};
    if(path==='/v1/apps/'+update.APP_ID+'/appInfos') return {data:structuredClone([info])};
    throw Error('Unexpected test read: '+path);
  }
  return {request,calls,writes,live,old};
}
const inputs={metadata:{name:'BHU: Harcama ve Hesap Takibi',subtitle:'Gelir, gider ve bakiye',publisher:'Fevzi Çakmak',supportEmail:'fvzckmk35@gmail.com',supportURL:'https://fevzicakmak.github.io/BHU/support.html',privacyPolicyURL:'https://fevzicakmak.github.io/BHU/privacy.html',description:'Gelir ve gider kayıtlarınızı hesaplarla takip edin.',keywords:'bütçe,kasa,cari,takip',promotionalText:'Bir ana hesap ve alt hesapları ücretsiz.'},notes:'BHU 1.0.2 / build 7.1 income and active account fix.',whatsNew:'Gelir ve gider kayıtlarında aktif hesap seçimi düzeltildi.',sourceCommit:'a'.repeat(40),nowSeconds:1800000000};
`;

test('default release remains the guarded 1.0.1 pair in every tool', () => {
  passes(imports + `
    assert.deepEqual([RELEASE.version,RELEASE.build,RELEASE.liveVersion,RELEASE.liveBuild],['1.0.1','6.1','1.0','5.1']);
    assert.equal(Object.isFrozen(RELEASE),true);
    for(const tool of [update,gallery,review]) {assert.equal(tool.VERSION,'1.0.1');assert.equal(tool.APP_ID,'6835483226');assert.equal(tool.BUNDLE,'com.fevzicakmak.bhu');}
    assert.equal(update.BUILD,'6.1');assert.equal(review.BUILD,'6.1');
    const create=${createBody};
    assert.doesNotThrow(()=>update.assertUpdateRequest('POST','/v1/appStoreVersions',create('1.0.1')));
    assert.throws(()=>update.assertUpdateRequest('POST','/v1/appStoreVersions',create('1.0.2')));
  `);
});

test('explicit hotfix selects one immutable 1.0.2 / 7.1 target with the 1.0.1 / 6.1 baseline', () => {
  passes(imports + `
    assert.deepEqual([RELEASE.version,RELEASE.build,RELEASE.liveVersion,RELEASE.liveBuild],['1.0.2','7.1','1.0.1','6.1']);
    assert.equal(Object.isFrozen(RELEASE),true);
    for(const tool of [update,gallery,review]) {assert.equal(tool.VERSION,'1.0.2');assert.equal(tool.APP_ID,'6835483226');assert.equal(tool.BUNDLE,'com.fevzicakmak.bhu');}
    assert.equal(update.BUILD,'7.1');assert.equal(review.BUILD,'7.1');
    assert.throws(()=>{RELEASE.build='6.1';},TypeError);
  `,'1.0.2');
});

test('unsupported or malformed release selectors fail before tool initialization', () => {
  for(const release of ['', '1.0', '1.0.3', '../../1.0.2', '1.0.2\n', '7.1']) {
    const result=isolated(`await import('./scripts/ios-store-update-review.mjs');process.stdout.write('TOOL_READY');`,release);
    assert.notEqual(result.status,0,`Unexpectedly accepted ${JSON.stringify(release)}`);
    assert.ok(!result.stdout.includes('TOOL_READY'));
  }
});

test('hotfix request guards reject old version creation and old gallery/build scope', () => {
  passes(imports + `
    const create=${createBody};
    assert.doesNotThrow(()=>update.assertUpdateRequest('POST','/v1/appStoreVersions',create('1.0.2')));
    for(const version of ['1.0','1.0.1','1.0.3'])assert.throws(()=>update.assertUpdateRequest('POST','/v1/appStoreVersions',create(version)));
    const p=version=>({'filter[versionString]':version,'filter[platform]':'IOS'});
    assert.doesNotThrow(()=>gallery.assertRequest('GET','/v1/apps/6835483226/appStoreVersions',p('1.0.2')));
    assert.throws(()=>gallery.assertRequest('GET','/v1/apps/6835483226/appStoreVersions',p('1.0.1')));
    assert.doesNotThrow(()=>review.assertReviewRequest('GET','/v1/builds',{'filter[app]':'6835483226','filter[version]':'7.1'}));
    assert.throws(()=>review.assertReviewRequest('GET','/v1/builds',{'filter[app]':'6835483226','filter[version]':'6.1'}));
    assert.throws(()=>review.assertReviewRequest('GET','/v1/builds',{'filter[app]':'999','filter[version]':'7.1'}));
    const foreign=create('1.0.2');foreign.data.relationships.app.data.id='999';
    assert.throws(()=>update.assertUpdateRequest('POST','/v1/appStoreVersions',foreign));
  `,'1.0.2');
});

test('hotfix planning protects the published 1.0.1 baseline and only proposes the new 1.0.2 draft', () => {
  passes(imports + fixture + `
    const apple=store(), before=JSON.stringify([apple.live,apple.old]);
    const plan=await update.compileUpdatePlan({...inputs,request:apple.request,stage:'create'});
    assert.equal(plan.version,'1.0.2');assert.equal(plan.build,'7.1');assert.equal(plan.baseline.liveVersionId,'live-101');
    assert.equal(plan.operations.length,1);
    const op=plan.operations[0];assert.equal(op.method,'POST');assert.equal(op.path,'/v1/appStoreVersions');assert.equal(op.body.data.attributes.versionString,'1.0.2');
    assert.equal(op.body.data.attributes.releaseType,'AFTER_APPROVAL');assert.equal(op.body.data.relationships.app.data.id,'6835483226');
    assert.equal(apple.writes.length,0);assert.equal(JSON.stringify([apple.live,apple.old]),before);
  `,'1.0.2');
});

test('hotfix cannot plan from the old 1.0 baseline, wrong live build, or another active draft', () => {
  passes(imports + fixture + `
    for(const opts of [{liveVersion:'1.0'},{liveBuild:'5.1'},{extra:[row('appStoreVersions','old-draft',{versionString:'1.0.1',platform:'IOS',appVersionState:'PREPARE_FOR_SUBMISSION',copyright:'2026 Fevzi Çakmak',releaseType:'AFTER_APPROVAL',usesIdfa:false},{app:link('apps',update.APP_ID),build:link('builds',null)})]}]) {
      const apple=store(opts);
      await assert.rejects(update.compileUpdatePlan({...inputs,request:apple.request,stage:'create'}));
      assert.equal(apple.writes.length,0);
    }
  `,'1.0.2');
});

test('old update and review plans cannot be applied by the hotfix tools even before a network read', () => {
  passes(imports + `
    let requests=0,records=0;
    const request=async()=>{requests++;throw Error('Network must not be reached');};
    const old={schemaVersion:1,appId:update.APP_ID,version:'1.0.1',build:'6.1',createdAt:1800000000,expiresAt:1800001800,planHash:'a'.repeat(64)};
    await assert.rejects(update.applyUpdatePlan({plan:old,request,nowSeconds:1800000000}),/invalid or expired/);
    await assert.rejects(review.submitReviewPlan({plan:old,request,nowSeconds:1800000000,record:()=>{records++;}}),/invalid or expired/);
    assert.equal(requests,0);assert.equal(records,0);
  `,'1.0.2');
});

test('old screenshot manifest fails target identity before any image can be read', () => {
  passes(imports + `
    const {createHash}=await import('node:crypto');let images=0;
    for(const version of ['1.0.1','1.0.3']) {
      const bytes=Buffer.from(JSON.stringify({schemaVersion:1,appId:'6835483226',bundleId:'com.fevzicakmak.bhu',version,locale:'tr',families:{iPhone:[],iPad:[]}}));
      const sha=createHash('sha256').update(bytes).digest('hex');
      assert.throws(()=>gallery.inspectGalleryManifest(bytes,sha,()=>{images++;throw Error('Unexpected image read');}),/Manifest must target/);
    }
    assert.equal(images,0);
  `,'1.0.2');
});
