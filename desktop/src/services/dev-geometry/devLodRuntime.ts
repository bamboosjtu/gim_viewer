import { isDevSceneCacheEnabled } from '../../config/features.js';
import { isTauri } from '@desktop/runtime.js';
import { matrixPolicy } from '../../shared/matrixPolicy.js';
/** Session owner for catalog, templates and camera-driven occurrence representations. */
import * as THREE from 'three';
import type { AppState, ProjectLoadSession } from '../../app/state.js';
import { setGeometryDiagnostic } from '../../gim/geometry/geometryDiagnostics.js';
import { deviceTemplateCacheKey } from '../../infrastructure/cache/devLodIdentity.js';
import {
  perfCurrentSession,
  perfGeometryTracksEnabled,
  type PerfTaskIdentity,
} from '../../utils/perfTimings.js';
import { BoxViewIndex } from '../../viewer/boxViewIndex.js';
import { cameraPoseHub, type CameraPoseChange } from '../../viewer/cameraPoseHub.js';
import type { DevInstanceBatches } from '../../viewer/devInstanceBatches.js';
import { createDeviceViewContext, type DeviceLod } from '../../viewer/devLodPolicy.js';
import { pickVisibleDevRoot } from '../../viewer/devViewportPick.js';
import { resetModHighlight } from '../../viewer/highlight.js';
import type { ViewerContext } from '../../viewer/viewerEngine.js';
import type { PatrolDirectory } from '@gim/patrol-core/navigation';
import { startSubstationResourceMonitor } from '../project/projectResourceTelemetry.js';
import { DevLodArtifactWriter } from './devLodArtifactWriter.js';
import { DevLodCatalogRuntime, type DevLodCatalogHost } from './devLodCatalogRuntime.js';
import { createDevLodDiagnostics } from './devLodDiagnostics.js';
import { belongsTo } from './devLodPlacement.js';
import { DevLodPatrolRuntime, type DevLodPatrolHost } from './devLodPatrolRuntime.js';
import { DevLodPlacementRuntime, type DevLodPlacementHost } from './devLodPlacementRuntime.js';
import { DevLodReadiness } from './devLodReadiness.js';
import {
  DevLodReadinessRuntime,
  type DevLodReadinessRuntimeHost,
} from './devLodReadinessRuntime.js';
import { DevLodSceneCommits } from './devLodSceneCommits.js';
import { DevLodSelectionRuntime, type DevLodSelectionHost } from './devLodSelectionRuntime.js';
import { DevLodSourceWorkset } from './devLodSourceWorkset.js';
import { DevLodTemplateStore } from './devLodTemplateStore.js';
import type { CacheDecision, MemoryPressure, Occurrence } from './devLodTypes.js';
import type { DevGeometryPreprocessor } from './devGeometryWorkerClient.js';

const pressureRank = (pressure: MemoryPressure): number =>
  ({ unknown: -1, normal: 0, high: 1, critical: 2 })[pressure];
const maxMemoryPressure = (left: MemoryPressure, right: MemoryPressure): MemoryPressure =>
  pressureRank(left) >= pressureRank(right) ? left : right;

/** Session facade: owns session state, scheduling and the catalog, placement,
 * readiness, patrol and selection collaborators. */
export class DevLodRuntime {
  private catalogLookupReady = false;
  private firstModelPresented = false;
  private readonly onModelPresented = () => {
    if (!this.current() || this.firstModelPresented) return;
    this.firstModelPresented = true;
    this.schedule(false);
  };
  private readonly readiness: DevLodReadiness;
  private updateReadiness(row: Occurrence): void {
    this.readiness.updateReadiness(row);
  }

