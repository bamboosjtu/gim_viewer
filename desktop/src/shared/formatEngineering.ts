export function formatNumber(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  return value
    .toFixed(digits)
    .replace(/\.0+$/, '')
    .replace(/(\.\d*?)0+$/, '$1');
}
/** Coordinates shown in source-facing panels preserve eight decimal places. Compact map labels use four. */
export function formatCoordinate(
  value: number,
  display: 'source' | 'map-label' = 'source',
): string {
  return Number.isFinite(value) ? value.toFixed(display === 'source' ? 8 : 4) : '—';
}
