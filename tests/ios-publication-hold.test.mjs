import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validatePublicationHold, assertPublicationAllowed, ReviewError } from '../scripts/ios-store-update-review.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'scripts/ios-store-update-review.mjs');
const policy = (active = true) => ({ schemaVersion: 1, active, reason: 'Additional fixes requested by the user.', requestedAt: '2026-12-04', resumesOnlyWithNewExplicitUserAuthorization: true });
function fixture(run) {
  const directory = mkdtempSync(join(tmpdir(), 'bhu-publication-hold-'));
  try { return run(directory, join(directory, 'hold.json')); }
  finally { rmSync(directory, { recursive: true, force: true }); }
}
function cli(args, release = '1.0.2') {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: ROOT, env: { ...process.env, BHU_STORE_RELEASE: release }, encoding: 'utf8', timeout: 15000 });
}

test('active publication policy is validated without changing its object', () => {
  const value = policy(), snapshot = structuredClone(value);
  assert.deepEqual(validatePublicationHold(value), snapshot);
  assert.deepEqual(value, snapshot);
  assert.notEqual(validatePublicationHold(value), value);
});

test('an active hold blocks submission and an explicitly inactive or absent legacy policy allows the guard', () => fixture((directory, path) => {
  writeFileSync(path, JSON.stringify(policy()));
  assert.throws(() => assertPublicationAllowed(path), /paused by the user/);
  writeFileSync(path, JSON.stringify(policy(false)));
  assert.deepEqual(assertPublicationAllowed(path), policy(false));
  assert.equal(assertPublicationAllowed(join(directory, 'absent.json')), null);
  assert.equal(validatePublicationHold(null), null);
}));

test('malformed policies fail closed without exposing their raw content', () => {
  const invalid = [undefined, [], {}, { ...policy(), schemaVersion: 2 }, { ...policy(), active: 'false' },
    { ...policy(), requestedAt: '2026-02-30' }, { ...policy(), reason: '' },
    { ...policy(), resumesOnlyWithNewExplicitUserAuthorization: false }, { ...policy(), unexpected: true }];
  for (const value of invalid) assert.throws(() => validatePublicationHold(value), ReviewError);
  fixture((directory, path) => {
    for (const raw of ['{broken-private-placeholder', 'null', '[]', '{}', JSON.stringify({ ...policy(false), active: null })]) {
      writeFileSync(path, raw);
      assert.throws(() => assertPublicationAllowed(path), error => error instanceof ReviewError && !error.message.includes('private-placeholder'));
    }
  });
});

test('directories, symbolic links and oversized files cannot bypass publication policy validation', () => fixture((directory, path) => {
  mkdirSync(path);
  assert.throws(() => assertPublicationAllowed(path), ReviewError);
  rmSync(path, { recursive: true });
  const target = join(directory, 'target.json'); writeFileSync(target, JSON.stringify(policy(false)));
  symlinkSync(target, path);
  assert.throws(() => assertPublicationAllowed(path), ReviewError);
  rmSync(path); symlinkSync(join(directory, 'missing-target.json'), path);
  assert.throws(() => assertPublicationAllowed(path), ReviewError);
  rmSync(path); writeFileSync(path, ' '.repeat(65537));
  assert.throws(() => assertPublicationAllowed(path), ReviewError);
}));

test('normal submit CLI stops for the user hold before arguments, missing session reads, network or receipt writes', () => {
  for (const release of ['1.0.1', '1.0.2']) {
    for (const args of [['--submit'], ['--submit', '--session', '.ios-signing/does-not-exist.json', '--manifest', 'does-not-exist.json', '--reviewed-manifest-sha256', 'b'.repeat(64), '--plan', '.ios-signing/does-not-exist-plan.json', '--output', 'test-artifacts/should-not-be-created-by-hold.json']]) {
      const result = cli(args, release);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /submission is paused by the user/);
      assert.doesNotMatch(result.stderr, /Private input|ENOENT|Missing or unexpected|JSON path/);
      assert.equal(result.stdout, '');
    }
  }
});

test('inspection, readiness and planning are not blocked by the publication hold', () => {
  for (const mode of ['--inspect', '--readiness', '--plan']) {
    const result = cli([mode]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Missing or unexpected arguments/);
    assert.doesNotMatch(result.stderr, /paused by the user|Publication hold/);
  }
});
