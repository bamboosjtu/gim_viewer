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

/** Edge may relaunch itself after the original process exits. Shut down
 * through the connection made from our private DevToolsActivePort file. */
export async function closeOwnedBrowser(socket, timeoutMs = 3000) {
  if (socket?.readyState !== WebSocket.OPEN) return;
  await new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      socket.removeEventListener('close', done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    socket.addEventListener('close', done);
    try {
      // Normal commands use positive ids. Only connection closure confirms exit.
      socket.send(JSON.stringify({ id: 0, method: 'Browser.close' }));
    } catch {
      done();
    }
  });
}
