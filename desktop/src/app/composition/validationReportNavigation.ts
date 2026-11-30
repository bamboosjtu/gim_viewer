import type { AppState } from '../state.js';
import type { ReportLocation, ValidationResult } from '../../shared/validationReport.js';
import { selectEngineeringTarget } from '../../services/engineering/engineeringSelection.js';
import { engineeringSourceRecord } from '../../services/engineering/engineeringViewService.js';
import { getEngineeringRepresentations } from '../../services/engineering/engineeringRepresentationService.js';

export async function navigateReportLocation(
  state: AppState,
  target: ValidationResult['target'] | undefined,
  loc: ReportLocation | undefined,
  current: () => boolean,
): Promise<boolean> {
  if (!current()) return false;
  if (state.currentProjectType === 'transmission_line') {
    const line = await import('../../ui/lineProjectView.js');
    const path =
      loc?.address.kind === 'line' || loc?.carrier === 'CBM'
        ? loc.path
        : target?.sourceIds.length === 1
          ? target.sourceIds[0]
          : undefined;
    return current() && line.selectReportSource(state, path);
  }
  if (loc) {
    const a = loc.address;
    if (a.kind === 'ifc' && a.modelId && a.expressId !== undefined) {
      const match = getEngineeringRepresentations(state)?.index.sourcesForIfc(
        a.modelId,
        a.expressId,
      );
      if (match?.length !== 1 || match[0] !== loc.sourceId) return false;
      return selectEngineeringTarget(state, { kind: 'engineering-source', key: match[0] });
    }
    const record = engineeringSourceRecord(state, loc.sourceId);
    if (
      a.kind === 'dev' &&
      record?.devOccurrence?.assemblyPath === a.assemblyPath &&
      record?.devOccurrence?.rootSourceId === a.rootSourceId &&
      record
    )
      return selectEngineeringTarget(state, { kind: 'engineering-source', key: record.id });
    if (state.engineering.sources?.graph.documents.some((doc) => doc.path === loc.path)) {
      const { inspectEngineeringDocument } =
        await import('../../services/engineering/engineeringSourceInspector.js');
      if (!current()) return false;
      await inspectEngineeringDocument(state, loc.path);
      return true;
    }
  }
  if (target && current())
    return selectEngineeringTarget(state, {
      kind: target.level === 'component' ? 'engineering-source' : 'engineering',
      key: target.id,
    });
  return false;
}
