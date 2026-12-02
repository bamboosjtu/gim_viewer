import type { DevProbeData } from "./devProbeTypes";

export interface LoadedDevProbe extends DevProbeData {
  dispose(): void;
}

/** Takes ownership of the input buffer. Each request has a dedicated, cancellable Worker. */
export function loadDevProbe(
  input: ArrayBuffer,
  name: string,
  signal?: AbortSignal,
): Promise<LoadedDevProbe> {
  return new Promise((resolve, reject) => {
    const cancelled = () => new DOMException("已取消 DEV 探针", "AbortError");
    if (signal?.aborted) {
      reject(cancelled());
      return;
    }
    const worker = import.meta.env.DEV
      ? new Worker(new URL("./devProbe.worker.ts", import.meta.url), {
          type: "module",
        })
      : new Worker(new URL("./devProbe.worker.ts", import.meta.url));
    const stop = () => {
      signal?.removeEventListener("abort", abort);
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      worker.terminate();
    };
    const abort = () => {
      stop();
      reject(cancelled());
    };
    worker.onerror = (event) => {
      stop();
      reject(new Error(name + ": " + event.message));
    };
    worker.onmessageerror = () => {
      stop();
      reject(new Error(name + ": 无法传输几何"));
    };
    worker.onmessage = (
      event: MessageEvent<{ result?: DevProbeData; error?: string }>,
    ) => {
      stop();
      const data = event.data.result;
      if (!data) {
        reject(new Error(name + ": " + event.data.error));
        return;
      }
      resolve({
        ...data,
        dispose() {
          data.parts.length = 0;
        },
      });
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      worker.postMessage(input, [input]);
    } catch (error) {
      stop();
      reject(error);
    }
  });
}
