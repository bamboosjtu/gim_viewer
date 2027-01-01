/** Owns the visible DEV occurrence: view LOD policy, render tasks and scene placement commits. */
import * as THREE from 'three';
import { measurementRun } from '../../measurement/runtime.js';
import type { AppState, ProjectLoadSession } from '../../app/state.js';
import { isDevInstanceBatchesEnabled, isDevSceneCacheEnabled } from '../../config/features.js';
import { logger } from '../../utils/logger.js';
import {
  perfMark,
  perfMarkProductMoment,
  perfMeasureTaskPhase,
  perfRecordTaskPhase,
  type PerfSession,
  type PerfTaskIdentity,
} from '../../utils/perfTimings.js';
import { RevisionSet } from '../../utils/byteLru.js';
import { BoxViewIndex } from '../../viewer/boxViewIndex.js';
import { DevInstanceBatches } from '../../viewer/devInstanceBatches.js';
import {
  chooseDeviceLod,
  createDeviceViewContext,
  deviceViewMetrics,
  type DeviceLod,
} from '../../viewer/devLodPolicy.js';
import { requestObjectRender, setRenderVisibility } from '../../viewer/demandRendering.js';
import type { ViewerContext } from '../../viewer/viewerEngine.js';
import { observeFirstGeometry } from '../presentation/geometryPresentationService.js';
import { createSourcePlacementMatrix } from './devGlbTemplateRuntime.js';
import {
  detachDevPlacementHighlights,
  prepareDevPlacement,
  restoreDevPlacementHighlights,
} from './devLodPlacement.js';
import type { DevLodSceneCommits } from './devLodSceneCommits.js';
import type { DevLodDiagnostics } from './devLodDiagnostics.js';
import type { DevLodTemplateStore } from './devLodTemplateStore.js';
import type { Occurrence, TemplateRow } from './devLodTypes.js';
import { boxTuple, tupleBox } from './devSpatialCatalog.js';

interface ViewEvaluation {
  revision: number;
  selected: boolean;
  fine: boolean;
  entry: Occurrence['entry'];
  status: Occurrence['entry']['templateStatus'];
  box: THREE.Box3 | null;
  bounds: number[];
  group: Occurrence['group'];
  displayed: DeviceLod;
  desired: DeviceLod | null;
  browseDesired: DeviceLod | null;
  key?: string;
  failedKey?: string;
  geometryStatus: Occurrence['geometryStatus'];
  inView: boolean;
  catalogResolved: Occurrence['catalogResolved'];
}

/** Explicit runtime port; placement code never reaches into runtime fields directly. */
export interface DevLodPlacementHost {
  readonly diagnostics: DevLodDiagnostics;
  readonly session: ProjectLoadSession;
  readonly state: AppState;
  readonly ctx: ViewerContext;
  readonly perf: PerfSession;
  readonly sceneCommits: DevLodSceneCommits;
  readonly templateStore: DevLodTemplateStore;
  readonly viewIndex: BoxViewIndex;
  readonly rendering: WeakMap<Occurrence, Map<string, Promise<void>>>;
  readonly anchorDone: Promise<void>;
  current(): boolean;
  rows(): Map<string, Occurrence>;
  selected(): string;
  anchor(): THREE.Matrix4 | null;
  setAnchor(anchor: THREE.Matrix4): void;
  viewRevision(): number;
  firstModelPresented(): boolean;
  measuresGeometryTracks(): boolean;
  instancingEnabled(): boolean;
  instances(): DevInstanceBatches | undefined;
  setInstances(instances: DevInstanceBatches | undefined): void;
  finishAnchor(): void;
  onModelPresented(): void;
  key(dev: string, lod: DeviceLod): string;
  template(
    ...args: Parameters<DevLodTemplateStore['template']>
  ): ReturnType<DevLodTemplateStore['template']>;
  taskIdentity(source: string, kind: string, lod?: DeviceLod, priority?: number): PerfTaskIdentity;
  wanted(): Set<string>;
  cancelTask(key: string): void;
  updateReadiness(row: Occurrence): void;
  requestReady(): void;
  schedule(invalidate?: boolean): void;
}

