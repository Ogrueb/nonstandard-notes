/**
 * Binary layout of a stored index (before encryption):
 *   "NSSI" | format version (u32 LE) | header length (u32 LE) | header JSON (UTF-8) | zero padding to 4 bytes |
 *   float32 vectors (LE)
 * The header holds everything but the vectors. No note text is stored: keyword postings are term counts.
 */

const MAGIC = [0x4e, 0x53, 0x53, 0x49] // "NSSI"
export const SNAPSHOT_FORMAT = 1

export function encodeSnapshot(header: unknown, vectors: Float32Array): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(header))
  const headerEnd = 12 + json.length
  const vecStart = Math.ceil(headerEnd / 4) * 4
  const out = new Uint8Array(vecStart + vectors.byteLength)
  out.set(MAGIC, 0)
  const view = new DataView(out.buffer)
  view.setUint32(4, SNAPSHOT_FORMAT, true)
  view.setUint32(8, json.length, true)
  out.set(json, 12)
  for (let i = 0; i < vectors.length; i++) view.setFloat32(vecStart + i * 4, vectors[i], true)
  return out
}

export function decodeSnapshot<H>(data: Uint8Array): { header: H; vectors: Float32Array } {
  if (data.length < 12 || MAGIC.some((b, i) => data[i] !== b)) throw new Error('not an index snapshot')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const format = view.getUint32(4, true)
  if (format !== SNAPSHOT_FORMAT) throw new Error(`unsupported index format ${format}`)
  const len = view.getUint32(8, true)
  if (12 + len > data.length) throw new Error('truncated index snapshot')
  const header = JSON.parse(new TextDecoder().decode(data.subarray(12, 12 + len))) as H
  const vecStart = Math.ceil((12 + len) / 4) * 4
  const count = Math.floor((data.length - vecStart) / 4)
  const vectors = new Float32Array(count)
  for (let i = 0; i < count; i++) vectors[i] = view.getFloat32(vecStart + i * 4, true)
  return { header, vectors }
}
