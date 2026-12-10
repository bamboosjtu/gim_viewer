import { setTimeout as delay } from 'node:timers/promises';

const retryable = new Set(['ENOENT', 'EBUSY', 'EPERM', 'EACCES']);

/** Edge may still hold the file's Windows sharing lock while publishing its port. */
export async function waitForDevToolsPort(readPortFile, attempts = 100, intervalMs = 100) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const contents = await readPortFile();
      const firstLine = /^([1-9]\d{0,4})\r?\n/.exec(contents);
      if (firstLine && Number(firstLine[1]) <= 65535) return Number(firstLine[1]);
    } catch (error) {
      if (!retryable.has(error.code)) throw error;
      lastError = error;
    }
    if (attempt + 1 < attempts) await delay(intervalMs);
  }
  throw Error('Owned Edge did not publish a valid DevToolsActivePort', { cause: lastError });
}