export class DevLodPlacementRuntime {
  private readonly batchEnabled = isDevInstanceBatchesEnabled();
  private readonly evaluatedRows = new WeakMap<Occurrence, ViewEvaluation>();
  private onlySelected = false;
  private displayedPins = new Map<string, number>();
  private readonly pinKeys = new RevisionSet<string>();
  private readonly placementUsers = new Map<string, number>();

  constructor(private readonly host: DevLodPlacementHost) {}

  get instancingEnabled(): boolean {
    return this.batchEnabled;
  }

  setOnlySelected(only: boolean): void {
    this.onlySelected = only;
    this.applyOnlySelected();
  }

  pinned(): Set<string> {
    return this.pinKeys;
  }

  /** Explicit scene visibility for the only-selected browsing mode. */
  applyOnlySelected(): void {
    const { host } = this;
    for (const [key, row] of host.rows()) {
      if (row.group) {
        setRenderVisibility(
          row.group,
          !this.onlySelected ||
            ((
              host.state.selection.patrolIsolation?.representation ??
              host.state.selection.representationSelection
            )?.devRoots.has(row.entry.rootOccurrence ?? key) ??
              (row.entry.rootOccurrence ?? key) === host.selected()),
        );
        host.state.engineeringGeometryFilter?.(row.group);
      }
    }
    host.instances()?.sync();
  }

  /** Demote one explicitly refined occurrence; shared L2 work stays wanted. */
  demoteFine(rootOccurrence: string): void {
    const { host } = this;
    const row = host.rows().get(rootOccurrence);
    if (!row || row.desired !== 2) return;
    row.desired = row.browseDesired ?? (Math.min(1, row.displayed) as DeviceLod);
    host.updateReadiness(row);
    const key = host.key(row.entry.devPath, 2);
    const shared = [...host.rows().values()].some(
      (other) => other !== row && other.desired === 2 && host.key(other.entry.devPath, 2) === key,
    );
    if (!shared) {
      host.wanted().delete(key);
      host.cancelTask(key);
    }
  }

  /** Project every live occurrence into the current coordinate anchor. */
  notifyCoordinateAnchor(): void {
    const { host } = this;
    if (!host.current()) return;
    const matrix = host.state.projectSourceToViewerMatrix;
    if (!matrix || host.anchor()?.equals(matrix)) return;
    host.setAnchor(matrix.clone());
    host.diagnostics.anchorReady = true;
    host.finishAnchor();
    for (const row of host.rows().values()) {
      const placement = matrix
        .clone()
        .multiply(createSourcePlacementMatrix(row.entry.placementMatrix));
      row.box =
        row.entry.boundsQuality === 'conservative' && row.entry.sourceBounds
          ? boxTuple(row.entry.sourceBounds).applyMatrix4(placement)
          : null;
      host.viewIndex.set(row.entry.rootOccurrence, row.box);
      if (row.group) {
        row.group.matrix.copy(placement);
        row.group.updateMatrixWorld(true);
      }
      if (row.pickBounds && row.pickLocalBounds)
        row.pickBounds.copy(row.pickLocalBounds).applyMatrix4(placement);
    }
    host.instances()?.sync();
    host.schedule();
    requestObjectRender(host.state.modRootGroup);
  }

  private rememberView(row: Occurrence, selected: boolean, fine: boolean): void {
    this.evaluatedRows.set(row, {
      revision: this.host.viewRevision(),
      selected,
      fine,
      entry: row.entry,
      status: row.entry.templateStatus,
      box: row.box,
      bounds: row.box ? [...row.box.min.toArray(), ...row.box.max.toArray()] : [],
      group: row.group,
      displayed: row.displayed,
      desired: row.desired,
      browseDesired: row.browseDesired,
      key: row.key,
      failedKey: row.failedKey,
      geometryStatus: row.geometryStatus,
      inView: row.inView,
      catalogResolved: row.catalogResolved,
    });
  }

