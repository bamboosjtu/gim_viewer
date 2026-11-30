import type { ReadableReport } from '../../shared/validationReport.js';
export function readValidationReport(
  bytes: ArrayBuffer,
  signal: AbortSignal,
): Promise<ReadableReport> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL('./validationReport.worker.ts', import.meta.url), {
      type: 'module',
    });
    const cleanup = () => {
      worker.terminate();
      signal.removeEventListener('abort', cancel);
    };
    const cancel = () => {
      cleanup();
      reject(new DOMException('旧报告读取已取消', 'AbortError'));
    };
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = (event: MessageEvent<{ report?: ReadableReport; error?: string }>) => {
      cleanup();
      if (event.data.report) resolve(event.data.report);
      else reject(Error(event.data.error ?? '无法读取校验报告'));
    };
    worker.onerror = (event) => {
      cleanup();
      reject(Error(event.message));
    };
    worker.postMessage(bytes, [bytes]);
  });
}
