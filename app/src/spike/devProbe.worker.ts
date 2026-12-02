import { compileDevProbe } from "./devProbeCompile";
import { devProbeTransferList } from "./devProbeTypes";

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = (event: MessageEvent<ArrayBuffer>) => {
  try {
    const result = compileDevProbe(event.data);
    scope.postMessage({ result }, devProbeTransferList(result.parts));
  } catch (error) {
    scope.postMessage({
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
