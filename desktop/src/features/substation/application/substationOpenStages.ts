import { logger } from '../../../utils/logger.js';
import { reportBackgroundError } from '../../../utils/backgroundErrors.js';
import { beginEngineeringBuild } from '../../../services/engineering/engineeringService.js';
import { isTauri } from '@desktop/runtime.js';
import { DEBUG_GIM_CACHE } from '../../../config/debug.js';
import { debugLog } from '../../../utils/logger.js';
import {
  setProjectIdentity,
  refreshNavigatorTitle,
} from '../../../services/presentation/shell_projectBar.js';
import type { GimRuntimeOpenContext } from '../../../services/project/gimOpenCore.js';
import type { validateGimCache } from '@desktop/database.js';
import { hydrateNativeSmallFiles } from '../../../services/project/nativeSmallFileHydration.js';
import type { IfcEntry } from '../../../gim/types.js';
import type { SubstationIfcDeferredOptions } from '../runtime/substationIfcDeferred.js';
import { perfMarkProductMoment } from '../../../utils/perfTimings.js';
import { setSubstationViewerInteractive } from '../runtime/substationLoadingState.js';
import { perfBegin, perfMark } from '../../../utils/perfTimings.js';
import { showLoading, hideLoading } from '../../../services/project/gimOpenCore.js';
import { createWarmSpatialSemanticStarter } from '../runtime/spatial/substationSpatialWorkflow.js';
import { buildAndCommitSubstationStdSld } from '../runtime/substationDocumentRuntime.js';
import { loadAllIfcFiles } from '../runtime/substationIfcRuntime.js';
import { publishSubstationWarmCore } from '../runtime/substationWarmCore.js';
import { releaseWarmIfcAttempt } from '../runtime/substationWarmAttempt.js';
import type { SessionScope } from '../../../shared/sessionScope.js';
import type { PerfSession } from '../../../utils/perfTimings.js';
import { prepareSubstationColdSource } from './substationColdSource.js';
import {
  prepareSubstationColdPersistence,
  publishFamSourceRows,
} from './substationColdPersistence.js';

async function openPreparedSubstation(
  context: GimRuntimeOpenContext,
  scope: SessionScope,
  entries: IfcEntry[],
  tasks: SubstationIfcDeferredOptions,
  ifcSourceSizes?: ReadonlyMap<string, number>,
) {
  const { state, session, showMessage } = context;
  if (entries.length) {
    await scope.read(() =>
      loadAllIfcFiles(state, entries, showMessage, { session, ifcSourceSizes, ...tasks }),
    );
    return;
  }
  // A DEV-only open has no IFC coordinator or first-IFC callback.
  if (tasks.startCachePersistence) void tasks.startCachePersistence().catch(reportBackgroundError);
  scope.withSession(() => {
    state.ifcLoading.pending = false;
  });
  const { startGeometryOnlyView } = await scope.read(
    () => import('../../../services/dev-geometry/geometryOnlyRuntime.js'),
  );
  await scope.read(() => startGeometryOnlyView(context));
  if (scope.isCurrent() && tasks.startStdSld) void tasks.startStdSld().catch(reportBackgroundError);
}

