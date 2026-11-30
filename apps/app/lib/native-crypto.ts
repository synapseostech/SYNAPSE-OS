/**
 * Cryptography for the APK, backed by expo-crypto's native module.
 *
 * Hermes has no WebCrypto: `globalThis.crypto` is undefined. Two things follow:
 *  - `installCryptoPolyfill()` gives shared code that calls
 *    `crypto.getRandomValues` (packages/db/src/identity.ts and others) the
 *    native secure random source instead of a crash. It does not add
 *    `crypto.subtle`; nothing on the phone should pretend to have it.
 *  - `nativeOfflineSealer()` is AES-256-GCM through expo-crypto's native AES,
 *    for the offline outbox (see offline-codec.ts).
 */
import * as Crypto from 'expo-crypto'
import type { OfflineSealer } from './offline-codec'

export function installCryptoPolyfill(): void {
  const g = globalThis as unknown as { crypto?: Record<string, unknown> }
  if (typeof g.crypto?.getRandomValues === 'function') return
  const getRandomValues = <T extends ArrayBufferView | null>(array: T): T => {
    if (!array) return array
    Crypto.getRandomValues(array as unknown as Uint8Array)
    return array
  }
  if (g.crypto) {
    g.crypto.getRandomValues = getRandomValues
  } else {
    g.crypto = { getRandomValues }
  }
}

/** 32 random bytes from the platform's secure random source. */
export function newOfflineKeyBytes(): Uint8Array {
  return Crypto.getRandomBytes(32)
}

export async function nativeOfflineSealer(keyBytes: Uint8Array): Promise<OfflineSealer> {
  if (keyBytes.byteLength !== 32) throw new Error('Offline key must be 32 bytes')
  const key = await Crypto.AESEncryptionKey.import(keyBytes)
  return {
    async seal(plaintext) {
      // Default nonce: 12 fresh random bytes per call; default tag: 16 bytes.
      const sealed = await Crypto.aesEncryptAsync(plaintext, key)
      return sealed.combined()
    },
    async open(combined) {
      const sealed = Crypto.AESSealedData.fromCombined(combined, { ivLength: 12, tagLength: 16 })
      return Crypto.aesDecryptAsync(sealed, key)
    },
  }
}
