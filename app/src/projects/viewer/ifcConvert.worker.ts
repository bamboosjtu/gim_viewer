import { IfcImporter } from "@thatopen/fragments";
import { IfcAPI, IFCFASTENER, IFCMECHANICALFASTENER } from "web-ifc";
import { omitIfcOpeningRelations } from "@gim/gim-primitives/ifcOpeningPolicy.js";

// One source conversion per Worker. The importer creates its own IfcAPI
// instances; route them to the exact single-thread WASM bundled by Vite.
self.onmessage = async ({
  data,
}: MessageEvent<{ bytes: ArrayBuffer; wasmUrl: string }>) => {
  const init = Object.getOwnPropertyDescriptor(IfcAPI.prototype, "Init")!
    .value as IfcAPI["Init"];
  const stream = Object.getOwnPropertyDescriptor(
    IfcAPI.prototype,
    "StreamMeshes",
  )!.value as IfcAPI["StreamMeshes"];
  IfcAPI.prototype.Init = function () {
    return init.call(this, () => data.wasmUrl, true);
  };
  IfcAPI.prototype.StreamMeshes = function (model, ids, consume, scale = true) {
    // web-ifc 0.0.78's browser WASM accepts three arguments on some builds.
    const wasm = this.wasmModule as {
      StreamMeshes: IfcAPI["StreamMeshes"] & { argCount?: number };
    };
    if (wasm.StreamMeshes.argCount === 3 && scale) {
      wasm.StreamMeshes(model, ids, consume);
    } else {
      stream.call(this, model, ids, consume, scale);
    }
  };
  try {
    const importer = new IfcImporter();
    importer.webIfcSettings = {
      COORDINATE_TO_ORIGIN: true,
      CIRCLE_SEGMENTS: 6,
    };
    // Keep addresses for near fasteners in the far artifact; visibility is owned by the LOD layer.
    importer.classes.elements.add(IFCFASTENER);
    importer.classes.elements.add(IFCMECHANICALFASTENER);
    const bytes = new Uint8Array(data.bytes);
    omitIfcOpeningRelations(bytes);
    const converted = await importer.process({
      bytes,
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
