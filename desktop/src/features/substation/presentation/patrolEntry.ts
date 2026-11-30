import { Vector3 } from 'three';
import { pickVisibleRay } from '../../../viewer/selection.js';
import type { PatrolPose } from '../../../viewer/patrol/navigationQueryPort.js';
import { PatrolNavigationRuntime } from '../runtime/patrolNavigationRuntime.js';
import type { PatrolSession, StartKind } from './patrolSession.js';
import { waitForBrowseScene } from './patrolPreparation.js';

export class PatrolEntry {
  private search?: AbortController;
  private entryRequest = 0;
  constructor(private readonly session: PatrolSession) {}

  cancel() {
    this.search?.abort();
    this.search = undefined;
    ++this.entryRequest;
    this.session.entry = undefined;
  }
  pickStart() {
    this.cancel();
    const { port } = this.session;
    port.pickingStart = true;
    port.set('preparing', '点击道路、地坪或楼梯平台选择起点');
  }
  prepare() {
    const session = this.session,
      { port } = session;
    session.run = new AbortController();
    session.entry = undefined;
    port.pickingStart = false;
    port.compiling = true;
    port.browseReady = false;
    port.preparationProgress = undefined;
    port.set('preparing', '正在准备离线巡视场景…');
    return this.prepareStart(session.run);
  }
  private ready(pose: PatrolPose, kind: StartKind) {
    const session = this.session,
      { port } = session;
    session.entry = pose;
    port.estimated = !!pose.estimated;
    session.planned = kind;
    port.pickingStart = false;
    const label =
      kind === 'last'
        ? '已定位上次巡视位置'
        : kind === 'gate'
          ? '已定位站区大门，面向站内'
          : '自选起点已就绪';
    port.set('ready', label);
  }

  private updateFrame() {
    const session = this.session,
      { state, port } = session;
    if (
      session.frame !== state.projectCoordinateFrame ||
      session.batch !== state.geometryLoadToken
    ) {
      session.home = session.last = undefined;
      port.gateHome = false;
    }
    if (session.batch !== state.geometryLoadToken) {
      session.nav.dispose();
      session.batch = state.geometryLoadToken;
      session.nav = new PatrolNavigationRuntime(state, state.captureProjectSession());
    }
    session.frame = state.projectCoordinateFrame;
    if (
      !session.frame ||
      session.frame.confidence === 'unknown' ||
      session.frame.confidence === 'manual' ||
      !session.frameValid()
    )
      throw Error('工程坐标依据尚未确认');
  }
  private async prepareStart(owner: AbortController) {
    const session = this.session,
      { port, state } = session;
    const ticket = ++this.entryRequest;
    const attempt = new AbortController();
    this.search = attempt;
    const signal = AbortSignal.any([owner.signal, attempt.signal]);
    const current = () => session.alive(owner) && ticket === this.entryRequest && !signal.aborted;
    port.compiling = true;
    const eligible = () => {
      if (!current()) return false;
      if (!session.frameValid()) throw Error('工程坐标或几何批次已变更，请重新选择入口');
      return true;
    };
    try {
      const started = performance.now();
      await waitForBrowseScene(state, signal);
      if (!current()) return;
      this.updateFrame();
      port.browseReady = true;
      await session.nav.prepareScene(signal, (message, done, total) => {
        if (current()) {
          port.preparationProgress =
            done !== undefined && total !== undefined ? { done, total } : undefined;
          port.set('preparing', message);
        }
      });
      if (!eligible()) return;
      port.set('preparing', '正在绑定门扇场景…');
      await session.nav.activateDoors(signal);
      if (!eligible()) return;
      port.compiling = false;
      port.unknownSourceCount = session.nav.unknownSourceCount;
      await this.findStart(started, signal, eligible);
    } catch (error) {
      if (current()) {
        port.compiling = false;
        port.pickingStart = false;
        port.set('failed', error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (this.search === attempt) this.search = undefined;
    }
  }

  private async findStart(started: number, signal: AbortSignal, eligible: () => boolean) {
    const session = this.session,
      { port, nav } = session;
    if (session.last) {
      const saved = session.verified(session.last);
      if (!eligible()) return;
      if (saved) {
        session.coverageMs = performance.now() - started;
        this.ready(saved, 'last');
        return;
      }
      session.last = undefined;
    }
    const gate = await nav.stationEntrance(signal);
    if (!eligible()) return;
    if (gate) {
      session.home = gate;
      port.gateHome = true;
      session.coverageMs = performance.now() - started;
      this.ready(gate, 'gate');
      return;
    }
    if (session.home && !port.gateHome) {
      const saved = session.verified(session.home);
      if (!eligible()) return;
      if (saved) {
        session.coverageMs = performance.now() - started;
        this.ready(saved, 'manual');
        return;
      }
    }
    session.home = undefined;
    port.gateHome = false;
    port.pickingStart = true;
    port.set('preparing', '未找到可用的站区大门落脚点，请点击道路或楼面选择起点');
  }
  async choose(e: MouseEvent) {
    const session = this.session,
      { port, state, ctx, canvas, patrol, cam } = session;
    if (port.mode !== 'preparing' || !port.pickingStart || e.button !== 0 || !session.run) return;
    const owner = session.run,
      seq = ++this.entryRequest;
    const current = () => session.alive(owner) && seq === this.entryRequest;
    if (session.frame !== state.projectCoordinateFrame) {
      session.home = session.last = undefined;
      port.gateHome = false;
    }
    session.frame = state.projectCoordinateFrame;
    if (
      !session.frame ||
      session.frame.confidence === 'unknown' ||
      session.frame.confidence === 'manual' ||
      !session.frameValid()
    ) {
      port.set('preparing', '导航数据不完整：工程坐标依据尚未确认');
      return;
    }
    try {
      const hit = await pickVisibleRay(
        ctx,
        state,
        canvas,
        e.clientX,
        e.clientY,
        patrol.clip(),
        true,
      );
      if (!current()) return;
      const points = [
        hit.devHit,
        hit.near,
        hit.result && {
          point: hit.result.point,
          distance: hit.result.rayDistance ?? hit.result.distance,
        },
      ];
      const p = points.filter((x) => x?.point).sort((a, b) => a!.distance - b!.distance)[0]?.point;
      if (!p) {
        port.set('preparing', '请点击可见的道路或楼面');
        return;
      }
      const feet = p.clone().applyMatrix4(session.frame.matrix.clone().invert());
      if (!session.frameValid()) return;
      const result = session.nav.step(feet, feet);
      if ('reason' in result) {
        port.set('preparing', result.reason + '，可另选入口');
        return;
      }
      const direction = cam.three
        .getWorldDirection(new Vector3())
        .transformDirection(session.frame.matrix.clone().invert());
      this.ready(
        {
          ...result,
          yaw: session.nav.inwardYaw(result.feet) ?? Math.atan2(direction.x, direction.y),
          pitch: 0,
        },
        'manual',
      );
    } catch (error) {
      if (current()) port.set('preparing', error instanceof Error ? error.message : String(error));
    }
  }
}