  private viewUnchanged(row: Occurrence, selected: boolean, fine: boolean): boolean {
    const old = this.evaluatedRows.get(row),
      box = row.box;
    return (
      !!old &&
      old.revision === this.host.viewRevision() &&
      old.selected === selected &&
      old.fine === fine &&
      old.entry === row.entry &&
      old.status === row.entry.templateStatus &&
      old.box === box &&
      old.group === row.group &&
      old.displayed === row.displayed &&
      old.desired === row.desired &&
      old.browseDesired === row.browseDesired &&
      old.key === row.key &&
      old.failedKey === row.failedKey &&
      old.geometryStatus === row.geometryStatus &&
      old.inView === row.inView &&
      old.catalogResolved === row.catalogResolved &&
      (!box ||
        (old.bounds[0] === box.min.x &&
          old.bounds[1] === box.min.y &&
          old.bounds[2] === box.min.z &&
          old.bounds[3] === box.max.x &&
          old.bounds[4] === box.max.y &&
          old.bounds[5] === box.max.z))
    );
  }

  updateRowLod(
    row: Occurrence,
    selected: boolean,
    fine: boolean,
    terminal: boolean,
    camera: THREE.Camera,
    view: ReturnType<typeof createDeviceViewContext>,
    candidates: ReadonlySet<string>,
  ): void {
    const { host } = this;
    if (this.viewUnchanged(row, selected, fine)) return;
    const metrics =
      host.anchor() && row.box && candidates.has(row.entry.rootOccurrence)
        ? deviceViewMetrics(row.box, camera, view.width, view.height, view)
        : null;
    // Unknown bounds are not evidence of visibility. They still receive an
    // automatic LOD0 in the background; only catalogued boxes decide whether
    // the current view is blocked on this occurrence.
    row.inView = selected || (row.box && metrics ? metrics.visible : false);
    if (terminal) {
      row.desired = 0;
      host.updateReadiness(row);
      this.rememberView(row, selected, fine);
      return;
    }
    // Unknown ranges compile actual supported geometry automatically. No
    // invented box, false culling or tree-selection prerequisite is used.
    // Selection only raises scheduling priority.  L2 is an explicit user
    // action (refine()); camera proximity and an ordinary click must stay in
    // the inexpensive browser representation.  This is the key boundary
    // between browsing and the fine-model workflow.
    const needsBase = !row.group || !host.firstModelPresented();
    const suppressed = host.diagnostics.autoLodSuppressed;
    const browseLod: DeviceLod = needsBase
      ? 0
      : suppressed
        ? row.inView
          ? (Math.min(1, row.displayed) as DeviceLod)
          : 0
        : metrics
          ? chooseDeviceLod(row.displayed, metrics.visible, metrics.pixels)
          : 0;
    row.browseDesired = browseLod;
    const lod = fine ? 2 : browseLod;
    if (import.meta.env.VITE_GIM_BENCHMARK === '1')
      recordLodDecision(row, fine, needsBase, suppressed, metrics?.visible);
    row.desired = lod;
    host.updateReadiness(row);
    this.rememberView(row, selected, fine);
  }

  render(row: Occurrence, lod: DeviceLod, priority: number): Promise<void> {
    let tasks = this.host.rendering.get(row);
    if (!tasks) {
      tasks = new Map();
      this.host.rendering.set(row, tasks);
    }
    const key = this.host.key(row.entry.devPath, lod);
    const existing = tasks.get(key);
    if (existing) return existing;
    const task = this.renderOnce(row, lod, priority).finally(() => tasks.delete(key));
    tasks.set(key, task);
    return task;
  }

