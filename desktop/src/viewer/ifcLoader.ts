import { cameraPoseHub } from './cameraPoseHub.js';
import { logger } from '../utils/logger.js';
import { observeFragmentVisualChanges } from './demandRendering.js';
import { reportBackgroundError } from '../utils/backgroundErrors.js';
import fragmentsWorkerUrl from '@thatopen/fragments/worker?url';
import type { ViewerContext } from './viewerEngine.js';
import type { ViewerState as AppState } from '../shared/viewerState.js';
import type { ProjectLoadSession } from '../shared/projectSession.js';
import { resolveWebIfcWasmBaseUrl } from './wasmAssets.js';
import { DEBUG_IFC_LOAD, DEBUG_FRAGMENTS } from '../config/debug.js';
import { debugLog, debugWarn } from '../utils/logger.js';
import { createIfcModelId } from '../gim/modelIdentity.js';
import { perfBegin, perfCurrentSession } from '../utils/perfTimings.js';
import { registerIfcLoadDiagnostic, takeIfcLoadDiagnostic } from './ifcLoadDiagnostics.js';

/** 诊断计数：仅反映已返回 Promise 的 Fragments update 是否 settle。 */
let outstandingFragmentsUpdateCount = 0;

export function getOutstandingFragmentsUpdateCount(): number {
  return outstandingFragmentsUpdateCount;
}

// 本地 acceptance harness 读取该计数；不改变 update 调度或错误处理。
(
  globalThis as { __GIM_GET_OUTSTANDING_FRAGMENTS_UPDATES__?: () => number }
).__GIM_GET_OUTSTANDING_FRAGMENTS_UPDATES__ = getOutstandingFragmentsUpdateCount;

export type ModelEventCallbacks = {
  /** 回调使用 logical modelId；Fragments 实际 key 通过第二参数传递。 */
  onModelAdded: (modelId: string, runtimeModelId: string) => void;
  onModelRemoved: (modelId: string, runtimeModelId: string) => void;
};

/**
 * 安全调用 fragments.core.update，确保 Fragments 内部异常（如 "Malformed tile"）
 * 不会变成 Uncaught promise 并中断加载链路。
 *
 * - update() 可能返回 void 或 Promise<void>（不同 OBC 版本），两者都兼容
 * - 同步抛出 → try/catch 捕获，warn 带 label 定位
 * - 异步 reject → .catch 捕获，warn 带 label 定位
 * - 不改变 web-ifc wasm 初始化逻辑
 * - 不开启 Fragments 缓存
 *
 * 日志策略：
 * - DEBUG_FRAGMENTS=true（开发环境）：输出完整 label + err，便于定位是哪个 IFC 出问题
 * - DEBUG_FRAGMENTS=false（生产环境）：静默，由全局 unhandledrejection 监听器兜底
 *
 * @param ctx Viewer 上下文
 * @param label 调用来源标识（如 'camera-controls-update' / 'model-added:<id>'），用于 warn 定位
 * @param force 是否强制重建（true 用于新模型加入）
 */
function safeFragmentsUpdate(
  ctx: ViewerContext,
  label: string,
  force = false,
  diagnostic?: { entryPath: string; source: string; sessionId: number },
): Promise<void> | void {
  const endUpdate = diagnostic
    ? perfBegin(
        `变电 Fragments cache core.update(true) · ${diagnostic.entryPath}`,
        {
          entryPath: diagnostic.entryPath,
          phase: 'fragments.core.update(true)',
          source: diagnostic.source,
        },
        { id: diagnostic.sessionId },
      )
    : undefined;
  const finishUpdate = (failed = false) => {
    endUpdate?.(undefined, {
      entryPath: diagnostic?.entryPath,
      phase: 'fragments.core.update(true)',
      source: diagnostic?.source,
      failed,
    });
  };
  try {
    const result: unknown = ctx.fragments.core.update(force);
    // 不同 OBC 版本 update 可能返回 void 或 Promise<void>
    if (result && typeof (result as Promise<void>).then === 'function') {
      outstandingFragmentsUpdateCount += 1;
      return Promise.resolve(result)
        .then(
          () => {
            finishUpdate();
          },
          (err) => {
            debugWarn(DEBUG_FRAGMENTS, `[Fragments] update failed (${label})`, err);
            finishUpdate(true);
          },
        )
        .finally(() => {
          outstandingFragmentsUpdateCount--;
        });
    } else {
      finishUpdate();
    }
  } catch (err) {
    debugWarn(DEBUG_FRAGMENTS, `[Fragments] update threw (${label})`, err);
    finishUpdate(true);
  }
}

// Viewer readiness also covers DEV-only projects, which never initialize IFC.
// Own IFC initialization by its persistent context, including concurrent calls.
// A rejected setup is removed so the next open can retry in the same window.
const engineInitializations = new WeakMap<ViewerContext, Promise<void>>();

