import {
  readRegionalSemantics as readUnitsAndVoids,
  classifyRegionalOpenings as classifyOpenings,
} from '@gim/gim-primitives/ifcRegionPolicy.js';
import { releaseIfcVector } from './ifcWasmHandles.js';
import {
  ifcLocalMetreBox,
  includeIfcMetreBox,
  composePlacement,
  ifcSourceRestoration,
} from '../gim/geometry/ifcObject.js';
import * as THREE from 'three';
import {
  IFCPROJECT,
  IFCRELVOIDSELEMENT,
  IFCMECHANICALFASTENER,
  IFCFASTENER,
  type IfcAPI,
  type FlatMesh,
} from 'web-ifc';
import { isRegionalConnectionObject } from '../shared/ifcConnectionEvidence.js';
import type { ConnectionEndpointEvidence } from '../gim/connectionEndpoints.js';
// web-ifc returns dynamically shaped STEP rows. Only the fields consumed by these readers are projected.
interface IfcRow {
  type: number;
  GlobalId?: { value: string };
  Name?: { value: string };
}
export interface RegionalObject {
  expressId: number;
  globalId: string;
  ifcType: string;
  name: string;
  bounds: number[];
  /**
   * A conservative source-level classification used only for the incremental
   * connection preview.  It is deliberately optional so cached indexes from
   * older versions remain readable; an absent value means "ordinary asset".
   */
  role?: 'connection';
  /** Undefined is legacy/not collected; [] is a completed supported evidence scan. */
  connectionEndpoints?: ConnectionEndpointEvidence[];
}

export interface OpeningRelation {
  id: number;
  host: number;
  opening: number;
}
export interface RegionalIndex {
  objects: RegionalObject[];
  openingRelations: OpeningRelation[];
  unitScale: number;
  sourceSha256?: string;
}
export function readRegionalSemantics(
  api: IfcAPI,
  model: number,
): Pick<RegionalIndex, 'openingRelations' | 'unitScale'> {
  return readUnitsAndVoids(api, model, IFCRELVOIDSELEMENT, IFCPROJECT);
}
/** Bounds are in web-ifc absolute Y-up metres, exactly like GetFlatMesh output.
 * Shared geometry templates are inspected once, including fastener templates;
 * this index never creates or uploads a fastener render model. */
export class RegionalIndexCollector {
  readonly objects: RegionalObject[] = [];
  private seen = new Set<number>();
  private geometryBoxes = new Map<number, number[]>();
  private sourceInverse?: readonly number[];
  constructor(
    private api: IfcAPI,
    private model: number,
    private normalized = false,
    /** Called only for objects with a conservative connection role. */
    private onConnection?: (object: RegionalObject) => void,
    private connectionEndpoints?: ReadonlyMap<number, ConnectionEndpointEvidence[]>,
  ) {}
  // Consume the importer's unscaled local vertices synchronously. Only six numbers survive.
  geometryBox = (id: number, vertices?: Float32Array): number[] => {
    let box = this.geometryBoxes.get(id);
    if (!box) {
      box = vertices ? ifcLocalMetreBox(vertices) : this.readGeometryBox(id);
      this.geometryBoxes.set(id, box);
    }
    return box;
  };

  private readGeometryBox(id: number) {
    const geometry = this.api.GetGeometry(this.model, id);
    try {
      return ifcLocalMetreBox(
        this.api.GetVertexArray(geometry.GetVertexData(), geometry.GetVertexDataSize()),
      );
    } finally {
      geometry.delete();
    }
  }

