export type DeviceLod = 0 | 1 | 2;

/** Physical occurrences use CSS pixels and hysteresis. Fine geometry is an explicit request. */
export function chooseDeviceLod(
  previous: DeviceLod,
  visible: boolean,
  pixels: number,
): 0 | 1 {
  if (!visible) return 0;
  return pixels >= (previous > 0 ? 30 : 40) ? 1 : 0;
}

export const IFC_NEAR_DETAIL_RADIUS_M = 30;
