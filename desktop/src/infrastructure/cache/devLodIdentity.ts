import { matrixPolicySuffix } from '../../shared/matrixPolicy.js';
import { GEOMETRY_CACHE_VERSION } from '@gim/contracts-native';
import { stationPaletteCacheSuffix } from '@gim/gim-primitives/geometry/stationPalette.js';
export const DEV_SHAPE_POLICY =
  'assembly-diagnostics-v1+' +
  'open-steel-section-v1+sdk-basic-solids-matrix-layout-v1+perforated-plates-v1+boolean-display-bounds-v1+stl-drawable-facets-v1+standard-profiles-v1+assemblies-curves-v1+wire-sweep-clearance-v1+geometry-quality-v1+scoped-compat-v1+adaptive-sections-v1+single-insulator-spacing-v1';
export function deviceTemplateCacheKey(
  sourceIdentity: string,
  devPath: string,
  lod: 0 | 1 | 2,
  policy?: import('@gim/gim-sdk/parser').SourceMatrixPolicy,
): string {
  return `${GEOMETRY_CACHE_VERSION}|${sourceIdentity}|${DEV_SHAPE_POLICY}${matrixPolicySuffix(policy)}${stationPaletteCacheSuffix()}:${devPath.toLowerCase()}|lod${lod}`;
}
