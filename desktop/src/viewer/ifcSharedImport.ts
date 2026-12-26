import type { ProcessData } from '@thatopen/fragments';
import { stationIfcMesh } from '@gim/gim-primitives/geometry/ifcStationPalette.js';
import { IfcAPI, type LoaderSettings, type FlatMesh, type IfcLineObject } from 'web-ifc';

// Private bindings of the pinned web-ifc ABI used by Fragments' borrowed readers.
const sharedFields = [
  'wasmModule',
  'modelSchemaList',
  'modelSchemaNameList',
  'ifcGuidMap',
  'deletedLines',
] as const;
interface SharedBindings extends Record<(typeof sharedFields)[number], unknown> {
  CreateSettings(settings?: LoaderSettings): unknown;
}
const sharedBindings = (api: IfcAPI) => api as unknown as SharedBindings;
/** Scoped to a single conversion Worker. Installed Fragments creates separate
 * geometry/property APIs and offers no public parsed-model input. Borrow only
 * the exact same source/settings; restore prototypes before disposing owner. */
export async function withSharedIfcImport<T>(
  owner: IfcAPI,
  model: number,
  bytes: Uint8Array,
  settings: LoaderSettings,
  observe: (mesh: FlatMesh, entity: Readonly<IfcLineObject>) => void,
  run: () => Promise<T>,
): Promise<T> {
  if (model !== 0) throw Error('Installed Fragments requires IFC model 0');
  const proto = IfcAPI.prototype;
  const patched = [
    'Init',
    'OpenModel',
    'Dispose',
    'CloseModel',
    'GetLine',
    'StreamMeshes',
  ] as const;
  const original = Object.getOwnPropertyDescriptors(proto);
  const read = original.GetLine.value!,
    stream = original.StreamMeshes.value!;
  const borrowed = new WeakSet<IfcAPI>(),
    rows = new Map<number, IfcLineObject>();
  const ownerBindings = sharedBindings(owner);
  const signature = JSON.stringify(ownerBindings.CreateSettings(settings));
  proto.Init = async function () {
    if (this === owner) throw Error('Shared IFC owner is already initialized');
    const borrower = sharedBindings(this);
    for (const key of sharedFields) borrower[key] = ownerBindings[key];
    borrowed.add(this);
    return Promise.resolve();
  };
  proto.OpenModel = function (input, requested) {
    if (
      !borrowed.has(this) ||
      input !== bytes ||
      JSON.stringify(ownerBindings.CreateSettings(requested)) !== signature
    )
      throw Error('Shared IFC import source/settings mismatch');
    return model;
  };
  proto.Dispose = function () {
    if (!borrowed.has(this)) throw Error('Shared IFC owner cannot be disposed by importer');
  };
  proto.CloseModel = function (id) {
    if (!borrowed.has(this) || id !== model) throw Error('Unexpected shared IFC close');
  };
  proto.GetLine = function (id, expressId, ...args) {
    if (id === model && !args.some(Boolean) && rows.has(expressId))
      return { ...rows.get(expressId) };
    return read.call(this, id, expressId, ...args) as IfcLineObject;
  };
  proto.StreamMeshes = function (id, ids, callback, scale = true) {
    if (id !== model || !borrowed.has(this)) throw Error('Unexpected shared IFC stream');
    stream.call(
      this,
      id,
      ids,
      (mesh, index, total) => {
        let entity = rows.get(mesh.expressID);
        if (!entity) {
          entity = (read.call(owner, model, mesh.expressID, false) ?? {}) as IfcLineObject;
          rows.set(mesh.expressID, entity);
          if (rows.size > 2048) rows.delete(rows.keys().next().value!);
        }
        // Internal readers only inspect the row. The importer still receives its own copy.
        callback(stationIfcMesh(this, model, mesh, false, entity), index, total);
        // The synchronous shell reader has supplied any available local bounds.
        observe(mesh, entity);
      },
      scale,
    );
  };
  try {
    return await run();
  } finally {
    for (const name of patched) Object.defineProperty(proto, name, original[name]);
    rows.clear();
  }
}

/** Both Fragments loaders and the cache consume zlib-wrapped bytes.
 * Finish borrowing the model before starting asynchronous compression. */
export async function importBimFragments(
  bytes: Uint8Array,
  progress: (value: number) => void,
  run: (options: ProcessData) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'function') return run({ bytes, progressCallback: progress });

  const raw = await run({
    bytes,
    raw: true,
    progressCallback: (value) => {
      if (value < 1) progress(value);
    },
  });
  let packed: Uint8Array;
  try {
    const source = new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        controller.enqueue(raw as Uint8Array<ArrayBuffer>);
        controller.close();
      },
    });
    const stream = source.pipeThrough(new CompressionStream('deflate'));
    packed = new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    // A stream may fail after conversion. Compress the same bytes without reopening the IFC.
    const { deflate } = await import('pako');
    packed = deflate(raw);
  }
  progress(1);
  return packed;
}
