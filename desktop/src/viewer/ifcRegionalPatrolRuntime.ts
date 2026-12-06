import { doorTransform, type DoorMotionDescriptor } from '@gim/patrol-core/doors';
import type { GeometrySourceAddress } from '@gim/gim-sdk/geometry';
import * as THREE from 'three';
import { beginIfcGeometryWork } from '../runtime/geometryWorkGate.js';
import { requestObjectRender } from './demandRendering.js';
import type { IfcObjectIdentity } from './ifcObjectIdentity.js';
import type { ObjectFineResult } from './ifcObjectFineData.js';
import { objectFineGroup } from './ifcObjectGeometry.js';
import type { RegionalIndex, RegionalObject } from './ifcRegionalData.js';
import type { WorkerReplies } from './ifcRegionalProtocol.js';
import { acquireRegionalSource, type IfcRegionalWorkerClient } from './ifcRegionalWorkerClient.js';

/** Representation operations the regional runtime lends to patrol requests. */
export interface IfcRegionalPatrolHost {
  readonly index: RegionalIndex;
  readonly root: THREE.Group;
  readonly transform: THREE.Matrix4;
  readonly cacheKey: string;
  readonly worker: IfcRegionalWorkerClient;
  current(): boolean;
  permits(expressId: number): boolean;
  group(expressId: number): THREE.Group | undefined;
  setGroup(expressId: number, group: THREE.Group): void;
  localId(expressId: number): number | undefined;
  finePending(expressId: number): Promise<THREE.Group | undefined> | undefined;
  isFineOwner(expressId: number, owner: 'selection' | symbol): boolean;
  acquireFine(
    object: RegionalObject,
    owner: 'selection' | symbol,
    prepared?: ObjectFineResult,
  ): Promise<THREE.Group | undefined>;
  releaseOwner(expressId: number, owner: 'selection' | symbol): void;
  releaseRepresentation(expressId: number): void;
  refine(object: RegionalObject): Promise<THREE.Group | undefined>;
  fineIdentity(object: RegionalObject): IfcObjectIdentity;
  disposeGroup(group: THREE.Group): void;
  representationChanged(
    object: RegionalObject,
    group: THREE.Group | undefined,
    localId: number | undefined,
  ): Promise<void>;
}

/** Patrol catalog/mesh transport plus the L2 representations a walk owns. */
export class IfcRegionalPatrolRuntime {
  /** Explicit L2 objects remain visible until the user returns to browsing. */
  private objects?: Map<number, RegionalObject>;
  private meshRequests = new Map<number, AbortController>();
  constructor(private readonly host: IfcRegionalPatrolHost) {}
  async patrolSource(
    type: 'patrol-catalog' | 'patrol-mesh',
    signal: AbortSignal,
    object?: { expressId: number; globalId: string },
  ): Promise<WorkerReplies['patrol-catalog'] | ObjectFineResult> {
    const unlock = await acquireRegionalSource();
    try {
      signal.throwIfAborted();
      if (!this.host.current()) throw Error('旧 IFC 工程');
      const release = await beginIfcGeometryWork();
      try {
        signal.throwIfAborted();
        if (!this.host.current()) throw Error('旧 IFC 工程');
        await this.host.worker.open();
        signal.throwIfAborted();
        const cancel = () => this.host.worker.close();
        signal.addEventListener('abort', cancel, { once: true });
        try {
          if (type === 'patrol-catalog') return await this.host.worker.send({ type });
          if (!object) throw Error('Patrol mesh requires an object identity');
          return await this.host.worker.send({
            type,
            expressId: object.expressId,
            globalId: object.globalId,
          });
        } finally {
          signal.removeEventListener('abort', cancel);
        }
      } finally {
        this.host.worker.retain();
        release();
      }
    } finally {
      unlock();
    }
  }
  /** Track one in-flight patrol mesh fetch so releasing its representation aborts it. */
  beginMeshRequest(expressId: number): AbortController {
    const request = new AbortController();
    this.meshRequests.set(expressId, request);
    return request;
  }
  endMeshRequest(expressId: number, request: AbortController): void {
    if (this.meshRequests.get(expressId) === request) this.meshRequests.delete(expressId);
  }
  cancelMeshRequest(expressId: number): void {
    this.meshRequests.get(expressId)?.abort();
    this.meshRequests.delete(expressId);
  }
  cancelMeshRequests(): void {
    for (const request of this.meshRequests.values()) request.abort();
    this.meshRequests.clear();
  }
  async preparePatrolRepresentation(
    mesh: ObjectFineResult,
    signal: AbortSignal,
    kind: 'door' | 'window' | 'window-host',
  ) {
    signal.throwIfAborted();
    const object = this.patrolObject(mesh.expressId);
    if (!object || object.globalId !== mesh.globalId) throw Error('巡视表示与当前 IFC 来源不匹配');
    if (kind === 'window-host') return this.retainPatrolOpening(mesh.expressId, signal, mesh);
    const id = object.expressId,
      owner = Symbol('patrol representation');
    const existing =
      this.host.group(id)?.userData.lod === 2 || this.host.finePending(id) !== undefined;
    const release = () => this.host.releaseOwner(id, owner);
    let restore = release;
    try {
      const group = await this.host.acquireFine(object, owner, mesh);
      signal.throwIfAborted();
      if (!group || !this.host.current() || this.host.group(id) !== group)
        throw Error('门扇表示已变更');
      if (existing) {
        const preview = objectFineGroup(
          mesh,
          this.host.fineIdentity(object),
          this.host.transform,
          this.host.index.sourceSha256 ?? this.host.cacheKey,
          2,
        );
        group.removeFromParent();
        this.host.root.add(preview);
        this.host.setGroup(id, preview);
        preview.userData.approximate = kind === 'door';
        preview.visible = group.visible;
        restore = () => {
          if (this.host.group(id) === preview) {
            this.host.disposeGroup(preview);
            this.host.setGroup(id, group);
            this.host.root.add(group);
            void this.host
              .representationChanged(object, group, this.host.localId(id))
              .catch(() => {});
          } else this.host.disposeGroup(group);
          release();
        };
        await this.host.representationChanged(object, preview, this.host.localId(id));
      } else {
        group.userData.approximate = kind === 'door';
        restore = () => {
          release();
          // Selection made during the walk returns to the source representation.
          if (this.host.group(id) === group && this.host.isFineOwner(id, 'selection')) {
            this.host.releaseRepresentation(id);
            void this.host.refine(object).catch(() => {});
          }
        };
      }
      if (kind === 'window') enableWindowTransparency(this.host.group(id));
      signal.throwIfAborted();
      return restore;
    } catch (error) {
      restore();
      throw error;
    }
  }