  readonly diagnostics = createDevLodDiagnostics();
  private readonly measureGeometryTracks: boolean;
  private readonly artifactWriter: DevLodArtifactWriter;
  private readonly templateStore: DevLodTemplateStore;
  private readonly sources: DevLodSourceWorkset;
  private updateWriteDiagnostics(
    ...args: Parameters<DevLodArtifactWriter['updateWriteDiagnostics']>
  ): ReturnType<DevLodArtifactWriter['updateWriteDiagnostics']> {
    return this.artifactWriter.updateWriteDiagnostics(...args);
  }
  private persistArtifact(
    ...args: Parameters<DevLodArtifactWriter['persistArtifact']>
  ): ReturnType<DevLodArtifactWriter['persistArtifact']> {
    return this.artifactWriter.persistArtifact(...args);
  }
  private template(
    ...args: Parameters<DevLodTemplateStore['template']>
  ): ReturnType<DevLodTemplateStore['template']> {
    return this.templateStore.template(...args);
  }
  private prepareMissingTemplateSources(
    ...args: Parameters<DevLodSourceWorkset['prepareMissingTemplateSources']>
  ): ReturnType<DevLodSourceWorkset['prepareMissingTemplateSources']> {
    return this.sources.prepareMissingTemplateSources(...args);
  }
  private catalogHint(dev: string) {
    return this.catalog.catalogHint(dev);
  }
  private markEmptyDev(dev: string): void {
    this.catalog.markEmptyDev(dev);
  }

