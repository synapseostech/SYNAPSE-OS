/**
 * Encrypts the offline sale outbox on the phone.
 *
 * The shared implementation in packages/db/src/offline-crypto.ts uses WebCrypto
 * (`globalThis.crypto.getRandomValues` and `crypto.subtle`). Hermes, the
 * JavaScript engine in the APK, has neither, so opening the outbox threw
 * "Cannot read property 'getRandomValues' of undefined" and every sale on the
 * APK failed before it was saved. Node and the browser have WebCrypto, which is
 * why no test caught it.
 *
 * This module keeps the same envelope — `synapse.aesgcm.v1:` + base64 of
 * IV (12 bytes) ‖ ciphertext ‖ GCM tag (16 bytes) — but takes the AES-GCM
 * primitive as a parameter: expo-crypto's native AES on the phone, WebCrypto in
 * tests. Kept free of React Native imports so it runs under node's test runner.
 */
import {
  decodeKey,
  encodeKey,
  isEncryptedEnvelope,
} from '../../../packages/db/src/offline-crypto'

export const OFFLINE_ENVELOPE_PREFIX = 'synapse.aesgcm.v1:'
export const OFFLINE_IV_BYTES = 12
export const OFFLINE_TAG_BYTES = 16

/** AES-256-GCM over the combined layout IV ‖ ciphertext ‖ tag. */
export type OfflineSealer = {
  /** Encrypts with a fresh random 12-byte IV; returns IV ‖ ciphertext ‖ tag. */
  seal(plaintext: Uint8Array): Promise<Uint8Array>
  /** Decrypts IV ‖ ciphertext ‖ tag; rejects when the tag does not verify. */
  open(combined: Uint8Array): Promise<Uint8Array>
}

export type OfflineCodec = {
  encode(json: string): Promise<string>
  decode(stored: string): Promise<string>
}

/**
 * UTF-8 without TextEncoder/TextDecoder, which Hermes builds do not all ship.
 * Lone surrogates become U+FFFD, as TextEncoder does.
 */
export function utf8Encode(value: string): Uint8Array {
  const out: number[] = []
  for (let i = 0; i < value.length; i += 1) {
    let code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00)
        i += 1
      } else {
        code = 0xfffd
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      code = 0xfffd
    }
    if (code < 0x80) out.push(code)
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      )
    }
  }
  return Uint8Array.from(out)
}

/** Strict UTF-8 decode: malformed input throws rather than silently changing a payload. */
export function utf8Decode(bytes: Uint8Array): string {
  let out = ''
  let i = 0
  const fail = (): never => {
    throw new Error('Offline payload is not valid UTF-8')
  }
  const cont = (index: number): number => {
    const b = bytes[index]
    if (b === undefined || (b & 0xc0) !== 0x80) fail()
    return b & 0x3f
  }
  while (i < bytes.length) {
    const b0 = bytes[i]
    let code: number
    if (b0 < 0x80) {
      code = b0
      i += 1
    } else if ((b0 & 0xe0) === 0xc0) {
      code = ((b0 & 0x1f) << 6) | cont(i + 1)
      if (code < 0x80) fail()
      i += 2
    } else if ((b0 & 0xf0) === 0xe0) {
      code = ((b0 & 0x0f) << 12) | (cont(i + 1) << 6) | cont(i + 2)
      if (code < 0x800 || (code >= 0xd800 && code <= 0xdfff)) fail()
      i += 3
    } else if ((b0 & 0xf8) === 0xf0) {
      code = ((b0 & 0x07) << 18) | (cont(i + 1) << 12) | (cont(i + 2) << 6) | cont(i + 3)
      if (code < 0x10000 || code > 0x10ffff) fail()
      i += 4
    } else {
      return fail()
    }
    if (code >= 0x10000) {
      const v = code - 0x10000
      out += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff))
    } else {
      out += String.fromCharCode(code)
    }
  }
  return out
}

export function makeOfflineCodec(sealer: OfflineSealer): OfflineCodec {
  return {
    async encode(json: string): Promise<string> {
      const combined = await sealer.seal(utf8Encode(json))
      if (combined.byteLength < OFFLINE_IV_BYTES + OFFLINE_TAG_BYTES) {
        throw new Error('Offline encryption returned a truncated envelope')
      }
      return OFFLINE_ENVELOPE_PREFIX + encodeKey(combined)
    },
    async decode(stored: string): Promise<string> {
      // Same rule as the shared decryptUtf8: rows written before encryption
      // was introduced are stored as plain JSON and read back unchanged.
      if (!isEncryptedEnvelope(stored)) return stored
      const combined = decodeKey(stored.slice(OFFLINE_ENVELOPE_PREFIX.length))
      if (combined.byteLength < OFFLINE_IV_BYTES + OFFLINE_TAG_BYTES) {
        throw new Error('Offline envelope is too short')
      }
      return utf8Decode(await sealer.open(combined))
    },
  }
}