/** 初始化 IFC 引擎；不以设备视图的交互状态判断 WASM/worker 是否就绪。 */
export async function initEngine(ctx: ViewerContext, state: AppState): Promise<void> {
  let initialization = engineInitializations.get(ctx);
  if (!initialization) {
    initialization = initializeIfcEngine(ctx);
    engineInitializations.set(ctx, initialization);
    void initialization.catch(() => {
      engineInitializations.delete(ctx);
    });
  }
  await initialization;
  state.initialized = true;
}

async function initializeIfcEngine(ctx: ViewerContext): Promise<void> {
  debugLog(DEBUG_IFC_LOAD, '[IFC Engine] init start', {
    href: window.location.href,
    origin: window.location.origin,
    baseURI: document.baseURI,
  });

  // 1. web-ifc WASM 校验 + ifcLoader.setup
  let wasmBase = '';
  try {
    debugLog(DEBUG_IFC_LOAD, '[IFC Engine] before wasm assert');
    wasmBase = await resolveWebIfcWasmBaseUrl();
    debugLog(DEBUG_IFC_LOAD, '[IFC Engine] after wasm assert, wasmBase=', wasmBase);
    debugLog(DEBUG_IFC_LOAD, '[IFC Engine] before ifcLoader.setup');
    await ctx.ifcLoader.setup({ autoSetWasm: false, wasm: { path: wasmBase, absolute: true } });
    debugLog(DEBUG_IFC_LOAD, '[IFC Engine] after ifcLoader.setup');
  } catch (err) {
    logger.error('[IFC Engine] ifcLoader.setup failed', { wasmBase, error: err });
    throw err;
  }

  // 2. Fragments worker
  try {
    debugLog(DEBUG_IFC_LOAD, '[IFC Engine] fragments workerUrl', fragmentsWorkerUrl);
    ctx.fragments.init(fragmentsWorkerUrl);
    debugLog(DEBUG_IFC_LOAD, '[IFC Engine] after fragments.init');
  } catch (err) {
    logger.error('[IFC Engine] fragments worker init failed', { error: err });
    throw err;
  }

  let busy = false,
    pending = false;
  const update = () => {
    if (busy) {
      pending = true;
      return;
    }
    pending = false;
    // 使用 safeFragmentsUpdate：相机移动触发 Fragments 重建 virtual tile 时，
    // 内部 "Malformed tile" 异常不能变成 Uncaught promise
    const result = safeFragmentsUpdate(ctx, 'camera-controls-update', false);
    if (result) {
      busy = true;
      void result
        .finally(() => {
          busy = false;
          if (pending) update();
        })
        .catch(reportBackgroundError);
    }
  };
  const unsubscribe = cameraPoseHub(ctx).subscribe(update);
  ctx.world.renderer?.onDisposed?.add(unsubscribe);
  debugLog(DEBUG_IFC_LOAD, '[IFC Engine] ready');
}

/** 注册模型生命周期事件（在 initEngine 后调用，仅首次生效） */
export function registerModelEvents(
  ctx: ViewerContext,
  state: AppState,
  callbacks: ModelEventCallbacks,
): void {
  ctx.fragments.list.onItemSet.add(({ value: model }) => {
    const runtimeModelId = model.modelId;
    const loadDiagnostic = takeIfcLoadDiagnostic(runtimeModelId);
    const endModelAdded = loadDiagnostic
      ? perfBegin(
          `变电 Fragments model-added callback · ${loadDiagnostic.entryPath}`,
          {
            entryPath: loadDiagnostic.entryPath,
            phase: 'fragments.model-added callback',
            source: loadDiagnostic.source,
          },
          { id: loadDiagnostic.sessionId },
        )
      : undefined;
    const finishModelAdded = (failed = false) => {
      endModelAdded?.(undefined, {
        entryPath: loadDiagnostic?.entryPath,
        phase: 'fragments.model-added callback',
        source: loadDiagnostic?.source,
        failed,
      });
    };
    // Fragments 事件可能在 IFC load() 的 await 之后才到达。只有当前会话
    // 登记过的 runtime ID 才能进入 scene；旧工程迟到的模型直接销毁，
    // 不更新 loadedModels/UI。
    if (!state.ifc.isCurrentRuntimeModel(runtimeModelId)) {
      debugWarn(DEBUG_FRAGMENTS, `[Fragments] 拒绝过期/未知模型: ${runtimeModelId}`);
      queueMicrotask(() => {
        try {
          void Promise.resolve(ctx.fragments.core.disposeModel(runtimeModelId)).catch(
            reportBackgroundError,
          );
        } catch {
          /* 模型可能尚未完全登记 */
        }
      });
      finishModelAdded(true);
      return;
    }
    const logicalModelId = state.ifc.resolveLogicalModelId(runtimeModelId) ?? runtimeModelId;
    // 顺序：先加入 scene + state + UI（模型生命周期状态可见），再触发 fragments update
    // 即使 update 报错（如 "Malformed tile"），模型生命周期状态也要可见，便于后续清理
    // 不让 state 与 ctx.fragments.list 继续不同步
    try {
      if (model.onViewUpdated && model.tiles) observeFragmentVisualChanges(model);
      model.getClippingPlanesEvent = () => ctx.world.renderer?.clippingPlanes ?? [];
      model.useCamera(
        ctx.world.camera.three as
          import('three').PerspectiveCamera | import('three').OrthographicCamera,
      );
      ctx.world.scene.three.add(model.object);

      state.ifc.loadedModels.set(logicalModelId, {
        modelId: logicalModelId,
        runtimeModelId,
        visible: true,
      });
      callbacks.onModelAdded(logicalModelId, runtimeModelId);

      // update(true) 强制重建 virtual tiles，最可能抛 "Malformed tile"
      // warn 中带 modelId，方便定位是哪一个 IFC 出问题
      safeFragmentsUpdate(ctx, `model-added:${model.modelId}`, true, loadDiagnostic)?.catch(
        reportBackgroundError,
      );
    } catch (err) {
      logger.error(`[IFC Loader] onItemSet failed: ${runtimeModelId}`, err);
      finishModelAdded(true);
      return;
    }
    finishModelAdded();
  });
  ctx.fragments.list.onBeforeDelete.add(({ value: model }) => {
    ctx.world.scene.three.remove(model.object);
  });
  ctx.fragments.list.onItemDeleted.add((runtimeModelId) => {
    const { logicalModelId, removed } = state.ifc.remove(runtimeModelId);
    if (removed) callbacks.onModelRemoved(logicalModelId, runtimeModelId);
  });
  ctx.fragments.core.models.materials.list.onItemSet.add(({ value: material }) => {
    if (!('isLodMaterial' in material && material.isLodMaterial)) {
      material.polygonOffset = true;
      material.polygonOffsetUnits = 1;
      material.polygonOffsetFactor = Math.random();
    }
  });
}

