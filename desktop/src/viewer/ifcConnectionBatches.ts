import { stationIfcMesh } from '@gim/gim-primitives/geometry/ifcStationPalette.js';
import { releaseIfcVector, releaseIfcFlatMesh } from './ifcWasmHandles.js';
/** Shared limits for the incremental IFC connection preview protocol. */
export const IFC_CONNECTION_BATCH_MAX_OBJECTS = 128;
export const IFC_CONNECTION_BATCH_MAX_BYTES = 4 * 1024 * 1024;

import { ifcSourceRestoration, composePlacement } from '../gim/geometry/ifcObject.js';
import { logger } from '../utils/logger.js';
import type { IfcAPI } from 'web-ifc';
import {
  isRegionalConnectionObject,
  CONNECTION_IFC_TYPES,
} from '../shared/ifcConnectionEvidence.js';
import type { RegionalObject } from './ifcRegionalData.js';
import {
  validEndpointEvidence,
  type ConnectionEndpointEvidence,
} from '../gim/connectionEndpoints.js';

export interface ConnectionMeshChunk {
  object: RegionalObject;
  part: number;
  chunk: number;
  /** Interleaved source position/normal, triangle order unchanged. */
  vertices: Float32Array;
  matrix: number[];
  color: number[];
  objectComplete: boolean;
}
export interface ConnectionGeometryBatch {
  sequence: number;
  objects: RegionalObject[];
  chunks?: ConnectionMeshChunk[];
  bytes: number;
  final: boolean;
}
/** Conservative transport accounting includes UTF-16 metadata, matrices and
 * object overhead as well as the owned vertex buffer. */
export function connectionChunkBytes(chunk: ConnectionMeshChunk): number {
  return (
    chunk.vertices.byteLength +
    512 +
    2 * (chunk.object.globalId.length + chunk.object.ifcType.length + chunk.object.name.length) +
    (chunk.object.connectionEndpoints
      ? 2 * JSON.stringify(chunk.object.connectionEndpoints).length
      : 0)
  );
}
export const CONNECTION_GEOMETRY_VERSION = 'connection-mesh-v1';

function connectionRow(api: IfcAPI, model: number, id: number) {
  const entity = api.GetLine(model, id, false) as {
    GlobalId?: { value: string };
    Name?: { value: string };
    type: number;
  };
  const object: RegionalObject = {
    expressId: id,
    globalId: String(entity.GlobalId?.value ?? ''),
    ifcType: api.GetNameFromTypeCode(entity.type).toUpperCase(),
    name: String(entity.Name?.value ?? ''),
    bounds: [],
  };
  return { entity, object };
}
/** OpenModel is still a prerequisite. Read source entity evidence first, then
 * extract conductors before the ordinary Fragments importer starts. Each
 * transferred chunk owns at most 256 KiB. Send the first chunk immediately,
 * then amortize consumption acknowledgements in bounded multi-chunk batches. */
