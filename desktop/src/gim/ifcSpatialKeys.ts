export function normalizeGuid(value: string): string {
  return value.trim();
}

export function normalizePath(value: string): string {
  return value.replace(/\\/g, '/');
}

export { normalizeIfcSpatialModelId as normalizeModelId } from '@gim/gim-sdk/source';
