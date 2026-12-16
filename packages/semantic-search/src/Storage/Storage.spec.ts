import { decryptIndex, encryptIndex, generateIndexKey, importIndexKey } from './Encryption'
import { decodeSnapshot, encodeSnapshot } from './Snapshot'
import { MemoryIndexStore } from './IndexStore'

describe('Snapshot', () => {
  it('round-trips header and vectors', () => {
    const vectors = Float32Array.from([0.5, -1.25, 3e-7])
    const data = encodeSnapshot({ hello: 'wörld' }, vectors)
    const out = decodeSnapshot<{ hello: string }>(data)
    expect(out.header).toEqual({ hello: 'wörld' })
    expect([...out.vectors]).toEqual([...vectors])
  })

  it('reads a snapshot at an unaligned offset', () => {
    const data = encodeSnapshot({ a: 1 }, Float32Array.from([1, 2]))
    const shifted = new Uint8Array(data.length + 1)
    shifted.set(data, 1)
    expect([...decodeSnapshot(shifted.subarray(1)).vectors]).toEqual([1, 2])
  })

  it('rejects other data', () => {
    expect(() => decodeSnapshot(new Uint8Array([1, 2, 3]))).toThrow('not an index snapshot')
    const bad = encodeSnapshot({}, new Float32Array())
    bad[4] = 9
    expect(() => decodeSnapshot(bad)).toThrow('unsupported')
    const cut = encodeSnapshot({ long: 'x'.repeat(50) }, new Float32Array()).slice(0, 20)
    expect(() => decodeSnapshot(cut)).toThrow('truncated')
  })
})

describe('Encryption', () => {
  it('encrypts and decrypts, and leaves no plain text', async () => {
    const key = await importIndexKey(generateIndexKey())
    const plain = new TextEncoder().encode('secret note words secret note words')
    const enc = await encryptIndex(key, plain)
    expect(Buffer.from(enc).includes(Buffer.from('secret'))).toBe(false)
    expect(new TextDecoder().decode(await decryptIndex(key, enc))).toBe('secret note words secret note words')
  })

  it('fails with the wrong key or tampered data', async () => {
    const key = await importIndexKey(generateIndexKey())
    const other = await importIndexKey(generateIndexKey())
    const enc = await encryptIndex(key, new Uint8Array([1, 2, 3]))
    await expect(decryptIndex(other, enc)).rejects.toBeDefined()
    enc[enc.length - 1] ^= 1
    await expect(decryptIndex(key, enc)).rejects.toBeDefined()
    await expect(decryptIndex(key, new Uint8Array(10))).rejects.toThrow('not an encrypted index')
    expect(() => importIndexKey(new Uint8Array(16))).toThrow()
  })
})

describe('MemoryIndexStore', () => {
  it('stores copies', async () => {
    const s = new MemoryIndexStore()
    expect(await s.load()).toBeUndefined()
    const d = new Uint8Array([1, 2])
    await s.save(d)
    d[0] = 9
    expect([...((await s.load()) as Uint8Array)]).toEqual([1, 2])
    await s.clear()
    expect(await s.load()).toBeUndefined()
  })
})