  private readonly catalog: DevLodCatalogRuntime;
  private readonly placement: DevLodPlacementRuntime;
  private readonly readinessRuntime: DevLodReadinessRuntime;
  private readonly patrol: DevLodPatrolRuntime;
  private readonly selection: DevLodSelectionRuntime;
  private instances?: DevInstanceBatches;
  private readonly viewIndex = new BoxViewIndex();
  private viewRevision = 0;
  private viewSignature: number[] = [];
  private readonly perf = perfCurrentSession();
  private taskSequence = 0;
  private taskIdentity(
    sourcePath: string,
    kind: string,
    lod?: DeviceLod,
    priority?: number,
  ): PerfTaskIdentity {
    return {
      taskId: `${this.perf.id}:dev-${kind}:${++this.taskSequence}`,
      domain: 'dev',
      kind,
      sourcePath,
      generation: this.session.generation,
      lod,
      priority,
      cacheSource: 'unknown',
    };
  }
  private released = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private cameraTimer: ReturnType<typeof setTimeout> | null = null;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly sceneCommits = new DevLodSceneCommits(
    () => this.current(),
    () => this.cameraMovingUntil,
  );
  private unsubscribeCamera?: () => void;
  private cameraMovingUntil = 0;
  private cameraSchedule = (pose?: CameraPoseChange) => {
    if (!this.current() || pose?.owner.source === 'patrol') return;
    this.diagnostics.currentViewReady = false;
    this.diagnostics.currentViewSettled = false;
    this.cameraMovingUntil = performance.now() + 200;
    if (this.cameraTimer) return;
    this.cameraTimer = setTimeout(() => {
      this.cameraTimer = null;
      this.update();
    }, 200);
  };
  private requestReady(): void {
    if (this.statusTimer || !this.current()) return;
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null;
      this.ready();
    }, 100);
  }
  private readonly building = new Set<string>();
  private wanted = new Set<string>();
  private selected = '';
  /** Explicit L2 requests owned by the active selection. */
  private fineRequested = new Set<string>();
  private memoryPressure: MemoryPressure = 'unknown';
  private jsMemoryPressure: MemoryPressure = 'unknown';
  private externalMemoryPressure: MemoryPressure = 'unknown';
  private readonly pauseEvent = () => this.setBackgroundPaused(!this.diagnostics.backgroundPaused);
  private rows = new Map<string, Occurrence>();
  private worker!: DevGeometryPreprocessor;
  private anchor: THREE.Matrix4 | null = null;
  startup: Promise<void> = Promise.resolve();
  private sourceIdentity: string;
  private catalogDone: Promise<void> = Promise.resolve();
  private finishCatalog!: () => void;
  private anchorDone: Promise<void>;
  private finishAnchor!: () => void;
  private readonly rendering = new WeakMap<Occurrence, Map<string, Promise<void>>>();
  constructor(
    private state: AppState,
    private ctx: ViewerContext,
    private session: ProjectLoadSession,
    private status: (text: string, detail?: string) => void,
  ) {
    this.sourceIdentity = session.sourceSha256 ?? '';
    this.measureGeometryTracks = perfGeometryTracksEnabled();
    this.catalogDone = new Promise((resolve) => {
      this.finishCatalog = resolve;
    });
    this.anchorDone = new Promise((resolve) => {
      this.finishAnchor = resolve;
    });
    this.artifactWriter = new DevLodArtifactWriter({
      session,
      perf: this.perf,
      diagnostics: this.diagnostics,
      current: () => this.current(),
      requestReady: () => this.requestReady(),
      taskIdentity: (...args) => this.taskIdentity(...args),
      recordCacheDecision: (...args) => this.recordCacheDecision(...args),
    });
    this.templateStore = new DevLodTemplateStore({
      sceneRows:
        isDevSceneCacheEnabled() && session.sourceSha256 && isTauri()
          ? () => this.rows.values()
          : undefined,
      session,
      perf: this.perf,
      diagnostics: this.diagnostics,
      current: () => this.current(),
      memoryPressure: () => this.memoryPressure,
      worker: () => this.worker,
      key: (...args) => this.key(...args),
      pinned: () => this.placement.pinned(),
      isWanted: (key) =>
        this.wanted.has(key) || this.patrol.isWanted(key) || this.building.has(key),
      taskIdentity: (...args) => this.taskIdentity(...args),
      catalogHint: (dev) => this.catalogHint(dev),
      markEmptyDev: (dev) => this.markEmptyDev(dev),
      prepareMissingTemplateSources: (dev) => this.prepareMissingTemplateSources(dev),
      recordCacheDecision: (...args) => this.recordCacheDecision(...args),
      persistsTemplate: (...args) => this.persistsTemplate(...args),
      persistArtifact: (...args) => this.persistArtifact(...args),
      reportDiagnostic: (diagnostic) => setGeometryDiagnostic(this.state, diagnostic),
    });
    this.sources = new DevLodSourceWorkset({
      session,
      perf: this.perf,
      diagnostics: this.diagnostics,
      current: () => this.current(),
      memoryPressure: () => this.memoryPressure,
      worker: () => this.worker,
    });
    this.readiness = new DevLodReadiness(
      () => this.rows,
      (dev, lod) => this.key(dev, lod),
      (message) => {
        this.diagnostics.errors.push(message);
        if (this.diagnostics.errors.length > 32) this.diagnostics.errors.shift();
      },
    );
    this.catalog = new DevLodCatalogRuntime(this.catalogHost());
    this.placement = new DevLodPlacementRuntime(this.placementHost());
    this.readinessRuntime = new DevLodReadinessRuntime(this.readinessHost());
    this.patrol = new DevLodPatrolRuntime(this.patrolHost());
    this.selection = new DevLodSelectionRuntime(this.selectionHost());
    window.addEventListener('gim-toggle-background-detail', this.pauseEvent);
  }
  private catalogHost(): DevLodCatalogHost {
    return {
      diagnostics: this.diagnostics,
      session: this.session,
      state: this.state,
      sources: this.sources,
      perf: this.perf,
      viewIndex: this.viewIndex,
      current: () => this.current(),
      scene: () => this.ctx.world.scene.three as THREE.Scene,
      sourceIdentity: () => this.sourceIdentity,
      setSourceIdentity: (identity) => {
        this.sourceIdentity = identity;
      },
      rows: () => this.rows,
      selected: () => this.selected,
      worker: () => this.worker,
      setWorker: (worker) => {
        this.worker = worker;
      },
      memoryPressure: () => this.memoryPressure,
      key: (dev, lod) => this.key(dev, lod),
      wanted: () => this.wanted,
      anchor: () => this.anchor,
      updateReadiness: (row) => this.updateReadiness(row),
      markPatrolGround: (id) => this.patrol.markGround(id),
      markCatalogLookupReady: () => {
        this.catalogLookupReady = true;
      },
      subscribeCamera: () => {
        this.unsubscribeCamera = cameraPoseHub(this.ctx).subscribe(this.cameraSchedule);
      },
      finishCatalog: () => this.finishCatalog(),
      requestReady: () => this.requestReady(),
      schedule: (invalidate) => this.schedule(invalidate),
      update: () => this.update(),
      notifyCoordinateAnchor: () => this.notifyCoordinateAnchor(),
      select: (root) => this.select(root),
      prepareMissingTemplateSources: (dev) => this.prepareMissingTemplateSources(dev),
      persistArtifact: (...args) => this.persistArtifact(...args),
    };
  }
  private placementHost(): DevLodPlacementHost {
    return {
      diagnostics: this.diagnostics,
      session: this.session,
      state: this.state,
      ctx: this.ctx,
      perf: this.perf,
      sceneCommits: this.sceneCommits,
      templateStore: this.templateStore,
      viewIndex: this.viewIndex,
      rendering: this.rendering,
      anchorDone: this.anchorDone,
      current: () => this.current(),
      rows: () => this.rows,
      selected: () => this.selected,
      anchor: () => this.anchor,
      setAnchor: (anchor) => {
        this.anchor = anchor;
      },
      viewRevision: () => this.viewRevision,
      firstModelPresented: () => this.firstModelPresented,
      measuresGeometryTracks: () => this.measureGeometryTracks,
      instancingEnabled: () => this.placement.instancingEnabled,
      instances: () => this.instances,
      setInstances: (instances) => {
        this.instances = instances;
      },
      finishAnchor: () => this.finishAnchor(),
      onModelPresented: () => this.onModelPresented(),
      key: (dev, lod) => this.key(dev, lod),
      template: (...args) => this.template(...args),
      taskIdentity: (...args) => this.taskIdentity(...args),
      wanted: () => this.wanted,
      cancelTask: (key) => this.worker?.cancelTask(key),
      updateReadiness: (row) => this.updateReadiness(row),
      requestReady: () => this.requestReady(),
      schedule: (invalidate) => this.schedule(invalidate),
    };
  }
  private readinessHost(): DevLodReadinessRuntimeHost {
    return {
      diagnostics: this.diagnostics,
      state: this.state,
      status: this.status,
      perf: this.perf,
      readiness: this.readiness,
      templateStore: this.templateStore,
      sceneCommits: this.sceneCommits,
      current: () => this.current(),
      rows: () => this.rows,
      key: (dev, lod) => this.key(dev, lod),
      worker: () => this.worker,
      instances: () => this.instances,
      instancingEnabled: () => this.placement.instancingEnabled,
      measuresGeometryTracks: () => this.measureGeometryTracks,
      cameraTimerActive: () => !!this.cameraTimer,
      scheduleTimerActive: () => !!this.timer,
      updateReadiness: (row) => this.updateReadiness(row),
      updateWriteDiagnostics: () => this.updateWriteDiagnostics(),
      schedule: (invalidate) => this.schedule(invalidate),
      requestReady: () => this.requestReady(),
    };
  }
  private patrolHost(): DevLodPatrolHost {
    return {
      diagnostics: this.diagnostics,
      state: this.state,
      session: this.session,
      templateStore: this.templateStore,
      current: () => this.current(),
      rows: () => this.rows,
      worker: () => this.worker,
      catalogLookupReady: () => this.catalogLookupReady,
      key: (dev, lod) => this.key(dev, lod),
      wanted: () => this.wanted,
      template: (...args) => this.template(...args),
    };
  }
  private selectionHost(): DevLodSelectionHost {
    return {
      diagnostics: this.diagnostics,
      perf: this.perf,
      templateStore: this.templateStore,
      sceneCommits: this.sceneCommits,
      catalogDone: this.catalogDone,
      anchorDone: this.anchorDone,
      current: () => this.current(),
      rows: () => this.rows,
      selected: () => this.selected,
      setSelected: (rootOccurrence) => {
        this.selected = rootOccurrence;
      },
      fineRequested: () => this.fineRequested,
      wanted: () => this.wanted,
      anchor: () => this.anchor,
      key: (dev, lod) => this.key(dev, lod),
      memoryPressure: () => this.memoryPressure,
      refreshMemoryPressure: () => this.refreshMemoryPressure(),
      applyOnlySelected: () => this.placement.applyOnlySelected(),
      demoteFine: (rootOccurrence) => this.placement.demoteFine(rootOccurrence),
      render: (row, lod, priority) => this.render(row, lod, priority),
      failed: (row, error, requestKey) => this.failed(row, error, requestKey),
      updateReadiness: (row) => this.updateReadiness(row),
      requestReady: () => this.requestReady(),
      schedule: () => this.schedule(),
    };
  }
  private current = () => !this.released && this.state.isCurrentSession(this.session);
  /** Benchmark-only caller keeps the raw DEV path in its private run folder. */
  templateDiagnostics() {
    return this.templateStore.templateDiagnostics();
  }
  /** Apply the strongest available browser/process-tree pressure signal. */
  private applyMemoryPressure(): void {
    this.memoryPressure = maxMemoryPressure(this.jsMemoryPressure, this.externalMemoryPressure);
    this.diagnostics.memoryPressure = this.memoryPressure;
    this.diagnostics.externalMemoryPressure = this.externalMemoryPressure;
    this.diagnostics.autoLodSuppressed =
      this.memoryPressure === 'high' || this.memoryPressure === 'critical';
    this.worker?.setMemoryPressure?.(this.memoryPressure);
    if (this.memoryPressure === 'high' || this.memoryPressure === 'critical') {
      const budget = this.templateStore.templates.budget;
      if (this.memoryPressure === 'critical') this.templateStore.templates.budget = 0;
      this.templateStore.templates.trim(this.placement.pinned());
      this.templateStore.templates.budget = budget;
      this.diagnostics.memoryTrimCount++;
    }
    this.requestReady();
  }
  /**
   * Feed the native process-tree sample back into the browser scheduler.
   * `unknown` deliberately removes only the external signal; a still-known
   * JS heap pressure remains in force.  The native value is advisory because
   * WebView2/GPU allocations are not fully visible to this runtime.
   */
  setExternalMemoryPressure(pressure: MemoryPressure): void {
    if (this.released) return;
    const changed = this.externalMemoryPressure !== pressure;
    this.externalMemoryPressure = pressure;
    this.applyMemoryPressure();
    if (changed) this.schedule();
  }
  /** Browser-visible heap pressure is a feedback signal, never a claim about
   * the full Tauri process tree or GPU residency. */
  private refreshMemoryPressure(): void {
    const memory =
      typeof performance !== 'undefined'
        ? (
            performance as Performance & {
              memory?: { usedJSHeapSize?: number; jsHeapSizeLimit?: number };
            }
          ).memory
        : undefined;
    const used = Number(memory?.usedJSHeapSize),
      limit = Number(memory?.jsHeapSizeLimit);
    if (!(used > 0) || !(limit > 0)) {
      this.jsMemoryPressure = 'unknown';
      this.diagnostics.jsHeapUsedBytes = null;
      this.diagnostics.jsHeapLimitBytes = null;
      this.applyMemoryPressure();
      return;
    }
    const ratio = used / limit;
    this.jsMemoryPressure = ratio >= 0.9 ? 'critical' : ratio >= 0.8 ? 'high' : 'normal';
    this.diagnostics.jsHeapUsedBytes = used;
    this.diagnostics.jsHeapLimitBytes = limit;
    this.applyMemoryPressure();
  }
  private key(dev: string, lod: DeviceLod) {
    return deviceTemplateCacheKey(
      this.sourceIdentity,
      dev,
      lod,
      matrixPolicy(this.session, this.state.sourceGeometry),
    );
  }
  /** Persistence tier: L0 is the durable whole-station baseline; L1 is a hot
   * near-view cache written only for selected or repeatedly requested
   * templates; L2 stays session-local by default. */
  private persistsTemplate(
    lod: DeviceLod,
    generated: boolean,
    priority: number,
    demand: number,
  ): boolean {
    if (!generated || !this.session.sourceSha256) return false;
    if (lod === 0) return true;
    return lod === 1 && (priority === 0 || demand >= 2);
  }
  private recordCacheDecision(
    devPath: string,
    lod: DeviceLod,
    status: CacheDecision['status'],
    reason?: string,
  ): void {
    this.diagnostics.cacheDecisions.push({
      key: this.key(devPath, lod),
      devPath,
      lod,
      status,
      ...(reason ? { reason } : {}),
    });
    if (this.diagnostics.cacheDecisions.length > 1024) this.diagnostics.cacheDecisions.shift();
  }

  async start(): Promise<void> {
    try {
      await this.catalog.start();
    } finally {
      this.finishCatalog();
    }
  }
  catalogMissSources(): readonly string[] {
    return this.catalog.catalogMissSources();
  }
  belongsTo(session: ProjectLoadSession): boolean {
    return (
      this.current() &&
      this.session.generation === session.generation &&
      this.session.sourceSha256 === session.sourceSha256 &&
      this.session.projectId === session.projectId
    );
  }
  notifyCoordinateAnchor(): void {
    this.placement.notifyCoordinateAnchor();
  }
  private schedule = (invalidate = true) => {
    if (!this.current()) return;
    if (invalidate) {
      this.diagnostics.currentViewReady = false;
      this.diagnostics.currentViewSettled = false;
    }
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.update();
    }, 200);
  };
  private update(): void {
    if (!this.current()) {
      this.release();
      return;
    }
    if (!this.catalogLookupReady) return;
    // A renderer may be torn down before an already queued camera callback.
    // No view computation is meaningful until a live camera exists.
    const camera = this.ctx.world?.camera?.three as THREE.Camera | undefined;
    if (!camera || cameraPoseHub(this.ctx).current.source === 'patrol') return;
    this.refreshMemoryPressure();
    this.notifyCoordinateAnchor();
    const canvas = this.ctx.world.renderer?.three?.domElement;
    const rect = canvas?.getBoundingClientRect();
    const view = createDeviceViewContext(camera, rect?.width || 1000, rect?.height || 800);
    const signature = [
      ...view.clip.elements,
      ...view.eye.toArray(),
      view.width,
      view.height,
      this.anchor ? 1 : 0,
      this.diagnostics.autoLodSuppressed ? 1 : 0,
      this.firstModelPresented ? 1 : 0,
    ];
    if (signature.some((value, i) => value !== this.viewSignature[i])) {
      this.viewRevision++;
      this.viewSignature = signature;
    }
    const candidates = this.viewIndex.query(view.frustum);
    this.diagnostics.viewIndex = { ...this.viewIndex.diagnostics };
    const wanted = new Set([...this.patrol.wantedKeys(), ...this.building]);
    this.wanted = wanted;
    const requests: Array<
      Array<{ row: Occurrence; key: string; lod: DeviceLod; priority: number }>
    > = [[], [], [], []];
    for (const row of this.rows.values()) {
      const selected = row.entry.rootOccurrence === this.selected;
      const terminal =
        row.entry.templateStatus === 'empty' || row.entry.templateStatus === 'unsupported';
      const fine = this.fineRequested.has(row.entry.rootOccurrence);
      // Most startup updates concern a few newly catalogued/placed rows. Keep
      // their policy and readiness current without re-projecting every static
      // occurrence. Admission below still runs for every wanted request.
      this.placement.updateRowLod(row, selected, fine, terminal, camera, view, candidates);
      if (terminal) continue;
      // A seed with no catalog result has no reliable visibility. Starting
      // thousands of unknown L0 requests here fills the template queue before
      // the first actual in-view bounds arrive. Direct selection remains live.
      if (row.catalogResolved === false && !selected) continue;
      const lod = row.desired!;
      const key = this.key(row.entry.devPath, lod);
      wanted.add(key);
      // Keep active placements wanted for cancellation, but leave their
      // continuation and failure handling with the scheduling turn that owns them.
      if (row.key === key || row.failedKey === key || this.rendering.get(row)?.has(key)) continue;
      // Visible L0 outranks offscreen L0; offscreen still remains wanted and
      // is reached later (aged priority prevents permanent starvation).
      const priority = selected ? 0 : lod === 0 ? (row.inView ? 1 : 3) : 2;
      if (lod === 1) cameraPoseHub(this.ctx).admitted('dev');
      requests[priority].push({ row, key, lod, priority });
    }
    // Admit visible base work before offscreen templates can occupy the host
    // slots. Preserve source order inside each priority bucket.
    for (const bucket of requests)
      for (const { row, key, lod, priority } of bucket)
        void this.render(row, lod, priority).catch((e) => this.failed(row, e, key));
    this.worker?.cancelQueued(wanted);
    this.templateStore.templates.trim(this.placement.pinned());
    for (const [key, waiter] of this.templateStore.templateWaiters)
      if (!wanted.has(key)) {
        this.templateStore.templateWaiters.delete(key);
        this.templateStore.templateQueue.delete(key);
        waiter.reject(new DOMException('DEV request left the current view', 'AbortError'));
      }
    this.diagnostics.templateResidentBytes = this.templateStore.templates.bytes;
    this.requestReady();
  }
  private render(row: Occurrence, lod: DeviceLod, priority: number): Promise<void> {
    return this.placement.render(row, lod, priority);
  }
  private failed(row: Occurrence, error: unknown, requestKey: string): void {
    this.readinessRuntime.failed(row, error, requestKey);
  }
  private ready(): void {
    this.readinessRuntime.ready();
    if (this.current() && this.diagnostics.baseRepresentationsSettled)
      this.templateStore.sceneCache?.finish();
  }
  clearSelection(): void {
    this.selection.clearSelection();
  }
  /** Pause only automatic L1 refinement/prefetch. L0 and catalog/bounds work
   * remain eligible, and an explicit refine() request can still be promoted. */
  setBackgroundPaused(paused: boolean): void {
    this.diagnostics.backgroundPaused = paused;
    this.worker?.setPaused(paused);
    this.requestReady();
  }
  setOnlySelected(only: boolean): void {
    this.placement.setOnlySelected(only);
  }
  resourceCounts() {
    const geometry = new Set<THREE.BufferGeometry>(),
      materials = new Set<THREE.Material>(),
      textures = new Set<THREE.Texture>();
    for (const row of this.templateStore.templates.values()) {
      for (const value of row.template.geometryRefs) geometry.add(value);
      for (const value of row.template.materialRefs) materials.add(value);
      for (const value of row.template.textureRefs) textures.add(value);
    }
    return {
      templateCount: this.templateStore.templates.size,
      templateParseCount: this.diagnostics.templateParses,
      sharedGeometryCount: geometry.size,
      sharedMaterialCount: materials.size,
      sharedTextureCount: textures.size,
    };
  }
  pick(
    ray: THREE.Raycaster,
    accepts?: (point: THREE.Vector3) => boolean,
  ): ReturnType<DevInstanceBatches['pick']> {
    // Instancing batches own picking when enabled; ordinary placements still
    // need a fallback so clicking a visible DEV cabinet selects that cabinet
    // instead of the IFC surface behind it.
    const batched = this.instances?.pick(ray, accepts);
    if (batched) return batched;
    if (!this.current()) return null;
    return pickVisibleDevRoot(ray, this.rows.values(), accepts);
  }
  /** Read the current placement directly; never retain a second root index. */
  getLoadedRoot(rootOccurrence: string): THREE.Group | undefined {
    return this.current() ? this.rows.get(rootOccurrence)?.group : undefined;
  }
  /** Explicit diagnostic checkpoint; no source IO or representation creation. */
  forEachLoadedRoot(
    visit: (
      occurrence: string,
      root: THREE.Group,
      lod: number,
      template?: string,
      decision?: string,
    ) => void,
  ): void {
    if (!this.current()) return;
    for (const [id, row] of this.rows)
      if (row.group) visit(id, row.group, row.displayed, row.key, row.residencyDecision);
  }
  async useStationTemplate(
    path: string,
    level: DeviceLod,
    consume: (g: THREE.Group, status: string) => void,
  ) {
    const key = this.key(path, level);
    this.building.add(key);
    try {
      await this.placement.useStationTemplate(path, level, consume);
    } finally {
      this.building.delete(key);
    }
  }
  baseRepresentationEvidence(): readonly import('../../shared/deviceRuntime.js').DevBaseEvidence[] {
    return this.current()
      ? [...this.rows.values()].flatMap((row) => (row.baseEvidence ? [row.baseEvidence] : []))
      : [];
  }
  /** Ensure an occurrence has a browser representation.  This method is used
   * by ordinary tree/search/selection flows and deliberately never requests
   * L2.  Keep the historical select name as a compatibility alias below. */
  async ensureBase(rootOccurrence: string): Promise<THREE.Group[]> {
    return this.selection.ensureBase(rootOccurrence);
  }
  /** Retry only the selected DEV's failed browser task.  Source-invalid and
   * deterministic empty/unsupported results remain isolated; they require a
   * source correction rather than an automatic retry loop. */
  async retry(rootOccurrence: string): Promise<THREE.Group[]> {
    return this.selection.retry(rootOccurrence);
  }
  /** Explicit user request for precise DEV geometry. */
  async refine(rootOccurrence: string): Promise<THREE.Group[]> {
    return this.selection.refine(rootOccurrence);
  }
  /** Release an explicitly refined occurrence back to normal browsing LOD. */
  releaseFine(rootOccurrence: string): void {
    this.selection.releaseFine(rootOccurrence);
  }
  /** Backward-compatible name.  Ordinary selection is base-only now. */
  async select(rootOccurrence: string): Promise<THREE.Group[]> {
    return this.selection.ensureBase(rootOccurrence);
  }
  async patrolDirectory(signal: AbortSignal): Promise<PatrolDirectory> {
    return this.patrol.patrolDirectory(signal);
  }
  release(): void {
    this.sources.close();
    if (this.released) return;
    this.released = true;
    this.templateStore.cancel();
    this.artifactWriter.close();
    this.finishCatalog();
    this.finishAnchor();
    if (this.timer) clearTimeout(this.timer);
    if (this.cameraTimer) clearTimeout(this.cameraTimer);
    if (this.statusTimer) clearTimeout(this.statusTimer);
    this.sceneCommits.close();
    this.timer = this.cameraTimer = this.statusTimer = null;
    this.unsubscribeCamera?.();
    window.removeEventListener('gim-toggle-background-detail', this.pauseEvent);
    this.worker?.cancel();
    for (const row of this.rows.values()) {
      if (
        row.group &&
        this.state.selection.highlightedModState?.groups.some((object) =>
          belongsTo(object, row.group),
        )
      )
        resetModHighlight(this.state);
      row.group?.removeFromParent();
      this.state.loadedXmlModGroups.delete(row.entry.instanceKey);
    }
    this.instances?.release();
    this.instances = undefined;
    this.fineRequested.clear();
    this.templateStore.releaseTemplates();
    this.readiness.clear();
    this.rows.clear();
    this.viewIndex.clear();
    this.catalog.clearHints();
    this.state.deviceUnknownBounds.clear();
  }
}

