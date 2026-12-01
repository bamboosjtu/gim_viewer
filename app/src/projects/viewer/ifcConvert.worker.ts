import { IfcImporter } from "@thatopen/fragments";
import { IfcAPI } from "web-ifc";

// One source conversion per Worker. The importer creates its own IfcAPI
// instances; route them to the exact single-thread WASM bundled by Vite.
self.onmessage = async ({
  data,
}: MessageEvent<{ bytes: ArrayBuffer; wasmUrl: string }>) => {
  const init = IfcAPI.prototype.Init;
  const stream = IfcAPI.prototype.StreamMeshes;
  IfcAPI.prototype.Init = function () {
    return init.call(this, () => data.wasmUrl, true);
  };
  IfcAPI.prototype.StreamMeshes = function (model, ids, consume, scale = true) {
    // web-ifc 0.0.78's browser WASM accepts three arguments on some builds.
    if (this.wasmModule.StreamMeshes.argCount === 3 && scale) {
      this.wasmModule.StreamMeshes(model, ids, consume);
    } else {
      stream.call(this, model, ids, consume, scale);
    }
  };
  try {
    const importer = new IfcImporter();
    importer.webIfcSettings = { COORDINATE_TO_ORIGIN: true };
    const converted = await importer.process({
      bytes: new Uint8Array(data.bytes),
      raw: false,
    });
    const buffer = converted.buffer as ArrayBuffer;
    self.postMessage({ bytes: converted }, { transfer: [buffer] });
  } catch (error) {
    self.postMessage({ error: String(error) });
  } finally {
    IfcAPI.prototype.Init = init;
    IfcAPI.prototype.StreamMeshes = stream;
  }
};
