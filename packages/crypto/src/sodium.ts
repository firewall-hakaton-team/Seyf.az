/** The single libsodium-wrappers instance (standard build). Every module reads it through `na()`. */
import _sodium from 'libsodium-wrappers';

let initialised = false;

export async function sodiumReady(): Promise<void> {
  await _sodium.ready;
  initialised = true;
}

/** Returns libsodium; throws if `ready()` has not completed (all library functions are synchronous). */
export function na(): typeof _sodium {
  if (!initialised) throw new Error('@seyf/crypto: await ready() before calling any other function');
  return _sodium;
}