export async function startDeviceLod(
  state: AppState,
  ctx: ViewerContext,
  session: ProjectLoadSession,
  status: (text: string, detail?: string) => void,
): Promise<DevLodRuntime | undefined> {
  const scope = state.sessionScope(session);
  if (!scope.isCurrent()) return;
  if (!state.substationResourceMonitor) startSubstationResourceMonitor(state, ctx);
  if (
    state.deviceLodRuntime instanceof DevLodRuntime &&
    state.deviceLodRuntime.belongsTo(session)
  ) {
    const active = state.deviceLodRuntime;
    active.setOnlySelected(state.selection.onlySelected);
    active.notifyCoordinateAnchor();
    try {
      await active.startup;
    } catch (error) {
      if (scope.isCurrent()) throw error;
      return;
    }
    return scope.isCurrent() ? active : undefined;
  }
  const runtime = new DevLodRuntime(state, ctx, session, status);
  state.deviceLodRuntime = runtime;
  const release = scope.own(() => {
    // The AppState runtime slot releases its previous value on replacement.
    if (state.deviceLodRuntime === runtime) state.deviceLodRuntime = null;
  });
  try {
    if (!scope.isCurrent()) return;
    runtime.setExternalMemoryPressure(state.substationMemoryPressure);
    runtime.setOnlySelected(state.selection.onlySelected);
    runtime.startup = runtime.start();
    await runtime.startup;
    return scope.isCurrent() ? runtime : undefined;
  } catch (error) {
    release();
    if (scope.isCurrent()) throw error;
  }
}
