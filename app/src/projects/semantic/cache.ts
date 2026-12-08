const databaseName = "gim-mobile-engineering-v1";
const storeName = "domains";
type CacheEntry = { domain: string; identity: string; payload: unknown };

function put(
  db: IDBDatabase,
  key: string[],
  value: { identity: string; payload: unknown },
) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? Error("缓存写入已中止"));
    tx.objectStore(storeName).put(value, key);
  }).then(
    () => true,
    () => false,
  );
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error ?? Error("无法打开工程缓存"));
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => reject(Error("工程缓存被占用"));
  });
}

function readDomain(db: IDBDatabase, key: string[]) {
  return new Promise<{ identity: string; payload: unknown } | undefined>(
    (resolve, reject) => {
      const request = db.transaction(storeName).objectStore(storeName).get(key);
      request.onsuccess = () =>
        resolve(
          request.result as { identity: string; payload: unknown } | undefined,
        );
      request.onerror = () => reject(request.error ?? Error("无法读取缓存"));
    },
  );
}

async function listDomains(
  connection: Promise<IDBDatabase | undefined>,
  scope: string,
  prefix: string,
) {
  const db = await connection;
  if (!db) return;
  const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
    const request = db
      .transaction(storeName)
      .objectStore(storeName)
      .getAllKeys(
        IDBKeyRange.bound([scope, prefix], [scope, prefix + "\uffff"]),
      );
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? Error("无法读取缓存键"));
  });
  const domains = new Set<string>();
  for (const key of keys)
    if (Array.isArray(key) && typeof key[1] === "string") domains.add(key[1]);
  return domains;
}

function deleteDomain(db: IDBDatabase, key: string[] | IDBKeyRange) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? Error("缓存删除已中止"));
    tx.objectStore(storeName).delete(key);
  });
}

export async function clearSemanticCache(scope: string) {
  const db = await openDb();
  try {
    await deleteDomain(db, IDBKeyRange.bound([scope, ""], [scope, "\uffff"]));
  } finally {
    db.close();
  }
}

/** Every domain has one replaceable committed value for this immutable source. */
export function createSemanticCache(scope: string) {
  const connection = openDb().catch(() => undefined);
  const reads: string[] = [],
    writes: string[] = [],
    failures: string[] = [];
  const pending: CacheEntry[] = [];
  async function commit(
    db: IDBDatabase,
    { domain, identity, payload }: CacheEntry,
  ) {
    const success = await put(db, [scope, domain], { identity, payload });
    (success ? writes : failures).push(domain);
    return success;
  }
  // IndexedDB captures the value during put(). Keep its commit promise
  // separate so callers can transfer their buffers once it has been staged.
  async function startWrite(
    domain: string,
    identity: string,
    payload: unknown,
  ) {
    const db = await connection;
    if (!db) {
      failures.push(domain);
      return { committed: Promise.resolve(false) };
    }
    return { committed: commit(db, { domain, identity, payload }) };
  }
  return {
    reads,
    writes,
    failures,
    domains: (prefix: string) => listDomains(connection, scope, prefix),
    startWrite,
    async forget(domain: string) {
      const db = await connection;
      if (!db) return;
      try {
        await deleteDomain(db, [scope, domain]);
      } catch {
        failures.push(domain);
      }
    },
    async load(domain: string, identity: string) {
      const db = await connection;
      if (!db) return;
      try {
        const saved = await readDomain(db, [scope, domain]);
        if (saved?.identity === identity) {
          reads.push(domain);
          return saved.payload;
        }
      } catch {
        failures.push(domain);
      }
    },
    save(domain: string, identity: string, payload: unknown) {
      pending.push({ domain, identity, payload });
      return Promise.resolve();
    },
    async flush() {
      const db = await connection;
      while (pending.length) {
        const entry = pending.shift()!;
        if (!db) {
          failures.push(entry.domain);
          continue;
        }
        await commit(db, entry);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    },
    async close() {
      (await connection)?.close();
    },
  };
}
