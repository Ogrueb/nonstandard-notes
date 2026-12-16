/**
 * Encrypts the stored index with AES-256-GCM (Web Crypto, in browsers and in Node 19+).
 *
 * Vectors can leak what a note is about, so the index is never stored in the clear. The app keeps a random key in
 * its own encrypted key-value storage and deletes the index when the workspace is cleared or signed out.
 */

const MAGIC = [0x4e, 0x53, 0x53, 0x45] // "NSSE"
const IV_BYTES = 12

function subtle(): SubtleCrypto {
  const c = (globalThis as { crypto?: Crypto }).crypto
  if (!c || !c.subtle) throw new Error('Web Crypto is not available')
  return c.subtle
}

/** A new random 256-bit key, as raw bytes for the app to store */
export function generateIndexKey(): Uint8Array {
  const key = new Uint8Array(32)
  globalThis.crypto.getRandomValues(key)
  return key
}

export function importIndexKey(raw: Uint8Array): Promise<CryptoKey> {
  if (raw.length !== 32) throw new Error('index key must be 32 bytes')
  return subtle().importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function encryptIndex(key: CryptoKey, plain: Uint8Array): Promise<Uint8Array> {
  const iv = new Uint8Array(IV_BYTES)
  globalThis.crypto.getRandomValues(iv)
  const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv }, key, plain as BufferSource))
  const out = new Uint8Array(MAGIC.length + IV_BYTES + cipher.length)
  out.set(MAGIC, 0)
  out.set(iv, MAGIC.length)
  out.set(cipher, MAGIC.length + IV_BYTES)
  return out
}

/** Throws if the data is not an encrypted index or the key is wrong (GCM authentication fails) */
export async function decryptIndex(key: CryptoKey, data: Uint8Array): Promise<Uint8Array> {
  if (data.length < MAGIC.length + IV_BYTES + 16 || MAGIC.some((b, i) => data[i] !== b)) {
    throw new Error('not an encrypted index')
  }
  const iv = data.slice(MAGIC.length, MAGIC.length + IV_BYTES)
  const plain = await subtle().decrypt({ name: 'AES-GCM', iv }, key, data.slice(MAGIC.length + IV_BYTES))
  return new Uint8Array(plain)
}
