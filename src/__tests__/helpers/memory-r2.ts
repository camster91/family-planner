// In-memory stand-in for the private R2 binding (`env.UPLOADS`) used by D1
// harness route tests. Not a test file (Jest only collects `*.test.ts`).
//
//   const bucket = memoryBucket()
//   const d1 = useD1({ env: { UPLOADS: bucket } })
//
// Implements the `PrivateObjectStore` surface (head/get/put/delete). Each
// method is a jest.fn over the real map, so a test can assert it was never
// reached or make one call fail (`bucket.put.mockRejectedValueOnce(...)`).
// `objects` is the live map; call `clear()` between tests.

export interface MemoryObject {
  bytes: Uint8Array
  contentType?: string
  etag: string
}

let etagSequence = 0

function toBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return new Uint8Array(value)
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0))
  if (typeof value === 'string') return new TextEncoder().encode(value)
  throw new Error('memoryBucket: unsupported put body')
}

export function memoryBucket() {
  const objects = new Map<string, MemoryObject>()
  const head = jest.fn(async (key: string) => {
    const object = objects.get(key)
    return object ? { key, size: object.bytes.byteLength, etag: object.etag, httpMetadata: { contentType: object.contentType } } : null
  })
  const get = jest.fn(async (key: string) => {
    const object = objects.get(key)
    if (!object) return null
    return {
      key,
      size: object.bytes.byteLength,
      etag: object.etag,
      httpMetadata: { contentType: object.contentType },
      body: new Blob([object.bytes as BlobPart]).stream(),
      arrayBuffer: async () => object.bytes.slice().buffer,
    }
  })
  const put = jest.fn(async (key: string, value: unknown, options?: { httpMetadata?: { contentType?: string } }) => {
    objects.set(key, { bytes: toBytes(value), contentType: options?.httpMetadata?.contentType, etag: `etag-${++etagSequence}` })
    return { key }
  })
  const del = jest.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) objects.delete(key)
  })
  return {
    objects,
    head,
    get,
    put,
    delete: del,
    /** Empty the store and clear every mock's recorded calls. */
    clear() {
      objects.clear()
      for (const fn of [head, get, put, del]) fn.mockClear()
    },
  }
}

export type MemoryBucket = ReturnType<typeof memoryBucket>
