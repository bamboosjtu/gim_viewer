import type { SessionScope } from '../../../../shared/sessionScope.js';
import {
  buildAndCommitSubstationSpatialSemantic,
  commitCachedSubstationSpatialSemantic,
  type SubstationSpatialInput,
} from '../substationSpatialRuntime.js';
import { readSubstationSpatialSemanticCache } from '../substationSpatialSemanticCache.js';
import { createSpatialSemanticStarter } from './spatialSemanticStarter.js';

/** Engineering and background consumers share one restore or rebuild. */
export function createWarmSpatialSemanticStarter(
  input: SubstationSpatialInput,
  scope: SessionScope,
) {
  const { state, session, perfSession, showMessage } = input;
  return createSpatialSemanticStarter(async (onIndexReady) => {
    if (!scope.isCurrent()) return false;
    if (state.substationSpatialIndex) return true;
    const cached = await scope.read(() =>
      readSubstationSpatialSemanticCache(
        session.projectId,
        session.sourceSha256,
        undefined,
        scope.signal,
      ),
    );
    if (!scope.isCurrent()) return false;
    if (cached.hit)
      return commitCachedSubstationSpatialSemantic(
        state,
        cached,
        session,
        perfSession,
        showMessage,
        onIndexReady,
      );
    return buildAndCommitSubstationSpatialSemantic(input, '变电 IFC 来源语义（缓存重建）', {
      projectId: session.projectId,
      sourceSha256: session.sourceSha256,
      cacheMissReason: cached.reason,
      onIndexReady,
    });
  });
}
