import {
  beginStationColors,
  type StationColorMode,
} from '@gim/gim-primitives/geometry/stationPalette.js';
import { IfcAPI, type LoaderSettings } from 'web-ifc';
import { createWorkerProbe, sampleWasmCapacity } from '../measurement/workerProbe.js';
import { extractIfcObjectFine, fineTransferList } from './ifcObjectFineData.js';

const api = new IfcAPI();
let model: number | null = null;
type Request = { id: number } & (
  | {
      type: 'open';
      colorMode?: StationColorMode;
      wasm: { path: string; absolute: boolean };
      bytes: Uint8Array;
      webIfcSettings?: LoaderSettings;
    }
  | { type: 'object'; expressId: number; globalId: string }
  | { type: 'properties'; expressId: number }
);
self.onmessage = createWorkerProbe().wrap<Request>(async ({ data }, trace) => {
  try {
    if (data.type === 'open') {
      beginStationColors(data.colorMode ?? 'original');
      if (model !== null) throw new Error('Object worker already open');
      const init = performance.now();
      api.SetWasmPath(data.wasm.path, data.wasm.absolute);
      await trace.measure('ifc.wasm-init', () => api.Init(undefined, true));
      const opened = performance.now();
      model = trace.sync('ifc.open-model', () =>
        api.OpenModel(data.bytes, { ...data.webIfcSettings, COORDINATE_TO_ORIGIN: false }),
      );
      sampleWasmCapacity(trace, api);
      trace.produced({ inputBytes: data.bytes.byteLength });
      trace.reply({
        id: data.id,
        data: {
          initMs: opened - init,
          openMs: performance.now() - opened,
          inputBytes: data.bytes.byteLength,
          wasmHeapBytes: (api.wasmModule as { HEAPU8: Uint8Array }).HEAPU8.byteLength,
        },
      });
    } else if (data.type === 'object') {
      if (model === null) throw new Error('Object worker not open');
      const result = trace.sync('ifc.mesh-extraction', () =>
        extractIfcObjectFine(api, model!, data.expressId, data.globalId),
      );
      sampleWasmCapacity(trace, api);
      trace.produced({ parts: result.parts.length });
      trace.reply({ id: data.id, data: result }, { transfer: fineTransferList(result) });
    } else if (data.type === 'properties') {
      if (model === null) throw new Error('Object worker not open');
      const attributes: unknown = await api.properties.getItemProperties(
          model,
          data.expressId,
          false,
        ),
        propertySets: unknown = await api.properties.getPropertySets(model, data.expressId, true);
      const typeProperties = await api.properties.getTypeProperties(model, data.expressId, true);
      const materials = await api.properties.getMaterialsProperties(
        model,
        data.expressId,
        true,
        true,
      );
      const result: unknown = JSON.parse(
        JSON.stringify(
          { attributes, propertySets, typeProperties, materials },
          (_key, value: unknown) => {
            if (value && typeof value === 'object' && value.constructor?.name === 'NumberHandle') {
              const handle = value as { type: unknown; value: unknown };
              return { type: handle.type, value: handle.value };
            }
            return value;
          },
        ),
      );
      trace.produced();
      trace.reply({ id: data.id, data: result });
    } else throw new Error('Unknown object fine request');
  } catch (error) {
    trace.fail(error);
    self.postMessage({
      id: data.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
