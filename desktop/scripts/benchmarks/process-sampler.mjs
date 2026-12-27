import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
// Take a single role inventory on the owned browser connection. Propagate
// roles only to instances alive on both sides of the CDP response.
export async function readProcessRoles(browser, before) {
  if (!browser || !before?.processInstances?.length) return;
  try {
    const { processInfo } = await browser.send('SystemInfo.getProcessInfo', {}, undefined, 1500);
    return {
      at: performance.now(),
      before: new Map(before.processInstances),
      types: new Map(processInfo.map(({ id, type }) => [id, type])),
    };
  } catch {
    // Older runtimes can still provide exact process counters.
    return;
  }
}

export function attachProcessRoles(samples, root, roles) {
  const after = roles && samples.find((row) => row.controllerReceivedMs >= roles.at);
  const births = new Map(after?.processInstances);
  for (const row of samples) {
    if (row.availability !== 'available' || !row.privateByPid || !row.processInstances) continue;
    const parts = {};
    let sum = 0;
    for (const [pid, born] of row.processInstances) {
      const bytes = row.privateByPid[pid];
      if (!Number.isSafeInteger(bytes) || bytes < 0) {
        sum = NaN;
        break;
      }
      const stable =
        typeof born === 'string' && roles?.before.get(pid) === born && births.get(pid) === born;
      const type = stable ? roles.types.get(pid) : undefined;
      const role =
        pid === root
          ? 'host'
          : ['browser', 'renderer', 'GPU', 'utility'].includes(type)
            ? type
            : 'unknown';
      parts[role] = (parts[role] ?? 0) + bytes;
      sum += bytes;
    }
    if (sum === row.bytes && row.processInstances.length === row.processCount)
      row.privateByRole = parts;
  }
}

export function startProcessSampler(
  executable,
  ownedChild,
  ownedExecutable,
  env,
  emit,
  diagnostic = false,
) {
  const args = [String(ownedChild.pid), ownedExecutable];
  if (diagnostic) args.push('--diagnostic');
  const child = spawn(executable, args, {
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let ended = false;
  let failures = 0,
    sequence = 0;
  const pending = new Map();
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    try {
      const row = JSON.parse(line);
      const item = { ...row, controllerReceivedMs: performance.now(), clockId: 'native-sampler' };
      emit(item);
      const waiter = pending.get(row.checkpoint);
      if (waiter) {
        clearTimeout(waiter.timer);
        pending.delete(row.checkpoint);
        waiter.resolve(item);
      }
    } catch {
      failures++;
    }
  });
  child.on('error', () => {
    failures++;
  });
  child.stdin.on('error', () => {
    failures++;
  });
  const completion = new Promise((resolve) =>
    child.once('close', () => {
      ended = true;
      lines.close();
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.reject(Error('native-sampler-ended'));
      }
      pending.clear();
      resolve();
    }),
  );
  return {
    checkpoint(name) {
      if (ended || child.stdin.destroyed)
        return Promise.reject(Error('native-sampler-unavailable'));
      return new Promise((resolve, reject) => {
        const key = `${++sequence}:${name}`,
          timer = setTimeout(() => {
            pending.delete(key);
            failures++;
            reject(Error('native-sampler-checkpoint-timeout'));
          }, 5000);
        pending.set(key, { resolve, reject, timer });
        child.stdin.write(key + '\n');
      });
    },
    async stop() {
      if (!ended && !child.stdin.destroyed) child.stdin.end('stop\n');
      const timer = setTimeout(() => {
        if (!ended) child.kill();
      }, 3000);
      await completion;
      clearTimeout(timer);
      return { failures };
    },
  };
}