  observe = (flat: FlatMesh, row?: Readonly<IfcRow>): void => {
    const id = flat.expressID;
    if (this.seen.has(id)) return;
    this.seen.add(id);
    const entity = row ?? (this.api.GetLine(this.model, id, false) as IfcRow),
      bounds = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    if (!entity.GlobalId?.value) return;
    // web-ifc has already selected its origin before emitting the first mesh.
    this.sourceInverse ??= ifcSourceRestoration(
      this.normalized
        ? {
            kind: 'coordination-applied',
            coordinationMatrix: this.api.GetCoordinationMatrix(this.model),
          }
        : { kind: 'source' },
    );
    if (!this.sourceInverse) return;
    for (let i = 0; i < flat.geometries.size(); i++) {
      const placed = flat.geometries.get(i);
      includeIfcMetreBox(
        bounds,
        this.geometryBox(placed.geometryExpressID),
        composePlacement(this.sourceInverse, placed.flatTransformation),
      );
    }
    if (bounds.every(Number.isFinite)) {
      const object: RegionalObject = {
        expressId: id,
        globalId: String(entity.GlobalId.value),
        ifcType: this.api.GetNameFromTypeCode(entity.type).toUpperCase(),
        name: String(entity.Name?.value ?? ''),
        bounds,
      };
      if (isRegionalConnectionObject(object)) {
        object.role = 'connection';
        if (this.connectionEndpoints?.has(id))
          object.connectionEndpoints = this.connectionEndpoints.get(id);
        this.onConnection?.(object);
      }
      this.objects.push(object);
    }
  };
  finish(semantics: Pick<RegionalIndex, 'openingRelations' | 'unitScale'>): RegionalIndex {
    // Include types omitted by the far importer, including all fasteners.
    // Already observed products return before any entity/vertex reads.
    const observe = (mesh: FlatMesh) => this.observe(mesh);
    if (this.api.GetLineIDsWithType && this.api.StreamMeshes) {
      const missing: number[] = [];
      for (const type of [IFCMECHANICALFASTENER, IFCFASTENER]) {
        const ids = this.api.GetLineIDsWithType(this.model, type);
        try {
          for (let i = 0; i < ids.size(); i++) {
            const id = ids.get(i);
            if (!this.seen.has(id)) missing.push(id);
          }
        } finally {
          releaseIfcVector(ids);
        }
      }
      for (let offset = 0; offset < missing.length; offset += 1024)
        this.api.StreamMeshes(this.model, missing.slice(offset, offset + 1024), observe);
    } else this.api.StreamAllMeshes(this.model, observe);
    this.geometryBoxes.clear();
    return { ...semantics, objects: this.objects };
  }
}
/** Classifies only requested hosts. Unknown representations retain their cuts. */
export function classifyRegionalOpenings(
  api: IfcAPI,
  model: number,
  index: RegionalIndex,
  hosts: Set<number>,
) {
  return classifyOpenings(api, model, index, hosts, THREE.Vector3);
}

interface RegionalTree {
  box: THREE.Box3;
  left?: RegionalTree;
  right?: RegionalTree;
  rows?: { object: RegionalObject; box: THREE.Box3 }[];
}
const regionalQueries = new WeakMap<
  RegionalObject[],
  { matrix: THREE.Matrix4; tree: RegionalTree }
>();
function buildRegionalTree(rows: { object: RegionalObject; box: THREE.Box3 }[]): RegionalTree {
  const box = new THREE.Box3();
  for (const row of rows) box.union(row.box);
  if (rows.length <= 16) return { box, rows };
  const size = box.getSize(new THREE.Vector3());
  const axis = size.x >= size.y && size.x >= size.z ? 'x' : size.y >= size.z ? 'y' : 'z';
  rows.sort((a, b) => a.box.min[axis] + a.box.max[axis] - b.box.min[axis] - b.box.max[axis]);
  const mid = rows.length >>> 1;
  return {
    box,
    left: buildRegionalTree(rows.slice(0, mid)),
    right: buildRegionalTree(rows.slice(mid)),
  };
}
/** Bounds are transformed and indexed once per immutable source frame. */
export function queryRegionalObjects(
  objects: RegionalObject[],
  sourceToViewer: THREE.Matrix4,
  camera: THREE.Camera,
  radius = 30,
): RegionalObject[] {
  let cached = regionalQueries.get(objects);
  if (!cached || !cached.matrix.equals(sourceToViewer)) {
    cached = {
      matrix: sourceToViewer.clone(),
      tree: buildRegionalTree(
        objects.map((object) => ({
          object,
          box: new THREE.Box3(
            new THREE.Vector3(object.bounds[0], object.bounds[1], object.bounds[2]),
            new THREE.Vector3(object.bounds[3], object.bounds[4], object.bounds[5]),
          ).applyMatrix4(sourceToViewer),
        })),
      ),
    };
    regionalQueries.set(objects, cached);
  }
  camera.updateMatrixWorld();
  const position = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
  const candidates: { object: RegionalObject; distance: number }[] = [];
  const visit = (node: RegionalTree) => {
    if (node.box.distanceToPoint(position) > radius || !frustum.intersectsBox(node.box)) return;
    if (node.rows)
      for (const row of node.rows) {
        const distance = row.box.distanceToPoint(position);
        if (distance <= radius && frustum.intersectsBox(row.box))
          candidates.push({ object: row.object, distance });
      }
    else {
      visit(node.left!);
      visit(node.right!);
    }
  };
  visit(cached.tree);
  candidates.sort((a, b) => a.distance - b.distance);
  return candidates.map((row) => row.object);
}
