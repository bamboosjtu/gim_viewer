import { doorTransform, type DoorMotionDescriptor } from '@gim/patrol-core/doors';
import type { InspectorIfcProperties as RegionalProperties } from '../shared/inspectorIfcProperties.js';
import { WorkerRequests } from '../runtime/workerRequests.js';
import { ifcProductAddress } from '../gim/geometry/ifcObject.js';
import { logger } from '../utils/logger.js';
import type { IfcVisibilityModel } from './ifcModelVisibility.js';
import type { RegionalCommand, WorkerReplies, RegionalMessage } from './ifcRegionalProtocol.js';
import { setRenderVisibility, requestObjectRender } from './demandRendering.js';
import measuredWorkerAsset from './ifcRegionalWorker.ts?worker&url';
import { createMeasuredWorker, measurementWorkerUrl } from '../measurement/hostWorker.js';
import { reportBackgroundError } from '../utils/backgroundErrors.js';
import { beginIfcGeometryWork } from '../runtime/geometryWorkGate.js';
import { cameraPoseHub } from './cameraPoseHub.js';
import * as THREE from 'three';
import type { ViewerContext } from './viewerEngine.js';
import type { RegionalIndex, RegionalObject } from './ifcRegionalData.js';
import { queryRegionalObjects } from './ifcRegionalData.js';
import { objectFineGroup, ifcBoundsToViewer } from './ifcObjectGeometry.js';
import type { GeometrySourceAddress } from '@gim/gim-sdk/geometry';
import type { ObjectFineResult } from './ifcObjectFineData.js';
import {
  readIfcLodArtifact,
  readIfcLodArtifacts,
  writeIfcLodArtifacts,
  writeIfcLodArtifact,
} from '@desktop/ifcLodCache.js';
import { isIfcNearDetailEnabled, IFC_NEAR_TEMPLATE_CACHE_VERSION } from '../config/features.js';
import { IfcRegionalInstances } from './ifcRegionalInstances.js';
import { IfcObjectFineRuntime } from './ifcObjectFineRuntime.js';
import type { IfcObjectIdentity } from './ifcObjectIdentity.js';
import type { SubstationFineQueue } from '../shared/selectionContracts.js';
import { perfMarkProductMoment } from '../utils/perfTimings.js';
import type { MemoryPressure } from '../utils/memoryPressure.js';
import type { IfcModelVisibility } from './ifcModelVisibility.js';

// A source model can consume hundreds of MB. Serialize regional source work
// across IFCs. Keep one source resident for nearby requests, with idle eviction.
let residentSource: IfcRegionalRuntime | null = null;
let regionalQueue = Promise.resolve();
async function acquireRegionalSource(): Promise<() => void> {
  const previous = regionalQueue;
  let release!: () => void;
  regionalQueue = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  return release;
}

