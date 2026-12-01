const databaseName = "gim-mobile-engineering-v1";
const storeName = "domains";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
    request.onblocked = () => reject(Error("工程缓存被占用"));
  });
}

export async function clearSemanticCache(scope: string) {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).delete(
        IDBKeyRange.bound([scope, ""], [scope, "\uffff"]),
      );
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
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
  const pending: Array<{ domain: string; identity: string; payload: unknown }> =
    [];
  return {
    reads,
    writes,
    failures,
    async forget(domain: string) {
      const db = await connection;
      if (!db) return;
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          tx.objectStore(storeName).delete([scope, domain]);
        });
      } catch {
        failures.push(domain);
      }
    },
    async load(domain: string, identity: string) {
      const db = await connection;
      if (!db) return;
      try {
        const saved = await new Promise<
          { identity: string; payload: unknown } | undefined
        >((resolve, reject) => {
          const request = db
            .transaction(storeName)
            .objectStore(storeName)
            .get([scope, domain]);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        if (saved?.identity === identity) {
          reads.push(domain);
          return saved.payload;
        }
      } catch {
        failures.push(domain);
      }
    },
    async save(domain: string, identity: string, payload: unknown) {
      pending.push({ domain, identity, payload });
    },
    async flush() {
      const db = await connection;
      while (pending.length) {
        const { domain, identity, payload } = pending.shift()!;
        if (!db) {
          failures.push(domain);
          continue;
        }
        try {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(storeName, "readwrite");
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            tx.objectStore(storeName).put({ identity, payload }, [
              scope,
              domain,
            ]);
          });
          writes.push(domain);
        } catch {
          failures.push(domain);
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    },
    async close() {
      (await connection)?.close();
    },
  };
}