/** 确保引擎已初始化并注册事件（幂等，可在多处调用） */
export async function ensureEngineReady(
  ctx: ViewerContext,
  state: AppState,
  callbacks: ModelEventCallbacks,
): Promise<void> {
  await initEngine(ctx, state);
  if (!state.eventsRegistered) {
    registerModelEvents(ctx, state, callbacks);
    state.eventsRegistered = true;
  }
}

/**
 * 打开独立 IFC，以文件内容摘要查找派生缓存，并保留按需重读句柄。
 */
export async function loadStandaloneIfc(
  ctx: ViewerContext,
  name: string,
  readBytes: () => Promise<Uint8Array<ArrayBuffer>>,
  state: AppState,
  onProgress: (progress: number) => void,
  identityPath: string,
  session: ProjectLoadSession,
): Promise<'loaded' | 'duplicate' | undefined> {
  const modelId = 'attachment-' + createIfcModelId(identityPath || name);
  const isCurrent = () => state.isCurrentSession(session);
  if (!isCurrent()) return;
  const { loadBimIfc, standaloneDigest } = await import('./ifcBimLoader.js');
  if (!isCurrent()) return;
  const startedAt = performance.now();
  const bytes = await readBytes();
  if (!isCurrent()) return;
  const attachment = { ...(await standaloneDigest(bytes)), startedAt };
  if (!isCurrent()) return;
  const runtimeModelId = state.ifc.getRuntimeModelId(modelId, session);
  const previous = state.ifc.attachmentDigests.get(runtimeModelId);
  if (previous) {
    if (previous === attachment.sha) return 'duplicate';
    throw Error('同路径 IFC 已加载，内容不同。请先移除原模型再加载。');
  }
  if (state.ifc.modelOwners.has(runtimeModelId)) throw Error('同路径 IFC 正在加载');

  state.ifc.registerIfcRuntimeModel(modelId, runtimeModelId, session);
  registerIfcLoadDiagnostic(runtimeModelId, {
    entryPath: identityPath || name,
    source: 'ifc',
    sessionId: perfCurrentSession().id,
  });

  const reportProgress = (progress: number) => {
    if (isCurrent()) onProgress?.(progress);
  };
  try {
    const model = await loadBimIfc(
      ctx,
      state,
      session,
      runtimeModelId,
      modelId,
      identityPath || name,
      readBytes,
      reportProgress,
      { attachment },
    );
    if (model && isCurrent()) {
      state.ifc.attachmentDigests.set(runtimeModelId, attachment.sha);
      return 'loaded';
    }
    if (isCurrent()) throw Error('未生成 IFC 浏览模型');
  } catch (error) {
    await discardStandaloneModel(ctx, state, runtimeModelId);
    throw error;
  }
  await discardStandaloneModel(ctx, state, runtimeModelId);
}

async function discardStandaloneModel(ctx: ViewerContext, state: AppState, runtimeModelId: string) {
  takeIfcLoadDiagnostic(runtimeModelId);
  if (ctx.fragments.list.has(runtimeModelId)) {
    try {
      await ctx.fragments.core.disposeModel(runtimeModelId);
    } catch (error) {
      reportBackgroundError(error);
    }
  }
  state.ifc.remove(runtimeModelId);
}