export async function openSubstationCold(
  context: GimRuntimeOpenContext,
  scope: SessionScope,
  perfSession: PerfSession,
): Promise<'equipment' | void> {
  const { state, session, showMessage } = context;
  const extractedSource = await scope.read(async () => context.getExtracted());
  if (extractedSource.status === 'cancelled') return;

  if (extractedSource.projectType === 'equipment') return 'equipment';
  let extracted = extractedSource.files;
  if (extractedSource.cacheProjectId != null && !extractedSource.preHydrated) {
    const endHydrate = perfBegin('变电小文件批量物化', undefined, perfSession);
    const hydrated = await scope.read(async () =>
      hydrateNativeSmallFiles(extracted, extractedSource.cacheProjectId, {
        isCurrent: () => scope.isCurrent(),
        parseCopy: extractedSource.parseCopy,
      }),
    );
    if (hydrated.cancelled || !scope.isCurrent()) return;
    extracted = hydrated.files;
    endHydrate(undefined, {
      requested: hydrated.requested,
      hydrated: hydrated.hydrated,
      bytes: hydrated.bytes,
      batches: hydrated.batches,
      misses: hydrated.misses,
    });
  }
  scope.withSession(() => {
    state.currentProjectType = 'substation';
    setProjectIdentity(context.projectName || null, 'substation');
    refreshNavigatorTitle();
  });

  // Cold path: CBM/FAM/DEV/FileDevRelation and IFC discovery stay entirely in
  // this Runtime. The parser implementation is unchanged; only ownership moved.
  scope.withSession(() => {
    showLoading('正在解析 GIM 层级结构...');
  });
  const prepared = await scope.read(() =>
    prepareSubstationColdSource(
      state,
      extracted,
      showMessage,
      context.projectName,
      context.projectTypeName,
      session,
    ),
  );

  if (!prepared) {
    scope.withSession(() => {
      showLoading('该工程没有可用的 CBM 模型入口或 IFC 文件');
    });
    setTimeout(() => {
      if (scope.isCurrent())
        scope.withSession(() => {
          hideLoading();
        });
    }, 4000);
    return;
  }

  const { ifcEntries: entries, startSpatialSemantic, startStdSld } = prepared;
  const preExtracted = extractedSource;
  const persistProjectId = context.projectId != null && isTauri() ? context.projectId : null;
  const fileDevRelationsForPersist = state.fileDevRelations.slice();
  const startCachePersistence = prepareSubstationColdPersistence({
    state,
    scope,
    session,
    perfSession,
    preExtracted,
    persistProjectId,
    filesForPersist: extracted,
    ifcEntriesForPersist: entries.slice(),
    cbmTreeForPersist: state.currentCbmTree,
    fileDevRelationsForPersist,
  });

  // Disk-backed sources can publish immediately. Never requeue their completion
  // behind rendering; cachePersistenceReady belongs to the actual write.
  const early = persistProjectId != null && !!preExtracted.cachePaths?.size;
  if (early) void startCachePersistence().catch(reportBackgroundError);
  await openPreparedSubstation(context, scope, entries, {
    startSpatialSemantic,
    startStdSld,
    startCachePersistence: early ? undefined : startCachePersistence,
  });
}

async function warmDisplay(
  context: GimRuntimeOpenContext,
  scope: SessionScope,
  entries: IfcEntry[],
  tasks: SubstationIfcDeferredOptions,
  sizes: Map<string, number>,
) {
  const state = context.state,
    host = state.viewState.station;
  const ordinary = () => openPreparedSubstation(context, scope, entries, tasks, sizes);
  if (!host) return ordinary();
  const { models, diagnostics, base, counts } = host.directory;
  const paths = new Map(models);
  if (
    host.scene.devRoots !== counts.shown ||
    base.length !== counts.shown ||
    host.scene.ifcFiles !== entries.length ||
    entries.some((e) => paths.get(e.modelId) !== e.path)
  ) {
    host.close();
    return ordinary();
  }
  state.geometryDiagnosticsByDevPath = diagnostics;
  state.engineering.ifcGeometryFinished = true;
  state.ifcLoading.pending = false;
  // The semantic worker can now finish before the last page. Wake any
  // projection that was waiting for the geometry completion notification.
  state.engineeringGeometryEvidenceChanged?.();
  setSubstationViewerInteractive(state, scope, true);
  hideLoading();
  host.openTools = (pose, command) => {
    if (!scope.isCurrent()) return;
    if (state.viewState.station === host) host.close();
    state.engineering.ifcGeometryFinished = false;
    setSubstationViewerInteractive(state, scope, false);
    state.geometryDiagnosticsByDevPath = new Map();
    void openPreparedSubstation(context, scope, entries, {}, sizes)
      .then(async () => {
        if (!scope.isCurrent()) return;
        if (pose)
          await (
            await import('../../../services/project/stationScene.js')
          ).applyScenePose(scope, pose);
        if (!scope.isCurrent() || !command) return;
        if (command === 'patrol') state.navigation.execute?.('prepare');
        else state.viewerCommands.dispatch(command);
      })
      .catch(reportBackgroundError);
  };
  host.activateTools?.();
  const info = { source: 'station-scene', devRoots: host.scene.devRoots, ifcFiles: entries.length };
  for (const m of [
    'allIfcReady',
    'devBaseRepresentationsSettled',
    'devGeometryReady',
    'devBaseSettled',
    'ifcBaseSettled',
  ] as const)
    perfMarkProductMoment(m, info);
  await Promise.all([tasks.startSpatialSemantic?.(), tasks.startStdSld?.()]).catch(
    reportBackgroundError,
  );
}