export class IfcRegionalRuntime {
  readonly root = new THREE.Group();
  private instances = new IfcRegionalInstances();
  readonly diagnostics = {
    requested: 0,
    rendered: 0,
    cacheHits: 0,
    computed: 0,
    failed: 0,
    pending: 0,
    skippedSmallOpenings: 0,
    retainedOpenings: 0,
    unknownOpenings: 0,
    sourceReads: 0,
    sourceBytes: 0,
    sourceChecks: 0,
    sourceOpenCount: 0,
    sourceOpenWallMs: 0,
    subsetBuilds: 0,
    subsetBuildWallMs: 0,
    subsetIndexWallMs: 0,
    subsetRecords: 0,
    subsetFallbacks: 0,
    subsetFallbackReason: '',
    stage: 'idle',
    error: '',
    regionMs: 0,
    memoryPressure: 'unknown' as MemoryPressure,
    memoryReclaims: 0,
  };
  private worker: Worker | null = null;
  private fineRuntime: IfcObjectFineRuntime | null = null;
  private opening: Promise<void> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private static useSource(source: IfcRegionalRuntime) {
    if (residentSource === source) return;
    residentSource?.closeSource();
    residentSource = source;
  }
  private retainSource() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.current() && this.worker)
      this.idleTimer = setTimeout(() => {
        if (!this.pending.size) this.closeSource();
      }, 30_000);
  }
  private sequence = 0;
  private pending = new WorkerRequests<unknown>(120_000, (error) => {
    this.failSource(error);
  });
  private groups = new Map<number, THREE.Group>();
  /** Explicit L2 objects remain visible until the user returns to browsing. */
  private patrolObjects?: Map<number, RegionalObject>;
  private fineOwners = new Map<number, Set<'selection' | symbol>>();
  private patrolMeshRequests = new Map<number, AbortController>();
  /** Deduplicate concurrent clicks on the same IFC object. */
  private finePending = new Map<number, Promise<THREE.Group | undefined>>();
  private fineQueueCancels = new Map<number, () => boolean>();
  private fineGeneration = new Map<number, number>();
  private browseAllowed: ReadonlySet<number> | null = null;
  private browseHidden: ReadonlySet<number> = new Set();
  setBrowseMask(allowed: ReadonlySet<number> | null, hidden: ReadonlySet<number>) {
    this.browseAllowed = allowed;
    this.browseHidden = hidden;
    this.applyOnlySelected();
  }
  private permits(id: number) {
    return (
      !this.browseHidden.has(id) &&
      (!this.browseAllowed || this.browseAllowed.has(id)) &&
      (!this.onlySelected || this.isIsolatedMember(id))
    );
  }
  private onlySelected = false;
  private selectedExpressId: number | null = null;
  private isolationIds: ReadonlySet<number> | null = null;
  private localIds = new Map<number, number>();
  private guidIds: Promise<Map<string, number[]>> | null = null;
  private epoch = 0;
  private released = false;
  private sourceGeneration = 0;
  private memoryPressure: MemoryPressure = 'unknown';
  private busy = false;
  private pendingView = false;
  private unsubscribeCamera: () => void;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private interval: ReturnType<typeof setInterval>;
  private transform: THREE.Matrix4;
  private disposed = ({ value }: { value: { modelId: string } }) => {
    if (value.modelId === this.options.model.modelId) this.release();
  };
  constructor(
    readonly modelId: string,
    readonly sourcePath: string,
    readonly index: RegionalIndex,
    private options: {
      ctx: ViewerContext;
      model: Pick<
        IfcVisibilityModel,
        'modelId' | 'object' | 'setVisible' | 'getGuidsByLocalIds' | 'getItemsIdsWithGeometry'
      >;
      readBytes: () => Promise<Uint8Array | null>;
      cacheKey: string;
      isCurrent: () => boolean;
      sourceToViewer: THREE.Matrix4;
      fineQueue?: SubstationFineQueue | null;
      visibility?: IfcModelVisibility;
      onBeforeDisposeGroup?: (group: THREE.Group) => void;
      onRepresentationChanged?: (
        object: RegionalObject,
        group: THREE.Group | undefined,
        localId: number | undefined,
        isCurrent: () => boolean,
        prepareHighlight: () => void,
      ) => Promise<void>;
    },
  ) {
    const base = options.ctx.fragments.baseCoordinationMatrix?.clone() ?? new THREE.Matrix4();
    this.transform = options.sourceToViewer ?? base;
    this.root.name = 'IFC regional detail';
    this.root.add(this.instances.root);
    options.ctx.world.scene.three.add(this.root);
    this.unsubscribeCamera = cameraPoseHub(options.ctx).subscribe(this.scheduleView);
    window.addEventListener('gim-ifc-detail-mode', this.schedule);
    options.ctx.fragments.list.onBeforeDelete.add(this.disposed);
    this.interval = setInterval(() => {
      const visible = this.root.visible;
      this.refreshVisibility();
      if (visible !== this.root.visible) this.schedule();
      if (!options.isCurrent()) this.release();
    }, 1000);
    this.schedule();
  }
  private current = () => !this.released && this.options.isCurrent();
  private send<T extends RegionalCommand>(
    message: T,
    transfer: Transferable[] = [],
  ): Promise<WorkerReplies[T['type']]> {
    const worker = this.worker;
    if (!worker) return Promise.reject(Error('Regional worker unavailable'));
    const id = ++this.sequence;
    return this.pending.request(id, () =>
      worker.postMessage({ ...message, id }, transfer),
    ) as Promise<WorkerReplies[T['type']]>;
  }
  private recordStage(data: Extract<RegionalMessage, { stage: string }>) {
    this.diagnostics.stage = data.stage;
    if (data.stage === 'source-check') this.diagnostics.sourceChecks++;
    if (data.stage === 'source-open' || data.stage === 'source-reopen')
      this.diagnostics.sourceOpenCount++;
    if (data.stage === 'source-open-complete')
      this.diagnostics.sourceOpenWallMs += Number(data.elapsedMs) || 0;
    if (data.stage === 'subset-index')
      this.diagnostics.subsetIndexWallMs += Number(data.elapsedMs) || 0;
    if (data.stage === 'subset-built') {
      this.diagnostics.subsetBuilds++;
      this.diagnostics.subsetBuildWallMs += Number(data.elapsedMs) || 0;
      this.diagnostics.subsetRecords = Number(data.records) || 0;
    }
    if (data.stage === 'subset-fallback') {
      this.diagnostics.subsetFallbacks++;
      this.diagnostics.subsetFallbackReason = String(data.reason);
    }
  }
  private retrySourceAt = 0;
  private readonly retryObjectAt = new Map<number, number>();
  private async open() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.opening) return this.opening;
    IfcRegionalRuntime.useSource(this);
    const generation = this.sourceGeneration;
    this.opening = (async () => {
      const bytes = await this.options.readBytes();
      if (!this.current() || generation !== this.sourceGeneration || !bytes?.byteLength)
        throw Error('Regional source unavailable');
      this.diagnostics.sourceReads++;
      this.diagnostics.sourceBytes += bytes.byteLength;
      this.worker = createMeasuredWorker(
        'ifc-regional',
        (identity) =>
          new Worker(measurementWorkerUrl(measuredWorkerAsset, identity), {
            type: 'module',
            ...(identity ? { name: identity } : {}),
          }),
        this.sourcePath,
      );
      const opened = this.worker;
      this.worker.onmessage = ({ data }: MessageEvent<RegionalMessage>) => {
        if (this.worker !== opened) return;
        if ('stage' in data) {
          this.recordStage(data);
          return;
        }
        const error = data.error ? Error(data.error) : undefined;
        this.pending.settle(data.id, data.data, error);
        if (data.sourceUnavailable && error) this.failSource(error);
      };
      this.worker.onerror = (e) => {
        if (this.worker !== opened) return;
        const error = Error(e.message || `Regional worker failed at ${e.filename}:${e.lineno}`);
        this.failSource(error);
      };
      this.worker.onmessageerror = () => {
        if (this.worker === opened) this.failSource(Error('Could not decode IFC worker reply'));
      };
      const owned =
        bytes.buffer instanceof ArrayBuffer &&
        bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength
          ? new Uint8Array(bytes.buffer)
          : new Uint8Array(bytes);
      await this.send(
        {
          type: 'open',
          bytes: owned,
          index: this.index,
          wasm: { ...this.options.ctx.ifcLoader.settings.wasm },
        },
        [owned.buffer],
      );
      this.retrySourceAt = 0;
    })().catch((error: unknown) => {
      if (this.sourceGeneration === generation)
        this.failSource(error instanceof Error ? error : Error(String(error)));
      throw error;
    });
    return this.opening;
  }
  private schedule = () => {
    if (!this.current()) return;
    this.epoch++;
    this.scheduleView();
  };
  private scheduleView = () => {
    if (!this.current() || cameraPoseHub(this.options.ctx).current.source === 'patrol') return;
    if (this.busy) {
      this.pendingView = true;
      return;
    }
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.update().catch((error) => logger.warn('[IFC regional]', error));
    }, 250);
  };
  private setFarVisible(ids: number[], visible: boolean): Promise<void> {
    return this.options.visibility
      ? this.options.visibility.setDetailVisible(ids, visible)
      : this.options.model.setVisible(ids, visible);
  }
  patrolSource(
    type: 'patrol-catalog',
    signal: AbortSignal,
  ): Promise<WorkerReplies['patrol-catalog']>;
  patrolSource(
    type: 'patrol-mesh',
    signal: AbortSignal,
    object: { expressId: number; globalId: string },
  ): Promise<ObjectFineResult>;
  async patrolSource(
    type: 'patrol-catalog' | 'patrol-mesh',
    signal: AbortSignal,
    object?: { expressId: number; globalId: string },
  ) {
    const unlock = await acquireRegionalSource();
    try {
      signal.throwIfAborted();
      if (!this.current()) throw Error('旧 IFC 工程');
      const release = await beginIfcGeometryWork();
      try {
        signal.throwIfAborted();
        if (!this.current()) throw Error('旧 IFC 工程');
        if (this.idleTimer) clearTimeout(this.idleTimer);
        await this.open();
        signal.throwIfAborted();
        const cancel = () => this.closeSource();
        signal.addEventListener('abort', cancel, { once: true });
        try {
          if (type === 'patrol-catalog') return await this.send({ type });
          if (!object) throw Error('Patrol mesh requires an object identity');
          return await this.send({ type, expressId: object.expressId, globalId: object.globalId });
        } finally {
          signal.removeEventListener('abort', cancel);
        }
      } finally {
        this.retainSource();
        release();
      }
    } finally {
      unlock();
    }
  }
  private async farIds() {
    if (!this.guidIds)
      this.guidIds = (async () => {
        const model = this.options.model,
          ids = await model.getItemsIdsWithGeometry(),
          map = new Map<string, number[]>();
        for (let start = 0; start < ids.length; start += 2048) {
          const batch = ids.slice(start, start + 2048),
            guids = await model.getGuidsByLocalIds(batch);
          for (let i = 0; i < batch.length; i++) {
            const guid = guids[i];
            if (guid) {
              if (!map.has(guid)) map.set(guid, []);
              map.get(guid)!.push(batch[i]);
            }
          }
        }
        return map;
      })();
    return this.guidIds;
  }
  private disposeGroup(group: THREE.Group) {
    this.options.onBeforeDisposeGroup?.(group);
    if (this.groups.get(Number(group.userData.expressId)) === group)
      this.instances.remove(Number(group.userData.expressId));
    group.removeFromParent();
    const geometries = new Set<THREE.BufferGeometry>();
    group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.userData.owned === false) return;
      if (mesh.geometry) geometries.add(mesh.geometry);
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((m) => m.dispose());
      else material?.dispose();
    });
    for (const geometry of geometries) geometry.dispose();
  }
  private async representationChanged(
    object: RegionalObject,
    group: THREE.Group | undefined,
    localId: number | undefined,
  ): Promise<void> {
    const current = () => this.current() && this.groups.get(object.expressId) === group;
    if (current())
      await this.options.onRepresentationChanged?.(object, group, localId, current, () => {
        if (group?.userData.lod === 1) this.instances.highlight(object.expressId, group, true);
      });
  }
  private failSource(error: Error) {
    this.diagnostics.error = error.message;
    this.retrySourceAt = performance.now() + 5000;
    this.closeSource(error);
  }
  private closeSource(error = Error('Regional source released')) {
    this.sourceGeneration++;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (residentSource === this) residentSource = null;
    this.pending.rejectAll(error);
    if (this.worker) {
      this.worker.onmessage = this.worker.onerror = this.worker.onmessageerror = null;
      this.worker.terminate();
    }
    this.worker = null;
    this.opening = null;
  }
  private async prepareRegion(objects: RegionalObject[]) {
    const policy = await this.send({
      type: 'prepare-region',
      objects: objects.map((o) => o.expressId),
    });
    this.diagnostics.skippedSmallOpenings += policy.small.length;
    this.diagnostics.retainedOpenings += policy.retained;
    this.diagnostics.unknownOpenings += policy.unknown;
  }
  private async computeRegionBatch(
    missing: RegionalObject[],
    policy: { objects: RegionalObject[]; prepared: boolean; perBatch: boolean },
    epoch: number,
  ) {
    await this.open();
    if (!this.current() || epoch !== this.epoch) return [];
    try {
      if (!policy.prepared && !policy.perBatch) {
        try {
          await this.prepareRegion(policy.objects);
          policy.prepared = true;
        } catch (error) {
          policy.perBatch = true;
          if (!this.worker || policy.objects.length === missing.length) throw error;
        }
      }
      if (policy.perBatch) await this.prepareRegion(missing);
      if (!this.current() || epoch !== this.epoch) return [];
      return await this.send({
        type: 'region',
        objects: missing.map(({ expressId, globalId }) => ({ expressId, globalId })),
      });
    } catch (error) {
      if (!this.current() || epoch !== this.epoch) return [];
      if (!this.worker) throw error;
      this.diagnostics.error = String(error);
      logger.warn('[IFC regional] batch unavailable', error);
      return [];
    }
  }
  private async readRegionalCache(batch: RegionalObject[]) {
    const results = new Map<number, ObjectFineResult>();
    const missing: RegionalObject[] = [];
    const cachedBatch = await readIfcLodArtifacts<ObjectFineResult>(
      batch.map(
        (object) =>
          `${this.options.cacheKey}|${IFC_NEAR_TEMPLATE_CACHE_VERSION}|${object.expressId}`,
      ),
    );
    for (let i = 0; i < batch.length; i++) {
      const object = batch[i],
        cached = cachedBatch[i];
      if (cached?.globalId === object.globalId && Array.isArray(cached.parts)) {
        results.set(object.expressId, cached);
        this.diagnostics.cacheHits++;
      } else missing.push(object);
    }
    return { results, missing };
  }

  private async update() {
    if (this.busy || !this.current() || cameraPoseHub(this.options.ctx).current.source === 'patrol')
      return;
    this.busy = true;
    const epoch = this.epoch,
      started = performance.now(),
      before = this.groups.size;
    const unlock = await acquireRegionalSource();
    const releaseGeometry = await beginIfcGeometryWork();
    let usedSource = false;
    try {
      if (
        !this.current() ||
        epoch !== this.epoch ||
        cameraPoseHub(this.options.ctx).current.source === 'patrol'
      )
        return;
      // sourceToViewer was resolved from the first model's public coordinates.
      // Its frame is immutable for this session; the manager's initially cached
      // identity must never replace it while its own query is still pending.
      const candidates =
        isIfcNearDetailEnabled() && this.root.visible
          ? queryRegionalObjects(
              this.index.objects,
              this.transform,
              this.options.ctx.world.camera.three,
            )
          : [];
      const scopedCandidates = this.onlySelected
        ? candidates.filter((object) => this.isIsolatedMember(object.expressId))
        : candidates;
      const pressured = this.memoryPressure === 'high' || this.memoryPressure === 'critical';
      // Preserve visible existing L1 and the selected object. Under pressure
      // no new automatic region is admitted; far geometry stays available.
      const objects = pressured
        ? scopedCandidates.filter((object) => this.groups.has(object.expressId))
        : scopedCandidates;
      // L1 follows the camera, while an explicitly refined object is retained
      // until the user releases it.  Ordinary selection never enters this set.
      const desired = new Set([...objects.map((o) => o.expressId), ...this.fineOwners.keys()]);
      if (this.selectedExpressId !== null) desired.add(this.selectedExpressId);
      this.diagnostics.requested = objects.length;
      const restore: number[] = [];
      for (const [id, group] of this.groups)
        if (!desired.has(id)) {
          this.disposeGroup(group);
          this.groups.delete(id);
          const local = this.localIds.get(id);
          if (local !== undefined) restore.push(local);
          this.localIds.delete(id);
        }
      if (restore.length) await this.setFarVisible(restore, true);
      if (this.groups.size !== before) this.instances.rebuild(this.transform);
      if (!this.current() || epoch !== this.epoch) return;
      if (!objects.length) {
        this.diagnostics.rendered = this.groups.size;
        this.diagnostics.pending = 0;
        return;
      }
      const ids = await this.farIds();
      if (objects.some((o) => !this.groups.has(o.expressId)))
        cameraPoseHub(this.options.ctx).admitted('ifc');
      const policy = { objects, prepared: false, perBatch: false };
      for (let start = 0; start < objects.length; start += 32) {
        if (!this.current() || epoch !== this.epoch) return;
        const now = performance.now();
        const batch = objects
          .slice(start, start + 32)
          .filter(
            (o) =>
              !this.groups.has(o.expressId) && (this.retryObjectAt.get(o.expressId) ?? 0) <= now,
          );
        if (!batch.length) continue;
        this.diagnostics.pending = objects.length - start;
        const { results, missing } = await this.readRegionalCache(batch);
        if (!this.current() || epoch !== this.epoch) return;
        if (missing.length && performance.now() >= this.retrySourceAt) {
          usedSource = true;
          const computed = await this.computeRegionBatch(missing, policy, epoch);
          if (!this.current() || epoch !== this.epoch) return;
          for (const result of computed) {
            results.set(result.expressId, result);
            this.diagnostics.computed++;
          }
          if (computed.length)
            void Promise.resolve(
              writeIfcLodArtifacts(
                computed.map((result) => ({
                  key: `${this.options.cacheKey}|${IFC_NEAR_TEMPLATE_CACHE_VERSION}|${result.expressId}`,
                  value: result,
                })),
              ),
            ).catch(reportBackgroundError);
        }
        if (!this.current() || epoch !== this.epoch) return;
        const sourcePaused = performance.now() < this.retrySourceAt;
        for (const object of batch) {
          if (!this.current() || epoch !== this.epoch) return;
          if (this.groups.has(object.expressId)) continue;
          const result = results.get(object.expressId);
          if (!result?.parts.length) {
            if (sourcePaused) continue;
            this.retryObjectAt.set(object.expressId, performance.now() + 5000);
            this.diagnostics.failed++;
            continue;
          }
          this.retryObjectAt.delete(object.expressId);
          const candidates = ids.get(object.globalId) ?? [];
          if (candidates.length > 1) {
            this.diagnostics.failed++;
            continue;
          }
          const metadata = {
            ...object,
            key: `ifc:${this.modelId.toLowerCase()}:object:${object.expressId}`,
            modelId: this.modelId,
            sourcePath: this.sourcePath,
            provider: 'ifc-regional',
          };
          const instanced = this.instances.accepts(result);
          const group = instanced
            ? new THREE.Group()
            : objectFineGroup(
                result,
                metadata,
                this.transform,
                this.index.sourceSha256 ?? this.options.cacheKey,
                1,
              );
          if (!instanced && !group.children.length) {
            this.diagnostics.failed++;
            continue;
          }
          if (instanced) {
            group.userData = { ...metadata };
            group.matrixAutoUpdate = false;
            group.matrix.copy(this.transform);
            this.instances.add(result);
          }
          group.userData.lod = 1;
          group.userData.approximate = true;
          this.root.add(group);
          this.groups.set(object.expressId, group);
          setRenderVisibility(group, this.permits(object.expressId));
          if (candidates.length === 1) {
            await this.setFarVisible(candidates, false);
            if (this.released) {
              await this.setFarVisible(candidates, true);
              return;
            }
            this.localIds.set(object.expressId, candidates[0]);
          }
          await this.representationChanged(
            object,
            group,
            candidates.length === 1 ? candidates[0] : undefined,
          );
        }
        this.diagnostics.rendered = this.groups.size;
        this.instances.rebuild(this.transform);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      this.diagnostics.pending = 0;
      if (this.groups.size !== before) this.diagnostics.regionMs = performance.now() - started;
    } catch (error) {
      if (this.current()) {
        this.diagnostics.failed++;
        this.diagnostics.error = String(error);
        this.diagnostics.pending = 0;
      }
      throw error;
    } finally {
      if (usedSource) this.retainSource();
      unlock();
      releaseGeometry();
      this.busy = false;
      if (this.current() && (this.pendingView || epoch !== this.epoch)) {
        this.pendingView = false;
        this.scheduleView();
      }
    }
  }
  pick(
    ray: THREE.Raycaster,
    accepts?: (point: THREE.Vector3) => boolean,
  ): {
    object: RegionalObject;
    distance: number;
    point: THREE.Vector3;
    lod: number;
    address?: GeometrySourceAddress;
  } | null {
    if (!this.root.visible) return null;
    this.root.updateMatrixWorld(true);
    const hit = ray.intersectObjects(this.root.children, true).find((hit) => {
      if (accepts && !accepts(hit.point)) return false;
      if (!this.instances.identity(hit) && !hit.object.userData.expressId) return false;
      for (let object: THREE.Object3D | null = hit.object; object; object = object.parent)
        if (!object.visible) return false;
      return true;
    });
    if (!hit) return null;
    const id = this.instances.identity(hit) ?? Number(hit.object.userData.expressId);
    const object = this.index.objects.find((o) => o.expressId === id);
    return object
      ? {
          object,
          distance: hit.distance,
          point: hit.point,
          address: (hit.object.userData.geometrySourceAddress as
            GeometrySourceAddress | undefined) ?? {
            ...ifcProductAddress({
              ...object,
              modelId: this.modelId,
              sourcePath: this.sourcePath,
              sourceVersion: this.index.sourceSha256 ?? this.options.cacheKey,
            }),
            ...this.instances.part(hit),
          },
          lod: Number(this.groups.get(object.expressId)?.userData.lod ?? 1),
        }
      : null;
  }
  hoverGroup(expressId: number): THREE.Group | undefined {
    return this.groups.get(expressId);
  }
  highlightGroup(expressId: number, append = false) {
    this.selectedExpressId = expressId;
    const group = this.groups.get(expressId);
    if (group) this.instances.highlight(expressId, group, append);
    this.applyOnlySelected();
    return group;
  }
  /** Exact source product bounds are available even before its near mesh.
   * A far Fragments item may batch several products and cannot frame a leaf. */
  worldBounds(object: RegionalObject): THREE.Box3 | undefined {
    return ifcBoundsToViewer(object.bounds, this.transform);
  }
  clearHighlight() {
    this.instances.clearHighlight();
  }
  clearSelectionFilter(): void {
    this.selectedExpressId = null;
    this.applyOnlySelected();
  }
  private applyOnlySelected(): void {
    this.refreshVisibility();
    for (const [expressId, group] of this.groups) {
      setRenderVisibility(group, this.permits(expressId));
    }
    if (this.browseAllowed || this.browseHidden.size) {
      this.instances.setFilter(
        new Set(
          this.index.objects.filter((o) => this.permits(o.expressId)).map((o) => o.expressId),
        ),
        this.transform,
      );
    } else
      this.instances.setFilter(
        this.onlySelected
          ? (this.isolationIds ??
              new Set(this.selectedExpressId === null ? [] : [this.selectedExpressId]))
          : null,
        this.transform,
      );
  }
  private isIsolatedMember(expressId: number): boolean {
    return this.isolationIds
      ? this.isolationIds.has(expressId)
      : expressId === this.selectedExpressId;
  }
  refreshVisibility(): void {
    const layer = this.options.visibility?.layerVisible ?? this.options.model.object.visible;
    setRenderVisibility(
      this.root,
      layer &&
        (!this.onlySelected ||
          (this.isolationIds ? this.isolationIds.size > 0 : this.selectedExpressId !== null)),
    );
  }
  setSelectionScope(only: boolean, ids: ReadonlySet<number>): void {
    const changed =
      this.onlySelected !== only ||
      this.isolationIds === null ||
      ids.size !== this.isolationIds.size ||
      [...ids].some((id) => !this.isolationIds!.has(id));
    this.onlySelected = only;
    this.isolationIds = new Set(ids);
    this.applyOnlySelected();
    if (changed) this.schedule();
  }
  setOnlySelected(only: boolean): void {
    this.onlySelected = only;
    this.applyOnlySelected();
  }
  setMemoryPressure(pressure: MemoryPressure): void {
    if (!this.current()) return;
    const changed = this.memoryPressure !== pressure;
    this.memoryPressure = pressure;
    this.diagnostics.memoryPressure = pressure;
    if (pressure === 'critical') {
      // Idle WASM can be discarded without touching any shared in-flight
      // property request or the source needed by an active region task.
      if (!this.busy && !this.pending.size && this.worker) {
        this.closeSource();
        this.diagnostics.memoryReclaims++;
      }
      if (!this.finePending.size && this.fineRuntime?.hasModel()) {
        this.fineRuntime.cancel();
        this.diagnostics.memoryReclaims++;
      }
    }
    if (changed) this.schedule();
  }
  /** Explicit user request for precise IFC object geometry. */
  async refine(object: RegionalObject): Promise<THREE.Group | undefined> {
    return this.acquireFine(object, 'selection');
  }

  private async acquireFine(
    object: RegionalObject,
    owner: 'selection' | symbol,
    prepared?: ObjectFineResult,
  ): Promise<THREE.Group | undefined> {
    const id = object.expressId;
    const existing = this.finePending.get(id);
    const ready = this.groups.get(id);
    if (!existing && ready?.userData.lod !== 2 && this.memoryPressure === 'critical')
      throw Error('当前内存压力过高，暂不能加载更多精细模型');
    const owners = this.fineOwners.get(id) ?? new Set<'selection' | symbol>();
    this.fineOwners.set(id, owners);
    owners.add(owner);
    if (existing) return existing;
    if (ready?.userData.lod === 2) return ready;
    let result: THREE.Group | undefined;
    const generation = (this.fineGeneration.get(object.expressId) ?? 0) + 1;
    this.fineGeneration.set(object.expressId, generation);
    const meshRequest = owner === 'selection' || prepared ? undefined : new AbortController();
    if (meshRequest) this.patrolMeshRequests.set(id, meshRequest);
    const run = async (): Promise<void> => {
      const mesh = meshRequest
        ? await this.patrolSource('patrol-mesh', meshRequest.signal, object)
        : undefined;
      result = await this.refineObject(object, generation, prepared ?? mesh);
    };
    const queued =
      !prepared &&
      !meshRequest &&
      this.options.fineQueue?.enqueueUserIfcFine(
        `ifc:${this.modelId.toLowerCase()}:${object.expressId}`,
        run,
      );
    const pending = queued ? queued.promise.then(() => result) : run().then(() => result);
    if (queued) this.fineQueueCancels.set(object.expressId, queued.cancel);
    this.finePending.set(object.expressId, pending);
    try {
      return await pending;
    } catch (error) {
      // A failed/cancelled precision request must remain an explicit failure;
      // it must not turn the camera-driven L1 scheduler into an implicit L2
      // retry loop.  The inspector can issue a fresh request.
      if (this.fineGeneration.get(object.expressId) === generation)
        this.releaseRepresentation(object.expressId);
      throw error;
    } finally {
      if (meshRequest && this.patrolMeshRequests.get(id) === meshRequest)
        this.patrolMeshRequests.delete(id);
      if (this.finePending.get(object.expressId) === pending) {
        this.finePending.delete(object.expressId);
        this.fineQueueCancels.delete(object.expressId);
      }
    }
  }
  private async refineObject(
    object: RegionalObject,
    generation: number,
    patrolResult?: ObjectFineResult,
  ): Promise<THREE.Group | undefined> {
    const wanted = () =>
      this.current() &&
      this.fineOwners.has(object.expressId) &&
      this.fineGeneration.get(object.expressId) === generation;
    if (!wanted()) return undefined;
    const existing = this.groups.get(object.expressId);
    if (existing?.userData.lod === 2) return existing;
    if (this.memoryPressure === 'critical') throw Error('当前内存压力过高，暂不能加载更多精细模型');
    if (!patrolResult) this.ensureFineRuntime();
    const identity = this.fineIdentity(object);
    const result = patrolResult ?? (await this.fineRuntime!.load(identity));
    // Selection may have moved while the isolated IFC worker was evaluating.
    // Do not let a late result resurrect L2 after the user returned to the
    // browser representation.
    if (!wanted()) return undefined;
    const candidates = (await this.farIds()).get(object.globalId) ?? [];
    if (!wanted()) return undefined;
    const group = objectFineGroup(
      result,
      identity,
      this.transform,
      this.index.sourceSha256 ?? this.options.cacheKey,
      2,
    );
    if (!group.children.length) return undefined;
    group.userData.patrolPartition = patrolResult?.parts.length;
    group.userData.lod = 2;
    group.userData.approximate = false;
    setRenderVisibility(group, this.permits(object.expressId));
    // Keep the old highlighted representation until every asynchronous commit
    // prerequisite succeeds. An obsolete request must not delete a newer group.
    try {
      if (candidates.length === 1) await this.setFarVisible(candidates, false);
    } catch (error) {
      this.disposeGroup(group);
      if (candidates.length === 1)
        await this.setFarVisible(candidates, !this.groups.has(object.expressId)).catch(
          () => undefined,
        );
      throw error;
    }
    if (!wanted()) {
      this.disposeGroup(group);
      if (candidates.length === 1)
        await this.setFarVisible(candidates, !this.groups.has(object.expressId)).catch(
          () => undefined,
        );
      return undefined;
    }
    const old = this.groups.get(object.expressId);
    if (old) this.disposeGroup(old);
    this.root.add(group);
    this.groups.set(object.expressId, group);
    if (candidates.length === 1) this.localIds.set(object.expressId, candidates[0]);
    this.diagnostics.rendered = this.groups.size;
    this.instances.rebuild(this.transform);
    await this.representationChanged(
      object,
      group,
      candidates.length === 1 ? candidates[0] : undefined,
    );
    if (!wanted()) return undefined;
    perfMarkProductMoment('selectedFineReady', {
      kind: 'ifc',
      modelId: this.modelId,
      expressId: object.expressId,
      globalId: object.globalId,
      lod: 2,
    });
    return group;
  }
  private ensureFineRuntime() {
    if (!this.fineRuntime) {
      this.fineRuntime = new IfcObjectFineRuntime({
        sourcePath: this.sourcePath,
        wasm: { ...this.options.ctx.ifcLoader.settings.wasm },
        readBytes: this.options.readBytes,
        webIfcSettings: undefined,
        onTiming: (data) => {
          if (data.stage === 'object')
            this.diagnostics.regionMs = Number(data.geometryMs) || this.diagnostics.regionMs;
        },
      });
    }
  }
  private fineIdentity(object: RegionalObject): IfcObjectIdentity {
    return {
      key: `ifc:${this.modelId.toLowerCase()}:object:${object.expressId}`,
      modelId: this.modelId,
      sourcePath: this.sourcePath,
      expressId: object.expressId,
      globalId: object.globalId,
      ifcType: object.ifcType,
      name: object.name,
      provider: 'ifc-object-fine',
    };
  }
  private patrolObject(id: number) {
    this.patrolObjects ??= new Map(this.index.objects.map((o) => [o.expressId, o]));
    return this.patrolObjects.get(id);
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
    const existing = this.groups.get(id)?.userData.lod === 2 || this.finePending.has(id);
    const release = () => this.releaseOwner(id, owner);
    let restore = release;
    try {
      const group = await this.acquireFine(object, owner, mesh);
      signal.throwIfAborted();
      if (!group || !this.current() || this.groups.get(id) !== group) throw Error('门扇表示已变更');
      if (existing) {
        const preview = objectFineGroup(
          mesh,
          this.fineIdentity(object),
          this.transform,
          this.index.sourceSha256 ?? this.options.cacheKey,
          2,
        );
        group.removeFromParent();
        this.root.add(preview);
        this.groups.set(id, preview);
        preview.userData.approximate = kind === 'door';
        preview.visible = group.visible;
        restore = () => {
          if (this.groups.get(id) === preview) {
            this.disposeGroup(preview);
            this.groups.set(id, group);
            this.root.add(group);
            void this.representationChanged(object, group, this.localIds.get(id)).catch(() => {});
          } else this.disposeGroup(group);
          release();
        };
        await this.representationChanged(object, preview, this.localIds.get(id));
      } else {
        group.userData.approximate = kind === 'door';
        restore = () => {
          release();
          // Selection made during the walk returns to the source representation.
          if (this.groups.get(id) === group && this.fineOwners.get(id)?.has('selection')) {
            this.releaseRepresentation(id);
            void this.refine(object).catch(() => {});
          }
        };
      }
      if (kind === 'window') enableWindowTransparency(this.groups.get(id));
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
      this.releaseOwner(hostId, owner);
    };
    signal.throwIfAborted();
    signal.addEventListener('abort', release, { once: true });
    try {
      const group = await this.acquireFine(host, owner, prepared);
      signal.throwIfAborted();
      if (!group || !this.current()) throw Error('门洞的原始几何暂不可用');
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
    if (this.finePending.has(id)) await this.finePending.get(id);
    const group = this.groups.get(id);
    signal.throwIfAborted();
    if (!group || !this.permits(id) || !this.root.visible) throw Error('门扇表示不可用');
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
      if (this.groups.get(id) !== group) return;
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
    if (this.groups.get(id) !== group || signal.aborted) {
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
  releaseFine(expressId: number): void {
    this.releaseOwner(expressId, 'selection');
  }
  private releaseOwner(expressId: number, owner: 'selection' | symbol) {
    const owners = this.fineOwners.get(expressId);
    if (owners?.delete(owner) && !owners.size) this.releaseRepresentation(expressId);
  }
  private releaseRepresentation(expressId: number) {
    this.patrolMeshRequests.get(expressId)?.abort();
    this.patrolMeshRequests.delete(expressId);
    this.fineGeneration.set(expressId, (this.fineGeneration.get(expressId) ?? 0) + 1);
    this.finePending.delete(expressId);
    this.fineOwners.delete(expressId);
    this.fineQueueCancels.get(expressId)?.();
    this.fineQueueCancels.delete(expressId);
    const group = this.groups.get(expressId);
    if (group?.userData.lod === 2) {
      this.disposeGroup(group);
      this.groups.delete(expressId);
    }
    const local = this.localIds.get(expressId);
    if (local !== undefined && !this.groups.has(expressId)) {
      this.localIds.delete(expressId);
      void this.setFarVisible([local], true)
        .then(async () => {
          const object = this.index.objects.find((value) => value.expressId === expressId);
          if (object) await this.representationChanged(object, undefined, local);
        })
        .catch(() => undefined);
    }
    this.fineRuntime?.forget(expressId);
    if (!this.fineOwners.size) this.fineRuntime?.cancel();
    // A cancelled selection must not leave a late exact result able to replace
    // the restored browser representation. The worker request itself remains
    // session-scoped and is rejected by release/selection guards when needed.
    this.schedule();
  }
  /** Release all precise objects when the application selection moves away.
   * The browser keeps the cheap regional representation and never treats an
   * old selection as a permanent L2 residency request. */
  clearFineSelection(): void {
    for (const id of this.fineOwners.keys()) this.releaseFine(id);
  }
  async properties(expressId: number) {
    const key = `${this.options.cacheKey}|properties|${expressId}`;
    const cached = await readIfcLodArtifact<RegionalProperties>(key);
    if (cached?.attributes) return cached;
    const unlock = await acquireRegionalSource();
    const releaseGeometry = await beginIfcGeometryWork();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    try {
      if (!this.current()) throw Error('Regional model released');
      await this.open();
      const data = await this.send({ type: 'properties', expressId });
      if (this.current())
        void Promise.resolve(writeIfcLodArtifact(key, data)).catch(reportBackgroundError);
      return data;
    } finally {
      this.retainSource();
      unlock();
      releaseGeometry();
    }
  }
  release() {
    if (this.released) return;
    this.released = true;
    this.epoch++;
    if (this.timer) clearTimeout(this.timer);
    clearInterval(this.interval);
    this.unsubscribeCamera();
    window.removeEventListener('gim-ifc-detail-mode', this.schedule);
    this.options.ctx.fragments.list.onBeforeDelete.remove(this.disposed);
    this.closeSource();
    this.fineRuntime?.release();
    this.fineRuntime = null;
    this.retryObjectAt.clear();
    this.fineOwners.clear();
    for (const request of this.patrolMeshRequests.values()) request.abort();
    this.patrolMeshRequests.clear();
    this.finePending.clear();
    this.fineGeneration.clear();
    for (const cancel of this.fineQueueCancels.values()) cancel();
    this.fineQueueCancels.clear();
    const restore = [...this.localIds.values()];
    this.localIds.clear();
    if (restore.length)
      void Promise.resolve(
        (async () => {
          try {
            await this.setFarVisible(restore, true);
          } catch {
            /* Model may already be disposed. */
          }
        })(),
      ).catch(reportBackgroundError);
    for (const group of this.groups.values()) this.disposeGroup(group);
    this.groups.clear();
    this.instances.release();
    this.root.removeFromParent();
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
