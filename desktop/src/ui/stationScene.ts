import {
  spawnSceneWorker,
  mayRestoreStation,
  keyFor,
  applyScenePick,
  targetsFor,
} from '../services/project/stationScene.js';
import type { AppState } from '../app/state.js';
import { SessionScope } from '../shared/sessionScope.js';
import type {
  StationRequest,
  StationResponse,
  Pose,
  SceneKey,
  SceneSource,
} from '../shared/stationScene.js';

import { perfMarkProductMoment } from '../utils/perfTimings.js';
import { bindStationRibbon } from './stationRibbon.js';
import { StationFrameChanged } from '../shared/stationScene.js';
import { StationToolbar } from './stationTools.js';
type Move = Extract<StationRequest, { type: 'move' }>;
function dimensions(el: HTMLElement) {
  const scale = Math.min(devicePixelRatio || 1, 2);
  return {
    width: Math.max(1, Math.round(el.clientWidth * scale)),
    height: Math.max(1, Math.round(el.clientHeight * scale)),
  };
}
function gestures(
  canvas: HTMLCanvasElement,
  send: (m: Move) => void,
  pick: (x: number, y: number, part: boolean) => void,
) {
  let last: PointerEvent | undefined, down: PointerEvent | undefined;
  canvas.onclick = (e) => e.stopPropagation();
  canvas.onpointerup = (e) => {
    if (
      e.button !== 0 ||
      !down ||
      down.pointerId !== e.pointerId ||
      Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > 4
    )
      return;
    const rect = canvas.getBoundingClientRect();
    pick(
      ((e.clientX - rect.left) * 2) / rect.width - 1,
      1 - ((e.clientY - rect.top) * 2) / rect.height,
      e.altKey,
    );
  };
  canvas.oncontextmenu = (e) => e.preventDefault();
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    last = down = e;
  };
  canvas.onlostpointercapture = () => {
    last = undefined;
  };
  canvas.onpointermove = (e) => {
    if (down && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > 4)
      down = undefined;
    if (!last || !e.buttons || e.pointerId !== last.pointerId) return;
    const h = Math.max(1, canvas.clientHeight);
    send({
      type: 'move',
      mode: e.shiftKey || e.buttons !== 1 ? 'pan' : 'rotate',
      x: (e.clientX - last.clientX) / h,
      y: (e.clientY - last.clientY) / h,
    });
    last = e;
  };
  canvas.onwheel = (e) => {
    e.preventDefault();
    send({ type: 'move', mode: 'zoom', x: 0, y: Math.max(-0.5, Math.min(0.5, e.deltaY * 0.0015)) });
  };
  canvas.ondblclick = () => send({ type: 'move', mode: 'home', x: 0, y: 0 });
}
function complete(state: AppState) {
  const dev = state.deviceLodRuntime?.diagnostics;
  return (
    state.currentProjectType === 'substation' &&
    !state.ifcLoading.pending &&
    !!state.sourceGeometry.catalog &&
    state.ifc.loadedModels.size === state.currentIfcEntries.length &&
    (dev
      ? dev.baseRepresentationsSettled === true &&
        dev.pending === 0 &&
        dev.viewPendingOccurrences === 0
      : !state.sourceGeometry.catalog?.occurrences?.length)
  );
}
export function startStationScene(state: AppState, scope: SessionScope, parent: HTMLElement) {
  if (
    !scope.isCurrent() ||
    typeof OffscreenCanvas === 'undefined' ||
    !HTMLCanvasElement.prototype.transferControlToOffscreen
  )
    return;
  const key = keyFor(scope);
  if (!key) return;
  const owner = new StationLayer(state, scope, parent, key);
  scope.own(() => owner.close());
  owner.open();
  return owner.read;
}
class StationLayer {
  private resolve!: () => void;
  readonly read = new Promise<void>((r) => {
    this.resolve = r;
  });
  private detail?: ReturnType<typeof import('../services/project/stationDetail.js').createDetail>;
  private detailId = 0;
  private detailReply?: (error?: string) => void;
  private detailRoot = '';
  private levels = document.createElement('select');
  private toolbar?: StationToolbar;
  private releaseRibbon?: () => void;
  private worker?: Worker;
  private timer?: number;
  private reader?: number;
  private readonly canvas = document.createElement('canvas');
  private readonly badge = document.createElement('div');
  private readonly label = document.createElement('span');
  private readonly action = document.createElement('button');
  private resize?: ResizeObserver;
  private pose?: Pose;
  private done = false;
  private picked?: SceneSource;
  private serial = 0;
  private readonly note = document.createElement('span');

