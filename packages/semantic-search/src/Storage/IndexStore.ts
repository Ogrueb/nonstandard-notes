/**
 * Where the encrypted index blob lives. The app uses IndexedDB (it survived app updates and restarts on the test
 * phone); the evaluation in Node can use MemoryIndexStore or a file.
 */
export interface IndexStore {
  load(): Promise<Uint8Array | undefined>
  save(data: Uint8Array): Promise<void>
  clear(): Promise<void>
}

export class MemoryIndexStore implements IndexStore {
  data?: Uint8Array

  async load(): Promise<Uint8Array | undefined> {
    return this.data ? this.data.slice() : undefined
  }

  async save(data: Uint8Array): Promise<void> {
    this.data = data.slice()
  }

  async clear(): Promise<void> {
    this.data = undefined
  }
}

/**
 * One record in an IndexedDB object store. Stays on the page's origin (file:// in the Android app), which is why the
 * app must not switch to WebViewAssetLoader: a new origin would not see this data or the user's existing notes.
 */
export class IndexedDbIndexStore implements IndexStore {
  private db?: Promise<IDBDatabase>

  constructor(
    private readonly databaseName = 'nsn-semantic-search',
    private readonly key = 'index',
    private readonly factory: IDBFactory = indexedDB,
  ) {}

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = new Promise((resolve, reject) => {
        const req = this.factory.open(this.databaseName, 1)
        req.onupgradeneeded = () => req.result.createObjectStore('blobs')
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      })
      this.db.catch(() => (this.db = undefined))
    }
    return this.db
  }

  private async run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open()
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction('blobs', mode)
      const req = op(tx.objectStore('blobs'))
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  }

  async load(): Promise<Uint8Array | undefined> {
    const value = await this.run('readonly', (s) => s.get(this.key) as IDBRequest<ArrayBuffer | undefined>)
    return value ? new Uint8Array(value) : undefined
  }

  async save(data: Uint8Array): Promise<void> {
    const copy = data.slice().buffer
    await this.run('readwrite', (s) => s.put(copy, this.key))
  }

  async clear(): Promise<void> {
    await this.run('readwrite', (s) => s.delete(this.key))
  }

  /** Deletes the whole database, for sign-out or a cleared workspace */
  async destroy(): Promise<void> {
    const db = this.db ? await this.db.catch(() => undefined) : undefined
    db?.close()
    this.db = undefined
    await new Promise<void>((resolve, reject) => {
      const req = this.factory.deleteDatabase(this.databaseName)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  }
}
