import { stationColorMode } from "@gim/gim-primitives/geometry/stationPalette.js";
import wasmAsset from "web-ifc/web-ifc.wasm?url";
import converter from "./ifcConvert.worker.ts?worker&url";

export async function convertIfcSource(
  bytes: ArrayBuffer,
  signal: AbortSignal,
) {
  return (await runIfcWorker<{ bytes: Uint8Array }>(converter, bytes, signal))
    .bytes;
}

export function runIfcWorker<T>(
  url: string,
  bytes: ArrayBuffer,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const aborted = () => new DOMException("IFC load cancelled", "AbortError");
    if (signal.aborted) return reject(aborted());
    const worker = new Worker(url);
    const close = () => {
      signal.removeEventListener("abort", cancel);
      worker.terminate();
    };
    const cancel = () => {
      close();
      reject(aborted());
    };
    signal.addEventListener("abort", cancel, { once: true });
    worker.onmessage = (event: MessageEvent<{ error?: string } & T>) => {
      close();
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data);
    };
    worker.onerror = (event) => {
      close();
      reject(new Error(event.message || "IFC Worker failed"));
    };
    worker.onmessageerror = () => {
      close();
      reject(new Error("IFC Worker reply could not be read"));
    };
    try {
      worker.postMessage(
        {
          bytes,
          wasmUrl: new URL(wasmAsset, document.baseURI).href,
          colorMode: stationColorMode(),
        },
        [bytes],
      );
    } catch (error) {
      close();
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
