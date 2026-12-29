import type { MatrixReadMode, SourceMatrixPolicy } from '@gim/gim-sdk/parser';
import type { SourceGeometryOccurrenceCatalog } from '@gim/gim-sdk/geometry';

// The same policy is used on every template lookup. It is immutable for the session.
const project: SourceMatrixPolicy = Object.freeze({ mode: 'project-column-major' });
const appendix: SourceMatrixPolicy = Object.freeze({ mode: 'a3-21-example' });
const automatic: SourceMatrixPolicy = Object.freeze({ mode: 'auto' });
const inheritAppendix: SourceMatrixPolicy = Object.freeze({
  mode: 'auto',
  inherited: 'a3-21-example',
});

export function matrixPolicy(
  session: { matrixMode?: MatrixReadMode },
  source?: {
    catalog?: Pick<SourceGeometryOccurrenceCatalog, 'matrixLayout'> | null;
    equipmentLayout?: SourceMatrixPolicy['inherited'];
  },
): SourceMatrixPolicy {
  if (session.matrixMode === 'project-column-major') return project;
  if (session.matrixMode === 'a3-21-example') return appendix;
  const inherited = source?.catalog?.matrixLayout ?? source?.equipmentLayout;
  return inherited === 'a3-21-example' ? inheritAppendix : automatic;
}
export function matrixPolicySuffix(policy?: SourceMatrixPolicy) {
  if (policy?.mode && policy.mode !== 'auto') return '+' + policy.mode;
  return policy?.inherited === 'a3-21-example' ? '+auto-appendix' : '';
}
