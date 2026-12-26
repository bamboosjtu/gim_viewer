import { reportBackgroundError } from '../../../utils/backgroundErrors.js';
import type { AppState, ProjectLoadSession } from '../../../app/state.js';
import { beginEngineeringBuild } from '../../../services/engineering/engineeringService.js';
import { isTauri } from '@desktop/runtime.js';
import { perfCurrentSession } from '../../../utils/perfTimings.js';
import { buildAndCommitSubstationSpatialSemantic } from '../runtime/substationSpatialRuntime.js';
import { createSpatialSemanticStarter } from '../runtime/spatial/spatialSemanticStarter.js';
import { buildAndCommitSubstationStdSld } from '../runtime/substationDocumentRuntime.js';
import { publishSubstationColdCore } from '../runtime/substationColdCore.js';

export async function prepareSubstationColdSource(
  state: AppState,
  files: Map<string, File>,
  showMessage: (text: string) => void,
  projectName: string | undefined,
  projectTypeName: string | undefined,
  session: ProjectLoadSession,
  sourcePublication?: Promise<unknown>,
) {
  const scope = state.sessionScope(session);
  if (!scope.isCurrent()) return null;
  try {
    const perfSession = perfCurrentSession();
    const core = await publishSubstationColdCore(
      state,
      files,
      showMessage,
      projectName,
      projectTypeName,
      session,
    );
    if (!core) return null;
    const { ifcEntries, cbmTree, fileDevRelations } = core;

    const spatialSemantic = createSpatialSemanticStarter((onIndexReady) =>
      buildAndCommitSubstationSpatialSemantic(
        { state, files, ifcEntries, cbmTree, fileDevRelations, session, perfSession, showMessage },
        '变电 IFC 空间索引',
        {
          projectId: isTauri() ? session.projectId : undefined,
          sourceSha256: session.sourceSha256,
          beforeCacheWrite: sourcePublication,
          onIndexReady,
        },
      ),
    );
    const startSpatialSemantic = spatialSemantic.complete;
    scope.withSession(() => {
      void Promise.resolve(
        beginEngineeringBuild(state, files, {
          beforeCacheWrite: sourcePublication,
          ensureIfcSemantics: spatialSemantic.ready,
        }),
      ).catch(reportBackgroundError);
    });
    return {
      ifcEntries,
      startSpatialSemantic,
      startStdSld: () =>
        buildAndCommitSubstationStdSld(state, files, session, perfSession, showMessage, 'cold'),
    };
  } catch (error) {
    if (!scope.isCurrent()) return null;
    throw error;
  }
}
