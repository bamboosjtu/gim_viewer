import { doorSill } from '../../../viewer/patrol/doorPassage.js';
import { Box3, Vector3, Matrix4 } from 'three';
import type { PatrolSource } from '../../../viewer/patrol/navigationQueryPort.js';
import type { NavigationProduct } from '../../../viewer/patrol/ifcNavigationSource.js';
import type { IfcRegionalRuntime } from '../../../viewer/ifcRegionalRuntime.js';
import { UnsupportedPatrolSourceError } from '../../../shared/patrolSpatialAsset.js';
const groundType = /^IFC(SLAB|STAIR(FLIGHT)?|RAMP(FLIGHT)?|ROAD|PAVEMENT|SITE|GEOGRAPHICELEMENT)$/;
const groundLabel =
  /楼板|踏步|楼梯|台阶|坡道|路面|道路|广场|站区地面|室外地面|场坪|地坪|平台|\b(stair|floor|road|pavement|landing|ramp)\b/i;

export function appendPatrolProduct(
  sources: PatrolSource[],
  runtime: Pick<IfcRegionalRuntime, 'patrolSource'>,
  path: string,
  id: string,
  product: NavigationProduct,
  bounds: Box3,
  toEngineering: Matrix4,
) {
  const role = walkRole(product);
  if (role === 'decoration') return;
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
      bounds: box,
      matrix: toEngineering,
      // The descriptor comes from IFC placements in Z-up engineering metres.
      // Only web-ifc triangulations and their bounds arrive in Y-up mesh space.
      door: door && { ...door, sourceId },
      approximate: door?.evidence.includes('preview-swing'),
      doorAddress: door ? { path, expressId: product.expressId, parts: indices } : undefined,
      surfaceOnly: !door && role === 'road',
      groundFitting: !door && role === 'ground-fitting',
      support:
        !door &&
        (role === 'road' ||
          groundType.test(product.type) ||
          (product.type === 'IFCBUILDINGELEMENTPROXY' &&
            groundLabel.test(product.label) &&
            !/栏杆|扶手|墙/.test(product.label))),
      load: async (signal) => {
        const result = product.preparedDoor ?? (await mesh(signal));
        const parts = result.parts
          .map((part, partIndex) => ({ part, partIndex }))
          .filter(({ partIndex: i }) => (indices ? indices.includes(i) : !used.has(i)));
        if (!parts.some(({ part }) => part.indices.length))
          throw new UnsupportedPatrolSourceError(sourceId + ': IFC source has no triangles');
        return parts.map((part) => toPatrolPart(part, !!product.preparedDoor));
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
  if (leaves[0]?.motion.assembly === 'door') sources.push(doorSill(id, bounds));
  for (const l of leaves) {
    const leafBox = new Box3(
      new Vector3().fromArray(l.bounds),
      new Vector3().fromArray(l.bounds, 3),
    );
    const leafId = id + '/leaf/' + l.parts[0];
    if (l.motion.assembly?.startsWith('frame/')) sources.push(doorSill(leafId, leafBox));
    add(leafId, leafBox, l.motion, l.parts);
  }
}

export function walkRole(product: NavigationProduct) {
  if (/^IFC(?:WALL|CURTAINWALL|COLUMN|BEAM|RAILING|DOOR|WINDOW)/.test(product.type)) return 'solid';
  // Blender's navigation roles reject proxy openings/frames outright. Treating them
  // as solid adds an invisible blocker beside an opened leaf.
  if (
    product.type === 'IFCBUILDINGELEMENTPROXY' &&
    /门洞|门框|柜门|箱门|cabinet|door[ _]?(?:frame|opening)|门[柱杆]|矩形柱/i.test(product.label)
  )
    return 'decoration';
  // Outdoor roads and terrain supply elevations. Their tessellated solid sides overlap
  // at junctions; kerbs, frame parts, walls and equipment have independent geometry.
  if (
    product.type === 'IFCBUILDINGELEMENTPROXY' &&
    /^(?:重型卡车|卡车|货车|小汽车|轿车|汽车|truck|vehicle|car)(?:[:：_\s（(]|$)/i.test(
      product.label,
    )
  )
    return 'decoration';
  const groundFitting =
    /^(?:电缆沟(?:盖板|弯头)?|(?:单篦|双篦)?雨水口|井盖|化粪池)(?:[:：_\s（(\-]|$)/.test(
      product.label,
    );
  const siteSurface =
    /^IFC(ROAD|PAVEMENT|SITE)$/.test(product.type) ||
    /^(?:道路|站内道路|站区道路|路面|广场|场坪|站区地面|室外地面|road|pavement|site ground)(?:[:：_\s（(]|$)/i.test(
      product.label,
    );
  return siteSurface ? 'road' : groundFitting ? 'ground-fitting' : 'solid';
}

function toPatrolPart(
  {
    part: p,
    partIndex,
  }: { part: import('../../../viewer/ifcObjectFineData.js').ObjectFinePart; partIndex: number },
  retainDoorMesh: boolean,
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
    // A prepared door still needs its original buffer for rendering after this transfer.
    indices: retainDoorMesh ? p.indices.slice() : p.indices,
    matrix: p.matrix,
  };
}