  private ready = false;
  private hit = false;
  private saving = false;
  private compile?: ReturnType<
    typeof import('../services/project/stationCompile.js').createStationCompiler
  >;
  private finalOnly = false;
  private reject?: (error: Error) => void;
  private ack?: () => void;
  private queued?: Move;
  private drawing = false;
  constructor(
    private state: AppState,
    private scope: SessionScope,
    private parent: HTMLElement,
    private key: SceneKey,
  ) {
    this.canvas.className = 'station-quick-view';
    this.canvas.setAttribute('aria-label', '变电三维视图');
    this.badge.className = 'station-cache-status';
    this.action.type = 'button';
    this.note.className = 'station-quick-note';
    this.note.textContent = '单击选择 · Alt 单击选部件 · 双击复位';
    this.note.hidden = true;
    this.badge.append(this.label, this.action);
  }
  private current() {
    return !this.done && this.scope.isCurrent();
  }
  private spawn() {
    const worker = spawnSceneWorker();
    this.worker = worker;
    worker.onmessage = (event: MessageEvent<StationResponse>) => {
      if (this.current() && worker === this.worker) this.receive(event.data);
    };
    worker.onerror = worker.onmessageerror = () => {
      if (this.current() && worker === this.worker)
        this.receive({ type: 'failed', reason: '三维缓存线程不可用' });
    };
    return worker;
  }
  open() {
    this.reader = window.setTimeout(() => this.close(), 15000);
    void this.readAvailable().catch(() => this.close());
  }
  private async readAvailable() {
    const available = await mayRestoreStation(this.key);
    if (!this.current()) return;
    if (!available) {
      clearTimeout(this.reader);
      this.resolve();
      this.timer = window.setTimeout(() => this.poll(), 300);
      return;
    }
    const view = this.canvas.transferControlToOffscreen();
    const worker = this.spawn();
    worker.postMessage(
      {
        type: 'open',
        key: this.key,
        canvas: view,
        ...dimensions(this.parent),
      } satisfies StationRequest,
      [view],
    );
  }
  private detailReady(msg: Extract<StationResponse, { type: 'detail' }>) {
    if (msg.type === 'detail') {
      if (msg.serial !== this.detailId) return;
      if (!msg.error) {
        this.canvas.dataset.lod = String(msg.level);
        this.canvas.dataset.detailTriangles = String(msg.triangles);
        this.levels.value = String(msg.level);
      }
      this.detailReply?.(msg.error);
      this.detailReply = undefined;
      return;
    }
  }
  private receive(msg: StationResponse) {
    if (msg.type === 'preview') return this.preview(msg.draws);
    if (msg.type === 'tool') {
      this.toolbar?.receive(msg);
      this.pose = msg.pose;
      this.canvas.dataset.frame = String(msg.frame);
      return;
    }
    if (msg.type === 'detail') return this.detailReady(msg);
    if (msg.type === 'failed') {
      if (this.reject) this.reject(Error(msg.reason ?? '处理失败'));
      else this.fail(msg.reason ?? '处理失败');
      return;
    }
    if (msg.type === 'picked') {
      if (this.serial === msg.serial) this.describe(msg.source, msg.part);
      return;
    }
    if (msg.type === 'pose') {
      this.pose = msg.pose;
      this.canvas.dataset.frame = String(msg.frame);
      this.drawing = false;
      if (this.queued) {
        const m = this.queued;
        this.queued = undefined;
        this.move(m);
      }
      return;
    }
    if (msg.type === 'ack' || msg.type === 'saved') return this.acknowledge(msg);
    clearTimeout(this.reader);
    if (msg.type === 'shown' && msg.scene.directory) {
      this.pose = msg.pose;
      this.hit = true;
      this.present(msg);
      this.install(msg.scene, msg.scene.directory);
    } else {
      if (this.canvas.parentElement) return this.close();
      this.worker?.terminate();
      this.worker = undefined;
    }
    this.resolve();
    this.poll();
  }
  private acknowledge(msg: StationResponse) {
    if (msg.type === 'saved') {
      this.label.textContent = '三维场景已缓存';
      this.action.hidden = true;
      this.timer = window.setTimeout(() => this.close(), 5000);
    }
    this.ack?.();
    this.ack = undefined;
    this.reject = undefined;
  }
  private preview(draws: number) {
    if (!draws || this.hit || keyFor(this.scope)?.identity !== this.key.identity) return;
    this.parent.append(this.canvas);
    this.parent.classList.add('station-quick-active');

    if (!this.canvas.isConnected || !this.canvas.clientWidth || !this.canvas.clientHeight) return;
    for (const name of [
      'firstUsableGeometryReady',
      'firstVisibleGeometryReady',
      'firstGeometryReady',
    ] as const)
      perfMarkProductMoment(name, { source: 'station-scene', draws });
  }
  private install(
    scene: import('../shared/stationScene.js').StationHost['scene'],
    directory: import('../shared/stationScene.js').StationDirectory,
  ) {
    this.state.viewState.station = {
      directory,
      scene,
      activateTools: () => this.activateTools(),
      close: () => this.close(),
      focus: (sel, fit) => {
        if (!this.current()) return;
        if (sel && this.state.selection.selectionRequest?.origin === 'viewport' && !fit) return;
        if (!sel) this.describe(undefined, false);
        if (this.toolbar?.mode === 'walk' || this.toolbar?.mode === 'patrol')
          this.toolbar.change('orbit');
        this.serial++;
        this.changeRoot(sel?.devRoots.size === 1 ? [...sel.devRoots][0] : '');
        this.levels.disabled = !this.detailRoot;
        this.worker?.postMessage({ type: 'select', targets: targetsFor(this.state, sel), fit });
      },
      refine: (root, level = 2) => this.refine(root ?? this.detailRoot, level),
    };
    this.canvas.dataset.lod = '0';
    this.levels.setAttribute('aria-label', '选中设备精度');
    for (const [i, t] of ['首视图', 'L1 近景', 'L2 精细'].entries())
      this.levels.add(new Option(t, String(i)));
    this.levels.disabled = true;
    this.levels.onchange = () => {
      void this.refine(this.detailRoot, Number(this.levels.value) as 0 | 1 | 2).catch(() => {
        this.levels.value = this.canvas.dataset.lod ?? '0';
      });
    };
  }
  private activateTools() {
    if (!this.toolbar || this.releaseRibbon || !this.current()) return;
    this.badge.remove();
    this.releaseRibbon = bindStationRibbon(
      this.parent,
      this.state.viewerCommands,
      this.toolbar,
      (mode, y) => this.move({ type: 'move', mode, x: 0, y }),
      (command) => this.tools(command),
      [this.levels, this.note],
    );
  }
  private tools(command?: import('../shared/viewerCommands.js').ViewerCommand) {
    const open = this.state.viewState.station?.openTools;
    if (!open) return;
    const pose = this.pose;
    this.close();
    open(pose, command);
  }
  private async refine(root: string, level: 0 | 1 | 2) {
    if (!this.current() || (!root && level)) return;
    this.detailReply?.('选择已改变');
    this.detailReply = undefined;
    const serial = ++this.detailId;
    this.levels.disabled = true;
    try {
      if (level) this.note.textContent = '正在装配选中设备…';
      const parts = level ? await this.loadParts(root, level) : [];
      if (!this.current() || serial !== this.detailId) return;
      await new Promise<void>((resolve, reject) => {
        this.detailReply = (error) => (error ? reject(Error(error)) : resolve());
        this.worker?.postMessage({
          type: 'detail',
          root,
          level,
          parts,
          serial,
        } satisfies StationRequest);
      });
      if (this.current() && serial === this.detailId && !level) this.releaseClient();
      if (this.current() && serial === this.detailId)
        this.note.textContent = level ? '已切换至 L' + level : '已恢复首视图精度';
    } catch (e) {
      if (this.current() && serial === this.detailId)
        this.note.textContent = '切换失败，保留原表示';
      throw e;
    } finally {
      if (serial === this.detailId) this.levels.disabled = !this.detailRoot;
    }
  }
  private releaseClient() {
    if (this.detail) void this.detail.then((c) => c.release()).catch(() => {});
    this.detail = undefined;
  }
  private async loadParts(root: string, level: 1 | 2) {
    const mod = await import('../services/project/stationDetail.js');
    if (!this.current()) throw Error('会话已关闭');
    this.detail ??= mod.createDetail(this.state, this.scope);
    return (await this.detail).parts(root, level);
  }
  private poll() {
    if (!this.current()) return;
    if (this.state.currentProjectType && this.state.currentProjectType !== 'substation') {
      this.close();
      return;
    }
    if (this.hit && this.state.engineering.status === 'error') {
      this.label.textContent = '全站 · 工程属性不可用';
      this.showStatus();
      return;
    }
    if (this.hit && this.state.viewState.station) {
      if (
        this.state.engineering.treeStatus === 'ready' &&
        !this.state.engineering.buildPending &&
        this.state.viewState.station.openTools
      ) {
        this.ready = true;

        const counts = this.state.viewState.station.directory.counts;
        this.label.textContent =
          counts.partialOccurrences || counts.unsupportedOccurrences || counts.viewFallback
            ? '全站 · 部分来源受限'
            : '全站 · 工程已就绪';
        this.label.title =
          '部分可绘 ' +
          counts.partialOccurrences +
          '，暂不支持 ' +
          counts.unsupportedOccurrences +
          '，首视图 L1 ' +
          counts.viewL1 +
          '，L2 ' +
          counts.viewL2 +
          '，精化回退 ' +
          counts.viewFallback +
          '，IFC 远景暂缓的小孔 ' +
          counts.deferredOpenings +
          '，门窗及未确认尺寸的开洞保留';
        if (counts.partialOccurrences || counts.unsupportedOccurrences || counts.viewFallback)
          this.showStatus();
        this.canvas.dataset.ready = '1';
        this.levels.disabled = !this.detailRoot;
        if (this.picked) applyScenePick(this.state, this.scope, this.picked);
        return;
      }
      this.timer = window.setTimeout(() => this.poll(), 100);
      return;
    }
    this.pollBuild();
  }
  private pollBuild() {
    const state = this.state;
    const done = complete(state);
    if (
      state.ifc.attachmentDigests.size ||
      state.deviceLodRuntime?.diagnostics.failedOccurrences ||
      (this.saving &&
        !state.ifcLoading.pending &&
        state.ifc.loadedModels.size !== state.currentIfcEntries.length)
    )
      return this.close();
    if (
      done ||
      this.saving ||
      (!this.finalOnly &&
        state.viewState.stationCanStage &&
        state.sourceGeometry.catalog &&
        state.ifc.regionalRuntimes.size)
    ) {
      this.prepare().catch((e: unknown) => this.fail(e instanceof Error ? e.message : '保存失败'));
      return;
    }
    this.timer = window.setTimeout(() => this.poll(), 300);
  }
  private describe(source: SceneSource | undefined, part: boolean) {
    this.picked = source;
    this.changeRoot(source?.kind === 'dev' ? source.placement.root : '');
    this.levels.disabled = !this.ready || !this.detailRoot;
    if (this.ready && source) applyScenePick(this.state, this.scope, source);
    if (!source) {
      this.note.textContent = '单击选择 · Alt 单击选部件 · 双击复位';
      return;
    }
    const kind = source.kind === 'dev' ? (part ? '部件' : '设备') : 'IFC 构件';
    const detail = source.kind === 'ifc' ? '#' + source.expressId : part ? source.assemblyPath : '';
    this.note.textContent = [kind, source.label, detail].filter(Boolean).join(' · ');
  }
  private move(m: Move) {
    if (this.drawing) {
      if (this.queued?.mode === m.mode) {
        this.queued.x += m.x;
        this.queued.y += m.y;
      } else this.queued = m;
      return;
    }
    this.drawing = true;
    this.worker?.postMessage(m);
  }
  private present(msg: Extract<StationResponse, { type: 'shown' }>) {
    if (!this.canvas.parentElement) this.parent.append(this.canvas);
    this.parent.classList.add('station-quick-active');
    Object.assign(this.canvas.dataset, {
      triangles: String(msg.scene.triangles),
      devices: String(msg.scene.devRoots),
      ifc: String(msg.scene.ifcFiles),
      bytes: String(msg.scene.bytes),
      calls: String(msg.draws),
      readMs: String(msg.readMs),
      frame: '1',
    });
    this.toolbar = new StationToolbar(
      (m) => this.worker?.postMessage(m),
      this.canvas,
      () => {
        const roles = new Map<string, Map<number, string>>();
        for (const row of this.state.substationSpatialIndex?.objects ?? []) {
          let m = roles.get(row.modelId);
          if (!m) roles.set(row.modelId, (m = new Map<number, string>()));
          m.set(row.expressId, row.ifcType);
        }
        return roles;
      },
    );

    this.note.hidden = false;

    this.canvas.title = '左键旋转 · 右键平移 · 滚轮缩放 · 双击复位';
    gestures(
      this.canvas,
      (m) => {
        if (m.mode === 'rotate' && this.state.viewerCommands.snapshot.cameraMode === 'pan')
          m.mode = 'pan';
        this.move(m);
      },
      (x, y, part) => {
        if (this.toolbar?.point(x, y)) return;
        this.picked = undefined;
        this.worker?.postMessage({
          type: 'pick',
          x,
          y,
          part,
          serial: ++this.serial,
        } satisfies StationRequest);
      },
    );
    performance.mark('gim-station-first-draw');
    if (
      msg.scene.directory &&
      msg.draws > 0 &&
      this.canvas.isConnected &&
      this.canvas.clientWidth > 0 &&
      this.canvas.clientHeight > 0
    ) {
      const meta = { source: 'station-scene', draws: msg.draws };
      for (const name of [
        'firstUsableGeometryReady',
        'firstVisibleGeometryReady',
        'firstGeometryReady',
        'interactive',
      ] as const)
        perfMarkProductMoment(name, meta);
    }
    this.resize = new ResizeObserver(() =>
      this.worker?.postMessage({ type: 'size', ...dimensions(this.parent) }),
    );
    this.resize.observe(this.parent);

    document.addEventListener('keydown', this.escape, true);
  }
  private escape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !this.hit) return;
    if (this.toolbar && this.toolbar.mode !== 'orbit') this.toolbar.change('orbit');
    else this.state.viewState.station?.focus(null, false);
  };
  private changeRoot(root: string) {
    if (root === this.detailRoot) return;
    this.detailRoot = root;
    this.detailReply?.('选择已更改');
    this.detailReply = undefined;
    this.detailId++;
    this.levels.value = '0';
    const lod = this.state.viewState.station?.directory.viewLevels?.get(root) ?? 0;
    if (this.levels.options[0]) this.levels.options[0].text = root ? '首视图 L' + lod : '首视图';
    this.canvas.dataset.lod = '0';
  }
  private send = (message: StationRequest) =>
    new Promise<void>((resolve, reject) => {
      if (!this.current() || !this.worker) {
        reject(Error('工程已关闭'));
        return;
      }
      this.ack = resolve;
      this.reject = reject;
      this.worker.postMessage(message, message.type === 'ifc' ? [message.bytes.buffer] : []);
    });
  private showStatus(action = false) {
    this.action.hidden = !action;
    document.querySelector('#status-bar .status-mid')?.prepend(this.badge);
  }
  private async beginBuild() {
    const { createStationCompiler } = await this.scope.read(
      () => import('../services/project/stationCompile.js'),
    );
    if (!this.current()) return;
    const worker = this.spawn();
    const scope = new SessionScope(
      this.scope.session,
      () => this.current() && worker === this.worker,
      () => {},
    );
    const progress = (s: string) => {
      if (scope.isCurrent()) this.label.textContent = '缓存三维场景 · ' + s;
    };
    this.showStatus(true);
    progress('准备模型');
    this.action.hidden = false;
    this.action.disabled = false;
    this.action.textContent = '取消';
    this.action.onclick = () => this.close();
    this.compile = createStationCompiler(this.state, scope, this.send, progress, this.key);
    this.state.viewState.stageStationInput = this.compile.offer;
  }
  private async prepare() {
    if (!this.current() || this.state.ifc.attachmentDigests.size) return this.close();
    if (!this.compile) {
      this.saving = true;
      this.state.viewState.stationSceneSaving = true;
      await this.beginBuild();
    }
    if (!this.current() || !this.compile) return;
    const ready = () =>
      this.current() && complete(this.state) && keyFor(this.scope)?.identity === this.key.identity;
    const published = await this.compile(ready).catch((error: unknown) => {
      if (!(error instanceof StationFrameChanged) || this.finalOnly || !this.current()) throw error;
      // A later site alignment invalidates staged coordinates. Rebuild once
      // from the final frames instead of publishing a mixture of both.
      this.finalOnly = true;
      this.stop();
      this.badge.remove();
      return false;
    });
    if (!this.current()) return;
    if (published) this.stop();
    else if (keyFor(this.scope)?.identity !== this.key.identity) this.close();
    else this.timer = window.setTimeout(() => this.poll(), 120);
  }
  private stop() {
    this.worker?.terminate();
    this.worker = undefined;
    if (this.saving && this.scope.isCurrent()) {
      this.state.viewState.stationSceneSaving = false;
      this.state.viewState.stageStationInput = undefined;
    }
    this.saving = false;
    this.compile = undefined;
    this.reject?.(Error('缓存写入已取消'));
    this.reject = undefined;
    this.ack = undefined;
  }
  private fail(reason: string) {
    if (!this.current()) return;
    if (!this.saving) {
      if (this.state.viewState.station?.openTools) {
        this.tools();
        return;
      }
      this.close();
      return;
    }
    this.stop();
    this.label.textContent = '三维缓存未写入 · ' + reason.slice(0, 100);
    this.action.textContent = '重试';
    this.action.onclick = () => {
      this.action.disabled = true;
      this.prepare().catch(() => this.fail('请重新打开工程后重试'));
    };
  }
  close() {
    if (this.done) return;
    this.done = true;
    this.resolve();
    this.detailReply?.('场景已关闭');
    if (this.scope.isCurrent() && this.hit) this.state.viewState.station = undefined;
    this.releaseClient();
    clearTimeout(this.timer);
    clearTimeout(this.reader);
    this.resize?.disconnect();

    document.removeEventListener('keydown', this.escape, true);
    this.releaseRibbon?.();
    this.toolbar?.close();
    const attached = this.canvas.parentElement === this.parent;
    this.canvas.remove();
    this.badge.remove();
    if (attached && !this.parent.querySelector('.station-quick-view'))
      this.parent.classList.remove('station-quick-active');
    this.stop();
  }
}