export async function streamConnectionGeometry(
  api: IfcAPI,
  model: number,
  normalized: boolean,
  emit: (batch: ConnectionGeometryBatch) => Promise<void>,
  options: {
    onlyIds?: ReadonlySet<number>;
    skipIds?: ReadonlySet<number>;
    startSequence?: number;
    initialObjectCount?: number;
    connectionEndpoints?: ReadonlyMap<number, ConnectionEndpointEvidence[]>;
  } = {},
): Promise<{ objectCount: number; sequence: number; failedObjects: number[] }> {
  const ids = new Set<number>();
  for (const type of [...CONNECTION_IFC_TYPES, 'IFCBUILDINGELEMENTPROXY']) {
    const code = api.GetTypeCodeFromName(type);
    if (!code) continue;
    const rows = api.GetLineIDsWithType(model, code);
    try {
      for (let i = 0; i < rows.size(); i++) ids.add(rows.get(i));
    } finally {
      releaseIfcVector(rows);
    }
  }
  let sequence = options.startSequence ?? 0,
    objectCount = options.initialObjectCount ?? 0;
  let pendingChunks: ConnectionMeshChunk[] = [],
    pendingBytes = 0;
  let pendingObjects = new Map<number, RegionalObject>();
  const flush = async (): Promise<void> => {
    if (!pendingChunks.length) return;
    const batch = {
      sequence: sequence++,
      objects: [...pendingObjects.values()],
      chunks: pendingChunks,
      bytes: pendingBytes,
      final: false,
    };
    pendingChunks = [];
    pendingBytes = 0;
    pendingObjects = new Map();
    await emit(batch);
  };
  const enqueue = async (chunk: ConnectionMeshChunk): Promise<void> => {
    const bytes = connectionChunkBytes(chunk);
    if (bytes > IFC_CONNECTION_BATCH_MAX_BYTES)
      throw Error(`Connection metadata exceeds batch quota: ${chunk.object.expressId}`);
    if (
      pendingBytes + bytes > IFC_CONNECTION_BATCH_MAX_BYTES ||
      (!pendingObjects.has(chunk.object.expressId) &&
        pendingObjects.size === IFC_CONNECTION_BATCH_MAX_OBJECTS)
    )
      await flush();
    pendingChunks.push(chunk);
    pendingBytes += bytes;
    pendingObjects.set(chunk.object.expressId, chunk.object);
    if (sequence === 0 || pendingBytes === IFC_CONNECTION_BATCH_MAX_BYTES) await flush();
  };
  const failedObjects: number[] = [];
  let inverse: readonly number[] | undefined;
  for (const id of [...ids].sort((a, b) => a - b)) {
    if ((options.onlyIds && !options.onlyIds.has(id)) || options.skipIds?.has(id)) continue;
    try {
      const { entity, object } = connectionRow(api, model, id);
      if (!object.globalId || !isRegionalConnectionObject(object)) continue;
      if (options.connectionEndpoints?.has(id))
        object.connectionEndpoints = options.connectionEndpoints.get(id);
      const flat = api.GetFlatMesh(model, id);
      try {
        const view = stationIfcMesh(api, model, flat, true, entity);
        inverse ??= ifcSourceRestoration(
          normalized
            ? { kind: 'coordination-applied', coordinationMatrix: api.GetCoordinationMatrix(model) }
            : { kind: 'source' },
        );
        if (!inverse) throw Error('Invalid IFC coordination matrix');
        let emitted = false;
        for (let part = 0; part < flat.geometries.size(); part++) {
          const placed = view.geometries.get(part);
          const geometry = api.GetGeometry(model, placed.geometryExpressID);
          try {
            // Public web-ifc accessors copy from byte pointers. Read this chunk's
            // indices and referenced vertex range. Non-local indices may still
            // span the whole mesh. Owned copies survive consumption waits/growth.
            const count = geometry.GetIndexDataSize();
            const trianglesPerChunk = 3072;
            for (let start = 0, chunk = 0; start < count; start += trianglesPerChunk * 3, chunk++) {
              const end = Math.min(count, start + trianglesPerChunk * 3);
              if ((end - start) % 3) throw Error(`Invalid connection triangles: ${id}`);
              const indices = api.GetIndexArray(
                geometry.GetIndexData() + start * Uint32Array.BYTES_PER_ELEMENT,
                end - start,
              );
              if (indices.length !== end - start) throw Error(`Invalid connection indices: ${id}`);
              let first = Infinity,
                last = -Infinity;
              for (const index of indices) {
                first = Math.min(first, index);
                last = Math.max(last, index);
              }
              if (last * 6 + 6 > geometry.GetVertexDataSize())
                throw Error(`Invalid connection index: ${id}`);
              const floats = (last - first + 1) * 6;
              const source = api.GetVertexArray(
                geometry.GetVertexData() + first * 6 * Float32Array.BYTES_PER_ELEMENT,
                floats,
              );
              if (source.length !== floats) throw Error(`Invalid connection vertices: ${id}`);
              const vertices = new Float32Array((end - start) * 6);
              for (let index = 0; index < indices.length; index++) {
                const offset = (indices[index] - first) * 6;
                const target = index * 6;
                const x = source[offset],
                  y = source[offset + 1],
                  z = source[offset + 2];
                const nx = source[offset + 3],
                  ny = source[offset + 4],
                  nz = source[offset + 5];
                // Six finite Float32 values cannot overflow a Number sum. Check
                // referenced vertices only, without per-corner subarray objects
                // or a second callback pass over the expanded triangle buffer.
                if (!Number.isFinite(x + y + z + nx + ny + nz))
                  throw Error(`Non-finite connection geometry: ${id}`);
                vertices[target] = x;
                vertices[target + 1] = y;
                vertices[target + 2] = z;
                vertices[target + 3] = nx;
                vertices[target + 4] = ny;
                vertices[target + 5] = nz;
              }
              const matrix = composePlacement(inverse, placed.flatTransformation);
              const color = [placed.color.x, placed.color.y, placed.color.z, placed.color.w];
              const payload: ConnectionMeshChunk = {
                object,
                part,
                chunk,
                vertices,
                matrix,
                color,
                objectComplete: false,
              };
              await enqueue(payload);
              emitted = true;
            }
          } finally {
            geometry.delete();
          }
        }
        if (emitted) {
          await enqueue({
            object,
            part: -1,
            chunk: 0,
            vertices: new Float32Array(),
            matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            color: [1, 1, 1, 1],
            objectComplete: true,
          });
          objectCount++;
        }
      } finally {
        releaseIfcFlatMesh(flat);
      }
    } catch (error) {
      failedObjects.push(id);
      logger.warn('[IFC connection source]', id, String(error));
    }
  }
  await flush();
  await emit({ sequence: sequence++, objects: [], chunks: [], bytes: 0, final: true });
  return { objectCount: failedObjects.length ? -1 : objectCount, sequence, failedObjects };
}