  /** Keep the original IFC void visible while its door opens, including on a coarse browse scene. */
  private async retainPatrolOpening(
    hostId: number,
    signal: AbortSignal,
    prepared?: ObjectFineResult,
  ) {
    const host = this.patrolObject(hostId);
    if (!host) throw Error('门洞所属构件不在当前 IFC 目录中');
    const owner = Symbol('patrol opening');
    const release = () => {
      signal.removeEventListener('abort', release);
      this.host.releaseOwner(hostId, owner);
    };
    signal.throwIfAborted();
    signal.addEventListener('abort', release, { once: true });
    try {
      const group = await this.host.acquireFine(host, owner, prepared);
      signal.throwIfAborted();
      if (!group || !this.host.current()) throw Error('门洞的原始几何暂不可用');
      signal.removeEventListener('abort', release);
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  /** Bind only the current patrol representation. Every frame starts at the original closed pose. */
  async bindPatrolDoor(
    id: number,
    leaves: ReadonlyArray<{ door: DoorMotionDescriptor; parts?: readonly number[] }>,
    frame: THREE.Matrix4,
    signal: AbortSignal,
    openingHost?: number,
  ) {
    const pending = this.host.finePending(id);
    if (pending) await pending;
    const group = this.host.group(id);
    signal.throwIfAborted();
    if (!group || !this.host.permits(id) || !this.host.root.visible) throw Error('门扇表示不可用');
    group.updateWorldMatrix(true, false);
    const parent = (group.parent?.matrixWorld ?? new THREE.Matrix4()).clone();
    const poses = leaves.flatMap(({ door, parts }) => {
      const nodes = parts
        ? group.children.filter((n) =>
            parts.includes(
              Number(
                (n.userData.geometrySourceAddress as GeometrySourceAddress | undefined)?.partIndex,
              ),
            ),
          )
        : [group];
      if (!nodes.length || (parts && nodes.length !== parts.length))
        throw Error('门扇部件表示不完整');
      const local = (parts ? group.matrixWorld : parent).clone().invert().multiply(frame);
      const inverse = local.clone().invert();
      return nodes.map((node) => ({ node, door, local, inverse, original: node.matrix.clone() }));
    });
    const pose = (eased: number) => {
      if (this.host.group(id) !== group) return;
      for (const { node, door, local, inverse, original } of poses) {
        node.matrix
          .copy(local)
          .multiply(doorTransform(door, door.openAngle * eased))
          .multiply(inverse)
          .multiply(original);
        node.matrixWorldNeedsUpdate = true;
      }
      group.updateMatrixWorld(true);
      requestObjectRender(group);
    };
    const release =
      openingHost === undefined ? undefined : await this.retainPatrolOpening(openingHost, signal);
    if (this.host.group(id) !== group || signal.aborted) {
      release?.();
      throw Error('门扇表示已变更');
    }
    return {
      pose,
      close: () => {
        pose(0);
        release?.();
      },
    };
  }
  private patrolObject(id: number) {
    this.objects ??= new Map(this.host.index.objects.map((o) => [o.expressId, o]));
    return this.objects.get(id);
  }
}

function enableWindowTransparency(group: THREE.Group | undefined) {
  if (!group) return;
  for (const child of group.children) {
    if (!(child instanceof THREE.Mesh)) continue;
    const materials = Array.isArray(child.material) ? child.material : [child.material];
    for (const mat of materials as THREE.Material[]) if (mat.transparent) mat.depthWrite = false;
  }
  requestObjectRender(group);
}
