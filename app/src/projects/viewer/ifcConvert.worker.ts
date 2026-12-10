import { IfcImporter } from "@thatopen/fragments";
import {
  beginStationColors,
  type StationColorMode,
} from "@gim/gim-primitives/geometry/stationPalette.js";
import { stationIfcMesh } from "@gim/gim-primitives/geometry/ifcStationPalette.js";
import { IfcAPI, IFCFASTENER, IFCMECHANICALFASTENER } from "web-ifc";
import { omitIfcOpeningRelations } from "@gim/gim-primitives/ifcOpeningPolicy.js";

// One source conversion per Worker. The importer creates its own IfcAPI
// instances; route them to the exact single-thread WASM bundled by Vite.
self.onmessage = async ({
  data,
}: MessageEvent<{
  bytes: ArrayBuffer;
  wasmUrl: string;
  colorMode?: StationColorMode;
}>) => {
  beginStationColors(data.colorMode ?? "original");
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
    const callback: typeof consume = (mesh, i, n) =>
      consume(stationIfcMesh(this, model, mesh), i, n);
    // web-ifc 0.0.78's browser WASM accepts three arguments on some builds.
    const wasm = this.wasmModule as {
      StreamMeshes: IfcAPI["StreamMeshes"] & { argCount?: number };
    };
    if (wasm.StreamMeshes.argCount === 3 && scale) {
      wasm.StreamMeshes(model, ids, callback);
    } else {
      stream.call(this, model, ids, callback, scale);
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
