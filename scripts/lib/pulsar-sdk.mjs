import { createHash } from 'node:crypto';
import { nativeAddonTarget } from './cli-launcher-architecture.mjs';

/** The staging target is explicit: the build host may have another CPU. */
export function verifyPulsarAddon(manifest, bytes, target, lock) {
  const pin = lock?.targets?.[target];
  if (!pin || !lock.version || manifest?.name !== 'pulsar-client' || manifest.version !== lock.version) {
    throw new Error(`Expected the locked Pulsar SDK for target ${target}`);
  }
  const platform = target.replace(/^mac-/u, 'darwin-').replace(/^win-/u, 'win32-');
  if (nativeAddonTarget(bytes) !== platform) throw new Error(`Pulsar addon does not match target ${target}`);
  if (createHash('sha256').update(bytes).digest('hex') !== pin.nativeSha256) {
    throw new Error(`Pulsar addon digest does not match the lock for ${target}`);
  }
}