  async useStationTemplate(
    path: string,
    level: DeviceLod,
    consume: (group: THREE.Group, status: string) => void,
  ) {
    const { host } = this,
      key = host.key(path, level);
    this.placementUsers.set(key, (this.placementUsers.get(key) ?? 0) + 1);
    this.pinKeys.add(key);
    try {
      // The station writer waits for one pinned template at a time. Pausing this
      // request with speculative LOD upgrades would stall publication under pressure.
      const template = await host.template(path, level, level === 0 ? 1 : 0);
      if (!host.current() || !template) throw Error('缺少设备基础模板');
      consume(template.template.scene, template.status);
    } finally {
      this.dropPin(key);
    }
  }
  private dropPin(key: string) {
    const users = (this.placementUsers.get(key) ?? 1) - 1;
    if (users) this.placementUsers.set(key, users);
    else this.placementUsers.delete(key);
    if (!users && !this.displayedPins.has(key)) this.pinKeys.delete(key);
    this.host.templateStore.templates.trim(this.pinned());
  }
  private async renderOnce(row: Occurrence, lod: DeviceLod, priority: number): Promise<void> {
    const { host } = this;
    const key = host.key(row.entry.devPath, lod);
    this.placementUsers.set(key, (this.placementUsers.get(key) ?? 0) + 1);
    this.pinKeys.add(key);
    try {
      const template = await host.template(row.entry.devPath, lod, priority);
      if (!host.current() || row.desired !== lod || row.key === key) return;
      if (!template) {
        if (row.entry.templateStatus === 'empty') {
          host.templateStore.nullResults.set(key, 'empty');
          host.requestReady();
          return;
        }
        row.entry.templateStatus = host.templateStore.nullResults.get(key) ?? 'failed';
        host.updateReadiness(row);
        host.requestReady();
        return;
      }
      if (!host.anchor())
        await perfMeasureTaskPhase(
          template.task ?? host.taskIdentity(row.entry.devPath, 'placement', lod, priority),
          'anchorQueue',
          () => host.anchorDone,
          host.perf,
        );
      if (!host.current() || row.desired !== lod || row.key === key) return;
      const trace = {
        ...(template.task ?? host.taskIdentity(row.entry.devPath, 'placement', lod, priority)),
        priority,
        instanceKey: row.entry.instanceKey,
      };
      const commitQueuedAt = performance.now();
      await perfMeasureTaskPhase(
        trace,
        'sceneSubmitWall',
        () =>
          host.sceneCommits.submit(
            priority,
            () => this.commitPlacement(row, lod, key, template, trace, commitQueuedAt),
            row.entry.rootOccurrence,
            lod > 0,
          ),
        host.perf,
      );
    } finally {
      this.dropPin(key);
    }
  }

  private observePlacement(): void {
    const { host } = this;
    if (host.measuresGeometryTracks())
      perfMarkProductMoment('devFirstUsable', { scope: 'geometry-commit' }, host.perf);
    perfMarkProductMoment(
      'firstUsableGeometryReady',
      { kind: 'dev', scope: 'geometry-commit' },
      host.perf,
    );
    void observeFirstGeometry(
      host.state,
      host.ctx,
      host.state.modRootGroup!,
      host.session,
      () => host.onModelPresented(),
      host.perf,
      'dev',
    ).catch((error) => {
      if (host.current()) logger.warn('[Geometry presentation]', error);
    });
  }

  private recordPlacementFingerprint(
    row: Occurrence,
    lod: DeviceLod,
    template: TemplateRow,
    worldBounds: THREE.Box3,
  ): void {
    const { host } = this;
    if (host.diagnostics.fingerprints.length < 64 || row.entry.rootOccurrence === host.selected()) {
      const local = template.bounds,
        world = worldBounds;
      const fingerprint = {
        sourceSha: host.session.sourceSha256,
        devPath: row.entry.devPath,
        instanceKey: row.entry.instanceKey,
        lod,
        templateSha: template.sha,
        localBounds: tupleBox(local),
        placementMatrix: row.entry.placementMatrix,
        firstIfc: host.state.currentIfcEntries[0]?.path,
        projectMatrix: host.state.projectSourceToViewerMatrix?.toArray(),
        worldBounds: tupleBox(world),
        center: world.getCenter(new THREE.Vector3()).toArray(),
      };
      host.diagnostics.fingerprints.push(fingerprint);
      if (host.diagnostics.fingerprints.length > 128) host.diagnostics.fingerprints.shift();
      perfMark('DEV placement fingerprint', fingerprint, host.perf);
    }
  }