export interface ConnectionGeometryArtifact {
  version: typeof CONNECTION_GEOMETRY_VERSION;
  batches: ConnectionGeometryBatch[];
  complete: { objectCount: number; sequence: number };
}
/** A receipt is published only for contiguous, final, complete source objects. */
export function validConnectionArtifact(
  value: ConnectionGeometryArtifact | null,
): value is ConnectionGeometryArtifact {
  if (
    !value ||
    value.version !== CONNECTION_GEOMETRY_VERSION ||
    !Array.isArray(value.batches) ||
    !value.batches.length
  )
    return false;
  const ids = new Set<number>(),
    complete = new Set<number>(),
    chunks = new Set<string>();
  for (let index = 0; index < value.batches.length; index++) {
    const batch = value.batches[index];
    if (
      !batch ||
      batch.sequence !== index ||
      batch.final !== (index === value.batches.length - 1) ||
      !Array.isArray(batch.chunks) ||
      !Array.isArray(batch.objects) ||
      batch.objects.length > IFC_CONNECTION_BATCH_MAX_OBJECTS
    )
      return false;
    let bytes = 0;
    for (const chunk of batch.chunks) {
      if (
        !chunk ||
        !chunk.object ||
        !Number.isInteger(chunk.object.expressId) ||
        typeof chunk.object.globalId !== 'string' ||
        typeof chunk.object.ifcType !== 'string' ||
        typeof chunk.object.name !== 'string' ||
        (chunk.object.connectionEndpoints !== undefined &&
          !validEndpointEvidence(chunk.object.connectionEndpoints)) ||
        !(chunk.vertices instanceof Float32Array) ||
        chunk.vertices.length % 18 ||
        !chunk.vertices.every(Number.isFinite) ||
        !Array.isArray(chunk.matrix) ||
        chunk.matrix.length !== 16 ||
        !chunk.matrix.every(Number.isFinite) ||
        !Array.isArray(chunk.color) ||
        chunk.color.length !== 4 ||
        !chunk.color.every(Number.isFinite)
      )
        return false;
      const key = `${chunk.object.expressId}:${chunk.part}:${chunk.chunk}`;
      if (chunks.has(key) || !chunk.object.globalId) return false;
      chunks.add(key);
      if (chunk.vertices.length) ids.add(chunk.object.expressId);
      if (chunk.objectComplete) {
        if (!ids.has(chunk.object.expressId)) return false;
        complete.add(chunk.object.expressId);
      }
      bytes += connectionChunkBytes(chunk);
    }
    if (bytes !== batch.bytes || bytes > IFC_CONNECTION_BATCH_MAX_BYTES) return false;
  }
  return (
    value.complete?.sequence === value.batches.length &&
    value.complete.objectCount === ids.size &&
    ids.size === complete.size
  );
}
