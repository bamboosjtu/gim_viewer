import type { OrthoPerspectiveCamera } from '@thatopen/components';
import type { AppState } from '../../../app/state.js';
import type { SessionScope } from '../../../shared/sessionScope.js';
import type { ViewerRuntimeWithUI } from '../../../services/presentation/viewerUIBinding.js';
import { cameraPoseHub } from '../../../viewer/cameraPoseHub.js';
import type { FirstPersonController } from '../../../viewer/patrol/firstPersonController.js';
import type { PatrolPose } from '@gim/patrol-core/navigation';
import { PatrolOperationOwner } from '../../../viewer/patrol/patrolSessionController.js';
import { PatrolNavigationRuntime } from '../runtime/patrolNavigationRuntime.js';
import { bindPatrolDoorTarget } from './patrolDoorTarget.js';
import type { capturePatrolWorkspace } from './patrolWorkspace.js';

export type StartKind = 'gate' | 'last' | 'manual';

export class PatrolSession {
  readonly cam: OrthoPerspectiveCamera;
  readonly hub: ReturnType<typeof cameraPoseHub>;
  readonly door: ReturnType<typeof bindPatrolDoorTarget>;
  private readonly renderer: ViewerRuntimeWithUI['ctx']['world']['renderer'];
  readonly operations = new PatrolOperationOwner();
  readonly unsubscribeDoor: () => void;
  nav: PatrolNavigationRuntime;
  frame: AppState['projectCoordinateFrame'];
  batch: number;
  run?: AbortController;
  pendingDoor?: AbortController;
  walker?: FirstPersonController;
  entry?: PatrolPose;
  home?: PatrolPose;
  last?: PatrolPose;
  planned: StartKind = 'manual';
  coverageMs?: number;
  snapshot?: ReturnType<typeof capturePatrolWorkspace>;
  private trace?: ReturnType<typeof this.hub.startAdmissionTrace>;
  private drawCount = 0;
  private draw = () => {
    this.drawCount++;
  };

  constructor(
    readonly state: AppState,
    readonly scope: SessionScope,
    readonly ctx: ViewerRuntimeWithUI['ctx'],
    readonly patrol: NonNullable<ViewerRuntimeWithUI['patrol']>,
    readonly canvas: HTMLCanvasElement,
    readonly show: (message: string) => void,
  ) {
    this.renderer = ctx.world.renderer;
    this.cam = ctx.world.camera as OrthoPerspectiveCamera;
    this.hub = cameraPoseHub(ctx);
    this.frame = state.projectCoordinateFrame;
    this.batch = state.geometryLoadToken;
    this.nav = new PatrolNavigationRuntime(state, state.captureProjectSession());
    this.door = bindPatrolDoorTarget(
      state.navigation,
      () => {
        const pose = this.walker?.position();
        return pose && this.frameValid()
          ? this.nav.nearestInteraction(pose.feet, pose.yaw, pose.pitch)
          : undefined;
      },
      (id) => this.nav.interactionPrompt(id),
    );
    this.unsubscribeDoor = this.hub.subscribe(this.door.refresh);
    this.hub.claim('orbit', scope.session.generation);
    state.navigation.evidence = () => this.evidence();
  }

  get port() {
    return this.state.navigation;
  }
  alive(owner: AbortController | undefined) {
    return !!owner && owner === this.run && !owner.signal.aborted && this.scope.isCurrent();
  }
  frameValid = () =>
    this.scope.isCurrent() &&
    this.frame === this.state.projectCoordinateFrame &&
    this.state.projectSourceToViewerMatrix === this.frame?.matrix &&
    this.batch === this.state.geometryLoadToken;

  startTrace() {
    this.trace = this.hub.startAdmissionTrace();
    this.drawCount = 0;
    this.renderer?.onBeforeUpdate?.add(this.draw);
  }
  stopTrace() {
    this.renderer?.onBeforeUpdate?.remove(this.draw);
    this.hub.stopAdmissionTrace();
  }
  verified(pose: PatrolPose): PatrolPose | undefined {
    const hit = this.nav.step(pose.feet, pose.feet);
    if ('feet' in hit && hit.sourceId === pose.sourceId)
      return { ...pose, ...hit, estimated: hit.estimated };
  }
  private evidence() {
    const { port, nav, coverageMs, planned, walker, home, drawCount, trace } = this;
    return {
      mode: port.mode,
      door: nav.lastDoorCheck,
      lastBlocker: nav.lastBlocker,
      sourceSha256: this.state.currentSourceSha256,
      doorAudit: nav.doorAudit,
      coverageMs,
      startKind: planned,
      feet: walker?.feet.toArray(),
      supportSourceId: walker?.position().sourceId,
      home: home ? { feet: home.feet.toArray(), yaw: home.yaw, gate: port.gateHome } : undefined,
      estimatedSectionOccurrences: nav.metrics.estimatedSectionOccurrences,
      unknownSourceCount: nav.unknownSourceCount,
      drawCount,
      capped: walker?.capped,
      movement: summarize(walker?.tickMs ?? []),
      collision: summarize(nav.metrics.queryMs),
      admission: { dev: summarize(trace?.dev ?? []), ifc: summarize(trace?.ifc ?? []) },
      cache: {
        assetsBuilt: nav.metrics.assetBuilds,
        assetsHit: nav.metrics.assetHits,
        blocksPrepared: nav.metrics.blocks,
        sceneCacheHit: nav.metrics.fromCache,
        sceneCached: nav.metrics.persisted,
        sourcesPrepared: nav.metrics.sourcesPrepared,
        unavailableSources: nav.metrics.unavailableSources,
        residentSweepSteps: nav.metrics.residentSweepSteps,
        missingSweepSteps: nav.metrics.missingSweepSteps,
      },
    };
  }
}
function summarize(a: number[]) {
  const values = [...a].sort((x, y) => x - y);
  const at = (p: number) => values[Math.ceil(values.length * p) - 1] ?? null;
  return { count: values.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}
