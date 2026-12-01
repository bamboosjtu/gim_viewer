import { doorSill } from '@gim/patrol-core/doors';
import { Box3, Vector3, Matrix4 } from 'three';
import { ifcWalkRole, type PatrolSource } from '@gim/patrol-core/navigation';
import type { NavigationProduct } from '../../../viewer/patrol/ifcNavigationSource.js';
import type { IfcRegionalRuntime } from '../../../viewer/ifcRegionalRuntime.js';
import { UnsupportedPatrolSourceError } from '@gim/patrol-core/spatial';
export function appendPatrolProduct(
  sources: PatrolSource[],
  runtime: Pick<IfcRegionalRuntime, 'patrolSource'>,
  path: string,
  id: string,
  product: NavigationProduct,
  bounds: Box3,
  toEngineering: Matrix4,
) {
  const role =
    product.door || product.leaves?.length ? 'solid' : ifcWalkRole(product.type, product.label);
  if (role === 'decoration' && !product.windowRole) return;
  const add = (sourceId: string, box: Box3, door: typeof product.door, indices?: number[]) =>
    sources.push({
      id: sourceId,
      sourceIdentity: {
        path,
        expressId: product.expressId,
        globalId: product.globalId,
        ifcType: product.type,
        name: product.label,
      },
      assetKey: 'ifc:' + sourceId,
      residentModel: path,
      windowRole: product.windowRole,
      windowHostId: product.windowRole && product.openingHost,
      bounds: box,
      matrix: toEngineering,
      // The descriptor comes from IFC placements in Z-up engineering metres.
      // Only web-ifc triangulations and their bounds arrive in Y-up mesh space.
      door: door && { ...door, sourceId },
      approximate: door?.evidence.includes('preview-swing'),
      doorAddress: door
        ? { path, expressId: product.expressId, parts: indices, openingHost: product.openingHost }
        : undefined,
      surfaceOnly: !door && role === 'road',
      groundFitting: !door && role === 'ground-fitting',
      stairs: role === 'stairs',
      support: !door && (role === 'road' || role === 'floor' || role === 'stairs'),
      load: async (signal) => {
        const result = product.preparedDoor ?? (await mesh(signal));
        const parts = result.parts
          .map((part, partIndex) => ({ part, partIndex }))
          .filter(({ partIndex: i }) => (indices ? indices.includes(i) : !used.has(i)));
        if (!parts.some(({ part }) => part.indices.length))
          throw new UnsupportedPatrolSourceError(sourceId + ': IFC source has no triangles');
        return parts.map((part) => toPatrolPart(part, !!product.preparedDoor, product.windowRole));
      },
    });
  const leaves = product.leaves ?? [];
  const used = new Set(leaves.flatMap((l) => l.parts));
  // Share one in-flight original-product read across its frame and leaves.
  const fetchMesh = (signal: AbortSignal) => runtime.patrolSource('patrol-mesh', signal, product);
  let pending: ReturnType<typeof fetchMesh> | undefined,
    remaining = leaves.length + Number(!product.allPartsMovable);
  const mesh = async (signal: AbortSignal) => {
    try {
      return await (pending ??= fetchMesh(signal));
    } finally {
      if (--remaining <= 0) pending = undefined;
    }
  };
  if (!product.allPartsMovable) add(id, bounds, product.door);
  if (leaves[0]?.motion.assembly === 'door') sources.push(doorSill(id, bounds, leaves[0].opening));
  for (const l of leaves) {
    const leafBox = new Box3(
      new Vector3().fromArray(l.bounds),
      new Vector3().fromArray(l.bounds, 3),
    );
    const leafId = id + '/leaf/' + l.parts[0];
    if (l.motion.assembly?.startsWith('frame/')) sources.push(doorSill(leafId, leafBox, l.opening));
    add(leafId, leafBox, l.motion, l.parts);
  }
}

function toPatrolPart(
  {
    part: p,
    partIndex,
  }: { part: import('../../../viewer/ifcObjectFineData.js').ObjectFinePart; partIndex: number },
  retainDoorMesh: boolean,
  windowRole?: PatrolSource['windowRole'],
) {
  const positions = new Float32Array(p.vertices.length / 2);
  for (let i = 0; i < positions.length; i += 3)
    positions.set(p.vertices.subarray(i * 2, i * 2 + 3), i);
  return {
    sourcePart: {
      partIndex: p.sourcePartIndex ?? partIndex,
      geometryId: p.geometryId,
      triangles: p.sourceTriangles,
    },
    positions,
    display: windowRole ? { role: windowRole, vertices: p.vertices, color: p.color } : undefined,
    // A prepared door still needs its original buffer for rendering after this transfer.
    indices: retainDoorMesh ? p.indices.slice() : p.indices,
    matrix: p.matrix,
  };
}