  private commitPlacement(
    row: Occurrence,
    lod: DeviceLod,
    key: string,
    template: TemplateRow,
    trace: PerfTaskIdentity,
    commitQueuedAt: number,
  ): void {
    const { host } = this;
    if (!host.current() || row.desired !== lod || row.key === key) return;
    const started = performance.now();
    perfRecordTaskPhase(trace, 'sceneCommitQueue', started - commitQueuedAt, host.perf);
    const { group, worldBounds } = prepareDevPlacement(row, template, lod, host.anchor());
    const highlightScopes = detachDevPlacementHighlights(host.state, row);
    if (row.group) host.instances()?.remove(row.group);
    host.state.modRootGroup!.add(group);
    row.group?.removeFromParent();
    this.observePlacement();
    if (row.key) {
      const count = (this.displayedPins.get(row.key) ?? 1) - 1;
      if (count) this.displayedPins.set(row.key, count);
      else {
        this.displayedPins.delete(row.key);
        if (!this.placementUsers.has(row.key)) this.pinKeys.delete(row.key);
      }
    }
    this.displayedPins.set(key, (this.displayedPins.get(key) ?? 0) + 1);
    row.group = group;
    row.pickLocalBounds = template.bounds;
    row.pickBounds = worldBounds;
    row.key = key;
    row.displayed = lod;
    row.entry.templateStatus = 'ready';
    if (lod === 0)
      row.baseEvidence = {
        id: row.entry.rootOccurrence,
        sha: template.sha,
        bounds: [...template.bounds.min.toArray(), ...template.bounds.max.toArray()],
        matrix: host.anchor()!.clone().invert().multiply(group.matrix).elements.slice(),
        status: template.status,
        simplifiedBooleans: template.diagnostics.simplifiedBooleans ?? 0,
      };
    group.visible =
      !this.onlySelected ||
      ((
        host.state.selection.patrolIsolation?.representation ??
        host.state.selection.representationSelection
      )?.devRoots.has(row.entry.rootOccurrence) ??
        row.entry.rootOccurrence === host.selected());
    host.state.engineeringGeometryFilter?.(group);
    if (this.batchEnabled) {
      let instances = host.instances();
      if (!instances) {
        instances = new DevInstanceBatches(host.state.modRootGroup!, isDevSceneCacheEnabled());
        host.setInstances(instances);
      }
      instances.add(group, lod < 2);
    }
    row.geometryStatus = template.status;
    row.failedKey = undefined;
    host.updateReadiness(row);
    host.state.loadedXmlModGroups.set(row.entry.instanceKey, group);
    restoreDevPlacementHighlights(host.state, group, highlightScopes);
    host.state.engineeringRepresentationChanged?.(row.entry.rootOccurrence);
    this.recordPlacementFingerprint(row, lod, template, worldBounds);
    host.diagnostics.shown = host.state.loadedXmlModGroups.size;
    host.diagnostics.sceneCommitCount++;
    host.diagnostics.sceneCommitMaxMs = Math.max(
      host.diagnostics.sceneCommitMaxMs,
      performance.now() - started,
    );
    perfRecordTaskPhase(trace, 'placementCommit', performance.now() - started, host.perf);
    host.requestReady();
    host.schedule(); // Reconsider detail only after a base representation exists.
  }
}

function recordLodDecision(
  row: Occurrence,
  fine: boolean,
  needsBase: boolean,
  suppressed: boolean,
  visible?: boolean,
) {
  if (measurementRun().collector.mode !== 'diagnostic') return;
  if (fine) row.residencyDecision = 'explicit';
  else if (needsBase) row.residencyDecision = 'base';
  else if (suppressed) row.residencyDecision = 'pressure';
  else row.residencyDecision = visible ? 'projected' : 'outside';
}
