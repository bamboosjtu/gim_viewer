import type { MatrixReadMode, SourceMatrixPolicy } from '@gim/gim-sdk/parser';
import type { SourceGeometryOccurrenceCatalog } from '@gim/gim-sdk/geometry';

const key = (sha?: string | null) => 'gim-source-matrix-v1/' + (sha || 'default');
export function savedMatrixMode(sha?: string | null): MatrixReadMode {
  try {
    const value = (sha && localStorage.getItem(key(sha))) ?? localStorage.getItem(key());
    if (value === 'project-column-major' || value === 'a3-21-example') return value;
  } catch {
    /* No preferences storage in some browser contexts. */
  }
  return 'auto';
}
export function saveMatrixMode(sha: string | null, value: string) {
  const mode = value === 'project-column-major' || value === 'a3-21-example' ? value : 'auto';
  if (mode !== savedMatrixMode(sha)) localStorage.setItem(key(sha), mode);
}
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
