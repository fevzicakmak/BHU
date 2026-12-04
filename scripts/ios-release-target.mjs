/** Explicit, immutable BHU release pairs. Never accept arbitrary app/build input. */
const TARGETS = Object.freeze({
  '1.0.1': Object.freeze({ version: '1.0.1', build: '6.1', liveVersion: '1.0', liveBuild: '5.1' }),
  '1.0.2': Object.freeze({ version: '1.0.2', build: '7.1', liveVersion: '1.0.1', liveBuild: '6.1' })
});

export function selectRelease(value = '1.0.1') {
  if (typeof value !== 'string' || !Object.hasOwn(TARGETS, value)) throw new Error('Unsupported BHU store release target.');
  return TARGETS[value];
}

// Read once for this process so all imported guards use the same release pair.
// The historical default remains 1.0.1. A hotfix requires the explicit opt-in.
export const RELEASE = selectRelease(process.env.BHU_STORE_RELEASE ?? '1.0.1');
