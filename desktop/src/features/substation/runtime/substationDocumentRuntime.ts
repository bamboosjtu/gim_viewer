import { logger } from '../../../utils/logger.js';
import { reportBackgroundError } from '../../../utils/backgroundErrors.js';
import { diagramPresentation } from '../../../services/presentation/diagramPresentationPort.js';
/** Optional STD/SLD parsing and cache restore. */
import type { AppState, ProjectLoadSession } from '../../../app/state.js';
import { perfBegin, perfMarkProductMoment, type PerfSession } from '../../../utils/perfTimings.js';
import { setupSldGridIdInteraction } from '../presentation/substationPresentation.js';

import type { StdSldParseResult } from './stdSldService.js';

function diagramStatus(result: StdSldParseResult | null) {
  if (!result) return 'absent';
  const statuses = new Set(result.entryResults.map((entry) => entry.status));
  const failed = statuses.has('failed') || statuses.has('unread');
  if (statuses.has('ok'))
    return failed || statuses.has('unsupported') || statuses.has('partial') ? 'partial' : 'ready';
  if (statuses.has('partial')) return 'partial';
  if (failed) return 'failed';
  if (statuses.has('empty')) return 'empty';
  return 'unsupported';
}

async function renderDiagram(
  state: AppState,
  session: ProjectLoadSession,
  showMessage: (text: string) => void,
  result: StdSldParseResult | null,
  source: 'cold' | 'warm',
) {
  const current = () => state.isCurrentSession(session);
  let rendered = false;
  try {
    await diagramPresentation().render(state, current);
    rendered = true;
  } catch (error) {
    if (current()) logger.warn('[GIM] SLD 视图渲染失败', source, error);
  }
  if (current() && result)
    void setupSldGridIdInteraction(state, showMessage, session).catch(reportBackgroundError);
  return rendered;
}

/** The return value reports successful completion, including a project without drawings. */
export async function buildAndCommitSubstationStdSld(
  state: AppState,
  files: Map<string, File>,
  session: ProjectLoadSession,
  perfSession: PerfSession,
  showMessage: (text: string) => void,
  source: 'cold' | 'warm',
): Promise<boolean> {
  if (!state.isCurrentSession(session)) return false;
  const label = source === 'cold' ? '变电 STD/SLD 解析' : '变电 STD/SLD 缓存恢复';
  perfMarkProductMoment('stdSldStart', { source }, perfSession);
  const endStdSld = perfBegin(label, undefined, perfSession);
  try {
    const { commitStdSldResult, parseAndIndexStdSld } = await import('./stdSldService.js');
    if (!state.isCurrentSession(session)) return false;
    if (source === 'warm' && state.currentProjectId == null) throw Error('缺少图纸缓存工程身份');
    const result = await parseAndIndexStdSld(
      state,
      files,
      source === 'warm' ? state.currentProjectId! : undefined,
    );
    if (!state.isCurrentSession(session)) return false;
    const status = diagramStatus(result);

    // STD/SLD services return a local result and do not commit AppState.  The
    // session fence immediately before/after this commit is intentional:
    // delayed A results must never become B's source-tracing state.
    commitStdSldResult(state, result);
    if (!state.isCurrentSession(session)) return false;

    const rendered = await renderDiagram(state, session, showMessage, result, source);
    if (!state.isCurrentSession(session)) return false;
    const meta = {
      source,
      status,
      available: status === 'ready' || status === 'partial',
      schEntries: result?.schEntries.length ?? 0,
      hasStd: result?.stdDoc != null,
      hasSld: result?.sldDoc != null,
      rendered,
    };
    endStdSld(undefined, meta);
    perfMarkProductMoment('stdSldReady', meta, perfSession);
    return status !== 'failed';
  } catch (err) {
    if (!state.isCurrentSession(session)) return false;
    // Do not leave a partial document/index from a failed current-session
    // attempt visible.  This clears only the STD/SLD projection; IFC and core
    // semantic state remain intact.
    try {
      const { commitStdSldResult } = await import('./stdSldService.js');
      if (!state.isCurrentSession(session)) return false;
      commitStdSldResult(state, null);
    } catch (clearErr) {
      logger.warn('[GIM] 清理失败的 STD/SLD 状态失败:', clearErr);
    }
    const error = err instanceof Error ? err.message : String(err);
    endStdSld('（失败）', { source, error });
    perfMarkProductMoment(
      'stdSldReady',
      { source, status: 'failed', available: false, error },
      perfSession,
    );
    logger.warn(`[GIM] STD/SLD 后台任务失败（${source}），不影响 IFC interactive:`, err);
    return false;
  }
}
