import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, randomBytes, webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import {
  decryptUtf8,
  encryptUtf8,
} from '../../../packages/db/src/offline-crypto'
import {
  OFFLINE_ENVELOPE_PREFIX,
  makeOfflineCodec,
  utf8Decode,
  utf8Encode,
  type OfflineSealer,
} from './offline-codec'

/**
 * Stands in for expo-crypto's native AES-GCM using node:crypto directly — not
 * globalThis.crypto — so these tests also run with WebCrypto removed, as on
 * Hermes.
 */
function nodeSealer(key: Uint8Array): OfflineSealer {
  return {
    async seal(plaintext) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(plaintext), cipher.final()])
      return new Uint8Array(Buffer.concat([iv, body, cipher.getAuthTag()]))
    },
    async open(combined) {
      const iv = combined.subarray(0, 12)
      const tag = combined.subarray(combined.length - 16)
      const body = combined.subarray(12, combined.length - 16)
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return new Uint8Array(Buffer.concat([decipher.update(body), decipher.final()]))
    },
  }
}

const SALE = JSON.stringify({
  paymentMethod: 'cash',
  items: [{ productId: 'p1', name: 'Panadol 500mg – Ugx • 10×10 💊', quantity: 2, unitPrice: 500 }],
})

describe('offline codec (APK outbox encryption)', () => {
  it('round-trips a sale payload, including non-ASCII product names', async () => {
    const codec = makeOfflineCodec(nodeSealer(randomBytes(32)))
    const stored = await codec.encode(SALE)
    assert.ok(stored.startsWith(OFFLINE_ENVELOPE_PREFIX))
    assert.ok(!stored.includes('Panadol'), 'plaintext must not appear in the stored row')
    assert.equal(await codec.decode(stored), SALE)
  })

  it('works with globalThis.crypto absent, as on Hermes', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true })
    try {
      assert.equal((globalThis as { crypto?: unknown }).crypto, undefined)
      const codec = makeOfflineCodec(nodeSealer(randomBytes(32)))
      assert.equal(await codec.decode(await codec.encode(SALE)), SALE)
    } finally {
      if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor)
    }
  })

  it('writes the same envelope as the shared WebCrypto implementation, both ways', async () => {
    const key = new Uint8Array(randomBytes(32))
    const codec = makeOfflineCodec(nodeSealer(key))
    assert.ok(webcrypto.subtle, 'node provides WebCrypto for the shared implementation')
    assert.equal(await decryptUtf8(await codec.encode(SALE), key), SALE)
    assert.equal(await codec.decode(await encryptUtf8(SALE, key)), SALE)
  })

  it('uses a fresh IV per row', async () => {
    const codec = makeOfflineCodec(nodeSealer(randomBytes(32)))
    assert.notEqual(await codec.encode(SALE), await codec.encode(SALE))
  })

  it('rejects a tampered row and a row sealed under another key', async () => {
    const codec = makeOfflineCodec(nodeSealer(randomBytes(32)))
    const stored = await codec.encode(SALE)
    const body = Buffer.from(stored.slice(OFFLINE_ENVELOPE_PREFIX.length), 'base64')
    body[20] ^= 0x01
    await assert.rejects(codec.decode(OFFLINE_ENVELOPE_PREFIX + body.toString('base64')))
    const other = makeOfflineCodec(nodeSealer(randomBytes(32)))
    await assert.rejects(other.decode(stored))
  })

  it('rejects a truncated envelope', async () => {
    const codec = makeOfflineCodec(nodeSealer(randomBytes(32)))
    await assert.rejects(codec.decode(OFFLINE_ENVELOPE_PREFIX + Buffer.alloc(20).toString('base64')))
  })

  it('reads legacy plain-JSON rows unchanged', async () => {
    const codec = makeOfflineCodec(nodeSealer(randomBytes(32)))
    assert.equal(await codec.decode(SALE), SALE)
  })

  it('encodes UTF-8 exactly as TextEncoder does, and decodes strictly', () => {
    const samples = ['', 'abc', 'é', '€', '💊', 'mixed – • ×', '\ud800', 'a\udc00b']
    for (const s of samples) {
      const ours = utf8Encode(s)
      assert.deepEqual(Array.from(ours), Array.from(new TextEncoder().encode(s)), JSON.stringify(s))
      assert.equal(utf8Decode(ours), new TextDecoder().decode(ours))
    }
    assert.throws(() => utf8Decode(Uint8Array.from([0xc3])))
    assert.throws(() => utf8Decode(Uint8Array.from([0xc0, 0x80])))
    assert.throws(() => utf8Decode(Uint8Array.from([0xed, 0xa0, 0x80])))
  })

  it('the APK outbox no longer calls the WebCrypto-only helpers', () => {
    const source = readFileSync(new URL('./offline-store.ts', import.meta.url), 'utf8')
    assert.doesNotMatch(source, /generateOfflineKeyBytes\(|encryptUtf8\(|decryptUtf8\(/)
    assert.match(source, /nativeOfflineSealer/)
  })
})