export async function tryOpenSubstationWarm(
  context: GimRuntimeOpenContext,
  scope: SessionScope,
  perfSession: PerfSession,
  validation: Awaited<ReturnType<typeof validateGimCache>>,
): Promise<boolean> {
  const { state, session, showMessage } = context;

  let warmCorePublished = false;
  try {
    const warm = await publishSubstationWarmCore(context, showMessage, perfSession, validation);
    warmCorePublished = true;
    const { engineeringFiles, ifcSourceSizes, cachedIfcEntries } = warm;
    const spatialInput = warmSpatialInput(context, perfSession, warm);
    const sourceSpatial = createWarmSpatialSemanticStarter(spatialInput, scope);
    const startSourceSpatial = sourceSpatial.complete;
    scope.withSession(() => {
      void Promise.resolve(
        beginEngineeringBuild(state, engineeringFiles, {
          ensureIfcSemantics: sourceSpatial.ready,
        }),
      ).catch(reportBackgroundError);
    });

    await state.viewState.stationRead;
    if (!scope.isCurrent()) return true;
    await warmDisplay(
      context,
      scope,
      cachedIfcEntries,
      {
        startSpatialSemantic: startSourceSpatial,
        startStdSld: () =>
          buildAndCommitSubstationStdSld(
            state,
            engineeringFiles,
            session,
            perfSession,
            showMessage,
            'warm',
          ),
      },
      ifcSourceSizes,
    );
    debugLog(DEBUG_GIM_CACHE, '[Tauri] 变电工程缓存命中：自动加载全部 IFC + MOD + STL');
    if (validation?.substation_properties_complete === false)
      repairWarmProperties(context, scope, engineeringFiles, perfSession);
    return true;
  } catch (err) {
    await state.viewState.stationRead;
    if (!scope.isCurrent()) return true;
    state.viewState.station?.close();
    releaseWarmIfcAttempt(state);
    if (warmCorePublished) {
      // The cache was structurally valid and the semantic tree/UI were
      // already published. A viewer/loader failure cannot be repaired by
      // reparsing the same source; do not run a second core publication.
      logger.warn(
        '[Substation Runtime] warm viewer failed after core publication; not falling back to cold reparse:',
        err,
      );
      throw err;
    }
    logger.warn('[Substation Runtime] warm cache restore failed, falling back to cold path:', err);
  }
  return false;
}

function warmSpatialInput(
  context: GimRuntimeOpenContext,
  perfSession: PerfSession,
  warm: Awaited<ReturnType<typeof publishSubstationWarmCore>>,
) {
  const { state, session, showMessage } = context;
  const { cachedIfcFiles, cachedIfcEntries, cbmTree, fileDevRelations } = warm;
  const spatialInput = {
    state,
    files: cachedIfcFiles,
    ifcEntries: cachedIfcEntries,
    cbmTree,
    fileDevRelations,
    session,
    perfSession,
    showMessage,
  };
  return spatialInput;
}

function repairWarmProperties(
  context: GimRuntimeOpenContext,
  scope: SessionScope,
  engineeringFiles: Map<string, File>,
  perfSession: PerfSession,
) {
  const { state, session } = context;
  if (context.projectId != null) {
    // 两阶段发布的第二阶段可能在上次会话被中断：树/IFC 已可暖用，
    // 这里用已解压源在后台补写属性与几何引用，完成后置为已发布。
    const projectId = context.projectId;
    void Promise.resolve(
      (async () => {
        const { publishSubstationRest } = await scope.read(
          async () => import('../runtime/substationIndexPublication.js'),
        );
        const { saveSubstationSemanticRest } = await scope.read(
          async () => import('@desktop/database.js'),
        );
        const { createCachePublishStatus } = await scope.read(
          async () => import('../../../services/project/cachePublishStatus.js'),
        );
        const publication = createCachePublishStatus(() => scope.isCurrent());
        scope.own(publication.resetCachePublishStatus);
        const { beginCachePublish, setCachePublishPhase, failCachePublish } = publication;
        beginCachePublish('rest', '上次会话未完成属性补写');
        try {
          const published = await scope.read(async () =>
            publishSubstationRest(
              {
                projectId,
                sourceSha256: session.sourceSha256 ?? '',
                files: engineeringFiles,
                cachePaths: new Map(),
                tree: state.currentCbmTree,
                ifcs: state.currentIfcEntries,
                relations: state.fileDevRelations,
              },
              {
                isCurrent: () => scope.isCurrent(),
                saveRest: saveSubstationSemanticRest,
                onPublished: (payload) => {
                  scope.withSession(() => {
                    publishFamSourceRows(state, payload.fam_properties);
                  });
                },
                onPhase: (phase, counts) =>
                  perfMark(
                    `变电 semantic repair · ${phase}`,
                    { projectId, ...counts },
                    perfSession,
                  ),
              },
            ),
          );
          if (published && scope.isCurrent()) setCachePublishPhase('ready');
          else if (scope.isCurrent()) failCachePublish('属性补写未完成');
        } catch (error) {
          if (scope.isCurrent()) {
            failCachePublish(error instanceof Error ? error.message : String(error));
          }
        }
      })(),
    ).catch(reportBackgroundError);
  }
}
